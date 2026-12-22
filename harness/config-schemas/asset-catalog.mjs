/**
 * harness/config-schemas/asset-catalog.mjs — studio/game.json assetCatalog.* and studioPackages.*, and the frozen shape of
 * one entry of the asset catalog (the ledger's `catalog` list and studio/asset-library.json, which is made from it).
 *   assetCatalog.strict      true: the `assets` gate refuses every uncataloged art file. Unset: it names the older ones, and
 *                            a task is refused only for the files it changed. A new game starts with true
 *   assetCatalog.libraries   folders of other studios whose asset-library.json is searched for reuse; never written
 *   studioPackages.id        the name of the shared code package (com.studio.core)
 *   studioPackages.modules   which modules it holds (all that the template has)
 */
import { ASSET_CLASSES } from './quality.mjs';

export const STATUSES = Object.freeze(['planned', 'stamped', 'verified', 'deprecated']);
/** An entry's keys, in the order they are written. parts: the asset's other files; shared: the entry of another game it is. */
export const ENTRY_KEYS = Object.freeze(['assetId', 'status', 'sha256', 'dimension', 'domain', 'assetClass', 'qualityPreset',
  'canonicalPath', 'parts', 'tags', 'systemLane', 'provenance', 'boundTests', 'shared']);
export const PROVENANCE_KEYS = Object.freeze(['generator', 'promptHash', 'seed', 'license', 'createdAt']);
const OPTIONAL = new Set(['parts', 'shared']);
export const PACKAGE_DEFAULT = 'com.studio.core';
export const PACKAGE_ID = /^[a-z0-9][a-z0-9-]*(?:\.[a-z0-9][a-z0-9-]*){2,}$/;
export const ASSET_ID = /^[a-z0-9][a-z0-9_-]{0,80}$/;
export const SHA = /^[0-9a-f]{64}$/;

const isObj = (v) => Boolean(v) && typeof v === 'object' && !Array.isArray(v);
const said = (v) => String(JSON.stringify(v)).slice(0, 60);
const word = (v) => typeof v === 'string' && v.trim() !== '';
const plainPath = (v) => word(v) && v.startsWith('Assets/') && !v.includes('\\') && !v.split('/').includes('..');

/** What is wrong with the shape of one entry; what it says about files, lanes and tests is catalog.mjs's to check. */
export function entryProblems(e) {
  if (!isObj(e)) return ['an entry is not an object'];
  const out = ENTRY_KEYS.filter((k) => e[k] === undefined && !OPTIONAL.has(k)).map((k) => `it has no ${k}`);
  out.push(...Object.keys(e).filter((k) => !ENTRY_KEYS.includes(k)).map((k) => `${k} is not a key of an entry`));
  if (out.length) return out;
  const need = (good, k, want) => { if (!good) out.push(`${k} ${said(e[k])} is not ${want}`); };
  need(ASSET_ID.test(String(e.assetId)), 'assetId', 'lower case letters, digits, - and _');
  need(STATUSES.includes(e.status), 'status', `one of ${STATUSES.join(', ')}`);
  need(e.status === 'planned' ? e.sha256 === null : SHA.test(String(e.sha256)), 'sha256',
    e.status === 'planned' ? 'null: a planned asset has no file yet' : 'the 64 digits of a SHA-256');
  need(['2d', '2.5d', '3d'].includes(e.dimension), 'dimension', '2d, 2.5d or 3d');
  need(word(e.domain), 'domain', 'a word');
  need(ASSET_CLASSES.includes(e.assetClass), 'assetClass', `one of ${ASSET_CLASSES.join(', ')}`);
  need(plainPath(e.canonicalPath), 'canonicalPath', 'a path under Assets/ with forward slashes');
  need(Array.isArray(e.tags) && e.tags.every(word), 'tags', 'a list of words');
  need(isObj(e.provenance) && PROVENANCE_KEYS.every((k) => e.provenance[k] !== undefined), 'provenance',
    `{ ${PROVENANCE_KEYS.join(', ')} }`);
  need(isObj(e.boundTests), 'boundTests', '{ headlessIntake, playthroughScene }');
  need(e.parts === undefined || (Array.isArray(e.parts) && e.parts.every((p) => plainPath(p?.file) && SHA.test(String(p?.sha256)))),
    'parts', 'a list of { file, sha256 }');
  need(e.shared === undefined || (isObj(e.shared) && word(e.shared.from) && SHA.test(String(e.shared.sha256))), 'shared',
    '{ from, assetId, sha256 }');
  return out;
}

function catalogProblems(c) {
  if (!isObj(c)) return [`assetCatalog ${said(c)} is not an object`];
  const out = Object.keys(c).filter((k) => !k.startsWith('_') && !['strict', 'libraries'].includes(k))
    .map((k) => `assetCatalog.${k} is not a setting (strict, libraries)`);
  if (c.strict !== undefined && typeof c.strict !== 'boolean') out.push(`assetCatalog.strict ${said(c.strict)} is not true or false`);
  if (c.libraries !== undefined && !(Array.isArray(c.libraries) && c.libraries.every(word))) {
    out.push(`assetCatalog.libraries ${said(c.libraries)} is not a list of folders`);
  }
  return out;
}

function packageProblems(p) {
  if (!isObj(p)) return [`studioPackages ${said(p)} is not an object`];
  const out = Object.keys(p).filter((k) => !k.startsWith('_') && !['id', 'modules'].includes(k))
    .map((k) => `studioPackages.${k} is not a setting (id, modules)`);
  if (p.id !== undefined && !PACKAGE_ID.test(String(p.id))) {
    out.push(`studioPackages.id ${said(p.id)} is not a name like ${PACKAGE_DEFAULT}`);
  }
  if (p.modules !== undefined && !(Array.isArray(p.modules) && p.modules.length && p.modules.every(word))) {
    out.push(`studioPackages.modules ${said(p.modules)} is not a list of module names`);
  }
  return out;
}

export default {
  id: 'asset-catalog',
  keys: ['assetCatalog', 'studioPackages'],
  starterDefaults: { assetCatalog: { strict: true } },
  validate(cfg) {
    return [...(cfg?.assetCatalog === undefined ? [] : catalogProblems(cfg.assetCatalog)),
      ...(cfg?.studioPackages === undefined ? [] : packageProblems(cfg.studioPackages))];
  },
};
