/**
 * harness/engine-train-control.mjs — control of an engine train: which lanes it takes, stopping it, its auto start.
 *   selectBatch        the batch from the queue, oldest first: --only ids / a --tag (else untagged lanes only), held
 *                      and waiting lanes out, an "alone" lane rides by itself, then the cap (--max, engines.<x>.batchMax,
 *                      STUDIO_ENGINE_BATCH_MAX). 3.00: one batch of every Play Mode class
 *   nextTag            the tag group the automatic start takes: when no untagged lane waits, or past tagMaxWaitHours
 *   cancelEngineTrain  `npm run task -- train cancel --engine <x> --by <name>`: cancel file first, the train's tree
 *                      killed, gate worktree reset to the target, integration refs deleted, lock released
 *   setEngineAuto      `train auto off|on --engine <x> --by <name> [--hours N]`: the automatic start (<x>-auto.json)
 * Who may cancel or switch: the board-decision verdict (harness/permission.mjs mayDecide('board')): the owner,
 * stand-ins and outside agents; never a launched worker session.
 */
import fs from 'node:fs';
import path from 'node:path';
import { emitEvent, readRecentEvents } from './event.mjs';
import { visionFixIds, visionFirst } from './vision-fix.mjs';
import { writeJson, readJson, sleepMs as sleep } from './fsafe.mjs';
import { pidAlive } from './proc-identity.mjs';
import { changedPaths, playSelection, playFocusConfig, removeCheckout } from './engine-rules.mjs';
import { measureTree } from './lane-disk.mjs';
import { autoOffExpiry, boardStatusOf } from './auto-off-expiry.mjs';
import { engineTarget, engineFiles } from './engine-tracks.mjs';
import { actId, git, foldRealOf, isOff as offWord, realOrResolved as real, slash as fwd, stdoutOf as out, engineFileOf } from './helpers.mjs';
import { trainAloneMatch } from './rules-guard.mjs';
import { pauseAfterLandState } from './train-pause.mjs';
export { writeJson };
export const labelOf = (engine) => engineTarget(engine)?.label || engine;
// ---- lane tags ----
export const TAG_RE = /^[a-z0-9][a-z0-9_-]{0,30}$/;
/** A tag as given: the word (lower case), null for none ("none", "off", empty), undefined when it is not a plain word. */
export function normTag(v) {
  const t = String(v ?? '').trim().toLowerCase();
  if (!t || /^(none|off|-)$/.test(t)) return null;
  return TAG_RE.test(t) ? t : undefined;
}
/** "T-1, T-2" -> ['T-1', 'T-2'] (a list, a string or nothing). */
export const onlyList = (v) => [...new Set((Array.isArray(v) ? v : String(v ?? '').split(/[,\s]+/)).map((x) => String(x).trim()).filter(Boolean))];
// ---- the batch ----
/** 2.84 (u): engines.<x>.batchMax (STUDIO_ENGINE_BATCH_MAX over it; 0: no cap). { batchMax }. */
export function batchLimits(cfg = {}, env = process.env) {
  let batchMax = 0;
  for (const x of [env.STUDIO_ENGINE_BATCH_MAX, cfg?.batchMax]) { const t = String(x ?? '').trim(); if (t !== '' && Number.isFinite(Number(t)) && Number(t) >= 0) { batchMax = Math.floor(Number(t)); break; } }
  return { batchMax };
}
/** 3.00 (j): the class settings a train no longer reads, as set in engines.<x> (for its one notice). */
export const oldBatchKeys = (cfg = {}) => ['batchGroup', 'batchSkipFirst'].filter((k) => cfg?.[k] !== undefined);

/**
 * 2.84 (u): the Play Mode class of one queued lane: the `mode` playSelection gives for the paths the lane's branch
 * changes against the target (from their merge base). 'full' when there is no play.focus config or git can't tell.
 */
export function laneClass({ repo, target, cfg = {}, lane }) {
  if (!playFocusConfig(cfg)) return 'full';
  const head = out(git(repo, 'rev-parse', '--verify', '--quiet', `refs/heads/${lane.branch}^{commit}`)) || lane.head;
  const base = head ? out(git(repo, 'merge-base', `refs/heads/${target}`, head)) : '';
  const changed = base ? changedPaths(repo, base, head) : null;
  try { return String(playSelection({ changed, cfg, full: false }).mode || 'full'); } catch { return 'full'; }
}
/** Does one queued lane change an engines.<x>.batchAlone (regex) or engines.<x>.train.alone (glob) path? First match or null. */
export function laneAloneWhy({ repo, target, cfg = {}, lane, changed = null }) {
  const pats = (Array.isArray(cfg?.batchAlone) ? cfg.batchAlone : []).map((p) => { try { return new RegExp(String(p)); } catch { return null; } }).filter(Boolean);
  if (!pats.length && !(cfg?.train?.alone?.length)) return null;
  let files = Array.isArray(changed) ? changed : (Array.isArray(lane?.files) && !repo ? lane.files : null);
  if (!files && repo) {
    const h = out(git(repo, 'rev-parse', '--verify', '--quiet', `refs/heads/${lane.branch}^{commit}`)) || lane.head;
    const b = h ? out(git(repo, 'merge-base', `refs/heads/${target}`, h)) : ''; files = b ? changedPaths(repo, b, h) : null;
  }
  return (files || []).find((p) => pats.some((re) => re.test(p))) || trainAloneMatch(files || [], cfg) || null;
}

