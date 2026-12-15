#!/usr/bin/env node
/**
 * harness/play-cartridge.mjs — hashed cartridge: a Play test is skipped only when its proof is still valid.
 * Each test has a result store keyed by hash(code closure + traced assets + seed + env). A lane's certificate lists
 * the tests whose key is unchanged and whose stored result is a pass (certified, may be skipped); the rest run.
 * Every train re-runs a 10% sample of the skipped tests. If more than 1% of that sample fails its re-run, the train's
 * verdict is run-all and the store is invalidated. The soundness rule is part of the algorithm, not a switch: there is
 * no config to turn it off, and the record hook is unconditional. backtest() replays past trains and reports the hit
 * rate it measured on that history; no saving is claimed beyond it.
 *   node harness/play-cartridge.mjs report --engine <x> [--json] [--root <dir>]
 *   node harness/play-cartridge.mjs backtest --engine <x> --history <file.json> [--json]
 */
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

export const SAMPLE_RATE = 0.1;
export const UNSOUND_LIMIT = 0.01;

const META = '_meta';

const cmp = (a, b) => (a < b ? -1 : a > b ? 1 : 0);
const sortNames = (xs) => [...xs].sort(cmp);
const uniqueSorted = (xs) => sortNames(new Set(Array.isArray(xs) ? xs : []));
const own = (obj, k) => (obj && typeof obj === 'object' && Object.prototype.hasOwnProperty.call(obj, k) ? obj[k] : undefined);
const sha256 = (s) => crypto.createHash('sha256').update(s).digest('hex');
const round3 = (x) => Math.round(x * 1000) / 1000;

// Canonical JSON: object keys sorted at every level, so the same content always gives the same text.
function canon(v) {
  if (Array.isArray(v)) return `[${v.map(canon).join(',')}]`;
  if (v && typeof v === 'object') {
    const body = Object.keys(v).sort(cmp).map((k) => `${JSON.stringify(k)}:${canon(v[k])}`);
    return `{${body.join(',')}}`;
  }
  return JSON.stringify(v === undefined ? null : v);
}

function fileList(list) {
  const arr = Array.isArray(list) ? list : [];
  return arr
    .map((f) => ({ path: String(f.path), hash: String(f.hash) }))
    .sort((a, b) => cmp(a.path, b.path) || cmp(a.hash, b.hash));
}

/** Key of one test: sha256 of its name, closure, traced assets, seed and env. Input order never changes it. */
export function testKey({ test, closure = [], assets = [], seed = '', env = {} } = {}) {
  const envPairs = Object.keys(env || {}).sort(cmp).map((k) => [k, env[k]]);
  const body = {
    test: String(test), closure: fileList(closure), assets: fileList(assets), seed: String(seed ?? ''), env: envPairs,
  };
  return sha256(canon(body));
}

/**
 * Certificate for a lane: certified (key unchanged and stored as pass), changed (key differs), unknown (no stored entry,
 * no current key, or a stored result that is not a pass, so there is nothing passing to prove it with).
 */
export function certificate({ tests = [], store = {}, keys = {} } = {}) {
  const certified = [];
  const changed = [];
  const unknown = [];
  for (const t of uniqueSorted(tests)) {
    const cur = own(keys, t);
    const old = t === META ? undefined : own(store, t);
    if (!cur || !old) unknown.push(t);
    else if (old.key !== cur) changed.push(t);
    else if (old.status !== 'pass') unknown.push(t);
    else certified.push(t);
  }
  return { certified, changed, unknown };
}

/** Deterministic sample: rank each name by sha256(seed + newline + name), take the first ceil(rate * n) (at least 1 if n > 0). */
export function sampleOf({ certified = [], seed = '', rate = SAMPLE_RATE } = {}) {
  const names = uniqueSorted(certified);
  const n = names.length;
  if (!n) return [];
  const k = Math.min(n, Math.max(1, Math.ceil(Number((rate * n).toFixed(9)))));
  const ranked = names
    .map((name) => ({ name, rank: sha256(`${seed}\n${name}`) }))
    .sort((a, b) => cmp(a.rank, b.rank) || cmp(a.name, b.name));
  return sortNames(ranked.slice(0, k).map((x) => x.name));
}

/**
 * Verdict for one train. A sampled test with no re-run result counts as unsound (the proof is missing). Above the limit,
 * the train runs everything and the store is invalidated. With a 10% sample, one unsound test is already over 1%.
 */
