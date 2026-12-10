/**
 * harness/playthrough-perf-judge.mjs — the speed probe's gate (docs/PLAYTHROUGH.md "The speed probe"): code, no model.
 * The game's `perf` windows normalised (a number the game does not give is null, never 0), the run summed up, the
 * memory fit (a leak is memory that grows in a straight line through the whole run), the budget and the comparison with
 * the last quiet passing run on the same machine. Only two things fail with the built-in budget: a leak and a run that
 * hung or crashed. Every other number is a warning until the studio sets its own key under "perf" in
 * studio/playthrough.json; a key the studio sets fails.
 */
import { isObj } from './helpers.mjs';

export const DEFAULT_BUDGET = { frameMsP95: 33.3, frameMsP99: 50, hitchesPerMin: 6, totalMb: 4096, growthMbPer10Min: 200, startupSec: 60,
  regressPct: 15 };
const OWN_ONLY = ['drawCalls', 'triangles']; // judged only when the studio sets them (the web build's renderer budget words)
const RUN_DEFAULTS = { windowSec: 10, minutes: 10, waitMin: 60, readWaitSec: 0, kind: '', engine: 'unity' };
const LEAK_FIT_R2 = 0.9;
const LEAK_MIN_WINDOWS = 5;

const n = (v) => (typeof v === 'number' && Number.isFinite(v) ? v : null);
const r1 = (v) => (v === null ? null : Math.round(v * 10) / 10);
const r3 = (v) => (v === null ? null : Math.round(v * 1000) / 1000);
const pick = (list) => list.filter((v) => v !== null);
const maxOf = (list) => (pick(list).length ? Math.max(...pick(list)) : null);
const meanOf = (list) => (pick(list).length ? pick(list).reduce((a, b) => a + b, 0) / pick(list).length : null);
const at = (o, dotted) => dotted.split('.').reduce((v, k) => (isObj(v) ? v[k] : undefined), o);

/** The "perf" object of studio/playthrough.json: { budget, own (keys the studio set), run settings }. */
export function perfSettings(raw) {
  const o = isObj(raw) ? raw : {};
  const budget = { ...DEFAULT_BUDGET };
  const own = [];
  for (const k of [...Object.keys(DEFAULT_BUDGET), ...OWN_ONLY]) {
    if (n(o[k]) === null) continue;
    budget[k] = o[k];
    if (k !== 'regressPct') own.push(k);
  }
  const run = {};
  for (const [k, d] of Object.entries(RUN_DEFAULTS)) run[k] = typeof o[k] === typeof d && (typeof d !== 'number' || o[k] > 0) ? o[k] : d;
  return { budget, own, ...run };
}

/** One window from the game, every field present: a number, or null when the game did not give it. */
export function normWindow(w, load = null) {
  const fm = isObj(w?.frameMs) ? w.frameMs : {};
  const h = isObj(w?.hitches) ? w.hitches : {};
  const m = isObj(w?.memory) ? w.memory : {};
  return {
    i: n(w?.i), t: n(w?.t), sec: n(w?.sec), frames: n(w?.frames),
    frameMs: { mean: n(fm.mean), p50: n(fm.p50), p95: n(fm.p95), p99: n(fm.p99), max: n(fm.max) },
    hitches: { over50: n(h.over50), over100: n(h.over100), list: Array.isArray(h.list) ? h.list.filter((x) => n(x?.s) !== null)
      .map((x) => ({ s: x.s, ms: n(x.ms) })) : [] },
    fps: n(w?.fps), memory: { managedMb: n(m.managedMb), totalMb: n(m.totalMb), gpuMb: n(m.gpuMb) },
    gcAllocKbPerFrame: n(w?.gcAllocKbPerFrame),
    draw: isObj(w?.draw) ? { calls: n(w.draw.calls), batches: n(w.draw.batches), triangles: n(w.draw.triangles) } : null,
    cpuShare: n(w?.cpuShare), load,
  };
}

