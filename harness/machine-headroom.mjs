/**
 * harness/machine-headroom.mjs — the machine's headroom for a second concurrent stage and for new builder sessions:
 * available RAM and the commit charge (the commit limit less the committed bytes, where the machine's probe gives them:
 * Windows). A sensor that cannot be read is missing, never "plenty": a second stage then waits, while a session is
 * still allowed (a session is not a heavy job). Tests pass a probe, or set the harness's own
 * STUDIO_TEST_LIVE_MEM (machine.mjs: a JSON of freeGb, commitUsedGb, commitLimitGb), and never touch the real
 * machine. Imports only machine.mjs, disk-floor.mjs and node built-ins.
 * canAdmitSlot2: the admission rule of pipeline slot 2 (harness/slot2.mjs), pure, with its hysteresis state passed in.
 */
import os from 'node:os';
import { diskBudget, memNow, scanOff } from './machine.mjs';
import { DEFAULT_MIN_FREE_GB } from './disk-floor.mjs';

export const HEADROOM = Object.freeze({
  availGb: 12, commitGb: 16, unmeasuredPeakGb: 28, reserveGb: 4, stopAvailGb: 6, stopCommitGb: 8, sessionCommitGb: 8,
});

const PROBE_TTL_MS = 10000;
let probeCache = null;

const fin = (x) => (Number.isFinite(x) ? x : null);

/**
 * The default probe: the harness's own live memory probe (machine.mjs memNow: free RAM, and on Windows the commit charge),
 * kept for 10 seconds in this process (fresh: read now). With the machine scan off (STUDIO_MACHINE_SCAN=off) nothing is read.
 */
export function defaultProbe({ env = process.env, now = Date.now(), fresh = false, platform } = {}) {
  if (scanOff(env)) return {};
  if (fresh || !probeCache || now - probeCache.at >= PROBE_TTL_MS || env.STUDIO_TEST_LIVE_MEM) {
    let ram = null;
    try { ram = memNow({ env })?.ram || null; } catch (e) {
      ram = null;
      process.stderr.write(`[machine-headroom] memory probe failed: ${e.message}\n`);
    }
    probeCache = { at: now, ram };
  }
  const r = probeCache.ram;
  // The commit charge is a hard limit on Windows only; elsewhere the figures are an accounting heuristic and are not used.
  const hard = (platform ?? process.platform) === 'win32' || (platform === undefined && Boolean(env.STUDIO_TEST_LIVE_MEM));
  return {
    availGb: fin(r?.freeGb), commitUsedGb: hard ? fin(r?.commitUsedGb) : null,
    commitLimitGb: hard ? fin(r?.commitLimitGb) : null, gpuFreeGb: null, commitApplies: hard,
  };
}

/**
 * The headroom now: { availRamGb, commitHeadroomGb, gpuFreeGb, missing: [names], at }. A probe that throws gives both sensors
 * missing.
 */
export function machineHeadroom({ probe = defaultProbe, env = process.env, now = Date.now(), fresh = false } = {}) {
  let p = {};
  try { p = probe({ env, now, fresh }) || {}; } catch (e) {
    p = {};
    process.stderr.write(`[machine-headroom] probe failed: ${e.message}\n`);
  }
  const availRamGb = fin(p.availGb);
  const commitHeadroomGb = fin(p.commitLimitGb) !== null && fin(p.commitUsedGb) !== null ? p.commitLimitGb - p.commitUsedGb : null;
  const missing = [];
  if (availRamGb === null) missing.push('availRamGb');
  if (commitHeadroomGb === null) missing.push('commitHeadroomGb');
  return { availRamGb, commitHeadroomGb, gpuFreeGb: fin(p.gpuFreeGb), missing, commitApplies: p.commitApplies !== false,
    at: new Date(now).toISOString() };
}

/**
 * THE memory rule for starting something heavy: measured available RAM must cover needGb everywhere (missing: no). The
 * commit headroom must too where it is a measure: on Windows (platform 'win32', or a headroom whose probe says
 * commitApplies) a missing commit figure refuses; elsewhere the commit test is not applicable and RAM alone decides.
 * { ok, reason: fits|unknown_ram|unknown_commit|low_ram|low_commit, why, missing: [names], commit: 'measured'|'n/a' }.
 */
