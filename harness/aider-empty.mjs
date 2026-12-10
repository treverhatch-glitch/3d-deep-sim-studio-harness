/**
 * harness/aider-empty.mjs — 3.70 (b): new files of 0 bytes that an aider run leaves are removed before the launcher
 * commits (aider creates a file it names before it edits it, and a run that gave up leaves it empty). Always on.
 */
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';

/** Removes the new (untracked or only added) files of 0 bytes in `cwd`; returns their paths as git shows them. */
export function dropEmptyNew(cwd, run = spawnSync) {
  const r = run('git', ['status', '--porcelain', '-z', '--untracked-files=all'], { windowsHide: true, cwd, encoding: 'utf8' });
  if (r?.status !== 0) return [];
  const gone = [];
  const parts = String(r.stdout || '').split('\0');
  for (let i = 0; i < parts.length; i++) {
    const e = parts[i];
    if (!e || e.length < 4) continue;
    if (/^[RC]/.test(e)) { i += 1; continue; }
    if (!/^(\?\?|A )/.test(e)) continue;
    const rel = e.slice(3);
    const file = path.join(cwd, rel);
    try {
      if (!fs.lstatSync(file).isFile() || fs.statSync(file).size !== 0) continue;
      if (e.startsWith('A ')) run('git', ['rm', '-q', '--cached', '--', rel], { windowsHide: true, cwd, encoding: 'utf8' });
      fs.rmSync(file, { force: true });
      gone.push(rel);
    } catch { /* a file that went away or can't be read stays as it is */ }
  }
  return gone;
}
