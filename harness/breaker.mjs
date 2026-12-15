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
import { clearAttempts, lastAttempt, recordAttempt } from './attempts.mjs';
import { handBackKind, harnessKind, noLaneCopyRefusal } from './handback-kind.mjs';
import { isOff, failureClassOn } from './helpers.mjs';
import { INFRA_KINDS } from './engine-proof.mjs';

/** An infrastructure red (meta.infra, or an infra_* fail_category from infra-red.mjs): never counted as a hand-back. */
export const infraRed = (e) => e?.meta?.infra === true || /^infra_/.test(String(e?.meta?.fail_category || ''));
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

/**
 * 3.40 (e): a hand-back's fixed cause (`task pause --cause`, meta.cause). env and scope park the task at once (the next
 * session meets the same wall); two in a row with one cause other than `other` trip the breaker whatever the notes say.
 * REFUSAL_CAUSE: the cause the launcher sets itself for a start it refused, by the refusal's kind.
 */
export const CAUSES = ['env', 'scope', 'blocked', 'train', 'other'];
export const REFUSAL_CAUSE = { lane: 'env', engine: 'env', 'merge-conflict': 'env', 'over-budget': 'scope', 'round-cap': 'scope', held: 'blocked', train: 'train' };
/**
 * 3.40 (t2): STUDIO_FAILURE_CLASS (default off). A label on every hold, drop, deferral and hand-back (meta.class), from
 * structured fields only, never from prose. A label decides nothing: no hold, drop or queue reads it.
 */
export const FAILURE_CLASSES = {
  code: 'the work itself is wrong: a red test, a compile error, a conflict',
  machine: 'the environment failed: an infrastructure abort, a time-out the harness judged infrastructure, disk, memory, licence',
  waiting: 'it waits for another task, a train or a hold',
  scope: 'the task cannot be done in its lane or as written',
  person: 'it needs a decision or an answer',
  unknown: 'the harness cannot tell',
};
// One table for every cause word: `task pause --cause` and the harness's own hand-back and drop causes.
const CAUSE_CLASS = { env: 'machine', scope: 'scope', blocked: 'waiting', train: 'waiting', other: 'unknown', person: 'person', impossible: 'scope', harness: 'machine', infra: 'machine', empty: 'scope', red: 'code', 'land-red': 'code', rules: 'code', compile: 'code', conflict: 'code', 'own-tests': 'code', precheck: 'code', 'no-change': 'code', ratchet: 'code' };
export const CAUSE_HINT = 'On a hand-back pass --cause: env (machine or tool failed), scope (done or out of scope), blocked (waits for a task), train, other.';
// 3.40 (w2): a refused start, by the code of the refusal (agent.start.refused meta.kind, task.start_refused meta.error).
const START_CLASS = { held: 'waiting', queued: 'waiting', train: 'waiting', 'over-budget': 'person' };
export function failureClass(e) {
  const m = e?.meta || {}; const t = String(e?.type || '');
  if (FAILURE_CLASSES[m.class]) return m.class;
  if (infraRed(e) || (/^(task\.train|engine|gate)/.test(t) && INFRA_KINDS.includes(m.kind))) return 'machine';
  if (/^task\.train(\.\w+)?\.held$/.test(t)) return m.tier === 'C' ? 'person' : m.beta ? 'scope' : m.when ? 'waiting' : 'unknown';
  if (/^task\.train(\.\w+)?\.deferred$/.test(t)) return 'waiting';
  if (t === 'task.budget') return 'scope';
  if (/^(task\.start_refused|agent\.start\.refused)$/.test(t)) return START_CLASS[m.kind || m.error] || 'unknown'; // by the refusal's code, never its words
  return CAUSE_CLASS[m.handBackCause] || CAUSE_CLASS[m.cause] || 'unknown';
}
const CLASSED = /^(task\.(train(\.\w+)?\.(held|dropped|deferred)|budget|paused|start_refused)|agent\.start\.refused)$/;
/** The `class` field for an event being written ({} with the switch off): `klass` when the call site knows, else failureClass. */
export const classMeta = (type, meta, klass = null, env = process.env) => (failureClassOn(env) && CLASSED.test(type) ? { class: FAILURE_CLASSES[klass] ? klass : failureClass({ type, meta }) } : {});
/** One digest line: the failures of the last 24 h by class and the share that is unknown, or ''. */
export function failureDigestLine(events, now = Date.now()) {
  const n = {}; let all = 0;
  for (const e of events || []) {
    if (!/^task\.(train(\.\w+)?\.(held|dropped)|paused)$/.test(e.type) || (Date.parse(e.ts) || 0) < now - 864e5) continue;
    const c = failureClass(e); n[c] = (n[c] || 0) + 1; all++;
  }
  return all ? `Failures by class, 24 h: ${Object.keys(FAILURE_CLASSES).filter((c) => n[c]).map((c) => `${c} ${n[c]}`).join(', ')} (${Math.round(100 * (n.unknown || 0) / all)}% unknown).` : '';
}
const PARK_WORD = { env: 'environment', scope: 'scope' };
const firstLine = (note) => String(note || '').split('\n').map((l) => l.trim()).filter(Boolean)[0]?.slice(0, 200) || 'no note';

