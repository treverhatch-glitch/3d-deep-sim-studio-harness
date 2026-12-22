/**
 * harness/pipelines/lane-hardware/sharding.mjs — how long each test class takes (.studio/test-timings.json, written after
 * every test run) and how a lane's tests split into shards of at most tests.targetShardMaxMin (10 minutes).
 *   recordFixtures(root, ...)   emaSec = 0.7 * before + 0.3 * now, and p95Sec, per class
 *   planShards({ fixtures })    by system lane first; only a lane over the limit splits, longest first, the classes of one
 *                               scene together; a single class over the limit gets OVERSIZED_TEST_FIXTURE
 *   schedule({ shards, ... })   which gate or test worker runs which shard, within the machine profile and measured RAM
 * A class with no recorded time counts with the default in tests.* and the shard says "not measured". Pure but for the store.
 */
import path from 'node:path';
import { readJson, withFileLock, writeJson } from '../../fsafe.mjs';
import { pctl, r1 } from '../../helpers.mjs';
import { TEST_DEFAULTS } from '../../config-schemas/lanes.mjs';
import { workerArgs } from '../../hardware-profile.mjs';

export const TIMINGS_REL = '.studio/test-timings.json';
const SAMPLES = 20;
const KEEP_DAYS = 45;
const DAY = 86400000;
const round = (x) => Math.round(x * 1000) / 1000;
const byName = (a, b) => (a < b ? -1 : a > b ? 1 : 0);
const sum = (xs) => xs.reduce((n, x) => n + x, 0);

/** One class's record with a new time. A run of fewer of its tests (a run by name) is not its time, until three in a row say so. */
function withSample(was, { sec, tests }, at) {
  if (was && tests < was.tests && (was.fewer || 0) < 2) return { ...was, fewer: (was.fewer || 0) + 1 };
  const samples = [...(was && tests >= was.tests ? was.samples : []), round(sec)].slice(-SAMPLES);
  const emaSec = round(samples.length > 1 ? 0.7 * was.emaSec + 0.3 * sec : sec);
  return { emaSec, p95Sec: round(pctl(samples, 0.95)), n: (was?.n || 0) + 1, tests, at, samples };
}

/**
 * Keeps the times of one run: tests [{ name, seconds, cls? }] as harness/rules-times.mjs reads them from the result file,
 * summed by class. platform: headless | EditMode | PlayMode. A run at another game speed is not kept. The number of classes.
 */
