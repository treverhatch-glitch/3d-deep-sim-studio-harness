/**
 * harness/disk-floor.mjs — NGS-9 (PR-02, INV-9.1): the hard free-disk admission floor for starting builders.
 * Reads `disk.minFreeGb` from studio/game.json (default 10 GB; 0 disables) and checks free disk space against it.
 * Leaf module (imports only node built-ins and fsafe.mjs) so machine.mjs and machine-headroom.mjs can share it.
 */
import path from 'node:path';
import { readJson } from './fsafe.mjs';

export const DEFAULT_MIN_FREE_GB = 10;

/** The configured hard free-disk floor in GB (disk.minFreeGb, default 10; 0 disables). */
export function diskMinFreeGb(root, override = undefined) {
  if (override !== undefined && override !== null && Number.isFinite(Number(override))) {
    return Math.max(0, Number(override));
  }
  const raw = root ? readJson(path.join(root, 'studio', 'game.json'))?.disk?.minFreeGb : undefined;
  const n = Number(raw);
  return raw !== undefined && Number.isFinite(n) && n >= 0 ? n : DEFAULT_MIN_FREE_GB;
}

/** Evaluate freeGb against the hard floor: { ok, minFreeGb, reason }. Unknown freeGb (null) does not block here. */
export function evalDiskFloor(root, freeGb, override = undefined) {
  const minFreeGb = diskMinFreeGb(root, override);
  if (freeGb === null || freeGb === undefined || !Number.isFinite(Number(freeGb))) {
    return { ok: true, minFreeGb, reason: 'unknown_disk' };
  }
  const ok = !(minFreeGb > 0 && Number(freeGb) < minFreeGb);
  return { ok, minFreeGb, reason: ok ? 'ok' : 'disk_below_hard_floor' };
}
