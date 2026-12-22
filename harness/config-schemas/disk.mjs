/**
 * harness/config-schemas/disk.mjs: studio/game.json `disk`, the two free-disk settings in GB (harness/disk-floor.mjs):
 *   hardFloorGb  the hard floor: under it no session and no heavy job starts, a train's land run included (10; 0 turns it off)
 *   minFreeGb    the budget for new copies: under it no engine worktree, lane copy or second gate starts (unset:
 *                STUDIO_DISK_MIN_FREE_GB, else the larger of 20 GB and 5% of the disk; 0 turns it off). It holds nothing else.
 */
const KEYS = ['hardFloorGb', 'minFreeGb'];

export default {
  id: 'disk',
  keys: KEYS.map((k) => `disk.${k}`),
  starterDefaults: {},
  validate(cfg) {
    return KEYS.map((k) => [k, cfg?.disk?.[k]])
      .filter(([, v]) => v !== undefined && !(typeof v === 'number' && Number.isFinite(v) && v >= 0))
      .map(([k, v]) => `disk.${k} ${String(JSON.stringify(v)).slice(0, 40)} is not a number of 0 or more`);
  },
};
