/**
 * harness/task-hold.mjs — what keeps a waiting task from being started, and where it may work: studio/task-holds.json, one entry
 * a task: { after: [ids], parked, held, until, needsYes, trainHold, lane }. Read by picking, starting and landing alike.
 */
import path from 'node:path';
import { emitEvent, readRecentEvents } from './event.mjs';
import { withFileLock, readJson, writeJson } from './fsafe.mjs';
import { DECIDER_ROLES, WORKER_NAME } from './permission.mjs';
import { mainRoot } from './main-root.mjs';

export const holdsFile = (root = mainRoot()) => path.join(root, 'studio', 'task-holds.json');
export const readHolds = () => readJson(holdsFile(), {})?.tasks || {};

/** Change the holds under their lock. fn gets every task's entry; its answer is returned. */
export const updateHolds = (fn) =>
  withFileLock(
    'task-holds',
    () => {
      const all = readHolds();
      const r = fn(all);
      writeJson(holdsFile(), { tasks: all });
      return r;
    },
    { dir: path.join(mainRoot(), '.studio', 'locks'), what: 'The task holds (studio/task-holds.json)' },
  );

/** Set some of a task's holds; null takes one away. msg: said in the event log. */
export function setHold(id, patch, { by = 'producer', msg = '' } = {}) {
  const now = updateHolds((all) => {
    const one = { ...all[id], ...patch };
    for (const k of Object.keys(one)) if (one[k] == null || (Array.isArray(one[k]) && !one[k].length)) delete one[k];
    if (Object.keys(one).length) all[id] = one;
    else delete all[id];
    return one;
  });
  if (msg) emitEvent({ type: 'task.hold', agent: by, task: id, msg });
  return now;
}

/** Is a park with an end over? until: a task (done), phase:N (open in the Game Bible) or a time. */
function over(until, done, now) {
  if (!until) return false;
  if (/^T-\d+$/.test(until)) return done.has(until);
  const phase = /^phase:(\d+)$/i.exec(until)?.[1];
  if (phase) return (readJson(path.join(mainRoot(), 'studio', 'bible', 'bible.json'), {})?.phase?.open || 0) >= Number(phase);
  return Date.parse(until) <= now;
}

/** Does task a wait for b, by itself or through others? */
export const waitsFor = (a, b, holds = readHolds(), seen = new Set()) =>
  (holds[a]?.after || []).some((x) => x === b || (!seen.has(x) && seen.add(x) && waitsFor(x, b, holds, seen)));

/** Why a waiting task may not be started now, in words, or ''. */
export function holdReason(id, q, now = Date.now(), holds = readHolds()) {
  const h = holds[id];
  if (!h) return '';
  const done = new Set((q?.done || []).map((t) => t.id));
  const why = (x) => (x.why ? `: ${x.why}` : '');
  if (h.needsYes) return `an agent proposed it (${h.needsYes.by}): a planner or person agrees with npm run task -- yes ${id} --by <name>`;
  if (h.parked && !over(h.parked.until, done, now))
    return `parked by ${h.parked.by}${why(h.parked)}${h.parked.until ? ` (until ${h.parked.until})` : ''}`;
  if (h.held) return `held by ${h.held.by}${why(h.held)}`;
  if (h.until && Date.parse(h.until) > now) return `blocked until ${h.until}`;
  const after = (h.after || []).filter((x) => !done.has(x));
  return after.length ? `waits for ${after.join(', ')}` : '';
}

/** Who may hold, park or release work: a person, a Producer or Director session, or an agent outside the harness; never a worker. */
export function holdRefusal(by, env = process.env) {
  const role = String(env.STUDIO_ROLE || '').trim();
  if (!String(by || '').trim()) return 'Say who decides: --by <name>.';
  if (role && !DECIDER_ROLES.test(role) && role !== 'overseer')
    return `Refused: a ${role} session can't decide this; a person or a Producer or Director session can.`;
  const worker = [env.STUDIO_LOCK_OWNER, by].find((n) => n && WORKER_NAME.test(String(n).trim()));
  return worker ? `Refused: ${worker} is a worker agent; a person or a Producer or Director session decides this.` : '';
}
export const laneRefusal = holdRefusal;
/** May this agent put work straight on the board? Anyone else's task waits for a planner's or a person's yes. */
export const isDecider = (name, env = process.env) =>
  env.STUDIO_ROLE
    ? /^(director|producer|planner|overseer)$/i.test(env.STUDIO_ROLE)
    : !WORKER_NAME.test(String(name || '')) || /^planner/i.test(name);
/** What a person parked, only a person takes up again. */
export function unparkRefusal(id, { by = '', env = process.env } = {}) {
  const p = readHolds()[id]?.parked;
  const no = holdRefusal(by, env);
  if (no || !p) return no;
  return p.person && env.STUDIO_ROLE ? `Refused: ${p.by} parked it${p.why ? `: ${p.why}` : ''}. Ask them.` : '';
}

// ---- lanes: the files a task may change -----------------------------------------------------------------------------

export const laneList = (lane) => [
  ...new Set(
    (Array.isArray(lane) ? lane : String(lane || '').split(','))
      .map((p) => p.trim().replace(/\\/g, '/').replace(/^\.\//, '').replace(/\/+$/, ''))
      .filter((p) => p && !['none', 'all', '.'].includes(p)),
  ),
];
export const pathsClash = (a, b) => a === b || a.startsWith(`${b}/`) || b.startsWith(`${a}/`);
/** Do two lanes touch the same files? A task with no lane may touch any. */
export const lanesClash = (a, b) => {
  const [A, B] = [laneList(a), laneList(b)];
  return !A.length || !B.length || A.some((x) => B.some((y) => pathsClash(x, y)));
};
/** A task's lane: set by a planner, else as it was added. null: none. */
export function laneOf(id, events = readRecentEvents(20000)) {
  const h = readHolds()[id];
  if (h && 'lane' in h) return laneList(h.lane).join(',') || null;
  const m = events.findLast((e) => e.type === 'task.added' && e.task === id)?.meta || {};
  return laneList(m.lane || m.paths).join(',') || null;
}
