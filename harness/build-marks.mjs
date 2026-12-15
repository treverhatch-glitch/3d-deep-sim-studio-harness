/**
 * harness/build-marks.mjs — what a build folder says about its own outcome, and which build folders go first.
 *   markBuild   writes a small JSON file inside a build folder: { outcome: 'pass' | 'fail' | 'crash', commit, at }
 *   outcomeOf   reads it back (null when the folder has no readable mark)
 *   splitBuilds the kept/removed split pruneBuilds makes: newest N by name (default), or failed-first
 * Failed-first: marked fail or crash folders go first, then unmarked ones older than the newest marked one (a crashed
 * build never got its mark), oldest first; passing folders only past `keep`. An unmarked folder newer than every marked one
 * may still be building: it stays.
 */
import fs from 'node:fs';
import path from 'node:path';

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

/** 'pass' | 'fail' | 'crash' from the mark in `dir`, or null. */
export function outcomeOf(dir) {
  try {
    const j = JSON.parse(fs.readFileSync(path.join(dir, MARK_FILE), 'utf8'));
    return OUTCOMES.includes(j?.outcome) ? j.outcome : null;
  } catch { return null; }
}

/**
 * Splits `items` ([{ name, p, m }]) into { kept, removed } (removal order). Default: newest `keep` (at least 1) by name,
 * plus `latestName`. order 'failed-first': see the file header; `keep` may be 0; `protect` names are always kept.
 */
export function splitBuilds(items, { keep = 3, latestName = null, order = null, protect = [] } = {}) {
  const kept = []; const removed = [];
  if (order !== 'failed-first') {
    items.sort((a, b) => (a.name < b.name ? 1 : a.name > b.name ? -1 : b.m - a.m));
    const n = Math.max(1, Math.floor(Number(keep)) || 1);
    items.forEach((it, i) => { (i < n || it.name === latestName ? kept : removed).push(it); });
    return { kept, removed };
  }
  const marks = new Map(items.map((it) => [it.name, outcomeOf(it.p)]));
  const newestMarked = Math.max(-1, ...items.filter((it) => marks.get(it.name)).map((it) => it.m));
  const held = (it) => protect.includes(it.name) || it.name === latestName;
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
  return { kept, removed };
}
