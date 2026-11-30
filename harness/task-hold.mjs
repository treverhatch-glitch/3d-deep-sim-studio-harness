/**
 * harness/task-hold.mjs — why a waiting task must not start yet, and which folder (lane) it works in.
 *   npm run task -- add "…" --after T-011[,T-012]          waits until those tasks are done
 *   npm run task -- block T-020 --until T-011|2026-10-22T09:00 --by <name> [--why "…"]
 *   npm run task -- park T-020 --by <name> --why "…"  |  unpark T-020 --by <name>   parked: never starts until unparked
 *   npm run task -- lane T-020 game/next-floor/src/floors --by <name>   (or "none" to clear it)
 *   npm run task -- hold T-020 --by <name> --why "…" | unhold T-020 --by <name>   held for landing: no claim clock
 *   npm run agent -- stop|pause <agent>                      the task can't restart for STUDIO_STOP_COOLDOWN_MIN (15)
 * The supervisor, `task next` and `task start` ask holdReason() first. Holds live in studio/task-holds.json. A task's
 * lane: `task lane`, else `--lane` at add, else its part (sim → cartridges/<game>, renderer → game/<game> or
 * web/<game>); a builder with no lane works on the whole game, so no other builder runs beside it.
 */
import fs from 'node:fs';
import path from 'node:path';
import { REPO_ROOT, STUDIO_STATE_DIR, emitEvent, readRecentEvents } from './event.mjs';
import { activeGame, isTemplateCartridge } from './cartridge.mjs';
import { isFixTask, trunkState } from './baseline.mjs';
import { withFileLock, writeAtomic, pidAlive } from './fsafe.mjs';
import { OUTSIDE_ROLE, OUTSIDE_HOLD } from './outside.mjs';
import { WORKER_NAME, DECIDER_ROLES, ownerStandInRole } from './permission.mjs';
import { ownerType } from './reclassify.mjs';
import { entryPath, hasRegion, listsClash } from './lane-regions.mjs';
import { sameBlocker, attemptsRefuse } from './attempts.mjs';
import { hhmm, readJsonOrNull as readJ, gitInDirOf, short8 } from './helpers.mjs';
import { mainRoot } from './worktree.mjs';
import { holdWhy } from './train-hold.mjs';
import { engineTask, engineTarget, engineRepo } from './engine-tracks.mjs';
import { listLocks, release } from './lock.mjs';
import { pinnedTask } from './task-pin.mjs';
import { engineLaneFromText } from './lane-infer.mjs'; // a cycle (attempts.mjs reads the holds): only called at run time

export const HOLDS_FILE = path.join(REPO_ROOT, 'studio', 'task-holds.json');
export const STOP_COOLDOWN_MIN = () => Number(process.env.STUDIO_STOP_COOLDOWN_MIN ?? 15);

export function readHolds() {
  try {
    return JSON.parse(fs.readFileSync(HOLDS_FILE, 'utf8')).tasks || {};
  } catch {
    return {};
  }
}
/**
 * 2.90 (a): the proposals in studio/proposed.json as { open: Set of ids, became: Map id -> task id }. Read here, not
 * imported (harness/proposed.mjs imports this file); kept until the file's time or size changes.
 */
let proposalCache = { key: '', v: { open: new Set(), became: new Map() } };
export function proposalState(file = path.join(REPO_ROOT, 'studio', 'proposed.json')) {
  let key = '';
  try { const s = fs.statSync(file); key = `${file}:${s.mtimeMs}:${s.size}`; } catch { return { open: new Set(), became: new Map() }; }
  if (key === proposalCache.key) return proposalCache.v;
  const items = (readJ(file)?.items || []).filter((i) => i && /^P-\d+$/.test(String(i.id)));
  const v = { open: new Set(items.filter((i) => !i.promoted && !i.dropped).map((i) => String(i.id))), became: new Map(items.filter((i) => typeof i.promoted === 'string').map((i) => [String(i.id), i.promoted])) };
  proposalCache = { key, v };
  return v;
}
function writeHolds(tasks) {
  // 2.57.0 (PU-16): replaced whole, so a reader never sees half of it.
  writeAtomic(HOLDS_FILE, `${JSON.stringify({ tasks }, null, 2)}\n`);
}
/**
 * 2.57.0 (PU-16, P-041): read, change and write the holds under one lock (.studio/locks/holds.mutex): ten parks at
 * the same moment used to keep one. `fn(all)` changes the map in place; its return value is returned. A holds file
 * that is there but unreadable is copied aside (studio/task-holds.json.unreadable-<time>) before it is replaced.
 */
export function updateHolds(fn) {
  return withFileLock('holds', () => {
    let all = {};
    let raw = null;
    try { raw = fs.readFileSync(HOLDS_FILE, 'utf8'); } catch { /* none yet */ }
    if (raw !== null) {
      try {
        all = JSON.parse(raw).tasks || {};
      } catch {
        try { fs.writeFileSync(`${HOLDS_FILE}.unreadable-${new Date().toISOString().replace(/[-:.]/g, '')}`, raw); } catch { /* best effort */ }
        console.warn('[holds] studio/task-holds.json was unreadable; a copy was kept beside it and it starts empty');
      }
    }
    const out = fn(all);
    writeHolds(all);
    return out;
  }, { dir: path.join(STUDIO_STATE_DIR, 'locks'), what: 'The task holds (studio/task-holds.json)' });
}
/** Merge fields into one task's hold; a null value removes that field. */
export function setHold(id, patch, { by = 'producer', msg = '', meta = null } = {}) {
  const h = updateHolds((all) => {
    const one = { ...(all[id] || {}) };
    for (const [k, v] of Object.entries(patch)) {
      if (v === null || v === undefined || (Array.isArray(v) && !v.length)) delete one[k];
      else one[k] = v;
    }
    if (Object.keys(one).length) all[id] = one;
    else delete all[id];
    return one;
  });
  // 2.78.1 (g): meta (a stack's { after, via }) rides on the event, so the Planning Room can say why later.
  if (msg) emitEvent({ type: 'task.hold', agent: by, task: id, msg, ...(meta ? { meta } : {}) });
  return h;
}

