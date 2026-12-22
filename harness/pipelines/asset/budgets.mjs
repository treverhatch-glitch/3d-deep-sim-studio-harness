/**
 * harness/pipelines/asset/budgets.mjs — the asset pipeline's budgets stage: every changed model and picture against what
 * its class may weigh. Three tiers, the later one wins, field by field:
 *   the quality preset's figures for the class -> studio/game.json assets.budgets.<class> -> assets.assetBudgets.<file>
 * The class: assets.assetBudgets.<file>.assetClass, "assetClass" in <name>.asset.json (a texture <name>_albedo.png takes
 * its model's), the ledger row, the UI and VFX folders, else standard-prop. The sidecar's "budget" may only tighten.
 * studio/game.json is protected, so its entries are the signed waiver: a class that rose since the task's base needs one.
 * What cannot be measured is refused. A game that chose no budgets, and an asset with no class there, is only warned.
 */
import fs from 'node:fs';
import path from 'node:path';
import { gltfInfo, isModel, readGltf } from '../../asset-gate.mjs';
import { assetImages } from '../../asset-budgets.mjs';
import { importSettings, textureRuleFor } from '../../asset-intake.mjs';
import quality, {
  ASSET_CLASSES, BUDGET_NUMBERS, DEFAULT_CLASS, PRESET_BUDGETS, budgetsChosen, presetOf,
} from '../../config-schemas/quality.mjs';
import { QUALITY_PRESETS } from '../../config-schemas/hardware.mjs';
import { readJson } from '../../fsafe.mjs';
import { hardwareProfile } from '../../hardware-profile.mjs';
import { git } from '../../helpers.mjs';
import { meshFacts } from './mesh-facts.mjs';

