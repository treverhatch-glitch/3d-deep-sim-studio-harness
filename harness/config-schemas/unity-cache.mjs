/**
 * harness/config-schemas/unity-cache.mjs: studio/game.json engines.<x>.cache (harness/engines/unity/cache-dedup.mjs):
 * dedupPackageCache (false until a real editor run proves it) shares one read-only Library/PackageCache per
 * packages-lock.json, hardlinkShaderCache (false)
 * links shader files from the store, storeMaxAgeDays (14) is how long an unlinked store entry stays.
 */
const bool = (v) => (typeof v === 'boolean' ? '' : 'true or false');
const RULES = {
  dedupPackageCache: bool,
  hardlinkShaderCache: bool,
  storeMaxAgeDays: (v) => (typeof v === 'number' && Number.isFinite(v) && v >= 0 ? '' : 'a number of 0 or more'),
};
const isObj = (v) => Boolean(v) && typeof v === 'object' && !Array.isArray(v);
const said = (v) => String(JSON.stringify(v)).slice(0, 40);

export default {
  id: 'unity-cache',
  keys: ['engines.*.cache'],
  starterDefaults: {},
  validate(cfg) {
    const engines = Object.entries(isObj(cfg?.engines) ? cfg.engines : {}).filter(([, e]) => isObj(e) && e.cache !== undefined);
    return engines.flatMap(([x, { cache }]) => {
      if (!isObj(cache)) return [`engines.${x}.cache ${said(cache)} is not an object`];
      return Object.entries(cache).map(([k, v]) => {
        if (!Object.hasOwn(RULES, k)) return `engines.${x}.cache.${k} is not a setting (${Object.keys(RULES).join(', ')})`;
        const want = RULES[k](v);
        return want && `engines.${x}.cache.${k} ${said(v)} is not ${want}`;
      }).filter(Boolean);
    });
  },
};
