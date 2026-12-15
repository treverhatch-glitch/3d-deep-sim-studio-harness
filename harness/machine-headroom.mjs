/**
 * harness/machine-headroom.mjs — the machine's headroom for a second concurrent stage and for new builder sessions:
 * available RAM and the commit charge (the commit limit less the committed bytes, where the machine's probe gives them:
 * Windows). A sensor that cannot be read is missing, never "plenty": a second stage then waits, while a session is
 * still allowed (a session is not a heavy job). Tests pass a probe, or set the harness's own
 * STUDIO_TEST_LIVE_MEM (machine.mjs: a JSON of freeGb, commitUsedGb, commitLimitGb), and never touch the real
 * machine. Imports only machine.mjs (memNow) and node built-ins.
 * canAdmitSlot2: the admission rule of pipeline slot 2 (harness/slot2.mjs), pure, with its hysteresis state passed in.
 */
import { memNow, scanOff } from './machine.mjs';

export const HEADROOM = Object.freeze({
  availGb: 12, commitGb: 16, unmeasuredPeakGb: 28, reserveGb: 4, stopAvailGb: 6, stopCommitGb: 8, sessionCommitGb: 8,
});

const PROBE_TTL_MS = 10000;
let probeCache = null;

const fin = (x) => (Number.isFinite(x) ? x : null);

/**
 * The default probe: the harness's own live memory probe (machine.mjs memNow: free RAM, and on Windows the commit charge),
 * kept for 10 seconds in this process. With the machine scan off (STUDIO_MACHINE_SCAN=off) nothing is read.
 */
export function defaultProbe({ env = process.env, now = Date.now() } = {}) {
  if (scanOff(env)) return {};
  if (!probeCache || now - probeCache.at >= PROBE_TTL_MS || env.STUDIO_TEST_LIVE_MEM) {
    let ram = null;
    try { ram = memNow({ env })?.ram || null; } catch { ram = null; }
    probeCache = { at: now, ram };
  }
  const r = probeCache.ram;
  // The commit charge is a hard limit on Windows only; elsewhere the figures are an accounting heuristic and are not used.
  const hard = process.platform === 'win32' || Boolean(env.STUDIO_TEST_LIVE_MEM);
  return {
    availGb: fin(r?.freeGb), commitUsedGb: hard ? fin(r?.commitUsedGb) : null,
    commitLimitGb: hard ? fin(r?.commitLimitGb) : null, gpuFreeGb: null,
  };
}

/**
 * The headroom now: { availRamGb, commitHeadroomGb, gpuFreeGb, missing: [names], at }. A probe that throws gives both sensors
 * missing.
 */
export function machineHeadroom({ probe = defaultProbe, env = process.env, now = Date.now() } = {}) {
  let p = {};
  try { p = probe({ env, now }) || {}; } catch { p = {}; }
  const availRamGb = fin(p.availGb);
  const commitHeadroomGb = fin(p.commitLimitGb) !== null && fin(p.commitUsedGb) !== null ? p.commitLimitGb - p.commitUsedGb : null;
  const missing = [];
  if (availRamGb === null) missing.push('availRamGb');
  if (commitHeadroomGb === null) missing.push('commitHeadroomGb');
  return { availRamGb, commitHeadroomGb, gpuFreeGb: fin(p.gpuFreeGb), missing, at: new Date(now).toISOString() };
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
