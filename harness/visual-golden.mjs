/**
 * harness/visual-golden.mjs — the golden frames of each graphics preset and the queue of blesses that wait.
 * Goldens: <visual.goldenDir, default .studio/visual/golden>/<preset>/<frame>. A bless copies each new frame beside its
 * golden and renames it over it (one rename per file, never a half-written frame); the golden it replaces is kept as
 * <frame>.prev (one generation back) and bless.json lists what the bless changed, so unbless() restores it.
 * The queue (.studio/visual/bless-queue.json) holds blesses that wait for their landings to verify, with copies of
 * their frames (.studio/visual/bless-queue/<lane>/<preset>/), since the capture folder of a run is pruned.
 */
import fs from 'node:fs';
import path from 'node:path';
import { readJson, writeJson, tempPath, renameWithRetry } from './fsafe.mjs';

export const GOLDEN_DIR_DEFAULT = path.join('.studio', 'visual', 'golden');
const QUEUE_FILE = path.join('.studio', 'visual', 'bless-queue.json');
const STAGE_DIR = path.join('.studio', 'visual', 'bless-queue');
const MANIFEST = 'bless.json';
const safe = (s) => String(s || 'x').replace(/[^\w.-]+/g, '-').slice(0, 80) || 'x';

/** The golden folder of a preset. goldenDir: visual.goldenDir (studio root relative) or the default. */
export const presetDir = (root, preset, goldenDir = '') => path.join(path.resolve(root, goldenDir || GOLDEN_DIR_DEFAULT), safe(preset));

/** Copy a file onto `dest` through a temp file and a rename: a reader sees the old file or the new one, never half. */
function copyAtomic(src, dest) {
  const tmp = tempPath(dest);
  fs.copyFileSync(src, tmp);
  if (!renameWithRetry(tmp, dest)) { fs.rmSync(tmp, { force: true }); throw new Error(`could not replace ${dest}`); }
}

/**
 * Make `files` (absolute paths) the goldens of a preset. The previous generation's .prev files go; each replaced
 * golden becomes <name>.prev. Returns { dir, frames, replaced, added }. Throws when a frame cannot be read.
 */
export function blessFrames({ root, preset, files, goldenDir = '', lane = '', commit = '', now = Date.now() }) {
  const dir = presetDir(root, preset, goldenDir);
  fs.mkdirSync(dir, { recursive: true });
  for (const f of files) if (!fs.statSync(f).isFile()) throw new Error(`${f} is not a file`);
  for (const n of fs.readdirSync(dir)) if (n.endsWith('.prev')) fs.rmSync(path.join(dir, n), { force: true });
  const replaced = [];
  const added = [];
  for (const f of files) {
    const name = path.basename(f);
    const dest = path.join(dir, name);
    if (fs.existsSync(dest)) { copyAtomic(dest, `${dest}.prev`); replaced.push(name); } else added.push(name);
    copyAtomic(f, dest);
  }
  writeJson(path.join(dir, MANIFEST), { lane, commit, at: new Date(now).toISOString(), replaced, added });
  return { dir, frames: [...replaced, ...added], replaced, added };
}

/** Undo the last bless of a preset: each <name>.prev back over <name>, frames it added removed. { ok, restored, removed, why } */
export function unbless({ root, preset, goldenDir = '' }) {
  const dir = presetDir(root, preset, goldenDir);
  const m = readJson(path.join(dir, MANIFEST), null);
  if (!m || !Array.isArray(m.replaced)) return { ok: false, restored: [], removed: [], why: `no bless of preset ${preset} to undo` };
  const restored = [];
  for (const name of m.replaced) {
    const prev = path.join(dir, `${name}.prev`);
    if (!fs.existsSync(prev)) continue;
    if (!renameWithRetry(prev, path.join(dir, name))) return { ok: false, restored, removed: [], why: `could not restore ${name}` };
    restored.push(name);
  }
  const removed = [];
  for (const name of m.added || []) { fs.rmSync(path.join(dir, name), { force: true }); removed.push(name); }
  fs.rmSync(path.join(dir, MANIFEST), { force: true });
  return { ok: true, restored, removed, lane: m.lane || '' };
}

// ---- the queue ----

export function readQueue(root) {
  const j = readJson(path.join(root, QUEUE_FILE), null);
  return { items: Array.isArray(j?.items) ? j.items.filter((x) => x && x.lane && x.preset) : [] };
}
export const saveQueue = (root, q) => writeJson(path.join(root, QUEUE_FILE), { items: q.items });

/** Copy a bless's frames into the queue's own folder; returns the copies' absolute paths. */
export function stageFrames(root, lane, preset, files) {
  const dir = path.join(root, STAGE_DIR, safe(lane), safe(preset));
  fs.rmSync(dir, { recursive: true, force: true });
  fs.mkdirSync(dir, { recursive: true });
  return files.map((f) => { const d = path.join(dir, path.basename(f)); fs.copyFileSync(f, d); return d; });
}

/** Remove a queued bless's frame copies. */
export function unstage(root, item) {
  const dir = path.join(root, STAGE_DIR, safe(item.lane), safe(item.preset));
  try { fs.rmSync(dir, { recursive: true, force: true }); } catch { /* left for a person */ }
}
