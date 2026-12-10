/**
 * harness/walkable-graph.mjs — the walk map a game exports (docs/WORLD.md "The nav file"), read as a graph for an agent
 * of one radius. Plain node, no other harness module.
 *   mesh  one node per triangle (its centroid). Two triangles are joined when they share an edge at least 2 x radius
 *         long; an edge that only lies along another (a T-joint between tiles) joins over the length they share.
 *   grid  one node per cell an agent's centre may stand on (its clearance, the distance from its centre to the nearest
 *         blocked cell or the map's edge, is at least the radius); 4 neighbours, 8 when both side cells are open too.
 * A node's "width" on a step is the gap the agent passes there: the shared edge, or 2 x clearance + one cell.
 */

const EPS = 0.01;
const sub = (a, b) => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
const len = (v) => Math.hypot(v[0], v[1], v[2]);
export const dist3 = (a, b) => len(sub(a, b));

/** The nav file's points, checked: { spawns, goals } with pos [x, y, z]. Throws a plain sentence. */
export function navPoints(nav) {
  const p = nav?.points || {};
  const one = (x, kind) => {
    if (!x || typeof x.name !== 'string' || !Array.isArray(x.pos) || x.pos.length !== 3 || !x.pos.every(Number.isFinite)) {
      throw new Error(`every ${kind} needs a name and a pos [x, y, z] in metres`);
    }
    return { name: x.name, pos: x.pos.map(Number), ...(kind === 'goal' ? { must: x.must !== false } : {}) };
  };
  const spawns = (Array.isArray(p.spawns) ? p.spawns : []).map((x) => one(x, 'spawn'));
  const goals = (Array.isArray(p.goals) ? p.goals : []).map((x) => one(x, 'goal'));
  if (!spawns.length) throw new Error('the nav file names no spawn (points.spawns)');
  return { spawns, goals };
}

/** The graph for an agent of radius r: a mesh or a grid model (see the file's head). Throws a plain sentence. */
export function buildModel(nav, r, { capClear = 0 } = {}) {
  if (nav?.mesh) return meshModel(nav.mesh, r, Number(nav.agent?.height) || 2);
  if (nav?.grid) return gridModel(nav.grid, r, Math.max(capClear, r));
  throw new Error('the nav file has neither "mesh" nor "grid"');
}

function weld(vertices) {
  const keyOf = (v) => v.map((x) => Math.round(Number(x) * 1000)).join(',');
  const at = new Map(); const map = []; const out = [];
  for (const v of vertices) {
    if (!Array.isArray(v) || v.length !== 3 || !v.every(Number.isFinite)) throw new Error('mesh.vertices are [x, y, z] numbers');
    const k = keyOf(v);
    if (!at.has(k)) { at.set(k, out.length); out.push(v.map(Number)); }
    map.push(at.get(k));
  }
  return { verts: out, map };
}

/** Join two triangles once, keeping the widest join. */
function joiner(adj) {
  return (a, b, width, at) => {
    if (a === b) return;
    const old = adj[a].find((e) => e.to === b);
    if (old) { if (width > old.width) { old.width = width; old.at = at; adj[b].find((e) => e.to === a).width = width; } return; }
    adj[a].push({ to: b, width, at }); adj[b].push({ to: a, width, at });
  };
}

/** Edges that lie along each other (T-joints): joined over the length they share. */
function joinCollinear(open, verts, join) {
  const cell = Math.max(1, open.reduce((t, e) => t + dist3(verts[e.a], verts[e.b]), 0) / Math.max(1, open.length));
  const buckets = new Map();
  open.forEach((e, k) => {
    const [p, q] = [verts[e.a], verts[e.b]];
    const [i0, i1] = [Math.floor(Math.min(p[0], q[0]) / cell), Math.floor(Math.max(p[0], q[0]) / cell)];
    const [j0, j1] = [Math.floor(Math.min(p[2], q[2]) / cell), Math.floor(Math.max(p[2], q[2]) / cell)];
    for (let i = i0; i <= i1; i++) {
      for (let j = j0; j <= j1; j++) { const key = `${i},${j}`; (buckets.get(key) || buckets.set(key, []).get(key)).push(k); }
    }
  });
  const seen = new Set();
  for (const list of buckets.values()) {
    for (let x = 0; x < list.length; x++) {
      for (let y = x + 1; y < list.length; y++) {
        const [A, B] = [open[list[x]], open[list[y]]];
        const key = `${Math.min(list[x], list[y])}:${Math.max(list[x], list[y])}`;
        if (A.tri === B.tri || seen.has(key)) continue;
        seen.add(key);
        const p0 = verts[A.a]; const L = dist3(p0, verts[A.b]);
        if (L < EPS) continue;
        const d = sub(verts[A.b], p0).map((v) => v / L);
        const t = (q) => { const w = sub(q, p0); return w[0] * d[0] + w[1] * d[1] + w[2] * d[2]; };
        const off = (q) => { const s = t(q); return dist3(q, [p0[0] + d[0] * s, p0[1] + d[1] * s, p0[2] + d[2] * s]); };
        const [q0, q1] = [verts[B.a], verts[B.b]];
        if (off(q0) > EPS || off(q1) > EPS) continue;
        const lo = Math.max(0, Math.min(t(q0), t(q1))); const hi = Math.min(L, Math.max(t(q0), t(q1)));
        if (hi - lo <= EPS) continue;
        const m = (lo + hi) / 2;
        join(A.tri, B.tri, hi - lo, [p0[0] + d[0] * m, p0[2] + d[2] * m]);
      }
    }
  }
}

