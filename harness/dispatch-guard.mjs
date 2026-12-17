/**
 * harness/dispatch-guard.mjs — which ready tasks the Line Producer hands out, and which session start is refused because
 * its task already waits for or rides in a train. Pure decisions over injected reads:
 *   planGuard      a chain-breaker that sits in a train holds only the tasks that wait on it (blocked_by_chain_breaker:
 *                  <id>); a lane-less ready task is parked (parked_laneless) and never holds the other builders; a ready
 *                  task in a train is skipped (refused_already_queued) unless it is a hand-back.
 *   queuedRefusal  the start gate's refusal of a task queued for or riding in a train, unless the train handed it back.
 * Switches: studio/game.json dispatch.chainScoped | parkLaneless | refuseQueued (on unless false; false: the old result).
 */
import fs from 'node:fs';
import path from 'node:path';
import { REPO_ROOT, STUDIO_STATE_DIR, readRecentEvents } from './event.mjs';
import { readJson, pidAlive } from './fsafe.mjs';
import { handBackKind } from './handback-kind.mjs';
import { signal as emitSignal } from './signals.mjs';

/** The dispatch switches from studio/game.json "dispatch": each true unless set to false. */
export function dispatchSwitches(root = REPO_ROOT, read = readJson) {
  const d = read(path.join(root, 'studio', 'game.json'), {})?.dispatch || {};
  const on = (k) => d[k] !== false;
  return { chainScoped: on('chainScoped'), autoLane: on('autoLane'), parkLaneless: on('parkLaneless'), refuseQueued: on('refuseQueued') };
}

const engineTrack = (t) => /^engine:/.test(String(t?.meta?.track || ''));
const inTrainWhy = (t) => /\btrain\b/i.test(String(t?.block?.why || ''));

/**
 * The plan's skips. f: the Line Producer's facts (lanes.unscoped, inTrain, handbacks: Set, dispatch: switches); ready,
 * order (spliced in place: skipped ids leave it), cbs (chainBreakers rows { task, waiting }), builders (running builder
 * sessions), target, byTask (Map). Returns { skip: [id], why: { id: reason }, scoped: Set(chain-breaker ids in a train) }.
 */
export function planGuard({ f = {}, ready = [], order = [], cbs = [], builders = [], target = 0, byTask = new Map(), cfg = null }) {
  const sw = cfg || f.dispatch || dispatchSwitches();
  const skip = [];
  const why = {};
  const add = (id, reason) => { if (!skip.includes(id)) skip.push(id); why[id] ||= reason; };
  const inTrain = f.inTrain || {};
  const handbacks = f.handbacks instanceof Set ? f.handbacks : new Set(f.handbacks || []);
  if (sw.refuseQueued) for (const t of ready) if (inTrain[t.id] && !handbacks.has(t.id)) add(t.id, 'refused_already_queued');
  const unscoped = new Set((f.lanes?.unscoped || []).map((u) => u.task));
  if (unscoped.size) {
    const laned = ready.some((t) => t.role === 'builder' && !unscoped.has(t.id) && !skip.includes(t.id));
    // Parked while any builder runs or other builder work is ready, whatever the pace; the old rule needed two slots.
    const otherWork = sw.parkLaneless ? builders.length > 0 || laned : target > 1 && (builders.length > 0 || laned);
    for (const id of unscoped) if (otherWork || engineTrack(byTask.get(id))) add(id, 'parked_laneless');
  }
  const scoped = new Set();
  if (sw.chainScoped) {
    for (const c of cbs) {
      const cb = byTask.get(c.task);
      if (!(inTrain[c.task] || (cb?.state === 'blocked' && inTrainWhy(cb)))) continue;
      scoped.add(c.task);
      for (const id of c.waiting || []) {
        const w = byTask.get(id);
        if (!w || why[id]) continue;
        if (w.state === 'ready') add(id, `blocked_by_chain_breaker:${c.task}`); else why[id] = `blocked_by_chain_breaker:${c.task}`;
      }
    }
  }
  for (const id of skip) { const i = order.indexOf(id); if (i >= 0) order.splice(i, 1); }
  return { skip, why, scoped };
}

// ---- the start gate's refusal ---------------------------------------------------------------------------------------