/**
 * This train's batch from the queue (in queue order, oldest first). opts: only (task ids), tag, max (--max), batchMax,
 * held (2.96: Map task -> why; left out first, even with --only). Order: --only and --tag (neither: untagged lanes only),
 * held, vision fix, lanes waiting for the target, alone (head: by itself; behind: skipped, next train), the cap.
 * { lanes, why, total, waiting, alone, tagged, held } or { error: 'unknown', unknown, why } when an --only id is not queued.
 */
export function selectBatch(queue, { only = [], tag = null, max = 0, batchMax = 0, isVision = null, waits = null, aloneOf = null, held = null, cfg = null } = {}) {
  const q = Array.isArray(queue) ? queue.filter((e) => e && e.task) : [];
  const ids = onlyList(only);
  const unknown = ids.filter((id) => !q.some((e) => e.task === id));
  if (unknown.length) return { error: 'unknown', unknown, why: `${unknown.join(', ')} ${unknown.length === 1 ? 'is' : 'are'} not in the queue` };
  const parts = [];
  let pool;
  const tagged = q.filter((e) => e.tag).length;
  if (ids.length) { pool = q.filter((e) => ids.includes(e.task)); parts.push(`only ${ids.join(',')}`); }
  else pool = q;
  if (tag) { pool = pool.filter((e) => e.tag === tag); parts.push(`tag ${tag}`); }
  else if (!ids.length) { pool = pool.filter((e) => !e.tag); if (tagged) parts.push(`untagged lanes only (${tagged} tagged wait for train --tag)`); }
  const heldOut = held?.size ? pool.filter((l) => held.has(l.task)).map((l) => l.task) : [];
  if (heldOut.length) { pool = pool.filter((l) => !held.has(l.task)); parts.push(`${heldOut.length} held: ${heldOut.map((t) => `${t} ${held.get(t)}`).join('; ')}`); }
  // 2.85 (f): a vision fix (harness/vision-fix.mjs; isVision, else read from the event log) goes to the front before
  // the alone lane and the cap, so the batch forms around it.
  if (!ids.length) {
    let vis = isVision;
    if (typeof vis !== 'function') { let vf = new Set(); try { vf = visionFixIds(readRecentEvents(20000)); } catch { /* none */ } vis = (l) => vf.has(l.task); }
    const front = pool.filter((l) => { try { return vis(l); } catch { return false; } });
    if (front.length) { pool = visionFirst(pool, (l) => front.includes(l)); parts.push(`vision fix first: ${front.map((l) => l.task).join(',')}`); }
  }
  // 2.86 (waits): lanes a train left waiting for the target (red on it alone) sit out until it moves; --only still takes them.
  if (!ids.length && waits && waits.size) { const n = pool.filter((l) => waits.has(l.task)).length; if (n) { pool = pool.filter((l) => !waits.has(l.task)); parts.push(`${n} wait for the target (red on it alone)`); } }
  // 2.86 (aloneOf): a lane that changes an engines.<x>.batchAlone path lands alone too; the batch line says which path.
  const soloWhy = new Map();
  const soloFn = typeof aloneOf === 'function' ? aloneOf
    : (cfg?.train?.alone?.length ? (l) => trainAloneMatch(l.files || l.changed || [], cfg) : null);
  const solo = (l) => { if (l.alone) return true; if (!soloFn) return false; if (!soloWhy.has(l.task)) { let w = null; try { w = soloFn(l) || null; } catch { w = null; } soloWhy.set(l.task, w); } return Boolean(soloWhy.get(l.task)); };
  const why1 = (l) => (soloWhy.get(l.task) && !l.alone ? ` (it changes ${soloWhy.get(l.task)}, which engines.<x>.batchAlone lands alone)` : '');
  let alone = null;
  const soloAt = pool.findIndex(solo);
  if (soloAt === 0) { alone = pool[0].task; pool = [pool[0]]; parts.push(`${alone} lands alone${why1(pool[0])}`); }
  else if (soloAt > 0) { const skip = pool.filter(solo); parts.push(skip.map((l) => `${l.task} lands alone in the next train${why1(l)}`).join(', ')); pool = pool.filter((l) => !skip.includes(l)); }
  const caps = [Number(max) || 0, Number(batchMax) || 0].filter((n) => n > 0);
  const cap = caps.length ? Math.min(...caps) : 0;
  if (cap && pool.length > cap) pool = pool.slice(0, cap);
  if (cap) parts.push(`cap ${cap}`);
  const taken = new Set(pool.map((l) => l.task));
  const left = q.filter((e) => !taken.has(e.task) && !heldOut.includes(e.task));
  const why = `${pool.length} of ${q.length} queued${parts.length ? `: ${parts.join(', ')}` : ''}; ${left.length} wait`;
  return { lanes: pool, why, total: q.length, waiting: left.length, alone, tagged, held: heldOut };
}

