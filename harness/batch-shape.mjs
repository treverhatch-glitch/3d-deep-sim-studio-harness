/**
 * harness/batch-shape.mjs: cost-shaped train batches. shapeBatch is pure: it cuts a batch from a queue in FIFO order by
 * what the lanes cost to check. Art-only lanes (every changed path matches rules.focus.ignore) ride in a batch of their own
 * (its rules check is skipped); the lanes of a verified shared-file group ride together; a lane with 2 or more red
 * hand-backs rides alone. A lane waiting past `starveHours` (48) is forced onto the next train with room, oldest first,
 * ahead of the shaping. shapePick wraps the train's own selectBatch with the queue facts read from git, the queue and the
 * event log; engines.<x>.batchShape false gives plain FIFO. Ranking (engines.<x>.batchPriority false turns it off): when the
 * facts carry a task priority or a chain-breaker weight, lanes are taken by priority (lower first, none = 9), then by how
 * many waiting tasks they unblock, then by wait time; a lane that rides alone goes after the batch, never before it.
 */
import { git, stdoutOf as out } from './helpers.mjs';
import { changedPaths, ignoreSplit, ignoreList } from './engine-rules.mjs';
import { readRecentEvents } from './event.mjs';
import { signal as emitSignal } from './signals.mjs';

const HOUR = 3600000;
export const STARVE_HOURS = 48;
/** Red hand-backs from which a lane rides alone. */
export const ISOLATE_AT = 2;

/** engines.<x>.starveHours, else 48 (a number above 0). */
export const starveHoursOf = (cfg = {}) => (Number(cfg?.starveHours) > 0 ? Number(cfg.starveHours) : STARVE_HOURS);

const at = (f) => {
  const t = typeof f?.queuedAt === 'number' ? f.queuedAt : Date.parse(f?.queuedAt || '');
  return Number.isFinite(t) ? t : null;
};
/** A task priority as a number, lower is more urgent: 1, "P1" or "p1"; anything else (or none) is 9. */
export function priorityOf(v) {
  const n = typeof v === 'number' ? v : Number(/^p?(\d)$/i.exec(String(v ?? '').trim())?.[1]);
  return Number.isFinite(n) ? n : 9;
}

/**
 * The train's order of candidates: a lane that rides alone last, then lower priority number first, then the lane that
 * unblocks more waiting tasks, then the one that waited longer (queuedAtMs).
 */
export function compareTrainCandidates(a, b) {
  if (Boolean(a.ridesAlone) !== Boolean(b.ridesAlone)) return a.ridesAlone ? 1 : -1;
  if ((a.priority ?? 9) !== (b.priority ?? 9)) return (a.priority ?? 9) - (b.priority ?? 9);
  if ((b.unblocksCount ?? 0) !== (a.unblocksCount ?? 0)) return (b.unblocksCount ?? 0) - (a.unblocksCount ?? 0);
  return (a.queuedAtMs ?? Number.MAX_SAFE_INTEGER) - (b.queuedAtMs ?? Number.MAX_SAFE_INTEGER);
}

const hasRank = (f) => f?.priority != null || Number(f?.unblocks) > 0;
const isolated = (f) => Number(f?.handBacks) >= ISOLATE_AT;
const artOnly = (f) => f?.ignoreOnly === true && Array.isArray(f.changed) && f.changed.length > 0;
const groupOf = (f) => (f?.verified === true && f.group != null && f.group !== '' ? String(f.group) : null);

/** The queue in FIFO order, with each lane's index and facts. */
function lanesOf(queue, facts) {
  return (Array.isArray(queue) ? queue : []).filter((t) => t != null && t !== '').map((task, i) => ({ task, i, f: facts?.[task] || {} }));
}

/** The starving lanes (waited past the cap), oldest first; a lane with no known queue time never starves. */
function starvingOf(lanes, now, hours) {
  return lanes.filter((l) => at(l.f) !== null && now - at(l.f) > hours * HOUR).sort((a, b) => at(a.f) - at(b.f) || a.i - b.i);
}