const MB = 1048576;
/** The whole file is read below this size; over it a model is not measured, so it is refused. */
const READ_MAX = 512 * MB;
/** Bytes per pixel on the graphics card: BC7 and BC6H, BC1, and no compression. */
const BYTES_PER_PX = Object.freeze({ lossless: 4, 'high-quality': 1, standard: 1, aggressive: 0.5 });
/** Classes whose pictures are sheets even in a 3d game: no mipmaps, and maxSpriteSheetPx instead of maxTexturePx. */
const SHEET_CLASSES = new Set(['ui-element', 'vfx-particle']);
const FOLDER_CLASS = [[/(^|\/)ui\//i, 'ui-element'], [/(^|\/)(vfx|particles)\//i, 'vfx-particle']];
const MAP_SUFFIX = new RegExp('[_-](albedo|basecolou?r|colou?r|diffuse|normal|nrm|rough(ness)?|metal(lic|ness)?|ao|orm|mask'
  + '|height|emissi(ve|on)|sheet|atlas)$', 'i');
/** One asset that fills more than this part of the card leaves too little for the rest of a scene. */
const CARD_SHARE = 1 / 32;

const GAME = 'studio/game.json';
const stemOf = (rel) => rel.slice(0, -path.extname(rel).length);
const sidecarsOf = (rel) => [...new Set([stemOf(rel), stemOf(rel).replace(MAP_SUFFIX, '')])].map((s) => `${s}.asset.json`);
const known = (cls) => (ASSET_CLASSES.includes(cls) ? cls : '');

/** The first class said: { cls, by, bad }. bad: a class that is written down and does not exist. */
function classOf(rel, { game, side, row }) {
  const said = [[game?.assets?.assetBudgets?.[rel]?.assetClass, GAME], [side?.assetClass, 'its .asset.json'],
    [row?.assetClass, 'its ledger row']];
  const hit = said.find(([cls]) => cls !== undefined && cls !== null);
  if (hit) return { cls: known(hit[0]) || DEFAULT_CLASS, by: hit[1], bad: known(hit[0]) ? '' : String(hit[0]) };
  const folder = FOLDER_CLASS.find(([re]) => re.test(rel));
  return folder ? { cls: folder[1], by: 'its folder', bad: '' } : { cls: DEFAULT_CLASS, by: '', bad: '' };
}

/** The budget of a class and, with a file, of that file: { preset, cls, budget, from: { field: tier } }. Pure. */
export function resolveBudget(game, { cls = DEFAULT_CLASS, file = '' } = {}) {
  const preset = presetOf(game);
  const budget = { ...PRESET_BUDGETS[preset][cls] };
  const from = Object.fromEntries(Object.keys(budget).map((k) => [k, `preset ${preset}`]));
  for (const [tier, own] of [[`class ${cls}`, game?.assets?.budgets?.[cls]], ['this file', game?.assets?.assetBudgets?.[file]]]) {
    for (const k of Object.keys(budget)) if (own?.[k] !== undefined) { budget[k] = own[k]; from[k] = tier; }
  }
  return { preset, cls, budget, from };
}

/** The limits the sidecar sets for itself: a lower number tightens; a higher one is a problem line and changes nothing. */
function tighten(r, side) {
  const out = [];
  for (const [k, v] of Object.entries(side?.budget && typeof side.budget === 'object' ? side.budget : {})) {
    if (!BUDGET_NUMBERS.includes(k) || typeof v !== 'number') {
      out.push(`"budget.${k}" in its .asset.json is not a number of ${BUDGET_NUMBERS.join(', ')}`);
    } else if (v <= r.budget[k]) { r.budget[k] = v; r.from[k] = 'its .asset.json'; } else {
      out.push(`"budget.${k}": ${v} in its .asset.json is over what a ${r.cls} may have (${r.budget[k]}): the owner allows it in ${GAME}`);
    }
  }
  return out;
}

/** What a model is made of: { lods: { n: triangles }, materials, joints, shader }. Throws when it cannot be read. */
function modelFacts(abs, ext) {
  const size = fs.statSync(abs).size;
  if (size > READ_MAX) throw new Error(`it is ${Math.round(size / MB)} MB, over the ${READ_MAX / MB} MB that is read`);
  if (ext !== '.glb' && ext !== '.gltf') return meshFacts(fs.readFileSync(abs), ext);
  const buf = fs.readFileSync(abs);
  const { json } = readGltf(buf, ext);
  const used = new Set((json.meshes || []).flatMap((m) => (m.primitives || []).map((p) => p.material ?? 'none')));
  const joints = new Set((json.skins || []).flatMap((s) => s.joints || []));
  const shader = (json.extensionsUsed || []).includes('KHR_techniques_webgl') || (json.materials || []).some((m) => m.extras?.shader);
  return { lods: gltfInfo(buf, ext).lods, materials: used.size, joints: joints.size, shader };
}

/** Megabytes on the card, as the import compresses the pictures. */
export const vramMb = (images, policy, { sheet = false } = {}) => images.reduce((sum, x) => sum
  + x.w * x.h * BYTES_PER_PX[policy] * (sheet || !x.mips ? 1 : 4 / 3), 0) / MB;

/** Every measured figure of a file: { figures: [[field, value, words]], unread: [why] }. sheet: it is imported as a sprite. */
export function measureAsset(abs, { ext = path.extname(abs).toLowerCase(), sheet = false, policy = 'standard' } = {}) {
  const figures = [];
  const unread = [];
  const model = isModel(abs);
  if (model) {
    try {
      const m = modelFacts(abs, ext);
      for (const [n, tris] of Object.entries(m.lods)) figures.push(['maxTriangles', tris, `LOD ${n} has ${tris} triangles`, Number(n)]);
      figures.push(['maxMaterialSlots', m.materials, `it uses ${m.materials} materials`],
        ['maxRigJoints', m.joints, `its rig has ${m.joints} joints`]);
      if (m.shader) figures.push(['allowCustomShaders', true, 'it brings a shader of its own']);
    } catch (err) { unread.push(`its triangles, materials and joints cannot be read (${err.message})`); }
  }
  if (!model || ext === '.glb' || ext === '.gltf') {
    try {
      const { images, unread: blind } = assetImages(abs, ext);
      const field = sheet && !model ? 'maxSpriteSheetPx' : 'maxTexturePx';
      for (const x of images) figures.push([field, Math.max(x.w, x.h), `${model ? `its texture ${x.name}` : 'it'} is ${x.w}x${x.h} px`]);
      const mb = vramMb(images, policy, { sheet: sheet && !model });
      if (images.length) figures.push(['maxVramMb', mb, `it takes ${mb.toFixed(1)} MB on the graphics card (${policy} compression)`]);
      unread.push(...blind.map((n) => `the size of ${n} cannot be read`));
    } catch (err) { unread.push(`its pictures cannot be read (${err.message})`); }
  }
  return { figures, unread };
}

/** The lines a file's figures break. LOD n may have half the triangles of the one before it. */
function overBudget({ cls, budget, from }, figures) {
  return figures.flatMap(([field, value, words, lod = 0]) => {
    if (field === 'allowCustomShaders') return budget[field] ? [] : [`${words}; a ${cls} may not (${field})`];
    const max = field === 'maxTriangles' ? Math.floor(budget[field] / 2 ** lod) : budget[field];
    return value <= max ? [] : [`${words}, over the ${max} a ${cls} may have (${field}, from ${from[field]})`];
  });
}

/** The class a file had at the task's base commit, or null when it was not there (or there is no base). A sidecar or ledger
 *  that is not JSON there named no class. */
function classAtBase(rel, { root, base, game, cfg }) {
  if (!base) return null;
  const at = (file) => {
    const r = git(root, 'show', `${base}:./${file}`);
    if (r.status !== 0) return null;
    try { return JSON.parse(r.stdout); } catch { return null; }
  };
  if (git(root, 'cat-file', '-e', `${base}:./${rel}`).status !== 0) return null;
  const side = sidecarsOf(rel).map(at).find(Boolean) || null;
  const ledger = side?.assetClass || !cfg.manifest ? null : at(cfg.manifest);
  const rows = Array.isArray(ledger) ? ledger : ledger?.assets;
  const assets = { ...game?.assets, assetBudgets: {} };
  return classOf(rel, { game: { ...game, assets }, side, row: (Array.isArray(rows) ? rows : []).find((r) => r.file === rel) }).cls;
}

function rose(game, was, now) {
  const [a, b] = [was, now].map((cls) => resolveBudget(game, { cls }).budget);
  return BUDGET_NUMBERS.some((k) => b[k] > a[k]);
}

/** One file's verdict: { file, cls, by, strict, problems, figures }. */
export function judgeAsset(rel, { root, game, row = null, base = null, cfg = {}, settings = importSettings(root) }) {
  const abs = path.join(root, rel);
  const side = sidecarsOf(rel).map((f) => readJson(path.join(root, f), null)).find(Boolean) || null;
  const { cls, by, bad } = classOf(rel, { game, side, row });
  const r = resolveBudget(game, { cls, file: rel });
  const problems = bad ? [`its class "${bad}" is not one of ${ASSET_CLASSES.join(', ')}`] : [];
  problems.push(...tighten(r, side));
  const was = classAtBase(rel, { root, base, game, cfg });
  if (was && was !== cls && by !== GAME && rose(game, was, cls)) {
    problems.push(`it was a ${was} and now calls itself a ${cls}, which may weigh more: the owner says so in ${GAME}`
      + ` ("assets": { "assetBudgets": { "${rel}": { "assetClass": "${cls}" } } })`);
  }
  const rule = textureRuleFor(settings, rel);
  const policy = rule?.lossless ? 'lossless' : r.budget.compressionPolicy;
  const { figures, unread } = measureAsset(abs, { sheet: Boolean(rule) || SHEET_CLASSES.has(cls), policy });
  problems.push(...overBudget(r, figures), ...unread.map((why) => `${why}, so its budget cannot be checked`));
  if (side?.shader && !r.budget.allowCustomShaders) {
    problems.push(`its .asset.json names a shader of its own; a ${cls} may not (allowCustomShaders)`);
  }
  return { file: rel, cls, by: by || 'no class said', strict: Boolean(by && by !== 'its folder') || budgetsChosen(game?.assets), problems,
    figures: Object.fromEntries(figures.map(([k, v]) => [k, v]).sort((a, b) => Number(a[1]) - Number(b[1]))) };
}

/** What this machine will show badly: hints only, the game's own budgets stand. profile: harness/hardware-profile.mjs. */
export function hardwareHints(game, assets, profile) {
  const preset = presetOf(game);
  const best = profile.derivedEnvelope.recommendedQualityPreset;
  const card = profile.host.gpu;
  const rank = (p) => QUALITY_PRESETS.indexOf(p);
  const out = [];
  const heavier = preset !== 'pixel-crisp' && best !== 'pixel-crisp' && rank(preset) < rank(best);
  if (!card) out.push('hardware: this machine\'s graphics memory is not known, so the budgets are not compared with it');
  if (heavier) out.push(`hardware: ${preset} asks for more than this machine shows well (it suggests ${best}); your setting stands`);
  for (const a of card ? assets : []) {
    const mb = a.figures.maxVramMb || 0;
    if (mb > card.vramGb * 1024 * CARD_SHARE) {
      out.push(`hardware: ${a.file} takes ${mb.toFixed(0)} MB of this machine's ${card.vramGb} GB graphics memory; its budget stands`);
    }
  }
  return out;
}

const FIX = `make it lighter, name what it is ("assetClass" in its .asset.json: ${ASSET_CLASSES.join(', ')}), or ask the owner for`
  + ` more in ${GAME} (assets.budgets, assets.assetBudgets)`;

/** The stage: { problems: [{ check, file, why, fix }], warn, data }. c: core.mjs's context; files: those that ship. */
export function classBudgets(files, { root, rows = new Map(), base = null, cfg = {}, profile = null }) {
  const game = readJson(path.join(root, GAME), null) || {};
  const wrong = quality.validate(game);
  if (wrong.length) {
    const fix = 'the owner corrects the setting';
    return { problems: wrong.map((why) => ({ check: 'class-budget', file: GAME, why, fix })), warn: [], data: {} };
  }
  const settings = importSettings(root);
  const assets = files.map((f) => judgeAsset(f, { root, game, row: rows.get(f), base, cfg, settings }));
  const lines = (strict, make) => assets.filter((a) => a.strict === strict).flatMap((a) => a.problems.map((why) => make(a.file, why)));
  const chosen = budgetsChosen(game.assets);
  const hints = chosen && game.assets.hardwareAdvisory !== false ? hardwareHints(game, assets, profile || hardwareProfile({ root })) : [];
  return { problems: lines(true, (file, why) => ({ check: 'class-budget', file, why, fix: FIX })),
    warn: [...lines(false, (file, why) => `${file}: ${why} (a warning: ${GAME} sets no assets.qualityPreset)`), ...hints],
    data: { preset: presetOf(game), chosen, assets: assets.map(({ file, cls, by, figures }) => ({ file, cls, by, figures })) } };
}