export function memoryCovers({ headroom = {}, needGb = 0, platform } = {}) {
  const applies = platform !== undefined ? platform === 'win32' : headroom.commitApplies !== false;
  const a = fin(headroom.availRamGb);
  const c = applies ? fin(headroom.commitHeadroomGb) : null;
  const need = gb1(Number(needGb) || 0);
  const missing = [...(a === null ? ['availRamGb'] : []), ...(applies && c === null ? ['commitHeadroomGb'] : [])];
  const out = (ok, reason, why) => ({ ok, reason, why, missing, commit: applies ? 'measured' : 'n/a' });
  if (a === null) return out(false, 'unknown_ram', 'MISSING TELEMETRY: availRamGb unknown');
  if (applies && c === null) return out(false, 'unknown_commit', 'MISSING TELEMETRY: commitHeadroomGb unknown');
  if (a < need) return out(false, 'low_ram', `free RAM ${gb1(a)} GB is under ${need} GB`);
  if (applies && c < need) return out(false, 'low_commit', `commit headroom ${gb1(c)} GB is under ${need} GB`);
  const cw = applies ? `, commit headroom ${gb1(c)} GB` : ' (commit headroom not a measure here)';
  return out(true, 'fits', `free RAM ${gb1(a)} GB${cw} cover ${need} GB`);
}

/**
 * May a second concurrent stage start? Every rule must hold: no sensor missing; available RAM >= 12 GB; commit headroom
 * >= 16 GB; peak (an unmeasured stage: 28 GB) plus the reserve (4 GB) fits in the available RAM. why names the first failure.
 */
export function secondStageAdmit({ headroom, peakGb = null, reserveGb = HEADROOM.reserveGb } = {}) {
  const missing = headroom.missing || [];
  if (missing.length) return { ok: false, why: `MISSING TELEMETRY: ${missing.join(', ')} unknown, a second stage waits`, missing };
  const a = headroom.availRamGb;
  const c = headroom.commitHeadroomGb;
  if (a < HEADROOM.availGb) return { ok: false, why: `available RAM ${a} GB is under ${HEADROOM.availGb} GB`, missing };
  if (c < HEADROOM.commitGb) return { ok: false, why: `commit headroom ${c} GB is under ${HEADROOM.commitGb} GB`, missing };
  const peak = peakGb ?? HEADROOM.unmeasuredPeakGb;
  if (peak + reserveGb > a) return { ok: false, why: `peak ${peak} GB + reserve ${reserveGb} GB exceeds available RAM ${a} GB`, missing };
  return { ok: true, why: `available RAM ${a} GB, commit headroom ${c} GB, peak ${peak} GB + reserve ${reserveGb} GB fit`, missing };
}

/** While two stages run: keep is false below 6 GB available RAM or 8 GB commit headroom, or when a sensor is missing. */
export function secondStageKeep({ headroom } = {}) {
  const missing = headroom.missing || [];
  if (missing.length) return { keep: false, why: `MISSING TELEMETRY: ${missing.join(', ')} unknown, one stage stops` };
  if (headroom.availRamGb < HEADROOM.stopAvailGb) {
    return { keep: false, why: `available RAM ${headroom.availRamGb} GB is under ${HEADROOM.stopAvailGb} GB` };
  }
  if (headroom.commitHeadroomGb < HEADROOM.stopCommitGb) {
    return { keep: false, why: `commit headroom ${headroom.commitHeadroomGb} GB is under ${HEADROOM.stopCommitGb} GB` };
  }
  return { keep: true, why: '' };
}

/**
 * May a new builder session start? No when the commit headroom is under the floor. A missing commit sensor does not deny:
 * sessions are not heavy jobs, so the answer is ok with a note.
 */
export function sessionsAllowed({ headroom, floorGb = HEADROOM.sessionCommitGb } = {}) {
  const c = headroom.commitHeadroomGb;
  if (c === null || c === undefined) return { ok: true, why: 'commit charge unknown (MISSING TELEMETRY)' };
  if (c < floorGb) return { ok: false, why: `commit headroom ${c} GB is under ${floorGb} GB: no new builder session` };
  return { ok: true, why: '' };
}

/**
 * The disk check before a session or a heavy job starts, measured now at every call (one statfs, also with the machine scan off).
 * { ok, freeGb, minFreeGb, reason, why }: an unreadable figure refuses unless disk.hardFloorGb is 0.
 */
export function diskFloorGuard({ root, env = process.env, statfs, profile = null, minFreeGb } = {}) {
  const d = diskBudget({ ...(root ? { root } : {}), env, ...(statfs ? { statfs } : {}), profile, minFreeGb });
  const out = { ok: d.ok, freeGb: d.freeGb, minFreeGb: d.minFreeGb, reason: d.reason, why: '' };
  if (d.ok) return out;
  const said = d.freeGb === null ? d.why : `${d.freeGb} GB free is under hard floor ${d.minFreeGb} GB`;
  return { ...out, why: `${d.reason}: ${said} (disk.hardFloorGb; 0 turns the floor off)` };
}

