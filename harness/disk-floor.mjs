/**
 * harness/disk-floor.mjs: reads the owner's one disk floor, studio/game.json disk.minFreeGb, for harness/machine.mjs
 * (diskBudget, diskMinGb and diskStop there are the canonical checks).
 */
import path from 'node:path';
import { readJson } from './fsafe.mjs';
import { isOff, num, r1 } from './helpers.mjs';

/** The least free disk a session start needs when neither disk.minFreeGb nor the env floor is set. */
export const DEFAULT_MIN_FREE_GB = 10;

/** disk.minFreeGb in GB (0: off), or null when it is unset or not a number of 0 or more. */
export function diskFloorSetting(root) {
  const raw = root ? readJson(path.join(root, 'studio', 'game.json'), null)?.disk?.minFreeGb : undefined;
  return typeof raw === 'number' && Number.isFinite(raw) && raw >= 0 ? raw : null;
}

/** freeGb against a floor: { ok, minFreeGb, reason }. An unknown figure is not ok unless the floor is 0. */
export function evalDiskFloor(freeGb, minFreeGb) {
  if (!(minFreeGb > 0)) return { ok: true, minFreeGb: 0, reason: 'floor_off' };
  if (typeof freeGb !== 'number' || !Number.isFinite(freeGb)) return { ok: false, minFreeGb, reason: 'unknown_disk' };
  const ok = freeGb >= minFreeGb;
  return { ok, minFreeGb, reason: ok ? 'ok' : 'disk_below_hard_floor' };
}

/** The env's own floor (STUDIO_DISK_MIN_FREE_GB; off: 0), else `dflt`. */
const envFloorGb = (env, dflt) => (isOff(env.STUDIO_DISK_MIN_FREE_GB) ? 0 : num(env.STUDIO_DISK_MIN_FREE_GB, dflt));
/** The floor a session start needs: disk.minFreeGb, else the env's, else 10 GB. */
export const startFloorGb = (root, env = process.env) => diskFloorSetting(root) ?? envFloorGb(env, DEFAULT_MIN_FREE_GB);
/** The floor a new work copy needs: the same two settings, else 5% of the volume and at least 20 GB (a copy is large). */
export const copyFloorGb = (root, env = process.env, totalGb = null) => diskFloorSetting(root)
  ?? envFloorGb(env, Math.max(20, Number.isFinite(totalGb) ? r1(totalGb * 0.05) : 20));

/** One statfs of root's volume: { freeGb, totalGb }, or { freeGb: null, totalGb: null, why }. */
export function readDisk(root, statfs) {
  const gb = (s, blocks) => r1((Number(blocks) * Number(s.bsize)) / 1024 ** 3);
  try {
    const s = statfs(root);
    return { freeGb: gb(s, s.bavail), totalGb: gb(s, s.blocks) };
  } catch (e) { return { freeGb: null, totalGb: null, why: e.message }; }
}

/** One disk reading against the floor: ok (a session may start) and low (under the floor for a new work copy), with why. */
export function judgeDisk(d, { root, env, minFreeGb }) {
  const { freeGb, totalGb = null } = d;
  const start = evalDiskFloor(freeGb, minFreeGb ?? startFloorGb(root, env));
  if (freeGb === null) return { ...start, low: false, freeGb, totalGb: null, minGb: null, why: `free disk is not readable: ${d.why}` };
  const minGb = copyFloorGb(root, env, totalGb);
  const low = minGb > 0 && freeGb < minGb;
  const why = low ? `disk low: ${freeGb} GB free (under ${minGb} GB, STUDIO_DISK_MIN_FREE_GB)` : '';
  return { ...start, low, freeGb, totalGb, minGb, why };
}