const doneIds = (q) => new Set(q.done.map((t) => t.id));
/** The tasks a task's "after" hold still waits for (not done; a chain tail does not wait for its own chain). */
export const afterWaits = (taskId, q, holds = readHolds()) => (holds[taskId]?.after || []).filter((id) => !doneIds(q).has(id) && !(holds[taskId]?.chainTail?.chain || []).includes(id));
/**
 * 3.00 (k): a stacked task: its engine worktree was cut from a queued lane's head (holds[id].stackedOn { task, engine,
 * branch, head }), and it waits for that lane (task after). The stack holds while the base is on its --after list.
 */
export const stackOf = (taskId, holds = readHolds()) => { const s = holds[taskId]?.stackedOn; return s?.task && (holds[taskId].after || []).includes(s.task) ? s : null; };
const queuedIn = (root, engine) => { const q = readJ(path.join(root, '.studio', 'train', `${engine}-queue.json`)); return Array.isArray(q) ? q.filter((e) => e?.task) : []; };
/** Where a stack's base is: landed (its head is on the target), queued, parked, closed (done, not landed) or handed back. */
export function baseState(st, q, holds = readHolds(), root = mainRoot()) {
  try {
    const repo = engineRepo(st.engine, { root });
    const target = engineTarget(st.engine, { root }).cfg?.target;
    if (repo && target && gitInDirOf(repo)('merge-base', '--is-ancestor', st.head, `refs/heads/${target}`).status === 0) return 'landed';
  } catch { /* not landed as far as can be told */ }
  if (queuedIn(root, st.engine).some((e) => e.task === st.task)) return 'queued';
  if (holds[st.task]?.parked && !parkOver(holds[st.task].parked.until, doneIds(q || { done: [] }))) return 'parked';
  return (q?.done || []).some((t) => t.id === st.task) ? 'closed' : 'handed back';
}
/** The task-after waits that hold a start: a stack base waiting frozen in a queue (or landed) does not. */
const startWaits = (taskId, q, holds) => { const st = stackOf(taskId, holds); const w = afterWaits(taskId, q, holds); return st && w.includes(st.task) && ['queued', 'landed'].includes(baseState(st, q, holds)) ? w.filter((x) => x !== st.task) : w; };
/** 3.00 (k): the line the board, the brief and `train status` give a stacked task; '' when it is not stacked. */
export function stackLine(taskId, q, holds = readHolds(), root = mainRoot(), state = null) {
  const st = stackOf(taskId, holds);
  if (!st) return '';
  const b = st.task;
  const s = state || baseState(st, q, holds, root);
  if (s === 'landed') return `${taskId} was built on ${b}, which has landed: it lands like any other lane.`;
  if (s === 'queued') return `${taskId} is built on ${b} (queued for the ${st.engine} train at ${short8(st.head)}): do not rebase; it lands after ${b}, in the same train when ${b} goes first. If ${b} is handed back you will be told.`;
  const end = `a person can end the stack (npm run task -- after ${taskId} --remove ${b} --by <name>; it then lands with ${b}'s commits)`;
  if (s === 'parked') return `${taskId} is built on ${b}, which is parked: it waits; it lands after ${b} once ${b} is queued again, or ${end}.`;
  if (s === 'closed') return `${taskId} is built on ${b}, which was closed without landing the commits ${taskId} holds (${short8(st.head)}): it waits; ${end}, or it is rebuilt on the target.`;
  return `${taskId} is built on ${b}, which was handed back: it waits until ${b} is queued again and lands after it; if ${b}'s fix changes the same lines, the train says so and npm run engine -- merge ${taskId} brings it in.`;
}
/**
 * 3.00 (k): why a queued lane must not land now (the train's pick, its land-run check and `train status`), or ''.
 * `order`: the lanes (or tasks) in this pick, in landing order. A stack base counts as there when it has landed, or is
 * queued and comes earlier in `order`: a stacked lane never lands on a tree that does not hold its base.
 */
export function laneWaits(taskId, board, order = null, holds = readHolds(), root = mainRoot()) {
  const th = holdWhy(holds[taskId]); // 3.20 (h): a train hold or a time block
  if (th) return th;
  const w = afterWaits(taskId, board, holds);
  const st = stackOf(taskId, holds);
  if (!st) return w.length ? `waits for ${w.join(', ')} (task after)` : '';
  const pos = (t) => (order || []).findIndex((x) => (x?.task ?? x) === t);
  const s = baseState(st, board, holds, root);
  const there = s === 'landed' || (s === 'queued' && pos(st.task) >= 0 && pos(st.task) < pos(taskId));
  if (!there) return s === 'queued' ? `waits for ${st.task} (task after; it is built on it)` : stackLine(taskId, board, holds, root, s).replace(/\.$/, '');
  const rest = w.filter((x) => x !== st.task);
  return rest.length ? `waits for ${rest.join(', ')} (task after)` : '';
}
/** 3.00 (k): engines.<x>.stackDepth, how many queued lanes a stack may stand on (1; 0 turns stacking off). */
export const stackDepthOf = (engine, root = mainRoot()) => { const v = Number(engineTarget(engine, { root }).cfg?.stackDepth ?? 1); return Number.isFinite(v) && v >= 0 ? Math.floor(v) : 1; };
/** 3.00 (k): how deep a stack on queued lane `base` would stand (1: base is not built on a lane that waits to land). */
const depthOn = (base, q, holds, root) => { let d = 1; for (let at = base; d < 9; d += 1) { const s = stackOf(at, holds); if (!s || baseState(s, q, holds, root) === 'landed') break; at = s.task; } return d; };
/** 3.00 (k): can a new task of `engine` be built on `other` now (frozen in that engine's queue, within the depth)? */
export const stackableOn = (other, engine, { q = null, holds = readHolds(), root = mainRoot() } = {}) => Boolean(engine) && queuedIn(root, engine).some((e) => e.task === other) && depthOn(other, q, holds, root) <= stackDepthOf(engine, root);
/**
 * 3.00 (k): the queued lane a new engine task is built on: the one lane frozen in its engine's queue whose folders meet
 * its own, within engines.<x>.stackDepth; only while the task's engine branch does not exist yet. { base, engine,
 * branch, head, depth } | { not: why it starts from the target as before } | null (no queued lane meets it).
 */
