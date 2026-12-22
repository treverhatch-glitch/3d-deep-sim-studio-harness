/**
 * harness/hardware-profile.mjs: what this machine can carry, from the machine scan (cores, total RAM, graphics card:
 * harness/machine.mjs, kept 15 minutes). Free RAM and free disk are not in it: whatever starts work reads those itself
 * (harness/pipelines/lane-hardware/core.mjs).
 *   hardwareProfile({ root, env })  ->  { probedAt, host, derivedEnvelope, coreAllocations, missing, set }
 *   saveHardwareProfile({ root })   the same with the disk's kind, in .studio/hardware-profile.json
 *   agentCap, agentRoom, dotnetCap  the ceilings as the schedulers ask for them: { max, why }, max null = no ceiling
 * derivedEnvelope has exactly the keys of ENVELOPE_KEYS. studio/game.json hardware.<key> replaces a derived figure
 * (harness/config-schemas/hardware.mjs). A figure the scan does not have counts as the smallest machine.
 */
import fs from 'node:fs';
import path from 'node:path';
import { configuredEngines } from './engine-tracks.mjs';
import { REPO_ROOT } from './event.mjs';
import { readJson, writeJson } from './fsafe.mjs';
import { machineProfile, mainGpu } from './heavy-budget.mjs';
import { defaultRun, scanOff } from './machine.mjs';
import { PLANNING_ROLES } from './planning-roles.mjs';
import { readRamTrace, traceP90 } from './ram-trace.mjs';
import { activeBuildersCount } from './stage-reserve.mjs';
import { ENVELOPE_KEYS, QUALITY_PRESETS } from './config-schemas/hardware.mjs';

/** osGb: kept for the system and one editor. A second engine gate needs twoGateGb in all (its live floors come on top). */
const RULE = Object.freeze({ osGb: 8, workerGb: 4, subagentGb: 6, maxSubagents: 8, twoGateGb: 24, twoGateCores: 4 });
/** The least video memory for a preset, best first; an unknown card gets "standard". */
const PRESET_VRAM = Object.freeze([[8, 'best-graphics'], [6, 'high'], [2, 'standard'], [0, 'mobile-light']]);

/** GB one engine test worker takes until ram-trace has this many samples of it. */
const WORKER = Object.freeze({ defaultGb: 5.5, minSamples: 5 });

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

/**
 * The logical threads each kind of work gets, as lists that do not overlap where there are threads enough: the system's
 * reserve, one per test worker, the rest shared by the engine gates. Pure.
 */
export function coreAllocations({ logicalThreads = null } = {}, { maxDotnetWorkers = 1, maxParallelUnityGates = 1 } = {}) {
  const n = pos(logicalThreads) ?? 1;
  const gates = Math.max(1, maxParallelUnityGates);
  const reserve = n >= 8 ? 2 : n >= 4 ? 1 : 0;
  const pool = clamp(Math.min(maxDotnetWorkers, n - reserve - gates), 1, n);
  const each = Math.max(1, Math.floor((n - reserve - pool) / gates));
  const ids = (from, count) => Array.from({ length: count }, (_, i) => Math.min(n - 1, from + i));
  const out = {};
  for (let g = 0; g < gates; g += 1) out[`unityGate${g}`] = ids(g * each, each);
  return { ...out, dotnetShardPool: ids(n - reserve - pool, pool), osReserve: ids(n - reserve, reserve) };
}

/** The arguments that hold a process to its share. A process cannot be pinned from Node on Windows, so its workers are capped. */
export const workerArgs = (runner, cores) => (runner === 'engine' ? ['-job-worker-count', String(Math.max(1, cores - 1))]
  : [`-m:${Math.max(1, cores)}`]);

/** GB of one engine test worker: the largest p90 the RAM traces hold (5 samples or more), else the default. */
function workerRam(root) {
  const dir = path.join(root, '.studio', 'engine');
  const engines = fs.existsSync(dir) ? fs.readdirSync(dir).map((n) => /^(.+)-ram-trace\.json$/.exec(n)?.[1]).filter(Boolean) : [];
  const p90 = engines.flatMap((e) => ['play', 'edit'].map((s) => traceP90(readRamTrace(root, e), s)))
    .filter((x) => x?.samples >= WORKER.minSamples);
  return p90.length ? { gb: Math.max(...p90.map((x) => x.p90)), source: 'measured' } : { gb: WORKER.defaultGb, source: 'not measured' };
}

