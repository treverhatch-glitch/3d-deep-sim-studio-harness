#!/usr/bin/env node
/**
 * harness/engine-lane.mjs — a task that works in a game's own repository gets a worktree of it, .lanes/engine/<ID>, on the task's
 * branch, with the target merged in. The project's own checkout and the land's worktree are never touched.
 *   npm run engine -- merge <ID> [--continue | --abort]     bring the target into the task's branch
 */
import fs from 'node:fs';
import path from 'node:path';
import { emitEvent } from './event.mjs';
import { projectOf } from './engines/project.mjs';
import { listLocks } from './lock.mjs';
import { diskRefusal } from './machine.mjs';
import { engineRepo, engineTarget, engineTask, projectDirOf, setEngineTask } from './engine-tracks.mjs';
import { git, slash, stdoutOf as out } from './helpers.mjs';
import { mainRoot } from './main-root.mjs';
import { laneCopies, removeLaneCopy } from './worktree.mjs';

const plain = (b) => /^[A-Za-z0-9][\w./-]*$/.test(b) && !b.includes('..') && !b.endsWith('.lock');
export const engineLaneDir = (id, root = mainRoot()) => path.join(root, '.lanes', 'engine', String(id));
/**
 * The project a command typed by hand means: the folder it names, else the one it was typed in, else the work copy of the only game
 * task this agent holds, else the main checkout's. A check of the wrong copy is a false green, so the caller prints the folder.
 */
export function workProject(named, { root = mainRoot(), env = process.env } = {}) {
  if (named) return path.resolve(root, named);
  const isProject = (d) => fs.existsSync(path.join(d, 'ProjectSettings'));
  const top = path.resolve(root);
  for (let d = path.resolve(env.INIT_CWD || process.cwd()); d.startsWith(top + path.sep); d = path.dirname(d)) if (isProject(d)) return d;
  const own = listLocks()
    .filter((l) => l.owner === env.STUDIO_LOCK_OWNER && /^task:/.test(l.key))
    .map((l) => engineLaneDir(l.key.slice(5), root))
    .filter(isProject);
  return own.length === 1 ? own[0] : projectDirOf();
}
const inUse = (repo, branch) => {
  let dir = '';
  for (const l of out(git(repo, 'worktree', 'list', '--porcelain')).split('\n')) {
    if (l.startsWith('worktree ')) dir = l.slice(9);
    if (l === `branch refs/heads/${branch}`) return path.resolve(dir);
  }
  return '';
};

/** Merge the target into the lane. { merged, conflicts: [files], note }. A conflict is left in the worktree for the agent. */
export function mergeTarget(id, { step = 'merge', root = mainRoot() } = {}) {
  const rec = engineTask(id, { root });
  const dir = engineLaneDir(id, root);
  if (!rec || !fs.existsSync(path.join(dir, '.git'))) return { error: `${id} has no worktree of a game project` };
  const { target } = engineTarget(rec.engine, { root }).cfg;
  const mid = git(dir, 'rev-parse', '-q', '--verify', 'MERGE_HEAD').status === 0;
  if (step === 'abort')
    return mid && git(dir, 'merge', '--abort').status === 0 ? { note: 'the merge is undone' } : { error: 'no merge is in progress' };
  const open = () =>
    out(git(dir, 'diff', '--name-only', '--diff-filter=U'))
      .split('\n')
      .filter(Boolean);
  if (step === 'continue') {
    if (!mid) return { error: 'no merge is in progress' };
    const left = open().filter(
      (f) => fs.existsSync(path.join(dir, f)) && /^(<{7}|>{7}|={7}$)/m.test(fs.readFileSync(path.join(dir, f), 'utf8')),
    );
    if (left.length) return { error: `conflict markers are still in ${left.join(', ')}` };
    git(dir, 'add', '-A');
    const c = git(dir, 'commit', '--no-edit', '-q');
    return c.status === 0 ? { merged: true, note: `${target} is merged` } : { error: String(c.stderr || c.stdout).trim() };
  }
  if (mid) return { error: 'a merge is in progress: finish it (--continue) or undo it (--abort)' };
  if (out(git(dir, 'status', '--porcelain', '--untracked-files=no')))
    return { note: `${target} was not merged: the worktree has uncommitted work` };
  if (git(dir, 'merge-base', '--is-ancestor', target, 'HEAD').status === 0) return { note: '' };
  const m = git(dir, 'merge', '--no-edit', '-m', `Merge ${target} into ${rec.branch} (${id})`, target);
  if (m.status === 0) return { merged: true, note: `${target} was merged into your branch` };
  const conflicts = open();
  return conflicts.length
    ? {
        conflicts,
        note: `Merging ${target} into your branch conflicts in ${conflicts.join(', ')}: solve them first, then npm run engine -- merge ${id} --continue.`,
      }
    : { error: String(m.stderr || m.stdout).trim() };
}