/** 2.98 (b): engines.<x>.tagsWhenIdle (default true): the automatic start may take a tag group; false: only a person's train --tag. */
export const tagsWhenIdle = (cfg = {}) => cfg?.tagsWhenIdle !== false;
/** An engines.<x> hours setting: `def` when unset, 0 when off or not a number above 0. */
export const hoursSetting = (v, def) => { const h = Number(v ?? def); return Number.isFinite(h) && h > 0 ? h : 0; };
/** 2.99 (e): engines.<x>.tagMaxWaitHours (24; 0: off): past it, a tag group runs next although untagged lanes wait. */
export const tagMaxWaitHours = (cfg = {}) => hoursSetting(cfg?.tagMaxWaitHours, 24);
/** 2.99 (e): when a lane joined its tag group: tagAt (set when the tag was set), else when it was queued. */
const tagSince = (e) => { const t = Date.parse(e.tagAt || e.at || ''); return Number.isFinite(t) ? t : Infinity; };

/**
 * The one choice of which tag group the automatic start takes (null: none); lanes in `skip` (waiting for the target) and in
 * `held` (Map task -> why) do not count. No untagged lane waits: the oldest group (road 'idle'). Else the group past
 * tagMaxWaitHours (road 'overdue'; `go` false right after a tag train, `lastTag`). An overdue group with every lane held:
 * { go: false, blocked: true, why }. { tag, n, oldestAt, road, go, waitedH?, limitH?, why? }.
 */
export function nextTag(queue = [], { skip = new Set(), cfg = {}, now = Date.now(), lastTag = null, held = null } = {}) {
  if (!tagsWhenIdle(cfg)) return null;
  const all = (Array.isArray(queue) ? queue : []).filter((e) => e?.task && !skip.has(e.task));
  const q = held?.size ? all.filter((e) => !held.has(e.task)) : all;
  const tagged = q.filter((e) => e.tag);
  if (!tagged.length) {
    const hs = all.filter((e) => e.tag && held?.has(e.task));
    const old = hs.length ? hs.reduce((a, e) => (tagSince(e) < tagSince(a) ? e : a), hs[0]) : null;
    const limit = tagMaxWaitHours(cfg);
    if (!old || !limit || !(now - tagSince(old) > limit * 3600000)) return null;
    const lanes = hs.filter((e) => e.tag === old.tag).map((e) => `${e.task} (${String(held.get(e.task)).replace(/ \(task after\)$/, '')})`);
    return { tag: old.tag, n: 0, road: 'overdue', go: false, blocked: true, why: `tag ${old.tag} is past its limit but every lane in it is held: ${lanes.join(', ')}` };
  }
  const first = tagged.reduce((a, e) => (tagSince(e) < tagSince(a) ? e : a), tagged[0]);
  const pick = { tag: first.tag, n: tagged.filter((e) => e.tag === first.tag).length, oldestAt: first.tagAt || first.at || null };
  if (tagged.length === q.length) return { ...pick, road: 'idle', go: true };
  const limitH = tagMaxWaitHours(cfg);
  const waitedH = Math.floor((now - tagSince(first)) / 3600000);
  if (!limitH || !(now - tagSince(first) > limitH * 3600000)) return null;
  const go = !lastTag;
  return { ...pick, road: 'overdue', go, waitedH, limitH, why: `tag ${first.tag} has waited ${waitedH} h (limit ${limitH}): it runs next${go ? '' : ` after one untagged train (the last train was tag ${lastTag})`}` };
}

/**
 * 2.98 (b): what changed between two reads of engines.<x>: ["rules.focus.splitMax 3 -> 1", ...] by dotted path (a list
 * is one value), sorted; past `max` the rest is counted.
 */
export function configChanges(a = {}, b = {}, max = 6) {
  const flat = (o, p, m) => { if (o && typeof o === 'object' && !Array.isArray(o)) { for (const [k, v] of Object.entries(o)) flat(v, p ? `${p}.${k}` : k, m); } else if (p) m[p] = JSON.stringify(o); return m; };
  const x = flat(a, '', {});
  const y = flat(b, '', {});
  const say = (v) => (v === undefined ? 'unset' : v.length > 40 ? `${v.slice(0, 37)}...` : v);
  const d = [...new Set([...Object.keys(x), ...Object.keys(y)])].filter((k) => x[k] !== y[k]).sort().map((k) => `${k} ${say(x[k])} -> ${say(y[k])}`);
  return d.length > max ? [...d.slice(0, max), `and ${d.length - max} more`] : d;
}

