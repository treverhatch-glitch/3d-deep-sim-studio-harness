/**
 * harness/ended-check.mjs — 3.70 (d): "has this process ended?" for a check that ended a process tree (the first-day
 * check's hang-watch row). It looks again for up to `ms` (the waitSync helper): a process that is gone, or whose number
 * another program now holds (a start time that differs from the recorded one), counts as ended. Only a process that is
 * alive with the same start is not.
 */
import fs from 'node:fs';
import { waitSync } from './helpers.mjs';
import { liveAs } from './proc-identity.mjs';

// Linux: a process that ended but is not yet collected by its parent (state Z) is gone for this question.
const zombie = (pid) => { try { return /^\d+ \(.*\) Z/s.test(fs.readFileSync(`/proc/${pid}/stat`, 'utf8')); } catch { return false; } };

/** true when the process `pid` recorded as `recorded` ({ start, proc? }) has ended, within `ms` (default 5000). */
export function treeEnded(pid, recorded, { ms = 5000, alive = liveAs } = {}) {
  const live = () => Boolean(alive(pid, recorded, { eperm: false })) && !zombie(pid);
  return waitSync(() => !live(), ms);
}