function meshModel(mesh, r, height) {
  if (!Array.isArray(mesh.vertices) || !Array.isArray(mesh.triangles)) throw new Error('mesh needs vertices and triangles');
  const { verts, map } = weld(mesh.vertices);
  const tris = mesh.triangles.map((t) => {
    if (!Array.isArray(t) || t.length !== 3 || t.some((i) => !Number.isInteger(i) || i < 0 || i >= map.length)) {
      throw new Error('mesh.triangles are [a, b, c] indices into mesh.vertices');
    }
    return t.map((i) => map[i]);
  });
  const P = tris.map((t) => t.map((i) => verts[i]));
  const centroid = P.map((p) => [0, 1, 2].map((k) => (p[0][k] + p[1][k] + p[2][k]) / 3));
  const area = P.map((p) => { const u = sub(p[1], p[0]); const v = sub(p[2], p[0]);
    return len([u[1] * v[2] - u[2] * v[1], u[2] * v[0] - u[0] * v[2], u[0] * v[1] - u[1] * v[0]]) / 2; });
  const all = tris.map(() => []);
  const join = joiner(all);
  const edges = new Map();
  tris.forEach((t, k) => {
    for (let e = 0; e < 3; e++) {
      const a = t[e]; const b = t[(e + 1) % 3]; const key = a < b ? `${a}-${b}` : `${b}-${a}`;
      (edges.get(key) || edges.set(key, []).get(key)).push({ tri: k, a, b });
    }
  });
  const open = [];
  for (const list of edges.values()) {
    if (list.length === 1) { open.push(list[0]); continue; }
    const { a, b } = list[0]; const w = dist3(verts[a], verts[b]);
    for (let i = 0; i < list.length; i++) for (let j = i + 1; j < list.length; j++) {
      join(list[i].tri, list[j].tri, w, [(verts[a][0] + verts[b][0]) / 2, (verts[a][2] + verts[b][2]) / 2]);
    }
  }
  joinCollinear(open, verts, join);
  const near2d = (p, q) => closest2d(q, P[p]);
  return {
    kind: 'mesh', n: tris.length, r, tris: P, cellSize: 0,
    pos: (n) => centroid[n], area: (n) => area[n], standable: () => true, startWidth: () => Infinity,
    each: (n, cb) => { for (const e of all[n]) if (e.width >= 2 * r - 1e-9) cb(e.to, dist3(centroid[n], [e.at[0], centroid[n][1], e.at[1]])
      + dist3([e.at[0], centroid[e.to][1], e.at[1]], centroid[e.to]), e.width, e.at); },
    locate: (pos, tol) => {
      let best = -1; let bd = Infinity;
      for (let k = 0; k < P.length; k++) {
        const c = near2d(k, pos);
        if (c.d <= tol + 1e-9 && Math.abs(c.y - pos[1]) <= height && c.d < bd) { best = k; bd = c.d; }
      }
      return best;
    },
  };
}

/** The 2D (x, z) distance from q to triangle p, and the triangle's height there. */
function closest2d(q, p) {
  const [a, b, c] = p;
  const den = (b[2] - c[2]) * (a[0] - c[0]) + (c[0] - b[0]) * (a[2] - c[2]);
  if (Math.abs(den) > 1e-12) {
    const l1 = ((b[2] - c[2]) * (q[0] - c[0]) + (c[0] - b[0]) * (q[2] - c[2])) / den;
    const l2 = ((c[2] - a[2]) * (q[0] - c[0]) + (a[0] - c[0]) * (q[2] - c[2])) / den;
    const l3 = 1 - l1 - l2;
    if (l1 >= -1e-9 && l2 >= -1e-9 && l3 >= -1e-9) return { d: 0, y: l1 * a[1] + l2 * b[1] + l3 * c[1] };
  }
  let best = { d: Infinity, y: a[1] };
  for (const [u, v] of [[a, b], [b, c], [c, a]]) {
    const dx = v[0] - u[0]; const dz = v[2] - u[2]; const L2 = dx * dx + dz * dz;
    const t = L2 ? Math.max(0, Math.min(1, ((q[0] - u[0]) * dx + (q[2] - u[2]) * dz) / L2)) : 0;
    const d = Math.hypot(q[0] - (u[0] + dx * t), q[2] - (u[2] + dz * t));
    if (d < best.d) best = { d, y: u[1] + (v[1] - u[1]) * t };
  }
  return best;
}