/** Tags in a queue: { <tag>: n } (untagged lanes left out). */
export const tagCounts = (queue = []) => {
  const n = {}; for (const e of queue) if (e?.tag) n[e.tag] = (n[e.tag] || 0) + 1; return n;
};

// ---- who may ----------------------------------------------------------------------------------------------------

/**
 * 2.84 (u): may this caller cancel an engine train or switch its automatic start? The board-decision verdict
 * (permission.mjs mayDecide('board', actorOf)): the owner's terminal, outside agents and Producer/Director sessions yes;
 * a launched worker session (or a worker-shaped --by) no. { ok, why }.
 */
export async function mayControl({ by = '', env = process.env, root = process.cwd(), what = 'control an engine train' } = {}) {
  const pm = await import('./permission.mjs');
  if (by && !pm.permittedSetter(by)) return { ok: false, why: `${String(by).slice(0, 40)} is a worker's name: a worker session doesn't ${what}. Hand the task back (npm run task -- pause <ID> --note "…") and ask the Producer or the owner` };
  const d = pm.mayDecide('board', pm.actorOf({ env, root }), { root });
  return d.ok ? { ok: true, why: '' } : { ok: false, why: `Refused: ${d.why}` };
}

/**
 * 2.84 (q): when the caller is one of the owner's stand-ins in beta mode (a beta-mode agent or an outside signer), the
 * decision is also written as a beta.use event, so the owner's digest lists it. Anyone else: nothing extra. Never throws.
 */
async function noteStandIn({ by, env, root, msg, why }) {
  try {
    const bm = await import('./beta-mode.mjs');
    const si = bm.standInMay('engine-train', { by, env, root });
    if (!si.ok) return { actor: by, onBehalfOf: null };
    const act = actId();
    bm.recordStandInUse(si, { kind: 'engine-train', msg, why, act });
    return { actor: by, onBehalfOf: si.doc?.by ? String(si.doc.by) : null, act };
  } catch { return { actor: by, onBehalfOf: null }; /* the command's own event is the record */ }
}

// ---- automatic start on/off --------------------------------------------------------------------------------------

export const autoFile = engineFileOf('auto.json', 'train');

/**
 * 2.84 (u): the automatic start of engine <x>'s train: { on, source: 'env' | 'file' | 'config' | null, by?, at?, why?,
 * until?, expired? }. STUDIO_ENGINE_TRAIN_AUTO=off wins; then `train auto off --engine x` (until its --hours run out);
 * then engines.<x>.trainAuto false.
 */
export function engineAutoState(root, engine, { env = process.env, now = Date.now() } = {}) {
  if (offWord(env.STUDIO_ENGINE_TRAIN_AUTO)) return { on: false, source: 'env', why: 'STUDIO_ENGINE_TRAIN_AUTO=off' };
  const p = pauseAfterLandState(root, engine, { now });
  if (p.paused) {
    const { by = '?', pausedAt: at = null, why = 'paused after land', until = null } = p.record;
    return { on: false, source: 'pause-after-land', by, at, why, until };
  }
  const r = readJson(autoFile(root, engine));
  if (r && r.off) {
    const expiry = autoOffExpiry({ record: r, cfg: engineTarget(engine, { root })?.cfg, now, status: boardStatusOf(root) });
    if (expiry.expired) return { on: true, source: null, expired: r, expiry };
    return { on: false, source: 'file', by: r.by || '?', at: r.at || null, why: r.why || '', until: r.until || null };
  }
  try { if (engineTarget(engine, { root })?.trainAuto === false) return { on: false, source: 'config', why: `engines.${engine}.trainAuto is false` }; } catch {}
  return { on: true, source: null };
}

/** One line for `train status --engine`. */
export function autoLine(root, engine, opts = {}) {
  const a = engineAutoState(root, engine, opts); const L = labelOf(engine);
  if (a.on) return `${L} train automatic start: on${a.expired ? ` (the off by ${a.expired.by || '?'} expired: ${a.expiry.why})` : ''}`;
  if (a.source === 'file' || a.source === 'pause-after-land') return `${L} train automatic start: OFF (by ${a.by}${a.at ? ` at ${String(a.at).slice(0, 16)}` : ''}${a.why ? `: ${a.why}` : ''}${a.until ? `; back on by itself at ${String(a.until).slice(0, 16)} UTC` : ''}); a person's npm run task -- train --engine ${engine} still starts one; train ${a.source === 'pause-after-land' ? 'resume' : 'auto on'} --engine ${engine} --by <name> turns it back on`;
  return `${L} train automatic start: off (${a.why})`;
}

/** The Line Producer's why while auto is off by `train auto off --engine x`. */
export function autoOffWhy(a, engine) {
  return `the ${labelOf(engine)} train's automatic start is off (train auto off by ${a.by || '?'}${a.why ? `: ${a.why}` : ''}${a.until ? `; until ${String(a.until).slice(0, 16)} UTC` : ''}): npm run task -- train auto on --engine ${engine} --by <name> turns it on; a person's train --engine ${engine} still starts one`;
}