export function stackFor(taskId, { q, lane, holds = readHolds(), events = readRecentEvents(20000), root = mainRoot() } = {}) {
  const rec = engineTask(taskId, { root, events });
  const mine = lane === undefined ? laneOf(taskId, events, holds) : lane;
  if (!rec?.engine || !mine) return null;
  const hits = queuedIn(root, rec.engine).filter((e) => e.task !== taskId && e.head && (() => { const l = laneOf(e.task, events, holds); return Boolean(l) && lanesClash(l, mine); })());
  if (!hits.length) return null;
  const repo = engineRepo(rec.engine, { root });
  const branch = rec.branch || `${rec.engine}/${String(taskId).toLowerCase()}`;
  if (!repo || gitInDirOf(repo)('rev-parse', '--verify', '--quiet', `refs/heads/${branch}`).status === 0) return null;
  // Several: one of them must hold the others (a stack on them), so its branch has all their work.
  const under = (t) => { const out = []; for (let s = stackOf(t, holds); s && out.length < 9; s = stackOf(s.task, holds)) out.push(s.task); return out; };
  const e = hits.find((h) => hits.every((x) => x === h || under(h.task).includes(x.task)));
  if (!e) return { not: `its folders are in ${hits.length} queued lanes (${hits.map((x) => x.task).join(', ')}) that are not built on each other; a stack has one base, so it starts from the target as before` };
  const depth = depthOn(e.task, q, holds, root);
  const max = stackDepthOf(rec.engine, root);
  if (depth > max) return { not: `${e.task} is itself built on a queued lane, and engines.${rec.engine}.stackDepth is ${max}: it starts from the target as before` };
  return { base: e.task, engine: rec.engine, branch: e.branch, head: e.head, depth };
}
/** 3.00 (k): record the stack once the worktree is cut from the base: the task waits for it (task after). */
export function recordStack(taskId, plan, by = 'launcher') {
  const after = [...new Set([...(readHolds()[taskId]?.after || []), plan.base])];
  return setHold(taskId, { after, stackedOn: { task: plan.base, engine: plan.engine, branch: plan.branch, head: plan.head, depth: plan.depth, at: new Date().toISOString() } }, { by, msg: `${taskId} is built on ${plan.base} (queued, ${plan.branch} at ${short8(plan.head)}): its engine worktree starts from that branch and it lands after ${plan.base}`, meta: { after, via: 'stack' } });
}
/**
 * 3.00 (k): a lane frozen in an engine queue lets go of its folder claims (its branch no longer changes), so a new task on
 * those folders can start, built on it. Only the path claims of its owners (and its task claim's) that meet the lane.
 */
export function releaseFrozenPaths(taskId, owners = [], { lane = laneOf(taskId) } = {}) {
  if (!lane) return [];
  const locks = listLocks();
  const who = new Set([...owners, locks.find((l) => l.key === `task:${taskId}`)?.owner].filter(Boolean));
  const out = [];
  for (const l of locks) if (who.has(l.owner) && l.key.startsWith('path:') && lanesClash(l.key.slice(5), lane) && release(l.key, l.owner).released) out.push(l.key);
  return out;
}
/** 2.77.3 (B-115): a clock time as UTC with the zone named, like every other time the studio prints. */
export const utcHm = (iso) => `${new Date(iso).toISOString().slice(11, 16)} UTC`;

/**
 * A park with --until ends by itself (Jed's run: tasks parked "until Phase 2" stayed parked 5 h after it
 * opened): a task id (done), phase:N (Phase N is open in the Game Bible), or a time.
 */
export function parkOver(until, done, now = Date.now()) {
  if (!until) return false;
  if (/^[A-Z]+-\d+$/.test(until)) return done.has(until);
  const ph = String(until).match(/^phase:(\d+)$/i);
  if (ph) {
    try {
      return (JSON.parse(fs.readFileSync(path.join(REPO_ROOT, 'studio', 'bible', 'bible.json'), 'utf8')).phase?.open || 0) >= Number(ph[1]);
    } catch {
      return false;
    }
  }
  const t = Date.parse(until);
  return Number.isFinite(t) && t <= now;
}

/**
 * 2.60.1 (B-39): a task whose lane is waiting to land on purpose: held (`task hold`, by a Producer, Director or an
 * outside agent such as a merge conductor) or queued for the merge train (`task done --train`). Its claim clock doesn't
 * run and no rescue is filed for it. Returns { via: 'hold'|'train', by, why, at } or null.
 */