export function recordFixtures(root, { engine, platform, tests = [], speed = 1, now = Date.now() }) {
  if (Number(speed) > 1) return 0;
  const by = new Map();
  for (const t of tests) {
    const cls = t.cls || String(t.name).replace(/\(.*$/s, '').replace(/\.[^.]*$/, '');
    if (!cls || !Number.isFinite(t.seconds) || t.seconds < 0) continue;
    const x = by.get(cls) || { sec: 0, tests: 0 };
    by.set(cls, { sec: x.sec + t.seconds, tests: x.tests + 1 });
  }
  if (!by.size) return 0;
  const file = path.join(root, TIMINGS_REL);
  withFileLock('test-timings', () => {
    const doc = readJson(file, null) || { version: 1, engines: {} };
    const at = ((doc.engines[engine] ||= {})[platform] ||= {});
    for (const [cls, x] of by) at[cls] = withSample(at[cls], x, new Date(now).toISOString());
    for (const [cls, x] of Object.entries(at)) if (now - Date.parse(x.at) > KEEP_DAYS * DAY) delete at[cls];
    writeJson(file, doc);
  }, { dir: path.join(root, '.studio', 'locks') });
  return by.size;
}

/** The recorded classes of one engine and platform: Map class -> { emaSec, p95Sec, n, tests, at }. */
export function timingsOf(root, engine, platform) {
  return new Map(Object.entries(readJson(path.join(root, TIMINGS_REL), null)?.engines?.[engine]?.[platform] || {}));
}

// ---------- the split ----------

/** Classes whose filters would take each other's tests ("Ns.Hit" and "Ns.Hit.SubTests") stay in one shard: [[fixture]]. */
function atomsOf(fixtures) {
  const out = [];
  for (const f of [...fixtures].sort((a, b) => byName(a.name, b.name))) {
    const home = out.find((g) => f.name.startsWith(`${g[0].name}.`));
    if (home) home.push(f); else out.push([f]);
  }
  return out;
}

const unit = (fixtures) => ({ fixtures, names: fixtures.map((f) => f.name), sec: sum(fixtures.map((f) => f.sec)) });

/** What is placed whole: the classes of one scene together, unless they are over the limit together. */
function unitsOf(fixtures, capSec) {
  const groups = new Map();
  for (const a of atomsOf(fixtures)) {
    const scene = a.find((f) => f.scene)?.scene;
    const key = scene ? `scene:${scene}` : `class:${a[0].name}`;
    groups.set(key, [...(groups.get(key) || []), a]);
  }
  return [...groups.values()].flatMap((g) => (sum(g.flat().map((f) => f.sec)) <= capSec ? [unit(g.flat())] : g.map(unit)));
}

/** Longest first onto the lightest of n bins. `kept`: bins of the last plan, whose classes stay where they were. */
function fill(units, n, kept = []) {
  const bins = Array.from({ length: n }, () => ({ units: [], sec: 0 }));
  const put = (b, u) => { b.units.push(u); b.sec += u.sec; };
  const rest = units.filter((u) => {
    const i = kept.findIndex((names) => u.names.some((x) => names.includes(x)));
    if (i >= 0 && i < n) put(bins[i], u);
    return !(i >= 0 && i < n);
  });
  rest.sort((a, b) => b.sec - a.sec || byName(a.names[0], b.names[0]));
  for (const u of rest) put(bins.reduce((low, b) => (b.sec < low.sec ? b : low)), u);
  return bins.filter((b) => b.units.length);
}

/**
 * One platform of a lane in as few bins as keep each at or under the limit; a class over it alone has its own bin. The last
 * plan's bins are kept while they still fit: a shard that keeps its classes keeps its green result.
 */
function split(fixtures, capSec, least, kept) {
  const units = unitsOf(fixtures, capSec);
  const big = units.filter((u) => u.sec > capSec);
  const small = units.filter((u) => u.sec <= capSec);
  const own = big.map((u) => ({ units: [u], sec: u.sec, over: true }));
  if (!small.length) return own;
  const fits = (bins) => bins.every((b) => b.sec <= capSec);
  const last = kept.filter((names) => !big.some((u) => names.includes(u.names[0])));
  const from = Math.max(1, least - own.length, Math.ceil(sum(small.map((u) => u.sec)) / capSec));
  if (last.length >= from && last.length <= from + 1) {
    const same = fill(small, last.length, last);
    if (fits(same)) return [...own, ...same];
  }
  for (let n = from; ; n += 1) {
    const bins = fill(small, n);
    if (fits(bins)) return [...own, ...bins];
  }
}

function shardOf({ lane, runner, bins, boot }) {
  const fixtures = bins.flatMap((b) => b.units.flatMap((u) => u.fixtures));
  const platforms = [...new Set(fixtures.map((f) => f.platform))].sort();
  const unmeasured = fixtures.filter((f) => !f.measured).map((f) => f.name);
  return { lane, runner, platforms, fixtures: fixtures.map((f) => f.name).sort(byName), oversized: bins.some((b) => b.over),
    testSec: r1(sum(fixtures.map((f) => f.sec))), bootSec: boot * platforms.length,
      predictedSec: r1(sum(fixtures.map((f) => f.sec)) + boot * platforms.length),
    basis: !unmeasured.length ? 'measured' : unmeasured.length === fixtures.length ? 'not measured' : 'partly measured', unmeasured };
}

/** The shards of one lane on one runner. A run is one process a platform, and an engine process pays its start each time. */
function laneShards({ lane, runner, fixtures, cfg, kept }) {
  const boot = runner === 'engine' ? cfg.unityBootOverheadSec : 0;
  const limit = cfg.targetShardMaxMin * 60;
  const platforms = [...new Set(fixtures.map((f) => f.platform))].sort();
  const total = sum(fixtures.map((f) => f.sec)) + boot * platforms.length;
  const one = { units: [unit(fixtures)], sec: total };
  if (total < limit * cfg.splitThresholdRatio || fixtures.length === 1) return [shardOf({ lane, runner,
    bins: [{ ...one, over: total > limit }], boot })];
  const cap = Math.max(1, limit - boot);
  let runs = platforms.map((p) => {
    const mine = fixtures.filter((f) => f.platform === p);
    return split(mine, cap, platforms.length === 1 ? 2 : 1, kept.filter((k) => k.platforms.join() === p).map((k) => k.fixtures))
      .map((b) => [b]);
  }).flat();
  // Two small runs of the lane share a shard when both fit: fewer shards, the same limit.
  const cost = (r) => sum(r.map((b) => b.sec)) + boot * new Set(r.flatMap((b) => b.units.flatMap((u) => u.fixtures
    .map((f) => f.platform)))).size;
  for (let merged = platforms.length > 1; merged;) {
    merged = false;
    runs.sort((a, b) => cost(a) - cost(b));
    if (runs.length > 2 && cost([...runs[0], ...runs[1]]) <= limit) { runs = [[...runs[0], ...runs[1]],
      ...runs.slice(2)]; merged = true; }
  }
  return runs.map((bins) => shardOf({ lane, runner, bins, boot }));
}

/** A selection's shards against it: { ok, missing, duplicated, extra }. Every selected class is in exactly one shard. */
export function cardinality(shards, selected) {
  const n = new Map(selected.map((x) => [x, 0]));
  const extra = [];
  for (const f of shards.flatMap((s) => s.fixtures)) if (n.has(f)) n.set(f, n.get(f) + 1); else extra.push(f);
  const missing = [...n].filter(([, c]) => c === 0).map(([f]) => f);
  const duplicated = [...n].filter(([, c]) => c > 1).map(([f]) => f);
  return { ok: !missing.length && !duplicated.length && !extra.length, missing, duplicated, extra };
}

/**
 * fixtures: [{ name, lane, platform, runner: headless | engine, scene?, sec? }] (sec: a recorded time; none: the default).
 * prev: the shards of the last plan. { ok, shards: [{ id, lane, ... }], warnings, problems, notMeasured }. Two entries of
 * one name, or a class with no lane, is a problem and gives no plan.
 */
export function planShards({ fixtures = [], cfg = TEST_DEFAULTS, prev = [] } = {}) {
  const taken = fixtures.filter((f) => cfg.playModeIncluded || f.platform !== 'PlayMode').map((f) => {
    const measured = Number.isFinite(f.sec) && f.sec >= 0;
    return { ...f, measured, sec: measured ? f.sec : f.platform === 'PlayMode' ? cfg.defaultPlayModeSec : cfg.defaultEditModeSec };
  });
  const names = taken.map((f) => f.name);
  const problems = [
    ...taken.filter((f) => !f.lane).map((f) => `UNOWNED_TEST: ${f.name} has no lane`),
    ...[...new Set(names.filter((x, i) => names.indexOf(x) !== i))].map((x) => `DUPLICATE_TEST: ${x} is listed twice`),
  ];
  if (problems.length) return { ok: false, shards: [], warnings: [], problems, notMeasured: 0 };
  const shards = [];
  for (const lane of [...new Set(taken.map((f) => f.lane))].sort(byName)) {
    const mine = ['headless', 'engine'].flatMap((runner) => {
      const list = taken.filter((f) => f.lane === lane && f.runner === runner);
      return list.length ? laneShards({ lane, runner, fixtures: list, cfg,
        kept: prev.filter((s) => s.lane === lane && s.runner === runner) }) : [];
    });
    mine.forEach((s, i) => shards.push({ id: mine.length === 1 ? lane : `${lane}#${i + 1}`, ...s }));
  }
  const limit = cfg.targetShardMaxMin * 60;
  const warnings = taken.filter((f) => f.measured && f.sec > limit)
    .map((f) => ({ code: 'OVERSIZED_TEST_FIXTURE', fixture: f.name, lane: f.lane,
    measuredSec: f.sec, limitSec: limit,
    line: `OVERSIZED_TEST_FIXTURE: ${f.name} took ${r1(f.sec / 60)} min, over ${cfg.targetShardMaxMin} min: split the class` }));
  const once = cardinality(shards, names);
  const wrong = [...once.missing, ...once.duplicated, ...once.extra];
  if (!once.ok) throw new Error(`the split lost or repeated a test class: ${wrong.slice(0, 5).join(', ')}`);
  return { ok: true, shards, warnings, problems: [], notMeasured: taken.filter((f) => !f.measured).length };
}

// ---------- who runs what ----------

/** Longest first, each to the slot that is free first: [{ slot, start, end, shard }]. */
function assign(shards, slots, from = 0) {
  const free = Array.from({ length: slots }, () => from);
  return [...shards].sort((a, b) => b.predictedSec - a.predictedSec || byName(a.id, b.id)).map((s) => {
    const slot = free.indexOf(Math.min(...free));
    const start = free[slot];
    free[slot] = r1(start + s.predictedSec);
    return { slot, start, end: free[slot], shard: s.id };
  });
}

/** One gate: its shards share one engine process a platform (two starts one after the other only cost time). */
function oneSession(shards) {
  const platforms = [...new Set(shards.flatMap((s) => s.platforms))];
  const boot = Math.max(...shards.map((s) => s.bootSec / s.platforms.length));
  const sec = r1(sum(shards.map((s) => s.testSec)) + boot * platforms.length);
  return [{ slot: 0, start: 0, end: sec, shard: shards.map((s) => s.id).join('+'), shards: shards.map((s) => s.id) }];
}

/**
 * The runs of a plan on this machine now. profile: hardwareProfile(); secondGate: the admission's answer, asked now
 * (admissionDecision kind second-gate); freeRamGb: read now; floorGb: kept free; dotnetGb: what one test worker takes.
 * { ok, reason, why, gates, dotnetWorkers, engine: [...], headless: [...], makespanSec }. Free RAM that is not known, or no
 * room for one run, is a refusal. Without RAM for a test worker beside the gates, the headless shards run after them.
 */
export function schedule({ shards = [], profile, secondGate = null, freeRamGb = null, floorGb = 3, dotnetGb = 4 } = {}) {
  const none = (reason, why) => ({ ok: false, reason, why, gates: 0, dotnetWorkers: 0, engine: [], headless: [], makespanSec: null });
  if (!Number.isFinite(freeRamGb)) return none('unknown_ram', 'free RAM is not known: nothing is scheduled');
  const { derivedEnvelope: e, coreAllocations: cores, host } = profile;
  const eng = shards.filter((s) => s.runner === 'engine');
  const head = shards.filter((s) => s.runner === 'headless');
  const room = freeRamGb - floorGb;
  const editorGb = host.measuredUnityWorkerRamGb;
  const short = (what, gb) => none('low_ram', `${r1(freeRamGb)} GB free less the ${floorGb} GB floor does not hold one ${what} (${gb} GB)`);
  if (eng.length && room < editorGb) return short('engine run', editorGb);
  if (!eng.length && head.length && room < dotnetGb) return short('test worker', dotnetGb);
  const two = eng.length > 1 && e.maxParallelUnityGates > 1 && secondGate?.ok === true && room >= 2 * editorGb;
  const gates = eng.length ? (two ? 2 : 1) : 0;
  const most = Math.min(e.maxDotnetWorkers, cores.dotnetShardPool.length, head.length);
  const beside = Math.max(0, Math.min(most, Math.floor((room - gates * editorGb) / dotnetGb)));
  const engine = (gates > 1 ? assign(eng, gates) : eng.length ? oneSession(eng) : [])
    .map((x) => ({ ...x, cores: cores[`unityGate${x.slot}`], args: workerArgs('engine', cores[`unityGate${x.slot}`].length) }));
  const engineEnd = Math.max(0, ...engine.map((x) => x.end));
  const dotnetWorkers = beside || (head.length ? Math.max(1, Math.min(most, Math.floor(room / dotnetGb))) : 0);
  const share = Math.max(1, Math.floor(cores.dotnetShardPool.length / Math.max(1, dotnetWorkers)));
  const headless = assign(head, dotnetWorkers, beside ? 0 : engineEnd)
    .map((x) => ({ ...x, cores: cores.dotnetShardPool.slice(x.slot * share, (x.slot + 1) * share),
      args: workerArgs('headless', share) }));
  const alone = e.maxParallelUnityGates < 2 ? 'the machine carries one' : secondGate?.why || 'the second was not admitted';
  const why = [gates === 1 && eng.length > 1 ? `one engine gate: ${alone}` : '',
    head.length && !beside ? 'the headless shards wait for the engine run: no RAM beside it' : ''].filter(Boolean).join('; ');
  return { ok: true, reason: '', why, gates, dotnetWorkers, engine, headless,
    makespanSec: Math.max(engineEnd, ...headless.map((x) => x.end)) };
}
