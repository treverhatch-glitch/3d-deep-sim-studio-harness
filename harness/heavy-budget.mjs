/**
 * harness/heavy-budget.mjs — the machine:heavy lock as a budgeted pool, test workers and agent sessions sized to the
 * machine, and the out-of-memory retry. Imports only machine.mjs (a leaf).
 *
 * Reads the last scan (.studio/machine.json), never scans; ignores one older than STUDIO_MACHINE_MAX_AGE_MIN (15). No
 * scan (or STUDIO_MACHINE_SCAN=off): one slot and the STUDIO_RAM_FLOOR_GB floor. A claim must fit every area it names:
 *   RAM  free (Windows: commit headroom) minus STUDIO_RESERVE_RAM_GB (default max(4, 10% of RAM))
 *   GPU  free VRAM minus STUDIO_GPU_RESERVE_GB (2.5 if it drives the display, else 0); CPU  threads within
 *        1.5 x logical cores
 *   slots  STUDIO_HEAVY_SLOTS (default min(RAM / 10 GB, cores / 4), 1..6)
 * A claim bigger than its area runs alone; GPU-only claims use no slot (STUDIO_GPU_AREA=off: plain claims).
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { readMachine, memNow, memHeadroomGb } from './machine.mjs';
import { pidAlive as aliveP, readJson } from './fsafe.mjs';
import { isOff as off, num, r1, switchOf } from './helpers.mjs';
import { trainRam } from './train-ram.mjs';


/** Default claims per job kind; studio/machine-budget.json "jobs": { "<kind>": { ramGb, cpuThreads, vramGb, gpuOnly } } overrides. */
export const JOB_KINDS = {
  verify: { ramGb: null, cpuThreads: null, vramGb: 0, gpuOnly: false, what: 'game verify: 1 GB + 0.45 GB per test worker' },
  unity: { ramGb: 8, cpuThreads: 4, vramGb: 2, gpuOnly: false, what: 'Unity editor run' },
  'browser-playtest': { ramGb: 5, cpuThreads: 2, vramGb: 1, gpuOnly: false, what: 'browser playtest' },
  'gpu-playtest': { ramGb: 2, cpuThreads: 1, vramGb: 1, gpuOnly: true, what: 'GPU playtest' },
  'blender-preview': { ramGb: 2, cpuThreads: 1, vramGb: 1, gpuOnly: true, what: 'Blender preview render' },
  'asset-roundtrip': { ramGb: 1, cpuThreads: 1, vramGb: 0, gpuOnly: false, what: 'asset export/re-import round trip' },
  heavy: { ramGb: 4, cpuThreads: 2, vramGb: 0, gpuOnly: false, what: 'heavy command' },
  // With no GPU in the scan these are CPU jobs like the rest (a slot); with one, gpuAreaClaim moves them.
  'unity-bake': { ramGb: 8, cpuThreads: 4, vramGb: 4, gpuOnly: false, what: 'Unity lightmap bake' },
  'unity-visual': { ramGb: 8, cpuThreads: 4, vramGb: 2, gpuOnly: false, what: 'Unity graphics test run' },
  'build-clip': { ramGb: 3, cpuThreads: 2, vramGb: 0, gpuOnly: false, what: 'playable build and clip after a landing' },
  // An art bake (lightmap, texture, mesh or atlas bake run by an art pass), whatever tool runs it. A fixed claim like
  // Unity's (rig kind "art"); `minutes` is what the Line Producer expects. Data: studio/machine-budget.json "jobs".
  'art-bake': { ramGb: 6, cpuThreads: 4, vramGb: 0, gpuOnly: false, minutes: 20, what: 'art bake' },
  // The after-land tour and the post-land build share the exclusive claim GPU_CLAIM (CAP_GROUPS): one at a time.
  'post-land-build': { ramGb: 3, cpuThreads: 2, vramGb: 0, gpuOnly: false, what: 'post-land build' },
  'after-land-tour': { ramGb: 5, cpuThreads: 2, vramGb: 1, gpuOnly: false, what: 'after-land tour' },
};
/** The exclusive claim both the after-land tour and the post-land build take: at most one holder across both kinds. */
export const GPU_CLAIM = 'machine:gpu';
/** Per-kind concurrency caps (more slots never mean two Unity editors at once unless the owner sets it); others: none. */
export const MAX_CONCURRENT = { unity: 1, 'browser-playtest': 1, blender: 1, [GPU_CLAIM]: 1 };
/**
 * Kinds that share one per-kind cap: every Unity editor run counts as "unity", the harness's own Blender jobs as
 * "blender" (an interactive Blender someone opened is never counted, closed or touched), the landing clip as
 * "browser-playtest", the post-land build and the after-land tour as GPU_CLAIM ("machine:gpu").
 */
export const CAP_GROUPS = { 'unity-bake': 'unity', 'unity-visual': 'unity', 'blender-preview': 'blender', 'asset-roundtrip': 'blender', 'build-clip': 'browser-playtest', 'post-land-build': GPU_CLAIM, 'after-land-tour': GPU_CLAIM };
export const capGroup = (kind) => CAP_GROUPS[kind] || kind;
/** The kind shares a cap with others (it is in a group, or names one). */
export const isGrouped = (kind) => Boolean(CAP_GROUPS[kind]) || Object.values(CAP_GROUPS).includes(kind);
/**
 * Jobs that are mostly GPU work. When the scan shows a GPU (and STUDIO_GPU_AREA isn't off), these claim VRAM plus a small
 * RAM and CPU share instead of a machine:heavy slot. `browser` kinds only when the browser runs with GPU flags
 * (STUDIO_BROWSER_GPU on, or auto with a GPU); with them off Chromium renders on the CPU (SwiftShader) and the job
 * keeps its slot. studio/machine-budget.json "gpuJobs": { "<kind>": { ramGb, cpuThreads, vramGb } } overrides.
 */
export const GPU_AREA_KINDS = {
  'browser-playtest': { ramGb: 5, cpuThreads: 1, vramGb: 1, browser: true },
  'gpu-playtest': { ramGb: 2, cpuThreads: 1, vramGb: 1, browser: true },
  'blender-preview': { ramGb: 2, cpuThreads: 1, vramGb: 1 },
  'asset-roundtrip': { ramGb: 1, cpuThreads: 1, vramGb: 0.5 },
  'unity-bake': { ramGb: 8, cpuThreads: 2, vramGb: 4 },
  'unity-visual': { ramGb: 8, cpuThreads: 2, vramGb: 2 },
  'build-clip': { ramGb: 3, cpuThreads: 1, vramGb: 0.5, browser: true },
};
/**
 * STUDIO_BROWSER_GPU=on|off|auto (default off): { on, mode, why }. auto = on when the machine scan shows a GPU. The
 * flags themselves (qa/chromium.mjs browserGpuFlags) are UNVERIFIED on the owner's PC: opt-in.
 */
