/**
 * harness/asset-intake.mjs — the content checks a file gets when it is recorded for the game (harness/assets.mjs entryFor
 * and updateAsset): mesh, rig, triangle count, texture size and WAV header, with budgets from assetConfig (asset-gate.mjs)
 * and waivers from studio/assets/waivers.json (the only asset waiver list). The record keeps the result as `intake`
 * (intakeStamp); scripts/check-assets.mjs holds a file to these rules when its record says it was read (intakeVerdict).
 * Also what a Unity project takes from the studio: the day-1 files, and ProjectSettings/StudioImport.json, the texture
 * rules StudioAssetPostprocessor.cs applies, made from game.json `dimension` and `assets.sprites` (importSettings).
 */
import fs from 'node:fs';
import path from 'node:path';
import { assetConfig, imageSize, lodBudget, readGltf } from './asset-gate.mjs';
import { assetBudgets } from './asset-budgets.mjs';
import { budgetsChosen, flatCeilings } from './config-schemas/quality.mjs';
import { readJson, writeJson } from './fsafe.mjs';
import { slash } from './helpers.mjs';

export const WAIVERS_REL = 'studio/assets/waivers.json';
export const DAY1_PLUMBING_FILES = Object.freeze([
  'Assets/Game/StudioSaveFile.cs',
  'Assets/Game/Day1Plumbing/CameraInputBaseline.cs',
  'Assets/Game/Day1Plumbing/UiScaleGuard.cs',
  'Assets/Game/Day1Plumbing/GraphicsAudioSettings.cs',
  'Assets/Editor/StudioAssetPostprocessor.cs',
  'Assets/Editor/StudioTextureNames.cs',
]);

