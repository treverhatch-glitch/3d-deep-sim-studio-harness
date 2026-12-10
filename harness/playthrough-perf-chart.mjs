/**
 * harness/playthrough-perf-chart.mjs — the speed probe's chart (docs/PLAYTHROUGH.md "The speed probe"): frame time and
 * memory over the run as a PNG drawn with harness/png.mjs, no dependency. Orange: frame ms p95 per window (pale: the
 * window's slowest frame); grey dashes: the p95 budget; blue: memory (its own scale, low to high); a red line at each
 * hitch over 100 ms, an amber one at each over 50 ms; a white bracket over the worst window.
 */
import fs from 'node:fs';
import path from 'node:path';
import { encodePng } from './png.mjs';

export const W = 640;
export const H = 220;
const L = 44; const R = 12; const TOP = 18; const BOTTOM = 22;
export const COLORS = { bg: [22, 24, 30], grid: [48, 52, 62], p95: [245, 140, 40], max: [120, 80, 50], budget: [150, 150, 150],
  mem: [70, 150, 245], hitch100: [230, 30, 30], hitch50: [240, 180, 0], worst: [250, 250, 250] };

/** The x of a time (seconds since the run started) on a run of span seconds. */
export const markX = (t, span) => L + Math.round(Math.max(0, Math.min(1, span > 0 ? t / span : 0)) * (W - L - R - 1));
const yOf = (v, lo, hi) => TOP + Math.round((1 - (hi > lo ? (v - lo) / (hi - lo) : 0.5)) * (H - TOP - BOTTOM - 1));

function canvas() {
  const rgba = new Uint8Array(W * H * 4);
  const put = (x, y, c) => { if (x < 0 || y < 0 || x >= W || y >= H) return; const i = (y * W + x) * 4; rgba[i] = c[0]; rgba[i + 1] = c[1];
    rgba[i + 2] = c[2]; rgba[i + 3] = 255; };
  const line = (x0, y0, x1, y1, c, dash = 0) => {
    const dx = Math.abs(x1 - x0); const dy = -Math.abs(y1 - y0); const sx = x0 < x1 ? 1 : -1; const sy = y0 < y1 ? 1 : -1;
    let e = dx + dy; let k = 0;
    for (;;) {
      if (!dash || Math.floor(k++ / dash) % 2 === 0) put(x0, y0, c);
      if (x0 === x1 && y0 === y1) return;
      const e2 = 2 * e;
      if (e2 >= dy) { e += dy; x0 += sx; }
      if (e2 <= dx) { e += dx; y0 += sy; }
    }
  };
  for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) put(x, y, COLORS.bg);
  return { rgba, put, line };
}

const polyline = (c, pts, colour) => {
  for (let i = 1; i < pts.length; i++) c.line(pts[i - 1][0], pts[i - 1][1], pts[i][0], pts[i][1], colour);
};

/** Draw the chart of a run to file. windows: normalised (playthrough-perf-judge.mjs normWindow); span: seconds. The file. */
export function drawChart(file, { windows, span, p95Budget = null, worst = null }) {
  const c = canvas();
  for (let k = 0; k <= 4; k++) { const y = TOP + Math.round((k / 4) * (H - TOP - BOTTOM - 1)); c.line(L, y, W - R - 1, y, COLORS.grid); }
  const at = (w) => (w.t === null ? null : markX(w.t, span));
  const ms = windows.flatMap((w) => [w.frameMs.p95, w.frameMs.max]).filter((v) => v !== null);
  const hiMs = Math.max(1, ...ms, p95Budget || 0) * 1.1;
  const mems = windows.map((w) => w.memory.totalMb ?? w.memory.managedMb).filter((v) => v !== null);
  const [lo, hi] = mems.length ? [Math.min(...mems), Math.max(...mems)] : [0, 1];
  if (p95Budget) { const y = yOf(p95Budget, 0, hiMs); c.line(L, y, W - R - 1, y, COLORS.budget, 4); }
  const series = (val, lo2, hi2) => windows.filter((w) => at(w) !== null && val(w) !== null).map((w) => [at(w), yOf(val(w), lo2, hi2)]);
  polyline(c, series((w) => w.frameMs.max, 0, hiMs), COLORS.max);
  polyline(c, series((w) => w.memory.totalMb ?? w.memory.managedMb, lo - (hi - lo || 1) * 0.1, hi + (hi - lo || 1) * 0.1), COLORS.mem);
  polyline(c, series((w) => w.frameMs.p95, 0, hiMs), COLORS.p95);
  for (const h of hitchList(windows)) {
    const x = markX(h.atSec, span);
    for (const dx of [0, 1]) c.line(x + dx, TOP - 12, x + dx, H - BOTTOM, h.over100 ? COLORS.hitch100 : COLORS.hitch50);
  }
  if (worst && worst.fromSec !== null && worst.toSec !== null) {
    const a = markX(worst.fromSec, span); const b = markX(worst.toSec, span);
    c.line(a, 3, b, 3, COLORS.worst); c.line(a, 3, a, 8, COLORS.worst); c.line(b, 3, b, 8, COLORS.worst);
  }
  c.line(L, H - BOTTOM, W - R - 1, H - BOTTOM, COLORS.grid);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, encodePng({ width: W, height: H, rgba: c.rgba }));
  return file;
}

/** Every hitch with its time: [{ atSec, ms, window, over100 }] (a hitch the game gave no length for counts as over 50 ms). */
export function hitchList(windows) {
  return windows.flatMap((w) => w.hitches.list.map((h) => ({ atSec: h.s, ms: h.ms, window: w.i, over100: h.ms !== null && h.ms > 100 })));
}
