/**
 * harness/engine-flakes.mjs — 3.00 (d): what the engine train keeps about listed flaky tests (.studio/train/<x>-flakes.json).
 * Per test, the outcomes of its last 20 land runs (red or not), none older than 7 days: a test is "flaky" only while one
 * of those runs is red. { tests: { <name>: { w: [[at, red 0|1], ...], at, probeRed?, probeGreen? } }, told: { <key>: at } }.
 * The 2.86 shape ({ runs, reds, lastRed }, counted for ever) is read as a window that starts at lastRed when that is
 * inside 7 days, else empty. noteFlakes counts one run; flakeLines is the `train status` text. 3.20: noteTimeoutFlake counts
 * a test that failed only by its time limit and passed on its by-name retry (any test, listed or not).
 * noteRedBatch puts a test on the automatic list (autoFlaky, .studio/train/<x>-auto-flaky.json) when it was red in two
 * batches with no lane in common; flakyIn reads both lists. A by-name run settles it: green keeps it, red takes it off.
 */
import path from 'node:path';
import { withLandLock } from './merge-lane.mjs';
import { readJson, writeJson } from './fsafe.mjs';
import { emitEvent } from './event.mjs';
import { engineFileOf } from './helpers.mjs';
import { testMatcher } from './pipelines/train-verify/names.mjs';

export const FLAKE_RUNS = 20;
export const FLAKE_DAYS = 7;
const DAY = 86400000;
const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
export const shortDate = (iso) => { const d = new Date(iso); return Number.isNaN(d.getTime()) ? '?' : `${d.getUTCDate()} ${MONTHS[d.getUTCMonth()]}`; };

const flakesFile = engineFileOf('flakes.json', 'train');

/** Is a test on engines.<x>.flakyTests (a name, or a prefix ending in *)? By the one name rule (train-verify/names.mjs). */
export function flakyMatcher(list) {
  const match = testMatcher(list);
  return (name) => Boolean(match(name));
}

const autoFile = engineFileOf('auto-flaky.json', 'train');
const readAuto = (root, engine) => {
  const j = readJson(autoFile(root, engine));
  return { batches: Array.isArray(j?.batches) ? j.batches : [], auto: j?.auto && typeof j.auto === 'object' ? j.auto : {} };
};
/** At most this many tests are put on the list by one pair of batches: more red in both is no flake, it is the target. */
const AUTO_AT_ONCE = 3;
const AUTO_BATCHES = 30;

/** The automatic list in force: { <test>: { kind, at, train, trains, lanes, confirmed? } }, an entry FLAKE_DAYS long at most. */
export function autoFlaky(root, engine = 'unity', now = Date.now()) {
  const live = ([, e]) => !e?.off && now - Date.parse(e?.confirmed || e?.at) <= FLAKE_DAYS * DAY;
  return Object.fromEntries(Object.entries(readAuto(root, engine).auto).filter(live));
}
export const autoFlakyNames = (root, engine) => Object.keys(autoFlaky(root, engine));

/** Is a test flaky for this engine: on engines.<x>.flakyTests, or on the automatic list as it is at each call? */
export function flakyIn(root, engine, cfg = {}) {
  const listed = flakyMatcher(cfg?.flakyTests);
  if (!root) return listed;
  return (name) => listed(name) || flakyMatcher(autoFlakyNames(root, engine))(name);
}

const editAuto = (root, engine, fn) => {
  const j = readAuto(root, engine);
  const r = fn(j);
  try { writeJson(autoFile(root, engine), { batches: j.batches.slice(-AUTO_BATCHES), auto: j.auto }); } catch (e) {
    process.stderr.write(`[engine-flakes] ${autoFile(root, engine)} was not written: ${e.message}\n`);
    return null;
  }
  return r;
};

/** Is the test known red on the target alone (a probe, or the reds record's last word on it)? */
function redOnTarget(root, engine, test) {
  const p = readFlakes(root, engine).tests[test];
  if (p?.probeRed && !(Date.parse(p.probeGreen?.at) > Date.parse(p.probeRed.at))) return true;
  return readJson(path.join(root, '.studio', 'train', `${engine}-reds.json`))?.target?.[test]?.status === 'red';
}

/** Did a lane of that batch turn out to break the test (handed back or held for it by the batch's own train)? */
function explained(root, engine, row, test) {
  const back = readJson(path.join(root, '.studio', 'train', `${engine}-handbacks.json`)) || {};
  const holds = readJson(path.join(root, 'studio', 'task-holds.json'))?.tasks || {};
  return row.lanes.some((l) => [back[l], holds[l]?.trainHold?.ownRed].some((x) => x?.train === row.train && x.tests?.includes(test)));
}

/**
 * One complete land run that was red on `tests` with `lanes`. A test that was red before in a batch with no lane in
 * common, is not red on the target alone, and whose earlier red no lane explains, joins the automatic list. The new names.
 */