/** The profile now. machine: a scan given by a test. set: the keys the studio's own setting decided. */
export function hardwareProfile({ root = REPO_ROOT, env = process.env, machine } = {}) {
  const p = machineProfile(root, { env, machine });
  const card = mainGpu(p);
  const ram = workerRam(root);
  const host = { physicalCores: pos(p?.cores?.physical) ?? (pos(p?.cores?.logical) ? Math.ceil(p.cores.logical / 2) : null),
    logicalThreads: pos(p?.cores?.logical), totalRamGb: pos(p?.ram?.totalGb),
    gpu: card ? { name: card.name || null, vramGb: Number(card.vramGb) } : null, measuredUnityWorkerRamGb: ram.gb,
      workerRamSource: ram.source };
  const missing = ['physicalCores', 'totalRamGb', 'gpu'].filter((k) => host[k] === null);
  const own = readJson(path.join(root, 'studio', 'game.json'), null)?.hardware || {};
  const set = ENVELOPE_KEYS.filter((k) => own[k] !== undefined);
  const derivedEnvelope = { ...deriveEnvelope(host), ...Object.fromEntries(set.map((k) => [k, own[k]])) };
  return { probedAt: p?.at || null, host, derivedEnvelope, coreAllocations: coreAllocations(host, derivedEnvelope), missing, set };
}

/** No engine configured. An unreadable studio/game.json counts as one: it does not lift a ceiling. */
function engineless(root) {
  const file = path.join(root, 'studio', 'game.json');
  return configuredEngines({ root }).length === 0 && (!fs.existsSync(file) || readJson(file, null) !== null);
}

/**
 * One ceiling: { max, why }. The owner's figure always binds. With the machine scan off a derived figure says nothing: null.
 * The derived number of builders is for lanes that carry an engine editor (RULE.osGb, RULE.subagentGb), so with no engine
 * configured it is null as well: the live RAM and disk guards hold the builders.
 */
function capOf(key, { root = REPO_ROOT, env = process.env, machine } = {}) {
  const p = hardwareProfile({ root, env, machine });
  const max = p.derivedEnvelope[key];
  if (p.set.includes(key)) return { max, why: `studio/game.json hardware.${key} is ${max}` };
  if (machine === undefined && scanOff(env)) return { max: null, why: 'the machine scan is off' };
  if (key === 'maxConcurrentSubagents' && engineless(root)) {
    const why = `no engine is configured, so only live RAM and disk limit the builders; studio/game.json hardware.${key} sets a ceiling`;
    return { max: null, why };
  }
  const unknown = p.missing.filter((k) => k !== 'gpu');
  const not = unknown.length ? ` (not known: ${unknown.join(', ')})` : '';
  return { max, why: `${max} for this machine${not}; studio/game.json hardware.${key} sets it` };
}
export const agentCap = (o) => capOf('maxConcurrentSubagents', o);
/** Work that takes no builder's place, as activeBuildersCount leaves it out. */
const NO_PLACE = /^(?:qa|qa-.*|.*playtester|.*reviewer)$/i;
/** May one more builder start beside the ones running? { ok, reason, why } or null: not a builder, or no figure to hold it to. */
export function agentRoom({ root = REPO_ROOT, env = process.env, role = '', active = null, machine } = {}) {
  if (PLANNING_ROLES.has(String(role).toLowerCase()) || NO_PLACE.test(role)) return null;
  const { max, why } = agentCap({ root, env, machine });
  if (max === null) return null;
  const n = Number.isInteger(active) ? active : activeBuildersCount(root);
  if (n === null) return { ok: false, reason: 'unknown_agents', why: 'unknown_agents: the running builders could not be counted' };
  if (n < max) return { ok: true, reason: '', why: '' };
  return { ok: false, reason: 'agent_cap', why: `agent_cap: ${n} builder(s) run, the most at once is ${why}` };
}
export const dotnetCap = (o) => capOf('maxDotnetWorkers', o);

/** nvme | ssd | hdd of the disk that holds root, or null when the system does not say. */
export function diskTier(root, { platform = process.platform, run = defaultRun } = {}) {
  try {
    if (platform === 'win32') {
      const letter = path.parse(path.resolve(root)).root.slice(0, 1);
      const ps = `Get-Partition -DriveLetter ${letter} | Get-Disk | Get-PhysicalDisk | ForEach-Object { "$($_.BusType)|$($_.MediaType)" }`;
      const r = run('powershell', ['-NoProfile', '-Command', ps]);
      if (!r.ok) throw new Error(r.why);
      const said = r.stdout;
      return /NVMe/i.test(said) ? 'nvme' : /SSD/i.test(said) ? 'ssd' : /HDD/i.test(said) ? 'hdd' : null;
    }
    if (platform !== 'linux') return null;
    const { dev } = fs.statSync(root);
    const at = fs.realpathSync(`/sys/dev/block/${dev >> 8}:${dev & 0xff}`);
    const disk = [at, path.dirname(at)].find((d) => fs.existsSync(path.join(d, 'queue', 'rotational')));
    if (!disk) return null;
    if (/^nvme/.test(path.basename(disk))) return 'nvme';
    // A virtual disk reports what its host chose to say, so it is left unknown.
    if (/^(?:vd|xvd|loop|dm-)/.test(path.basename(disk))) return null;
    return fs.readFileSync(path.join(disk, 'queue', 'rotational'), 'utf8').trim() === '1' ? 'hdd' : 'ssd';
  } catch (err) {
    process.stderr.write(`[hardware-profile] the disk's kind is not known: ${err.message}\n`);
    return null;
  }
}

