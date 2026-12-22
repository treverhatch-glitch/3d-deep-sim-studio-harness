/**
 * harness/glb-write.mjs — a GLB writer for block-out meshes (harness/generators.mjs, the free "blockout" provider).
 *   writeGlb({ meshes: [{ name, triangles: [[a, b, c]] }], material }) -> Buffer   flat normals and planar UVs are made here
 *   blockoutMeshes(name, shape, { width, height, length }) -> the LOD0..2 meshes and the UCX_ box, bottom centre at 0,0,0
 * Metres, Y up, +Z forward; triangles are counter-clockwise seen from outside. One material for every mesh.
 */

export const SHAPES = ['box', 'cylinder', 'stack'];

/** A rounded rectangle in x,z, shrunk by `inset`: corner radius r, c segments a corner (0: four sharp corners). */
function boxRing(hw, hl, r, c, inset) {
  if (!c) return [[hw, hl], [-hw, hl], [-hw, -hl], [hw, -hl]].map(([x, z]) => [x - Math.sign(x) * inset, z - Math.sign(z) * inset]);
  const out = [];
  const corners = [[1, 1], [-1, 1], [-1, -1], [1, -1]];
  corners.forEach(([sx, sz], q) => {
    for (let i = 0; i <= c; i += 1) {
      const a = ((q + i / c) * Math.PI) / 2;
      out.push([sx * (hw - inset - r) + r * Math.cos(a), sz * (hl - inset - r) + r * Math.sin(a)]);
    }
  });
  return out;
}

/** An ellipse in x,z, shrunk by `inset`. n is a multiple of 4, so both full widths are reached. */
const roundRing = (hw, hl, n, inset) => Array.from({ length: n }, (_, i) => {
  const a = (i / n) * Math.PI * 2;
  return [(hw - inset) * Math.cos(a), (hl - inset) * Math.sin(a)];
});

/** The rings of a solid from y0 to y1 with a quarter-round bevel b of k steps at both ends: [{ y, points }]. */
function profile(ringAt, y0, y1, b, k) {
  if (!k) return [y0, y1].map((y) => ({ y, points: ringAt(0) }));
  const low = Array.from({ length: k + 1 }, (_, i) => {
    const a = (i / k) * (Math.PI / 2);
    return { rise: b * (1 - Math.cos(a)), inset: b * (1 - Math.sin(a)) };
  });
  return [...low.map((s) => ({ y: y0 + s.rise, points: ringAt(s.inset) })),
    ...[...low].reverse().map((s) => ({ y: y1 - s.rise, points: ringAt(s.inset) }))];
}

/** The triangles of a closed solid through the rings: the sides and both caps. */
function loft(rings) {
  const at = (ring, i) => { const [x, z] = ring.points[i % ring.points.length]; return [x, ring.y, z]; };
  const out = [];
  const n = rings[0].points.length;
  for (let k = 0; k + 1 < rings.length; k += 1) {
    const [lo, hi] = [rings[k], rings[k + 1]];
    for (let i = 0; i < n; i += 1) {
      out.push([at(lo, i), at(hi, i), at(hi, i + 1)], [at(lo, i), at(hi, i + 1), at(lo, i + 1)]);
    }
  }
  const [first, last] = [rings[0], rings[rings.length - 1]];
  for (let i = 1; i + 1 < n; i += 1) {
    out.push([at(first, 0), at(first, i), at(first, i + 1)], [at(last, 0), at(last, i + 1), at(last, i)]);
  }
  return out;
}

/** Per level of detail: corner segments, round segments and bevel steps. */
const DETAIL = [{ corner: 3, round: 24, bevel: 3 }, { corner: 1, round: 12, bevel: 1 }, { corner: 0, round: 8, bevel: 0 }];

/** One level of one shape. A stack is a full-size base with a smaller block on it. */
function solid(shape, { width, height, length }, level) {
  const d = DETAIL[level];
  const part = (w, l, y0, y1) => {
    const b = 0.08 * Math.min(w, l, y1 - y0);
    const ringAt = shape === 'cylinder' ? (inset) => roundRing(w / 2, l / 2, d.round, inset)
      : (inset) => boxRing(w / 2, l / 2, b, d.corner, inset);
    return loft(profile(ringAt, y0, y1, b, d.bevel));
  };
  if (shape !== 'stack') return part(width, length, 0, height);
  return [...part(width, length, 0, height * 0.6), ...part(width * 0.6, length * 0.6, height * 0.6, height)];
}

