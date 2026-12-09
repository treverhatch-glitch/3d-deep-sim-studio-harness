/**
 * harness/asset-shape.mjs — the asset gate's kill switches on a model's geometry, read from the GLB's own JSON and
 * buffers (pure Node, no model cost). On every GLB: no non-finite vertex position or bound. With the asset's spec
 * (<name>.asset-spec.json next to the model, written by `npm run asset -- spec`): each side inside dimsMeters ±
 * tolerancePct, the up and forward axes, the pivot at the bottom centre, triangles per LOD, LODs present, texture size,
 * material count, every socket, the UCX_ collider and the clearance box. A failure is { check, why }; the gate adds
 * its fix line (gate-fix.mjs ASSET_FIXES). geometryReport() is also the failure bundle's numbers (asset-factory.mjs).
 */
import fs from 'node:fs';
import path from 'node:path';
import { readGltf, gltfInfo, nodeMatrix, mul } from './asset-gate.mjs';
import { readJson } from './fsafe.mjs';

const r3 = (x) => Math.round(x * 1000) / 1000;
const SIDES = ['width', 'height', 'length'];
const isCollider = (name) => /^UCX_/i.test(String(name || ''));

/** The spec next to a model (<stem>.asset-spec.json), or null. */
export const specFor = (abs) => readJson(`${abs.slice(0, -path.extname(abs).length)}.asset-spec.json`) || null;

/** Vertex positions of every POSITION accessor, once each: { count, nonFinite }. */
function positionScan(json, bin, readUri) {
  let count = 0;
  let nonFinite = 0;
  const seen = new Set();
  for (const m of json.meshes || []) {
    for (const p of m.primitives || []) {
      const ai = p.attributes?.POSITION;
      if (ai === undefined || seen.has(ai)) continue;
      seen.add(ai);
      const a = json.accessors?.[ai];
      const bv = json.bufferViews?.[a?.bufferView];
      if (!a || !bv || a.componentType !== 5126) continue;
      const buf = bv.buffer === 0 && bin ? bin : readUri?.(json.buffers?.[bv.buffer]?.uri);
      if (!buf) continue;
      const stride = bv.byteStride || 12;
      const start = (bv.byteOffset || 0) + (a.byteOffset || 0);
      for (let i = 0; i < a.count; i++) {
        const o = start + i * stride;
        if (o + 12 > buf.length) break;
        count++;
        if (![0, 4, 8].every((k) => Number.isFinite(buf.readFloatLE(o + k)))) nonFinite++;
      }
    }
  }
  return { count, nonFinite };
}

/** Each node's world position (translation of its world matrix), by name. */
function nodePositions(json) {
  const nodes = json.nodes || [];
  const parent = new Map();
  nodes.forEach((n, i) => (n.children || []).forEach((c) => parent.set(c, i)));
  const world = (i, depth = 0) => (parent.has(i) && depth < 64
    ? mul(world(parent.get(i), depth + 1), nodeMatrix(nodes[i])) : nodeMatrix(nodes[i]));
  const out = {};
  nodes.forEach((n, i) => { if (n.name) { const m = world(i); out[n.name] = [r3(m[12]), r3(m[13]), r3(m[14])]; } });
  return out;
}

/**
 * The numbers a next round reads: { dims, minY, maxY, centreX, centreZ, nonFinite, nonFiniteBounds, lods, collider,
 * materials, maxTexPx, sockets, missingSockets, vertices }. glTF is Y-up: width x, height y, length z.
 */
export function geometryReport(buf, ext, { spec = null, readUri = null } = {}) {
  const { json, bin } = readGltf(buf, ext);
  const info = gltfInfo(buf, ext, { readUri });
  const scan = positionScan(json, bin, readUri);
  const bb = info.bbox;
  const badBound = (a) => a.type === 'VEC3' && [...(a.min || []), ...(a.max || [])].some((v) => !Number.isFinite(v));
  const nonFiniteBounds = (json.accessors || []).filter(badBound).length;
  const lods = {};
  let collider = null;
  for (const m of info.meshes) {
    if (isCollider(m.name)) collider = { name: m.name, triangles: (collider?.triangles || 0) + m.triangles };
    else lods[m.lod] = (lods[m.lod] || 0) + m.triangles;
  }
  const sockets = nodePositions(json);
  const want = Object.keys(spec?.sockets || {});
  return {
    dims: bb ? { width: r3(bb.size[0]), height: r3(bb.size[1]), length: r3(bb.size[2]) } : null,
    minY: bb ? r3(bb.min[1]) : null, maxY: bb ? r3(bb.max[1]) : null,
    centreX: bb ? r3((bb.min[0] + bb.max[0]) / 2) : null, centreZ: bb ? r3((bb.min[2] + bb.max[2]) / 2) : null,
    vertices: scan.count, nonFinite: scan.nonFinite, nonFiniteBounds,
    lods, collider, materials: (json.materials || []).length,
    maxTexPx: Math.max(0, ...info.images.map((im) => Math.max(im.w, im.h))),
    sockets: Object.fromEntries(want.filter((s) => sockets[s]).map((s) => [s, sockets[s]])),
    missingSockets: want.filter((s) => !sockets[s]),
  };
}