export const PROFILE_REL = '.studio/hardware-profile.json';
const DAY = 86400000;
/** The profile, kept in PROFILE_REL. It is written again when a figure changed; the disk's kind is asked once a day. */
export function saveHardwareProfile({ root = REPO_ROOT, env = process.env, machine, now = Date.now(), tier = diskTier } = {}) {
  const file = path.join(root, PROFILE_REL);
  const was = readJson(file, null);
  const p = hardwareProfile({ root, env, machine });
  const fresh = now - Date.parse(was?.savedAt || '') < DAY;
  const next = { schemaVersion: '1.0.0', ...p, host: { ...p.host, disk: { tier: fresh ? was.host?.disk?.tier ?? null : tier(root) } } };
  const facts = ({ savedAt: _s, probedAt: _p, ...rest }) => JSON.stringify(rest);
  if (fresh && facts(was) === facts(next)) return was;
  const saved = { ...next, savedAt: new Date(now).toISOString() };
  writeJson(file, saved);
  return saved;
}

/** What is wrong with a saved profile's shape. A free RAM or free disk figure in it is wrong: those are read when work starts. */
export function profileProblems(p) {
  const out = [];
  const say = (ok, text) => { if (!ok) out.push(text); };
  const whole = (x, lo) => Number.isInteger(x) && x >= lo;
  const orNull = (x) => x === null || pos(x) !== null;
  say(p?.schemaVersion === '1.0.0', 'schemaVersion is not 1.0.0');
  for (const k of ['physicalCores', 'logicalThreads', 'totalRamGb']) say(orNull(p?.host?.[k]), `host.${k} is not a number or null`);
  say(p?.host?.gpu === null || orNull(p?.host?.gpu?.vramGb), 'host.gpu is not { name, vramGb } or null');
  say([null, 'nvme', 'ssd', 'hdd'].includes(p?.host?.disk?.tier), 'host.disk.tier is not nvme, ssd, hdd or null');
  say(pos(p?.host?.measuredUnityWorkerRamGb) !== null, 'host.measuredUnityWorkerRamGb is not a number');
  const e = p?.derivedEnvelope || {};
  say(JSON.stringify(Object.keys(e)) === JSON.stringify(ENVELOPE_KEYS),
    `derivedEnvelope does not have exactly ${ENVELOPE_KEYS.join(', ')}`);
  for (const k of ENVELOPE_KEYS.slice(0, 3)) say(whole(e[k], 1), `derivedEnvelope.${k} is not a whole number of 1 or more`);
  say(QUALITY_PRESETS.includes(e.recommendedQualityPreset), 'derivedEnvelope.recommendedQualityPreset is not a preset');
  const lists = Object.entries(p?.coreAllocations || {});
  say(lists.length >= 3 && lists.every(([, l]) => Array.isArray(l) && l.every((c) => whole(c, 0))),
    'coreAllocations is not lists of thread numbers');
  say(!/"free(?:Ram|Disk)?Gb"/.test(JSON.stringify(p ?? null)), 'a free RAM or free disk figure is kept in the profile');
  return out;
}

/** May this machine carry a second engine gate at all? { ok, gates, reason, why }; the live floors are asked after it. */
export function secondGateHardware({ root = REPO_ROOT, env = process.env, machine } = {}) {
  const { derivedEnvelope: e, missing } = hardwareProfile({ root, env, machine });
  const gates = e.maxParallelUnityGates;
  if (gates >= 2) return { ok: true, gates, reason: '', why: '' };
  const unknown = missing.length ? ` (not known: ${missing.join(', ')})` : '';
  const reason = 'HARDWARE_ONE_GATE';
  const why = `${reason}: this machine carries one engine gate${unknown}; studio/game.json hardware.maxParallelUnityGates sets it`;
  return { ok: false, gates, reason, why };
}

/** The interview's hook (harness/kickoff-interview.mjs STEPS): what the machine suggests, beside the questions it bears on. */
export const interviewStep = Object.freeze({
  id: 'hardware',
  items: Object.freeze(['audience', 'visual', 'constraints']),
  notes({ root, env, machine } = {}) {
    const { host, derivedEnvelope: e, missing } = hardwareProfile({ root, env, machine });
    const said = (v, unit = '') => (v === null ? 'unknown' : `${v}${unit}`);
    const card = host.gpu ? `${host.gpu.name} ${host.gpu.vramGb} GB` : 'graphics card unknown';
    return [`this machine: ${said(host.physicalCores)} cores, ${said(host.totalRamGb, ' GB')} RAM, ${card}`,
      `suggested quality preset: ${e.recommendedQualityPreset} (a suggestion: your answer decides)`,
      `room at a time: engine gates ${e.maxParallelUnityGates}, agents ${e.maxConcurrentSubagents}, test workers ${e.maxDotnetWorkers}`,
      ...(missing.length ? [`not known, so counted as the smallest machine: ${missing.join(', ')}`] : [])];
  },
});
