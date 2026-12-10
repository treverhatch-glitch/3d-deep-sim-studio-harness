/**
 * harness/walkable.mjs — the walkable gate's check, code and no model (docs/WORLD.md): can an agent of the given
 * radius walk from every spawn to every goal of a walk map (harness/walkable-graph.mjs reads it)? For each spawn and
 * goal: on walkable ground or not, reachable or not, the path's length and its narrowest gap; the walkable area no
 * spawn reaches (islands, a share of the area); and, against the map from before, goals lost, paths over the limit
 * longer, a narrowest gap that shrank under the limit, area lost. FAIL: a must goal no spawn reaches, a spawn or a
 * must goal off walkable ground. Everything else is a WARNING until studio/world.json walk.strict is true.
 */
import { buildModel, navPoints, dist3 } from './walkable-graph.mjs';

export const WALK_LIMITS = { longer: 1.5, minGap: null, areaLost: 0.1, islands: 0.2 };
const r2 = (x) => (Number.isFinite(x) ? Math.round(x * 100) / 100 : null);

/** The limits in use: studio/world.json walk.limits over the defaults; minGap defaults to 2.5 x radius. */
export function walkLimits(own, radius) {
  const out = { ...WALK_LIMITS };
  for (const k of Object.keys(out)) if (Number.isFinite(Number(own?.[k])) && own?.[k] !== null) out[k] = Number(own[k]);
  if (!Number.isFinite(out.minGap) || out.minGap === null) out.minGap = r2(2.5 * radius);
  return out;
}

function heapPush(h, d, n) {
  h.push([d, n]);
  for (let i = h.length - 1; i > 0;) { const p = (i - 1) >> 1; if (h[p][0] <= h[i][0]) break; [h[p], h[i]] = [h[i], h[p]]; i = p; }
}
function heapPop(h) {
  const top = h[0]; const last = h.pop();
  if (h.length) {
    h[0] = last;
    for (let i = 0; ;) {
      const a = 2 * i + 1; const b = a + 1; let m = i;
      if (a < h.length && h[a][0] < h[m][0]) m = a;
      if (b < h.length && h[b][0] < h[m][0]) m = b;
      if (m === i) break;
      [h[m], h[i]] = [h[i], h[m]]; i = m;
    }
  }
  return top;
}

/** Shortest paths from one node: { dist, prev, via } (via: the step's width and place). */
function search(model, from) {
  const dist = new Float64Array(model.n).fill(Infinity);
  const prev = new Int32Array(model.n).fill(-1);
  const via = new Array(model.n);
  dist[from] = 0;
  const h = [[0, from]];
  while (h.length) {
    const [d, n] = heapPop(h);
    if (d > dist[n]) continue;
    model.each(n, (m, cost, width, at) => {
      if (d + cost < dist[m] - 1e-12) { dist[m] = d + cost; prev[m] = n; via[m] = { width, at }; heapPush(h, dist[m], m); }
    });
  }
  return { dist, prev, via };
}

/** The node path to `to` and its narrowest step: { nodes, gap, gapAt }. */
function pathTo(model, s, from, to) {
  const nodes = [];
  for (let n = to; n >= 0; n = n === from ? -1 : s.prev[n]) nodes.unshift(n);
  let gap = model.startWidth(from); let gapAt = model.kind === 'grid' ? [model.pos(from)[0], model.pos(from)[2]] : null;
  for (const n of nodes.slice(1)) if (s.via[n].width < gap) { gap = s.via[n].width; gapAt = s.via[n].at; }
  return { nodes, gap: Number.isFinite(gap) ? gap : null, gapAt: Number.isFinite(gap) ? gapAt : null };
}

/** The whole check of one map for one radius: { model, points, pairs, islands, reachedArea, totalArea, searches }. */
export function analyse(nav, radius, { limits = WALK_LIMITS } = {}) {
  const pts = navPoints(nav);
  const capClear = Math.max(radius, (Number(limits.minGap) || 0) / 2) + 2 * (Number(nav.grid?.cell) || 0);
  const model = buildModel(nav, radius, { capClear });
  const snap = (p) => model.locate(p.pos, 2 * radius);
  const points = [...pts.spawns.map((p) => ({ ...p, kind: 'spawn' })), ...pts.goals.map((p) => ({ ...p, kind: 'goal' }))]
    .map((p) => ({ ...p, node: snap(p) })).map((p) => ({ ...p, on: p.node >= 0 }));
  const reached = new Uint8Array(model.n);
  const pairs = [];
  for (const sp of points.filter((p) => p.kind === 'spawn' && p.on)) {
    const s = search(model, sp.node);
    for (let n = 0; n < model.n; n++) if (s.dist[n] < Infinity) reached[n] = 1;
    for (const g of points.filter((p) => p.kind === 'goal')) {
      const ok = g.on && s.dist[g.node] < Infinity;
      const p = ok ? pathTo(model, s, sp.node, g.node) : null;
      const length = ok ? dist3(sp.pos, model.pos(sp.node)) + s.dist[g.node] + dist3(model.pos(g.node), g.pos) : null;
      pairs.push({ spawn: sp.name, goal: g.name, must: g.must, reachable: ok, length: r2(length), gap: r2(p?.gap ?? null),
        gapAt: p?.gapAt || null, gapCapped: Boolean(model.capWidth && p?.gap >= model.capWidth - 1e-9),
        path: p ? p.nodes.map((n) => model.pos(n)) : null });
    }
  }
  let total = 0; let got = 0;
  for (let n = 0; n < model.n; n++) if (model.standable(n)) { total += model.area(n); if (reached[n]) got += model.area(n); }
  const islands = { share: total ? Math.round(((total - got) / total) * 10000) / 10000 : 0, area: r2(total - got) };
  return { model, points, pairs, reached, islands, reachedArea: r2(got), totalArea: r2(total) };
}

