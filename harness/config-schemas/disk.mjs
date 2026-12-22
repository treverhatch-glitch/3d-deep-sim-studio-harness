/**
 * harness/config-schemas/disk.mjs: studio/game.json disk.minFreeGb, the one free-disk floor (GB; 0 turns it off): no
 * session, engine worktree or lane copy starts under it (harness/machine.mjs diskBudget, diskStop).
 */
export default {
  id: 'disk',
  keys: ['disk.minFreeGb'],
  starterDefaults: {},
  validate(cfg) {
    const v = cfg?.disk?.minFreeGb;
    return v === undefined || (typeof v === 'number' && Number.isFinite(v) && v >= 0) ? []
      : [`disk.minFreeGb ${String(JSON.stringify(v)).slice(0, 40)} is not a number of 0 or more`];
  },
};
