/**
 * harness/config-schemas/hardware.mjs: studio/game.json hardware.*, the owner's own figures in place of the ones
 * harness/hardware-profile.mjs derives from the machine scan. A key that is not set keeps the derived figure.
 */
/** The profile's keys. Everything that reads or sets a figure uses these names. */
export const ENVELOPE_KEYS = Object.freeze([
  'maxDotnetWorkers', 'maxParallelUnityGates', 'maxConcurrentSubagents', 'recommendedQualityPreset',
]);
export const QUALITY_PRESETS = Object.freeze(['best-graphics', 'high', 'standard', 'mobile-light', 'pixel-crisp']);

const said = (v) => String(JSON.stringify(v)).slice(0, 40);
const MOST = { maxDotnetWorkers: 64, maxParallelUnityGates: 2, maxConcurrentSubagents: 32 };

export default {
  id: 'hardware',
  keys: ENVELOPE_KEYS.map((k) => `hardware.${k}`),
  starterDefaults: {},
  validate(cfg) {
    const h = cfg?.hardware;
    if (h === undefined) return [];
    if (!h || typeof h !== 'object' || Array.isArray(h)) return [`hardware ${said(h)} is not an object`];
    const out = Object.entries(MOST).filter(([k, max]) => h[k] !== undefined && !(Number.isInteger(h[k]) && h[k] >= 1 && h[k] <= max))
      .map(([k, max]) => `hardware.${k} ${said(h[k])} is not a whole number from 1 to ${max}`);
    const preset = h.recommendedQualityPreset;
    if (preset !== undefined && !QUALITY_PRESETS.includes(preset)) {
      out.push(`hardware.recommendedQualityPreset ${said(preset)} is not one of ${QUALITY_PRESETS.join(', ')}`);
    }
    const odd = Object.keys(h).filter((k) => !k.startsWith('_') && !ENVELOPE_KEYS.includes(k));
    return [...out, ...odd.map((k) => `hardware.${k} is not a setting (${ENVELOPE_KEYS.join(', ')})`)];
  },
};