/**
 * 2.84 (u): `train auto off|on --engine <x> --by <name> [--why "…"] [--hours N]`. { ok, message }. Off writes
 * .studio/train/<x>-auto.json (with `until` when --hours is given); on removes it. One task.train.<x>.auto_off|auto_on event.
 */
export async function setEngineAuto(root, { engine, on, by = '', why = '', hours = null, keep = false, untilTask = null, env = process.env, emit = emitEvent, now = Date.now() } = {}) {
  const L = labelOf(engine);
  const who = String(by || '').trim().slice(0, 60);
  if (!who) return { ok: false, message: `Say who switches it: npm run task -- train auto ${on ? 'on' : 'off'} --engine ${engine} --by <name>.` };
  const may = await mayControl({ by: who, env, root, what: `switch the ${L} train's automatic start` });
  if (!may.ok) return { ok: false, message: `The ${L} train's automatic start was not changed. ${may.why}` };
  const reason = String(why || '').trim().slice(0, 300);
  let until = null;
  if (!on && hours !== null && hours !== undefined && hours !== true) {
    const h = Number(hours);
    if (!Number.isFinite(h) || h <= 0 || h > 24 * 14) return { ok: false, message: `--hours takes a number of hours above 0 and at most ${24 * 14}; nothing was changed.` };
    until = new Date(now + h * 3600000).toISOString();
  }
  const at = new Date(now).toISOString();
  const f = autoFile(root, engine);
  if (on) { try { fs.rmSync(f, { force: true }); } catch {} }
  else writeJson(f, { off: true, engine, by: who, why: reason, at, ...(until ? { until } : {}), ...(keep === true ? { keep: true } : {}), ...(untilTask && untilTask !== true ? { untilTask: String(untilTask).slice(0, 120) } : {}) });
  try { emit({ type: `task.train.${engine}.auto_${on ? 'on' : 'off'}`, agent: who, to: 'producer', track: `engine:${engine}`, status: on ? 'ok' : 'warn', msg: `${who} turned the ${L} train's automatic start ${on ? 'on' : 'off'}${until ? ` until ${until.slice(0, 16)} UTC` : ''}${reason ? `: ${reason}` : ''}`.slice(0, 600), meta: { engine, on, by: who, why: reason || null, until } }); } catch {}
  await noteStandIn({ by: who, env, root, msg: `${who} turned the ${L} train's automatic start ${on ? 'on' : 'off'} in beta mode`, why: reason });
  const envOff = offWord(env.STUDIO_ENGINE_TRAIN_AUTO);
  return { ok: true, message: on
    ? `The ${L} train's automatic start is on: the Line Producer starts it when branches wait${envOff ? ' (but STUDIO_ENGINE_TRAIN_AUTO is off in this environment, which wins)' : ''}.`
    : `The ${L} train's automatic start is off${until ? ` until ${until.slice(0, 16)} UTC (then on by itself)` : ''}: the Line Producer starts no ${L} train; a person's npm run task -- train --engine ${engine} still does. npm run task -- train auto on --engine ${engine} --by <name> turns it back on.` };
}

/**
 * 2.93: `train slice <ID> --engine <x> --by <name> [--off]`: the slice mark of `task done --train --slice` (the task's hold
 * "slice", read with the checklist by landingKeepsOpen when the branch lands) put on or taken off a queued branch. Nothing else about the entry changes.
 * Same actors as the other train controls (mayControl). One event: task.train.<x>.slice_marked.
 */
export async function setQueuedSlice(root, { engine, task, on = true, by = '', env = process.env, emit = emitEvent } = {}) {
  const L = labelOf(engine);
  const who = String(by || '').trim().slice(0, 60);
  if (!who) return { ok: false, message: `Say who marks it: npm run task -- train slice ${task} --engine ${engine} --by <name>.` };
  const may = await mayControl({ by: who, env, root, what: `mark a queued ${L} branch as a slice` });
  if (!may.ok) return { ok: false, message: `${task} was not changed. ${may.why}` };
  const ut = await import('./unity-train.mjs');
  if (!ut.readUnityQueue(root, engine).some((e) => e.task === task)) return { ok: false, message: `${task} is not in the ${L} queue, so nothing was changed. Queue it first: npm run task -- done ${task} --train${on ? ' --slice' : ''}.` };
  if ((ut.runningUnityTrain(root, engine)?.lanes || []).includes(task)) return { ok: false, message: `${task} is in a ${L} train that is running right now, so nothing was changed. Wait for the train, or stop it: npm run task -- train cancel --engine ${engine} --by <name>.` };
  const { setHold } = await import('./task-hold.mjs');
  setHold(task, { slice: on ? { by: who, at: new Date().toISOString() } : null });
  try { emit({ type: `task.train.${engine}.slice_marked`, agent: who, task, to: 'producer', track: `engine:${engine}`, status: 'ok', msg: `${who} ${on ? 'marked' : 'took the slice mark off'} ${task} in the ${L} queue${on ? ': its task stays open when it lands' : ': its task closes when it lands'}`, meta: { engine, slice: on, by: who } }); } catch { /* the mark stands */ }
  await noteStandIn({ by: who, env, root, msg: `${who} changed the slice mark of ${task} in beta mode`, why: '' });
  // 2.98 (c): the mark is one of the reasons a landing keeps the task open (harness/task-checklist.mjs); say if another stays.
  const still = on ? null : (await import('./task-checklist.mjs')).landingKeepsOpen(task);
  return { ok: true, message: on ? `${task} is marked as a slice: when its ${L} branch lands, the task stays open for the next slice.` : still ? `${task} is no longer marked as a slice, but its landing still keeps the task open: ${still} (task done ${task} --train --final closes it with them listed).` : `${task} is no longer a slice: when its ${L} branch lands, the task closes.` };
}

