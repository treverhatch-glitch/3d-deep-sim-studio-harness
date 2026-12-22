/**
 * harness/git-files.mjs — many files of one commit in one git call (git cat-file --batch). A `git show` per file costs a
 * process each, which on a busy machine is most of the time of a lane check.
 *   filesAt(repo, ref, files) -> Map(file -> its text); a file the commit does not have is not in it. Throws when git fails.
 */
import { spawnSync } from 'node:child_process';

export function filesAt(repo, ref, files) {
  const found = new Map();
  if (!files.length) return found;
  const input = `${files.map((f) => `${ref}:${f}`).join('\n')}\n`;
  const r = spawnSync('git', ['cat-file', '--batch'], { cwd: repo, input, windowsHide: true, maxBuffer: 256 * 1024 * 1024 });
  if (r.error || r.status !== 0) throw new Error(`git cat-file: ${String(r.error?.message || r.stderr).trim().slice(0, 200)}`);
  let at = 0;
  for (const f of files) {
    const end = r.stdout.indexOf(10, at);
    const size = Number(/^[0-9a-f]+ blob (\d+)$/.exec(r.stdout.toString('latin1', at, end))?.[1] ?? NaN);
    at = end + 1;
    if (Number.isNaN(size)) continue;
    found.set(f, r.stdout.toString('utf8', at, at + size));
    at += size + 1;
  }
  return found;
}
