/**
 * harness/hardware-profile.mjs: what this machine can carry, from the machine scan (cores, total RAM, graphics card:
 * harness/machine.mjs, kept 15 minutes). Free RAM and free disk are not in it: whatever starts work reads those itself
 * (harness/pipelines/lane-hardware/core.mjs).
 *   hardwareProfile({ root, env })  ->  { probedAt, host, derivedEnvelope, missing, set }
 * derivedEnvelope has exactly the keys of ENVELOPE_KEYS. studio/game.json hardware.<key> replaces a derived figure
 * (harness/config-schemas/hardware.mjs). A figure the scan does not have counts as the smallest machine.
 */
import path from 'node:path';
import { REPO_ROOT } from './event.mjs';
import { readJson } from './fsafe.mjs';
import { machineProfile, mainGpu } from './heavy-budget.mjs';

export const ENVELOPE_KEYS = Object.freeze(['maxDotnetWorkers', 'maxParallelUnityGates', 'maxConcurrentSubagents', 'recommendedQualityPreset']);
export const QUALITY_PRESETS = Object.freeze(['best-graphics', 'high', 'standard', 'mobile-light', 'pixel-crisp']);

/** osGb: kept for the system and one editor. A second engine gate needs twoGateGb in all (its live floors come on top). */
const RULE = Object.freeze({ osGb: 8, workerGb: 4, subagentGb: 6, maxSubagents: 8, twoGateGb: 24, twoGateCores: 4 });
/** The least video memory for a preset, best first; an unknown card gets "standard". */
const PRESET_VRAM = Object.freeze([[8, 'best-graphics'], [6, 'high'], [2, 'standard'], [0, 'mobile-light']]);

const pos = (x) => (Number.isFinite(Number(x)) && Number(x) > 0 ? Number(x) : null);
const clamp = (x, lo, hi) => Math.max(lo, Math.min(hi, Math.floor(x)));

/** The figures derived from a host ({ physicalCores, totalRamGb, gpu }), pure. */
export function deriveEnvelope({ physicalCores = null, totalRamGb = null, gpu = null } = {}) {
  const cores = pos(physicalCores) ?? 1;
  const ram = pos(totalRamGb) ?? 0;
  const vram = pos(gpu?.vramGb);
  return {
    maxDotnetWorkers: clamp(Math.min(cores - 2, ram / RULE.workerGb), 1, 64),
    // 0.5: a machine sold as 24 GB reports a little less.
    maxParallelUnityGates: ram + 0.5 >= RULE.twoGateGb && cores >= RULE.twoGateCores ? 2 : 1,
    maxConcurrentSubagents: clamp(Math.min(cores, (ram + 0.5 - RULE.osGb) / RULE.subagentGb), 1, RULE.maxSubagents),
    recommendedQualityPreset: vram === null ? 'standard' : PRESET_VRAM.find(([gb]) => vram + 0.5 >= gb)[1],
  };
}

/** The profile now. machine: a scan given by a test. set: the keys the studio's own setting decided. */
export function hardwareProfile({ root = REPO_ROOT, env = process.env, machine } = {}) {
  const p = machineProfile(root, { env, machine });
  const card = mainGpu(p);
  const host = { physicalCores: pos(p?.cores?.physical) ?? (pos(p?.cores?.logical) ? Math.ceil(p.cores.logical / 2) : null),
    logicalThreads: pos(p?.cores?.logical), totalRamGb: pos(p?.ram?.totalGb), gpu: card ? { name: card.name || null, vramGb: Number(card.vramGb) } : null };
  const missing = ['physicalCores', 'totalRamGb', 'gpu'].filter((k) => host[k] === null);
  const own = readJson(path.join(root, 'studio', 'game.json'), null)?.hardware || {};
  const set = ENVELOPE_KEYS.filter((k) => own[k] !== undefined);
  const derivedEnvelope = { ...deriveEnvelope(host), ...Object.fromEntries(set.map((k) => [k, own[k]])) };
  return { probedAt: p?.at || null, host, derivedEnvelope, missing, set };
}

/** May this machine carry a second engine gate at all? { ok, gates, reason, why }; the live floors are asked after it. */
export function secondGateHardware({ root = REPO_ROOT, env = process.env, machine } = {}) {
  const { derivedEnvelope: e, missing } = hardwareProfile({ root, env, machine });
  const gates = e.maxParallelUnityGates;
  if (gates >= 2) return { ok: true, gates, reason: '', why: '' };
  const unknown = missing.length ? ` (not known: ${missing.join(', ')})` : '';
  return { ok: false, gates, reason: 'HARDWARE_ONE_GATE',
    why: `HARDWARE_ONE_GATE: this machine carries one engine gate at a time${unknown}; studio/game.json hardware.maxParallelUnityGates sets it` };
}

/** The interview's hook (harness/kickoff-interview.mjs STEPS): what the machine suggests, beside the questions it bears on. */
export const interviewStep = Object.freeze({
  id: 'hardware',
  items: Object.freeze(['audience', 'visual', 'constraints']),
  notes({ root, env, machine } = {}) {
    const { host, derivedEnvelope: e, missing } = hardwareProfile({ root, env, machine });
    const said = (v, unit = '') => (v === null ? 'unknown' : `${v}${unit}`);
    return [`this machine: ${said(host.physicalCores)} cores, ${said(host.totalRamGb, ' GB')} RAM, ${host.gpu ? `${host.gpu.name} ${host.gpu.vramGb} GB` : 'graphics card unknown'}`,
      `suggested quality preset: ${e.recommendedQualityPreset} (a suggestion: your answer decides)`,
      `room for ${e.maxParallelUnityGates} engine gate(s), ${e.maxConcurrentSubagents} agents and ${e.maxDotnetWorkers} test workers at a time`,
      ...(missing.length ? [`not known, so counted as the smallest machine: ${missing.join(', ')}`] : [])];
  },
});
