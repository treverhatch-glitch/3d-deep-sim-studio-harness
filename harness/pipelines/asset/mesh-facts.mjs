/**
 * harness/pipelines/asset/mesh-facts.mjs — the size of a model that is not glTF, read without a DCC tool or an engine:
 * binary FBX (7.x and 6.x node records) and OBJ. Any other format throws: a model that cannot be measured has no verdict.
 *   meshFacts(buf, ext) -> { lods: { n: triangles }, materials, joints, shader }
 */
import zlib from 'node:zlib';

const MAGIC = 'Kaydara FBX Binary  ';
const ARRAY_ITEM = Object.freeze({ f: 4, d: 8, i: 4, l: 8, b: 1 });
const PLAIN = Object.freeze({ Y: 2, C: 1, I: 4, F: 4, D: 8, L: 8 });
/** The only nodes that are walked into, and the only array that is unpacked: the rest of a file is animation and pictures. */
const OPEN = new Set(['Objects', 'Connections', 'Geometry', 'Model', 'Material', 'Deformer']);
const LOD = /_LOD(\d+)$/i;

/** One property at o: { value, next }. An array that is not wanted is skipped. */
function property(buf, o, wantArray) {
  const type = String.fromCharCode(buf[o]);
  const at = o + 1;
  if (type === 'S' || type === 'R') {
    const n = buf.readUInt32LE(at);
    return { value: type === 'S' ? buf.toString('utf8', at + 4, at + 4 + n) : null, next: at + 4 + n };
  }
  if (ARRAY_ITEM[type]) {
    const [n, packed, bytes] = [buf.readUInt32LE(at), buf.readUInt32LE(at + 4), buf.readUInt32LE(at + 8)];
    const next = at + 12 + (packed ? bytes : n * ARRAY_ITEM[type]);
    if (!wantArray || type !== 'i') return { value: null, next };
    const raw = buf.subarray(at + 12, next);
    return { value: { n, data: packed ? zlib.inflateSync(raw) : raw }, next };
  }
  if (!PLAIN[type]) throw new Error(`unknown FBX property type "${type}"`);
  return { value: type === 'L' ? String(buf.readBigInt64LE(at)) : null, next: at + PLAIN[type] };
}

/** The records from o to end: calls visit(name, props, parent). wide: 64-bit offsets (version 7500 and later). */
function records(buf, o, end, wide, parent, visit) {
  const word = (at) => (wide ? Number(buf.readBigUInt64LE(at)) : buf.readUInt32LE(at));
  const w = wide ? 8 : 4;
  let at = o;
  while (at + 3 * w + 1 <= end) {
    const next = word(at);
    if (!next) return;
    if (next <= at || next > buf.length) throw new Error('an FBX record points outside the file');
    const count = word(at + w);
    const nameAt = at + 3 * w + 1;
    const name = buf.toString('latin1', nameAt, nameAt + buf[nameAt - 1]);
    let p = nameAt + buf[nameAt - 1];
    const props = [];
    if (OPEN.has(name) || name === 'PolygonVertexIndex' || name === 'C') {
      for (let i = 0; i < count; i += 1) { const v = property(buf, p, name === 'PolygonVertexIndex'); props.push(v.value); p = v.next; }
      visit(name, props, parent);
      if (OPEN.has(name) && p < next) records(buf, p, next, wide, { name, id: props[0] }, visit);
    }
    at = next;
  }
}

/** Triangles of a polygon list: the last corner of each polygon is stored as its bitwise complement. */
function trianglesOf({ n, data }) {
  if (data.length < n * 4) throw new Error('an FBX polygon list is cut short');
  let tris = 0;
  let corners = 0;
  for (let i = 0; i < n; i += 1) {
    corners += 1;
    if (data.readInt32LE(i * 4) < 0) { tris += Math.max(0, corners - 2); corners = 0; }
  }
  return tris;
}

function fbxFacts(buf) {
  if (!buf.toString('latin1', 0, 20).startsWith(MAGIC)) throw new Error('not a binary FBX: export it again as binary');
  const geometry = new Map();
  const objects = new Map();
  const links = [];
  records(buf, 27, buf.length, buf.readUInt32LE(23) >= 7500, null, (name, props, parent) => {
    if (name === 'PolygonVertexIndex' && parent?.name === 'Geometry') {
      if (!props[0]) throw new Error('an FBX polygon list is not an array of integers');
      geometry.set(parent.id, trianglesOf(props[0]));
    } else if (name === 'C') links.push([props[1], props[2]]);
    else if (parent?.name === 'Objects') objects.set(props[0], { kind: name, name: String(props[1] || '').split('\0')[0], sub: props[2] });
  });
  const is = (id, kind, sub) => objects.get(id)?.kind === kind && (!sub || objects.get(id).sub === sub);
  const lods = {};
  for (const [id, tris] of geometry) {
    const model = links.find(([child, up]) => child === id && is(up, 'Model'))?.[1];
    const lod = Number((LOD.exec(objects.get(model)?.name || '') || LOD.exec(objects.get(id)?.name || '') || [0, 0])[1]);
    lods[lod] = (lods[lod] || 0) + tris;
  }
  if (!geometry.size) throw new Error('no polygon list was found in it');
  const linked = (kind, ...to) => new Set(links.filter(([child, up]) => is(child, kind) && is(up, ...to)).map(([child]) => child)).size;
  return { lods, materials: linked('Material', 'Model'), joints: linked('Model', 'Deformer', 'Cluster'), shader: false };
}

function objFacts(buf) {
  let tris = 0;
  const materials = new Set();
  for (const line of buf.toString('latin1').split('\n')) {
    if (/^f\s/.test(line)) tris += Math.max(0, line.trim().split(/\s+/).length - 3);
    else if (/^usemtl\s/.test(line)) materials.add(line.trim());
  }
  if (!tris) throw new Error('no face was found in it');
  return { lods: { 0: tris }, materials: Math.max(1, materials.size), joints: 0, shader: false };
}

export function meshFacts(buf, ext) {
  if (ext === '.fbx') return fbxFacts(buf);
  if (ext === '.obj') return objFacts(buf);
  throw new Error(`a ${ext} is a source file: ship a .glb or .fbx`);
}
