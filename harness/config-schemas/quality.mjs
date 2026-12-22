/**
 * harness/config-schemas/quality.mjs — how heavy an asset and an effect may be, from studio/game.json (protected: only the
 * owner's signed approval changes it, so an entry here is the signed waiver).
 *   assets.qualityPreset     one of QUALITY_PRESETS; unset is 'standard' ('pixel-crisp' in a 2d game with point sprites)
 *   assets.budgets           { <asset class>: { <budget field>: value } }: over the preset's figures for that class
 *   assets.assetBudgets      { <asset path>: { assetClass, <budget field>: value } }: one file, over its class
 *   assets.spritePpu         sprite pixels per world unit (100)
 *   assets.hardwareAdvisory  false: no hint when the budgets are more than this machine shows well
 *   lookdev.vfx              { <LOOK_FIELDS>: number }: over the preset's particle ceilings
 *   lookdev.approvedOverrides  [{ file, why, bloomIntensity, bloomThreshold, exposure }]: a profile with values of its own
 * scripts/scaffold-unity-systems.mjs gives a new Unity game its preset.
 */
import { QUALITY_PRESETS } from './hardware.mjs';

export const ASSET_CLASSES = Object.freeze([
  'hero', 'main-character', 'boss', 'environment-focal', 'standard-prop', 'background-prop', 'ui-element', 'vfx-particle',
]);
export const DEFAULT_CLASS = 'standard-prop';
export const COMPRESSION = Object.freeze(['lossless', 'high-quality', 'standard', 'aggressive']);
export const BUDGET_NUMBERS = Object.freeze([
  'maxTriangles', 'maxTexturePx', 'maxMaterialSlots', 'maxRigJoints', 'maxSpriteSheetPx', 'maxVramMb',
]);
export const BUDGET_FIELDS = Object.freeze([...BUDGET_NUMBERS, 'allowCustomShaders', 'compressionPolicy']);
export const LOOK_FIELDS = Object.freeze(['maxParticles', 'maxEmitters', 'maxTotalParticles', 'maxOverdraw']);
export const DEFAULT_PPU = 100;

const [HQ, STD, AGG, RAW] = ['high-quality', 'standard', 'aggressive', 'lossless'];
/** Per preset, one row per class in ASSET_CLASSES order: the figures in BUDGET_FIELDS order. */
const ROWS = {
  'best-graphics': [
    [85000, 4096, 6, 160, 8192, 64, true, HQ], [70000, 4096, 5, 160, 8192, 64, true, HQ], [85000, 4096, 6, 160, 8192, 64, true, HQ],
    [35000, 4096, 4, 16, 4096, 32, true, HQ], [12000, 2048, 2, 32, 2048, 12, false, STD], [2500, 1024, 1, 0, 1024, 4, false, AGG],
    [2000, 2048, 1, 0, 4096, 24, false, HQ], [1000, 2048, 1, 0, 4096, 24, true, STD],
  ],
  high: [
    [50000, 4096, 5, 120, 4096, 48, true, HQ], [40000, 4096, 4, 120, 4096, 40, true, HQ], [50000, 4096, 5, 120, 4096, 48, true, HQ],
    [20000, 2048, 3, 16, 4096, 24, true, HQ], [7000, 2048, 2, 32, 2048, 12, false, STD], [1500, 1024, 1, 0, 1024, 3, false, AGG],
    [1000, 2048, 1, 0, 4096, 24, false, HQ], [600, 1024, 1, 0, 2048, 12, true, STD],
  ],
  standard: [
    [30000, 2048, 4, 90, 4096, 24, true, HQ], [25000, 2048, 3, 90, 4096, 20, true, HQ], [30000, 2048, 4, 90, 4096, 24, true, HQ],
    [12000, 2048, 3, 16, 2048, 16, true, STD], [4000, 2048, 2, 24, 2048, 12, false, STD], [1000, 1024, 1, 0, 1024, 3, false, AGG],
    [500, 2048, 1, 0, 2048, 12, false, HQ], [300, 1024, 1, 0, 2048, 8, true, STD],
  ],
  'mobile-light': [
    [12000, 1024, 2, 60, 2048, 6, false, STD], [10000, 1024, 2, 60, 2048, 6, false, STD], [12000, 1024, 2, 60, 2048, 6, false, STD],
    [5000, 1024, 2, 8, 1024, 4, false, STD], [1500, 1024, 1, 12, 1024, 2, false, STD], [400, 512, 1, 0, 512, 1, false, AGG],
    [200, 1024, 1, 0, 2048, 6, false, STD], [100, 512, 1, 0, 1024, 2, false, STD],
  ],
  'pixel-crisp': [
    [5000, 1024, 2, 40, 4096, 64, true, RAW], [5000, 1024, 2, 40, 4096, 64, true, RAW], [5000, 1024, 2, 40, 4096, 64, true, RAW],
    [3000, 1024, 2, 8, 4096, 64, true, RAW], [1000, 512, 1, 8, 2048, 16, false, RAW], [400, 512, 1, 0, 1024, 4, false, RAW],
    [200, 1024, 1, 0, 2048, 16, false, RAW], [100, 512, 1, 0, 2048, 16, true, RAW],
  ],
};
const named = (fields, row) => Object.freeze(Object.fromEntries(fields.map((f, i) => [f, row[i]])));
/** PRESET_BUDGETS[preset][class]: the lowest of the three tiers. */
export const PRESET_BUDGETS = Object.freeze(Object.fromEntries(Object.entries(ROWS).map(([preset, rows]) => [preset,
  Object.freeze(Object.fromEntries(ASSET_CLASSES.map((c, i) => [c, named(BUDGET_FIELDS, rows[i])])))])));