export function trainVerdict({ certified = [], sample = [], rerun = {}, limit = UNSOUND_LIMIT } = {}) {
  const cert = uniqueSorted(certified);
  const samp = uniqueSorted(sample);
  if (!samp.length) {
    if (!cert.length) {
      return { verdict: 'skip', invalidate: false, skip: [], unsound: [], rate: 0, why: 'nothing certified, nothing to skip' };
    }
    return {
      verdict: 'run-all', invalidate: true, skip: [], unsound: [], rate: 1,
      why: `${cert.length} tests certified but no sample was drawn: no proof, so run everything and invalidate the store`,
    };
  }
  const unsound = samp.filter((t) => own(rerun, t) !== 'pass');
  const rate = unsound.length / samp.length;
  if (rate > limit) {
    const single = unsound.length === 1 ? ' With a 10% sample a single unsound test is already over 1%.' : '';
    return {
      verdict: 'run-all', invalidate: true, skip: [], unsound, rate,
      why: `${unsound.length} of ${samp.length} sampled skips did not pass their re-run (${(rate * 100).toFixed(1)}%), `
        + `above the ${(limit * 100).toFixed(1)}% limit: run everything and invalidate the store.${single}`,
    };
  }
  return {
    verdict: 'skip', invalidate: false, skip: cert, unsound, rate,
    why: `${samp.length} sampled skips re-ran, ${unsound.length} unsound (${(rate * 100).toFixed(1)}%), `
      + `within the limit: skip ${cert.length}`,
  };
}

/** A NEW store with each result recorded under its current key. Failing results are stored as fail, so never certified. */
export function recordResults({ store = {}, results = [], keys = {}, at = new Date().toISOString() } = {}) {
  const next = {};
  for (const k of Object.keys(store || {})) next[k] = store[k];
  for (const r of Array.isArray(results) ? results : []) {
    const t = r?.test;
    const key = own(keys, t);
    if (!t || !key || t === META) continue;
    const old = own(store, t);
    next[t] = { key, status: r.status === 'pass' ? 'pass' : 'fail', at, runs: ((old && old.runs) || 0) + 1 };
  }
  return next;
}

/**
 * Replays past trains in order. Each train after the first is certified against the store built so far, then its results
 * are recorded. tests counts every test run in every train. unsoundRate = unsound skips / skips.
 */
export function backtest({ history = [] } = {}) {
  const trains = Array.isArray(history) ? history : [];
  let store = {};
  let tests = 0;
  let wouldSkip = 0;
  let sound = 0;
  let unsound = 0;
  const perTrain = [];
  trains.forEach((train, i) => {
    const results = train?.results || {};
    const keys = train?.keys || {};
    const names = sortNames(Object.keys(results));
    const row = { id: train?.id ?? i, tests: names.length, wouldSkip: 0, sound: 0, unsound: 0 };
    tests += names.length;
    if (i > 0) {
      const cert = certificate({ tests: names, store, keys }).certified;
      row.wouldSkip = cert.length;
      row.sound = cert.filter((t) => results[t] === 'pass').length;
      row.unsound = cert.filter((t) => results[t] !== 'pass').length;
    }
    wouldSkip += row.wouldSkip;
    sound += row.sound;
    unsound += row.unsound;
    const runs = names.map((t) => ({ test: t, status: results[t] }));
    store = recordResults({ store, results: runs, keys, at: String(train?.id ?? i) });
    perTrain.push(row);
  });
  return {
    trains: trains.length, tests, wouldSkip, sound, unsound,
    hitRate: tests ? round3(wouldSkip / tests) : 0,
    unsoundRate: wouldSkip ? round3(unsound / wouldSkip) : 0,
    perTrain,
  };
}

/** <root>/.studio/engine/<engine>-cartridge.json. The engine name becomes a file name, so it is checked. */
export function storeFile(root, engine) {
  if (!/^[a-z0-9][a-z0-9._-]*$/i.test(String(engine))) throw new Error(`bad engine name: ${engine}`);
  return path.join(root, '.studio', 'engine', `${engine}-cartridge.json`);
}

/** A missing or unreadable file is an empty store. */
export function readStore(root, engine) {
  try {
    const j = JSON.parse(fs.readFileSync(storeFile(root, engine), 'utf8'));
    return j && typeof j === 'object' && !Array.isArray(j) ? j : {};
  } catch {
    return {};
  }
}

/** Atomic: write a temp file next to the store, then rename it over the store. */
export function writeStore(root, engine, store) {
  const file = storeFile(root, engine);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const tmp = `${file}.${process.pid}.${crypto.randomUUID()}.tmp`;
  try {
    fs.writeFileSync(tmp, `${JSON.stringify(store, null, 2)}\n`);
    fs.renameSync(tmp, file);
  } catch (err) {
    try { fs.rmSync(tmp, { force: true }); } catch { /* the temp file may already be gone */ }
    throw err;
  }
  return file;
}

