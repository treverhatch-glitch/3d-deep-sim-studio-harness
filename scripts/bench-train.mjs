#!/usr/bin/env node
/**
 * scripts/bench-train.mjs: a yardstick for the engine train. How many tasks land a day on a busy studio's workload?
 *
 *   node scripts/bench-train.mjs [--profile <file>] [--harness <checkout>] [--against <checkout> | --compare <a>,<b>]
 *     [--out <dir>] [--resume] [--scale <ms per simulated minute>] [--hours N] [--seed N] [--logs <dir>] [--json]
 *
 * Builds a studio from a harness checkout (this one, or --harness) and a made-up engine repo in a temp folder, then
 * drives the real train through its command line only: lanes arrive on a seeded clock, stand-ins sleep for the land
 * runs, compiles and rules shards (docs/BENCH.md). The numbers come from the studio's event log and the train's log.
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn, spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const fwd = (p) => p.replace(/\\/g, '/');
const round1 = (n) => Math.round(n * 10) / 10;

/** A seeded generator (mulberry32): the same seed gives the same numbers on every machine. */
export function seeded(seed) {
  let a = Number(seed) >>> 0;
  return () => { a = (a + 0x6d2b79f5) >>> 0; let t = a; t = Math.imul(t ^ (t >>> 15), t | 1); t ^= t + Math.imul(t ^ (t >>> 7), t | 61); return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
}

/** The lanes of a profile: [{ n, at (simulated minute), cls, folder, red: null | 'land' | 'compile' | 'rules' }], by arrival. */
export function arrivals(profile, { seed = 1, hours = profile.hours } = {}) {
  const rnd = seeded(seed);
  const [lo, hi] = profile.arrivalMin;
  const total = profile.classes.reduce((s, c) => s + c.share, 0);
  const out = [];
  for (let t = lo + rnd() * (hi - lo), n = 1; t <= hours * 60; t += lo + rnd() * (hi - lo), n += 1) {
    let pick = rnd() * total;
    const cls = profile.classes.find((c) => (pick -= c.share) < 0) || profile.classes.at(-1);
    const folder = cls.paths[Math.floor(rnd() * cls.paths.length)];
    const r = rnd();
    const red = profile.red || {};
    const kind = r < (red.land || 0) ? 'land' : r < (red.land || 0) + (red.compile || 0) ? 'compile' : cls.name === 'rules' && r < (red.land || 0) + (red.compile || 0) + (red.rules || 0) ? 'rules' : null;
    out.push({ n, at: round1(t), cls: cls.name, folder, red: kind });
  }
  // Pairs of neighbouring lanes that compile alone and not together (profile.clashPairs), spread over the day.
  for (let k = 1; k <= (profile.clashPairs || 0); k += 1) { const i = Math.floor((k * out.length) / (profile.clashPairs + 1)); if (out[i + 1]) out[i].clash = out[i + 1].clash = k; }
  return out;
}

const median = (xs) => { if (!xs.length) return null; const s = [...xs].sort((a, b) => a - b); const m = Math.floor(s.length / 2); return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2; };
/** The total length of a list of [start, end] intervals, overlaps counted once. */
const unionMs = (iv) => { let total = 0; let end = -Infinity; for (const [a, b] of [...iv].sort((x, y) => x[0] - y[0])) { if (b <= end) continue; total += b - Math.max(a, end); end = b; } return total; };

/**
 * The report from what the studio recorded. events: the event log's objects; runs: the stand-ins' own records
 * ({ kind, start, end }); kept: shards the train's log says it kept; scale: real ms per simulated minute; t0, t1: the
 * run's real start and end (ms). Times out are simulated minutes, except realSec and overheadSec.
 */
const ofTypeIn = (events, engine, k) => events.filter((e) => e.type === `task.train.${engine}.${k}`);
const atOf = (e) => Date.parse(e.ts);
/** The trains the event log shows: [{ s (its start event), d (its done event) }]. */
function trainWindows(events, engine) {
  const out = [];
  for (const d of ofTypeIn(events, engine, 'done')) {
    const s = ofTypeIn(events, engine, 'start').filter((e) => atOf(e) <= atOf(d)).pop();
    if (s && !out.some((t) => t.s === s)) out.push({ s, d });
  }
  return out;
}

export function summarize({ events, runs = [], kept = 0, engine, scale, t0, t1, version = '?' }) {
  const ofType = (k) => ofTypeIn(events, engine, k);
  const at = atOf;
  const sim = (ms) => round1(ms / scale);
  const trains = [];
  for (const { s, d } of trainWindows(events, engine)) {
    const m = d.meta || {};
    const lanes = [...new Set([...(m.landed || []), ...(m.dropped || [])])];
    const inside = runs.filter((r) => r.start >= at(s) && r.end <= at(d)).map((r) => [r.start, r.end]);
    trains.push({ start: s, lanes, red: (m.dropped || []).length > 0, min: sim(at(d) - at(s)), overheadSec: round1((at(d) - at(s) - unionMs(inside)) / 1000) });
  }
  const queuedAt = new Map();
  for (const e of ofType('queued')) if (e.task && !queuedAt.has(e.task)) queuedAt.set(e.task, at(e));
  const landedAt = new Map();
  for (const e of ofType('landed')) for (const t of e.meta?.lanes || []) if (!landedAt.has(t)) landedAt.set(t, at(e));
  const dropped = new Set(ofType('dropped').map((e) => e.task).filter((t) => t && !landedAt.has(t)));
  const waits = [...landedAt].filter(([t]) => queuedAt.has(t)).map(([t, a]) => (a - queuedAt.get(t)) / scale);
  const avg = (xs) => (xs.length ? round1(xs.reduce((s, x) => s + x, 0) / xs.length) : null);
  const days = (t1 - t0) / scale / 1440;
  return {
    version, trains: trains.length, lanesPerTrain: trains.map((t) => t.lanes.length), lanesAvg: avg(trains.map((t) => t.lanes.length)),
    landed: landedAt.size, handedBack: dropped.size, stillQueued: [...queuedAt.keys()].filter((t) => !landedAt.has(t) && !dropped.has(t)).length,
    landedPerDay: days > 0 ? round1(landedAt.size / days) : null, greenTrainMin: avg(trains.filter((t) => !t.red).map((t) => t.min)), redTrainMin: avg(trains.filter((t) => t.red).map((t) => t.min)),
    waitMedianMin: waits.length ? round1(median(waits)) : null, waitWorstMin: waits.length ? round1(Math.max(...waits)) : null,
    shardsRun: runs.filter((r) => r.kind === 'rules').length, shardsKept: kept, simMin: sim(t1 - t0), realSec: Math.round((t1 - t0) / 1000), overheadSecPerTrain: avg(trains.map((t) => t.overheadSec)),
  };
}

/** Rules runs the train's log says it did not run: kept shards, kept parts of a check again, greens from the check ahead. */
export function keptIn(text) {
  const sum = (re) => [...text.matchAll(re)].reduce((s, m) => s + Number(m[1] ?? 1), 0);
  return sum(/rules shard \S+ pass kept for/g) + sum(/: (\d+) of \d+ parts kept/g) + sum(/; (\d+) shard green\(s\) came from the check ahead/g);
}

export const STEPS = ['landFull', 'landByName', 'compile', 'rulesFirst', 'rulesRecheck', 'rulesNarrow'];
/**
 * Where each train's simulated minutes went, from the stand-ins' own run records (kind, names, lanes): per train and in
 * total, minutes by step (STEPS, in the order a minute is given to when runs overlap) and `harness` (the rest). A rules run
 * is the first check when it holds the train's biggest lane set, the re-check when it holds that set without lanes the
 * train handed back, a narrowing step otherwise (also any by-name run). laneOf: { <task id>: <lane number> }.
 */
export function breakdown({ events, runs = [], engine, scale, laneOf = {} }) {
  const trainSteps = [];
  const count = { landRunsFull: 0, landRunsByName: 0, compileRuns: 0, rulesRuns: 0 };
  for (const { s, d } of trainWindows(events, engine)) {
    const a = atOf(s); const b = atOf(d);
    const inside = runs.filter((r) => r.start >= a && r.end <= b);
    const key = (r) => JSON.stringify(r.lanes || []);
    const rr = inside.filter((r) => r.kind === 'rules' && !r.names);
    const big = rr.reduce((m, r) => ((r.lanes || []).length > (m?.lanes || []).length ? r : m), null);
    const dropped = new Set(((d.meta || {}).dropped || []).map((t) => laneOf[t]).filter((n) => n !== undefined));
    const stepOf = (r) => {
      if (r.kind === 'byname') return 'landByName';
      if (r.kind === 'land') return 'landFull';
      if (r.kind === 'compile') return 'compile';
      if (r.names || !big) return 'rulesNarrow';
      if (key(r) === key(big)) return 'rulesFirst';
      const left = (big.lanes || []).filter((n) => !(r.lanes || []).includes(n));
      return left.length && left.every((n) => dropped.has(n)) && (r.lanes || []).every((n) => big.lanes.includes(n)) ? 'rulesRecheck' : 'rulesNarrow';
    };
    const marks = inside.flatMap((r) => [[r.start, 1, stepOf(r)], [r.end, -1, stepOf(r)]]).sort((x, y) => x[0] - y[0] || x[1] - y[1]);
    const ms = Object.fromEntries(STEPS.map((k) => [k, 0]));
    const live = Object.fromEntries(STEPS.map((k) => [k, 0]));
    let prev = a;
    for (const [t, dir, k] of marks) {
      const top = STEPS.find((x) => live[x] > 0);
      if (top) ms[top] += t - prev;
      live[k] += dir; prev = t;
    }
    const steps = Object.fromEntries(STEPS.map((k) => [k, round1(ms[k] / scale)]));
    const min = round1((b - a) / scale);
    trainSteps.push({ min, ...steps, harness: round1(min - STEPS.reduce((x, k) => x + steps[k], 0)) });
    for (const r of inside) {
      if (r.kind === 'land' || r.kind === 'byname') count[r.kind === 'byname' ? 'landRunsByName' : 'landRunsFull'] += 1;
      else if (r.kind === 'compile') count.compileRuns += 1;
      else if (r.kind === 'rules') count.rulesRuns += 1;
    }
  }
  const total = Object.fromEntries([...STEPS, 'harness'].map((k) => [k, round1(trainSteps.reduce((x, t) => x + t[k], 0))]));
  const ev = (k) => ofTypeIn(events, engine, k).length;
  return { steps: total, trainSteps, ...count, targetChecks: ev('target_check'), timeoutRetries: ev('timeout_retry') };
}

const ROWS = [
  ['harness version', 'version'], ['trains run', 'trains'], ['lanes per train', 'lanesPerTrain'], ['lanes per train (avg)', 'lanesAvg'], ['landed', 'landed'],
  ['handed back', 'handedBack'], ['still queued', 'stillQueued'], ['landed per day', 'landedPerDay'], ['min per green train', 'greenTrainMin'],
  ['min per red train', 'redTrainMin'], ['wait queued to landed, median min', 'waitMedianMin'], ['wait, worst min', 'waitWorstMin'], ['rules shards run', 'shardsRun'],
  ['rules shards kept', 'shardsKept'], ['simulated min', 'simMin'], ['real seconds', 'realSec'], ['harness overhead s per train', 'overheadSecPerTrain'],
  ['min in rules, first check', 'rulesFirst'], ['min in rules, narrowing', 'rulesNarrow'], ['min in rules, re-check after a drop', 'rulesRecheck'], ['min in compile', 'compile'],
  ['min in land runs, full', 'landFull'], ['min in land runs, by name', 'landByName'], ['min in the harness itself', 'harness'],
  ['land runs, full', 'landRunsFull'], ['land runs, by name', 'landRunsByName'], ['compile runs', 'compileRuns'], ['target checks', 'targetChecks'], ['timeout retries', 'timeoutRetries'], ['refused at the queue door', 'refused'],
];
/** The report as a text table: one column per result, and a difference column when there are two. */
export function table(results) {
  const show = (v) => (v === null || v === undefined ? '-' : Array.isArray(v) ? v.join(' ') || '-' : String(v));
  const diff = (a, b) => (typeof a === 'number' && typeof b === 'number' ? `${b - a >= 0 ? '+' : ''}${round1(b - a)}` : '');
  const rows = ROWS.map(([label, k]) => [label, ...results.map((r) => show(r[k])), ...(results.length === 2 ? [diff(results[0][k], results[1][k])] : [])]);
  const w = rows[0].map((_, i) => Math.max(...rows.map((r) => r[i].length)));
  return rows.map((r) => r.map((c, i) => (i ? c.padStart(w[i]) : c.padEnd(w[i]))).join('  ')).join('\n');
}

// ---- the profile and the engine config it gives a harness version ----
const isObj = (v) => v && typeof v === 'object' && !Array.isArray(v);
const merge = (a, b) => { const o = { ...a }; for (const [k, v] of Object.entries(b || {})) o[k] = isObj(v) && isObj(o[k]) ? merge(o[k], v) : v; return o; };
function loadProfile(file) {
  const p = JSON.parse(fs.readFileSync(file, 'utf8'));
  return p.extends ? merge(loadProfile(path.resolve(path.dirname(file), p.extends)), { ...p, extends: undefined }) : p;
}
/** Settings in simulated minutes or hours that the train reads in real ones, and their harness defaults. */
const SCALED = { boardMaxMin: 10, trainRetryMin: 10, byNameMin: 20, fullLandHours: 24, 'rules.focus.fullEveryHours': 24, 'rules.shards.freshEveryHours': 24 };
function engineConfig(profile, version, { scale, R, GW }) {
  const m = profile.minutes;
  const allShards = Object.values(m.shards).reduce((s, [, hi]) => s + hi, 0);
  const vb = Object.entries(profile.versions || {}).find(([pre]) => String(version).startsWith(pre))?.[1] || {};
  const c = structuredClone(merge(merge(profile.config, vb), {
    land: `node tools/land.mjs "${fwd(GW)}" {branch}`, target: 'main', cwd: fwd(R), gateWorktree: fwd(GW), quickCheck: 'node tools/quick.mjs',
    timeoutMin: 3 * m.land[1], quickCheckTimeoutMin: 3 * m.compile[1], compileTimeoutMin: 3 * m.compile[1],
    rules: { test: 'node tools/rules.mjs', timeoutMin: 3 * allShards, focus: { test: 'node tools/rules.mjs "{filter}"' } },
  }));
  for (const [k, def] of Object.entries(SCALED)) { const keys = k.split('.'); const o = keys.slice(0, -1).reduce((x, y) => x?.[y], c); if (isObj(o)) o[keys.at(-1)] ??= def; }
  // Minutes and hours scale alike: a simulated minute is `scale` real ms.
  const walk = (o) => { for (const [k, v] of Object.entries(o)) { if (isObj(v)) walk(v); else if (typeof v === 'number' && /(Min|Hours)$/.test(k)) o[k] = v * scale / 60000; } };
  walk(c);
  return c;
}

// ---- the stand-ins: tiny scripts in the engine repo that sleep for the profile's minutes (scaled) ----
// They speak the contract of a real land script (docs/NATIVE-ENGINE.md): STUDIO_LAND_ONLY=compile, STUDIO_LAND_PROBE (land
// nothing, "[land-probe] honoured"), STUDIO_LAND_RETRY_TESTS (only those tests, by name), STUDIO_QUARANTINE ("[quarantine] honoured").
const LIB = (cfgFile) => `import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
export const cfg = JSON.parse(fs.readFileSync(${JSON.stringify(cfgFile)}, 'utf8'));
export const scen = cfg.scen || {};
export function marks(dir) {
  const out = [];
  const walk = (d, rel) => { for (const e of fs.readdirSync(d, { withFileTypes: true })) { if (e.name === '.git' || e.name === 'tools') continue; const f = path.join(d, e.name); if (e.isDirectory()) walk(f, rel + e.name + '/'); else if (/^lane-\\d+/.test(e.name)) out.push({ file: e.name, rel: rel + e.name, n: Number(/^lane-(\\d+)/.exec(e.name)[1]), text: fs.readFileSync(f, 'utf8') }); } };
  walk(dir, '');
  return out;
}
const pick = ([lo, hi], key) => lo + (hi - lo) * (crypto.createHash('sha1').update(key).digest().readUInt32BE(0) / 4294967296);
export function nap(kind, filter, range, lanes, extra = {}) {
  const ms = Math.round(pick(range, kind + filter + lanes.map((l) => l.file).sort().join()) * cfg.scale);
  const start = Date.now();
  fs.appendFileSync(cfg.pids, process.pid + '\\n');
  Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
  fs.appendFileSync(cfg.runs, JSON.stringify({ kind, filter, start, end: Date.now(), pid: process.pid, lanes: lanes.map((l) => l.n).sort((a, b) => a - b), ...extra }) + '\\n');
}
export const redOf = (lanes, kind) => lanes.flatMap((l) => [...l.text.matchAll(new RegExp('^BENCH-RED ' + kind + ' ?(\\\\S*)', 'gm'))].map((m) => m[1]));
export const quarantined = () => new Set(String(process.env.STUDIO_QUARANTINE || '').split(';').filter(Boolean));
export const TARGET_TEST = 'Target.broken';
// The target itself is red on TARGET_TEST from simulated hour targetRedAt to targetFixedAt (the clock starts with the first lane).
export function targetRed() {
  if (scen.targetRedAt === undefined) return false;
  try { const h = (Date.now() - JSON.parse(fs.readFileSync(cfg.clock, 'utf8')).t0) / cfg.scale / 60; return h >= scen.targetRedAt && h < (scen.targetFixedAt ?? 1e9); } catch { return false; }
}
// One draw per run that includes the flaky test: it fails by a time limit at the profile's rate.
export function flakes() {
  const f = scen.timeoutFlake;
  if (!f || quarantined().has(f.test)) return false;
  fs.appendFileSync(cfg.draws, 'x');
  return crypto.createHash('sha1').update(cfg.seed + ':' + fs.statSync(cfg.draws).size).digest().readUInt32BE(0) / 4294967296 < f.rate;
}
export const TIMEOUT_TEXT = '    Error Message: Test exceeded Timeout value of 5000ms';
// The later lane of every pair whose two lanes are both in the tree: it does not compile with its partner.
export const clashLines = (lanes) => {
  const by = {};
  for (const l of lanes) { const m = /^BENCH-CLASH (\\d+)/m.exec(l.text); if (m) (by[m[1]] ||= []).push(l); }
  return Object.values(by).filter((g) => g.length > 1).map((g) => g.sort((a, b) => a.n - b.n).at(-1)).map((l) => l.rel + '(3,1): error CS0111: lane ' + l.n + ' defines what its pair already defines');
};
export function say(fails) {
  for (const f of fails) console.log('  Failed ' + f.name + ' [12 ms]' + (f.timeout ? '\\n' + TIMEOUT_TEXT : ''));
  if (process.env.STUDIO_QUARANTINE) console.log('[quarantine] honoured');
}
`;
const LAND = `import { spawnSync } from 'node:child_process';
import { cfg, scen, marks, nap, redOf, quarantined, TARGET_TEST, targetRed, flakes, clashLines, say } from './bench-lib.mjs';
const [gw, branch] = process.argv.slice(2);
const git = (...a) => spawnSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@example.invalid', ...a], { cwd: gw, encoding: 'utf8', windowsHide: true });
const before = git('rev-parse', 'HEAD').stdout.trim();
const back = () => { git('merge', '--abort'); git('reset', '-q', '--hard', before); };
// The merge is committed only when the run is green, as a real land script does: a lane that arrives while this run
// sleeps is cut from the target, and must not carry a batch that has not passed.
if (git('merge', '--no-ff', '--no-commit', 'refs/heads/' + branch).status !== 0) { back(); console.log('conflict merging ' + branch); process.exit(2); }
const lanes = marks(gw);
const only = process.env.STUDIO_LAND_ONLY === 'compile';
const probe = process.env.STUDIO_LAND_PROBE === '1';
const names = String(process.env.STUDIO_LAND_RETRY_TESTS || '').split(';').filter(Boolean);
const byName = names.length > 0 && !only;
const q = quarantined();
if (probe) console.log('[land-probe] honoured');
const m = cfg.minutes;
nap(only ? 'compile' : byName ? 'byname' : 'land', branch, only ? m.compile : byName ? m.byName || [m.land[0] / 4, m.land[1] / 4] : m.land, lanes, { names: byName, probe, only });
const errors = clashLines(lanes);
const fails = [];
const want = (n) => !q.has(n) && (!byName || names.includes(n));
if (!errors.length && !only) {
  for (const t of redOf(lanes, 'land')) if (want(t)) fails.push({ name: t });
  if (targetRed() && want(TARGET_TEST)) fails.push({ name: TARGET_TEST });
  if (scen.timeoutFlake && !byName && flakes()) fails.push({ name: scen.timeoutFlake.test, timeout: true });
}
for (const e of errors) console.log(e);
say(fails);
const red = errors.length + fails.length > 0;
if (red || probe || process.env.STUDIO_LAND_ONLY) back();
else git('commit', '-q', '-m', 'land ' + branch);
console.log(red ? errors.length + fails.length + ' test(s) failed' : 'land run green');
process.exit(red ? 1 : 0);
`;
const RULES = `import { cfg, scen, marks, nap, redOf, quarantined, flakes, say } from './bench-lib.mjs';
const filter = process.argv[2] || '';
const lanes = marks(process.cwd());
const parts = filter ? filter.split(/[|;]/).filter(Boolean) : Object.keys(cfg.minutes.shards);
// A shard's filter ends in a dot (Fees.); anything else is a test name (rules.byName).
const shards = parts.filter((p) => p.endsWith('.'));
const names = parts.filter((p) => !p.endsWith('.'));
for (const p of shards) nap('rules', p, cfg.minutes.shards[p] || [1, 2], lanes, { names: false });
if (names.length) nap('rules', names.join(), [1, 2], lanes, { names: true });
const q = quarantined();
const fails = redOf(lanes, 'rules').filter((t) => !q.has(t) && (shards.some((p) => t.startsWith(p)) || names.includes(t))).map((name) => ({ name }));
if (scen.timeoutFlake && shards.includes('Rest.') && flakes()) fails.push({ name: scen.timeoutFlake.test, timeout: true });
say(fails);
console.log(fails.length ? fails.length + ' test(s) failed' : 'all tests passed');
process.exit(fails.length ? 1 : 0);
`;
// The done-time check passes at once (the builder's time). The queue door's compile is the lane with the queue on the
// target: it passes at once too, unless a lane and its clash partner are in it together. A train's compile takes its time.
const QUICK = `import path from 'node:path';
import { cfg, marks, nap, redOf, clashLines } from './bench-lib.mjs';
if (!process.env.STUDIO_ENGINE_REPO) process.exit(0);
const lanes = marks(process.cwd());
const door = path.basename(process.cwd()).startsWith('compile-queue-');
if (!door) nap('compile', 'quick', cfg.minutes.compile, lanes, { quick: true });
const errors = [...(door ? [] : redOf(lanes, 'compile').map(() => 'Game/Sim/Fees/lane.cs(3,1): error CS1002: ; expected')), ...clashLines(lanes)];
for (const e of errors) console.log(e);
process.exit(errors.length ? 1 : 0);
`;
/** Write the stand-ins into an engine repo's tools folder; cfgFile is the JSON they read (bench.json). */
export function writeStandIns(R, cfgFile) {
  Object.entries({ 'bench-lib.mjs': LIB(fwd(cfgFile)), 'land.mjs': LAND, 'rules.mjs': RULES, 'quick.mjs': QUICK }).forEach(([f, t]) => { fs.mkdirSync(path.join(R, 'tools'), { recursive: true }); fs.writeFileSync(path.join(R, 'tools', f), t); });
}

// ---- one run on one harness checkout ----
const ident = { GIT_AUTHOR_NAME: 't', GIT_AUTHOR_EMAIL: 't@example.invalid', GIT_COMMITTER_NAME: 't', GIT_COMMITTER_EMAIL: 't@example.invalid' };
const write = (dir, rel, text) => { fs.mkdirSync(path.dirname(path.join(dir, rel)), { recursive: true }); fs.writeFileSync(path.join(dir, rel), text); };
const readLines = (f) => { try { return fs.readFileSync(f, 'utf8').split('\n').filter(Boolean).map((l) => { try { return JSON.parse(l); } catch { return null; } }).filter(Boolean); } catch { return []; } };
// Only a process of this run (on Linux: its folder or command line is in the run's temp folder), never a reused pid.
const ours = (pid, T) => { if (process.platform !== 'linux') return true; try { return fs.readlinkSync(`/proc/${pid}/cwd`).startsWith(T) || fs.readFileSync(`/proc/${pid}/cmdline`, 'utf8').includes(T); } catch { return false; } };
const killTree = (pid, T) => {
  if (!pid || !ours(pid, T)) return;
  if (process.platform === 'win32') { spawnSync('taskkill', ['/pid', String(pid), '/T', '/F'], { windowsHide: true }); return; }
  for (const p of [-pid, pid]) { try { process.kill(p, 'SIGKILL'); } catch { /* not a group, or gone */ } }
};
const pause = (ms) => new Promise((r) => { setTimeout(r, ms); });

/** A lane's one file. A red lane names the test it fails: a rules lane's test is in its folder's shard. */
function laneText(profile, l, clash = true) {
  const shard = profile.config.rules?.focus?.map?.find((x) => new RegExp(x.match).test(`${l.folder}/`))?.filter;
  const test = `${l.red === 'rules' && shard ? shard : `${l.cls}.`}lane${l.n}`;
  return `lane ${l.n} (${l.cls})\n${l.red ? `BENCH-RED ${l.red} ${test}\n` : ''}${l.clash && clash ? `BENCH-CLASH ${l.clash}\n` : ''}`;
}

async function benchOne(H, profile, { scale, hours, seed, log, logs = '' }) {
  const version = JSON.parse(fs.readFileSync(path.join(H, 'package.json'), 'utf8')).version;
  const E = profile.engine;
  const T = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'bench-train-')));
  const S = path.join(T, 'studio'); const R = path.join(T, 'engine'); const GW = path.join(T, 'engine-gate');
  const env = { ...process.env, ...ident };
  for (const k of Object.keys(env)) if (/^(CLAUDE|CODEX|CURSOR|AIDER|GEMINI|AGENT_|AI_AGENT|ANTHROPIC|OPENAI|STUDIO_)/i.test(k)) delete env[k];
  Object.assign(env, {
    CI: '', GITHUB_ACTIONS: '', NODE_OPTIONS: '', STUDIO_REFILL_WAKE: 'off', STUDIO_TASK_BUDGET: 'off', STUDIO_GATE_SLOTS: '0', STUDIO_WATCHDOG: 'off', STUDIO_VERIFY_DETACH: 'off',
    STUDIO_HOOKS_CHECK: 'off', STUDIO_MACHINE_SCAN: 'off', STUDIO_RAM_FLOOR_GB: '0', STUDIO_HEAVY_RAM_FLOOR_GB: '0', STUDIO_HEAVY_PROGRAMS: 'off', STUDIO_CPU_PROBE: 'off',
    STUDIO_HEAVY_SLOTS: '1', STUDIO_VISUAL_GATE: 'off', STUDIO_REACHABILITY: 'off', STUDIO_OWNER_KEY: path.join(T, 'no-owner-key.pem'),
    STUDIO_ENGINE_KILLED_RETRY_SEC: String(scale / 1000),
  });
  const run = (cmd, args, cwd, timeout = 300000) => spawnSync(cmd, args, { windowsHide: true, cwd, env, encoding: 'utf8', timeout });
  const git = (cwd, ...a) => run('git', a, cwd);
  const task = (...a) => run(process.execPath, [path.join(S, 'harness', 'task.mjs'), ...a], S);
  const txt = (r) => `${r.stdout || ''}${r.stderr || ''}`;
  const runsFile = path.join(T, 'runs.jsonl');
  const pidsFile = path.join(T, 'pids.txt');
  let train = null;
  try {
    // The studio: a copy of the harness checkout, with an empty board and the engine's settings.
    fs.cpSync(H, S, { recursive: true, filter: (src) => !/[\\/](\.git|\.lanes|node_modules|\.studio|dist)$/.test(src) && !/[\\/]qa[\\/]reports[\\/]/.test(src) });
    fs.rmSync(path.join(S, '.env'), { force: true });
    fs.mkdirSync(path.join(S, '.studio'), { recursive: true });
    fs.symlinkSync(fs.realpathSync(path.join(H, 'node_modules')), path.join(S, 'node_modules'), 'junction');
    fs.cpSync(path.join(H, 'qa', 'fixtures', 'studio'), path.join(S, 'studio'), { recursive: true });
    for (const x of ['game.json', 'mode.json', 'task-holds.json']) fs.rmSync(path.join(S, 'studio', x), { force: true });
    write(S, 'studio/game.json', `${JSON.stringify({ engines: { [E]: engineConfig(profile, version, { scale, R, GW }) } }, null, 2)}\n`);
    git(S, 'init', '-q', '-b', 'main'); git(S, 'add', '-A'); git(S, 'commit', '-qm', 'studio', '--no-verify');
    // The engine repo: one file per folder, the stand-ins, and the gate worktree on the target.
    fs.writeFileSync(path.join(T, 'bench.json'), JSON.stringify({ scale, seed, minutes: profile.minutes, runs: runsFile, pids: pidsFile, clock: path.join(T, 'clock.json'), draws: path.join(T, 'draws.txt'), scen: { targetRedAt: profile.targetRedAt, targetFixedAt: profile.targetFixedAt, timeoutFlake: profile.timeoutFlake } }));
    git(T, 'init', '-q', '-b', 'main', R);
    for (const f of profile.folders) write(R, `${f}/base.txt`, `${f}\n`);
    writeStandIns(R, path.join(T, 'bench.json'));
    git(R, 'add', '-A'); git(R, 'commit', '-qm', 'start');
    git(R, 'checkout', '-q', '-b', 'dev');
    git(R, 'worktree', 'add', '-q', GW, 'main');

    // A warm-up train on the empty queue: the owed full rules run gives every shard a time and a green, as in a running studio.
    const w0 = Date.now();
    const warm = run(process.execPath, [path.join(S, 'harness', 'task.mjs'), 'train', '--engine', E, '--by', 'bench', '--foreground'], S, 300000 + 2000 * scale);
    fs.writeFileSync(path.join(T, 'train-0.log'), txt(warm));
    log(`[bench] warm-up train on the empty queue: exit ${warm.status}, ${Math.round((Date.now() - w0) / scale)} simulated min`);
    const lanes = arrivals(profile, { seed, hours });
    const t0 = Date.now();
    fs.writeFileSync(path.join(T, 'clock.json'), JSON.stringify({ t0 }));
    const simNow = () => (Date.now() - t0) / scale;
    const trainLogs = [];
    let next = 0; let waitNew = false; let trains = 0; let refused = 0; let fixedSeen = false;
    const laneOf = {};
    const evFile = path.join(S, '.studio', 'events.jsonl');
    const pending = () => {
      const ev = readLines(evFile);
      const gone = new Set(ev.filter((e) => e.type === `task.train.${E}.landed`).flatMap((e) => e.meta?.lanes || []).concat(ev.filter((e) => e.type === `task.train.${E}.dropped`).map((e) => e.task)));
      return new Set(ev.filter((e) => e.type === `task.train.${E}.queued` && !gone.has(e.task)).map((e) => e.task)).size;
    };
    const startTrain = () => {
      const f = path.join(T, `train-${++trains}.log`);
      trainLogs.push(f);
      const fd = fs.openSync(f, 'w');
      const child = spawn(process.execPath, [path.join(S, 'harness', 'task.mjs'), 'train', '--engine', E, '--by', 'bench', '--foreground'], { cwd: S, env, windowsHide: true, detached: process.platform !== 'win32', stdio: ['ignore', fd, fd] });
      fs.closeSync(fd);
      const t = { child, exited: false };
      child.on('exit', () => { t.exited = true; });
      train = t;
      log(`[bench] ${simNow().toFixed(0)} min: train ${trains} starts`);
    };
    for (;;) {
      if (next < lanes.length && simNow() >= lanes[next].at) {
        const l = lanes[next++];
        const br = `lane/${l.n}`;
        const idx = path.join(T, 'index.tmp');
        // A lane cut after its clash partner landed is written against it: no clash.
        const partnerOnMain = (x) => { const o = lanes.find((y) => y !== x && y.clash && y.clash === x.clash); return Boolean(o) && git(R, 'ls-tree', '-r', '--name-only', 'main').stdout.includes(`/lane-${o.n}.txt`); };
        const g = (...a) => spawnSync('git', a, { cwd: R, env: { ...env, GIT_INDEX_FILE: idx }, encoding: 'utf8', windowsHide: true }).stdout.trim();
        const blob = spawnSync('git', ['hash-object', '-w', '--stdin'], { cwd: R, env, input: laneText(profile, l, !partnerOnMain(l)), encoding: 'utf8', windowsHide: true }).stdout.trim();
        g('read-tree', 'main'); g('update-index', '--add', '--cacheinfo', `100644,${blob},${l.folder}/lane-${l.n}.txt`);
        git(R, 'update-ref', `refs/heads/${br}`, g('commit-tree', g('write-tree'), '-p', 'main', '-m', `${br} work`));
        fs.rmSync(idx, { force: true });
        const added = task('add', `Lane ${l.n}: ${l.cls} work in ${l.folder}`, '--role', 'engine-porter', '--track', `engine:${E}`, '--branch', br, '--priority', 'P1');
        const id = (txt(added).match(/"id":\s*"(T-\d+)"/) || [])[1];
        if (id) laneOf[id] = l.n;
        const q = id && task('start', id, '--agent', `porter-${l.n}`).status === 0 ? task('done', id, '--train', '--branch', br, '--agent', `porter-${l.n}`) : null;
        // The queue door's compile may refuse a lane that clashes with one queued ahead: counted, not queued.
        if (q && q.status !== 0 && l.clash && /compile|clash|queue/i.test(txt(q))) { refused += 1; log(`[bench] ${simNow().toFixed(0)} min: ${id} refused at the queue door (clash ${l.clash})`); continue; }
        if (!q || q.status !== 0) throw new Error(`lane ${l.n} was not added, started and queued: ${txt(added).slice(-400)}${q ? txt(q).slice(-800) : ''}`);
        log(`[bench] ${simNow().toFixed(0)} min: ${id} queued (${l.cls}${l.red ? `, red in ${l.red}` : ''})`);
        waitNew = false;
        continue;
      }
      // A train that stopped for a red target is tried again once the profile's fix is in.
      if (waitNew && profile.targetFixedAt !== undefined && !fixedSeen && simNow() >= profile.targetFixedAt * 60) { fixedSeen = true; waitNew = false; }
      if (train?.exited) {
        // A train that took no lane (all deferred, or waiting for the target) is not started again until a lane comes.
        const m = readLines(evFile).filter((e) => e.type === `task.train.${E}.done`).pop()?.meta || {};
        if (!(m.landed || []).length && !(m.dropped || []).length) waitNew = true;
        train = null;
        continue;
      }
      const open = simNow() <= hours * 60;
      if (!train && !waitNew && open && pending() > 0) { startTrain(); continue; }
      if (!train && next >= lanes.length && (!open || waitNew || !pending())) break;
      await pause(Math.min(500, Math.max(20, next < lanes.length ? (lanes[next].at - simNow()) * scale : 500)));
    }
    const t1 = Date.now();
    const kept = keptIn(trainLogs.map((f) => fs.readFileSync(f, 'utf8')).join('\n'));
    const events = readLines(evFile).filter((e) => Date.parse(e.ts) >= t0);
    const ran = readLines(runsFile).filter((r) => r.start >= t0);
    const { steps, ...more } = breakdown({ events, runs: ran, engine: E, scale, laneOf });
    return { ...summarize({ events, runs: ran, kept, engine: E, scale, t0, t1, version }), ...steps, ...more, refused, seed, scale };
  } finally {
    // The train, a check ahead it left running (its log names the pid) and any stand-in still asleep.
    if (train && !train.exited) killTree(train.child.pid, T);
    const names = fs.readdirSync(T).filter((f) => /^train-\d+\.log$/.test(f));
    // --logs: the train logs are copied out before the temp folder goes (one folder per checkout run).
    if (logs) { const d = path.join(logs, `${path.basename(H)}-${Date.now()}`); fs.mkdirSync(d, { recursive: true }); for (const f of names) fs.copyFileSync(path.join(T, f), path.join(d, f)); log(`[bench] train logs copied to ${d}`); }
    const text = names.map((f) => fs.readFileSync(path.join(T, f), 'utf8')).join('\n');
    for (const m of text.matchAll(/\(pid (\d+)\)/g)) killTree(Number(m[1]), T);
    const ended = new Set(readLines(runsFile).map((r) => r.pid));
    try { for (const p of fs.readFileSync(pidsFile, 'utf8').split('\n').filter(Boolean)) if (!ended.has(Number(p))) killTree(Number(p), T); } catch { /* none started */ }
    for (const dir of [GW, R, S]) { try { git(R, 'worktree', 'prune'); fs.rmSync(dir, { recursive: true, force: true, maxRetries: 8, retryDelay: 500 }); } catch { /* the folder goes with the temp root */ } }
    try { fs.rmSync(T, { recursive: true, force: true, maxRetries: 8, retryDelay: 500 }); } catch { /* left in the temp folder */ }
  }
}