/**
 * Fills `taken` from `pool` (FIFO) up to `room` lanes; a lane of a verified group brings its whole group, and a group
 * that does not fit is passed over while a smaller lane still fits.
 */
function fill(taken, pool, lanes, room) {
  for (const l of pool) {
    if (taken.length >= room) break;
    if (taken.includes(l)) continue;
    const g = groupOf(l.f);
    const mates = g ? lanes.filter((x) => groupOf(x.f) === g && !isolated(x.f) && !taken.includes(x)) : [l];
    if (taken.length + mates.length > room && taken.length) continue;
    for (const m of mates) if (taken.length < room) taken.push(m);
  }
  return taken;
}

/** The lanes in the train's rank order (compareTrainCandidates; FIFO order breaks ties). */
function rankOrder(lanes) {
  const cand = (l) => ({
    ridesAlone: isolated(l.f),
    priority: priorityOf(l.f.priority),
    unblocksCount: Number(l.f.unblocks) || 0,
    queuedAtMs: at(l.f) ?? undefined,
  });
  return lanes.slice().sort((a, b) => compareTrainCandidates(cand(a), cand(b)) || a.i - b.i);
}

/** The batch when no lane starves: the head decides whether this train is an alone, an art or a code batch. */
function shaped(lanes, room, order = lanes) {
  const head = order[0];
  if (isolated(head.f)) {
    return { taken: [head], kind: 'isolated', why: [`${head.task} has ${head.f.handBacks} red hand-backs: it rides alone`] };
  }
  const free = order.filter((l) => !isolated(l.f));
  const alone = lanes.filter((l) => isolated(l.f)).map((l) => l.task);
  const aloneWhy = alone.length ? [`${alone.join(', ')} ride${alone.length > 1 ? '' : 's'} alone later (red hand-backs)`] : [];
  // One art-only lane rides with the rest: a train of its own would cost a land run to save a rules check.
  const pair = free.filter((l) => artOnly(l.f)).length >= 2;
  const isArt = (l) => pair && artOnly(l.f);
  if (isArt(head)) {
    const art = free.filter(isArt);
    const why = ['art-only lanes ride together (their rules check is skipped)', ...aloneWhy];
    return { taken: fill([], art, lanes, room), kind: 'art', why };
  }
  const code = free.filter((l) => !isArt(l));
  const taken = fill([], code, lanes, room);
  const art = free.length - code.length;
  const why = [art ? `${art} art-only lane(s) wait for an art batch` : '', ...aloneWhy].filter(Boolean);
  if (taken.some((l) => groupOf(l.f))) why.unshift('lanes of a verified shared-file group ride together');
  return { taken, kind: 'code', why };
}

/** The batch when lanes starve: the oldest go first; one that rides alone goes alone; the rest of the room is shaped. */
function starvingBatch(lanes, starving, room, hours) {
  const first = starving[0];
  const say = (l) => `${l.task} waited past ${hours} h`;
  if (isolated(first.f)) return { taken: [first], kind: 'starved', why: [`${say(first)} and rides alone (red hand-backs)`] };
  const taken = fill([], starving.filter((l) => !isolated(l.f)), lanes, room);
  const why = [`${taken.map(say).join(', ')}: on this train ahead of the shaping`];
  if (taken.length < room) {
    const art = taken.every((l) => artOnly(l.f));
    fill(taken, lanes.filter((l) => !isolated(l.f) && artOnly(l.f) === art), lanes, room);
  }
  return { taken, kind: 'starved', why };
}

/**
 * The shaped batch: { batch: [task ids, FIFO order], why: [plain sentences], kind: 'fifo' | 'art' | 'code' | 'isolated' |
 * 'starved', behind: [starving lanes left for lack of room], ranked, deferred: [lanes that ride alone, left for later] }.
 * cap 0 is no cap. facts[task] = { changed, ignoreOnly, handBacks, queuedAt, group, verified, priority, unblocks }. A lane
 * not taken stays queued. A batch equal to the plain FIFO head is kind 'fifo'.
 */
