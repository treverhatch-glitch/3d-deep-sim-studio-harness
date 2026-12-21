/**
 * harness/asset-intake.mjs — PR-11 (NGS-6) mesh/rig/polycount/texture/WAV intake validation & Day-1 plumbing copy.
 * Reuses harness/asset-gate.mjs (readGltf, imageSize, assetConfig, lodBudget) and harness/asset-budgets.mjs
 * (assetBudgets) without duplicating existing checks. Honors explicit waivers in studio/assets/waivers.json.
 */
import fs from 'node:fs';
import path from 'node:path';
import { assetConfig, imageSize, lodBudget, readGltf } from './asset-gate.mjs';
import { assetBudgets } from './asset-budgets.mjs';
import { readJson } from './fsafe.mjs';
import { slash } from './helpers.mjs';

export const WAIVERS_REL = 'studio/assets/waivers.json';
export const DAY1_PLUMBING_FILES = Object.freeze([
  'Assets/Game/Day1Plumbing/SaveSchema.cs',
  'Assets/Game/Day1Plumbing/CameraInputBaseline.cs',
  'Assets/Game/Day1Plumbing/UiScaleGuard.cs',
  'Assets/Game/Day1Plumbing/GraphicsAudioSettings.cs',
  'Assets/Editor/StudioAssetPostprocessor.cs',
]);

const MESH_EXTS = new Set(['.glb', '.gltf', '.fbx']);
const TEX_EXTS = new Set(['.png', '.jpg', '.jpeg', '.webp', '.tga', '.ktx2', '.exr', '.hdr']);

/** Load waiver entries from studio/assets/waivers.json under root. */
export function loadAssetWaivers(root) {
  if (!root) return [];
  const j = readJson(path.join(root, WAIVERS_REL), null);
  return Array.isArray(j?.waivers) ? j.waivers : [];
}

/** True when relPath has an explicit waiver for rule (or '*') in waivers. */
export function isAssetWaived(waivers, relPath, rule) {
  const norm = slash(String(relPath || '')).toLowerCase();
  for (const w of waivers || []) {
    if (!w || typeof w.path !== 'string') continue;
    const wp = slash(w.path).toLowerCase();
    if (norm !== wp && !norm.endsWith(`/${wp}`)) continue;
    const rules = Array.isArray(w.rules) ? w.rules.map((r) => String(r).toLowerCase()) : [];
    if (rules.includes('*') || rules.includes(String(rule).toLowerCase())) return true;
  }
  return false;
}

function gltfTriangleCount(json) {
  const accessors = Array.isArray(json?.accessors) ? json.accessors : [];
  let tris = 0;
  for (const mesh of json?.meshes || []) {
    for (const prim of mesh?.primitives || []) {
      const mode = prim.mode ?? 4;
      const count = prim.indices !== undefined
        ? Number(accessors[prim.indices]?.count || 0)
        : Number(accessors[prim.attributes?.POSITION]?.count || 0);
      if (mode === 4) tris += Math.floor(count / 3);
      else if (mode === 5 || mode === 6) tris += Math.max(0, count - 2);
    }
  }
  return tris;
}

function recordRule({ rule, detail, relPath, waivers, violations, waived }) {
  if (isAssetWaived(waivers, relPath, rule)) waived.push(rule);
  else violations.push({ rule, detail });
}

function validateModel(absFile, ext, { relPath, cfg, waivers, violations, waived, metrics }) {
  const buf = fs.readFileSync(absFile);
  if (ext === '.fbx') {
    const head = buf.subarray(0, 64).toString('latin1');
    const valid = head.startsWith('Kaydara FBX Binary') || /;\s*FBX\b/i.test(head);
    metrics.format = 'fbx';
    if (!valid) recordRule({ rule: 'mesh-header', detail: 'unrecognized FBX header', relPath, waivers, violations, waived });
    return;
  }
  let parsed;
  try {
    parsed = readGltf(buf, ext);
  } catch (err) {
    recordRule({ rule: 'mesh-parse', detail: err.message, relPath, waivers, violations, waived });
    return;
  }
  const j = parsed.json || {};
  const tris = gltfTriangleCount(j);
  const skins = Array.isArray(j.skins) ? j.skins : [];
  const bones = skins.reduce((sum, s) => sum + (Array.isArray(s?.joints) ? s.joints.length : 0), 0);
  metrics.format = ext.slice(1);
  metrics.meshes = Array.isArray(j.meshes) ? j.meshes.length : 0;
  metrics.triangles = tris;
  metrics.rigged = skins.length > 0;
  metrics.bones = bones;

  const limit = lodBudget(cfg.triangleBudget, 0);
  if (Number.isFinite(limit) && tris > limit) {
    recordRule({
      rule: 'polycount-budget',
      detail: `${tris} triangles exceeds LOD0 budget ${limit}`,
      relPath, waivers, violations, waived,
    });
  }
  if (metrics.rigged && bones === 0) {
    recordRule({ rule: 'rig-joints', detail: 'skin declared with 0 joints', relPath, waivers, violations, waived });
  }
  const bRes = assetBudgets(absFile, relPath, cfg);
  for (const p of bRes?.problems || []) {
    recordRule({ rule: 'texture-budget', detail: String(p), relPath, waivers, violations, waived });
  }
}

