/**
 * harness/config-schemas/unity-trim.mjs: studio/game.json engines.<x>.trim: warmWorktree and enterPlayModeFast (false
 * turns each off), maxWarmWorktrees (2) and maxWarmAgeHours (72), the limits of the warm marker (harness/janitor-copies.mjs).
 */
const bool = (v) => (typeof v === 'boolean' ? '' : 'true or false');
const RULES = {
  warmWorktree: bool,
  enterPlayModeFast: bool,
  maxWarmWorktrees: (v) => (Number.isInteger(v) && v >= 0 ? '' : 'a whole number of 0 or more'),
  maxWarmAgeHours: (v) => (typeof v === 'number' && Number.isFinite(v) && v >= 0 ? '' : 'a number of 0 or more'),
};
const isObj = (v) => Boolean(v) && typeof v === 'object' && !Array.isArray(v);
const said = (v) => String(JSON.stringify(v)).slice(0, 40);

export default {
  id: 'unity-trim',
  keys: ['engines.*.trim'],
  starterDefaults: {},
  validate(cfg) {
    return Object.entries(isObj(cfg?.engines) ? cfg.engines : {}).filter(([, e]) => isObj(e) && e.trim !== undefined).flatMap(([x, e]) => {
      if (!isObj(e.trim)) return [`engines.${x}.trim ${said(e.trim)} is not an object`];
      return Object.entries(RULES).filter(([k]) => e.trim[k] !== undefined && RULES[k](e.trim[k]))
        .map(([k, rule]) => `engines.${x}.trim.${k} ${said(e.trim[k])} is not ${rule(e.trim[k])}`);
    });
  },
};