/** Empties the store and keeps the reason and time under _meta (certificate() ignores it). */
export function invalidateStore(root, engine, why, at = new Date().toISOString()) {
  return writeStore(root, engine, { [META]: { invalidatedAt: at, why: String(why || '') } });
}

/** The record hook after a run. Unconditional, never throws. Without keys it records nothing and says so. */
export function recordHook({ root, engine, results = [], keys, at = new Date().toISOString() } = {}) {
  try {
    if (!keys || typeof keys !== 'object' || !Object.keys(keys).length) {
      const why = 'MISSING TELEMETRY: no test keys for this run';
      process.stderr.write(`${why}\n`);
      return { ok: false, recorded: 0, why };
    }
    const next = recordResults({ store: readStore(root, engine), results, keys, at });
    const recorded = (Array.isArray(results) ? results : []).filter((r) => own(keys, r?.test)).length;
    writeStore(root, engine, next);
    return { ok: true, recorded, why: '' };
  } catch (err) {
    return { ok: false, recorded: 0, why: String(err?.message || err) };
  }
}

// ---- CLI ----

function parseArgs(argv) {
  const out = { _: [] };
  for (let i = 0; i < argv.length; i += 1) {
    const a = argv[i];
    if (!a.startsWith('--')) { out._.push(a); continue; }
    const nxt = argv[i + 1];
    if (nxt === undefined || nxt.startsWith('--')) out[a.slice(2)] = true;
    else { out[a.slice(2)] = nxt; i += 1; }
  }
  return out;
}

async function cli(argv) {
  const [cmd, ...rest] = argv;
  const args = parseArgs(rest);
  const usage = 'usage: play-cartridge.mjs report --engine <x> [--json] [--root <dir>]\n'
    + '       play-cartridge.mjs backtest --engine <x> --history <file.json> [--json]\n';
  if (!['report', 'backtest'].includes(cmd) || typeof args.engine !== 'string') {
    process.stderr.write(usage);
    return 2;
  }
  const engine = args.engine;
  if (cmd === 'report') {
    const root = typeof args.root === 'string' ? args.root : process.cwd();
    const store = readStore(root, engine);
    const entries = sortNames(Object.keys(store).filter((k) => k !== META)).map((t) => ({
      test: t, key: String(store[t]?.key || '').slice(0, 12), status: store[t]?.status || null,
      runs: store[t]?.runs || 0, at: store[t]?.at || null,
    }));
    const passing = entries.filter((e) => e.status === 'pass').length;
    const lastInvalidation = store[META] || null;
    if (args.json) {
      process.stdout.write(`${JSON.stringify({ engine, entries, passing, lastInvalidation }, null, 2)}\n`);
      return 0;
    }
    process.stdout.write(`${engine}: ${entries.length} entries, ${passing} passing\n`);
    for (const e of entries) {
      process.stdout.write(`  ${e.status || '?'}  ${e.test}  key ${e.key}  runs ${e.runs}  at ${e.at || '-'}\n`);
    }
    const inv = lastInvalidation ? `${lastInvalidation.invalidatedAt} (${lastInvalidation.why || 'no reason given'})` : 'none';
    process.stdout.write(`last invalidation: ${inv}\n`);
    return 0;
  }
  // backtest: reads the history file and writes nothing.
  if (typeof args.history !== 'string') {
    process.stderr.write(usage);
    return 2;
  }
  const parsed = JSON.parse(fs.readFileSync(args.history, 'utf8'));
  const history = Array.isArray(parsed) ? parsed : parsed?.history;
  if (!Array.isArray(history)) {
    process.stderr.write('history file must be a list of trains, or an object with a "history" list\n');
    return 2;
  }
  const r = backtest({ history });
  if (args.json) {
    process.stdout.write(`${JSON.stringify({ engine, ...r }, null, 2)}\n`);
    return 0;
  }
  process.stdout.write(`${engine}: ${r.trains} trains, ${r.tests} test runs\n`);
  process.stdout.write(`hit rate ${r.hitRate} (${r.wouldSkip} of ${r.tests} runs would be skipped)\n`);
  process.stdout.write(`unsound rate ${r.unsoundRate} (${r.unsound} of ${r.wouldSkip} skips would have failed)\n`);
  process.stdout.write('measured on the given history; no saving is claimed beyond it\n');
  return 0;
}

const isMain = Boolean(process.argv[1]) && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href;
if (isMain) {
  cli(process.argv.slice(2)).then(
    (code) => { process.exitCode = code; },
    (err) => { process.stderr.write(`${err?.message || err}\n`); process.exitCode = 1; },
  );
}