export function browserGpuMode(env = process.env, profile = null) {
  const raw = String(env.STUDIO_BROWSER_GPU || '').trim().toLowerCase();
  const mode = /^(on|1|true|yes)$/.test(raw) ? 'on' : raw === 'auto' ? 'auto' : 'off';
  if (mode === 'on') return { on: true, mode, why: 'STUDIO_BROWSER_GPU=on' };
  if (mode === 'off') return { on: false, mode, why: raw ? `STUDIO_BROWSER_GPU=${raw}` : 'STUDIO_BROWSER_GPU is off by default' };
  const g = mainGpu(profile);
  return g ? { on: true, mode, why: `STUDIO_BROWSER_GPU=auto and the machine scan shows ${g.name || 'a GPU'}` } : { on: false, mode, why: `STUDIO_BROWSER_GPU=auto and the machine scan shows no GPU${profile ? '' : ' (no scan)'}` };
}
/**
 * The GPU-area claim for `kind`, or { claim: null, why } when the job keeps its plain claim (no GPU or no scan,
 * STUDIO_GPU_AREA=off, a browser job with GPU flags off, or a kind that isn't mostly GPU).
 */
export function gpuAreaClaim(kind, { root = process.cwd(), env = process.env, profile = null } = {}) {
  if (!GPU_AREA_KINDS[kind]) return { claim: null, why: '' };
  const g = mainGpu(profile);
  if (!profile || !g) return { claim: null, why: profile ? 'no GPU in the machine scan' : 'no machine scan' };
  if (off(env.STUDIO_GPU_AREA)) return { claim: null, why: 'STUDIO_GPU_AREA=off' };
  const own = budgetConfig(root).gpuJobs;
  const base = { ...GPU_AREA_KINDS[kind], ...(own && typeof own === 'object' && own[kind] && typeof own[kind] === 'object' ? own[kind] : {}) };
  let why = `mostly GPU work and the scan shows ${g.name || 'a GPU'}`;
  if (base.browser) {
    const b = browserGpuMode(env, profile);
    if (!b.on) return { claim: null, why: `the browser renders on the CPU (${b.why})` };
    why = `the browser runs with GPU flags (${b.why})`;
  }
  return { claim: { ramGb: Number(base.ramGb) || 0, cpuThreads: Number(base.cpuThreads) || 0, gpu: Number(base.vramGb) > 0 ? { vramGb: Number(base.vramGb) } : null, gpuOnly: true, area: 'gpu' }, why };
}
/**
 * How many jobs of `kind` may run at once: STUDIO_HEAVY_MAX_<KIND> (kind upper-cased, - as _), else
 * studio/machine-budget.json "maxConcurrent": { "<kind>": n }, else MAX_CONCURRENT. null: no cap (0, off or none).
 */
export function maxConcurrent(kind, { root = process.cwd(), env = process.env } = {}) {
  const v = env[`STUDIO_HEAVY_MAX_${String(kind).toUpperCase().replace(/[^A-Z0-9]+/g, '_')}`];
  const cfg = budgetConfig(root).maxConcurrent;
  const raw = v !== undefined && v !== '' ? v : cfg && typeof cfg === 'object' && kind in cfg ? cfg[kind] : MAX_CONCURRENT[kind];
  if (raw === undefined || raw === null || off(raw) || /^none$/i.test(String(raw))) return null;
  const n = Math.floor(Number(raw));
  return Number.isFinite(n) && n > 0 ? n : null;
}
/** 3.41 (c): did someone set the cap of `kind` (STUDIO_HEAVY_MAX_<KIND>, or "maxConcurrent" in studio/machine-budget.json)? */
export function capSet(kind, { root = process.cwd(), env = process.env } = {}) {
  const v = env[`STUDIO_HEAVY_MAX_${String(kind).toUpperCase().replace(/[^A-Z0-9]+/g, '_')}`];
  const cfg = budgetConfig(root).maxConcurrent;
  return (v !== undefined && v !== '') || Boolean(cfg && typeof cfg === 'object' && kind in cfg);
}
export const WORKER_GB = (env = process.env) => Math.max(0.05, num(env.STUDIO_TEST_WORKER_GB, 0.45));

/** Every Unity editor kind (unity, unity-bake, unity-visual: the "unity" cap group). */
export const isUnityKind = (kind) => capGroup(kind) === 'unity';
/**
 * The free-RAM floor a Unity editor run waits for before it starts: STUDIO_UNITY_MIN_FREE_GB (default 12; 0 or off:
 * none), never more than 60% of the machine's RAM (a 16 GB machine waits for 9.6 GB). A run that starts with too little
 * free RAM beside a web verify aborts. { gb, setGb, capGb, totalGb, why }; gb 0 means no floor. totalGb: the scan's, else os.totalmem().
 */
