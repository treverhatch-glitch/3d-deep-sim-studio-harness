/**
 * harness/train-restart.mjs — the lanes a restarted train takes, and what it keeps from the batch it came from.
 * `train decide --hold <lane> --restart` ends the running train and starts one new train; that train takes exactly the
 * running batch minus the held lanes, in the same order, so an older queued lane that was not in the batch cannot ride in
 * its place. Lanes no longer queued are left out.
 * Each batch rules check records its lanes, their heads and the target tip (.studio/engine/<x>-restart-batches.json). A
 * later train whose lanes share a recorded head with a recent batch is its restart: restart-reuse.mjs decides from the
 * recorded heads whether it only removed lanes, and the parent's green rules parts that read none of the removed lanes'
 * files are kept for the new tree (carried: <parent>): under its key, and in a sharded check whose backstop is due. A file
 * outside rules.paths, or under rules.ignore, is read by no part. Every restart says signal restart_reuse, also when reuse
 * is off. A land run's green Play Mode filters are recorded too (playReused). Off: engines.<x>.restartReuse false.
 */
import { readJson, writeJson } from './fsafe.mjs';
import { engineFileOf, git } from './helpers.mjs';
import { focusFilters, playFocusConfig, rulesFile, shardKeysAt } from './engine-rules.mjs';
import { engineTarget } from './engine-tracks.mjs';
import { activeQuarantine } from './engine-quarantine.mjs';
import { signal as emitSignal } from './signals.mjs';
import { trainOf } from './rules-kept.mjs';
import { notePlayRun, playFromCache } from './pipelines/result-cache.mjs';
import { restartShape, computeReusableParts, partReadsOf, notLooseOf, looseTest, mappedOf, sameButLoose, restartReuseMeta,
  modelledSaving, playReadsOf, restartReuseLine } from './restart-reuse.mjs';

export const batchesFile = engineFileOf('restart-batches.json');
const KEEP = 20;
const PART_KEEP = 600;
const MAX_AGE_H = 6;

/** The task ids to pin on the new train: running (in batch order) minus held, still queued. [] pins nothing. */
export function restartBatch({ running = [], held = [], queued = [] } = {}) {
  const out = new Set(held);
  const q = new Set(queued);
  return [...new Set(running)].filter((t) => !out.has(t) && q.has(t));
}

const listOf = (root, engine) => { const j = readJson(batchesFile(root, engine), []); return Array.isArray(j) ? j : []; };
const lanesOf = (lanes) => (lanes || []).map((l) => ({ task: String(l.task || ''), head: String(l.head || '') }));
const laneKeys = (lanes) => lanesOf(lanes).map((l) => `${l.task}@${l.head}`).sort();
const sameBatch = (a, b) => a?.train === b?.train && laneKeys(a?.lanes).join() === laneKeys(b?.lanes).join();

/**
 * Record a batch rules check: { train, target, lanes: [{ task, head }], at }, the newest KEEP. Returns the record. A train
 * that checks fewer lanes later keeps its earlier batch on record: that one is the parent.
 */
export function noteBatch(root, engine, { train, target, lanes = [], now = Date.now() } = {}) {
  const rec = { train: String(train || ''), target: String(target || ''), lanes: lanesOf(lanes), at: new Date(now).toISOString() };
  if (!rec.train) return null;
  writeJson(batchesFile(root, engine), [...listOf(root, engine).filter((x) => !sameBatch(x, rec)), rec].slice(-KEEP));
  return rec;
}

/**
 * The batch this train restarts: the newest other recorded batch within 6 h that shares a lane at the same head, or null.
 * An earlier batch of the same train is one only when these lanes are a part of it (a lane was taken out).
 */
export function parentOf(root, engine, { train, lanes = [], now = Date.now(), maxAgeH = MAX_AGE_H } = {}) {
  const mine = new Set(lanesOf(lanes).filter((l) => l.head).map((l) => `${l.task}@${l.head}`));
  const shrunk = (x) => {
    const was = new Set(laneKeys(x.lanes));
    return was.size > mine.size && laneKeys(lanes).every((k) => was.has(k));
  };
  const fresh = (x) => { const age = now - Date.parse(x?.at || ''); return Number.isFinite(age) && age >= 0 && age <= maxAgeH * 3600000; };
  const all = listOf(root, engine).filter((x) => x?.train && (x.train !== train || shrunk(x)) && fresh(x));
  for (let i = all.length - 1; i >= 0; i -= 1) if (lanesOf(all[i].lanes).some((l) => mine.has(`${l.task}@${l.head}`))) return all[i];
  return null;
}

/** The files a lane changed against the target: git diff --name-only target...head. null when git cannot tell. */
export function laneFiles(repo, target, head) {
  const r = git(repo, '-c', 'core.quotePath=false', 'diff', '--name-only', '-z', `${target}...${head}`);
  return r.status === 0 ? String(r.stdout || '').split('\0').filter(Boolean) : null;
}