/** Per preset, LOOK_FIELDS: particles of one emitter, emitters and particles of one prefab or scene, layers of overdraw. */
export const PRESET_LOOK = Object.freeze(Object.fromEntries(Object.entries({
  'best-graphics': [5000, 40, 20000, 14], high: [2500, 32, 10000, 10], standard: [1000, 24, 5000, 8],
  'mobile-light': [200, 10, 800, 4], 'pixel-crisp': [500, 20, 2500, 6],
}).map(([preset, row]) => [preset, named(LOOK_FIELDS, row)])));

const isObj = (v) => Boolean(v) && typeof v === 'object' && !Array.isArray(v);
const said = (v) => String(JSON.stringify(v)).slice(0, 60);
const own = (o) => Object.entries(isObj(o) ? o : {}).filter(([k]) => !k.startsWith('_'));

/** The preset in force: the game's own, else the default for its dimension and sprites. */
export function presetOf(game) {
  const a = game?.assets || {};
  if (QUALITY_PRESETS.includes(a.qualityPreset)) return a.qualityPreset;
  return game?.dimension === '2d' && a.sprites?.filter !== 'bilinear' ? 'pixel-crisp' : 'standard';
}

/** Has the game chosen its budgets? Until it has, the flat ceilings of asset-gate.mjs hold and a class budget only warns. */
export const budgetsChosen = (assets) => ['qualityPreset', 'budgets', 'assetBudgets'].some((k) => assets?.[k] !== undefined);

/** The highest maxTriangles and maxTexturePx any class or file of a game has: what a check that knows no class may refuse. */
export function flatCeilings(assets) {
  const rows = [...Object.entries(PRESET_BUDGETS[presetOf({ assets })]).map(([c, row]) => ({ ...row, ...assets?.budgets?.[c] })),
    ...Object.values(isObj(assets?.assetBudgets) ? assets.assetBudgets : {})];
  const top = (k) => Math.max(...rows.map((r) => Number(r?.[k]) || 0));
  return { maxTriangles: top('maxTriangles'), maxTexturePx: Math.max(top('maxTexturePx'), top('maxSpriteSheetPx')) };
}

/** The particle ceilings in force. */
export const lookLimits = (game) => ({ ...PRESET_LOOK[presetOf(game)],
  ...Object.fromEntries(own(game?.lookdev?.vfx).filter(([k, v]) => LOOK_FIELDS.includes(k) && Number(v) > 0)) });

function budgetProblems(where, b, more = []) {
  if (!isObj(b)) return [`${where} ${said(b)} is not an object`];
  return own(b).flatMap(([k, v]) => {
    if (more.includes(k)) return [];
    if (!BUDGET_FIELDS.includes(k)) return [`${where}.${k} is not a budget field (${BUDGET_FIELDS.join(', ')})`];
    const zero = k === 'maxRigJoints' ? 0 : 1;
    const ok = k === 'allowCustomShaders' ? typeof v === 'boolean' : k === 'compressionPolicy' ? COMPRESSION.includes(v)
      : k === 'maxVramMb' ? typeof v === 'number' && v > 0 : Number.isInteger(v) && v >= zero;
    const want = k === 'allowCustomShaders' ? 'true or false' : k === 'compressionPolicy' ? `one of ${COMPRESSION.join(', ')}`
      : k === 'maxVramMb' ? 'a number over 0' : `a whole number from ${zero}`;
    return ok ? [] : [`${where}.${k} ${said(v)} is not ${want}`];
  });
}