// ---- cancel -----------------------------------------------------------------------------------------------------

export const cancelFile = engineFileOf('cancel.json', 'train');
/**
 * Is the train's process still running? A killed process its parent has not reaped yet (a zombie, Linux /proc state Z)
 * runs nothing any more: it counts as gone.
 */
export function trainProcessLive(pid, identity) {
  if (!pidAlive(pid, identity)) return false;
  try { const st = fs.readFileSync(`/proc/${Number(pid)}/stat`, 'utf8'); const state = st.slice(st.lastIndexOf(')') + 2, st.lastIndexOf(')') + 3); if (state === 'Z' || state === 'X') return false; } catch { /* no /proc: pidAlive answers */ }
  return true;
}
/**
 * Remove a train's rules checkouts (.studio/tmp/rules-<train>-[ahead…-]<sha>, made in harness/engine-rules.mjs) through
 * removeCheckout; another train's are left. { n, bytes } of what was removed.
 */
export function removeTrainRules(root, repo, train) {
  const tmp = path.join(root, '.studio', 'tmp');
  const re = new RegExp(`^rules-${String(train).replace(/[^A-Za-z0-9._-]/g, '_').replace(/[.]/g, '\\.')}-(?:ahead[A-Za-z0-9._-]*-)?[0-9a-f]{10}$`);
  let n = 0; let bytes = 0;
  let names = []; try { names = fs.readdirSync(tmp).filter((d) => re.test(d)); } catch {}
  for (const d of names) {
    const dir = path.join(tmp, d);
    bytes += measureTree(dir, Date.now() + 10000).bytes;
    removeCheckout(repo, dir);
    if (!fs.existsSync(dir)) n += 1;
  }
  return { n, bytes };
}

/** How long cancel waits for the killed train to go (30 s). */
export const CANCEL_WAIT_MS = 30000;

/** Is `dir` a linked worktree (never a main checkout) of the repo whose common git dir is `common`? */
function linkedWorktreeOf(dir, common) {
  if (!dir || !fs.existsSync(dir)) return false;
  const fold = foldRealOf(real);
  const top = out(git(dir, 'rev-parse', '--show-toplevel'));
  const gd = out(git(dir, 'rev-parse', '--git-dir'));
  const cd = out(git(dir, 'rev-parse', '--git-common-dir'));
  if (!top || !gd || !cd) return false;
  if (fold(top) !== fold(dir)) return false;
  const g = fold(path.resolve(dir, gd));
  const c = fold(path.resolve(dir, cd));
  return g !== c && (!common || c === common);
}

/**
 * Put the gate worktree back at the target: merge --abort when a merge is in progress, reset --hard to the target,
 * clean -fd (untracked files; ignored ones such as an editor's cache stay). Only a linked worktree of the engine repo,
 * never its main checkout and never a lane. { done, steps, why? }.
 */
