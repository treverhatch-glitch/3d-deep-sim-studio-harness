/**
 * harness/disk-floor.mjs: the two free-disk settings of studio/game.json, for harness/machine.mjs (diskBudget, diskMinGb and
 * diskStop there are the canonical checks).
 *   disk.hardFloorGb  the hard floor: under it no session and no heavy job starts (10; 0 turns it off)
 *   disk.minFreeGb    the budget for new work copies and the second gate, over STUDIO_DISK_MIN_FREE_GB. It stops no
 *                     session and no job in a copy that is there already.
 */
import path from 'node:path';
import { readJson } from './fsafe.mjs';
import { isOff, num, r1 } from './helpers.mjs';

/** The least free disk a session start or a heavy job needs when disk.hardFloorGb is unset. */
const DEFAULT_HARD_FLOOR_GB = 10;
/** The second gate's base when the copy budget is unset (machine-headroom.mjs secondGateAdmission adds the copies to it). */
export const DEFAULT_MIN_FREE_GB = 10;

/** studio/game.json disk.<key> in GB (0: off), or null when it is unset or not a number of 0 or more. */
function diskSetting(root, key) {
  const raw = root ? readJson(path.join(root, 'studio', 'game.json'), null)?.disk?.[key] : undefined;
  return typeof raw === 'number' && Number.isFinite(raw) && raw >= 0 ? raw : null;
}

/** freeGb against a floor: { ok, minFreeGb, reason }. An unknown figure is not ok unless the floor is 0. */
export function evalDiskFloor(freeGb, minFreeGb) {
  if (!(minFreeGb > 0)) return { ok: true, minFreeGb: 0, reason: 'floor_off' };
  if (typeof freeGb !== 'number' || !Number.isFinite(freeGb)) return { ok: false, minFreeGb, reason: 'unknown_disk' };
  const ok = freeGb >= minFreeGb;
  return { ok, minFreeGb, reason: ok ? 'ok' : 'disk_below_hard_floor' };
}

/** The env's own copy budget (STUDIO_DISK_MIN_FREE_GB; off: 0), else `dflt`. */
const envFloorGb = (env, dflt) => (isOff(env.STUDIO_DISK_MIN_FREE_GB) ? 0 : num(env.STUDIO_DISK_MIN_FREE_GB, dflt));
/** The hard floor of a session start and a heavy job: disk.hardFloorGb, else 10 GB. The copy budget never moves it. */
export const startFloorGb = (root) => diskSetting(root, 'hardFloorGb') ?? DEFAULT_HARD_FLOOR_GB;
/** The base a second gate adds its copies to: the copy budget (disk.minFreeGb, else the env's), else 10 GB. */
export const secondGateBaseGb = (root, env = process.env) => diskSetting(root, 'minFreeGb') ?? envFloorGb(env, DEFAULT_MIN_FREE_GB);
/** The floor a new work copy needs: the copy budget's two settings, else 5% of the volume and at least 20 GB (a copy is large). */
export const copyFloorGb = (root, env = process.env, totalGb = null) => diskSetting(root, 'minFreeGb')
  ?? envFloorGb(env, Math.max(20, Number.isFinite(totalGb) ? r1(totalGb * 0.05) : 20));

/** One statfs of root's volume: { freeGb, totalGb }, or { freeGb: null, totalGb: null, why }. */
export function readDisk(root, statfs) {
  const gb = (s, blocks) => r1((Number(blocks) * Number(s.bsize)) / 1024 ** 3);
  try {
    const s = statfs(root);
    return { freeGb: gb(s, s.bavail), totalGb: gb(s, s.blocks) };
  } catch (e) { return { freeGb: null, totalGb: null, why: e.message }; }
}

/** One disk reading: ok (over the hard floor: a session or a heavy job may start) and low (under the copy budget), with why. */
export function judgeDisk(d, { root, env, minFreeGb }) {
  const { freeGb, totalGb = null } = d;
  const start = evalDiskFloor(freeGb, minFreeGb ?? startFloorGb(root));
  if (freeGb === null) return { ...start, low: false, freeGb, totalGb: null, minGb: null, why: `free disk is not readable: ${d.why}` };
  const minGb = copyFloorGb(root, env, totalGb);
  const low = minGb > 0 && freeGb < minGb;
  const why = low ? `disk low: ${freeGb} GB free (under ${minGb} GB, STUDIO_DISK_MIN_FREE_GB)` : '';
  return { ...start, low, freeGb, totalGb, minGb, why };
}