export function heldForLanding(taskId, { holds = readHolds(), queue = null } = {}) {
  const h = holds[taskId]?.held;
  if (h) return { via: 'hold', by: h.by || 'someone', why: h.why || '', at: h.at || null };
  let q = queue;
  if (!q) { try { q = JSON.parse(fs.readFileSync(path.join(STUDIO_STATE_DIR, 'train', 'queue.json'), 'utf8')); } catch { q = []; } }
  const e = Array.isArray(q) ? q.find((x) => x?.task === taskId) : null;
  if (e) return { via: 'train', by: e.agent || 'the merge train', why: `queued for the merge train${e.at ? ` since ${String(e.at).slice(0, 16)}` : ''}`, at: e.at || null };
  // 2.78.1 (f, B-121): the supervisor launched a builder on a task that was in a Unity train (its branch in the engine
  // queue, the train landing it). Every train counts: each engine's queue (.studio/train/<engine>-queue.json) and every
  // running train's lanes (.studio/locks/train.lock, <engine>-train.lock; a live holder only). Not with a given queue
  // (a caller asking about the web queue alone).
  return queue ? null : inAnyTrain(taskId);
}

/**
 * 2.78.1 (f, B-121): the train a task is in, other than the web queue: { via: 'train', engine, by, why, at } or null.
 * Reads .studio/train/<engine>-queue.json and the train locks' "lanes" (a lock whose process is gone doesn't count).
 * Never throws.
 */
export function inAnyTrain(taskId, { stateDir = STUDIO_STATE_DIR } = {}) {
  const alive = pidAlive;
  let names = [];
  try { names = fs.readdirSync(path.join(stateDir, 'train')); } catch {}
  for (const n of names.sort()) {
    const m = n.match(/^([a-z][a-z0-9-]{1,30})-queue\.json$/);
    if (!m) continue;
    const q = readJ(path.join(stateDir, 'train', n));
    const e = Array.isArray(q) ? q.find((x) => x?.task === taskId) : null;
    if (e) return { via: 'train', engine: m[1], branch: e.branch || null, head: e.head || null, by: e.agent || `the ${m[1]} train`, why: `queued for the ${m[1]} train${e.branch ? ` (branch ${e.branch})` : ''}${e.at ? ` since ${String(e.at).slice(0, 16)}` : ''}`, at: e.at || null };
  }
  let locks = [];
  try { locks = fs.readdirSync(path.join(stateDir, 'locks')); } catch {}
  for (const n of locks.sort()) {
    const m = n.match(/^(?:([a-z][a-z0-9-]{1,30})-)?train\.lock$/);
    if (!m) continue;
    const h = readJ(path.join(stateDir, 'locks', n));
    if (!h || !alive(h.pid) || !(Array.isArray(h.lanes) && h.lanes.some((l) => (typeof l === 'string' ? l : l?.task) === taskId))) continue;
    const which = m[1] ? `the ${m[1]} train` : 'the merge train';
    return { via: 'train', engine: m[1] || null, by: h.by || which, why: `in ${which}${h.id ? ` ${h.id}` : ''}, which is landing it now`, at: h.at ? new Date(Number(h.at) || Date.parse(h.at)).toISOString() : null };
  }
  return null;
}
export const heldWords = (h) => (h.via === 'train' ? h.why : `held for landing by ${h.by}${h.why ? `: ${h.why}` : ''}`);

/** Who may hold a lane: a person, a Producer or Director session, or an agent outside the harness; never a worker. */
export function holdRefusal(by, env = process.env, { workerName = WORKER_NAME, deciders = DECIDER_ROLES } = {}) {
  const role = String(env.STUDIO_ROLE || '').trim();
  const owner = String(env.STUDIO_LOCK_OWNER || '').trim();
  if (!String(by || '').trim()) return 'Say who holds it: --by <name>.';
  if (role && !deciders.test(role)) return `Refused: a launched ${role} session can't hold a lane; a Producer or Director session, a person, or an agent outside the harness (a merge conductor) can.`;
  const worker = [owner, String(by).trim()].find((n) => n && workerName.test(n));
  if (worker) return `Refused: ${worker} is a worker agent; a Producer or Director session, a person, or an agent outside the harness (a merge conductor) holds lanes.`;
  return null;
}

/**
 * 2.78.1 (B-123): who may set a task's lane (`task lane <ID> <folders> --by <name>`): a person, the orchestrator (an agent
 * outside the harness), a Producer or Director session, or the Line Producer's pass; never a worker (a launched builder,
 * qa, … session, or a worker's name in --by or STUDIO_LOCK_OWNER): a worker re-scoping its own or another task would
 * decide which builders run beside it. 3.00 (b): a pinned planner may for the parts of the task it splits. The refusal or null.
 */
export function laneRefusal(by, env = process.env, { workerName = WORKER_NAME, deciders = DECIDER_ROLES, task = null, broad = false, events = null, holds = null } = {}) {
  const role = String(env.STUDIO_ROLE || '').trim();
  const owner = String(env.STUDIO_LOCK_OWNER || '').trim();
  // 3.00 (b): a planner session sets the track and lane of the children of the task it was given to split, and nothing else.
  if (task && (/^planner$/i.test(role) || (!role && /^planner(-|_|\d|$)/i.test(owner)))) {
    const evs = events || readRecentEvents(20000);
    const parent = plannerSplits(env, evs);
    if (parent && task !== parent && splitParentOf(task, evs, holds || readHolds()) === parent) return broad ? `Refused: a planner sets a part of ${parent} to named folders only; the whole game ("all"/"none") or a --wide lane is a person's or the Producer's call.` : null;
  }
  if (role && !deciders.test(role)) return `Refused: a launched ${role} session can't set a task's lane; a person, the orchestrator, or a Producer or Director session can (npm run task -- lane <ID> <folders> --by <you>). Hand the task back with a note naming the folders instead (npm run task -- pause <ID> --note "…").`;
  const worker = [owner, String(by || '').trim()].find((n) => n && workerName.test(n));
  if (worker) return `Refused: ${worker} is a worker agent; a person, the orchestrator, or a Producer or Director session sets lanes.`;
  return null;
}

