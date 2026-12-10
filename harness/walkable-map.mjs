/**
 * harness/walkable-map.mjs — the walkable gate's picture (harness/png.mjs, no image library): the map from above, +x to
 * the right and +z up. Ground a spawn reaches is green, walkable ground no spawn reaches (islands) brown, the paths
 * yellow, spawns blue, goals white (a must goal no spawn reaches: red). Marks, drawn last as 7 x 7 squares: the
 * narrowest gap of a path (magenta), the gap that stops a goal (orange), where an old path is cut now (red), a point
 * off walkable ground (cyan).
 */
import fs from 'node:fs';
import path from 'node:path';
import { encodePng } from './png.mjs';

export const MARK_RGB = { gap: [255, 0, 255], pinch: [255, 140, 0], break: [255, 30, 30], off: [0, 230, 230] };
const BG = [24, 26, 30]; const REACHED = [70, 120, 80]; const ISLAND = [120, 95, 60];
const PATH = [240, 215, 70]; const SPAWN = [80, 150, 255]; const GOAL = [250, 250, 250]; const LOST = [220, 40, 40];
const MAX_PX = 480; const PAD = 8;

function boundsOf(a) {
  const xs = []; const zs = [];
  const m = a.model;
  if (m.kind === 'mesh') for (const t of m.tris) for (const v of t) { xs.push(v[0]); zs.push(v[2]); }
  else { xs.push(m.origin[0], m.origin[0] + m.cols * m.cell); zs.push(m.origin[2], m.origin[2] + m.rows * m.cell); }
  for (const p of a.points) { xs.push(p.pos[0]); zs.push(p.pos[2]); }
  return { x0: Math.min(...xs), x1: Math.max(...xs), z0: Math.min(...zs), z1: Math.max(...zs) };
}

/** Draw the map of analyse() result `a` with judge()'s marks into `file`. Returns the marks with px and rgb. */
export function drawMap(a, marks, file) {
  const b = boundsOf(a);
  const s = Math.min(40, MAX_PX / Math.max(1e-6, b.x1 - b.x0), MAX_PX / Math.max(1e-6, b.z1 - b.z0));
  const W = Math.max(16, Math.ceil((b.x1 - b.x0) * s) + 2 * PAD); const H = Math.max(16, Math.ceil((b.z1 - b.z0) * s) + 2 * PAD);
  const rgba = new Uint8Array(W * H * 4);
  const put = (x, y, c) => { if (x < 0 || y < 0 || x >= W || y >= H) return; const i = (y * W + x) * 4; rgba[i] = c[0]; rgba[i + 1] = c[1];
    rgba[i + 2] = c[2]; rgba[i + 3] = 255; };
  const px = (x, z) => [Math.round(PAD + (x - b.x0) * s), Math.round(H - 1 - PAD - (z - b.z0) * s)];
  const world = (u, v) => [b.x0 + (u + 0.5 - PAD) / s, b.z0 + (H - 1 - PAD - v + 0.5) / s];
  for (let i = 0; i < W * H; i++) put(i % W, Math.floor(i / W), BG);
  fillGround(a, { s, px, world, put });
  for (const q of a.pairs) {
    if (!q.path) continue;
    const sp = a.points.find((p) => p.kind === 'spawn' && p.name === q.spawn).pos;
    const g = a.points.find((p) => p.kind === 'goal' && p.name === q.goal).pos;
    const line = [sp, ...q.path, g].map((p) => px(p[0], p[2]));
    for (let k = 1; k < line.length; k++) segment(line[k - 1], line[k], (x, y) => put(x, y, PATH));
  }
  const lost = new Set(a.pairs.filter((q) => !q.reachable && q.must).map((q) => q.goal));
  const square = (c, rgb, h) => { for (let y = -h; y <= h; y++) for (let x = -h; x <= h; x++) put(c[0] + x, c[1] + y, rgb); };
  for (const p of a.points) square(px(p.pos[0], p.pos[2]), p.kind === 'spawn' ? SPAWN : lost.has(p.name) ? LOST : GOAL, 2);
  const out = marks.map((m) => ({ ...m, px: px(m.at[0], m.at[1]).map((v, k) => Math.max(0, Math.min((k ? H : W) - 1, v))),
    rgb: MARK_RGB[m.kind] }));
  for (const m of out) square(m.px, m.rgb, 3);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, encodePng({ width: W, height: H, rgba }));
  return out;
}

function fillGround(a, { s, px, world, put }) {
  const m = a.model;
  if (m.kind === 'grid') {
    for (let n = 0; n < m.n; n++) {
      if (!m.standable(n)) continue;
      const c = m.pos(n); const h = m.cell / 2;
      const [u0, v1] = px(c[0] - h, c[2] - h); const [u1, v0] = px(c[0] + h, c[2] + h);
      const rgb = a.reached[n] ? REACHED : ISLAND;
      for (let v = v0; v < Math.max(v0 + 1, v1); v++) for (let u = u0; u < Math.max(u0 + 1, u1); u++) put(u, v, rgb);
    }
    return;
  }
  m.tris.forEach((t, k) => {
    const P = t.map((v) => px(v[0], v[2]));
    const [u0, u1] = [Math.min(...P.map((p) => p[0])), Math.max(...P.map((p) => p[0]))];
    const [v0, v1] = [Math.min(...P.map((p) => p[1])), Math.max(...P.map((p) => p[1]))];
    for (let v = v0; v <= v1; v++) {
      for (let u = u0; u <= u1; u++) {
        const [x, z] = world(u, v);
        if (inside([x, z], t, 0.5 / s)) put(u, v, a.reached[k] ? REACHED : ISLAND);
      }
    }
  });
}

function inside([x, z], t, tol) {
  const [a, b, c] = t;
  const side = (p, q) => (q[0] - p[0]) * (z - p[2]) - (q[2] - p[2]) * (x - p[0]);
  const e = [side(a, b), side(b, c), side(c, a)];
  const L = [[a, b], [b, c], [c, a]].map(([p, q]) => Math.hypot(q[0] - p[0], q[2] - p[2]) || 1);
  const d = e.map((v, i) => v / L[i]);
  return d.every((v) => v >= -tol) || d.every((v) => v <= tol);
}

function segment([x0, y0], [x1, y1], plot) {
  const n = Math.max(Math.abs(x1 - x0), Math.abs(y1 - y0), 1);
  for (let i = 0; i <= n; i++) plot(Math.round(x0 + ((x1 - x0) * i) / n), Math.round(y0 + ((y1 - y0) * i) / n));
}