export function resetGate({ gate, repo, target, root }) {
  const steps = [];
  if (!gate) return { done: false, steps, why: 'no gateWorktree is configured: the land script\'s own folder was left as it is' };
  const lanes = path.resolve(root, '.lanes');
  const rel = path.relative(lanes, gate);
  if (!rel.startsWith('..') && !path.isAbsolute(rel)) return { done: false, steps, why: `${fwd(gate)} is under .lanes/: never reset` };
  const common = (() => { const c = out(git(repo, 'rev-parse', '--git-common-dir')); if (!c) return ''; const p = path.resolve(repo, c); try { const r = fs.realpathSync.native(p); return process.platform === 'win32' ? r.toLowerCase() : r; } catch { return p; } })();
  if (!linkedWorktreeOf(gate, common)) return { done: false, steps, why: `${fwd(gate)} is not a linked worktree of the engine repo (a main checkout is never reset)` };
  const gd = path.resolve(gate, out(git(gate, 'rev-parse', '--git-dir')));
  // A git command killed with the train leaves its index lock: the gate's own, nobody else's.
  if (fs.existsSync(path.join(gd, 'index.lock'))) { try { fs.rmSync(path.join(gd, 'index.lock'), { force: true }); steps.push('removed the index lock the killed run left'); } catch {} }
  if (git(gate, 'rev-parse', '-q', '--verify', 'MERGE_HEAD').status === 0) { const a = git(gate, 'merge', '--abort'); steps.push(a.status === 0 ? 'git merge --abort' : `git merge --abort failed (${String(a.stderr || '').trim().split('\n').pop()})`); }
  const r = git(gate, 'reset', '-q', '--hard', `refs/heads/${target}`);
  if (r.status !== 0) return { done: false, steps, why: `git reset --hard ${target} failed: ${String(r.stderr || '').trim().split('\n').pop()}` };
  steps.push(`git reset --hard ${target}`);
  const c = git(gate, 'clean', '-fdq');
  steps.push(c.status === 0 ? 'git clean -fd' : `git clean -fd failed (${String(c.stderr || '').trim().split('\n').pop()})`);
  return { done: true, steps };
}

/** 3.70 (f): the ladder's steps, one line each, when it went past the process list (harness/train-stop.mjs). */
const ladderSaid = (k) => (k.steps?.length > 1 ? `\n${k.steps.join('\n')}` : '');

/**
 * 2.84 (u): cancel the running train of engine <x>. opts: { engine, by, why, env, waitMs, kill(holder) -> { killed,
 * survivors }, emit }. { ok, message, id?, gate?, refs? }. The queue is left as it was: every lane still queued, nobody
 * handed back, nobody blamed.
 */