/** The task a pinned planner session was given to split (its task's meta.splits, or a "Split T-x into" title), or null. */
export function plannerSplits(env = process.env, events = readRecentEvents(20000)) {
  const pin = pinnedTask(env);
  const added = pin ? events.filter((e) => e.type === 'task.added' && e.task === pin).pop() : null;
  return added ? added.meta?.splits || (String(added.msg || '').match(/\): Split (T-\d+) into\b/) || [])[1] || null : null;
}

/** The task a child was split from: the parent whose split lists it, else the --split-of it was added with; null for none. */
export function splitParentOf(id, events = readRecentEvents(20000), holds = readHolds()) {
  const listed = Object.keys(holds).find((p) => (holds[p]?.split?.children || []).includes(id));
  return listed || events.filter((e) => e.type === 'task.added' && e.task === id).pop()?.meta?.splitOf || null;
}

/**
 * Who parked a task, as a rank: owner (4) > orchestrator (3) > producer/director (2) > anyone else (1). A launched
 * session's rank comes from STUDIO_ROLE (--by can't raise it); otherwise STUDIO_LOCK_OWNER, else --by: opus-N or
 * orchestrator-N is the orchestrator, producer-N and director-N those roles, no name or the owner's proxy is the owner.
 * The owner's stand-ins (permission.mjs ownerStandInRole) rank as the owner.
 */
export function parkRank({ by = '', env = process.env } = {}) {
  const role = String(env.STUDIO_ROLE || '').trim().toLowerCase();
  const name = String(env.STUDIO_LOCK_OWNER || by || '').trim().toLowerCase();
  const byRole = (r) => (r === 'orchestrator' ? 3 : r === 'producer' || r === 'director' ? 2 : 1);
  if (role) return { rank: byRole(role), role };
  const standIn = ownerStandInRole({ by, env });
  if (standIn) return { rank: 4, role: standIn };
  if (/^(opus|orchestrator)(-|_|\d|$)/.test(name)) return { rank: 3, role: 'orchestrator' };
  if (/^(producer|director)(-|_|\d|$)/.test(name)) return { rank: 2, role: name.startsWith('d') ? 'director' : 'producer' };
  if (WORKER_NAME.test(name)) return { rank: 1, role: 'builder' };
  const person = !String(env.STUDIO_LOCK_OWNER || '').trim() && !['CLAUDECODE', 'AI_AGENT', 'CODEX_SANDBOX', 'GEMINI_CLI'].some((k) => String(env[k] || '').trim());
  return person ? { rank: 4, role: 'owner' } : { rank: 2, role: 'agent' };
}
const RANK_NAME = { 4: 'the owner', 3: 'the orchestrator', 2: 'a producer/director', 1: 'an agent' };

