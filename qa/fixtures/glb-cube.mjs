/**
 * qa/fixtures/glb-cube.mjs — a small binary glTF and a preview picture for the asset checks (qa/units/joined-assets.mjs): a 1 m cube with
 * its LOD1 and collider meshes, built here so no binary file sits in the repo. A stand-in, never a real model.
 */
import { encodePng } from '../../harness/png.mjs';

const box = () => Array.from({ length: 8 }, (_, k) => [k & 1 ? 0.5 : -0.5, k & 2 ? 1 : 0, k & 4 ? 0.5 : -0.5]);

/** A binary glTF with the model, `<id>_LOD1` and `UCX_<id>` meshes (12 triangles each). */
export function cubeGlb(id) {
  const chunks = [];
  const bufferViews = [];
  const accessors = [];
  const meshes = [];
  const nodes = [];
  let off = 0;
  const push = (buf) => {
    const pad = (4 - (buf.length % 4)) % 4;
    bufferViews.push({ buffer: 0, byteOffset: off, byteLength: buf.length });
    chunks.push(buf, Buffer.alloc(pad));
    off += buf.length + pad;
    return bufferViews.length - 1;
  };
  for (const name of [id, `${id}_LOD1`, `UCX_${id}`]) {
    const verts = box();
    const pos = Buffer.alloc(verts.length * 12);
    verts.forEach((v, i) => v.forEach((c, k) => pos.writeFloatLE(c, i * 12 + k * 4)));
    accessors.push({ bufferView: push(pos), componentType: 5126, count: 8, type: 'VEC3', min: [-0.5, 0, -0.5], max: [0.5, 1, 0.5] });
    const idx = Buffer.alloc(36 * 4);
    for (let i = 0; i < 36; i++) idx.writeUInt32LE(i % 8, i * 4);
    accessors.push({ bufferView: push(idx), componentType: 5125, count: 36, type: 'SCALAR' });
    meshes.push({ name, primitives: [{ attributes: { POSITION: accessors.length - 2 }, indices: accessors.length - 1, material: 0 }] });
    nodes.push({ name, mesh: meshes.length - 1 });
  }
  const json = {
    asset: { version: '2.0' },
    scene: 0,
    scenes: [{ nodes: nodes.map((_, i) => i) }],
    nodes,
    meshes,
    accessors,
    bufferViews,
    materials: [{ name: 'm' }],
    buffers: [{ byteLength: off }],
  };
  const js = Buffer.from(JSON.stringify(json));
  const jsPad = Buffer.concat([js, Buffer.alloc((4 - (js.length % 4)) % 4, 0x20)]);
  const bin = Buffer.concat(chunks);
  const head = Buffer.alloc(12);
  head.write('glTF', 0, 'latin1');
  head.writeUInt32LE(2, 4);
  head.writeUInt32LE(12 + 8 + jsPad.length + 8 + bin.length, 8);
  const ch = (type, data) => {
    const h = Buffer.alloc(8);
    h.writeUInt32LE(data.length, 0);
    h.writeUInt32LE(type, 4);
    return Buffer.concat([h, data]);
  };
  return Buffer.concat([head, ch(0x4e4f534a, jsPad), ch(0x004e4942, bin)]);
}

/** A 512 px preview: a grey block on a dark ground (so the picture checks see a model). */
export function previewPng() {
  const size = 512;
  const rgba = Buffer.alloc(size * size * 4);
  for (let i = 0; i < size * size; i++) {
    rgba[i * 4] = 30;
    rgba[i * 4 + 1] = 32;
    rgba[i * 4 + 2] = 36;
    rgba[i * 4 + 3] = 255;
  }
  for (let y = 120; y < 400; y++)
    for (let x = 150; x < 360; x++) {
      const i = (y * size + x) * 4;
      rgba[i] = rgba[i + 1] = rgba[i + 2] = 180;
    }
  return encodePng({ width: size, height: size, rgba });
}

/** The asset spec of a 1 m cube. */
export const cubeSpec = (id) => ({
  id,
  category: 'prop',
  style: 'default',
  dimsMeters: { width: 1, height: 1, length: 1, tolerancePct: 5 },
  pivot: 'bottom_center_y0',
  forwardAxis: '+Z',
  upAxis: '+Y',
  budgets: { lod0MaxTris: 500, lod1MaxTris: 200, maxTexSize: 1024, maxMaterials: 2 },
  sockets: {},
  collider: 'convex_hull_UCX',
});
