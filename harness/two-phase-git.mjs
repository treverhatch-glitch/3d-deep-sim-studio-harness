/**
 * harness/two-phase-git.mjs — the git side of two-phase landing: a landing's prefix commits, the revert commit, and
 * moving the target (harness/two-phase.mjs re-exports them).
 */
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { git, stdoutOf as out, short8 as short } from './helpers.mjs';

const BOT = {
  GIT_AUTHOR_NAME: 'launcher',
  GIT_AUTHOR_EMAIL: 'launcher@studio.local',
  GIT_COMMITTER_NAME: 'launcher',
  GIT_COMMITTER_EMAIL: 'launcher@studio.local',
};

const isAnc = (repo, a, b) => git(repo, 'merge-base', '--is-ancestor', a, b).status === 0;
export const headOf = (repo, branch) => out(git(repo, 'rev-parse', '--verify', '--quiet', `refs/heads/${branch}^{commit}`));
const treeOf = (repo, c) => out(git(repo, 'rev-parse', '--verify', '--quiet', `${c}^{tree}`));

/**
 * The commits one landing made of its lanes: the landed merge (the newest first-parent merge in from..to whose second
 * parent holds every lane) and, per lane in order, `prefix` (the target with lanes 0..k) and `before` (with lanes 0..k-1).
 * The train's chain (unity-train.mjs chainOnTarget) builds exactly these. { merge, prefixes | null }.
 */
export function chainPrefixes(repo, { from, to, lanes = [] }) {
  const fp = out(git(repo, 'rev-list', '--first-parent', '--parents', `${from}..${to}`))
    .split('\n').filter(Boolean).map((l) => l.split(' '));
  const m = fp.find(([, , p2]) => p2 && lanes.every((l) => isAnc(repo, l.head, p2)));
  const head = m ? m[2] : to;
  const list = out(git(repo, 'rev-list', '--first-parent', '--reverse', `${from}..${head}`)).split('\n').filter(Boolean);
  let at = 0;
  let before = from;
  const res = [];
  for (const l of lanes) {
    const i = list.findIndex((c, j) => j >= at && isAnc(repo, l.head, c));
    if (i < 0 || !isAnc(repo, before, list[i])) return { merge: m?.[0] || null, prefixes: null };
    res.push({ task: l.task, agent: l.agent || null, branch: l.branch || null, head: l.head, prefix: list[i], before });
    before = list[i];
    at = i;
  }
  return { merge: m?.[0] || null, prefixes: res };
}

function revertConflict(mt, tip, task) {
  const files = String(mt.stdout || '').split('\n').slice(1).map((x) => x.trim())
    .filter((x) => x && !/^(Auto-merging|CONFLICT)/.test(x));
  const where = files.length ? ` in ${files.slice(0, 5).join(', ')}` : '';
  return {
    conflict: true,
    files: [...new Set(files)].slice(0, 20),
    why: `reverting ${task} on ${short(tip)} conflicts${where} (later work changed the same lines)`,
  };
}

function revertMessage({ task, train, tests, tip, prefix, before }) {
  const red = tests.length ? `Red after the landing: ${tests.slice(0, 8).join(', ')}${tests.length > 8 ? ', ...' : ''}\n` : '';
  return `Revert ${task}: red after landing (two-phase landing${train ? `, train ${train}` : ''})\n\n`
    + `This undoes ${task}'s change (${short(before)}..${short(prefix)}) on top of ${short(tip)}, as git revert of its merge does.\n`
    + `${red}\nStudio-Post-Land-Revert: ${task} ${prefix}`;
}

/**
 * The revert of one lane's change (before -> prefix) on `tip`, as a commit object (no ref moves): git revert's own
 * three-way merge (base prefix, ours tip, theirs before). { sha } | { conflict, why } | { empty, why } | { error }.
 */
export function revertCommit(repo, { tip, prefix, before, task, train = '', tests = [] }) {
  const mt = git(repo, 'merge-tree', '--write-tree', '--name-only', `--merge-base=${prefix}`, tip, before);
  if (mt.status === 1) return revertConflict(mt, tip, task);
  if (mt.status !== 0) {
    return { error: `git merge-tree failed: ${String(mt.stderr || '').trim().split('\n').pop() || mt.status}` };
  }
  const tree = String(mt.stdout).split('\n')[0].trim();
  if (tree === treeOf(repo, tip)) return { empty: true, why: `reverting ${task} changes nothing on ${short(tip)} (already undone)` };
  const msg = revertMessage({ task, train, tests, tip, prefix, before });
  const c = spawnSync('git', ['commit-tree', tree, '-p', tip, '-m', msg], {
    cwd: repo, encoding: 'utf8', windowsHide: true, env: { ...process.env, ...BOT },
  });
  if (c.status === 0) return { sha: c.stdout.trim() };
  return { error: `git commit-tree failed: ${String(c.stderr || '').trim().split('\n').pop()}` };
}

/** Is a land run in the way of moving the target? A machine:heavy holder whose label names a land, or the land script's
 * lock file. '' when free. */
export async function landBusy(root, repo, engine, { env = process.env } = {}) {
  try {
    const { heavyHolders } = await import('./heavy.mjs');
    const h = heavyHolders(root, { env }).find((x) => /\bland\b|\bpost-land\b/i.test(String(x.label || '')));
    if (h) return `a land run holds the machine (${h.label}, pid ${h.pid})`;
  } catch { /* the lock file below still counts */ }
  const common = out(git(repo, 'rev-parse', '--git-common-dir'));
  const lock = common ? path.resolve(repo, common, `land-${engine}.lock`) : '';
  return lock && fs.existsSync(lock) ? `the land script's lock ${lock.split(path.sep).join('/')} is there` : '';
}

/** Move the target from `tip` to the revert commit, only if it is still at `tip` (compare and swap). '' or why not. */
export function moveTarget(repo, target, sha, tip) {
  const r = git(repo, 'update-ref', '-m', 'two-phase landing: revert after a red post-land run', `refs/heads/${target}`, sha, tip);
  if (r.status === 0) return '';
  return `${target} is no longer at ${short(tip)} (${String(r.stderr || '').trim().split('\n').pop() || 'update-ref refused'})`;
}