/** A refusal when the park was made by a higher rank than the caller, naming who parked it and why; else null. Old parks (no rank) never refuse. */
export function unparkRefusal(taskId, { by = '', env = process.env, holds = readHolds() } = {}) {
  const p = holds[taskId]?.parked;
  if (!p || !(p.rank > 0)) return null;
  const me = parkRank({ by, env });
  if (me.rank >= p.rank) return null;
  return `Refused: ${taskId} was parked by ${p.by || 'someone'} (${RANK_NAME[p.rank] || 'a higher rank'})${p.why ? `: ${p.why}` : ''}${p.note ? ` [don't unpark until: ${p.note}]` : ''}${p.until ? ` [until ${p.until}]` : ''}. Undoing it takes the same rank or higher (${RANK_NAME[p.rank] || 'a higher rank'}); you are ${RANK_NAME[me.rank]}. Ask ${p.by || 'them'}.`;
}

/**
 * 2.95 (d): why a task whose branch is queued for an engine train gets no new session while it waits for another task
 * (task after): the train leaves the branch out, so a session would find nothing to do. Null when it is not both.
 */
export function queuedHeldWhy(taskId, q, holds = readHolds()) {
  const wait = afterWaits(taskId, q, holds);
  if (!wait.length || !inAnyTrain(taskId)?.engine) return null;
  const w = wait.join(', ');
  return `it waits for ${w} (task after); its branch stays queued; no session is started until ${w} closes`;
}

/** Why this task can't start now, or null. `q` is parseNextQueue(). */
export function holdReason(taskId, q, now = Date.now(), holds = readHolds(), role = null) {
  // 2.54.0 (PU-06): a red trunk starts only fix tasks (work in progress carries on).
  if (q && !q.inProgress?.some((t) => t.id === taskId)) {
    const t = [...(q.backlog || [])].find((x) => x.id === taskId);
    if (t && t.role === 'builder' && !isFixTask(t, ownerType)) {
      const tr = trunkState();
      if (tr.red) return `the game's trunk is red (${tr.why}); only fix tasks start until it is green (npm run task -- trunk green --by <name>)`;
    }
  }
  // 2.60.1 (B-39): a rescue for a lane that is held or queued for the train would send a builder into mid-integration work.
  const rt = q ? [...(q.backlog || []), ...(q.inProgress || [])].find((x) => x.id === taskId) : null;
  if (rt?.role === OUTSIDE_ROLE) return OUTSIDE_HOLD; // 3.10 (p): outside work starts no session (harness/outside.mjs)
  const stuck = rt && !q.inProgress?.some((x) => x.id === taskId) ? (String(rt.title || '').match(/^Rescue:\s*(T-\d+)\b/) || [])[1] : null;
  if (stuck) {
    const hl = heldForLanding(stuck, { holds });
    if (hl) return `a rescue for ${stuck}, which is ${heldWords(hl)}; it closes when ${stuck} lands`;
  }
  const qh = queuedHeldWhy(taskId, q, holds);
  if (qh) return qh;
  // 2.98 (c): a task split into parts (task split) starts no session; it closes by itself when its parts are done.
  const parts = q && !q.inProgress?.some((x) => x.id === taskId) ? (holds[taskId]?.split?.children || []).filter((c) => !(q.done || []).some((t) => t.id === c)) : [];
  if (parts.length) return `it is split into ${parts.join(', ')}: work on those; it closes by itself when they are done`;
  // 2.77.0 (P9.2): a task whose lane is queued for the merge train (checked, maybe released) doesn't start again: a new
  // session would fork its lane and re-queue it (builder-p77a on T-134). Work in progress (its claim) carries on.
  if (!q?.inProgress?.some((x) => x.id === taskId)) {
    const tq = heldForLanding(taskId, { holds: {} });
    if (tq?.via === 'train' && tq.engine) return `${tq.why}: it counts as in progress until that train lands it or hands it back (npm run task -- train status --engine ${tq.engine})`;
    if (tq?.via === 'train') return `${tq.why}; it lands with the next train (npm run task -- train leave ${taskId} --by <name> takes it out first)`;
  }
  // 2.81 (b1): the attempt ledger (harness/attempts.mjs): the last failed hand-back's signature (reason, main's tip,
  // what it waits for) is the same as the current facts' one, so a new session would meet the same wall. Last in order:
  // a park, a wait or a hold names itself first. Work in progress (its claim) carries on.
  const sameWall = () => {
    if (!attemptsRefuse() || q?.inProgress?.some((x) => x.id === taskId)) return null; // record mode: offered last, never refused
    try {
      const s = sameBlocker(taskId, { holds, done: q ? doneIds(q) : new Set() });
      return s.same ? `same blocker as attempt ${s.n} (${s.reasonKey || 'no reason'}): main unchanged since ${String(s.mainTip || '').slice(0, 7)} and nothing it waits for landed; fix it or npm run task -- unblock ${taskId} --by <name>` : null;
    } catch { return null; }
  };
  // 2.90 (a): a task whose title or --after list names a proposal waits while it is a proposal, then for the task it became.
  if (rt && !q.inProgress?.some((x) => x.id === taskId) && !/^(producer|director|planner|human)$/i.test(String(rt.role || ''))) {
    const ps = proposalState();
    const named = [...new Set([...(String(rt.title || '').match(/\bP-\d+\b/g) || []), ...(holds[taskId]?.after || []).filter((x) => /^P-\d+$/.test(x))])];
    const open = named.filter((p) => ps.open.has(p));
    if (open.length) return `waits for ${open.join(', ')}, still a proposal (studio/proposed.json): the Producer promotes it with npm run task -- promote ${open.join(',')} --by <name>`;
    const became = named.filter((p) => ps.became.has(p) && !doneIds(q).has(ps.became.get(p))).map((p) => `${ps.became.get(p)} (was ${p})`);
    if (became.length) return `waits for ${became.join(', ')}`;
  }
  const h = holds[taskId];
  if (!h) return sameWall();
  const done = doneIds(q);
  if (h.held && !q?.inProgress?.some((x) => x.id === taskId)) return `${heldWords({ via: 'hold', ...h.held })} (npm run task -- unhold ${taskId} --by <name>)`;
  if (h.needsYes) return `an agent-proposed mechanic; it starts when the dev says yes (npm run task -- yes ${taskId} --by <dev>)`;
  if (h.parked && !parkOver(h.parked.until, done, now)) return `parked by ${h.parked.by}${h.parked.why ? `: ${h.parked.why}` : ''}${h.parked.until ? ` (until ${h.parked.until})` : ''}${h.parked.note ? ` (don't unpark until: ${h.parked.note})` : ''}`;
  // 2.67.0 (f): a chain tail (filed by the merge train) is stacked on the chain it fixes, which waits for it: that
  // --after orders the landing (harness/train-deps.mjs), it doesn't hold the tail's start.
  const waiting = startWaits(taskId, q, holds);
  if (waiting.length) return `waits for ${waiting.join(', ')}`;
  if (h.until && Date.parse(h.until) > now) return `blocked until ${hhmm(h.until)}${h.why ? `: ${h.why}` : ''}`;
  // 2.77.3 (B-115): a stop's cooldown keeps the stopped role from restarting at once; another role (a reviewer) can start.
  if (h.cooldownUntil && Date.parse(h.cooldownUntil) > now && !(role && h.cooldownRole && role !== h.cooldownRole)) return `stopped by ${h.cooldownBy || 'someone'}; can restart after ${utcHm(h.cooldownUntil)}`;
  return sameWall();
}

/**
 * Who a waiting task waits on, and why (2.30, J10): every "waiting on" names an owner.
 * Returns null when the task can start.
 */
export function holdOwner(taskId, q, now = Date.now(), holds = readHolds(), holders = new Map()) {
  const why = holdReason(taskId, q, now, holds);
  if (!why) return null;
  if (/trunk is red/.test(why)) return { owner: 'the trunk fix', why };
  if (/still a proposal/.test(why)) return { owner: 'the Producer', why };
  const h = holds[taskId] || {};
  if (h.needsYes) return { owner: 'the dev', why };
  if (h.parked && !parkOver(h.parked.until, doneIds(q), now)) return { owner: h.parked.by || 'the Producer', why };
  const waiting = startWaits(taskId, q, holds);
  if (waiting.length) return { owner: holders.get(waiting[0]) || (q.inProgress.some((t) => t.id === waiting[0]) ? 'its builder' : 'the queue (not started yet)'), why };
  if (h.cooldownUntil && Date.parse(h.cooldownUntil) > now) return { owner: h.cooldownBy || 'the Producer', why };
  return { owner: h.by || 'the clock', why };
}

/** The game's folders, for lanes inferred from --part. */
export function gameFolders() {
  const name = activeGame().name;
  if (!name || isTemplateCartridge(name)) return { sim: null, renderer: null, name };
  const rel = (p) => (fs.existsSync(path.join(REPO_ROOT, p)) ? p : null);
  const renderer = rel(`game/${name}`) || rel(`web/${name}`);
  // 2.30l: a web game keeps its sim beside the renderer (web/<game>/sim) when it has no cartridge.
  return { name, sim: rel(`cartridges/${name}`) || (renderer ? rel(`${renderer}/sim`) : null), renderer };
}

/**
 * A lane's entries as written (2.78.2: an entry may name a region of a file, path/sim.ts#symbol or #L120-L340,
 * harness/lane-regions.mjs). What a lane is stored as (`task lane`, --paths) and what the region-aware checks read.
 */
export const laneEntries = (lane) => [...new Set((Array.isArray(lane) ? lane : String(lane || '').split(','))
  .map((p) => p.trim().replace(/\\/g, '/').replace(/^\.\//, '').replace(/\/+$/, '')).filter(Boolean))];
/**
 * A lane as a list of paths (2.30k): one folder, or several files joined by commas. 2.78.2: a region entry counts as
 * its file here (sparse checkouts, gates, path claims, the drift watch all work on files).
 */
export const laneList = (lane) => [...new Set(laneEntries(lane).map(entryPath).filter(Boolean))];

// Words in a title that point at a file whose name doesn't say it (2.30k). Kept short on purpose.
const HINTS = {
  boats: /\b(boats?|ships?|yachts?|vessels?|wake|dock(ing|ed)?|moor(ing)?|sail(ing|s)?|ferr(y|ies))\b/i,
  water: /\b(water|waves?|sea|ocean|tide|foam|ripples?)\b/i,
  world: /\b(world|buildings?|harbou?r|marina|piers?|scenery|lights?|lighting|sky|terrain|fuel dock|shadows?)\b/i,
  hud: /\b(hud|ui|buttons?|panels?|menus?|toolbar|tooltips?|css|layout)\b/i,
  copy: /\b(copy|text|labels?|wording|messages?|strings?)\b/i,
  sim: /\b(sim|economy|money|balance|prices?|score|win|lose|losing|bankrupt|rules?|fees?|policy)\b/i,
};

/**
 * The files a task likely touches (2.30k), from its title and brief and the game's own code files.
 * A file counts when its name is in the text or a hint word for it is. Returns [] when nothing
 * matches, so the caller falls back to the whole folder.
 */
export function inferPaths(text, folder, files = null) {
  if (!folder || !text) return [];
  let list = files;
  if (!list) {
    const map = (() => { try { return JSON.parse(fs.readFileSync(path.join(REPO_ROOT, '.studio', 'MAP.json'), 'utf8')); } catch { return null; } })();
    list = (map?.files || []).map((f) => f.file);
    if (!list.some((f) => f.startsWith(`${folder}/`))) {
      const walk = (d) => { try { return fs.readdirSync(path.join(REPO_ROOT, d), { withFileTypes: true }).flatMap((e) => (e.isDirectory() ? walk(`${d}/${e.name}`) : [`${d}/${e.name}`])); } catch { return []; } };
      list = walk(folder);
    }
  }
  const own = list.filter((f) => f.startsWith(`${folder}/`) && !/\/(jsm|vendor|node_modules|assets?)\//.test(f) && !/(^|\/)three\.[^/]+$/.test(f) && /\.(m?js|ts|css|html|gd|json)$/.test(f));
  const out = new Set();
  for (const f of own) {
    const rel = f.slice(folder.length + 1);
    const stem = path.basename(f).replace(/\.[^.]+$/, '').toLowerCase();
    const dir = rel.includes('/') ? rel.split('/')[0] : null;
    const key = dir && HINTS[dir] ? dir : stem;
    if (stem.length > 2 && new RegExp(`\\b${stem.replace(/[^a-z0-9]/g, '')}\\b`, 'i').test(text)) out.add(dir && HINTS[dir] ? `${folder}/${dir}` : f);
    else if (HINTS[key] && HINTS[key].test(text)) out.add(dir && HINTS[dir] ? `${folder}/${dir}` : f);
  }
  // "hud" hints mean the page's markup and styles both.
  if ([...out].some((f) => /hud\.css$/.test(f))) for (const f of own) if (/index\.html$/.test(f)) out.add(f);
  return [...out].sort();
}

/**
 * 2.54.0 (P-025): folders a game says no agent may touch, from "Do not touch `src/x`" lines in its own
 * AGENTS.md or CLAUDE.md (paths relative to the game folder). The lane guess never picks a file inside one.
 */
export function noTouchPaths(root) {
  if (!root) return [];
  const out = new Set();
  for (const doc of ['AGENTS.md', 'CLAUDE.md']) {
    let text = '';
    try { text = fs.readFileSync(path.join(REPO_ROOT, root, doc), 'utf8'); } catch { continue; }
    for (const m of text.matchAll(/do\s+not\s+touch\s+[`'"]?([A-Za-z0-9_.\/-]+?)[`'"]?(?=[\s).,;:*_]|$)/gi)) {
      const p = m[1].replace(/^\.\//, '').replace(/\/+$/, '');
      if (p && !p.includes('..')) out.add(`${root}/${p}`);
    }
  }
  return [...out];
}

/** 2.54.0 (P-025): studio paths a task names in its text (studio/bible, docs/x.md): a docs task's own lane. */
export function namedStudioPaths(text) {
  const out = new Set();
  for (const m of String(text || '').matchAll(/(?:^|[\s`'"(])((?:studio|docs)\/[A-Za-z0-9_.\/-]*[A-Za-z0-9_-])/g)) out.add(m[1]);
  return [...out];
}

const engineOf = (track) => (String(track || '').match(/^engine:([a-z][a-z0-9-]{1,30})$/) || [])[1] || null;
/** A task's track: the last `task track`, else the one it was added with; null for none. */
export function trackOf(taskId, events = readRecentEvents(20000), added = null) {
  const set = events.filter((e) => e.type === 'task.track' && e.task === taskId && e.meta?.track).pop();
  return set ? set.meta.track : (added || events.filter((e) => e.type === 'task.added' && e.task === taskId).pop()?.meta || {}).track || null;
}

/** A task's lane: `task lane`, else --paths/--lane when added, else studio paths it names, else files from its title, else --part; null = the whole game. */
export function laneOf(taskId, events = readRecentEvents(20000), holds = readHolds()) {
  const h = holds[taskId];
  if (h && 'lane' in h) return h.lane || null;
  const added = events.filter((e) => e.type === 'task.added' && e.task === taskId).pop();
  const meta = added?.meta || {};
  if (meta.wholeGame) return null; // 2.77.3 (H3): --lane all, on purpose
  if (meta.paths?.length) return laneEntries(meta.paths).join(',');
  if (meta.lane) return meta.lane;
  // 3.00 (b): an engine task works in the engine's repository: no guess from the web game's folders.
  if (engineOf(trackOf(taskId, events, meta))) return null;
  const f = gameFolders();
  const text = added ? `${String(added.msg || '').replace(/^Queued [^:]+:\s*/, '')} ${meta.why || ''} ${meta.asked || ''}` : '';
  // 2.54.0 (P-025): a task that names studio paths (a docs task: "write the core loop doc in studio/bible") works there.
  const role = meta.role || (String(added?.msg || '').match(/^Queued T-\d+ \[[^\]]*\] \(([a-z-]+)\)/) || [])[1] || null;
  const named = role && role !== 'builder' ? namedStudioPaths(text) : [];
  if (named.length) return laneList(named).join(',');
  // 2.30k: guess the files from the title and brief, so builders on different files run side by side.
  if (process.env.STUDIO_LANE_INFER !== 'off' && f.renderer && added) {
    const banned = noTouchPaths(f.renderer);
    const guess = (meta.part === 'sim' ? [] : inferPaths(text, f.renderer)).filter((p) => !banned.some((b) => p === b || p.startsWith(`${b}/`)));
    if (guess.length) return guess.join(',');
  }
  if (meta.part === 'sim') return f.sim;
  if (meta.part === 'renderer') return f.renderer;
  return null;
}

/**
 * 2.77.3 (H3): does `task add` insist that a builder's code task names its folders? STUDIO_REQUIRE_LANE=on|warn|off.
 * 'on' refuses it, 'warn' queues it with a loud warning (the default: a studio's own scripts and tests add builder tasks
 * without folders), 'off' says nothing.
 */
export function laneRequired(env = process.env) {
  const v = String(env.STUDIO_REQUIRE_LANE || '').toLowerCase();
  if (/^(on|1|true|yes)$/.test(v)) return 'on';
  if (/^(off|0|false|no)$/.test(v)) return 'off';
  return 'warn';
}

/**
 * 2.77.3 (H3): the folders a task about to be added likely works in, worked out the way laneOf does it later (studio
 * paths it names, files its title and brief point at, then --part); '' when nothing says.
 */
export function inferLaneAtAdd({ title = '', meta = {} } = {}) {
  const text = `${title} ${meta.why || ''} ${meta.asked || ''}`;
  // 3.00 (b): an engine task's lane is read in the engine repository's tree (harness/lane-infer.mjs).
  const eng = engineOf(meta.track);
  const g = eng ? engineLaneFromText(text, eng, { root: mainRoot() }) : null;
  if (g) return g.lane || '';
  const f = gameFolders();
  if (meta.part === 'sim') return f.sim || '';
  if (meta.part === 'renderer') return f.renderer || '';
  if (process.env.STUDIO_LANE_INFER === 'off' || !f.renderer) return '';
  const banned = noTouchPaths(f.renderer);
  return inferPaths(text, f.renderer).filter((p) => !banned.some((b) => p === b || p.startsWith(`${b}/`))).join(',');
}

/** Two lanes clash when any path of one holds a path of the other (or either is the whole game). */
const pathsClash = (a, b) => a === b || a.startsWith(`${b}/`) || b.startsWith(`${a}/`);
export const lanesClash = (a, b) => {
  // 2.78.2 (item 9): regions of one opted-in file don't clash when they don't overlap (harness/lane-regions.mjs).
  const EA = laneEntries(a);
  const EB = laneEntries(b);
  if (hasRegion(EA) || hasRegion(EB)) { try { return listsClash(EA, EB); } catch { /* file-level below */ } }
  const A = laneList(a);
  const B = laneList(b);
  return !A.length || !B.length || A.some((x) => B.some((y) => pathsClash(x, y)));
};

/** After `agent stop` / `agent pause`: the task can't restart for a while (default 15 min). */
export function cooldown(taskId, by, minutes = STOP_COOLDOWN_MIN(), role = null) {
  if (!taskId || !(minutes > 0)) return null;
  const until = new Date(Date.now() + minutes * 60000).toISOString();
  setHold(taskId, { cooldownUntil: until, cooldownBy: by, cooldownRole: role || null });
  return until;
}