function validateTexture(absFile, { relPath, cfg, waivers, violations, waived, metrics }) {
  const fd = fs.openSync(absFile, 'r');
  let head;
  try {
    head = Buffer.alloc(65536);
    const n = fs.readSync(fd, head, 0, head.length, 0);
    head = head.subarray(0, n);
  } finally {
    fs.closeSync(fd);
  }
  const info = imageSize(head, relPath);
  if (!info || !info.w || !info.h) {
    recordRule({ rule: 'texture-header', detail: 'could not read image dimensions', relPath, waivers, violations, waived });
    return;
  }
  metrics.format = info.format;
  metrics.width = info.w;
  metrics.height = info.h;
  const maxEdge = Math.max(info.w, info.h);
  if (maxEdge > cfg.textureMaxPx) {
    recordRule({
      rule: 'texture-max-px',
      detail: `${info.w}x${info.h} exceeds textureMaxPx ${cfg.textureMaxPx}`,
      relPath, waivers, violations, waived,
    });
  }
}

function validateWav(absFile, { relPath, waivers, violations, waived, metrics }) {
  const buf = fs.readFileSync(absFile);
  const okHeader = buf.length >= 44 && buf.toString('ascii', 0, 4) === 'RIFF' && buf.toString('ascii', 8, 12) === 'WAVE';
  metrics.format = 'wav';
  if (!okHeader) {
    recordRule({ rule: 'wav-header', detail: 'missing RIFF/WAVE header', relPath, waivers, violations, waived });
    return;
  }
  metrics.channels = buf.readUInt16LE(22);
  metrics.sampleRate = buf.readUInt32LE(24);
}

/** Validate a single asset file for mesh/rig/polycount/texture/WAV intake rules, honoring waivers.json. */
export function validateAssetIntake(absFile, { root = null, relPath = null, waivers = null, config = null } = {}) {
  const rel = slash(relPath || (root ? path.relative(root, absFile) : path.basename(absFile)));
  const ext = path.extname(absFile).toLowerCase();
  const cfg = config || (root ? assetConfig(root) : assetConfig());
  const wList = waivers ?? (root ? loadAssetWaivers(root) : []);
  const violations = [];
  const waived = [];
  const metrics = {};

  if (!fs.existsSync(absFile)) {
    return { ok: false, file: rel, metrics, violations: [{ rule: 'missing', detail: 'file not found' }], waived };
  }
  if (MESH_EXTS.has(ext)) validateModel(absFile, ext, { relPath: rel, cfg, waivers: wList, violations, waived, metrics });
  else if (TEX_EXTS.has(ext)) validateTexture(absFile, { relPath: rel, cfg, waivers: wList, violations, waived, metrics });
  else if (ext === '.wav') validateWav(absFile, { relPath: rel, waivers: wList, violations, waived, metrics });

  return { ok: violations.length === 0, file: rel, metrics, violations, waived };
}

/** Copy Day-1 plumbing templates + StudioAssetPostprocessor.cs from engine/_unity into a scaffolded Unity project. */
export function copyDay1Plumbing({ root, unityDir }) {
  const tpl = path.join(root, 'engine', '_unity');
  const copied = [];
  for (const rel of DAY1_PLUMBING_FILES) {
    const src = path.join(tpl, rel);
    if (!fs.existsSync(src)) continue;
    const dst = path.join(unityDir, rel);
    fs.mkdirSync(path.dirname(dst), { recursive: true });
    fs.copyFileSync(src, dst);
    copied.push(rel);
  }
  return { ok: copied.length === DAY1_PLUMBING_FILES.length, files: copied };
}
