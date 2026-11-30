/**
 * harness/engine-flakes.mjs — 3.00 (d): what the engine train keeps about listed flaky tests (.studio/train/<x>-flakes.json).
 * Per test, the outcomes of its last 20 land runs (red or not), none older than 7 days: a test is "flaky" only while one
 * of those runs is red. { tests: { <name>: { w: [[at, red 0|1], ...], at, probeRed?, probeGreen? } }, told: { <key>: at } }.
 * The 2.86 shape ({ runs, reds, lastRed }, counted for ever) is read as a window that starts at lastRed when that is
 * inside 7 days, else empty. noteFlakes counts one run; flakeLines is the `train status` text. 3.20: noteTimeoutFlake counts
 * a test that failed only by its time limit and passed on its by-name retry (any test, listed or not).
 */
import path from 'node:path';
import { withLandLock } from './merge-lane.mjs';
import { readJson } from './fsafe.mjs';
import { writeJsonTmp } from './helpers.mjs';
import { emitEvent } from './event.mjs';

export const FLAKE_RUNS = 20;
export const FLAKE_DAYS = 7;
const DAY = 86400000;
const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
export const shortDate = (iso) => { const d = new Date(iso); return Number.isNaN(d.getTime()) ? '?' : `${d.getUTCDate()} ${MONTHS[d.getUTCMonth()]}`; };

const flakesFile = (root, engine) => path.join(root, '.studio', 'train', `${engine}-flakes.json`);

/** Does a test's full name match engines.<x>.flakyTests (a full name, or a prefix ending in *)? */
export function flakyMatcher(list) {
  const pats = (Array.isArray(list) ? list : []).filter((x) => typeof x === 'string' && x.trim()).map((x) => x.trim());
  return (name) => pats.some((p) => (p.endsWith('*') ? String(name).startsWith(p.slice(0, -1)) : String(name) === p));
}

/** The window of one record: the old shape becomes at most one red; runs older than 7 days or beyond the last 20 go. */
const windowOf = (t, now) => {
  let w = Array.isArray(t?.w) ? t.w.filter((x) => Array.isArray(x) && Date.parse(x[0]) > 0) : [];
  if (!Array.isArray(t?.w) && Date.parse(t?.lastRed) > 0) w = [[t.lastRed, 1]];
  return w.filter((x) => now - Date.parse(x[0]) <= FLAKE_DAYS * DAY).slice(-FLAKE_RUNS);
};

/** The flake record: { tests: { <name>: { w, probeRed?, probeGreen? } }, told: { <key>: at } }, windows cut to now. */
export function readFlakes(root, engine = 'unity', now = Date.now()) {
  const j = readJson(flakesFile(root, engine));
  const raw = j?.tests && typeof j.tests === 'object' && !Array.isArray(j.tests) ? j.tests : {};
  const tests = {};
  for (const [n, t] of Object.entries(raw)) { const { runs, reds, lastRed, ...rest } = t || {}; tests[n] = { ...rest, w: windowOf(t, now) }; }
  return { tests, told: j?.told && typeof j.told === 'object' ? j.told : {} };
}

export const editFlakes = (root, engine, fn) => {
  try {
    withLandLock(root, () => {
      const f = readFlakes(root, engine);
      fn(f);
      const live = Object.entries(f.tests).filter(([, t]) => t.w.length || t.probeRed || t.probeGreen);
      const keep = live.sort((a, b) => String(b[1]?.at || '').localeCompare(String(a[1]?.at || ''))).slice(0, 200);
      writeJsonTmp(flakesFile(root, engine), { tests: Object.fromEntries(keep), told: Object.fromEntries(Object.entries(f.told).slice(-50)) });
    }, { name: `${engine}-train-flakes`, waitMs: 30000 });
  } catch { /* a record only */ }
};

/**
 * Count one run in the flake record, for the tests on engines.<x>.flakyTests (exact names) and every listed test that
 * failed. A run counts for a test when its result is known: it failed, or the run passed with the test in it (a full Play Mode
 * stage, a full run, or a retry or probe that named it). A red run that failed elsewhere says nothing about the test.
 */
export function noteFlakes(root, engine, { cfg = {}, r, named = null, train = null, target = null, probe = false } = {}) {
  if (!r || !['pass', 'red'].includes(r.status) || r.compileOnly) return;
  const isFlaky = flakyMatcher(cfg.flakyTests);
  const failed = new Set(r.status === 'red' && Array.isArray(r.failures) ? r.failures : []);
  const listed = (Array.isArray(cfg.flakyTests) ? cfg.flakyTests : []).filter((x) => typeof x === 'string' && x.trim() && !x.trim().endsWith('*')).map((x) => x.trim());
  const names = [...new Set([...listed, ...[...failed].filter(isFlaky)])];
  const ran = (n) => failed.has(n) || (r.status === 'pass' && ((named && named.includes(n)) || (!named && (r.full || r.play?.mode === 'full'))));
  const counted = names.filter(ran);
  if (!counted.length) return;
  const at = new Date().toISOString();
  editFlakes(root, engine, (f) => {
    for (const n of counted) {
      const t = f.tests[n] || { w: [] };
      t.w = [...t.w, [at, failed.has(n) ? 1 : 0]].slice(-FLAKE_RUNS);
      if (probe) t[failed.has(n) ? 'probeRed' : 'probeGreen'] = { at, train, target };
      t.at = at;
      f.tests[n] = t;
    }
  });
}

export function noteTimeoutFlake(root, engine, { tests = [], train = null, where = 'the land run', by = `${engine}-train`, lanes = [] } = {}) {
  const at = new Date().toISOString();
  editFlakes(root, engine, (f) => { for (const n of tests) { const t = f.tests[n] || { w: [] }; t.w = [...t.w, [at, 1]].slice(-FLAKE_RUNS); t.timeoutFlake = { at, train }; t.at = at; f.tests[n] = t; } });
  const m = `${tests.length} engine test(s) in ${where} failed only by their time limit and passed when run again by name (timeout-flake; green for this train): ${tests.slice(0, 5).join(', ')}`;
  try { emitEvent({ type: 'test.timeout_flake', agent: by, status: 'warn', track: `engine:${engine}`, msg: `train ${train}: ${m}`.slice(0, 600), meta: { source: 'engine', engine, where, train, tests: tests.slice(0, 20), lanes } }); } catch { /* the log has it */ }
  return m;
}

/** Lines for train status: a listed test red in at least one of its last land runs (20 runs, 7 days at most). */
export function flakeLines(root, engine = 'unity') {
  return Object.entries(readFlakes(root, engine).tests).map(([n, t]) => [n, t, t.w.filter((x) => x[1])]).filter(([, , red]) => red.length)
    .sort((a, b) => b[2].length - a[2].length).slice(0, 5)
    .map(([n, t, red]) => `${n} red in ${red.length} of the last ${t.w.length} land runs (last red ${shortDate(red[red.length - 1][0])}): fix it or it will keep costing runs${t.probeRed ? ` (red on the target alone in a probe at ${String(t.probeRed.at).slice(0, 16)})` : ''}${t.timeoutFlake ? ` (last: only by its time limit, green on a by-name retry at ${String(t.timeoutFlake.at).slice(0, 16)})` : ''}`);
}
