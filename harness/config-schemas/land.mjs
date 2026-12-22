/**
 * harness/config-schemas/land.mjs — train.* in studio/game.json: how builders start beside a land run and how long a land
 * run may wait. builderMarginGb, smallBuilderGb and builderWindowMin are read by harness/pipelines/lane-hardware/
 * land-builder.mjs; landWait.* by harness/land-waits.mjs (minutes a run waits for RAM do not count in its limit) and
 * harness/ram-hogs.mjs. ENGINE_VERSION_FILES: the file each engine keeps its version in (harness/compile-reuse.mjs).
 */
export const LAND_DEFAULTS = Object.freeze({
  builderWindowMin: 5, // how long the next automatic train waits for queued builder starts after a train ended (0: never)
  builderMarginGb: 2, // the free RAM left over when a small builder starts beside a land run
  smallBuilderGb: 1, // a session of this size or less is a small builder
});
export const LAND_WAIT_DEFAULTS = Object.freeze({
  maxMin: 240, // the most minutes of waiting for RAM one run may leave out of its limit
  hogAlertMin: 15, // after this long the largest other processes go to the Studio Status
  importIdleMin: 5, // an import with no new line for this long is no longer going on
  importMaxMin: 120, // the most minutes an import may add to a limit
});
export const ENGINE_VERSION_FILES = Object.freeze({ unity: 'ProjectSettings/ProjectVersion.txt' });

const RANGE = { builderWindowMin: [0, 5], builderMarginGb: [1, 64], smallBuilderGb: [0.1, 4] };
const WAIT_RANGE = { maxMin: [0, 720], hogAlertMin: [1, 720], importIdleMin: [1, 60], importMaxMin: [0, 480] };

const said = (v) => String(JSON.stringify(v)).slice(0, 40);
const isObj = (v) => Boolean(v) && typeof v === 'object' && !Array.isArray(v);
const fits = (v, [lo, hi]) => typeof v === 'number' && Number.isFinite(v) && v >= lo && v <= hi;
/** The defaults with every value of `given` that fits its range. A bad one is a config error (validate) and is not used. */
const over = (base, given, range) => Object.fromEntries(Object.entries(base)
  .map(([k, d]) => [k, isObj(given) && fits(given[k], range[k]) ? given[k] : d]));

/** train.* as the harness uses it: { builderWindowMin, builderMarginGb, smallBuilderGb, landWait: { ... } }. */
export function landSettings(cfg = {}) {
  const t = cfg?.train;
  return { ...over(LAND_DEFAULTS, t, RANGE), landWait: over(LAND_WAIT_DEFAULTS, t?.landWait, WAIT_RANGE) };
}

const problems = (at, obj, range) => Object.entries(range).filter(([k, r]) => obj[k] !== undefined && !fits(obj[k], r))
  .map(([k, [lo, hi]]) => `${at}.${k} ${said(obj[k])} is not a number from ${lo} to ${hi}`);

export default {
  id: 'land',
  keys: [...Object.keys(RANGE).map((k) => `train.${k}`), 'train.landWait'],
  starterDefaults: {},
  validate(cfg) {
    const t = cfg?.train;
    if (t === undefined) return [];
    if (!isObj(t)) return [`train ${said(t)} is not an object`];
    const w = t.landWait;
    const out = problems('train', t, RANGE);
    if (w === undefined) return out;
    if (!isObj(w)) return [...out, `train.landWait ${said(w)} is not an object`];
    const odd = Object.keys(w).filter((k) => !k.startsWith('_') && !(k in WAIT_RANGE));
    return [...out, ...problems('train.landWait', w, WAIT_RANGE),
      ...odd.map((k) => `train.landWait.${k} is not a setting (${Object.keys(WAIT_RANGE).join(', ')})`)];
  },
};
