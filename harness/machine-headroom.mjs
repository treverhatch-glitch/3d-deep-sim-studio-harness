/**
 * harness/machine-headroom.mjs — the machine's headroom for a second concurrent stage and for new builder sessions:
 * available RAM and the commit charge (the commit limit less the committed bytes, where the machine's probe gives them:
 * Windows). A sensor that cannot be read is missing, never "plenty": a second stage then waits, while a session is
 * still allowed (a session is not a heavy job). Tests pass a probe, or set the harness's own
 * STUDIO_TEST_LIVE_MEM (machine.mjs: a JSON of freeGb, commitUsedGb, commitLimitGb), and never touch the real
 * machine. Imports only machine.mjs (memNow) and node built-ins.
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