/** Where a goal that cannot be reached is pinched: the narrowest step under 2 x radius on the way with no radius. */
export function pinchOf(nav, a, sp, goal) {
  const m0 = buildModel(nav, 0, { capClear: a.model.r + 2 * (Number(nav.grid?.cell) || 0) });
  const s0 = m0.locate(sp.pos, 2 * a.model.r); const g0 = m0.locate(goal.pos, 2 * a.model.r);
  if (s0 < 0 || g0 < 0) return null;
  const s = search(m0, s0);
  if (!(s.dist[g0] < Infinity)) return null;
  const p = pathTo(m0, s, s0, g0);
  return p.gap !== null && p.gap < 2 * a.model.r ? { gap: r2(p.gap), at: p.gapAt } : null;
}

/** Where an old path is cut now: the first point of it that is not on ground the spawn reaches now, or null. */
export function breakOf(now, oldPath) {
  for (const pos of oldPath || []) {
    const n = now.model.locate(pos, 0);
    if (n < 0 || !now.reached[n]) return [pos[0], pos[2]];
  }
  return null;
}

/** The findings: { failures, warnings, compare, marks }. `before` is analyse() of the map from before, or null. */
export function judge(nav, a, { before = null, limits, strict = false } = {}) {
  const fail = []; const warn = []; const marks = [];
  const R = a.model.r;
  for (const p of a.points.filter((x) => !x.on)) {
    const line = `${p.kind} ${p.name} at ${p.pos.join(', ')} is not on walkable ground (none within 2 x radius, ${r2(2 * R)} m)`;
    (p.kind === 'spawn' || p.must ? fail : warn).push(line);
    marks.push({ kind: 'off', at: [p.pos[0], p.pos[2]] });
  }
  for (const q of a.pairs) {
    if (q.reachable) { if (q.must && q.gapAt) marks.push({ kind: 'gap', at: q.gapAt, gap: q.gap }); continue; }
    const g = a.points.find((x) => x.kind === 'goal' && x.name === q.goal);
    if (!g.on) continue;
    const sp = a.points.find((x) => x.kind === 'spawn' && x.name === q.spawn);
    const pinch = pinchOf(nav, a, sp, g);
    const why = pinch ? `: the narrowest gap on the way is ${pinch.gap} m, under ${r2(2 * R)} m (2 x radius ${R})`
      : ': no walkable way at all';
    (q.must ? fail : warn).push(`${q.must ? 'must goal' : 'goal'} ${q.goal} cannot be reached from spawn ${q.spawn}${why}`);
    if (pinch) marks.push({ kind: 'pinch', at: pinch.at, gap: pinch.gap });
  }
  const pct = (x) => Math.round(x * 1000) / 10;
  if (a.islands.share > limits.islands) warn.push(`islands: ${pct(a.islands.share)} % of the walkable area (${a.islands.area} m2)`
    + ` is reached from no spawn, over walk.limits.islands ${limits.islands}`);
  const compare = before ? compareMaps(a, before, limits, warn, marks) : null;
  return { failures: strict ? [...fail, ...warn] : fail, warnings: strict ? [] : warn, compare, marks };
}

function compareMaps(a, b, limits, warn, marks) {
  const out = { lost: [], longer: [], narrower: [], areaLost: 0 };
  const key = (q) => `${q.spawn}>${q.goal}`;
  const was = new Map(b.pairs.map((q) => [key(q), q]));
  for (const q of a.pairs) {
    const o = was.get(key(q));
    if (!o?.reachable) continue;
    if (!q.reachable) {
      out.lost.push(q.goal);
      const at = breakOf(a, o.path);
      if (at) marks.push({ kind: 'break', at });
      if (!q.must) warn.push(`goal ${q.goal} was reachable from ${q.spawn} before and is not now`);
      continue;
    }
    if (o.length > 0 && q.length > limits.longer * o.length) {
      out.longer.push(q.goal);
      warn.push(`the path ${q.spawn} to ${q.goal} is ${r2(q.length / o.length)}x longer (${o.length} m to ${q.length} m),`
        + ` over walk.limits.longer ${limits.longer}`);
    }
    if (q.gap !== null && q.gap < limits.minGap && (o.gap === null || o.gap >= limits.minGap)) {
      out.narrower.push(q.goal);
      warn.push(`the narrowest gap ${q.spawn} to ${q.goal} shrank from ${o.gap === null ? 'open' : `${o.gap} m`} to ${q.gap} m,`
        + ` under walk.limits.minGap ${limits.minGap} m`);
    }
  }
  out.lost = [...new Set(out.lost)];
  out.areaLost = b.reachedArea > 0 ? Math.max(0, Math.round(((b.reachedArea - a.reachedArea) / b.reachedArea) * 10000) / 10000) : 0;
  const pct = Math.round(out.areaLost * 1000) / 10;
  if (out.areaLost > limits.areaLost) warn.push(`${pct} % of the reached area is gone (${b.reachedArea} m2 to`
    + ` ${a.reachedArea} m2), over walk.limits.areaLost ${limits.areaLost}`);
  return out;
}