export function unityMinFreeGb({ env = process.env, profile = null, totalGb = null } = {}) {
  const raw = env.STUDIO_UNITY_MIN_FREE_GB;
  if (raw !== undefined && raw !== null && String(raw).trim() !== '' && (off(raw) || !(Number(raw) > 0))) return { gb: 0, setGb: 0, capGb: null, totalGb: null, why: `STUDIO_UNITY_MIN_FREE_GB=${raw}: no free-RAM floor for Unity` };
  const setGb = num(raw, 12);
  const total = Number.isFinite(totalGb) ? totalGb : totalRamGb(profile) ?? r1(os.totalmem() / 1024 ** 3);
  const capGb = Number.isFinite(total) && total > 0 ? r1(total * 0.6) : null;
  const gb = capGb !== null ? Math.min(setGb, capGb) : setGb;
  return { gb, setGb, capGb, totalGb: total, why: `STUDIO_UNITY_MIN_FREE_GB ${setGb} GB${capGb !== null && capGb < setGb ? `, capped at 60% of this machine's ${total} GB: ${capGb} GB` : ''}` };
}

const toMs = (at) => (Number.isFinite(at) ? at : Number.isFinite(Date.parse(at)) ? Date.parse(at) : NaN);

/**
 * The machine profile admission uses (sync): opts.machine (an object, null, or a function giving one), else
 * STUDIO_TEST_MACHINE, else <root>/.studio/machine.json when younger than STUDIO_MACHINE_MAX_AGE_MIN (15), else a scan
 * taken now and written there for the next caller (a stale file must not mean "no scan" while the supervisor is off).
 * null = no scan (off, STUDIO_TEST_MACHINE=none, or the scan failed): one slot, the RAM floor.
 */
export function machineProfile(root, { env = process.env, machine, now = Date.now() } = {}) {
  return withLiveMem(scanProfile(root, { env, machine, now }), { env, now });
}
function scanProfile(root, { env, machine, now }) {
  if (machine !== undefined) return typeof machine === 'function' ? machine() || null : machine || null;
  if (off(env.STUDIO_MACHINE_SCAN)) return null;
  const t = env.STUDIO_TEST_MACHINE;
  if (t !== undefined && t !== '') {
    if (/^(none|fail|null)$/i.test(t)) return null;
    try { return JSON.parse(t); } catch { return readJson(t); }
  }
  return readMachine({ root, env, now, maxAgeMs: num(env.STUDIO_MACHINE_MAX_AGE_MIN, 15) * 60000 });
}

/** 3.41 (c): STUDIO_RIG_LIVE (on unless it says off). */
export const rigLive = switchOf('STUDIO_RIG_LIVE');
let liveCache = null;
/**
 * With STUDIO_RIG_LIVE, the scan with its memory read now (machine.mjs memNow, at most one probe per 5 s in a process).
 * Only the memory figures change; the scan's time stays, so claims taken since the scan still count. A failed probe keeps
 * the scan's figures (never "plenty"). p.mem says which: { src: 'live'|'scan', at?, why?, headroomGb }.
 */
export function withLiveMem(p, { env = process.env, now = Date.now(), probe = memNow } = {}) {
  if (!p || !rigLive(env)) return p;
  const test = Boolean(env.STUDIO_TEST_LIVE_MEM || env.STUDIO_TEST_MACHINE);
  const m = !test && liveCache && now - liveCache.at < 5000 ? liveCache.m : probe({ env, platform: p.os === 'win32' || p.os === 'darwin' || p.os === 'linux' ? p.os : process.platform });
  if (!test) liveCache = { at: now, m };
  if (!m?.ram) { const q = { ...p, mem: { src: 'scan', why: `the live memory probe failed (${m?.error || 'no figure'}): the scan of ${p.at || '?'} is used` } }; q.mem.headroomGb = memHeadroomGb(q); return q; }
  const q = { ...p, ram: { ...p.ram, freeGb: m.ram.freeGb, ...(p.os === 'win32' ? { commitUsedGb: m.ram.commitUsedGb, commitLimitGb: m.ram.commitLimitGb } : {}) } };
  q.mem = { src: 'live', at: new Date(now).toISOString(), headroomGb: memHeadroomGb(q) };
  return q;
}

/**
 * 3.41 (c) the one sizing rule for every kind with STUDIO_RIG_LIVE: its need is the highest peak in its kept record (the
 * newest 10 per studio or harness kind, the last 5 runs of a land kind), rounded up to 0.1 GB. From 3 records on it
 * replaces the set or table figure, up or down; with 1 or 2 a peak only raises that figure; with none the figure stands.
 * { gb, measured, n } (measured: the record decided).
 */
export function measuredNeed(peaks, setGb) {
  const xs = (peaks || []).map(Number).filter((x) => x > 0);
  const top = xs.length ? Math.ceil(Math.max(...xs) * 10 - 1e-9) / 10 : null;
  const set = Number(setGb) > 0 ? Number(setGb) : 0;
  if (xs.length >= 3 || (top !== null && top > set)) return { gb: top, measured: true, n: xs.length };
  return { gb: set, measured: false, n: xs.length };
}

/** studio/machine-budget.json (optional): { "jobs": { kind: {...} }, "reserveRamGb", "gpuReserveGb", "sessionRamGb", "workerGb" }. */
export function budgetConfig(root) {
  const c = readJson(path.join(root, 'studio', 'machine-budget.json'));
  return c && typeof c === 'object' ? c : {};
}
const cfgEnv = (root, env) => {
  const c = budgetConfig(root);
  const e = { ...env };
  const set = (k, v) => { if ((e[k] === undefined || e[k] === '') && v !== undefined && v !== null) e[k] = String(v); };
  set('STUDIO_RESERVE_RAM_GB', c.reserveRamGb);
  set('STUDIO_GPU_RESERVE_GB', c.gpuReserveGb);
  set('STUDIO_SESSION_RAM_GB', c.sessionRamGb);
  set('STUDIO_TEST_WORKER_GB', c.workerGb);
  return { env: e, jobs: c.jobs && typeof c.jobs === 'object' ? c.jobs : {} };
};

const isWin = (p) => /^win/i.test(String(p?.os?.platform || p?.os?.name || p?.os || ''));
export const logicalCores = (p) => Math.max(1, num(p?.cores?.logical, (os.availableParallelism ? os.availableParallelism() : os.cpus().length) || 1));
export const totalRamGb = (p) => (Number.isFinite(p?.ram?.totalGb) ? p.ram.totalGb : null);
/** Free RAM by the scan: commit headroom on Windows (where "available" can stay high with commit nearly full), else freeGb. */
export function scanFreeGb(p) {
  const r = p?.ram || {};
  if (isWin(p) && Number.isFinite(r.commitLimitGb) && Number.isFinite(r.commitUsedGb)) return Math.max(0, r.commitLimitGb - r.commitUsedGb);
  return Number.isFinite(r.freeGb) ? r.freeGb : null;
}
export function reserveGb(p, env = process.env) {
  const t = totalRamGb(p);
  return Math.max(0, num(env.STUDIO_RESERVE_RAM_GB, Math.max(4, t ? t * 0.1 : 4)));
}
/** The GPU the area is about (most VRAM), or null. */
export function mainGpu(p) {
  const g = (Array.isArray(p?.gpus) ? p.gpus : []).filter((x) => x && Number.isFinite(Number(x.vramGb)) && Number(x.vramGb) > 0);
  return g.sort((a, b) => Number(b.vramGb) - Number(a.vramGb))[0] || null;
}
export const gpuReserveGb = (g, env = process.env) => Math.max(0, num(env.STUDIO_GPU_RESERVE_GB, g && g.display === false ? 0 : 2.5));

/**
 * STUDIO_HEAVY_SLOTS, else computed from the scan; 1 with no scan. 0 turns the lock off. By RAM about one slot per
 * 10 GB of total RAM and a quarter of the logical cores, at least 1, at most 6.
 */
export function slotsFor(p, env = process.env) {
  if (env.STUDIO_HEAVY_SLOTS !== undefined && env.STUDIO_HEAVY_SLOTS !== '' && Number.isFinite(Number(env.STUDIO_HEAVY_SLOTS))) return Number(env.STUDIO_HEAVY_SLOTS);
  if (!p) return 1;
  const t = totalRamGb(p);
  const byRam = t ? Math.floor(t / 10) : 1;
  return Math.min(6, Math.max(1, Math.min(byRam, Math.floor(logicalCores(p) / 4))));
}

/**
 * 3.41 (c) STUDIO_RIG_LIVE: engine land runs at once by what fits: floor((live headroom - reserve) / one land run's
 * measured need), at least 1, never more than the gate copies.
 */
export function rigEngineSlots({ headroomGb, reserveGb: res, needGb, gates = 1 }) {
  const fit = Number(needGb) > 0 && Number.isFinite(headroomGb) ? Math.floor((headroomGb - (Number(res) || 0)) / Number(needGb)) : 1;
  return Math.max(1, Math.min(Math.max(1, Math.floor(Number(gates) || 1)), fit));
}

/** A holder record's claim (older records have none: the generic heavy claim). */
export const claimOf = (h) => (h && h.claim && typeof h.claim === 'object' ? h.claim : { kind: 'heavy', ramGb: JOB_KINDS.heavy.ramGb, cpuThreads: JOB_KINDS.heavy.cpuThreads, gpu: null, gpuOnly: false });

/**
 * What is free for one more heavy job: { known, freeRamGb, totalRamGb, reserveGb, claimedGb, freeVramGb, vramTotalGb,
 * gpuReserve, gpuClaimedGb, cpuCap, cpuUsed, holders }. `holders`: the live records (each with .at and .claim).
 */
export function budgetState(p, holders = [], { env = process.env } = {}) {
  if (!p) return { known: false, holders: holders.length };
  const scanAt = toMs(p.at);
  const after = (h) => !Number.isFinite(scanAt) || Number(h.at || 0) > scanAt;
  const claims = holders.map((h) => ({ h, c: claimOf(h) }));
  const sum = (xs, f) => xs.reduce((a, x) => a + (Number(f(x)) || 0), 0);
  const total = totalRamGb(p);
  const res = reserveGb(p, env);
  const free = scanFreeGb(p);
  const claimedAll = sum(claims, (x) => x.c.ramGb);
  const claimedSince = sum(claims.filter((x) => after(x.h)), (x) => x.c.ramGb);
  const parts = [Number.isFinite(free) ? free - res - claimedSince : null, Number.isFinite(total) ? total - res - claimedAll : null].filter(Number.isFinite);
  const g = mainGpu(p);
  const gres = gpuReserveGb(g, env);
  const vAll = sum(claims, (x) => x.c.gpu?.vramGb);
  const vSince = sum(claims.filter((x) => after(x.h)), (x) => x.c.gpu?.vramGb);
  const vFree = g ? [Number.isFinite(Number(g.vramFreeGb)) ? Number(g.vramFreeGb) - gres - vSince : null, Number(g.vramGb) - gres - vAll].filter(Number.isFinite) : [];
  return {
    known: true,
    freeRamGb: parts.length ? r1(Math.max(0, Math.min(...parts))) : null,
    totalRamGb: total,
    usableRamGb: Number.isFinite(total) ? r1(Math.max(0, total - res)) : null,
    reserveGb: r1(res),
    claimedGb: r1(claimedAll),
    freeVramGb: g ? r1(Math.max(0, Math.min(...vFree))) : null,
    vramTotalGb: g ? Number(g.vramGb) : null,
    usableVramGb: g ? r1(Math.max(0, Number(g.vramGb) - gres)) : null,
    gpuReserve: gres,
    gpuClaimedGb: r1(vAll),
    gpuName: g?.name || null,
    cpuCap: Math.floor(logicalCores(p) * 1.5),
    // A GPU-area claim (area 'gpu') counts its small CPU share; older GPU-only claims count none.
    cpuUsed: sum(claims.filter((x) => !x.c.gpuOnly || x.c.area === 'gpu'), (x) => x.c.cpuThreads),
    cores: logicalCores(p),
    holders: holders.length,
    ramHolders: claims.filter((x) => Number(x.c.ramGb) > 0).length,
    gpuHolders: claims.filter((x) => Number(x.c.gpu?.vramGb) > 0).length,
    cpuHolders: claims.filter((x) => !x.c.gpuOnly || x.c.area === 'gpu').length,
    // What runs, by rig kind, for the core share (coreShare).
    jobs: rigJobs(holders),
  };
}

const clamp = (x, lo, hi) => Math.max(lo, Math.min(hi, x));

// ---- test workers shared by cores too, by priority ----
/**
 * A job that sizes its own test workers gets its share of the logical cores, counting other jobs and the train's
 * verify when one is coming (STUDIO_TRAIN_RESERVE=off: not counted): min(share by weight, RAM figure, CPU headroom),
 * 2..cores - 2. Weights (studio/machine-budget.json "priority"): train verify 4, builder verify or lane check 2, soak
 * 1. STUDIO_TEST_WORKERS wins; STUDIO_RIG_SHARE=off: RAM only.
 */
/**
 * The rig's priority order, in ONE table: train > builder verifies (a verify, a lane's check) > Unity/art > soaks.
 * `weight` is the share of the cores a job that sizes its own test workers gets (RIG_WEIGHTS is derived from this);
 * fixed-claim jobs have no weight, so their rank only matters when something compares kinds (rigRank).
 */
export const RIG_PRIORITY = [
  { rank: 1, kinds: ['train'], weight: 4, what: "the merge train's verify" },
  { rank: 2, kinds: ['verify', 'check'], weight: 2, what: "a builder's verify or lane check" },
  { rank: 3, kinds: ['unity', 'art', 'playtest', 'other'], weight: null, what: 'Unity, art (Blender, asset round trip, art bake), playtest and other fixed-claim jobs' },
  { rank: 4, kinds: ['soak'], weight: 1, what: 'a soak' },
];
/** The rank (1 = first) of a rig kind in RIG_PRIORITY; unknown kinds rank last. */
export const rigRank = (kind) => (RIG_PRIORITY.find((r) => r.kinds.includes(kind)) || { rank: RIG_PRIORITY.length + 1 }).rank;
export const RIG_WEIGHTS = Object.fromEntries(RIG_PRIORITY.flatMap((r) => (r.weight ? r.kinds.map((k) => [k, r.weight]) : [])));
/** The job catalog with the expected CPU threads, RAM and minutes per kind (studio/machine-budget.json "jobs" applied), by rank. */
export function jobCatalog(root = process.cwd(), env = process.env) {
  const { jobs } = cfgEnv(root, env);
  return Object.keys(JOB_KINDS).map((kind) => {
    const b = { ...JOB_KINDS[kind], ...(jobs[kind] && typeof jobs[kind] === 'object' ? jobs[kind] : {}) };
    const rig = rigKind({ claim: { kind } });
    return { kind, rig: kind === 'verify' ? 'verify' : rig, rank: rigRank(kind === 'verify' ? 'verify' : rig), ramGb: b.ramGb ?? null, cpuThreads: b.cpuThreads ?? null, minutes: Number(b.minutes) > 0 ? Number(b.minutes) : null, what: b.what };
  }).sort((a, b) => a.rank - b.rank || a.kind.localeCompare(b.kind));
}
/** Rig kinds: train, verify, check, soak size themselves; unity, art, playtest, other have fixed claims. */
export const SIZING_KINDS = Object.keys(RIG_WEIGHTS);
export const rigShareOn = (env = process.env) => !off(env.STUDIO_RIG_SHARE);
export function rigWeights(root = process.cwd()) {
  const own = budgetConfig(root).priority;
  const out = { ...RIG_WEIGHTS };
  if (own && typeof own === 'object') for (const k of SIZING_KINDS) if (Number(own[k]) > 0) out[k] = Number(own[k]);
  return out;
}
/**
 * The rig kind of a machine:heavy holder record or a claim: train (a verify run as a landing: the merge train's),
 * verify, soak (a label naming a soak), unity, art (Blender, asset round trip), playtest (browser, GPU, landing clip),
 * other (a generic heavy command).
 */
export function rigKind(rec) {
  const c = rec && rec.claim && typeof rec.claim === 'object' ? rec.claim : rec || {};
  if (c.rig && typeof c.rig === 'string') return c.rig;
  const label = String(rec?.label || c.label || '');
  if (/\bsoak/i.test(label)) return 'soak';
  if (c.kind === 'verify') return rec?.landing ? 'train' : 'verify';
  if (isUnityKind(c.kind)) return 'unity';
  if (capGroup(c.kind) === 'blender' || c.kind === 'art-bake') return 'art';
  if (capGroup(c.kind) === 'browser-playtest' || c.kind === 'gpu-playtest') return 'playtest';
  return 'other';
}
/** The jobs a budget state counts, from holder records: [{ kind, workers, threads, gpuOnly, label, pid, at }]. */
export const rigJobs = (holders = []) => holders.map((h) => { const c = claimOf(h); return { kind: rigKind(h), workers: Number(c.workers) > 0 ? Number(c.workers) : null, threads: Number(c.cpuThreads) || 0, gpuOnly: Boolean(c.gpuOnly), ramGb: Number(c.ramGb) || 0, label: c.label || h.label || null, pid: h.pid || null, at: h.at || null, owner: h.owner || null }; });

/**
 * The train's verify that is coming (to keep its share free): [{ kind: 'train', why }] or []. A train lock held by a live
 * process whose verify isn't running yet, or lanes in the train queue not held for a person while the supervisor runs
 * (its passes start trains) and STUDIO_TRAIN, STUDIO_TRAIN_AUTO and train auto aren't off. `jobs`: what runs now (a running train verify: []).
 * STUDIO_TRAIN_RESERVE=off: []. Reads <root>/.studio only.
 */
export function trainComing(root, { env = process.env, jobs = [], now = Date.now() } = {}) {
  if (off(env.STUDIO_TRAIN_RESERVE) || !root) return [];
  if (jobs.some((j) => j.kind === 'train')) return [];
  const lock = readJson(path.join(root, '.studio', 'locks', 'train.lock'));
  const staleMs = 360 * 60000;
  if (lock && aliveP(lock.pid) && !(now - Number(lock.at || 0) > staleMs)) return [{ kind: 'train', why: `train ${lock.id || ''} is running; its verify gets its share`.replace(/ {2}/, ' ') }];
  if (off(env.STUDIO_TRAIN) || off(env.STUDIO_TRAIN_AUTO)) return [];
  if (readJson(path.join(root, '.studio', 'train', 'auto.json'))?.off) return [];
  // Queued lanes start a train only through the train daemon, which runs in the supervisor's passes.
  const sup = readJson(path.join(root, '.studio', 'supervisor.json'));
  if (!(sup?.status === 'running' && aliveP(sup.pid))) return [];
  const q = readJson(path.join(root, '.studio', 'train', 'queue.json'));
  const ready = (Array.isArray(q) ? q : []).filter((e) => e && e.task && !(e.held && !(e.released && e.released.head === e.head)));
  return ready.length ? [{ kind: 'train', why: `${ready.length} lane${ready.length === 1 ? '' : 's'} queued for the train (${ready.slice(0, 3).map((e) => e.task).join(', ')}${ready.length > 3 ? ', …' : ''})` }] : [];
}

/**
 * A sizing job's share of the cores: { workers, share, headroom, used, cores, weight, weights, others, coming, why }.
 * self: its rig kind; others: rigJobs of what runs (plus { kind: 'check' } per lane check; workers unknown: estimated
 * at their own share); coming: trainComing(). Pure.
 */
export function coreShare({ cores, self = 'verify', others = [], coming = [], env = process.env, weights = RIG_WEIGHTS } = {}) {
  const c = Math.max(1, Math.floor(Number(cores) || 1));
  const wOf = (k) => (SIZING_KINDS.includes(k) ? Number(weights[k]) || RIG_WEIGHTS[k] || 1 : 0);
  const w = wOf(self) || RIG_WEIGHTS.verify;
  const fixed = others.filter((o) => !SIZING_KINDS.includes(o.kind) || o.gpuOnly);
  const sizing = others.filter((o) => SIZING_KINDS.includes(o.kind) && !o.gpuOnly);
  const fixedThreads = fixed.reduce((a, o) => a + (Number(o.threads) || 0), 0);
  const all = w + sizing.reduce((a, o) => a + wOf(o.kind), 0) + coming.reduce((a, o) => a + wOf(o.kind), 0);
  const pool = Math.max(2, c - fixedThreads);
  const share = Math.floor((pool * w) / all);
  const est = (o) => (Number(o.workers) > 0 ? Number(o.workers) : Number(o.threads) > 0 ? Number(o.threads) : Math.max(2, Math.floor((pool * wOf(o.kind)) / all)));
  const used = fixedThreads + sizing.reduce((a, o) => a + est(o), 0);
  const cap = Math.floor(c * 1.5);
  const headroom = cap - used;
  const hi = Math.max(2, c - 2);
  let workers = clamp(share, 2, hi);
  const capped = headroom < workers;
  if (capped) workers = Math.max(2, Math.floor(headroom));
  const count = (k) => sizing.filter((o) => o.kind === k).length;
  const names = { train: "the train's verify", verify: 'builder verify', check: 'lane check', soak: 'soak' };
  const besides = [...SIZING_KINDS.filter((k) => count(k)).map((k) => `${count(k)} ${names[k]}${count(k) > 1 && k !== 'train' ? 's' : ''} (weight ${wOf(k)})`), ...(fixed.length ? [`${fixedThreads} thread${fixedThreads === 1 ? '' : 's'} of fixed jobs (${[...new Set(fixed.map((o) => o.kind))].join(', ')})`] : []), ...coming.map((o) => `the train's verify coming (weight ${wOf('train')}: ${o.why})`)];
  const why = `${workers} of ${c} cores as ${self === 'train' ? "the train's verify" : `a ${names[self] || self}`} (weight ${w} of ${Math.round(all * 10) / 10}${besides.length ? `; beside ${besides.join(', ')}` : '; nothing else running'}${capped ? `; CPU headroom ${Math.max(0, headroom)} of ${cap} threads (1.5 x cores)` : ''})`;
  return { workers, share, headroom, used, cores: c, weight: w, weightAll: all, others: used, coming: coming.length, capped, why };
}

/** Test workers for `budgetGb` of RAM: clamp(floor(budget / 0.45), 2, cores - 2). */
export function workersFor(budgetGb, cores, env = process.env) {
  return clamp(Math.floor(Math.max(0, budgetGb) / WORKER_GB(env)), 2, Math.max(2, cores - 2));
}
const envWorkers = (env) => (Number(env.STUDIO_TEST_WORKERS) > 0 ? Math.floor(Number(env.STUDIO_TEST_WORKERS)) : null);

/**
 * A heavy job's claim: { kind, label, ramGb, cpuThreads, gpu: { vramGb } | null, gpuOnly, workers? }. A verify sizes
 * itself to what is free now (state.freeRamGb): its workers, then 1 GB + 0.45 GB each. Overrides: studio/machine-budget.json
 * "jobs", then opts.ramGb / vramGb / gpuOnly (heavy.mjs run --ram-gb, --vram-gb, --gpu-only).
 */
export function jobClaim(kind, { root = process.cwd(), env = process.env, label = null, state = null, profile = null, ramGb, vramGb, gpuOnly, as = null, coming = undefined, extraJobs = [], studio = null, peaks = null } = {}) {
  const { env: e, jobs } = cfgEnv(root, env);
  const k = JOB_KINDS[kind] ? kind : 'heavy';
  const base = { ...JOB_KINDS[k], ...(jobs[k] && typeof jobs[k] === 'object' ? jobs[k] : {}) };
  const out = { kind: k, label: label || base.what, minutes: Number(base.minutes) > 0 ? Number(base.minutes) : null, ramGb: base.ramGb, cpuThreads: base.cpuThreads, gpu: Number(base.vramGb) > 0 ? { vramGb: Number(base.vramGb) } : null, gpuOnly: Boolean(base.gpuOnly) };
  if (k === 'verify') {
    const cores = logicalCores(profile);
    const ew = envWorkers(e);
    const ramW = state?.known && Number.isFinite(state.freeRamGb) ? workersFor(state.freeRamGb - 1, cores, e) : 2;
    let w = ew ?? ramW;
    // A verify run as a landing is the merge train's; it and a builder's verify get their share of the cores beside what
    // runs (state.jobs) and the train's verify that is coming (coreShare).
    const self = as || (String(e.STUDIO_GATE_PRIORITY || '').toLowerCase() === 'landing' ? 'train' : /\bsoak/i.test(String(label || '')) ? 'soak' : 'verify');
    out.rig = self;
    if (ew) out.workersWhy = 'STUDIO_TEST_WORKERS';
    else if (!state?.known) out.workersWhy = 'no machine scan: 2, as CI=true gave before';
    else if (!rigShareOn(e)) out.workersWhy = `RAM only (STUDIO_RIG_SHARE=off): ${state.freeRamGb} GB free`;
    else {
      const others = [...(state.jobs || []), ...(Array.isArray(extraJobs) ? extraJobs : [])];
      const cs = coreShare({ cores, self, others, coming: coming !== undefined ? coming : self === 'train' ? [] : trainComing(root, { env: e, jobs: others }), env: e, weights: rigWeights(root) });
      w = Math.min(ramW, cs.workers);
      out.share = { workers: cs.workers, ramWorkers: ramW, cores: cs.cores, weight: cs.weight, weightAll: cs.weightAll, coming: cs.coming };
      out.workersWhy = `${cs.why}${ramW < cs.workers ? `; RAM allows ${ramW} (${state.freeRamGb} GB free / ${WORKER_GB(e)} GB per worker)` : ''}`;
    }
    out.workers = w;
    if (!(Number(base.ramGb) > 0)) out.ramGb = r1(1 + WORKER_GB(e) * w);
    if (!(Number(base.cpuThreads) > 0)) out.cpuThreads = w;
  }
  // A mostly-GPU kind takes the GPU area when the scan shows a GPU; out.areaWhy says which area and why.
  if (GPU_AREA_KINDS[k]) {
    const ga = gpuAreaClaim(k, { root, env: e, profile });
    if (ga.claim) Object.assign(out, ga.claim, { areaWhy: `the GPU area: ${ga.why}` });
    else out.areaWhy = `a machine:heavy slot: ${ga.why}`;
  }
  // 3.41 (c): a harness kind's recorded peaks (STUDIO_RIG_LIVE; heavy.mjs passes them), by measuredNeed. A verify sizes itself.
  if (Array.isArray(peaks) && k !== 'verify') { const m = measuredNeed(peaks, out.ramGb); if (m.measured) Object.assign(out, { ramGb: m.gb, ramSrc: 'measured' }); }
  // A studio kind (heavy-kinds.mjs kindNeed): its own name, memory (set or measured), GPU memory and threads.
  if (studio) Object.assign(out, { kind: studio.kind, ramGb: studio.ramGb, ramSrc: studio.measured ? 'measured' : 'set', cpuThreads: studio.cpuThreads || out.cpuThreads, gpu: studio.gpuGb > 0 ? { vramGb: studio.gpuGb } : null });
  if (Number(ramGb) > 0) out.ramGb = Number(ramGb);
  if (vramGb !== undefined && vramGb !== null && vramGb !== '') out.gpu = Number(vramGb) > 0 ? { vramGb: Number(vramGb) } : null;
  if (gpuOnly !== undefined) out.gpuOnly = Boolean(gpuOnly);
  return out;
}

/**
 * Does the scanned machine have room for the engine line? An engine land runs beside the game's work, so the machine
 * must hold both at full size: the engine land's claim plus one game job (studio/machine-budget.json jobs.heavy) within
 * the usable RAM (total - STUDIO_RESERVE_RAM_GB) and the logical cores with no overcommit. No room: the land shares
 * the game's slots, as with no scan. { ok, why }. STUDIO_ENGINE_LINE_ROOM=off: any fresh scan opens the line.
 */
export function engineLineRoom(p, engineClaim, { root = process.cwd(), env = process.env } = {}) {
  if (!p) return { ok: false, why: 'no machine scan' };
  if (off(env.STUDIO_ENGINE_LINE_ROOM)) return { ok: true, why: 'STUDIO_ENGINE_LINE_ROOM=off' };
  const game = jobClaim('heavy', { root, env, profile: p });
  const ram = (Number(engineClaim?.ramGb) || 0) + (Number(game.ramGb) || 0);
  const threads = (Number(engineClaim?.cpuThreads) || 0) + (Number(game.cpuThreads) || 0);
  const total = totalRamGb(p);
  const usable = Number.isFinite(total) ? r1(Math.max(0, total - reserveGb(p, cfgEnv(root, env).env))) : null;
  const cores = logicalCores(p);
  const short = [];
  if (Number.isFinite(usable) && ram > usable + 1e-9) short.push(`${r1(ram)} GB of RAM (${usable} GB usable)`);
  if (threads > cores) short.push(`${threads} threads (${cores} logical cores, no overcommit)`);
  const what = `an engine land (${r1(Number(engineClaim?.ramGb) || 0)} GB, ${Number(engineClaim?.cpuThreads) || 0} threads) beside a game job (${r1(Number(game.ramGb) || 0)} GB, ${Number(game.cpuThreads) || 0} threads)`;
  return short.length ? { ok: false, why: `this machine has no room for the engine line: ${what} needs ${short.join(' and ')}; the land shares the game's slots (STUDIO_ENGINE_LINE_ROOM=off opens the line anyway)` } : { ok: true, why: `room for ${what}` };
}

/**
 * Does `claim` fit now? { ok, area: 'slots'|'ram'|'gpu'|'cpu'|null, line, alone? }. `holders` are the live records,
 * `slots` the holder cap. Without a profile only the slot count decides.
 */
export function admit(claim, state, { slots = 1, holders = [], kindMax = null, groupMax = null, engineSlots = 0 } = {}) {
  const capLine = (same, name, max) => `waiting: ${same} ${name} job${same === 1 ? '' : 's'} already running (max ${max}; STUDIO_HEAVY_MAX_${String(name).toUpperCase().replace(/[^A-Z0-9]+/g, '_')} or studio/machine-budget.json "maxConcurrent")`;
  // A per-kind cap (maxConcurrent), before the areas.
  if (kindMax && claim.kind) {
    const same = holders.filter((h) => claimOf(h).kind === claim.kind).length;
    if (same >= kindMax) return { ok: false, area: 'kind', line: capLine(same, claim.kind, kindMax) };
  }
  // An engine land (claim.engine) has its own line, STUDIO_ENGINE_SLOTS: it never takes a machine:heavy slot, and the
  // game's slots don't count it. Its RAM, VRAM and CPU still count in every area below.
  const isEngine = (h) => Boolean(claimOf(h).engine);
  if (claim.engine) {
    const eng = holders.filter(isEngine).length;
    if (eng >= Math.max(1, Number(engineSlots) || 1)) return { ok: false, area: 'slots', line: `the engine line is full: ${eng} engine land${eng === 1 ? '' : 's'} running (STUDIO_ENGINE_SLOTS ${Math.max(1, Number(engineSlots) || 1)})` };
  }
  const gameHolders = holders.filter((h) => !isEngine(h));
  const slotHolders = state.known ? gameHolders.filter((h) => !claimOf(h).gpuOnly).length : gameHolders.length;
  if (!claim.engine && !(state.known && claim.gpuOnly) && slotHolders >= slots) return { ok: false, area: 'slots', line: `all ${slots} machine:heavy slot${slots === 1 ? '' : 's'} are taken (STUDIO_HEAVY_SLOTS)` };
  // The cap group's cap (CAP_GROUPS), counting every kind in the group.
  if (groupMax && claim.kind && isGrouped(claim.kind)) {
    const grp = capGroup(claim.kind);
    const same = holders.filter((h) => capGroup(claimOf(h).kind) === grp).length;
    if (same >= groupMax) return { ok: false, area: 'kind', line: capLine(same, grp, groupMax) };
  }
  if (!state.known) return { ok: true, area: null, line: '' };
  let alone = '';
  const ram = Number(claim.ramGb) || 0;
  if (ram > 0 && Number.isFinite(state.freeRamGb) && ram > state.freeRamGb + 1e-9) {
    if (Number.isFinite(state.usableRamGb) && ram > state.usableRamGb && !state.ramHolders) alone = `needs ${r1(ram)} GB of RAM, more than the whole budget (${state.usableRamGb} GB): runs alone`;
    else return { ok: false, area: 'ram', line: `waiting for RAM: needs ${r1(ram)} GB${claim.ramSrc === 'measured' ? ' (measured)' : ''}, ${state.freeRamGb} free (${state.totalRamGb ?? '?'} GB, ${state.reserveGb} GB kept back: STUDIO_RESERVE_RAM_GB; heavy claims ${state.claimedGb} GB)` };
  }
  const v = Number(claim.gpu?.vramGb) || 0;
  if (v > 0 && Number.isFinite(state.freeVramGb) && v > state.freeVramGb + 1e-9) {
    if (v > state.usableVramGb && !state.gpuHolders) alone = `${alone ? `${alone}; ` : ''}needs ${r1(v)} GB of VRAM, more than the GPU area (${state.usableVramGb} GB): runs alone on the GPU`;
    else return { ok: false, area: 'gpu', line: `waiting for the GPU: needs ${r1(v)} GB VRAM, ${state.freeVramGb} free on ${state.gpuName || 'the GPU'} (${state.gpuReserve} GB kept back: STUDIO_GPU_RESERVE_GB; GPU claims ${state.gpuClaimedGb} GB)` };
  }
  const c = Number(claim.cpuThreads) || 0;
  if ((!claim.gpuOnly || claim.area === 'gpu') && c > 0 && state.cpuHolders && state.cpuUsed + c > state.cpuCap) return { ok: false, area: 'cpu', line: `waiting for CPU: needs ${c} threads, ${Math.max(0, state.cpuCap - state.cpuUsed)} of ${state.cpuCap} free (1.5 x ${state.cores} cores)` };
  return { ok: true, area: null, line: alone, alone: Boolean(alone) };
}

/** One line for status: the budget and its claims. */
export function describeBudget(state, slots) {
  if (!state.known) return `no machine scan: ${slots} slot${slots === 1 ? '' : 's'}, as before (npm run machine writes one)`;
  return `RAM ${state.freeRamGb ?? '?'} GB free for heavy work of ${state.usableRamGb ?? '?'} (${state.reserveGb} kept back, ${state.claimedGb} claimed)${state.vramTotalGb ? `; GPU ${state.freeVramGb} GB of ${state.usableVramGb} free (${state.gpuClaimedGb} claimed)` : ''}; CPU ${state.cpuUsed}/${state.cpuCap} threads claimed; ${slots} slot${slots === 1 ? '' : 's'}`;
}

/**
 * Test workers for a game check: { workers, why }. STUDIO_TEST_WORKERS wins; inside a heavy hold, its claim's workers;
 * no scan: 2; else the free budget shared with the other running lane checks.
 */
export function testWorkers({ profile = null, env = process.env, holdClaim = null, holders = [], laneChecks = 0, root = process.cwd(), self = null, trainRoot = null, coming = undefined } = {}) {
  const { env: e } = cfgEnv(root, env);
  const ew = envWorkers(e);
  // machineWorkers = this check's workers plus the others' running now (known or estimated): the per-test timeout factor
  // reads it (harness/test-timeouts.mjs), so a smaller share never means a shorter timeout.
  const cores = logicalCores(profile);
  const mine = holdClaim?.holderPid ? holders.filter((h) => Number(h.pid) !== Number(holdClaim.holderPid)) : holders;
  const othersOf = () => [...rigJobs(mine), ...Array.from({ length: Math.max(0, Number(laneChecks) || 0) }, () => ({ kind: 'check', workers: null, threads: 0 }))];
  const machineOf = (w) => { if (!profile) return w; try { const o = othersOf(); return w + coreShare({ cores, self: self || 'check', others: o, env: e }).used; } catch { return w; } };
  if (ew) return { workers: ew, why: 'STUDIO_TEST_WORKERS', machineWorkers: machineOf(ew) };
  if (holdClaim && Number(holdClaim.workers) > 0) return { workers: Number(holdClaim.workers), why: `the ${holdClaim.label || 'heavy job'}'s claim (${holdClaim.ramGb} GB${holdClaim.workersWhy ? `; ${holdClaim.workersWhy}` : ''})`, ...(holdClaim.share ? { share: holdClaim.share } : {}), machineWorkers: machineOf(Number(holdClaim.workers)) };
  if (!profile) return { workers: 2, why: 'no machine scan: 2, as CI=true gave before' };
  const st = budgetState(profile, holders, { env: e });
  if (!Number.isFinite(st.freeRamGb)) return { workers: 2, why: 'the scan has no free-RAM figure: 2' };
  const share = st.freeRamGb / (laneChecks + 1);
  const ramW = workersFor(share, cores, e);
  const ramWhy = `${r1(share)} GB of ${st.freeRamGb} GB free${laneChecks ? ` shared with ${laneChecks} other running lane check${laneChecks === 1 ? '' : 's'}` : ''} / ${WORKER_GB(e)} GB per worker, 2..cores-2`;
  if (!rigShareOn(e)) return { workers: ramW, why: `${ramWhy} (STUDIO_RIG_SHARE=off: RAM only)`, machineWorkers: machineOf(ramW) };
  const kind = self || 'check';
  const others = othersOf();
  const cs = coreShare({ cores, self: kind, others, coming: coming !== undefined ? coming : kind === 'train' ? [] : trainComing(trainRoot || root, { env: e, jobs: others }), env: e, weights: rigWeights(root) });
  const w = Math.min(ramW, cs.workers);
  return { workers: w, why: `${cs.why}${ramW < cs.workers ? `; RAM allows ${ramW}: ${ramWhy}` : ''}`, share: { workers: cs.workers, ramWorkers: ramW, cores: cs.cores, weight: cs.weight, weightAll: cs.weightAll, coming: cs.coming }, machineWorkers: w + cs.used };
}

/** The GB one session counts for in sessionCap (STUDIO_SESSION_RAM_GB, studio/machine-budget.json sessionRamGb; 0.6). */
export function sessionRamGb({ env = process.env, root = process.cwd() } = {}) {
  const { env: e } = cfgEnv(root, env);
  return Math.max(0.05, num(e.STUDIO_SESSION_RAM_GB, 0.6));
}

/**
 * The RAM a running engine train will take again between its land runs (no machine:heavy claim shows it then). Every
 * <root>/.studio/locks/<engine>-train.lock whose train holds RAM now (train-ram.mjs) counts its recorded ramGb (else
 * the engine kind's claim), unless a live holder is that engine's land now. Returns { gb, trains: [{ engine, id, ramGb }], why }.
 * Never throws. STUDIO_ENGINE_TRAIN_RESERVE=off: { gb: 0 }.
 */
export function engineTrainReserve(root, holders = [], { env = process.env, now = Date.now() } = {}) {
  const none = { gb: 0, trains: [], why: '' };
  if (!root || off(env.STUDIO_ENGINE_TRAIN_RESERVE)) return none;
  let names = [];
  try { names = fs.readdirSync(path.join(root, '.studio', 'locks')); } catch { return none; }
  const landing = new Set(holders.map((h) => claimOf(h).engine).filter(Boolean));
  const trains = [];
  for (const n of names) {
    const m = n.match(/^([a-z][a-z0-9-]{1,30})-train\.lock$/);
    if (!m) continue;
    const h = readJson(path.join(root, '.studio', 'locks', n));
    if (!h || !trainRam(h, { env, now }).holds) continue; // 3.51 (f1): live by its start, in a stage that holds
    const engine = String(h.engine || m[1]);
    if (landing.has(engine)) continue;
    const ramGb = Number(h.ramGb) > 0 ? Number(h.ramGb) : (JOB_KINDS[engine] || JOB_KINDS.heavy).ramGb;
    trains.push({ engine, id: h.id || null, ramGb });
  }
  const gb = r1(trains.reduce((a, t) => a + t.ramGb, 0));
  return { gb, trains, why: trains.length ? `${trains.map((t) => `the ${t.engine} train${t.id ? ` ${t.id}` : ''} (${t.ramGb} GB between its land runs)`).join(', ')}: STUDIO_ENGINE_TRAIN_RESERVE` : '' };
}

/**
 * The supervisor's session cap by RAM: { cap, why }. cap = min(configured, floor((RAM budget - heavy claims - running
 * engine trains between their land runs (engineTrainReserve)) / STUDIO_SESSION_RAM_GB (0.6))); no scan: configured. heavyRoot: where the locks are (the main checkout's .studio), default root.
 */
export function sessionCap({ configured, profile = null, holders = [], env = process.env, root = process.cwd(), heavyRoot = null, landGrowGb = 0 } = {}) {
  if (!profile) return { cap: configured, why: '' };
  const { env: e } = cfgEnv(root, env);
  const st = budgetState(profile, holders, { env: e });
  if (!Number.isFinite(st.usableRamGb)) return { cap: configured, why: '' };
  const per = Math.max(0.05, num(e.STUDIO_SESSION_RAM_GB, 0.6));
  const er = engineTrainReserve(heavyRoot || root, holders, { env: e });
  // 3.41 (c): landGrowGb, what running Play Mode land runs still grow by (heavy-jobs.mjs playGrowGb; STUDIO_RIG_LIVE).
  const grow = Number(landGrowGb) > 0 ? r1(Number(landGrowGb)) : 0;
  const room = Math.max(0, st.usableRamGb - st.claimedGb - er.gb - grow);
  const byRam = Math.floor(room / per);
  if (byRam >= configured) return { cap: configured, why: '', byRam, ...(er.gb ? { engineReserveGb: er.gb } : {}) };
  return { cap: byRam, byRam, ...(er.gb ? { engineReserveGb: er.gb } : {}), why: `RAM: ${st.usableRamGb} GB budget (${st.totalRamGb} GB, ${st.reserveGb} kept back) - ${st.claimedGb} GB of heavy claims${er.gb ? ` - ${er.gb} GB for ${er.why}` : ''}${grow ? ` - ${grow} GB a running Play Mode land run still grows by` : ''} leaves room for ${byRam} session${byRam === 1 ? '' : 's'} at ${per} GB each (STUDIO_SESSION_RAM_GB), under the pace's ${configured}` };
}

/**
 * A memory-kill signature in a finished job ({ status, signal, stdout, stderr }): a short text, or ''. Windows
 * STATUS_NO_MEMORY (0xC0000017: 3221225495 / -1073741801), Node "JavaScript heap out of memory", exit 137 on POSIX
 * (SIGKILL, the OOM killer).
 */
export function oomSignature(res, { platform = process.platform } = {}) {
  if (!res) return '';
  const code = res.status ?? res.code;
  if (code === 3221225495 || code === -1073741801) return `exit ${code} (0xC0000017, out of memory)`;
  const text = `${res.stdout || ''}\n${res.stderr || ''}`;
  if (/JavaScript heap out of memory/i.test(text)) return 'JavaScript heap out of memory';
  if (/0xC0000017/i.test(text)) return '0xC0000017 (out of memory)';
  if (platform !== 'win32' && code === 137) return 'exit 137 (killed: out of memory)';
  return '';
}