/** LOD0, LOD1, LOD2 and the collider (the whole box, convex) of one block-out. */
export function blockoutMeshes(name, shape, size) {
  const lods = [0, 1, 2].map((n) => ({ name: `${name}_LOD${n}`, triangles: solid(shape, size, n) }));
  const hw = size.width / 2;
  const hl = size.length / 2;
  const box = loft(profile(() => boxRing(hw, hl, 0, 0, 0), 0, size.height, 0, 0));
  return [...lods, { name: `UCX_${name}`, triangles: box }];
}

const sub = (a, b) => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
function normalOf([a, b, c]) {
  const [u, v] = [sub(b, a), sub(c, a)];
  const n = [u[1] * v[2] - u[2] * v[1], u[2] * v[0] - u[0] * v[2], u[0] * v[1] - u[1] * v[0]];
  const len = Math.hypot(...n);
  return len > 1e-12 ? n.map((x) => x / len) : null;
}

/** Flat arrays of one mesh; a triangle with no area is left out. */
function attributesOf(triangles) {
  const all = triangles.flat();
  const min = [0, 1, 2].map((k) => all.reduce((m, p) => Math.min(m, p[k]), Infinity));
  const span = Math.max(...[0, 1, 2].map((k) => all.reduce((m, p) => Math.max(m, p[k]), -Infinity) - min[k])) || 1;
  const out = { POSITION: [], NORMAL: [], TEXCOORD_0: [] };
  for (const tri of triangles) {
    const n = normalOf(tri);
    if (!n) continue;
    const [ax, ay, az] = n.map(Math.abs);
    const [i, j] = ay >= ax && ay >= az ? [0, 2] : ax >= az ? [2, 1] : [0, 1];
    for (const p of tri) {
      out.POSITION.push(...p);
      out.NORMAL.push(...n);
      out.TEXCOORD_0.push((p[i] - min[i]) / span, (p[j] - min[j]) / span);
    }
  }
  return out;
}

const pad = (buf, fill) => (buf.length % 4 ? Buffer.concat([buf, Buffer.alloc(4 - (buf.length % 4), fill)]) : buf);
function chunk(type, data) {
  const head = Buffer.alloc(8);
  head.writeUInt32LE(data.length, 0);
  head.writeUInt32LE(type, 4);
  return Buffer.concat([head, data]);
}

/** material: { name, color: [r, g, b] (linear 0..1), metallic, roughness }. */
export function writeGlb({ meshes, material }) {
  const { name = 'blockout', color = [0.5, 0.5, 0.5], metallic = 0, roughness = 0.85 } = material || {};
  const json = { asset: { version: '2.0', generator: 'studio blockout' }, scene: 0,
    scenes: [{ nodes: meshes.map((_, i) => i) }], nodes: meshes.map((m, i) => ({ name: m.name, mesh: i })), meshes: [],
    materials: [{ name, pbrMetallicRoughness: { baseColorFactor: [...color, 1], metallicFactor: metallic, roughnessFactor: roughness } }],
    accessors: [], bufferViews: [], buffers: [] };
  const parts = [];
  let offset = 0;
  const accessor = (values, size) => {
    const data = Buffer.alloc(values.length * 4);
    values.forEach((v, i) => data.writeFloatLE(v, i * 4));
    json.bufferViews.push({ buffer: 0, byteOffset: offset, byteLength: data.length, target: 34962 });
    const a = { bufferView: json.bufferViews.length - 1, componentType: 5126, count: values.length / size, type: `VEC${size}` };
    if (size === 3) {
      const stored = Array.from({ length: values.length }, (_, i) => data.readFloatLE(i * 4));
      const side = (k, pick, from) => stored.reduce((m, v, i) => (i % 3 === k ? pick(m, v) : m), from);
      a.min = [0, 1, 2].map((k) => side(k, Math.min, Infinity));
      a.max = [0, 1, 2].map((k) => side(k, Math.max, -Infinity));
    }
    parts.push(data);
    offset += data.length;
    return json.accessors.push(a) - 1;
  };
  for (const m of meshes) {
    const at = attributesOf(m.triangles);
    const attributes = { POSITION: accessor(at.POSITION, 3), NORMAL: accessor(at.NORMAL, 3), TEXCOORD_0: accessor(at.TEXCOORD_0, 2) };
    json.meshes.push({ name: m.name, primitives: [{ attributes, material: 0, mode: 4 }] });
  }
  json.buffers.push({ byteLength: offset });
  const body = Buffer.concat([chunk(0x4e4f534a, pad(Buffer.from(JSON.stringify(json)), 0x20)),
    chunk(0x004e4942, pad(Buffer.concat(parts), 0))]);
  const head = Buffer.alloc(12);
  head.write('glTF', 0, 'latin1');
  head.writeUInt32LE(2, 4);
  head.writeUInt32LE(12 + body.length, 8);
  return Buffer.concat([head, body]);
}