/** Free RAM in GB read now, no cache and no process start where Node's own figure is right; null when unknown. */
export function liveFreeRamGb({ env = process.env, platform = process.platform, freemem = os.freemem } = {}) {
  if (env.STUDIO_TEST_LIVE_MEM || platform === 'darwin') return fin(memNow({ env })?.ram?.freeGb);
  const gb = freemem() / 1024 ** 3;
  return Number.isFinite(gb) && gb > 0 ? gb : null;
}

/** May a session of sessionGb start with floorGb of RAM kept free? Read live at every call; an unknown figure refuses. */
export function builderRamGuard({ env = process.env, sessionGb = 0.6, floorGb = 3, probe = liveFreeRamGb } = {}) {
  let free = null; let err = '';
  try { free = fin(probe({ env })); } catch (e) { err = `: ${e.message}`; }
  const need = gb1(sessionGb + floorGb);
  if (free === null) {
    return { ok: false, reason: 'unknown_ram', freeRamGb: null, needGb: need, why: `unknown_ram: free RAM is not readable${err}` };
  }
  if (free < need) {
    const why = `low_ram: ${gb1(free)} GB of RAM free is under ${need} GB (the session ${sessionGb} GB + the ${floorGb} GB floor)`;
    return { ok: false, reason: 'low_ram', freeRamGb: gb1(free), needGb: need, why };
  }
  return { ok: true, reason: 'fits', freeRamGb: gb1(free), needGb: need, why: '' };
}

/** The second engine gate's own floors: free RAM, and disk for each new work copy with its engine cache. */
export const SECOND_GATE = Object.freeze({ minFreeRamGb: 10, worktreeGb: 25, libraryMarginGb: 10 });

/**
 * May a second engine gate start? Every figure is measured by the caller now (liveFreeRamGb, diskBudget), never from a
 * cached profile. Disk: the copy budget (disk.minFreeGb) plus, per new work copy, the larger of 25 GB and the measured cache + 10 GB.
 * { admit, reason: ADMITTED|UNKNOWN_RAM|RAM_BELOW_SECOND_GATE_FLOOR|UNKNOWN_DISK|DISK_BELOW_SECOND_GATE_FLOOR, why, diskFloorGb }.
 */
export function secondGateAdmission({ freeRamGb, freeDiskGb, newWorktrees = 1, measuredLibraryGb = null, cfg = {} } = {}) {
  const copies = Number.isInteger(newWorktrees) && newWorktrees >= 0 ? newWorktrees : 1;
  const lib = fin(measuredLibraryGb);
  const each = Math.max(SECOND_GATE.worktreeGb, lib === null ? 0 : lib + SECOND_GATE.libraryMarginGb);
  const base = fin(cfg?.disk?.minFreeGb) !== null && cfg.disk.minFreeGb >= 0 ? cfg.disk.minFreeGb : DEFAULT_MIN_FREE_GB;
  const diskFloorGb = gb1(base + copies * each);
  const out = (admit, reason, why) => ({ admit, reason, why, diskFloorGb, minFreeRamGb: SECOND_GATE.minFreeRamGb });
  const ram = fin(freeRamGb); const disk = fin(freeDiskGb);
  if (ram === null) return out(false, 'UNKNOWN_RAM', 'free RAM is not known: no second gate');
  if (ram < SECOND_GATE.minFreeRamGb) {
    return out(false, 'RAM_BELOW_SECOND_GATE_FLOOR', `free RAM ${gb1(ram)} GB is under ${SECOND_GATE.minFreeRamGb} GB: no second gate`);
  }
  if (disk === null) return out(false, 'UNKNOWN_DISK', 'free disk is not known: no second gate');
  if (disk < diskFloorGb) {
    const why = `free disk ${gb1(disk)} GB is under ${diskFloorGb} GB (${base} GB + ${copies} new work copies of ${gb1(each)} GB)`;
    return out(false, 'DISK_BELOW_SECOND_GATE_FLOOR', why);
  }
  return out(true, 'ADMITTED', `free RAM ${gb1(ram)} GB and free disk ${gb1(disk)} GB clear the second gate's floors`);
}

/**
 * May a NEW agent start while a land stage runs? stage: { stage, reserveGb } of the running land stage (stage-reserve.mjs
 * landStageNow), or null (no land run: ok). memoryCovers decides for sessionGb plus the stage's reserve (a missing
 * available-RAM figure refuses; commit only where it is a measure). { ok, why, reason } (reason: a code for the signal).
 */