/** Park a task whose hand-back cause is env or scope ("environment: <first line>"), unless it is parked. Returns the reason or null. */
export function parkForCause(taskId, cause, note, by = 'breaker', now = Date.now()) {
  if (!PARK_WORD[cause] || isOff(process.env.STUDIO_BREAKER) || readHolds()[taskId]?.parked) return null;
  const reason = firstLine(note);
  const why = `${PARK_WORD[cause]}: ${reason}`;
  setHold(taskId, { parked: { by: 'breaker', why, reason, at: new Date(now).toISOString(), cause } }, { by, msg: `Parked ${taskId}: ${why}. Fix that, then npm run task -- unblock ${taskId} --by <name>` });
  return why;
}

/** The REFUSAL_CAUSE kind of a launcher event (a refused start), or null. */
export const refusalKind = (e) => (noLaneCopyRefusal(e) ? 'lane' : e?.type === 'agent.start_refused' && e.meta?.engine ? 'engine' : e?.type === 'agent.start.refused' && REFUSAL_CAUSE[e.meta?.kind] ? e.meta.kind : null);

/**
 * A start the launcher refused (kind: a REFUSAL_CAUSE key), recorded with its cause in the attempt ledger. A second
 * env refusal in a row parks the task (one refused start can be a busy folder, not a missing one). `at` is the
 * refusal event's own time, so a pass that sees the event again records nothing twice.
 */
export function recordRefusal(taskId, kind, why, { at, now = Date.now() } = {}) {
  const cause = REFUSAL_CAUSE[kind];
  if (!cause) return null;
  const prev = lastAttempt(taskId);
  if (at && prev?.at >= at) return null;
  const a = recordAttempt(taskId, { agent: 'launcher', endLabel: 'refused', reasonKey: reasonKey(why), cause, ...(at ? { at } : {}) });
  const park = a && !prev?.cleared && prev?.cause === cause ? parkForCause(taskId, cause, why, 'launcher', now) : null;
  return { cause, recorded: Boolean(a), ...(park ? { parked: park } : {}) };
}

/** Called on every hand-back (task.mjs pauseTask). Returns the park reason when the breaker trips. `cause`: the hand-back's --cause. */
export function checkBreaker(taskId, note, who = 'launcher', now = Date.now(), cause = null) {
  if (isOff(process.env.STUDIO_BREAKER)) return null;
  if (!isFailureNote(note)) return null;
  const key = reasonKey(note);
  const fixed = CAUSES.includes(cause) && cause !== 'other' ? cause : null;
  if (!key && !fixed) return null;
  const all = readRecentEvents(20000);
  const evs = all.filter((e) => e.task === taskId);
  // Count only hand-backs since the task was last done, unblocked or unparked.
  const reset = evs.filter((e) => e.type === 'task.done' || e.type === 'task.unblocked' || (e.type === 'task.hold' && /unparked/.test(e.msg || ''))).pop();
  // 2.58.5 (H-5): hand-backs logged with a reason before this fix but caused by the harness don't count either.
  // 2.86: nor one of a harness kind (handback-kind.mjs), this hand-back (the newest) included.
  const harnessEnd = (e) => infraRed(e) || harnessKind(handBackKind(e, all));
  const newest = evs.filter((e) => e.type === 'task.paused').pop();
  if (newest && harnessEnd(newest)) return null;
  // 2.90 (f): a hand-back after commits to the task (a slice of a big unit) is progress: it is not one of the two.
  // 3.30: nor a lane the engine train held because its own test was red with a batch ('own-tests').
  const notOne = (e) => ['progress', 'own-tests'].includes(handBackKind(e, all));
  if (newest && notOne(newest)) return null;
  const prior = evs.filter((e) => e.type === 'task.paused' && (e.meta?.reasonKey || CAUSES.includes(e.meta?.cause)) && !harnessCaused(e) && !personCaused(e) && !harnessEnd(e) && !notOne(e) && (!reset || e.ts > reset.ts));
  const last = prior.at(-2); // the newest is this hand-back itself (emitted just before)
  if (!last || !((key && last.meta.reasonKey === key) || (fixed && last.meta.cause === fixed))) return null;
  if (readHolds()[taskId]?.parked) return null;
  const why = firstLine(note);
  const parkWhy = `circuit breaker: handed back twice for the same ${fixed && last.meta.reasonKey !== key ? `cause (${fixed})` : 'reason'} ("${why}"). Fix that, then npm run task -- unblock ${taskId} --by <name>`;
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
    else if (e.type === 'task.paused' && !harnessCaused(e) && !personCaused(e)) last.set(e.task, Boolean(e.meta?.reasonKey) && !infraRed(e) && !harnessKind(handBackKind(e, evs)));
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