/** Each train's minutes by step, one line a train (the steps of STEPS, then the harness's own time). */
function trainLines(r) {
  return (r.trainSteps || []).map((t, i) => `train ${i + 1}: ${t.min} min = ${[...STEPS, 'harness'].filter((k) => t[k]).map((k) => `${k} ${t[k]}`).join(', ') || '-'}`);
}

async function main(argv) {
  // An option it does not know must never start a run that takes over an hour.
  const KNOWN = ['--profile', '--harness', '--against', '--compare', '--out', '--resume', '--scale', '--hours', '--seed', '--logs', '--json'];
  const odd = argv.filter((a) => a.startsWith('-') && !KNOWN.includes(a));
  if (odd.length) { console.log(`${odd.every((a) => a === '--help' || a === '-h') ? '' : `Unknown option: ${odd.join(' ')}\n`}Usage: npm run bench:train -- [--profile <file>] [--harness <checkout>] [--against <checkout> | --compare <a>,<b>] [--out <folder>] [--resume] [--scale <ms per simulated minute>] [--hours N] [--seed N] [--logs <folder>] [--json]\nSee docs/BENCH.md. The default profile takes about 75 minutes per checkout.`); process.exit(odd.every((a) => a === '--help' || a === '-h') ? 0 : 2); }
  const opt = (k, d) => { const i = argv.indexOf(k); return i >= 0 && argv[i + 1] !== undefined ? argv[i + 1] : d; };
  const profileFile = path.resolve(opt('--profile', path.join(ROOT, 'qa', 'bench', 'busy-day.json')));
  const profile = loadProfile(profileFile);
  const scale = Number(opt('--scale', profile.scaleMs || 1000));
  const hours = Number(opt('--hours', profile.hours));
  const seed = Number(opt('--seed', 1));
  const json = argv.includes('--json');
  const logs = opt('--logs', '') ? path.resolve(opt('--logs')) : '';
  const log = json ? () => {} : (m) => console.error(m);
  // --against is the baseline: its column comes first, and the difference is this one's minus its. --compare a,b: a first, then b.
  const pair = opt('--compare') ? opt('--compare').split(',').filter(Boolean).map((x) => path.resolve(x)) : null;
  if (pair && pair.length !== 2) { console.error('[bench] --compare takes two checkouts: --compare <a>,<b>'); process.exit(2); }
  const checkouts = pair || [...(opt('--against') ? [path.resolve(opt('--against'))] : []), path.resolve(opt('--harness', ROOT))];
  for (const h of checkouts) if (!fs.existsSync(path.join(h, 'node_modules'))) { console.error(`[bench] ${h} has no node_modules: run npm ci there first`); process.exit(2); }
  // Each side's result is written as it finishes; --resume reuses a side that was run with the same profile, scale, hours and seed.
  const out = path.resolve(opt('--out', path.join(ROOT, '.studio', 'bench-train')));
  fs.mkdirSync(out, { recursive: true });
  const results = [];
  for (const [i, h] of checkouts.entries()) {
    const version = JSON.parse(fs.readFileSync(path.join(h, 'package.json'), 'utf8')).version;
    const key = JSON.stringify({ h, version, profile, scale, hours, seed });
    const file = path.join(out, `side-${i + 1}-${path.basename(h).replace(/[^\w.-]/g, '_')}.json`);
    const kept = argv.includes('--resume') ? readLines(file)[0] : null;
    if (kept?.key === key) { log(`[bench] ${h}: result kept from ${file}`); results.push(kept.result); continue; }
    const r = await benchOne(h, profile, { scale, hours, seed, log, logs });
    fs.writeFileSync(file, `${JSON.stringify({ key, result: r })}\n`);
    results.push(r);
  }
  console.log(json ? JSON.stringify(results, null, 2) : `${table(results)}\n${results.flatMap((r) => [`${r.version}:`, ...trainLines(r).map((x) => `  ${x}`)]).join('\n')}\n(seed ${seed}, ${scale} ms per simulated minute, ${hours} simulated hours of arrivals)`);
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) main(process.argv.slice(2)).catch((e) => { console.error(`[bench] ${e.stack || e.message}`); process.exit(1); });
