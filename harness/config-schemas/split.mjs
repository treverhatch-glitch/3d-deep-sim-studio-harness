/**
 * harness/config-schemas/split.mjs — studio/game.json split.*: what `npm run task -- split <ID> --plan <file.json>` accepts
 * (harness/split-plan.mjs judges the plan). `--every` reads none of it.
 *   split.maxParts           the most parts one plan may have, the integrator not counted
 *   split.requireIntegrator  a plan must name one part that joins the others and proves the whole
 *   split.check              "auto": a model reads the plan against the code before a part exists (harness/plan-check.mjs)
 */
const SPLIT_DEFAULTS = Object.freeze({ maxParts: 6, requireIntegrator: true });
const CHECK_DEFAULT = 'auto';
const MOST = 12;

const isObj = (v) => Boolean(v) && typeof v === 'object' && !Array.isArray(v);
const said = (v) => String(JSON.stringify(v)).slice(0, 40);
const GOOD = {
  maxParts: [(v) => Number.isInteger(v) && v >= 1 && v <= MOST, `a whole number from 1 to ${MOST}`],
  requireIntegrator: [(v) => typeof v === 'boolean', 'true or false'],
  check: [(v) => v === 'auto' || v === 'off', '"auto" or "off"'],
};

/** What the plan is judged by; a value that is unset or not allowed gives the default. */
export const splitSettings = (cfg) => Object.fromEntries(Object.entries(SPLIT_DEFAULTS)
  .map(([k, d]) => [k, GOOD[k][0](cfg?.split?.[k]) ? cfg.split[k] : d]));

/** split.check: "auto" or "off". */
export const splitCheck = (cfg) => (GOOD.check[0](cfg?.split?.check) ? cfg.split.check : CHECK_DEFAULT);

export default {
  id: 'split',
  keys: Object.keys(GOOD).map((k) => `split.${k}`),
  starterDefaults: { split: { ...SPLIT_DEFAULTS, check: CHECK_DEFAULT } },
  validate(cfg) {
    const s = cfg?.split;
    if (s === undefined) return [];
    if (!isObj(s)) return [`split ${said(s)} is not an object`];
    return Object.entries(s).filter(([k]) => !k.startsWith('_')).flatMap(([k, v]) => {
      if (!GOOD[k]) return [`split.${k} is not a setting (${Object.keys(GOOD).join(', ')})`];
      return GOOD[k][0](v) ? [] : [`split.${k} ${said(v)} is not ${GOOD[k][1]}`];
    });
  },
};
