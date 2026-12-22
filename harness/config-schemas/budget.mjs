/**
 * harness/config-schemas/budget.mjs: studio/game.json budget.pacingMode. "enforced" (also when unset): the weekly cap, the
 * wind-down line, the spend guard and the spend breaker block. "advisory", the owner's opt-in: they warn and are logged.
 */
export default {
  id: 'budget',
  keys: ['budget.pacingMode'],
  starterDefaults: {},
  validate(cfg) {
    const v = cfg?.budget?.pacingMode;
    return v === undefined || v === 'enforced' || v === 'advisory' ? []
      : [`budget.pacingMode ${String(JSON.stringify(v)).slice(0, 40)} is not "enforced" or "advisory"`];
  },
};