/**
 * The task's worktree, made when it is not there. null: not a task in a game's own repository. { dir, branch, note } or { error }:
 * an agent never starts without a place to work.
 */
export function engineLane(id, { agent = 'launcher', root = mainRoot(), dryRun = false } = {}) {
  const rec = engineTask(id, { root });
  const repo = rec && engineRepo(rec.engine, { root });
  if (!repo) return null;
  const { label, cfg } = engineTarget(rec.engine, { root });
  const branch = rec.branch || `${rec.engine}/${String(id).toLowerCase()}`;
  const dir = engineLaneDir(id, root);
  if (!plain(branch)) return { error: `"${branch}" is not a plain branch name` };
  if (!cfg.target) return { error: `engines.${rec.engine}.target is not set in studio/game.json` };
  const has = git(repo, 'rev-parse', '--verify', '--quiet', `refs/heads/${branch}`).status === 0;
  if (!fs.existsSync(path.join(dir, '.git'))) {
    git(repo, 'worktree', 'prune');
    const other = has && inUse(repo, branch);
    if (other) return { error: `${branch} is checked out in ${slash(other)}: finish there, or move that folder to another branch` };
    const disk = diskRefusal(Number(cfg.laneGb) || 1, { dir: root });
    if (disk) return { error: disk };
    if (dryRun) return { dir, branch, created: !has };
    fs.mkdirSync(path.dirname(dir), { recursive: true });
    const add = git(repo, '-c', 'core.longpaths=true', 'worktree', 'add', ...(has ? [dir, branch] : ['-b', branch, dir, cfg.target]));
    if (add.status !== 0) return { error: `git worktree add failed: ${String(add.stderr).trim().split('\n').pop()}` };
    projectOf(rec.engine).laneReady?.({ dir, root, cfg });
  } else {
    const at = out(git(dir, 'symbolic-ref', '--short', 'HEAD'));
    if (at !== branch) return { error: `${slash(dir)} is on ${at || 'no branch'}, not ${branch}` };
  }
  setEngineTask(id, { branch }, { root });
  const m = has ? mergeTarget(id, { root }) : {};
  emitEvent({
    type: 'engine.lane',
    agent,
    task: id,
    msg: `${id} works in ${slash(dir)} on ${branch}${m.conflicts ? `; ${cfg.target} conflicts in ${m.conflicts.join(', ')}` : ''}`,
  });
  return {
    dir,
    branch,
    repo,
    note: [
      `Your ${label} work is in a repository of its own: work and commit in ${slash(dir)} (branch ${branch}). The studio's commands (npm run …) are in another folder: cd ${slash(root)} first. Don't push and don't switch branches. The land runs the editor.`,
      m.note || m.error,
    ]
      .filter(Boolean)
      .join('\n'),
  };
}

/** Take away the worktree of a task that landed; one with uncommitted or unlanded work stays. '' or why it stays. */
export function removeEngineLane(id, { root = mainRoot() } = {}) {
  const dir = engineLaneDir(id, root);
  const rec = engineTask(id, { root });
  const repo = rec && engineRepo(rec.engine, { root });
  if (!repo || !fs.existsSync(dir)) return '';
  const { target } = engineTarget(rec.engine, { root }).cfg;
  if (out(git(dir, 'status', '--porcelain', '--untracked-files=no'))) return 'it has uncommitted work';
  if (git(dir, 'merge-base', '--is-ancestor', 'HEAD', target).status !== 0) return `it has commits ${target} does not have`;
  const r = git(repo, 'worktree', 'remove', '--force', dir);
  return r.status === 0 ? '' : String(r.stderr).trim();
}

/** Take away the copy a task was made in, once it landed; a copy with other work in it stays (the daily clean-up names it). */
export function removeCopyOf(root, { task, agent }, studio) {
  if (!studio) return removeEngineLane(task, { root });
  const c = laneCopies(root).find((x) => x.agent === agent);
  if (c && !c.dirty && !c.unmerged) removeLaneCopy(agent, { ifIdle: true });
  return '';
}
