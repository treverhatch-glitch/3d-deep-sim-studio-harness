/**
 * harness/asset-thumb.mjs — thumbnails without a GPU. thumbFor(bytes, ext, { size }) -> PNG Buffer, or { why } when
 * there is nothing to see or the file can't be read.
 *   .glb  a software rasteriser with a depth buffer: three-quarter view, one light, base colour factors and vertex
 *         positions with node transforms; LOD0 only, no UCX_ collider; textures are not read
 *   .png  scaled to fit, on a checkered ground where it is see-through
 *   .wav  its waveform
 */
import { mul, nodeMatrix, readGltf } from './asset-gate.mjs';
import { decodePng, encodePng } from './png.mjs';
import { readWav } from './audio-wav.mjs';

const unit = (v) => { const l = Math.hypot(...v) || 1; return v.map((x) => x / l); };
const cross = (a, b) => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
const dot = (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const sub = (a, b) => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
const srgb = (c) => Math.round(255 * (c <= 0.0031308 ? c * 12.92 : 1.055 * Math.min(1, c) ** (1 / 2.4) - 0.055));

/** Towards the camera (front and +X side, from above), its right and up, and the light. */
const EYE = unit([1, 0.8, 1.3]);
const RIGHT = unit(cross([0, 1, 0], EYE));
const UP = cross(EYE, RIGHT);
const LIGHT = unit([0.3, 1, 0.7]);

const READERS = { 5121: ['readUInt8', 1], 5123: ['readUInt16LE', 2], 5125: ['readUInt32LE', 4], 5126: ['readFloatLE', 4] };

/** The numbers of one accessor as rows of `width`. */
function accessorRows(json, bin, index, width) {
  const a = json.accessors?.[index];
  const bv = json.bufferViews?.[a?.bufferView];
  const [read, bytes] = READERS[a?.componentType] || [];
  if (!bv || !bin || !read) throw new Error('its geometry is compressed or stored outside the file');
  const start = (bv.byteOffset || 0) + (a.byteOffset || 0);
  const stride = bv.byteStride || bytes * width;
  return Array.from({ length: a.count }, (_, i) => Array.from({ length: width }, (__, k) => bin[read](start + i * stride + k * bytes)));
}

const lodOf = (name) => { const m = /[_.\s-]lod[_-]?(\d+)$/i.exec(String(name || '')); return m ? Number(m[1]) : null; };

/** World-space triangles of what is drawn: [{ points: [a, b, c], color }]. */
function trianglesOf(json, bin) {
  const nodes = json.nodes || [];
  const out = [];
  const visit = (i, parent, depth) => {
    const node = nodes[i];
    if (!node || depth > 64) return;
    const m = parent ? mul(parent, nodeMatrix(node)) : nodeMatrix(node);
    const mesh = json.meshes?.[node.mesh];
    const hidden = [mesh?.name, node.name].some((x) => /^UCX_/i.test(x || '')) || (lodOf(mesh?.name) ?? lodOf(node.name) ?? 0) !== 0;
    for (const p of (!hidden && mesh?.primitives) || []) {
      if ((p.mode ?? 4) !== 4) continue;
      const points = accessorRows(json, bin, p.attributes?.POSITION, 3)
        .map((v) => [0, 1, 2].map((r) => m[r] * v[0] + m[4 + r] * v[1] + m[8 + r] * v[2] + m[12 + r]));
      const order = p.indices === undefined ? points.map((_, k) => k) : accessorRows(json, bin, p.indices, 1).map((r) => r[0]);
      const color = json.materials?.[p.material]?.pbrMetallicRoughness?.baseColorFactor || [0.8, 0.8, 0.8];
      for (let k = 0; k + 2 < order.length; k += 3) {
        const tri = [points[order[k]], points[order[k + 1]], points[order[k + 2]]];
        if (tri.every((v) => v?.every(Number.isFinite))) out.push({ points: tri, color });
      }
    }
    for (const child of node.children || []) visit(child, m, depth + 1);
  };
  const children = new Set(nodes.flatMap((n) => n.children || []));
  const roots = json.scenes?.[json.scene || 0]?.nodes || nodes.map((_, i) => i).filter((i) => !children.has(i));
  for (const i of roots) visit(i, null, 0);
  return out;
}

/** One flat-shaded triangle (screen x, y, depth) into the picture, nearest wins. */
function fill(out, depth, size, [a, b, c], rgb) {
  const area = (b[0] - a[0]) * (c[1] - a[1]) - (b[1] - a[1]) * (c[0] - a[0]);
  if (Math.abs(area) < 1e-9) return;
  const low = (k) => Math.max(0, Math.floor(Math.min(a[k], b[k], c[k])));
  const high = (k) => Math.min(size - 1, Math.ceil(Math.max(a[k], b[k], c[k])));
  for (let y = low(1); y <= high(1); y += 1) {
    for (let x = low(0); x <= high(0); x += 1) {
      const [px, py] = [x + 0.5, y + 0.5];
      const wa = ((b[0] - px) * (c[1] - py) - (b[1] - py) * (c[0] - px)) / area;
      const wb = ((c[0] - px) * (a[1] - py) - (c[1] - py) * (a[0] - px)) / area;
      const wc = 1 - wa - wb;
      if (wa < -1e-6 || wb < -1e-6 || wc < -1e-6) continue;
      const z = wa * a[2] + wb * b[2] + wc * c[2];
      const at = y * size + x;
      if (z <= depth[at]) continue;
      depth[at] = z;
      out.set([...rgb, 255], at * 4);
    }
  }
}

function meshThumb(bytes, size) {
  const { json, bin } = readGltf(bytes, '.glb');
  const triangles = trianglesOf(json, bin);
  if (!triangles.length) return { why: 'blank: there is no triangle to draw' };
  const flat = triangles.map((t) => t.points.map((p) => [dot(p, RIGHT), dot(p, UP), dot(p, EYE)]));
  const lo = [Infinity, Infinity];
  const hi = [-Infinity, -Infinity];
  for (const p of flat.flat()) for (let k = 0; k < 2; k += 1) { lo[k] = Math.min(lo[k], p[k]); hi[k] = Math.max(hi[k], p[k]); }
  const span = Math.max(hi[0] - lo[0], hi[1] - lo[1]);
  if (!(span > 0)) return { why: 'blank: the mesh has no size' };
  const scale = (size * 0.88) / span;
  const mid = [(lo[0] + hi[0]) / 2, (lo[1] + hi[1]) / 2];
  const rgba = new Uint8Array(size * size * 4);
  const depth = new Float64Array(size * size).fill(-Infinity);
  triangles.forEach((t, i) => {
    let n = unit(cross(sub(t.points[1], t.points[0]), sub(t.points[2], t.points[0])));
    if (dot(n, EYE) < 0) n = n.map((v) => -v);
    const light = 0.3 + 0.7 * Math.max(0, dot(n, LIGHT));
    const screen = flat[i].map(([x, y, z]) => [size / 2 + (x - mid[0]) * scale, size / 2 - (y - mid[1]) * scale, z]);
    fill(rgba, depth, size, screen, [0, 1, 2].map((k) => srgb(t.color[k] * light)));
  });
  if (!rgba.some((v, i) => i % 4 === 3 && v)) return { why: 'blank: nothing of the mesh covers a pixel' };
  return encodePng({ width: size, height: size, rgba });
}

function pictureThumb(bytes, size) {
  const { width, height, rgba } = decodePng(bytes);
  if (!rgba.some((v, i) => i % 4 === 3 && v)) return { why: 'blank: every pixel is see-through' };
  const scale = size / Math.max(width, height);
  const [w, h] = [Math.max(1, Math.round(width * scale)), Math.max(1, Math.round(height * scale))];
  const [x0, y0] = [Math.floor((size - w) / 2), Math.floor((size - h) / 2)];
  const out = new Uint8Array(size * size * 4);
  for (let y = 0; y < size; y += 1) {
    for (let x = 0; x < size; x += 1) {
      const ground = ((x >> 4) + (y >> 4)) % 2 ? 190 : 230;
      let px = [ground, ground, ground];
      if (x >= x0 && x < x0 + w && y >= y0 && y < y0 + h) {
        const sx = Math.min(width - 1, Math.floor(((x - x0) * width) / w));
        const sy = Math.min(height - 1, Math.floor(((y - y0) * height) / h));
        const at = (sy * width + sx) * 4;
        const a = rgba[at + 3] / 255;
        px = px.map((g, k) => Math.round(rgba[at + k] * a + g * (1 - a)));
      }
      out.set([...px, 255], (y * size + x) * 4);
    }
  }
  return encodePng({ width: size, height: size, rgba: out });
}

function soundThumb(bytes, size) {
  const { data, frames } = readWav(bytes);
  let peak = 0;
  for (const channel of data) for (const v of channel) peak = Math.max(peak, Math.abs(v));
  if (!frames || !(peak > 0.001)) return { why: 'blank: the sound is silent' };
  const rgba = new Uint8Array(size * size * 4);
  for (let i = 0; i < size * size; i += 1) rgba.set([32, 34, 44, 255], i * 4);
  const mid = (size - 1) / 2;
  for (let x = 0; x < size; x += 1) {
    let [lo, hi] = [0, 0];
    const from = Math.floor((x * frames) / size);
    const to = Math.min(frames, Math.max(from + 1, Math.floor(((x + 1) * frames) / size)));
    for (const channel of data) {
      for (let i = from; i < to; i += 1) { lo = Math.min(lo, channel[i]); hi = Math.max(hi, channel[i]); }
    }
    const top = Math.round(mid - (hi / peak) * mid * 0.9);
    const bottom = Math.round(mid - (lo / peak) * mid * 0.9);
    for (let y = top; y <= bottom; y += 1) rgba.set([232, 163, 61, 255], (y * size + x) * 4);
  }
  return encodePng({ width: size, height: size, rgba });
}

const DRAW = { '.glb': meshThumb, '.png': pictureThumb, '.wav': soundThumb };

export function thumbFor(bytes, ext, { size = 256 } = {}) {
  const draw = DRAW[String(ext || '').toLowerCase()];
  if (!draw) return { why: `no thumbnail for a ${ext || 'file with no extension'}: ${Object.keys(DRAW).join(', ')}` };
  const side = Math.round(Math.max(16, Math.min(1024, Number(size) || 256)));
  try { return draw(bytes, side); } catch (err) { return { why: `it can't be read: ${err.message}` }; }
}
