/**
 * qa/fixtures/playthrough-bridge-perf.mjs — the stand-in bridge's `perf` answers (qa/fixtures/playthrough-bridge.mjs),
 * from a scripted series in the scene's "perf" object, so the harness side of `npm run playthrough -- perf` is tested
 * with no engine. Each `read` closes one more window of the series (the windows' clock is the scene's, not the wall's),
 * so a test gets the same numbers however busy the machine is. The series:
 *   { rendered, clockSec (10), frameMs (16), p95 (18), p99 (22), max (30), slow (1: a factor on every frame time),
 *     memStart (800), memPerMin (0), sawtooth: { upPerMin, every } | null, hitches: [{ window, atSec, ms }],
 *     missing: ["gpuMb" | "draw" | "gcAllocKbPerFrame" | "managedMb" | "cpuShare"], cpuShare (0.1), crashAfter (reads) }
 * A missing number is left out of the answer (the harness must make it null, never 0).
 */
const S = { started: false, windowSec: 10, windows: [], reads: 0 };
const r2 = (x) => Math.round(x * 100) / 100;

function windowAt(p, i) {
  const clock = Number(p.clockSec || 10); const slow = Number(p.slow || 1);
  const t = r2((i + 1) * clock);
  const hits = (p.hitches || []).filter((h) => h.window === i);
  const mean = r2(Number(p.frameMs || 16) * slow);
  const max = Math.max(r2(Number(p.max || 30) * slow), ...hits.map((h) => h.ms));
  const saw = p.sawtooth ? Number(p.memStart || 800) + (Number(p.sawtooth.upPerMin) * ((i % Number(p.sawtooth.every)) + 1) * clock) / 60 : null;
  const totalMb = r2(saw ?? Number(p.memStart || 800) + (Number(p.memPerMin || 0) * t) / 60);
  const miss = (k) => (p.missing || []).includes(k);
  const w = {
    i, t, sec: clock, frames: Math.round((clock * 1000) / mean),
    frameMs: { mean, p50: mean, p95: r2(Number(p.p95 || 18) * slow), p99: r2(Number(p.p99 || 22) * slow), max },
    hitches: { over50: hits.filter((h) => h.ms > 50).length, over100: hits.filter((h) => h.ms > 100).length, list: hits.map((h) => ({ s: h.atSec, ms: h.ms })) },
    fps: r2(1000 / mean), memory: { totalMb },
  };
  if (!miss('managedMb')) w.memory.managedMb = r2(totalMb * 0.4);
  if (!miss('gpuMb')) w.memory.gpuMb = 512;
  if (!miss('gcAllocKbPerFrame')) w.gcAllocKbPerFrame = 0.5;
  if (!miss('draw')) w.draw = { calls: 120, batches: 80, triangles: 200000 };
  if (!miss('cpuShare')) w.cpuShare = Number(p.cpuShare ?? 0.1);
  return w;
}

function total(p) {
  const ws = S.windows;
  const frames = ws.reduce((a, w) => a + w.frames, 0);
  const pick = (k) => (ws.length ? Math.max(...ws.map((w) => w.frameMs[k])) : null);
  return { frames, sec: ws.reduce((a, w) => a + w.sec, 0), frameMs: { mean: ws.length ? r2(ws.reduce((a, w) => a + w.frameMs.mean * w.frames, 0) / Math.max(1, frames)) : null,
    p50: ws[0]?.frameMs.p50 ?? null, p95: pick('p95'), p99: pick('p99'), max: pick('max') }, rendered: p.rendered !== false };
}

/** The answer to one `perf` request: { ok, ... }. */
export function perfAnswer(scene, c) {
  const p = scene.perf || {};
  const rendered = p.rendered !== false;
  if (c.op === 'start') { Object.assign(S, { started: true, windowSec: Number(c.windowSec || 10), windows: [], reads: 0 }); return { ok: true, windowSec: S.windowSec, rendered }; }
  if (!S.started) return { ok: false, error: 'perf is not started (op start first)' };
  if (c.op === 'read') {
    S.reads += 1;
    if (p.crashAfter && S.reads > p.crashAfter) process.exit(3);
    S.windows.push(windowAt(p, S.windows.length));
  } else if (c.op !== 'stop') return { ok: false, error: 'perf op is start, read or stop' };
  const since = Number(c.since || 0);
  const out = { ok: true, rendered, windowSec: S.windowSec, windows: S.windows.filter((w) => w.i >= since), total: total(p) };
  if (c.op === 'stop') S.started = false;
  return out;
}