/** Memory over the run as a straight line: { mbPer10Min, r2, n, from } (null numbers with too few windows). */
export function leakFit(windows) {
  const has = (k) => windows.some((w) => w.memory[k] !== null);
  const from = has('totalMb') ? 'totalMb' : has('managedMb') ? 'managedMb' : null;
  const pts = from ? windows.filter((w) => w.t !== null && w.memory[from] !== null).map((w) => [w.t, w.memory[from]]) : [];
  if (pts.length < LEAK_MIN_WINDOWS) return { mbPer10Min: null, r2: null, n: pts.length, from };
  const mx = pts.reduce((a, p) => a + p[0], 0) / pts.length; const my = pts.reduce((a, p) => a + p[1], 0) / pts.length;
  const sxx = pts.reduce((a, p) => a + (p[0] - mx) ** 2, 0); const sxy = pts.reduce((a, p) => a + (p[0] - mx) * (p[1] - my), 0);
  const syy = pts.reduce((a, p) => a + (p[1] - my) ** 2, 0);
  const slope = sxx > 0 ? sxy / sxx : 0;
  const r2 = sxx > 0 && syy > 0 ? (sxy * sxy) / (sxx * syy) : 0;
  return { mbPer10Min: r1(slope * 600), r2: r3(r2), n: pts.length, from };
}

/** The run in numbers, from the game's total where it gives one and from the windows otherwise. */
export function summarize(windows, total = null) {
  const t = isObj(total) ? total : {};
  const tf = isObj(t.frameMs) ? t.frameMs : {};
  const seconds = r1(pick(windows.map((w) => w.sec)).reduce((a, b) => a + b, 0));
  const frames = n(t.frames) ?? pick(windows.map((w) => w.frames)).reduce((a, b) => a + b, 0);
  const weighted = frames ? pick(windows.map((w) => (w.frameMs.mean !== null && w.frames !== null ? w.frameMs.mean * w.frames : null)))
    .reduce((a, b) => a + b, 0) / frames : null;
  const fm = (k, fallback) => r1(n(tf[k]) ?? fallback);
  const over50 = pick(windows.map((w) => w.hitches.over50)).reduce((a, b) => a + b, 0);
  const draw = windows.some((w) => w.draw) ? { calls: maxOf(windows.map((w) => w.draw?.calls ?? null)),
    batches: maxOf(windows.map((w) => w.draw?.batches ?? null)), triangles: maxOf(windows.map((w) => w.draw?.triangles ?? null)) } : null;
  return {
    windows: windows.length, seconds, frames,
    frameMs: { mean: fm('mean', weighted || null), p50: fm('p50', meanOf(windows.map((w) => w.frameMs.p50))),
      p95: fm('p95', maxOf(windows.map((w) => w.frameMs.p95))), p99: fm('p99', maxOf(windows.map((w) => w.frameMs.p99))),
      max: fm('max', maxOf(windows.map((w) => w.frameMs.max))) },
    fps: seconds ? r1(frames / seconds) : null,
    hitches: { over50, over100: pick(windows.map((w) => w.hitches.over100)).reduce((a, b) => a + b, 0),
      perMin: seconds ? r1(over50 / (seconds / 60)) : null },
    peak: { totalMb: maxOf(windows.map((w) => w.memory.totalMb)), managedMb: maxOf(windows.map((w) => w.memory.managedMb)),
      gpuMb: maxOf(windows.map((w) => w.memory.gpuMb)) },
    gcAllocKbPerFrame: r3(meanOf(windows.map((w) => w.gcAllocKbPerFrame))), draw, growth: leakFit(windows),
  };
}

/** The window a builder should replay to: the worst p95, then the most hitches. { i, fromSec, toSec, p95, hitches } or null. */
export function worstWindow(windows) {
  let w = null;
  for (const x of windows) {
    const score = [x.frameMs.p95 ?? -1, x.hitches.over50 ?? 0];
    if (!w || score[0] > w.s[0] || (score[0] === w.s[0] && score[1] > w.s[1])) w = { x, s: score };
  }
  if (!w) return null;
  const x = w.x;
  return { i: x.i, fromSec: x.t !== null && x.sec !== null ? r1(x.t - x.sec) : null, toSec: x.t, p95: x.frameMs.p95, max: x.frameMs.max,
    hitches: x.hitches.over50, hitchAt: x.hitches.list.map((h) => h.s) };
}

const FRAME_KEYS = ['frameMsP95', 'frameMsP99', 'hitchesPerMin'];
const VALUE = { frameMsP95: ['frameMs.p95', 'frame ms p95', ' ms'], frameMsP99: ['frameMs.p99', 'frame ms p99', ' ms'],
  hitchesPerMin: ['hitches.perMin', 'hitches over 50 ms per minute', ''], totalMb: ['peak.totalMb', 'memory peak', ' MB'],
  drawCalls: ['draw.calls', 'draw calls (most in a frame)', ''], triangles: ['draw.triangles', 'triangles (most in a frame)', ''] };

