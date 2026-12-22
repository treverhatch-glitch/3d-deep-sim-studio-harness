/**
 * harness/config-schemas/release.mjs — studio/game.json `release`, the store package (harness/release-package.mjs):
 *   maxSizeMb    the most the packaged game may weigh (4096)
 *   steam        { appId, depotId }: the numbers Steam gave the game; without them no Steam build script is written
 *   itch         { target }: "user/game" for the itch.io page
 *   shotSize     [width, height] of the store pictures ([1920, 1080])
 *   packageLicences   { "<package id>": "<licence>" } for a code package whose own files do not say its licence
 */
export const RELEASE_DEFAULTS = Object.freeze({ maxSizeMb: 4096, shotSize: Object.freeze([1920, 1080]) });
const isObj = (v) => Boolean(v) && typeof v === 'object' && !Array.isArray(v);
const said = (v) => String(JSON.stringify(v)).slice(0, 60);
const whole = (v) => Number.isInteger(v) && v > 0;
const RULES = {
  maxSizeMb: [(v) => typeof v === 'number' && Number.isFinite(v) && v > 0, 'a number of MB over 0'],
  steam: [(v) => isObj(v) && whole(v.appId) && whole(v.depotId) && Object.keys(v).length === 2,
    '{ "appId": <number>, "depotId": <number> }'],
  itch: [(v) => isObj(v) && /^[\w-]+\/[\w-]+$/.test(v.target || '') && Object.keys(v).length === 1, '{ "target": "user/game" }'],
  shotSize: [(v) => Array.isArray(v) && v.length === 2 && v.every((x) => whole(x) && x >= 640 && x <= 7680),
    '[width, height] from 640 to 7680'],
  packageLicences: [(v) => isObj(v) && Object.values(v).every((x) => typeof x === 'string' && x.trim() !== ''),
    '{ "<package id>": "<licence>" }'],
};

export default {
  id: 'release',
  keys: ['release'],
  starterDefaults: {},
  validate(cfg) {
    const r = cfg?.release;
    if (r === undefined) return [];
    if (!isObj(r)) return [`release ${said(r)} is not an object`];
    return Object.entries(r).filter(([k]) => !k.startsWith('_')).flatMap(([k, v]) => {
      if (!Object.hasOwn(RULES, k)) return [`release.${k} is not a setting (${Object.keys(RULES).join(', ')})`];
      return RULES[k][0](v) ? [] : [`release.${k} ${said(v)} is not ${RULES[k][1]}`];
    });
  },
};