export async function cancelEngineTrain(root, { engine = 'unity', by = '', why = '', env = process.env, waitMs = CANCEL_WAIT_MS, kill = null, killOpts = {}, emit = emitEvent } = {}) {
  const L = labelOf(engine);
  const who = String(by || '').trim().slice(0, 60);
  if (!who) return { ok: false, message: `Say who cancels it: npm run task -- train cancel --engine ${engine} --by <name> [--why "…"].` };
  const may = await mayControl({ by: who, env, root, what: `cancel the ${L} train` });
  if (!may.ok) return { ok: false, message: `The ${L} train was not cancelled. ${may.why}` };
  const ut = await import('./unity-train.mjs');
  const lockF = path.join(root, '.studio', 'locks', engineFiles(engine).lock);
  const h = ut.runningUnityTrain(root, engine);
  if (!h) return { ok: false, message: `No ${L} train is running (npm run task -- train status --engine ${engine}); nothing was changed.` };
  const reason = String(why || '').trim().slice(0, 300);
  const at = new Date().toISOString();
  // 1. The cancel file first: the train's land loop reads it and neither retries nor blames.
  writeJson(cancelFile(root, engine), { train: h.id, by: who, at, why: reason, onBehalfOf: (await import('./beta-mode.mjs')).whoActed(who, { env, root }).onBehalfOf });
  const acted = await noteStandIn({ by: who, env, root, msg: `${who} cancelled the ${L} train ${h.id} in beta mode`, why: reason });
  // 2. The train's process tree (the land run below it included). 3.70 (f): a ladder (harness/train-stop.mjs): the process
  // list, then the harness's own pid records checked by start time, Stop-Process, process groups, test hosts by name started
  // after the train began. A pid another program has taken over is never killed (2.84). Each step says its result.
  const killer = kill || (async (holder) => (await import('./train-stop.mjs')).stopTrainLadder(root, engine, holder, killOpts));
  let k = { killed: [], survivors: [] };
  try { k = await killer({ pid: h.pid, identity: h.identity, id: h.id, at: h.at, tree: { root: h.pid, groups: [] } }) || k; } catch (e) { k = { killed: [], survivors: [], error: String(e?.message || e).slice(0, 200) }; }
  for (const until = Date.now() + waitMs; trainProcessLive(h.pid, h.identity) && Date.now() < until;) sleep(200);
  if (trainProcessLive(h.pid, h.identity)) {
    const saw = k.error ? `the process list could not be read: ${k.error}` : k.rootLive === false ? 'its process start did not match the lock\'s record, so it was not killed' : `${(k.killed || []).length} of ${(k.members || []).length} process(es) of its tree ended, ${(k.survivors || []).length} still running`;
    const m = `The ${L} train ${h.id} (pid ${h.pid}) did not end within ${Math.round(waitMs / 1000)} s of being killed (${saw}); its gate worktree, refs and lock were left as they are (the cancel file is written: it neither retries nor blames).${k.error ? ' The train reads that file only between steps: it ends itself when the step it is in ends (a land run can last up to its time limit), and not before.' : ''} Try again, or stop it by hand: taskkill /PID ${h.pid} /T /F (Windows) or kill ${h.pid} (elsewhere).${ladderSaid(k)}`;
    try { emit({ type: `task.train.${engine}.cancel_failed`, agent: who, to: 'producer', track: `engine:${engine}`, status: 'blocked', msg: m.slice(0, 600), meta: { train: h.id, engine, pid: h.pid } }); } catch {}
    return { ok: false, id: h.id, message: m };
  }
  // 2.94: a check ahead of the next batch ends with the train (harness/rules-ahead.mjs), its whole process tree.
  try { await (await import('./rules-ahead.mjs')).aheadEnd(root, engine, `the train was cancelled by ${who}`); } catch { /* it ends at its time limit */ }
  try { await (await import('./land-ahead.mjs')).landAheadEnd(root, engine, `the train was cancelled by ${who}`); } catch { /* it ends at its time limit */ }
  // 3. The gate worktree back at the target, and the train's own integration refs.
  const s = ut.unityTrainSettings(root, engine);
  let gate = { done: false, steps: [], why: s.error ? s.message : '' };
  const refs = [];
  let moved = '';
  if (!s.error) {
    gate = resetGate({ gate: s.cfg.gateWorktree ? path.resolve(root, s.cfg.gateWorktree) : null, repo: s.repo, target: s.target, root });
    const prefix = `refs/heads/${engineFiles(engine).refPrefix}${h.id}`;
    for (const r of out(git(s.repo, 'for-each-ref', '--format=%(refname)', `refs/heads/${engineFiles(engine).refPrefix}`)).split('\n').filter(Boolean)) {
      if (r === prefix || r.startsWith(`${prefix}-`) || r.startsWith(`${prefix}/`)) { if (git(s.repo, 'update-ref', '-d', r).status === 0) refs.push(r.replace(/^refs\/heads\//, '')); }
    }
    const now = out(git(s.repo, 'rev-parse', '--verify', '--quiet', `refs/heads/${s.target}`));
    if (h.targetAt && now && now !== h.targetAt) moved = ` Note: ${s.target} moved while the train ran (${h.targetAt.slice(0, 8)} -> ${now.slice(0, 8)}); a killed land may have moved it: check it before the next train.`;
  }
  // The train's rules checkouts (about 1.3 GB each) go too.
  const rules = s.error ? { n: 0, bytes: 0 } : removeTrainRules(root, s.repo, h.id);
  // 4. The lock (still this train's), and the "landing" markers of its lanes.
  try { if (readJson(lockF)?.id === h.id) fs.rmSync(lockF, { force: true }); } catch {}
  try { const b = await import('./busy.mjs'); for (const t of h.lanes || []) { try { await b.clearDoneRunning(t); } catch {} } } catch {}
  const lanes = (h.lanes || []).filter(Boolean);
  const msg = `${L} train ${h.id} cancelled by ${who}${reason ? `: ${reason}` : ''}; its process tree was ended${k.fallback ? ` by ${k.fallback}` : ''}${k.killed?.length ? ` (${k.killed.length} process(es))` : ''}; ${gate.done ? `the gate worktree is back at ${s.target} (${gate.steps.join(', ')})` : `the gate worktree was not touched (${gate.why})`}${refs.length ? `; integration ref(s) ${refs.join(', ')} deleted` : ''}${rules.n ? `; ${rules.n} rules checkout(s) removed, ${(rules.bytes / 1024 ** 3).toFixed(1)} GB freed` : ''}; the queue is as it was: nobody handed back, nobody blamed${lanes.length ? `, ${lanes.join(', ')} keep their place` : ''}.`;
  try { if (ut.claimCancelEvent(root, engine, h.id)) { (await import('./train-cancel-note.mjs')).noteTrainCancelled({ engine, train: h.id, by: who, why: reason || null, stage: h.stage || null }); emit({ type: `task.train.${engine}.cancelled`, agent: who, to: 'producer', track: `engine:${engine}`, status: 'warn', msg: msg.slice(0, 600), meta: { train: h.id, engine, by: who, ...acted, why: reason || null, lanes, killed: k.killed || [], gate: gate.done ? gate.steps : null, refs, rulesRemoved: rules.n, freedBytes: rules.bytes } }); } } catch (err) { console.error(`[train] the cancel of ${h.id} could not be logged: ${err.message}`); }
  const hint = engineAutoState(root, engine, { env }).on ? `\nThe automatic start may begin the next ${L} train at its next pass: npm run task -- train auto off --engine ${engine} --by <name> [--hours N] keeps it from starting.` : '';
  // 3.70 (f): something of the train still runs after the ladder: named, with the one command, and not ok (a non-zero exit).
  if (k.left?.length) return { ok: false, id: h.id, gate, refs, left: k.left, message: `${msg}${moved}${ladderSaid(k)}\nStill running: ${k.left.map((x) => `pid ${x.pid} ${x.name}`).join(', ')}. Stop it: ${k.command}${hint}` };
  return { ok: true, id: h.id, gate, refs, message: `${msg}${moved}${ladderSaid(k)}${hint}` };
}
