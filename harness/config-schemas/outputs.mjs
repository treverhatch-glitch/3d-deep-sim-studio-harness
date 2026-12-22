/**
 * harness/config-schemas/outputs.mjs — studio/game.json `outputs`.
 *   resultCache   false turns the result cache off (harness/pipelines/result-cache.mjs): every selected test runs
 *   playPartMin   the longest one Play Mode run is meant to last (harness/test-split.mjs)
 */
export const OUTPUT_DEFAULTS = Object.freeze({ resultCache: true, playPartMin: 20 });
const RANGE = { playPartMin: [2, 240] };
const KEYS = Object.keys(OUTPUT_DEFAULTS);

const isObj = (v) => Boolean(v) && typeof v === 'object' && !Array.isArray(v);
const said = (v) => String(JSON.stringify(v)).slice(0, 60);

/** outputs.* laid over the defaults. */
export const outputsOfConfig = (cfg) => ({ ...OUTPUT_DEFAULTS, ...(isObj(cfg?.outputs) ? cfg.outputs : {}) });

export default {
  id: 'outputs',
  keys: ['outputs'],
  starterDefaults: {},
  validate(cfg) {
    const o = cfg?.outputs;
    if (o === undefined) return [];
    if (!isObj(o)) return [`outputs ${said(o)} is not an object`];
    const out = Object.keys(o).filter((k) => !k.startsWith('_') && !KEYS.includes(k))
      .map((k) => `outputs.${k} is not a setting (${KEYS.join(', ')})`);
    if (![undefined, true, false].includes(o.resultCache)) out.push(`outputs.resultCache ${said(o.resultCache)} is not true or false`);
    for (const [k, [lo, hi]] of Object.entries(RANGE)) {
      const v = o[k] === undefined ? lo : o[k];
      if (!(typeof v === 'number' && v >= lo && v <= hi)) out.push(`outputs.${k} ${said(v)} is not a number from ${lo} to ${hi}`);
    }
    return out;
  },
};