/** The removed lanes' changed files. { files, complete, unknown: [task] }: one lane git cannot read makes it incomplete. */
export function removedFilesOf({ repo, target, removed = [], diff = laneFiles }) {
  const files = new Set();
  const unknown = [];
  for (const l of removed) {
    const f = diff(repo, target, l.head);
    if (!Array.isArray(f)) unknown.push(l.task); else for (const x of f) files.add(String(x).replace(/\\/g, '/'));
  }
  return { files: [...files], complete: unknown.length === 0, unknown };
}

/**
 * The parent batch's green rules parts: [{ id, kind, status, key, rec, seconds }] from the rules record. keys: each part's
 * key on the parent's own tree, which also finds the greens the parent itself kept from an earlier train; without them the
 * parts the parent ran on its whole batch (strict false: also when no key is on record). A slice's green is another tree's.
 */
export function parentRulesParts(root, engine, parent, keys = null, { strict = false } = {}) {
  const parts = readJson(rulesFile(root, engine), {})?.parts || {};
  const row = ([key, rec]) => ({ id: rec.filter, kind: 'rules', status: 'pass', key, rec, seconds: rec.seconds });
  const green = ([, v]) => v?.status === 'pass' && v.filter;
  const own = Object.values(keys || {}).filter((k) => k && parts[k]).map((k) => [k, parts[k]]).filter(green);
  if (own.length || (keys && strict)) return own.map(row);
  const ran = (v) => v.train === parent || (trainOf(v.train) === parent && /-whole$/.test(v.train));
  return Object.entries(parts).filter((e) => green(e) && ran(e[1])).map(row);
}

const under = (p, list) => (list || []).some((x) => p === x || p.startsWith(`${x}/`));
/** The files the rules check can see at all: under rules.paths (unset: every file) and not under rules.ignore. */
export const inRulesScope = (cfg, files = []) => files
  .filter((f) => (!cfg?.paths?.length || under(f, cfg.paths)) && !under(f, cfg?.ignore));

/**
 * Split the planned kept rules parts by the new tree's keys: the same key is kept as it is; a key that differs only in its
 * loose-files part is carried; any other difference (command, inputs, own files) runs again. { same, carry, moved }.
 */
export function keyCheck(plan, parts, keysNow) {
  const by = new Map(parts.map((p) => [p.id, p]));
  const out = { same: [], carry: [], moved: [] };
  for (const id of plan.kept.rules) {
    const p = by.get(id);
    const k = keysNow?.[id];
    if (k && k === p.key) out.same.push(id);
    else if (k && sameButLoose(p.key, k)) out.carry.push({ id, key: k, rec: p.rec });
    else out.moved.push(id);
  }
  return out;
}

/**
 * Write carried greens under the new keys (bounded as the rules record is). same: greens whose key did not move, marked
 * as carried too: the restart proved them for the new tree (rules-kept.mjs provedNow). Returns how many got a new key.
 */
export function carryGreens(root, engine, { carry = [], same = [], parent, now = Date.now() }) {
  if (!carry.length && !same.length) return 0;
  const j = readJson(rulesFile(root, engine), {}) || {};
  j.parts = j.parts && typeof j.parts === 'object' ? j.parts : {};
  const at = new Date(now).toISOString();
  for (const c of carry) {
    delete j.parts[c.key];
    j.parts[c.key] = { ...c.rec, at: c.rec.at || at, train: `${parent}-carried`, carried: parent, carriedAt: at };
  }
  for (const s of same) if (j.parts[s.key]) j.parts[s.key] = { ...j.parts[s.key], carried: parent, carriedAt: at };
  const keys = Object.keys(j.parts);
  for (const k of keys.slice(0, Math.max(0, keys.length - PART_KEEP))) delete j.parts[k];
  writeJson(rulesFile(root, engine), j);
  return carry.length;
}

// ---- the Play Mode stage ----

const playGreensFile = engineFileOf('play-greens.json');
const greensOf = (root, engine) => { const j = readJson(playGreensFile(root, engine), []); return Array.isArray(j) ? j : []; };
const leftOut = (names) => [...new Set(names)].sort().join(';');
const inForce = (root, engine) => activeQuarantine(root, engine).map((e) => e.test);
const focusOf = (root, engine) => playFocusConfig(engineTarget(engine, { root })?.cfg || {});

/**
 * After a land run: a green Play Mode stage of a focus run is recorded with its filters (those it kept too), the lanes'
 * heads, the target tip and the quarantined tests the run was told to leave out. run: the land run ({ stages, play }). The
 * record, or null.
 */
