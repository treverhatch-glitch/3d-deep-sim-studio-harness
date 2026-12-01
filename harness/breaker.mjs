/**
 * harness/breaker.mjs — circuit breakers on hand-backs.
 * A task handed back twice in a row for the same reason won't be fixed by a third fresh session. After one failed hand-back,
 * a second with the same reason parks the task with that reason and raises a War Room card. Nothing else waits: other tasks
 * and lanes keep starting. `npm run task -- unblock <ID>` (or Unblock on the card) clears it.
 * Never counted (not failures): refreshes (session cap, context), a person's stop or pause, a hand-back the harness caused
 * (the claim ran out, the land lock, a merge the main checkout refused: busy.mjs harnessCaused), and one that handback-kind.mjs
 * handBackKind gives a harness kind (a refresh hand-off, a launch failure, a `task done` refused for commits not the task's own).
 * STUDIO_BREAKER=off turns it off.
 */
import { emitEvent, readRecentEvents } from './event.mjs';
import { setHold, readHolds, unparkRefusal } from './task-hold.mjs';
import { harnessCaused, personCaused } from './busy.mjs';
import { clearAttempts } from './attempts.mjs';
import { handBackKind, harnessKind } from './handback-kind.mjs';
import { isOff } from './helpers.mjs';

const NOT_A_FAILURE = /\brefresh|session cap|turn ceiling|context (?:is |reached|at)|studio was stopped|paused from the war room|stopped by|out of (?:quota|usage)|usage limit|running low/i;
export const isFailureNote = (note) => Boolean(String(note || '').trim()) && !NOT_A_FAILURE.test(String(note)) && !harnessCaused({ msg: note }) && !personCaused({ msg: note });

/**
 * The reason, as a comparable key: the first line that says what failed, with numbers, ids, paths,
 * hashes and times taken out, so "verify failed: golden (run 3)" and "verify failed: golden (run 4)" match.
 */