/**
 * Where a task waits for a train: { where: 'riding', train, engine } when a live train lock lists it, { where: 'queued',
 * train, engine } when a train queue holds it, else null. Reads .studio/locks/*train.lock and .studio/train/*queue.json.
 */
export function trainPlace(taskId, { stateDir = STUDIO_STATE_DIR, read = readJson, alive = pidAlive, list = fs.readdirSync } = {}) {
  if (!taskId) return null;
  const names = (dir) => {
    try { return list(dir).sort(); } catch (e) {
      if (e.code !== 'ENOENT') warn(`cannot list ${dir}: ${e.message}`);
      return [];
    }
  };
  for (const n of names(path.join(stateDir, 'locks'))) {
    const m = n.match(/^(?:([a-z][a-z0-9-]{1,30})-)?train\.lock$/);
    const h = m ? read(path.join(stateDir, 'locks', n), null) : null;
    if (!h || !alive(h.pid) || !(Array.isArray(h.lanes) && h.lanes.some((l) => (typeof l === 'string' ? l : l?.task) === taskId))) continue;
    return { where: 'riding', train: String(h.id || `${m[1] || 'merge'} train`), engine: m[1] || null };
  }
  for (const n of names(path.join(stateDir, 'train'))) {
    const m = n.match(/^(?:([a-z][a-z0-9-]{1,30})-)?queue\.json$/);
    const q = m ? read(path.join(stateDir, 'train', n), []) : null;
    const e = Array.isArray(q) ? q.find((x) => x?.task === taskId) : null;
    if (e) return { where: 'queued', train: `${m[1] || 'merge'} queue`, engine: m[1] || null, branch: e.branch || null };
  }
  return null;
}

const QUEUED_EVENT = /^task\.(train\.[\w-]+\.queued|train\.queued|done\.queued)$/;
/**
 * Did a train hand this task back for a fix since it was last queued? The newest task.paused after the newest queueing
 * event carries a train's cause (meta.handBackCause: a red, a conflict, its own tests, a ratchet). A claim that ran out
 * or a session's own note is no hand-back: the train still lands that work.
 */
export function trainHandBack(taskId, events = []) {
  const mine = events.filter((e) => e?.task === taskId);
  let queuedAt = -1;
  mine.forEach((e, i) => { if (QUEUED_EVENT.test(String(e.type || ''))) queuedAt = i; });
  const back = mine.slice(queuedAt + 1).filter((e) => e.type === 'task.paused').pop();
  if (!back) return false;
  return Boolean(back.meta?.handBackCause) || ['own-tests', 'ratchet'].includes(handBackKind(back, events));
}

const said = new Set();
function warn(msg) { process.stderr.write(`[dispatch-guard] ${msg}\n`); }

/**
 * The start gate's check: null when the task may start, else { why, where, train }. Emits refused_already_queued once per
 * task, place and train in this process (a supervisor asks every pass). deps: { place, events, signal, cfg, root }.
 */
export function queuedRefusal({ task, agent = null, root = REPO_ROOT, deps = {} } = {}) {
  if (!task) return null;
  const sw = deps.cfg || dispatchSwitches(root);
  if (!sw.refuseQueued) return null;
  const at = (deps.place || trainPlace)(task);
  if (!at) return null;
  let events = deps.events;
  if (!events) {
    try { events = readRecentEvents(20000); } catch (e) { warn(`events unreadable (${e.message}): no hand-back assumed`); events = []; }
  }
  if (trainHandBack(task, events)) return null;
  const why = at.where === 'riding'
    ? `${task} rides in ${at.train}, which is landing it now: a session on it would redo landed work (the train hands it back if it is red)`
    : `${task} is queued for the next train (${at.train}${at.branch ? `, branch ${at.branch}` : ''}): its work is done; `
      + `the train lands it or hands it back (npm run task -- train leave ${task} --by <name> takes it out first)`;
  const key = `${task}|${at.where}|${at.train}`;
  if (!said.has(key)) {
    said.add(key);
    const meta = { task, where: at.where, train: at.train, agent };
    (deps.signal || emitSignal)('refused_already_queued', meta, { task, agent: agent || 'harness', msg: why.slice(0, 300) });
  }
  return { why, where: at.where, train: at.train };
}

/** queuedRefusal as a yes/no for a relaunch that bypasses the start gate (a refresh continuing on its task). */
export const queued = (task, agent = null) => Boolean(queuedRefusal({ task, agent }));
