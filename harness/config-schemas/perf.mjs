/**
 * harness/config-schemas/perf.mjs — studio/game.json `perf`, what a running game may cost (the perf stage of the visual
 * pipeline: harness/pipelines/visual-qa/perf-budgets.mjs; in the editor StudioPerfBudgetTests.cs).
 *   perf.budgets.<quality preset>   { p95FrameMs, drawCalls, setPassCalls, textureMb, gcKbPerFrame }, each over the default
 * The preset in force is assets.qualityPreset, else the one this machine is good for (harness/hardware-profile.mjs).
 */
import { QUALITY_PRESETS } from './hardware.mjs';

export const PERF_METRICS = Object.freeze({ p95FrameMs: 'p95 frame ms', drawCalls: 'draw calls', setPassCalls: 'set-pass calls',
  textureMb: 'texture memory MB', gcKbPerFrame: 'managed KB allocated a frame' });
const FIELDS = Object.keys(PERF_METRICS);
/** Per preset, in PERF_METRICS order. The GC figure leaves room for what the test bridge itself allocates (it polls a folder). */
const ROWS = { 'best-graphics': [16.7, 3000, 400, 4096, 16], high: [16.7, 2000, 300, 3072, 16], standard: [16.7, 1500, 200, 2048, 16],
  'mobile-light': [33.4, 300, 80, 512, 8], 'pixel-crisp': [16.7, 200, 60, 512, 8] };
export const PERF_BUDGETS = Object.freeze(Object.fromEntries(Object.entries(ROWS)
  .map(([p, row]) => [p, Object.freeze(Object.fromEntries(FIELDS.map((f, i) => [f, row[i]])))])));

const isObj = (v) => Boolean(v) && typeof v === 'object' && !Array.isArray(v);
const said = (v) => String(JSON.stringify(v)).slice(0, 40);
const own = (o) => Object.entries(o).filter(([k]) => !k.startsWith('_'));

export default {
  id: 'perf',
  keys: ['perf'],
  starterDefaults: {},
  validate(cfg) {
    const p = cfg?.perf;
    if (p === undefined) return [];
    if (!isObj(p)) return [`perf ${said(p)} is not an object`];
    const out = own(p).filter(([k]) => k !== 'budgets').map(([k]) => `perf.${k} is not a setting (budgets)`);
    if (p.budgets === undefined) return out;
    if (!isObj(p.budgets)) return [...out, `perf.budgets ${said(p.budgets)} is not an object`];
    for (const [preset, b] of own(p.budgets)) {
      const at = `perf.budgets.${preset}`;
      if (!QUALITY_PRESETS.includes(preset)) out.push(`${at} is not a quality preset (${QUALITY_PRESETS.join(', ')})`);
      else if (!isObj(b)) out.push(`${at} ${said(b)} is not an object`);
      else for (const [k, v] of own(b)) {
        if (!FIELDS.includes(k)) out.push(`${at}.${k} is not a budget (${FIELDS.join(', ')})`);
        else if (!(typeof v === 'number' && Number.isFinite(v) && v > 0)) out.push(`${at}.${k} ${said(v)} is not a number over 0`);
      }
    }
    return out;
  },
};