export function notePlayGreen(root, engine, { train, target, lanes = [], run = {}, quarantine, now = Date.now() } = {}) {
  const on = engineTarget(engine, { root })?.cfg?.restartReuse !== false;
  if (on) notePlayRun({ root, engine, train, target, lanes, quarantine, now }, run);
  const stage = (run.stages || []).find((x) => /play/i.test(x?.name) && /^pass/i.test(x?.status || ''));
  const focus = focusOf(root, engine);
  if (!stage || run.play?.mode !== 'focus' || !run.play.filter || !focus || !train) return null;
  const ran = run.play.filter.split(focus.join);
  const rec = { train: String(train), target: String(target || ''), lanes: lanesOf(lanes), at: new Date(now).toISOString(),
    filters: [...new Set([...ran, ...(run.play.kept || [])])], seconds: (Number(stage.seconds) || 0) / ran.length,
    quarantine: leftOut(quarantine || inForce(root, engine)) };
  writeJson(playGreensFile(root, engine), [...greensOf(root, engine), rec].slice(-KEEP));
  return rec;
}

/**
 * A green Play record's parts, with their read sets for the removed lanes' `files`. [] when it left out other tests
 * than `quarantine`, today's: a test lifted since then did not run in it.
 */
function playParts(root, engine, rec, files, quarantine = inForce(root, engine)) {
  if (!rec || rec.quarantine !== leftOut(quarantine)) return [];
  const focus = focusOf(root, engine);
  const filtersOf = (f) => focusFilters({ changed: [f], map: focus?.map }).filters || [];
  const reads = (filter) => playReadsOf({ focus, filter, files, filtersOf });
  const part = (id) => ({ id, kind: 'play', status: 'pass', seconds: rec.seconds, reads: reads(id) });
  return rec.filters.map(part);
}

/** The newest green Play record of the last 6 hours that these lanes only shrink: { rec, shape }, or null. */
function playParent(root, engine, { target, lanes, now }) {
  for (const rec of greensOf(root, engine).reverse()) {
    if (!(now - Date.parse(rec.at) <= MAX_AGE_H * 3600000)) continue;
    const shape = restartShape({ parent: rec, current: { target, lanes: lanesOf(lanes) } });
    if (shape.reuse) return { rec, shape };
  }
  return null;
}

/**
 * The Play Mode selection without the filters a restart keeps green: { ...selection, filter, kept, why }, mode "skip" when
 * all are kept. A full selection, a target that moved or an added lane: the selection as given. o: { root, engine, repo,
 * target, lanes, quarantine, log }. deps: { on, diff, now }.
 */
export function playReused(o, asked, deps = {}) {
  const { root, engine = 'unity', repo, target, lanes = [] } = o;
  const on = deps.on ?? engineTarget(engine, { root })?.cfg?.restartReuse !== false;
  const selection = on ? playFromCache({ ...o, engine }, asked) : asked;
  if (selection?.keyed) return selection;
  const focus = focusOf(root, engine);
  if (!on || !focus || selection?.mode !== 'focus' || !selection.filter) return selection;
  const hit = playParent(root, engine, { target, lanes, now: deps.now ? deps.now() : Date.now() });
  if (!hit) return selection;
  const rf = removedFilesOf({ repo, target, removed: hit.shape.removed, diff: deps.diff || laneFiles });
  const parts = playParts(root, engine, hit.rec, rf.files, o.quarantine);
  const plan = computeReusableParts({ shape: hit.shape, parts, removedFiles: rf.files, filesComplete: rf.complete });
  const all = selection.filter.split(focus.join);
  const kept = all.filter((f) => plan.kept.play.includes(f));
  if (!kept.length) return selection;
  const left = all.filter((f) => !kept.includes(f));
  const why = `${kept.length} of ${all.length} Play filter(s) kept green from train ${hit.rec.train}: ${kept.join(', ')}`;
  (o.log || (() => {}))(`[restart-reuse] ${why}`);
  return { ...selection, mode: left.length ? 'focus' : 'skip', filter: left.join(focus.join), kept, why: `${selection.why}; ${why}` };
}

/** Each rules part's key on the tree of o.lanes on o.tip, or null when it cannot be built. */
const headKeys = (o) => {
  const c = o.chain ? o.chain(o.tip, o.lanes) : null;
  return c?.head ? shardKeysAt({ repo: o.repo, sha: c.head, cfg: o.cfg, from: o.from || [], extraFrom: o.extraFrom || [] }) : null;
};

/** Patterns of files that are no loose files: the settings' own, and those of `files` a map entry gives to some part. */
const owned = (cfg, files) => [...notLooseOf(cfg), ...mappedOf(cfg.focus?.map, files)];

/**
 * The parts a batch without the removed lanes keeps, carried under its keys. was: { train, lanes }, the batch before;
 * keysAt(o): headKeys or a stand-in; strict: parentRulesParts's. { plan, rules, carried }.
 */
