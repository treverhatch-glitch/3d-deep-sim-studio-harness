/**
 * harness/build-cleanup.mjs — build folders that failed or crashed go first, so a full disk never keeps a broken build.
 *   afterVerdict   at every post-land verdict: marks the build, removes failed/crashed folders and (keep 0) passing ones,
 *                  except the one passing folder a playtest still waits for
 *   afterTrainEnd  at a red or cancelled train end: removes failed/crashed folders only
 *   underPressure  below the disk floor: failed/crashed first, then passing ones beyond what a playtest holds
 *   pressureItems  the same order as a plan for the janitor ([{ kind, path, bytes, last, why }]); removes nothing
 * Folders come from engines.<x>.builds { dir, pattern }; engines.<x>.builds.cleanup: false turns all of this off.
 * Only direct, real child folders of that folder are touched (pruneBuilds' guards); a held folder is never removed.
 */
import fs from 'node:fs';
import path from 'node:path';
import { readJson } from './fsafe.mjs';
import { bytesUnder, freeDiskGb } from './helpers.mjs';
import { buildsConfig, pruneBuilds } from './engine-clean.mjs';
import { enginesConfig } from './engine-tracks.mjs';
import { markBuild, outcomeOf } from './build-marks.mjs';
import { playtestConfig, playtestFile, readLandBuilds } from './playtest.mjs';
import { spool } from './stats/spool.mjs';

export { markBuild } from './build-marks.mjs';
const GB = 1024 ** 3;
const say = (log, m) => { try { (log || (() => {}))(m); } catch { /* a log line only */ } };
const inside = (dir, p) => { const r = path.relative(dir, p); return r !== '' && !r.startsWith('..') && !path.isAbsolute(r); };

/** The builds config when cleanup is on (engines.<x>.builds.cleanup is not false), else null. */
function configOf(root, engine) {
  if (enginesConfig(root)[engine]?.builds?.cleanup === false) return null;
  return buildsConfig(engine, { root });
}

/**
 * The build folder a playtest still waits for, or null: the engine sets a usable playtest, and the newest land build
 * sits in the builds folder and is not the commit already promoted. Returns the folder's name.
 */
export function keepForPlaytest({ root, engine }) {
  try {
    const bc = buildsConfig(engine, { root });
    const pt = playtestConfig(engine, { root });
    if (!bc || !pt || pt.bad) return null;
    const newest = readLandBuilds(root, engine).filter((b) => fs.existsSync(b.output)).pop();
    if (!newest || !inside(bc.dir, newest.output)) return null;
    const done = readJson(playtestFile(root, engine))?.last;
    if (done?.commit && done.commit === newest.commit) return null;
    return path.relative(bc.dir, newest.output).split(path.sep)[0];
  } catch { return null; }
}

/** The newest folder of the builds folder that has no mark yet (the one this verdict is about), or null. */
function newestUnmarked(bc) {
  let best = null;
  try {
    for (const e of fs.readdirSync(bc.dir, { withFileTypes: true })) {
      const p = path.join(bc.dir, e.name);
      if (!e.isDirectory() || e.isSymbolicLink() || outcomeOf(p)) continue;
      const m = fs.statSync(p).mtimeMs;
      if (!best || m > best.m) best = { p, m };
    }
  } catch { return null; }
  return best?.p || null;
}

/** The named folder when it is a real child folder of the builds folder (held whatever its mark), else null. */
function heldName(bc, want) {
  if (typeof want !== 'string' || !want || path.basename(want) !== want) return null;
  const p = path.join(bc.dir, want);
  try { return fs.lstatSync(p).isDirectory() ? want : null; } catch { return null; }
}

/** One failed-first prune with a before/after figure and one stats row. Returns { removed, kept, freedGb }. */
function pruneNow({ root, bc, keep, protect, trigger, log, dryRun }) {
  const before = freeDiskGb(root);
  const plan = pruneBuilds({ ...bc, keep, root, order: 'failed-first', protect, dryRun: true });
  const sizes = (plan.removed || []).map((n) => bytesUnder(path.join(bc.dir, n), 200000));
  const res = dryRun ? plan : pruneBuilds({ ...bc, keep, root, order: 'failed-first', protect, log });
  if (plan.refused) say(log, `builds not cleaned: ${plan.refused}`);
  const removed = res.removed || [];
  if (!removed.length) return { removed, kept: res.kept || [], freedGb: 0 };
  if (!(res.kept || []).length && !dryRun) {
    try { fs.rmSync(path.join(bc.dir, 'LATEST.txt'), { force: true }); } catch { /* a pointer */ }
  }
  const freedGb = Math.round((sizes.reduce((a, b) => a + b, 0) / GB) * 100) / 100;
  if (!dryRun) {
    const after = freeDiskGb(root);
    spool(root, 'disk_janitor', { free_gb_before: before, free_gb_after: after, freed_gb: freedGb, removed_n: removed.length, trigger });
  }
  return { removed, kept: res.kept || [], freedGb };
}

