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

export const MARK_FILE = '.build-outcome.json';
const OUTCOMES = ['pass', 'fail', 'crash'];

/** Writes the mark into `dir` (a real folder, not a link). True when written; never throws. */
export function markBuild(dir, { outcome, commit = null, at = new Date().toISOString() } = {}) {
  try {
    if (!OUTCOMES.includes(outcome) || fs.lstatSync(dir).isSymbolicLink() || !fs.statSync(dir).isDirectory()) return false;
    fs.writeFileSync(path.join(dir, MARK_FILE), `${JSON.stringify({ outcome, commit, at })}\n`);
    return true;
  } catch { return false; }
}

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

/**
 * The name of the newest folder of `items` ([{ name, p, m }]) that holds an executable, or null. A folder marked pass
 * or fail goes before an unmarked one (it may still be building), and both before a crashed one. Newest is by time,
 * with the name deciding a tie; byName: by name first, the order a by-name prune keeps folders in.
 */
export function newestRunnable(items, { exe = null, byName = false } = {}) {
  const rank = (o) => (o === 'pass' || o === 'fail' ? 0 : o ? 2 : 1);
  const rows = items.map((it) => ({ it, r: rank(outcomeOf(it.p)) })).filter((x) => findExe(x.it.p, exe));
  const name = (a, b) => (a.it.name < b.it.name ? 1 : a.it.name > b.it.name ? -1 : 0);
  const time = (a, b) => b.it.m - a.it.m;
  rows.sort((a, b) => a.r - b.r || (byName ? name(a, b) || time(a, b) : time(a, b) || name(a, b)));
  return rows.length ? rows[0].it.name : null;
}

/**
 * The newest runnable build kept in a builds folder ({ dir, pattern }, absolute dir), as a land-build record:
 * { at, commit, output, tasks: [], mark, folder }, or null. `at` is the mark's time, else the folder's.
 */
export function keptBuild(bc, { exe = null } = {}) {
  if (!bc || typeof bc.dir !== 'string' || !path.isAbsolute(bc.dir)) return null;
  const re = nameGlobRe(typeof bc.pattern === 'string' && bc.pattern ? bc.pattern : 'gate-*');
  let names = [];
  try { names = fs.readdirSync(bc.dir); } catch (e) { if (e.code === 'ENOENT') return null; throw e; }
  const items = [];
  for (const name of names.filter((n) => re.test(n))) {
    const p = path.join(bc.dir, name);
    const l = fs.lstatSync(p);
    if (l.isDirectory() && !l.isSymbolicLink()) items.push({ name, p, m: l.mtimeMs });
  }
  const name = newestRunnable(items, { exe });
  if (!name) return null;
  const it = items.find((x) => x.name === name);
  const mark = readMark(it.p);
  const at = mark?.at && Number.isFinite(Date.parse(mark.at)) ? mark.at : new Date(it.m).toISOString();
  return { at, commit: mark?.commit || null, output: findExe(it.p, exe), tasks: [], mark: mark?.outcome || null, folder: it.p };
}

/**
 * Splits `items` ([{ name, p, m }]) into { kept, removed } (removal order). Default: newest `keep` (at least 1) by name,
 * plus `latestName`. order 'failed-first': see the file header; `keep` may be 0. `protect` names, and with keepRunnable
 * the newest runnable folder (`exe`: the executable's name, default any), are always kept.
 */
export function splitBuilds(items, { keep = 3, latestName = null, order = null, protect = [], keepRunnable = false, exe = null } = {}) {
  const kept = []; const removed = [];
  const runnable = keepRunnable ? newestRunnable(items, { exe, byName: order !== 'failed-first' }) : null;
  const held = (it) => protect.includes(it.name) || it.name === latestName || it.name === runnable;
  if (order !== 'failed-first') {
    items.sort((a, b) => (a.name < b.name ? 1 : a.name > b.name ? -1 : b.m - a.m));
    const n = Math.max(1, Math.floor(Number(keep)) || 1);
    items.forEach((it, i) => { (i < n || held(it) ? kept : removed).push(it); });
    return { kept, removed, runnable };
  }
  const marks = new Map(items.map((it) => [it.name, outcomeOf(it.p)]));
  const newestMarked = Math.max(-1, ...items.filter((it) => marks.get(it.name)).map((it) => it.m));
  const bad = []; const good = [];
  for (const it of items) {
    const o = marks.get(it.name);
    if (o === 'fail' || o === 'crash' || (!o && it.m < newestMarked)) bad.push(it);
    else if (o === 'pass') good.push(it);
    else kept.push(it);
  }
  const oldest = (a, b) => a.m - b.m || (a.name < b.name ? -1 : 1);
  const n = Math.max(0, Math.floor(Number(keep)) || 0);
  good.sort((a, b) => oldest(b, a));
  kept.push(...good.slice(0, n));
  for (const it of [...bad.sort(oldest), ...good.slice(n).sort(oldest)]) (held(it) ? kept : removed).push(it);
  return { kept, removed, runnable };
}