export function headroomGuard({ headroom = {}, stage = null, sessionGb = 0.6, platform } = {}) {
  if (!stage) return { ok: true, why: 'no land run is live', reason: 'no_land' };
  const need = Math.round(((Number(sessionGb) || 0) + (Number(stage.reserveGb) || 0)) * 10) / 10;
  const m = memoryCovers({ headroom, needGb: need, platform });
  const at = `beside the ${stage.stage || 'land'} stage (the session ${sessionGb} GB + its reserve ${stage.reserveGb} GB)`;
  return { ok: m.ok, why: m.ok ? `${m.why} ${at}` : `no new agent ${at}: ${m.why}`, reason: m.reason };
}

/** Slot 2 (the next batch's CPU-only work beside the land run) defaults; studio/game.json `pipeline` overrides them. */
export const SLOT2 = Object.freeze({ commitFloorGb: 8, vramFloorGb: 2, defaultPeakGb: 6, hysteresisMin: 2 });

const gb1 = (x) => (x === null ? null : Math.round(x * 10) / 10);

/**
 * Hysteresis: once `state.blocked` (a refusal or a suspension), ok holds only after it held for `holdMs` without a break.
 * { ok, state, waitMs? }; the state is plain JSON for the caller to keep.
 */
export function heldFor(state, ok, now, holdMs) {
  const s = state || {};
  if (!ok) return { ok: false, state: { ...s, blocked: true, okSince: null, refusedAt: now } };
  if (!s.blocked) return { ok: true, state: { ...s, okSince: null } };
  const since = Number.isFinite(s.okSince) ? s.okSince : now;
  if (now - since >= holdMs) return { ok: true, state: { ...s, blocked: false, okSince: null } };
  return { ok: false, waitMs: holdMs - (now - since), state: { ...s, okSince: since } };
}

/**
 * May slot 2 start? Commit headroom (else, where the commit charge is not known, available RAM: said in why) must be at
 * least the floor plus the p95 peak of what slot 2 runs (the logbook's, else the configured default: peakSource says
 * which). With gpu (a second GPU editor) free VRAM must also clear its floor plus its peak, and the GPU lock must be
 * free. After a refusal the figures must hold for hysteresisMin minutes. { admit, why, state, figures }.
 */
export function canAdmitSlot2({ headroom = {}, p95PeakGb = null, vram, vramPeakGb = null, gpu = false, gpuLocked = false,
  state = {}, now = Date.now(), floors = {} } = {}) {
  const f = { ...SLOT2, ...floors };
  const measured = fin(p95PeakGb) !== null;
  const peak = measured ? p95PeakGb : f.defaultPeakGb;
  const peakSource = measured ? 'logbook' : 'default';
  const commit = fin(headroom.commitHeadroomGb);
  const free = commit ?? fin(headroom.availRamGb);
  const basis = commit !== null ? 'commit headroom' : 'available RAM (commit charge unknown)';
  const vfree = fin(vram === undefined ? headroom.gpuFreeGb : vram);
  const vpeak = fin(vramPeakGb) ?? peak;
  const figures = { commitFreeGb: gb1(free), vramFreeGb: gb1(vfree), peakGb: peak, peakSource };
  let why = '';
  if (free === null) why = 'MISSING TELEMETRY: neither the commit headroom nor available RAM is known';
  else if (free < f.commitFloorGb + peak) {
    why = `${basis} ${gb1(free)} GB is under the floor ${f.commitFloorGb} GB + the ${peakSource} p95 peak ${peak} GB`;
  } else if (gpu && gpuLocked) why = 'the GPU lock (machine:gpu) is held: no second GPU editor';
  else if (gpu && vfree === null) why = 'free VRAM is not known: no second GPU editor';
  else if (gpu && vfree < f.vramFloorGb + vpeak) {
    why = `free VRAM ${gb1(vfree)} GB is under the floor ${f.vramFloorGb} GB + the peak ${vpeak} GB: no second GPU editor`;
  }
  const h = heldFor(state, !why, now, f.hysteresisMin * 60000);
  if (why) return { admit: false, why, state: h.state, figures };
  const fits = `${basis} ${gb1(free)} GB clears the floor ${f.commitFloorGb} GB + the ${peakSource} p95 peak ${peak} GB`;
  if (!h.ok) {
    const held = Math.round((f.hysteresisMin * 60000 - h.waitMs) / 1000);
    return { admit: false, why: `${fits}, but only for ${held} s of the ${f.hysteresisMin} min after a refusal`, state: h.state, figures };
  }
  return { admit: true, why: fits, state: h.state, figures };
}
