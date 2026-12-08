/**
 * harness/heavy-kinds.mjs — a studio's own job kinds for the one door (`npm run heavy -- run --kind <kind>`).
 * studio/game.json machine.kinds: { "<kind>": { ramGb, gpuGb, cpuThreads, max, diskGb, whileLand } }, every key optional.
 * Each run through the door is sampled; its peak memory is kept per kind (.studio/heavy-peaks.json, the last 10).
 * A kind with no ramGb, or whose recorded peak is higher than ramGb, uses the peak ("measured"). A kind with neither
 * is admitted alone of its kind and measured. Pure file reading: no scheduler here (heavy.mjs admits). STUDIO_RIG_LIVE:
 * heavy-budget.mjs measuredNeed, where 3 or more peaks replace ramGb either way.
 */
import path from 'node:path';
import { readJson, writeJson } from './fsafe.mjs';
import { measuredNeed, rigLive } from './heavy-budget.mjs';

const KEEP = 10;
const NAME_RE = /^[a-z0-9][a-z0-9._-]{0,40}$/i;
const pos = (v) => (v !== undefined && v !== null && v !== '' && Number.isFinite(Number(v)) && Number(v) > 0 ? Number(v) : null);

export const peaksFile = (root) => path.join(root, '.studio', 'heavy-peaks.json');

/** machine.kinds as { name: { ramGb, gpuGb, cpuThreads, max, diskGb, whileLand } } (a missing key is null). */
export function studioKinds(root) {
  const k = readJson(path.join(root, 'studio', 'game.json'), null)?.machine?.kinds;
  const out = {};
  if (!k || typeof k !== 'object') return out;
  for (const [name, c] of Object.entries(k)) {
    if (!NAME_RE.test(name) || !c || typeof c !== 'object') continue;
    out[name] = { ramGb: pos(c.ramGb), gpuGb: pos(c.gpuGb), cpuThreads: pos(c.cpuThreads), max: pos(c.max) ? Math.floor(pos(c.max)) : null, diskGb: pos(c.diskGb), whileLand: ['wait', 'run'].includes(c.whileLand) ? c.whileLand : null };
  }
  return out;
}

/** The recorded peaks of a kind, GB, newest last. */
export const peaksOf = (root, kind) => (readJson(peaksFile(root), {}) || {})[kind]?.map((r) => Number(r.gb)).filter((x) => x > 0) || [];

/** Keep one run's peak (the last 10 per kind). Never throws. */
export function recordPeak(root, kind, gb, code = null) {
  try {
    if (!(Number(gb) > 0)) return;
    const all = readJson(peaksFile(root), {}) || {};
    all[kind] = [...(Array.isArray(all[kind]) ? all[kind] : []), { gb: Math.round(Number(gb) * 100) / 100, at: Date.now(), code }].slice(-KEEP);
    writeJson(peaksFile(root), all);
  } catch { /* the next run records it */ }
}

/**
 * What a run of studio kind `kind` needs, or null when it is not a studio kind: { kind, ramGb, gpuGb, cpuThreads, max,
 * diskGb, measured, first, peakGb, runs, why }. max is 1 for a first run (no ramGb and no recorded peak).
 */
export function kindNeed(root, kind, { kinds = studioKinds(root), env = process.env } = {}) {
  const c = kinds[kind];
  if (!c) return null;
  const peaks = peaksOf(root, kind);
  const peakGb = peaks.length ? Math.ceil(Math.max(...peaks) * 10) / 10 : null;
  const measured = rigLive(env) ? measuredNeed(peaks, c.ramGb).measured : peakGb !== null && (!c.ramGb || peakGb > c.ramGb);
  const first = !c.ramGb && peakGb === null;
  const ramGb = measured ? peakGb : c.ramGb || 0;
  const why = measured ? `measured: the highest of its last ${peaks.length} run${peaks.length === 1 ? '' : 's'} is ${peakGb} GB${c.ramGb ? `, ${peakGb > c.ramGb ? 'over' : 'in place of'} the ${c.ramGb} GB set` : ''}` : first ? 'first run: it runs alone of its kind and is measured' : `set: ${c.ramGb} GB`;
  return { kind, ramGb, gpuGb: c.gpuGb || 0, cpuThreads: c.cpuThreads || 0, max: first ? 1 : c.max, diskGb: c.diskGb || 0, whileLand: c.whileLand, measured, first, peakGb, runs: peaks.length, why };
}
