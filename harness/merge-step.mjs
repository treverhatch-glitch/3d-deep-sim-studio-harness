/**
 * harness/merge-step.mjs — 3.5.1 (f4): a train's `git merge-tree --write-tree` and what its failure says.
 * A run with no exit status (git did not run: a spawn error, a signal) runs once more after MERGE_RETRY_MS. The error
 * names the exit status, signal and error and the free disk where the repo is: what is known, not a guess about the
 * git version. unity-train.mjs chainOnTarget returns it with infra: true; a train that cannot form its batch for it
 * keeps the queue and raises one alert (task.train.<x>.merge_failed, communicator.mjs).
 */
import { git as gitRun, freeDiskGb, r1 } from './helpers.mjs';
import { sleepMs } from './fsafe.mjs';

export const MERGE_RETRY_MS = 2000;
const ran = (r) => Number.isInteger(r?.status);

/** merge-tree of a and b in repo: spawnSync's result, plus { tries: 2, first } when the first run had no exit status. */
export function mergeTree(repo, a, b, { git = gitRun, wait = sleepMs, waitMs = MERGE_RETRY_MS } = {}) {
  const first = git(repo, 'merge-tree', '--write-tree', a, b);
  if (ran(first)) return first;
  wait(waitMs);
  return { ...git(repo, 'merge-tree', '--write-tree', a, b), tries: 2, first: mergeTreeSaid(first) };
}

/** "exit status 128" or "no exit status (signal SIGKILL, error ENOMEM: ...)". */
export function mergeTreeSaid(mt) {
  const said = mt?.error?.message ? `: ${String(mt.error.message).slice(0, 120)}` : '';
  const err = mt?.error ? `error ${mt.error.code || ''}${said}`.trim() : '';
  const parts = [mt?.signal ? `signal ${mt.signal}` : '', err].filter(Boolean);
  const why = parts.length ? ` (${parts.join(', ')})` : '';
  return ran(mt) ? `exit status ${mt.status}${why}` : `no exit status${why}`;
}

/** The message for a merge-tree that neither merged (0) nor found a conflict (1). */
export function mergeTreeError(mt, repo, { free = freeDiskGb } = {}) {
  const gb = free(repo);
  const last = String(mt?.stderr || '').trim().split('\n').pop();
  const again = mt?.tries === 2 ? `; it ran twice ${MERGE_RETRY_MS / 1000} s apart (the first: ${mt.first})` : '';
  const disk = gb === null ? 'free disk unknown' : `${r1(gb)} GB free on the disk of ${repo}`;
  return `git merge-tree --write-tree failed: ${mergeTreeSaid(mt)}${last ? `: ${last.slice(0, 200)}` : ''}${again}; ${disk}`;
}