/**
 * The verdict: { verdict: pass|warn|fail, checks: [{ key, label, value, limit, unit, from, state }] }; state is ok, warn,
 * fail, "not judged" (frame times of a run with no display or sped up) or "not given" (the game gave no number).
 */
export function judge({ summary, rendered, speed = 1, startupSec = null, hung = '', settings }) {
  const { budget, own } = settings;
  const checks = [];
  const over = (key, label, value, unit, { frame = false } = {}) => {
    const from = own.includes(key) ? 'studio' : 'default';
    let state = 'ok';
    if (frame && (!rendered || speed > 1)) state = 'not judged';
    else if (value === null) state = 'not given';
    else if (value > budget[key]) state = from === 'studio' ? 'fail' : 'warn';
    checks.push({ key, label, value, limit: budget[key], unit, from, state });
  };
  if (hung) checks.push({ key: 'hang', label: 'the game answered to the end', value: null, limit: null, unit: '', from: 'built in',
    state: 'fail', why: hung });
  const g = summary.growth;
  const leak = g.mbPer10Min !== null && g.mbPer10Min > budget.growthMbPer10Min && g.r2 >= LEAK_FIT_R2;
  const growthState = leak ? 'fail' : g.mbPer10Min === null ? 'not given' : 'ok';
  checks.push({ key: 'growthMbPer10Min', label: 'memory growth per 10 min', value: g.mbPer10Min, limit: budget.growthMbPer10Min,
    unit: ' MB', from: own.includes('growthMbPer10Min') ? 'studio' : 'default', state: growthState, r2: g.r2 });
  for (const k of ['frameMsP95', 'frameMsP99', 'hitchesPerMin', 'totalMb', ...OWN_ONLY]) {
    if (OWN_ONLY.includes(k) && !own.includes(k)) continue;
    const [p, label, unit] = VALUE[k];
    over(k, label, n(at(summary, p)) ?? null, unit, { frame: FRAME_KEYS.includes(k) });
  }
  over('startupSec', 'start to first answer', startupSec, ' s');
  const verdict = checks.some((c) => c.state === 'fail') ? 'fail' : checks.some((c) => c.state === 'warn') ? 'warn' : 'pass';
  return { verdict, checks };
}

const COMPARED = [['frameMs.mean', 'frame ms mean', true], ['frameMs.p95', 'frame ms p95', true], ['frameMs.p99', 'frame ms p99', true],
  ['hitches.perMin', 'hitches per minute', true], ['peak.totalMb', 'memory peak', false], ['startupSec', 'start to first answer', false]];

/** Numbers worse than the base run by more than pct percent: [{ key, label, was, now, pct }]. Frame numbers only when both rendered. */
export function regressions(now, base, { pct, rendered }) {
  const out = [];
  for (const [p, label, frame] of COMPARED) {
    if (frame && !(rendered && base.rendered !== false)) continue;
    const was = n(p === 'startupSec' ? base.startupSec : at(base.summary, p));
    const cur = n(p === 'startupSec' ? now.startupSec : at(now.summary, p));
    if (was === null || cur === null || was <= 0) continue;
    const up = ((cur - was) / was) * 100;
    if (up > pct) out.push({ key: p, label, was, now: cur, pct: Math.round(up) });
  }
  return out;
}

/** One check as a line a person reads. */
export function checkLine(c) {
  const v = c.value === null ? 'not given' : `${c.value}${c.unit}`;
  const lim = c.limit === null ? '' : ` (budget ${c.limit}${c.unit}, ${c.from === 'studio' ? "the studio's" : 'built-in default'})`;
  const say = { ok: 'ok', warn: 'over: a warning until the studio sets its own budget', fail: 'FAILS', 'not judged': 'not judged',
    'not given': 'not given by the game' }[c.state];
  if (c.key === 'hang') return `  ${c.why}: FAILS (the game hung or crashed)`;
  if (c.key === 'growthMbPer10Min' && c.state === 'fail') {
    return `  memory grows ${c.value} MB per 10 min in a straight line (fit r² ${c.r2})${lim}: a leak, FAILS`;
  }
  return `  ${c.label}: ${v}${lim}: ${say}`;
}