const MESH_EXTS = new Set(['.glb', '.gltf', '.fbx']);
const TEX_EXTS = new Set(['.png', '.jpg', '.jpeg', '.webp', '.tga', '.ktx2', '.exr', '.hdr']);
// The reader could not make sense of the bytes: nothing about the content is known.
const UNREADABLE = new Set(['mesh-header', 'mesh-parse', 'texture-header', 'wav-header', 'read']);
const checked = (file) => { const e = path.extname(file).toLowerCase(); return MESH_EXTS.has(e) || TEX_EXTS.has(e) || e === '.wav'; };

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
  const bRes = assetBudgets(absFile, ext, cfg, relPath);
  for (const p of bRes.failures) {
    recordRule({ rule: 'texture-budget', detail: p.why, relPath, waivers, violations, waived });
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

/**
 * What the asset record keeps of the check, or null for a kind of file it has no rule for:
 * { status: passed | failed (read, and over a rule) | unreadable, at, rules: [the rules it broke] }.
 */
export function intakeStamp(absFile, opts = {}) {
  if (!checked(absFile)) return null;
  let rules;
  try { rules = validateAssetIntake(absFile, opts).violations.map((v) => v.rule); } catch (err) {
    process.stderr.write(`[asset-intake] ${absFile} could not be read: ${err.message}\n`);
    rules = ['read'];
  }
  const status = !rules.length ? 'passed' : rules.some((r) => UNREADABLE.has(r)) ? 'unreadable' : 'failed';
  return { status, at: new Date().toISOString(), rules };
}

/**
 * The gate's question about one recorded file: { problems, unchecked }. A file that was read at intake is held to the
 * rules as it is now; one recorded before intake existed, or that intake could not read, is only named as unchecked.
 */
export function intakeVerdict(entry, absFile, opts = {}) {
  if (!checked(absFile)) return { problems: [], unchecked: '' };
  const was = entry?.intake?.status;
  if (was !== 'passed' && was !== 'failed') {
    const why = was ? `intake could not read it: ${(entry.intake.rules || []).join(', ')}` : 'recorded before intake';
    return { problems: [], unchecked: why };
  }
  try {
    return { problems: validateAssetIntake(absFile, opts).violations.map((v) => `failed intake (${v.rule}): ${v.detail}`), unchecked: '' };
  } catch (err) {
    return { problems: [`failed intake (read): ${err.message}`], unchecked: '' };
  }
}

export const IMPORT_SETTINGS_REL = 'ProjectSettings/StudioImport.json';
const POSTPROCESSOR_REL = 'Assets/Editor/StudioAssetPostprocessor.cs';
export const SPRITE_FOLDERS = Object.freeze(['Sprites', 'PixelArt', 'Tiles', 'Tilemaps']);

/**
 * What the ledger says a texture holds, for a name the importer would misread: a row of studio/assets/manifest.json with
 * "texture": "color" | "normal" | "data". { textureContents: [{ path, content }] } with paths inside the project, or {}.
 */
function statedTextures(root, unityDir) {
  if (!unityDir) return {};
  const base = `${slash(path.relative(root, unityDir))}/`;
  const rows = readJson(path.join(root, 'studio', 'assets', 'manifest.json'), null)?.assets;
  const said = (Array.isArray(rows) ? rows : [])
    .filter((r) => ['color', 'normal', 'data'].includes(r?.texture) && String(r.file).startsWith(base));
  const list = said.map((r) => ({ path: r.file.slice(base.length), content: r.texture })).sort((a, b) => (a.path < b.path ? -1 : 1));
  return list.length ? { textureContents: list } : {};
}

/**
 * The texture rules for the game's dimension: { version, dimension, textureRules: [{ name, match, filter, mipmaps,
 * lossless }] }. The first rule whose pattern matches the asset's path applies; no match keeps the 3D settings. 2d: every
 * texture is a sprite; 2.5d: those in the sprite folders; 3d: only in folders the game names (assets.sprites.folders).
 */
export function importSettings(root, unityDir = null) {
  // Read here, not through engines/unity/craft.mjs craftConfig: its imports reach engine.mjs, and the done gates import this file.
  const game = readJson(path.join(root, 'studio', 'game.json'), null);
  const dimension = ['2d', '2.5d'].includes(game?.dimension) ? game.dimension : '3d';
  const own = game?.assets?.sprites || {};
  const named = Array.isArray(own.folders) ? own.folders.map(String).filter(Boolean) : null;
  const folders = named || (dimension === '2.5d' ? [...SPRITE_FOLDERS] : []);
  const plain = (f) => slash(f).replace(/^\/+|\/+$/g, '').replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const inFolder = folders.map(plain).join('|');
  const match = dimension === '2d' ? '.' : inFolder ? `(^|/)(${inFolder})/` : '';
  const sprite = { name: 'sprite', match, filter: own.filter === 'bilinear' ? 'bilinear' : 'point', mipmaps: false, lossless: true };
  const ppu = match && Number(game?.assets?.spritePpu) > 0 ? { spritePixelsPerUnit: Number(game.assets.spritePpu) } : {};
  const max = budgetsChosen(game?.assets) ? { maxTextureSize: flatCeilings(game.assets).maxTexturePx } : {};
  return { version: 1, dimension, textureRules: match ? [sprite] : [], ...ppu, ...max, ...statedTextures(root, unityDir) };
}

/** The rule for one asset path, as the postprocessor picks it, or null (the 3D settings). */
export const textureRuleFor = (settings, assetPath) => (settings?.textureRules || [])
  .find((r) => new RegExp(r.match, 'i').test(slash(assetPath))) || null;

/** The Unity projects in this studio that carry the postprocessor (engine/<name>, not the _ template). */
export function importProjects(root) {
  const dir = path.join(root, 'engine');
  if (!fs.existsSync(dir)) return [];
  return fs.readdirSync(dir).filter((n) => !/^[._]/.test(n)).map((n) => path.join(dir, n))
    .filter((p) => fs.existsSync(path.join(p, POSTPROCESSOR_REL)));
}

export function writeImportSettings({ root, unityDir }) {
  const file = path.join(unityDir, IMPORT_SETTINGS_REL);
  writeJson(file, importSettings(root, unityDir));
  return file;
}

/** What is wrong with a project's import settings against game.json, or ''. No file at all means the 3D settings. */
export function importSettingsProblem({ root, unityDir }) {
  const want = importSettings(root, unityDir);
  const has = readJson(path.join(unityDir, IMPORT_SETTINGS_REL), null);
  if (has ? JSON.stringify(has) === JSON.stringify(want) : !want.textureRules.length && !want.textureContents) return '';
  const rel = slash(path.relative(root, unityDir));
  return `${rel}/${IMPORT_SETTINGS_REL} ${has ? 'does not match' : 'is missing for'} studio/game.json (dimension ${want.dimension}):`
    + ` npm run asset -- import-settings ${rel}`;
}

/** Copy the day-1 files from engine/_unity into a scaffolded Unity project and write its import settings. */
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
  writeImportSettings({ root, unityDir });
  return { ok: copied.length === DAY1_PLUMBING_FILES.length, files: copied };
}