function carryRules(o, { was, shape, files, complete, keysAt, strict, now }) {
  const { root, engine, cfg } = o;
  const before = cfg?.shards && shape.reuse && complete ? keysAt({ ...o, lanes: was.lanes }) : null;
  const rules = cfg?.shards ? parentRulesParts(root, engine, was.train, before, { strict }) : [];
  // With rules.shards.keep "tree" a part's key is the whole tree it can see: any file in scope moves it.
  const removedFiles = inRulesScope(cfg, files);
  for (const p of rules) p.reads = cfg.shards.keep === 'reads' ? partReadsOf(cfg, p.id, removedFiles) : null;
  const plan = computeReusableParts({ shape, parts: rules, removedFiles, filesComplete: complete, notLoose: owned(cfg, removedFiles) });
  if (!plan.reuse || !plan.kept.rules.length) return { plan, rules, carried: 0 };
  const kc = keyCheck(plan, rules, keysAt(o));
  const key = new Map(rules.map((p) => [p.id, p.key]));
  const same = kc.same.map((id) => ({ key: key.get(id) }));
  const carried = carryGreens(root, engine, { carry: kc.carry, same, parent: was.train, now });
  for (const m of kc.moved) {
    plan.kept.rules.splice(plan.kept.rules.indexOf(m), 1);
    plan.rerun.rules.push(m);
    plan.why[m] = 'its key moved beyond the loose files';
  }
  return { plan, rules, carried };
}

/** Why every mapped part runs again though no map entry names a removed file: the line that says so, or ''. */
function looseLine(plan, rules, cfg, files) {
  if (plan.kept.rules.length || rules.length < 2) return '';
  const seen = inRulesScope(cfg, files);
  const loose = seen.filter(looseTest(rules, owned(cfg, seen)));
  if (!loose.length || loose.length < seen.length) return '';
  const dirs = [...new Set(loose.map((f) => f.split('/').slice(0, -1).join('/') || '.'))].slice(0, 3);
  return `[restart-reuse] all ${rules.length} rules parts run again for ${loose.length} file(s) no part names (${dirs.join(', ')}): `
    + 'give them an owner (rules.focus.map), or list them in rules.shards.looseRestOnly or rules.ignore if no rules test reads them';
}

/**
 * Before a batch rules check (o: rulesGate's arguments): record the batch, find its parent, keep what may be kept and
 * say restart_reuse. deps: { on, signal, diff, keysAt, now }. Returns { plan, meta, carried } or null (no parent).
 */
export function restartReuseAt(o = {}, deps = {}) {
  const { root, engine = 'unity', id: train, tip, repo } = o;
  const now = deps.now ? deps.now() : Date.now();
  if (!root || !train || !Array.isArray(o.lanes) || !o.lanes.length) return null;
  noteBatch(root, engine, { train, target: tip, lanes: o.lanes, now });
  const parent = parentOf(root, engine, { train, lanes: o.lanes, now });
  if (!parent) return null;
  const shape = restartShape({ parent, current: { target: tip, lanes: lanesOf(o.lanes) }, on: deps.on !== false });
  const rf = shape.reuse ? removedFilesOf({ repo, target: tip, removed: shape.removed, diff: deps.diff || laneFiles })
    : { files: [], complete: true };
  const keysAt = deps.keysAt || headKeys;
  const { plan, rules, carried } = carryRules({ ...o, root, engine },
    { was: parent, shape, files: rf.files, complete: rf.complete, keysAt, strict: !deps.keysAt, now });
  const green = playParent(root, engine, { target: tip, lanes: o.lanes, now })?.rec;
  const play = green?.train === parent.train ? playParts(root, engine, green, rf.files) : [];
  const pp = computeReusableParts({ shape, parts: play, removedFiles: rf.files, filesComplete: rf.complete });
  for (const k of ['kept', 'rerun']) plan[k].play = pp[k].play;
  const secs = Object.fromEntries([...rules, ...play].map((p) => [p.id, p.seconds]));
  const meta = { ...restartReuseMeta({ engine, train, parent: parent.train, plan, removedLanes: shape.removed, carried }),
    ...(rf.unknown?.length ? { filesUnknown: rf.unknown } : {}),
    unrecorded: play.length ? ['land'] : ['land', 'play'], model: modelledSaving(plan, secs) };
  const line = restartReuseLine(meta);
  const log = o.log || ((m) => process.stderr.write(`${m}\n`));
  log(line);
  const loose = shape.reuse ? looseLine(plan, rules, o.cfg, rf.files) : '';
  if (loose) log(loose);
  (deps.signal || emitSignal)('restart_reuse', meta, { agent: 'unity-train', msg: line });
  return { plan, meta, carried };
}