export function shapeBatch(o = {}) {
  const { queue = [], cap = 0, now = Date.now(), facts = {}, starveHours = STARVE_HOURS, shape = true, rank = true } = o;
  const lanes = lanesOf(queue, facts);
  const room = Number(cap) > 0 ? Math.floor(Number(cap)) : Math.max(1, lanes.length);
  const fifo = lanes.slice(0, room).map((l) => l.task);
  if (!lanes.length) return { batch: [], why: ['the queue is empty'], kind: 'fifo', behind: [] };
  if (shape === false) return { batch: fifo, why: ['batch shaping is off: plain FIFO'], kind: 'fifo', behind: [] };
  const hours = Number(starveHours) > 0 ? Number(starveHours) : STARVE_HOURS;
  const starving = starvingOf(lanes, now, hours);
  const ranked = rank !== false && lanes.some((l) => hasRank(l.f));
  const r = starving.length ? starvingBatch(lanes, starving, room, hours) : shaped(lanes, room, ranked ? rankOrder(lanes) : lanes);
  if (ranked && !starving.length) r.why.unshift('ranked by priority, then chain-breaker weight, then wait time');
  const batch = [...r.taken].sort((a, b) => a.i - b.i).map((l) => l.task);
  const behind = starving.filter((l) => !batch.includes(l.task)).map((l) => l.task);
  if (behind.length) r.why.push(`${behind.join(', ')} waited past ${hours} h too and go first next train (no room on this one)`);
  const same = batch.length === fifo.length && batch.every((t, i) => t === fifo[i]);
  const wait = ranked && r.kind !== 'isolated' && r.kind !== 'starved';
  const deferred = wait ? lanes.filter((l) => isolated(l.f) && !batch.includes(l.task)).map((l) => l.task) : [];
  return { batch, why: r.why, kind: same && r.kind !== 'starved' ? 'fifo' : r.kind, behind, ranked, deferred };
}

/**
 * Lanes that change a common path form a group (union-find, transitive). The group is verified when no lane in it has a
 * queue-door clash with another lane of the group. Map task -> { group, verified }; a lane sharing nothing is absent.
 */
export function sharedGroups(lanes = []) {
  const list = lanes.filter((l) => l?.task);
  const parent = new Map(list.map((l) => [l.task, l.task]));
  const find = (x) => { let y = x; while (parent.get(y) !== y) y = parent.get(y); return y; };
  const owner = new Map();
  for (const l of list) {
    for (const p of l.changed || []) {
      if (!owner.has(p)) { owner.set(p, l.task); continue; }
      const a = find(owner.get(p)); const b = find(l.task);
      if (a !== b) parent.set(b, a);
    }
  }
  const members = new Map();
  for (const l of list) { const r = find(l.task); if (!members.has(r)) members.set(r, []); members.get(r).push(l); }
  const outMap = new Map();
  for (const [r, ms] of members) {
    if (ms.length < 2) continue;
    const names = ms.map((m) => m.task);
    const verified = ms.every((m) => !(m.clash?.with || []).some((t) => names.includes(t)));
    for (const m of ms) outMap.set(m.task, { group: r, verified });
  }
  return outMap;
}

/** Red hand-backs per task from the event log: the train's `dropped` events. Map task -> n. */
export function redHandBacks(events = []) {
  const n = new Map();
  const dropped = /^task\.train\.[\w-]+\.dropped$/;
  for (const e of events) if (dropped.test(String(e?.type || '')) && e.task) n.set(e.task, (n.get(e.task) || 0) + 1);
  return n;
}

/** One queued lane's changed paths since its merge base with the target (null when git cannot tell). */
function laneChanged(repo, target, lane) {
  try {
    const head = out(git(repo, 'rev-parse', '--verify', '--quiet', `refs/heads/${lane.branch}^{commit}`)) || lane.head;
    const base = head ? out(git(repo, 'merge-base', `refs/heads/${target}`, head)) : '';
    return base ? changedPaths(repo, base, head) : null;
  } catch { return null; }
}