function assetProblems(a) {
  const out = [];
  if (a.qualityPreset !== undefined && !QUALITY_PRESETS.includes(a.qualityPreset)) {
    out.push(`assets.qualityPreset ${said(a.qualityPreset)} is not one of ${QUALITY_PRESETS.join(', ')}`);
  }
  if (a.spritePpu !== undefined && !(Number.isInteger(a.spritePpu) && a.spritePpu > 0 && a.spritePpu <= 4096)) {
    out.push(`assets.spritePpu ${said(a.spritePpu)} is not a whole number from 1 to 4096`);
  }
  if (a.hardwareAdvisory !== undefined && typeof a.hardwareAdvisory !== 'boolean') {
    out.push(`assets.hardwareAdvisory ${said(a.hardwareAdvisory)} is not true or false`);
  }
  for (const [key, isName, what] of [['budgets', (k) => ASSET_CLASSES.includes(k), `an asset class (${ASSET_CLASSES.join(', ')})`],
    ['assetBudgets', (k) => /\.\w+$/.test(k) && !k.includes('\\'), 'an asset\'s path with forward slashes']]) {
    if (a[key] !== undefined && !isObj(a[key])) out.push(`assets.${key} ${said(a[key])} is not an object`);
    for (const [k, v] of own(a[key])) {
      const where = `assets.${key}["${k}"]`;
      out.push(...(isName(k) ? budgetProblems(where, v, key === 'assetBudgets' ? ['assetClass'] : []) : [`${where} is not ${what}`]));
      if (key === 'assetBudgets' && v?.assetClass !== undefined && !ASSET_CLASSES.includes(v.assetClass)) {
        out.push(`${where}.assetClass ${said(v.assetClass)} is not one of ${ASSET_CLASSES.join(', ')}`);
      }
    }
  }
  return out;
}

function lookProblems(l) {
  if (!isObj(l)) return [`lookdev ${said(l)} is not an object`];
  const out = own(l).filter(([k]) => !['vfx', 'approvedOverrides'].includes(k))
    .map(([k]) => `lookdev.${k} is not a setting (vfx, approvedOverrides)`);
  if (l.vfx !== undefined && !isObj(l.vfx)) out.push(`lookdev.vfx ${said(l.vfx)} is not an object`);
  for (const [k, v] of own(l.vfx)) {
    if (!LOOK_FIELDS.includes(k)) out.push(`lookdev.vfx.${k} is not one of ${LOOK_FIELDS.join(', ')}`);
    else if (!(typeof v === 'number' && v > 0)) out.push(`lookdev.vfx.${k} ${said(v)} is not a number over 0`);
  }
  if (l.approvedOverrides !== undefined && !Array.isArray(l.approvedOverrides)) out.push('lookdev.approvedOverrides is not a list');
  for (const [i, o] of (Array.isArray(l.approvedOverrides) ? l.approvedOverrides : []).entries()) {
    const nums = ['bloomIntensity', 'bloomThreshold', 'exposure'].filter((k) => o?.[k] !== undefined);
    if (!o?.file || !String(o.why || '').trim()) out.push(`lookdev.approvedOverrides[${i}] needs a file and a why`);
    if (!nums.length || nums.some((k) => typeof o[k] !== 'number')) {
      out.push(`lookdev.approvedOverrides[${i}] needs the approved bloomIntensity, bloomThreshold or exposure as numbers`);
    }
  }
  return out;
}

export default {
  id: 'quality',
  keys: ['assets.qualityPreset', 'assets.budgets', 'assets.assetBudgets', 'assets.spritePpu', 'assets.hardwareAdvisory', 'lookdev'],
  starterDefaults: {},
  validate(cfg) {
    return [...(isObj(cfg?.assets) ? assetProblems(cfg.assets) : []), ...(cfg?.lookdev === undefined ? [] : lookProblems(cfg.lookdev))];
  },
};
