/**
 * harness/train-restart.mjs — the lanes a restarted train takes, and what it keeps from the batch it came from.
 * `train decide --hold <lane> --restart` ends the running train and starts one new train; that train takes exactly the
 * running batch minus the held lanes, in the same order, so an older queued lane that was not in the batch cannot ride in
 * its place. Lanes no longer queued are left out.
 * Each batch rules check records its lanes, their heads and the target tip (.studio/engine/<x>-restart-batches.json). A
 * later train whose lanes share a recorded head with a recent batch is its restart: restart-reuse.mjs decides from the
 * recorded heads whether it only removed lanes, and the parent's green rules parts that read none of the removed lanes'
 * files are kept under the new tree's keys (carried: <parent>). Every such restart says signal restart_reuse, also when
 * reuse is off. Off: engines.<x>.restartReuse false (nothing is carried; the check runs as before).
 */
import { readJson, writeJson } from './fsafe.mjs';
import { engineFileOf, git } from './helpers.mjs';
import { rulesFile, shardKeysAt } from './engine-rules.mjs';
import { signal as emitSignal } from './signals.mjs';
import { restartShape, computeReusableParts, partReadsOf, notLooseOf, sameButLoose, restartReuseMeta,
  modelledSaving } from './restart-reuse.mjs';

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

/** Record a batch rules check: { train, target, lanes: [{ task, head }], at }, the newest KEEP. Returns the record. */
export function noteBatch(root, engine, { train, target, lanes = [], now = Date.now() } = {}) {
  const rec = { train: String(train || ''), target: String(target || ''), lanes: lanesOf(lanes), at: new Date(now).toISOString() };
  if (!rec.train) return null;
  writeJson(batchesFile(root, engine), [...listOf(root, engine).filter((x) => x?.train !== rec.train), rec].slice(-KEEP));
  return rec;
}

/** The batch this train restarts: the newest other recorded batch within 6 h that shares a lane at the same head, or null. */
export function parentOf(root, engine, { train, lanes = [], now = Date.now(), maxAgeH = MAX_AGE_H } = {}) {
  const mine = new Set(lanesOf(lanes).filter((l) => l.head).map((l) => `${l.task}@${l.head}`));
  const fresh = (x) => { const age = now - Date.parse(x?.at || ''); return Number.isFinite(age) && age >= 0 && age <= maxAgeH * 3600000; };
  const all = listOf(root, engine).filter((x) => x?.train && x.train !== train && fresh(x));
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

/** The parent train's kept green rules parts: [{ id, kind, status, key, rec, seconds }] from the rules record. */
export function parentRulesParts(root, engine, parent) {
  const parts = readJson(rulesFile(root, engine), {})?.parts || {};
  return Object.entries(parts).filter(([, v]) => v?.train === parent && v.status === 'pass' && v.filter)
    .map(([key, rec]) => ({ id: rec.filter, kind: 'rules', status: 'pass', key, rec, seconds: rec.seconds }));
}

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

/** Write carried greens under the new keys (bounded as the rules record is). Returns how many were written. */
export function carryGreens(root, engine, { carry = [], parent, now = Date.now() }) {
  if (!carry.length) return 0;
  const j = readJson(rulesFile(root, engine), {}) || {};
  j.parts = j.parts && typeof j.parts === 'object' ? j.parts : {};
  const at = new Date(now).toISOString();
  for (const c of carry) {
    delete j.parts[c.key];
    j.parts[c.key] = { ...c.rec, at: c.rec.at || at, train: `${parent}-carried`, carried: parent };
  }
  const keys = Object.keys(j.parts);
  for (const k of keys.slice(0, Math.max(0, keys.length - PART_KEEP))) delete j.parts[k];
  writeJson(rulesFile(root, engine), j);
  return carry.length;
}

const headKeys = (o) => {
  const c = o.chain ? o.chain(o.tip, o.lanes) : null;
  return c?.head ? shardKeysAt({ repo: o.repo, sha: c.head, cfg: o.cfg, from: o.from || [], extraFrom: o.extraFrom || [] }) : null;
};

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
  const parts = o.cfg?.shards?.keep === 'reads' ? parentRulesParts(root, engine, parent.train) : [];
  for (const p of parts) p.reads = partReadsOf(o.cfg, p.id);
  const rf = shape.reuse ? removedFilesOf({ repo, target: tip, removed: shape.removed, diff: deps.diff || laneFiles })
    : { files: [], complete: true };
  const plan = computeReusableParts({ shape, parts, removedFiles: rf.files, filesComplete: rf.complete, notLoose: notLooseOf(o.cfg) });
  let carried = 0;
  if (plan.reuse && plan.kept.rules.length) {
    const kc = keyCheck(plan, parts, (deps.keysAt || headKeys)(o));
    carried = carryGreens(root, engine, { carry: kc.carry, parent: parent.train, now });
    for (const m of kc.moved) {
      plan.kept.rules.splice(plan.kept.rules.indexOf(m), 1);
      plan.rerun.rules.push(m);
      plan.why[m] = 'its key moved beyond the loose files';
    }
  }
  const secs = Object.fromEntries(parts.map((p) => [p.id, p.seconds]));
  const meta = { ...restartReuseMeta({ engine, train, parent: parent.train, plan, removedLanes: shape.removed, carried }),
    ...(rf.unknown?.length ? { filesUnknown: rf.unknown } : {}), unrecorded: ['land', 'play'], model: modelledSaving(plan, secs) };
  (deps.signal || emitSignal)('restart_reuse', meta, { agent: 'unity-train' });
  return { plan, meta, carried };
}