export function noteRedBatch(root, engine, { train = '', lanes = [], tests = [], now = Date.now() } = {}) {
  if (!lanes.length || !tests.length) return [];
  const at = new Date(now).toISOString();
  const fresh = editAuto(root, engine, (j) => {
    const before = j.batches.filter((b) => now - Date.parse(b.at) <= FLAKE_DAYS * DAY && !b.lanes.some((l) => lanes.includes(l)));
    j.batches.push({ at, train, lanes: [...lanes], tests: tests.slice(0, 200) });
    const hits = tests.map((t) => [t, before.filter((b) => b.tests.includes(t) && !explained(root, engine, b, t))])
      .filter(([t, bs]) => bs.length && !(now - Date.parse(j.auto[t]?.off) <= DAY) && !redOnTarget(root, engine, t));
    if (hits.length > AUTO_AT_ONCE) return [];
    const add = hits.filter(([t]) => !j.auto[t] || j.auto[t].off);
    for (const [t, bs] of add) {
      j.auto[t] = { kind: 'flaky', at, train, trains: [bs.at(-1).train, train], lanes: [bs.at(-1).lanes, [...lanes]] };
    }
    return add.map(([t]) => t);
  }) || [];
  for (const t of fresh) {
    const e = readAuto(root, engine).auto[t];
    const msg = `${t} was red in two batches with no lane in common (${e.lanes.map((l) => l.join(' + ')).join('; ')}): it counts as flaky, `
      + 'runs again by name and is no lane\'s fault unless that run is red too';
    emitEvent({ type: 'test.auto_flaky', agent: `${engine}-train`, to: 'producer', status: 'warn', track: `engine:${engine}`,
      msg: msg.slice(0, 600), meta: { engine, test: t, train, trains: e.trains, lanes: e.lanes } });
  }
  return fresh;
}

/** A test red in a whole run right after `after` and green by name on the same tree: order-dependent, on the automatic list. */
export function noteOrder(root, engine, { train = '', lanes = [], found = [], now = Date.now() } = {}) {
  const at = new Date(now).toISOString();
  return editAuto(root, engine, (j) => {
    const e = { kind: 'order', at, train, trains: [train], lanes: [[...lanes]], confirmed: at };
    for (const { test, after } of found) j.auto[test] = { ...e, after };
    return found.map((x) => x.test);
  }) || [];
}

/** A by-name run settles automatic entries: green keeps one (confirmed), red takes it off for a day (it fails every time). */
function settleAuto(root, engine, { named, failed, train }) {
  const live = autoFlaky(root, engine);
  const mine = named.filter((n) => live[n]);
  if (!mine.length) return;
  const at = new Date().toISOString();
  editAuto(root, engine, (j) => {
    for (const n of mine) j.auto[n] = failed.has(n) ? { off: at, train } : { ...j.auto[n], confirmed: at };
  });
  for (const n of mine.filter((x) => failed.has(x))) {
    emitEvent({ type: 'test.auto_flaky_off', agent: `${engine}-train`, to: 'producer', status: 'warn', track: `engine:${engine}`,
      msg: `${n} is red again by name: not flaky, the search for what breaks it goes on`, meta: { engine, test: n, train } });
  }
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
      writeJson(flakesFile(root, engine), { tests: Object.fromEntries(keep), told: Object.fromEntries(Object.entries(f.told).slice(-50)) });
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
  const isFlaky = flakyIn(root, engine, cfg);
  const failed = new Set(r.status === 'red' && Array.isArray(r.failures) ? r.failures : []);
  if (named && !probe) settleAuto(root, engine, { named, failed, train });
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

export function noteTimeoutFlake(root, engine, { tests = [], train = null, where = 'the land run', by = `${engine}-train`, lanes = [], how = 'when run again by name' } = {}) {
  const at = new Date().toISOString();
  editFlakes(root, engine, (f) => { for (const n of tests) { const t = f.tests[n] || { w: [] }; t.w = [...t.w, [at, 1]].slice(-FLAKE_RUNS); t.timeoutFlake = { at, train }; t.at = at; f.tests[n] = t; } });
  const m = `${tests.length} engine test(s) in ${where} failed only by their time limit and passed ${how} (timeout-flake; green for this train): ${tests.slice(0, 5).join(', ')}`;
  try { emitEvent({ type: 'test.timeout_flake', agent: by, status: 'warn', track: `engine:${engine}`, msg: `train ${train}: ${m}`.slice(0, 600), meta: { source: 'engine', engine, where, train, tests: tests.slice(0, 20), lanes } }); } catch { /* the log has it */ }
  return m;
}

/** Lines for train status: a listed test red in at least one of its last land runs (20 runs, 7 days at most). */
export function flakeLines(root, engine = 'unity') {
  return Object.entries(readFlakes(root, engine).tests).map(([n, t]) => [n, t, t.w.filter((x) => x[1])]).filter(([, , red]) => red.length)
    .sort((a, b) => b[2].length - a[2].length).slice(0, 5)
    .map(([n, t, red]) => `${n} red in ${red.length} of the last ${t.w.length} land runs (last red ${shortDate(red[red.length - 1][0])}): fix it or it will keep costing runs${t.probeRed ? ` (red on the target alone in a probe at ${String(t.probeRed.at).slice(0, 16)})` : ''}${t.timeoutFlake ? ` (last: only by its time limit, green on a by-name retry at ${String(t.timeoutFlake.at).slice(0, 16)})` : ''}`);
}