const OUTCOME = { pass: 'pass', fail: 'fail', red: 'fail', unhonoured: 'fail' };

/**
 * Called at every post-land verdict. outcome: 'pass', 'fail' (or 'red') or anything else (an infrastructure answer: the
 * build counts as crashed). buildDir: the folder of this build (default: the newest unmarked one). keepForPlaytest:
 * undefined asks the playtest settings, a folder name or true (the newest passing one) holds that one, false none.
 */
export function afterVerdict({ root, engine, outcome, buildDir = null, commit = null, keepForPlaytest: hold, log, dryRun = false } = {}) {
  try {
    const bc = configOf(root, engine);
    if (!bc) return { skipped: true, removed: [], kept: [] };
    const dir = buildDir || newestUnmarked(bc);
    if (dir && inside(bc.dir, path.resolve(dir)) && !dryRun) markBuild(path.resolve(dir), { outcome: OUTCOME[outcome] || 'crash', commit });
    const want = hold === undefined ? keepForPlaytest({ root, engine }) : hold === true ? newestPass(bc) : hold || null;
    const held = heldName(bc, want);
    return pruneNow({ root, bc, keep: 0, protect: held ? [held] : [], trigger: 'verdict', log, dryRun });
  } catch (e) { say(log, `build cleanup failed: ${e.message}`); return { removed: [], kept: [], error: e.message }; }
}

/** The name of the newest passing folder, or null. */
function newestPass(bc) {
  const rows = passing(bc);
  return rows.length ? rows[rows.length - 1].name : null;
}

/** The passing folders of the builds folder, oldest first: [{ name, m }]. */
function passing(bc) {
  try {
    return fs.readdirSync(bc.dir, { withFileTypes: true })
      .filter((e) => e.isDirectory() && !e.isSymbolicLink() && outcomeOf(path.join(bc.dir, e.name)) === 'pass')
      .map((e) => ({ name: e.name, m: fs.statSync(path.join(bc.dir, e.name)).mtimeMs })).sort((a, b) => a.m - b.m);
  } catch { return []; }
}

/** Called when a train ended red or cancelled: removes failed and crashed folders, every passing one stays. */
export function afterTrainEnd({ root, engine, outcome, log, dryRun = false } = {}) {
  try {
    const bc = configOf(root, engine);
    const ended = ['red', 'cancelled', 'canceled', 'fail', 'failed'].includes(String(outcome));
    if (!bc || !ended) return { skipped: true, removed: [], kept: [] };
    return pruneNow({ root, bc, keep: Infinity, protect: [], trigger: 'train-end', log, dryRun });
  } catch (e) { say(log, `build cleanup failed: ${e.message}`); return { removed: [], kept: [], error: e.message }; }
}

/** Below the disk floor: failed/crashed folders first, then passing ones except the one a playtest holds. */
export function underPressure({ root, engine, log, dryRun = false } = {}) {
  try {
    const bc = configOf(root, engine);
    if (!bc) return { skipped: true, removed: [], kept: [] };
    const held = heldName(bc, keepForPlaytest({ root, engine }));
    return pruneNow({ root, bc, keep: 0, protect: held ? [held] : [], trigger: 'pressure', log, dryRun });
  } catch (e) { say(log, `build cleanup failed: ${e.message}`); return { removed: [], kept: [], error: e.message }; }
}

/** The janitor's plan items for every engine, in removal order, without removing anything. */
export function pressureItems(root) {
  const out = [];
  for (const engine of Object.keys(enginesConfig(root))) {
    try {
      const bc = configOf(root, engine);
      if (!bc) continue;
      const held = heldName(bc, keepForPlaytest({ root, engine }));
      const plan = pruneBuilds({ ...bc, keep: 0, root, order: 'failed-first', protect: held ? [held] : [], dryRun: true });
      for (const name of plan.removed || []) {
        const p = path.join(bc.dir, name);
        const o = outcomeOf(p);
        out.push({ kind: 'build', path: p, bytes: bytesUnder(p, 200000), last: fs.statSync(p).mtimeMs,
          why: `${o === 'pass' ? 'a passing' : 'a failed or crashed'} ${engine} build in ${bc.dir}` });
      }
    } catch { /* this engine's builds are skipped */ }
  }
  return out;
}