/** Runs: counts separated by commas or spaces, alternating blocked and open, starting with blocked. */
export function decodeRuns(text, size) {
  const out = new Uint8Array(size);
  const counts = String(text).trim().split(/[\s,]+/).filter(Boolean).map(Number);
  if (counts.some((n) => !Number.isInteger(n) || n < 0)) throw new Error('grid.walkable is run lengths: whole numbers, blocked first');
  let i = 0;
  counts.forEach((n, k) => { if (k % 2) out.fill(1, i, i + n); i += n; });
  if (i !== size) throw new Error(`grid.walkable covers ${i} cells; cols x rows is ${size}`);
  return out;
}

function gridModel(g, r, capClear) {
  const cols = Number(g.cols); const rows = Number(g.rows); const cell = Number(g.cell);
  const whole = (v) => Number.isInteger(v) && v > 0;
  if (!(whole(cols) && whole(rows) && cell > 0)) throw new Error('grid needs cols, rows and cell');
  const o = Array.isArray(g.origin) ? g.origin.map(Number) : [0, 0, 0];
  const [ox, oy, oz] = o.length === 2 ? [o[0], 0, o[1]] : o;
  const open = decodeRuns(g.walkable, cols * rows);
  const K = Math.ceil(capClear / cell) + 1;
  const offs = [];
  for (let dj = -K; dj <= K; dj++) for (let di = -K; di <= K; di++) {
    offs.push({ di, dj, d: Math.hypot(Math.max(0, Math.abs(di) - 0.5), Math.max(0, Math.abs(dj) - 0.5)) * cell });
  }
  offs.sort((a, b) => a.d - b.d);
  const cap = K * cell;
  const clear = new Float64Array(cols * rows);
  for (let j = 0; j < rows; j++) for (let i = 0; i < cols; i++) {
    const n = j * cols + i;
    if (!open[n]) { clear[n] = -1; continue; }
    clear[n] = cap;
    for (const f of offs) {
      if (f.d >= cap) break;
      const x = i + f.di; const y = j + f.dj;
      if (x < 0 || y < 0 || x >= cols || y >= rows || !open[y * cols + x]) { clear[n] = f.d; break; }
    }
  }
  const stand = (n) => clear[n] >= r - 1e-9;
  const centre = (n) => [ox + ((n % cols) + 0.5) * cell, oy, oz + (Math.floor(n / cols) + 0.5) * cell];
  const width = (n) => 2 * clear[n] + cell;
  const at = (i, j) => (i >= 0 && j >= 0 && i < cols && j < rows ? j * cols + i : -1);
  return {
    kind: 'grid', n: cols * rows, r, cols, rows, cell, origin: [ox, oy, oz], clear, capWidth: 2 * cap + cell, cellSize: cell,
    pos: centre, area: () => cell * cell, standable: stand, startWidth: width,
    each: (n, cb) => {
      const i = n % cols; const j = Math.floor(n / cols);
      for (const [di, dj] of [[1, 0], [-1, 0], [0, 1], [0, -1], [1, 1], [1, -1], [-1, 1], [-1, -1]]) {
        const m = at(i + di, j + dj);
        if (m < 0 || !stand(m)) continue;
        if (di && dj && !(stand(at(i + di, j)) && stand(at(i, j + dj)))) continue;
        const c = centre(m);
        cb(m, (di && dj ? Math.SQRT2 : 1) * cell, width(m), [c[0], c[2]]);
      }
    },
    locate: (pos, tol) => {
      const i = Math.floor((pos[0] - ox) / cell); const j = Math.floor((pos[2] - oz) / cell);
      const here = at(i, j);
      if (here >= 0 && stand(here)) return here;
      const k = Math.ceil(tol / cell) + 1;
      let best = -1; let bd = Infinity;
      for (let y = j - k; y <= j + k; y++) for (let x = i - k; x <= i + k; x++) {
        const m = at(x, y);
        if (m < 0 || !stand(m)) continue;
        const c = centre(m); const d = Math.hypot(c[0] - pos[0], c[2] - pos[2]);
        if (d <= tol + 1e-9 && d < bd) { best = m; bd = d; }
      }
      return best;
    },
  };
}