export function reasonKey(note) {
  const lines = String(note || '').split('\n').map((l) => l.trim()).filter(Boolean);
  const line = lines.find((l) => /fail|refus|error|can't|cannot|blocked|missing|broken|red\b|not pass|doesn't|won't/i.test(l)) || lines[0] || '';
  return line
    .toLowerCase()
    .replace(/\b[0-9a-f]{7,40}\b/g, '#')
    .replace(/[\w./-]*\/[\w./-]+/g, 'path')
    .replace(/\b[a-z]+-\d+\b/g, 'id')
    .replace(/\d+(?:[.:]\d+)*/g, 'n')
    .replace(/[^a-z#\s]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 120);
}

/** Called on every hand-back (task.mjs pauseTask). Returns the park reason when the breaker trips. */
export function checkBreaker(taskId, note, who = 'launcher', now = Date.now()) {
  if (isOff(process.env.STUDIO_BREAKER)) return null;
  if (!isFailureNote(note)) return null;
  const key = reasonKey(note);
  if (!key) return null;
  const all = readRecentEvents(20000);
  const evs = all.filter((e) => e.task === taskId);
  // Count only hand-backs since the task was last done, unblocked or unparked.
  const reset = evs.filter((e) => e.type === 'task.done' || e.type === 'task.unblocked' || (e.type === 'task.hold' && /unparked/.test(e.msg || ''))).pop();
  // 2.58.5 (H-5): hand-backs logged with a reason before this fix but caused by the harness don't count either.
  // 2.86: nor one of a harness kind (handback-kind.mjs), this hand-back (the newest) included.
  const harnessEnd = (e) => harnessKind(handBackKind(e, all));
  const newest = evs.filter((e) => e.type === 'task.paused').pop();
  if (newest && harnessEnd(newest)) return null;
  // 2.90 (f): a hand-back after commits to the task (a slice of a big unit) is progress: it is not one of the two.
  // 3.30: nor a lane the engine train held because its own test was red with a batch ('own-tests').
  const notOne = (e) => ['progress', 'own-tests'].includes(handBackKind(e, all));
  if (newest && notOne(newest)) return null;
  const prior = evs.filter((e) => e.type === 'task.paused' && e.meta?.reasonKey && !harnessCaused(e) && !personCaused(e) && !harnessEnd(e) && !notOne(e) && (!reset || e.ts > reset.ts));
  const last = prior.at(-2); // the newest is this hand-back itself (emitted just before)
  if (!last || last.meta.reasonKey !== key) return null;
  if (readHolds()[taskId]?.parked) return null;
  const why = String(note).split('\n').map((l) => l.trim()).filter(Boolean)[0].slice(0, 200);
  const parkWhy = `circuit breaker: handed back twice for the same reason ("${why}"). Fix that, then npm run task -- unblock ${taskId} --by <name>`;
  setHold(taskId, { parked: { by: 'breaker', why: parkWhy, reason: why, at: new Date(now).toISOString(), breaker: true } }, { by: 'breaker', msg: `Parked ${taskId}: ${parkWhy}` });
  emitEvent({ type: 'task.breaker', agent: 'breaker', to: 'producer', task: taskId, status: 'blocked', msg: `${taskId} parked by the circuit breaker: handed back twice for "${why}" (last by ${who}). Other work keeps going.`, meta: { reasonKey: key, reason: why } });
  return parkWhy;
}

/**
 * 2.30h (#2): tasks whose newest hand-back since the last reset was a failure. The Director's flow pass
 * never refills from these (one failure in, the breaker hasn't tripped yet, but a fresh session on the
 * same task is the loop the breaker exists to stop). Returns a Set of task ids.
 */
export function failingTasks(evs = readRecentEvents(20000)) {
  const last = new Map();
  for (const e of evs) {
    if (!e.task) continue;
    if (e.type === 'task.done' || e.type === 'task.unblocked' || (e.type === 'task.hold' && /unparked/.test(e.msg || ''))) last.set(e.task, false);
    else if (e.type === 'task.paused' && !harnessCaused(e) && !personCaused(e)) last.set(e.task, Boolean(e.meta?.reasonKey) && !harnessKind(handBackKind(e, evs)));
  }
  return new Set([...last].filter(([, f]) => f).map(([id]) => id));
}

/** Clear a breaker (or any park): the task can start again, and the hand-back count starts over. */
export function unblockTask(taskId, by = 'human', note = '') {
  const h = readHolds()[taskId];
  // 2.90 (c): unblock also ends a time block (task block <ID> --until <time>), the same as anyone may set one.
  const timed = h?.until && Date.parse(h.until) > Date.now() ? h.until : null;
  if (timed && !h.parked) { setHold(taskId, { until: null }, { by, msg: `${by} unblocked ${taskId}: its time block (until ${timed}) is cleared${note ? `: ${note}` : ''}` }); clearAttempts(taskId); emitEvent({ type: 'task.unblocked', agent: by, task: taskId, msg: `${by} unblocked ${taskId} (time block until ${timed} cleared)${note ? `: ${note}` : ''}` }); return { ok: true, message: `${taskId} can start again: its time block (until ${timed}) is cleared.` }; }
  // 2.81 (b1): a task held back only by the attempt ledger ("same blocker as attempt n") has no park: unblock clears the ledger.
  if (!h?.parked) return clearAttempts(taskId) ? (emitEvent({ type: 'task.unblocked', agent: by, task: taskId, msg: `${by} unblocked ${taskId} (attempt ledger cleared)${note ? `: ${note}` : ''}` }), { ok: true, message: `${taskId} can start again; the attempt ledger is cleared.` }) : { ok: false, message: `${taskId} isn't parked, tripped or blocked until a time; nothing to unblock.${h?.after?.length ? ` It waits for ${h.after.join(', ')}: npm run task -- after ${taskId} --remove <id> takes one off.` : ''}` };
  const refused = unparkRefusal(taskId, { by });
  if (refused) return { ok: false, message: refused };
  setHold(taskId, { parked: null, ...(timed ? { until: null } : {}) }, { by, msg: `${by} unblocked ${taskId}${note ? `: ${note}` : ''}` });
  clearAttempts(taskId);
  emitEvent({ type: 'task.unblocked', agent: by, task: taskId, msg: `${by} unblocked ${taskId}${h.parked.breaker ? ` (breaker: ${h.parked.reason})` : ''}${note ? `: ${note}` : ''}` });
  return { ok: true, message: `${taskId} can start again${h.parked.breaker ? '; the breaker count starts over' : ''}.` };
}

