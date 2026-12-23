/**
 * harness/build-marks.mjs — what a build folder says about its own outcome, and which build folders go first.
 *   markBuild     writes a small JSON file inside a build folder: { outcome: 'pass' | 'fail' | 'crash', commit, at }
 *   outcomeOf     reads it back (null when the folder has no readable mark); readMark gives the whole mark
 *   splitBuilds   the kept/removed split pruneBuilds makes: newest N by name (default), or failed-first
 *   findExe       the executable in a folder; newestRunnable / keptBuild: the newest folder that holds one
 * Failed-first: marked fail or crash folders go first, then unmarked ones older than the newest marked one (a crashed
 * build never got its mark), oldest first; passing folders only past `keep`. An unmarked folder newer than every marked one
 * may still be building: it stays. keepRunnable: the newest folder that holds an executable stays in either order, so
 * once a build was ever made one runnable build is on disk, whatever the verdict of the run that made it.
 */
import fs from 'node:fs';
import path from 'node:path';
import { nameGlobRe } from './helpers.mjs';
import { readJson } from './fsafe.mjs';

export const MARK_FILE = '.build-outcome.json';
const OUTCOMES = ['pass', 'fail', 'crash'];

/** The mark in `dir`: { outcome, commit, at }, or null when there is none or it cannot be read. */
export function readMark(dir) {
  let text;
  try { text = fs.readFileSync(path.join(dir, MARK_FILE), 'utf8'); } catch (e) { if (e.code === 'ENOENT') return null; throw e; }
  try {
    const j = JSON.parse(text);
    return OUTCOMES.includes(j?.outcome) ? { outcome: j.outcome, commit: j.commit || null, at: j.at || null } : null;
  } catch { return null; }
}

/** 'pass' | 'fail' | 'crash' from the mark in `dir`, or null. */
export function outcomeOf(dir) {
  try { return readMark(dir)?.outcome || null; } catch { return null; }
}

/** The executable in a folder: `name` when given, else the first .exe / .x86_64 / .app (three levels down at most). */
export function findExe(dir, name = null, depth = 3) {
  let ents = [];
  try { ents = fs.readdirSync(dir, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name)); } catch { return null; }
  const want = (e) => (name ? e.name === name : /\.(exe|x86_64|app)$/i.test(e.name)) && (e.isFile() || /\.app$/i.test(e.name));
  const hit = ents.find(want);
  if (hit) return path.join(dir, hit.name);
  if (depth <= 1) return null;
  for (const e of ents) {
    if (!e.isDirectory() || e.name.startsWith('.')) continue;
    const f = findExe(path.join(dir, e.name), name, depth - 1);
    if (f) return f;
  }
  return null;
}

/** The newest passing (or unmarked) build folder under engines.<x>.builds.dir; skips outcome !== 'pass'. */
export function latestBuild(root, engine) {
  const b = readJson(path.join(root, 'studio', 'game.json'), null)?.engines?.[engine]?.builds;
  if (!b || typeof b.dir !== 'string' || !b.dir.trim()) return null;
  const dir = path.resolve(root, b.dir);
  const re = nameGlobRe(typeof b.pattern === 'string' && b.pattern ? b.pattern : 'gate-*');
  let best = null;
  try {
    for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
      if (!e.isDirectory() || !re.test(e.name)) continue;
      const full = path.join(dir, e.name);
      const mark = outcomeOf(full);
      if (mark && mark !== 'pass') continue;
      const t = fs.statSync(full).mtimeMs;
      if (!best || t > best.t || (t === best.t && e.name > best.name)) best = { name: e.name, t };
    }
  } catch { return null; }
  return best ? path.join(dir, best.name) : null;
}