/** The facts of each queued lane: { [task]: { changed, ignoreOnly, handBacks, queuedAt, group, verified } }. */
export function queueFacts({ repo, target, cfg = {}, lanes = [], events = null, changedOf = null, rankOf = null } = {}) {
  const ignore = ignoreList(cfg?.rules?.focus?.ignore);
  let evs = events;
  if (!Array.isArray(evs)) { try { evs = readRecentEvents(20000); } catch { evs = []; } }
  const reds = redHandBacks(evs);
  const rows = lanes.map((l) => ({ ...l, changed: (typeof changedOf === 'function' ? changedOf(l) : laneChanged(repo, target, l)) || [] }));
  const groups = sharedGroups(rows);
  const facts = {};
  for (const l of rows) {
    const ig = ignore.length && l.changed.length ? ignoreSplit(l.changed, ignore) : null;
    const g = groups.get(l.task);
    const rk = typeof rankOf === 'function' ? rankOf(l.task) || {} : {};
    const rank = { ...(rk.priority != null ? { priority: rk.priority } : {}), ...(rk.unblocks ? { unblocks: Number(rk.unblocks) } : {}) };
    facts[l.task] = { ...rank, changed: l.changed, ignoreOnly: Boolean(ig && !ig.kept.length), handBacks: reds.get(l.task) || 0,
      queuedAt: l.at || null, group: g?.group ?? null, verified: Boolean(g?.verified) };
  }
  return facts;
}

/**
 * The train's pick, shaped: `select` is engine-train-control's selectBatch and `opts` its options. The pool is what
 * selectBatch takes with no cap (held, waiting, tagged and alone lanes stay its decision); shapeBatch then cuts the batch
 * within the cap. --only, an alone lane, an error or engines.<x>.batchShape false: selectBatch's own result. o.rankOf(task)
 * gives { priority, unblocks } for the ranking; o.engine and o.signal name and record the `priority_pick` signal.
 */
export function shapePick(select, queued, o = {}) {
  const { repo, target, cfg = {}, opts = {}, now = Date.now(), events = null, changedOf = null, rankOf = null } = o;
  const plain = () => select(queued, opts);
  if (cfg?.batchShape === false || (Array.isArray(opts.only) ? opts.only.length : opts.only)) return plain();
  const all = select(queued, { ...opts, max: 0, batchMax: 0 });
  if (all.error || all.alone || all.lanes.length < 2) return plain();
  const caps = [Number(opts.max) || 0, Number(opts.batchMax) || 0].filter((n) => n > 0);
  const cap = caps.length ? Math.min(...caps) : 0;
  let facts;
  try {
    facts = queueFacts({ repo, target, cfg, lanes: all.lanes, events, changedOf, rankOf });
  } catch (e) {
    console.error(`[batch-shape] queue facts unreadable: ${e.message}`);
    return plain();
  }
  const rank = cfg?.batchPriority !== false;
  const r = shapeBatch({ queue: all.lanes.map((l) => l.task), cap, now, facts, starveHours: starveHoursOf(cfg), rank });
  if (r.kind === 'fifo') return plain();
  if (r.ranked) {
    const meta = { engine: o.engine || null, taken: r.batch, ridesAloneDeferred: r.deferred, why: r.why.join('; ') };
    (o.signal || emitSignal)('priority_pick', meta);
  }
  const lanes = r.batch.map((t) => all.lanes.find((l) => l.task === t));
  const waiting = all.total - lanes.length - (all.held?.length || 0);
  const capSaid = cap ? `; cap ${cap}` : '';
  const why = `${lanes.length} of ${all.total} queued, shaped (${r.kind}): ${r.why.join('; ')}${capSaid}; ${waiting} wait`;
  return { ...all, lanes, why, waiting, shaped: { kind: r.kind, why: r.why, behind: r.behind } };
}
