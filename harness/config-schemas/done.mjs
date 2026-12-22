/**
 * harness/config-schemas/done.mjs — studio/game.json `done.reportFromSize`: the smallest size (task add --size, 1 to 5) at
 * which a build task closes with a done report (harness/done-report.mjs). A task with no size on record is not asked.
 */
const REPORT_FROM_DEFAULT = 3;
const good = (v) => Number.isInteger(v) && v >= 1 && v <= 5;
const said = (v) => String(JSON.stringify(v)).slice(0, 40);

/** The setting in `game` (the parsed studio/game.json), or the default when it is unset or not allowed. */
export const reportFromSize = (game) => (good(game?.done?.reportFromSize) ? game.done.reportFromSize : REPORT_FROM_DEFAULT);

export default {
  id: 'done',
  keys: ['done.reportFromSize'],
  starterDefaults: { done: { reportFromSize: REPORT_FROM_DEFAULT } },
  validate(cfg) {
    const d = cfg?.done;
    if (d === undefined) return [];
    if (!d || typeof d !== 'object' || Array.isArray(d)) return [`done ${said(d)} is not an object`];
    return Object.entries(d).filter(([k]) => !k.startsWith('_')).flatMap(([k, v]) => {
      if (k !== 'reportFromSize') return [`done.${k} is not a setting (reportFromSize)`];
      return good(v) ? [] : [`done.reportFromSize ${said(v)} is not a whole number from 1 to 5`];
    });
  },
};
