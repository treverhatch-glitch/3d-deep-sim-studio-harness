/**
 * harness/wip.mjs — uncommitted work saved as a patch in .studio/wip/<task>-<agent>.patch, so a hand-back,
 * a stop or a forced done never loses it. Used by the launcher and by task done --force.
 */
import fs from 'node:fs';
import path from 'node:path';
import { git, slashPath } from './helpers.mjs';
import { REPO_ROOT, STUDIO_STATE_DIR } from './event.mjs';

export const WIP_DIR = path.join(STUDIO_STATE_DIR, 'wip');

/** The uncommitted changes under `claims` (path:… keys; every change when there are none) as a patch file. */
export function savePatch(agent, taskId, claims, { suffix = '', cwd = REPO_ROOT } = {}) {
  const paths = claims.filter((k) => k.startsWith('path:')).map((k) => k.slice(5)).filter(Boolean);
  const scope = paths.length ? ['--', ...paths] : [];
  const tracked = git(cwd, 'diff', 'HEAD', ...scope).stdout || '';
  const untracked = (git(cwd, 'ls-files', '--others', '--exclude-standard', ...scope).stdout || '').split('\n').filter(Boolean);
  const extra = untracked.map((f) => git(cwd, 'diff', '--no-index', '--', '/dev/null', f).stdout || '').join('');
  const patch = tracked + extra;
  if (!patch.trim()) return null;
  fs.mkdirSync(WIP_DIR, { recursive: true });
  const file = path.join(WIP_DIR, `${taskId || 'no-task'}-${agent}${suffix}.patch`);
  fs.writeFileSync(file, patch);
  return slashPath(path.relative(REPO_ROOT, file));
}