/** The axis failures, judged from the three sides (a Z-up mesh has its height along z; a turned one swaps x and z). */
function axisFailures(d, want, tol) {
  if (SIDES.some((s) => !want[s]) || !d) return [];
  const near = (got, exp) => Math.abs(got - exp) <= exp * tol + 1e-6;
  const out = [];
  if (!near(d.height, want.height) && near(d.length, want.height)) {
    const why = `up axis: the spec's height (${want.height} m) lies along z (length ${d.length} m): a Z-up export; the spec says +Y up`;
    out.push({ check: 'axis', why });
  } else if (want.width !== want.length && near(d.width, want.length) && near(d.length, want.width) && !near(d.width, want.width)) {
    const why = `forward axis: width and length are swapped (x ${d.width} m, z ${d.length} m): turned 90 degrees; the spec says +Z forward`;
    out.push({ check: 'axis', why });
  }
  return out;
}

/** The kill-switch failures for one report against its spec (null spec: the non-finite checks only). */
export function shapeFailures(rep, spec) {
  const out = [];
  if (rep.nonFinite || rep.nonFiniteBounds) {
    const bounds = rep.nonFiniteBounds ? `, and ${rep.nonFiniteBounds} bound(s)` : '';
    out.push({ check: 'nonfinite', why: `${rep.nonFinite} of ${rep.vertices} vertex position(s) are NaN or infinite${bounds}` });
  }
  if (!spec || typeof spec !== 'object') return out;
  const dm = spec.dimsMeters || {};
  const tol = (Number(dm.tolerancePct) >= 0 ? Number(dm.tolerancePct) : 5) / 100;
  const want = Object.fromEntries(SIDES.map((s) => [s, Number(dm[s]) > 0 ? Number(dm[s]) : null]));
  const d = rep.dims;
  if (d) {
    for (const s of SIDES) {
      if (!want[s] || Math.abs(d[s] - want[s]) <= want[s] * tol + 1e-6) continue;
      out.push({ check: 'dims', why: `${s} ${d[s]} m, spec ${want[s]} m +/- ${r3(tol * 100)} %` });
    }
    out.push(...axisFailures(d, want, tol));
    if ((spec.pivot || 'bottom_center_y0') === 'bottom_center_y0') {
      const ty = Math.max(0.001, tol * (want.height || d.height));
      const tx = Math.max(0.001, tol * (want.width || d.width));
      const tz = Math.max(0.001, tol * (want.length || d.length));
      const off = [];
      if (Math.abs(rep.minY) > ty) off.push(`lowest point at y = ${rep.minY} m (spec 0 +/- ${r3(ty)} m)`);
      if (Math.abs(rep.centreX) > tx || Math.abs(rep.centreZ) > tz) off.push(`centre at x ${rep.centreX}, z ${rep.centreZ} m (spec 0)`);
      if (off.length) out.push({ check: 'pivot', why: `not at the bottom centre: ${off.join('; ')}` });
    }
    const box = spec.clearanceBoxMeters;
    if (box && typeof box === 'object') {
      const over = SIDES.filter((s) => Number(box[s]) > 0 && d[s] > Number(box[s]) + 1e-6);
      const why = `outside its clearance box: ${over.map((s) => `${s} ${d[s]} m > ${box[s]} m`).join(', ')}`;
      if (over.length) out.push({ check: 'clearance', why });
    }
  }
  const b = spec.budgets || {};
  for (const n of [0, 1, 2]) {
    const max = Number(b[`lod${n}MaxTris`]);
    if (!(max > 0)) continue;
    if (rep.lods[n] === undefined) out.push({ check: 'lods', why: `no LOD${n} mesh (spec lod${n}MaxTris ${max}; name it <id>_LOD${n})` });
    else if (rep.lods[n] > max) out.push({ check: 'lods', why: `LOD${n} has ${rep.lods[n]} triangles, over spec lod${n}MaxTris ${max}` });
  }
  const over = (cap, got) => Number(cap) > 0 && got > Number(cap);
  const tex = `a texture is ${rep.maxTexPx} px, over spec maxTexSize ${b.maxTexSize}`;
  if (over(b.maxTexSize, rep.maxTexPx)) out.push({ check: 'texture', why: tex });
  const mats = `${rep.materials} materials, over spec maxMaterials ${b.maxMaterials}`;
  if (over(b.maxMaterials, rep.materials)) out.push({ check: 'materials', why: mats });
  const miss = rep.missingSockets;
  if (miss.length) out.push({ check: 'sockets', why: `missing socket(s): ${miss.join(', ')} (named empties the spec lists)` });
  for (const [s, at] of Object.entries(spec.sockets || {})) {
    const got = rep.sockets[s];
    const reach = tol * Math.max(...Object.values(want).filter(Boolean), 0.01);
    if (!got || !Array.isArray(at) || at.every((v, k) => Math.abs(Number(v) - got[k]) <= reach + 1e-6)) continue;
    out.push({ check: 'sockets', why: `socket ${s} is at ${got.join(', ')} m, spec ${at.join(', ')} m +/- ${r3(reach)} m` });
  }
  if (spec.collider !== 'convex_hull_UCX' || rep.collider?.triangles > 0) return out;
  out.push({ check: 'collider', why: `no UCX_${spec.id || '<id>'} collider mesh (the spec asks for convex_hull_UCX)` });
  return out;
}

/** The gate's call: the kill switches for one model file (abs path). A file that can't be read is the gate's. */
export function assetKills(abs, ext) {
  try {
    const spec = specFor(abs);
    const readUri = (u) => {
      try { return fs.readFileSync(path.join(path.dirname(abs), decodeURIComponent(u))); } catch { return null; }
    };
    return shapeFailures(geometryReport(fs.readFileSync(abs), ext, { spec, readUri }), spec);
  } catch { return []; }
}
