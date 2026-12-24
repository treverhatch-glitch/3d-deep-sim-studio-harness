/**
 * harness/worktree.mjs — an agent's own copy of the studio (.lanes/<agent>, a git worktree on its own branch), so agents never
 * edit the same files at the same time. studio/ and .studio/ in it are links to the main checkout's: there is one board. A copy is
 * made when a session starts and removed when it ends; what it committed stays on its branch until the train lands it.
 */
import fs from 'node:fs';
import path from 'node:path';
import { PROXY_HELD } from './agent-env.mjs';
import { eolNote, phantomNote, splitEolOnly, splitPhantom } from './eol-only.mjs';
import { emitEvent, REPO_ROOT } from './event.mjs';
import { readJson, sleepMs, withFileLock, writeJson } from './fsafe.mjs';
import { foldCase, git, gitOut, gitText, isOff, realOrResolved } from './helpers.mjs';
import { listLocks } from './lock.mjs';
import { inLaneCopy, mainBranch, mainRoot } from './main-root.mjs';

export { eolNote, inLaneCopy, mainBranch, mainRoot, phantomNote };
export const LANES_DIR = '.lanes';
/** Planning works on the board in the main checkout; everyone who writes code gets a copy. */
export const MAIN_CHECKOUT_ROLES = new Set(['producer', 'director', 'planner', 'overseer', 'human']);
const ME = ['-c', 'user.name=launcher', '-c', 'user.email=launcher@studio.local'];
const norm = (p) => foldCase(realOrResolved(path.resolve(p)));
const lastLine = (r) =>
  String(r.stderr || r.stdout || '')
    .trim()
    .split('\n')
    .pop();

/** Can this studio make copies? { ok, why }. */
export function worktreeSupport(root = mainRoot()) {
  if (isOff(process.env.STUDIO_WORKTREES)) return { ok: false, why: 'STUDIO_WORKTREES=off' };
  const v = /(\d+)\.(\d+)/.exec(gitOut(root, '--version')) || [];
  if (Number(v[1]) < 2 || (Number(v[1]) === 2 && Number(v[2]) < 42)) return { ok: false, why: `git ${v[0]} is older than 2.42` };
  return mainBranch(root) ? { ok: true } : { ok: false, why: 'the main checkout is not a git checkout on a branch' };
}
export const laneWantsCopy = (lane) => Boolean(lane) && !/^(studio|\.studio)(\/|$)/.test(lane);
export const lanelessWantsCopy = ({ role, lane = null }) => Boolean(role) && !lane && !MAIN_CHECKOUT_ROLES.has(String(role).toLowerCase());
/** The folders behind a copy's links, for a program that only reads what it was given. */
export const laneShareDirs = (root = mainRoot()) => ['studio', '.studio'].map((d) => realOrResolved(path.join(root, d)));

// ---- one landing at a time ------------------------------------------------------------------------------------------

/** Run fn while no other process lands or writes the board. */
export const withLandLock = (root, fn, { waitMs = 180000 } = {}) =>
  withFileLock('land', fn, {
    dir: path.join(root, '.studio', 'locks'),
    timeoutMs: waitMs,
    staleMs: 120000,
    what: 'the landing and board lock',
  });
export const changedSince = (cwd, base, head = 'HEAD') =>
  base
    ? gitText(cwd, '-c', 'core.quotePath=false', 'diff', '--name-only', '-z', '--no-renames', `${base}..${head}`)
        .split('\0')
        .filter(Boolean)
    : [];

// ---- which branch holds a task's work ---------------------------------------------------------------------------------

const branchFile = () => path.join(mainRoot(), '.studio', 'lane-branches.json');
export const readBranches = () => readJson(branchFile(), {}) || {};
const editBranches = (fn) => {
  const b = readBranches();
  fn(b);
  writeJson(branchFile(), b);
};
/** Commits of a branch the studio's branch lacks. */
export const unmerged = (branch, root = mainRoot()) => Number(gitOut(root, 'rev-list', '--count', `${mainBranch(root)}..${branch}`)) || 0;
const hasBranch = (root, b) => git(root, 'rev-parse', '--verify', '--quiet', `refs/heads/${b}`).status === 0;

/** A task's earlier unlanded work comes into this copy, and this copy's branch is the task's from now on. The branch merged in, or null. */
export function carryTaskBranch(task, dir = REPO_ROOT) {
  const root = mainRoot();
  const mine = gitOut(dir, 'symbolic-ref', '--short', 'HEAD');
  const before = readBranches()[task];
  let carried = null;
  if (before && before !== mine && hasBranch(root, before) && unmerged(before, root)) {
    const m = git(dir, ...ME, 'merge', '--no-edit', before);
    if (m.status === 0) carried = before;
    else {
      git(dir, 'merge', '--abort');
      emitEvent({
        type: 'lane.not_carried',
        task,
        status: 'warn',
        msg: `${task}: its earlier work on ${before} does not merge into the new copy by itself: git merge ${before}, and settle the conflict`,
      });
    }
  }
  if (mine)
    editBranches((b) => {
      b[task] = mine;
      if (carried) b[`${task}:carried`] = [...new Set([...(b[`${task}:carried`] || []), carried])];
    });
  return carried;
}
/** Its work is on the studio's branch now: forget its branches. */
export function forgetLanded(task, branch, root = mainRoot()) {
  editBranches((b) => {
    for (const old of b[`${task}:carried`] || []) git(root, 'branch', '-D', old);
    delete b[`${task}:carried`];
    if (b[task] === branch) delete b[task];
  });
}

// ---- making and removing a copy --------------------------------------------------------------------------------------

/** Keep .lanes/ out of git status and git add -A. */
export function ignoreLanes(root = mainRoot()) {
  const file = path.join(path.resolve(root, gitOut(root, 'rev-parse', '--git-common-dir')), 'info', 'exclude');
  const now = fs.existsSync(file) ? fs.readFileSync(file, 'utf8') : '';
  if (/^\/?\.lanes\/?$/m.test(now)) return;
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.appendFileSync(file, `${now && !now.endsWith('\n') ? '\n' : ''}/.lanes/\n`);
}
/** A link to a folder (on Windows a junction, which needs no rights). */
export function linkDir(target, link) {
  try {
    fs.symlinkSync(target, link, process.platform === 'win32' ? 'junction' : 'dir');
    return true;
  } catch {
    return false;
  }
}
/** node_modules folders to link: the root's, and one level into game/. */
export function nodeModuleDirs(root) {
  const game = path.join(root, 'game');
  const dirs = [
    '',
    ...(fs.existsSync(game)
      ? fs
          .readdirSync(game, { withFileTypes: true })
          .filter((e) => e.isDirectory())
          .map((e) => path.join('game', e.name))
      : []),
  ];
  return dirs.map((d) => path.join(d, 'node_modules')).filter((d) => fs.existsSync(path.join(root, d)));
}

/** Make an agent's copy: { dir, branch, carried } or { error }. A task's earlier branch is where the new one starts. */
export function createLaneCopy(agent, { task = null } = {}) {
  const root = mainRoot();
  const sup = worktreeSupport(root);
  if (!sup.ok) return { error: sup.why };
  const dir = path.join(root, LANES_DIR, agent);
  if (fs.existsSync(dir) && removeLaneCopy(agent, { keepBranch: true, ifIdle: true }).kept)
    return { error: `${LANES_DIR}/${agent} is still in use` };
  const stamp = new Date().toISOString().replace(/[-:]/g, '').replace('T', '-');
  const branch = [13, 15, 19].map((n) => `lane/${agent}-${stamp.slice(0, n)}`.replace(/\.$/, '')).find((b) => !hasBranch(root, b));
  const before = task && readBranches()[task];
  const from = before && hasBranch(root, before) && unmerged(before, root) ? before : null;
  fs.mkdirSync(path.join(root, LANES_DIR), { recursive: true });
  ignoreLanes(root);
  const exclude = path.join(root, '.studio', 'lanes', `${agent}.exclude`);
  fs.mkdirSync(path.dirname(exclude), { recursive: true });
  fs.writeFileSync(exclude, ['/studio', '/.studio', '/.env', 'node_modules', ''].join('\n'));
  const fail = (why) => {
    removeLaneCopy(agent);
    return { error: why };
  };
  for (const [cwd, ...args] of [
    [root, 'worktree', 'add', '--no-checkout', '-b', branch, dir, from || 'HEAD'],
    [dir, 'config', 'extensions.worktreeConfig', 'true'],
    [dir, 'config', '--worktree', 'sparse.expectFilesOutsideOfPatterns', 'true'],
    [dir, 'sparse-checkout', 'set', '--no-cone', '/*', '!/studio/', '!/.studio/'],
    [dir, 'checkout', '-q', branch],
    [dir, 'config', '--worktree', 'core.excludesFile', exclude],
  ]) {
    const r = git(cwd, ...args);
    if (r.status !== 0) return fail(`git ${args.slice(0, 2).join(' ')} failed: ${lastLine(r)}`);
  }
  if (['studio', '.studio'].some((d) => !linkDir(path.join(root, d), path.join(dir, d))))
    return fail('studio/ and .studio/ could not be linked into the copy');
  for (const rel of nodeModuleDirs(root)) if (!fs.existsSync(path.join(dir, rel))) linkDir(path.join(root, rel), path.join(dir, rel));
  // The settings, without the keys an agent never holds (agent-env.mjs).
  const env = path.join(root, '.env');
  if (fs.existsSync(env))
    fs.writeFileSync(
      path.join(dir, '.env'),
      fs
        .readFileSync(env, 'utf8')
        .split(/(?<=\n)/)
        .filter((l) => !PROXY_HELD.some((k) => new RegExp(`^\\s*(?:export\\s+)?${k}\\s*=`, 'i').test(l)))
        .join(''),
    );
  let note = '';
  if (from) {
    // It goes on from the task's earlier branch; what the studio's branch gained since comes in when it merges by itself.
    const m = git(dir, ...ME, 'merge', '--no-edit', mainBranch(root));
    if (m.status !== 0) {
      git(dir, 'merge', '--abort');
      note = `; ${mainBranch(root)} does not merge into it by itself: merge it first`;
    }
  }
  if (task)
    editBranches((b) => {
      b[task] = branch;
      if (from) b[`${task}:carried`] = [...new Set([...(b[`${task}:carried`] || []), from])];
    });
  emitEvent({
    type: 'lane.copy',
    agent,
    task,
    msg: `${agent} works in its own copy (${LANES_DIR}/${agent}, branch ${branch})${from ? `, going on from ${from}` : ''}${note}`,
  });
  return { dir, branch, carried: from };
}

/** Is somebody at work in this copy: a process in it, a fresh claim, or files changed a moment ago (ended: its session is over)? { live, why }. */
export function laneLive(agent, root = mainRoot(), { ended = false } = {}) {
  const dir = path.join(root, LANES_DIR, agent);
  const now = Date.now();
  const recent = 20 * 60000;
  if (!fs.existsSync(dir)) return { live: false };
  if (process.platform === 'linux') {
    const real = fs.realpathSync(dir);
    for (const pid of fs.readdirSync('/proc').filter((p) => /^\d+$/.test(p) && Number(p) !== process.pid)) {
      let cwd = '';
      try {
        cwd = fs.readlinkSync(`/proc/${pid}/cwd`);
      } catch {
        continue;
      }
      if (cwd === real || cwd.startsWith(`${real}/`)) return { live: true, why: `process ${pid} works in it` };
    }
  }
  if (ended) return { live: false };
  const claim = listLocks().find(
    (l) => l.owner === agent && Date.parse(l.expiresAt) > now && now - Date.parse(l.renewedAt || l.claimedAt) < recent,
  );
  if (claim) return { live: true, why: `${agent} holds ${claim.key}` };
  const index = fs.existsSync(path.join(dir, '.git')) ? path.resolve(dir, gitOut(dir, 'rev-parse', '--git-path', 'index')) : dir;
  return now - Math.max(...[dir, index].map((f) => fs.statSync(f, { throwIfNoEntry: false })?.mtimeMs || 0)) < recent
    ? { live: true, why: 'it changed a moment ago' }
    : { live: false };
}

/** Remove a copy; its branch goes too when nothing on it is unlanded. ifIdle: not while somebody works in it; ended: not while a process is in it. */
export function removeLaneCopy(agent, { keepBranch = false, ifIdle = false, ended = false } = {}) {
  const root = mainRoot();
  const dir = path.join(root, LANES_DIR, agent);
  const live = ifIdle || ended ? laneLive(agent, root, { ended }) : { live: false };
  if (live.live) return { kept: true, why: live.why };
  const branch = laneWorktrees(root).has(dir) ? gitOut(dir, 'symbolic-ref', '--short', 'HEAD') : '';
  // The links go first, so nothing follows them into the main checkout.
  for (const rel of ['studio', '.studio', ...nodeModuleDirs(root)])
    if (fs.lstatSync(path.join(dir, rel), { throwIfNoEntry: false })?.isSymbolicLink()) fs.unlinkSync(path.join(dir, rel));
  git(root, 'worktree', 'remove', '--force', dir);
  try {
    fs.rmSync(dir, { recursive: true, force: true, maxRetries: 4, retryDelay: 200 });
  } catch {
    /* a program still holds a file of it: npm run studio -- clean takes it later */
  }
  git(root, 'worktree', 'prune');
  if (branch && !keepBranch && !unmerged(branch, root)) git(root, 'branch', '-D', branch);
  fs.rmSync(path.join(root, '.studio', 'lanes', `${agent}.exclude`), { force: true });
  return { branch };
}

/** The repository's own work copies. A folder in .lanes/ that is none is left alone: git run inside it would answer for main. */
export function laneWorktrees(root = mainRoot()) {
  const list = gitText(root, 'worktree', 'list', '--porcelain')
    .split(/\r?\n/)
    .filter((l) => l.startsWith('worktree '))
    .map((l) => norm(l.slice(9).trim()));
  return { list, has: (dir) => fs.existsSync(path.join(dir, '.git')) && list.includes(norm(dir)) };
}
/** Agents' copies on disk: [{ agent, dir, branch, unmerged, dirty }]. */
export function laneCopies(root = mainRoot()) {
  const top = path.join(root, LANES_DIR);
  const wt = laneWorktrees(root);
  return (fs.existsSync(top) ? fs.readdirSync(top) : [])
    .filter((n) => !n.startsWith('_') && wt.has(path.join(top, n)))
    .map((agent) => {
      const dir = path.join(top, agent);
      const branch = gitOut(dir, 'symbolic-ref', '--short', 'HEAD') || null;
      return { agent, dir, branch, unmerged: branch ? unmerged(branch, root) : 0, dirty: Boolean(gitOut(dir, 'status', '--porcelain')) };
    });
}

// ---- what a copy holds -----------------------------------------------------------------------------------------------

/** At a claim: take what the studio's branch gained, when this copy has nothing of its own yet. */
export const catchUp = () => {
  if (inLaneCopy() && !gitOut(REPO_ROOT, 'status', '--porcelain')) git(REPO_ROOT, 'merge', '--ff-only', mainBranch());
};
export function laneDiff() {
  if (!inLaneCopy()) return null;
  const base = gitOut(REPO_ROOT, 'merge-base', 'HEAD', mainBranch());
  const head = gitOut(REPO_ROOT, 'rev-parse', 'HEAD');
  return { base, head, changed: changedSince(REPO_ROOT, base, head) };
}
/** Work not committed: { dirty, eol, phantom }. Line endings alone, and files git only thinks changed, are no work. */
export function laneDirty(dir = REPO_ROOT) {
  const { real, eol } = splitEolOnly(
    dir,
    gitText(dir, 'status', '--porcelain')
      .split('\n')
      .filter((l) => l.length > 3 && !/\.tmp"?$/.test(l)),
  );
  const ph = splitPhantom(dir, real);
  return { dirty: ph.real, eol, phantom: ph.phantom };
}

/**
 * Move the studio's branch to a checked commit that is ahead of it, and the main checkout's files with it. A person's own
 * uncommitted edits to files that change go to a named stash first. { ok, stashed } or { ok: false, message }: nothing moved.
 */
export function landFastForward(root, main, branch, { taskId = '' } = {}) {
  const no = (message) => ({ ok: false, message });
  const [old, now] = [`refs/heads/${main}`, branch].map((r) => gitOut(root, 'rev-parse', '--verify', `${r}^{commit}`));
  if (!old || !now) return no(`${main} or ${branch} could not be read`);
  if (old === now) return { ok: true };
  if (git(root, 'merge-base', '--is-ancestor', old, now).status !== 0) return no(`${branch} is not ahead of ${main}, which moved`);
  const what = `studio land ${taskId || branch}`;
  const here = gitOut(root, 'symbolic-ref', '-q', 'HEAD') === `refs/heads/${main}`;
  // An editor or another git may hold the index for a moment.
  const patient = (...args) => {
    let r;
    for (let i = 0; i < 20; i += 1) {
      r = git(root, ...args);
      if (r.status === 0 || !/index\.lock/.test(r.stderr || '')) break;
      sleepMs(500);
    }
    return r;
  };
  let stashed = null;
  if (here) {
    const incoming = new Set(changedSince(root, old, now));
    const files = gitText(root, '-c', 'core.quotePath=false', 'status', '--porcelain', '--untracked-files=all')
      .split('\n')
      .filter(Boolean)
      .map((l) => l.slice(3).replace(/^.* -> /, ''))
      .filter((f) => incoming.has(f));
    if (files.length) {
      const message = `${what}: the main checkout's own edits to ${files.slice(0, 3).join(', ')}${files.length > 3 ? ` and ${files.length - 3} more` : ''}`;
      const r = patient(...ME, 'stash', 'push', '--include-untracked', '-m', message, '--', ...files);
      if (r.status !== 0)
        return no(`the main checkout has uncommitted edits to ${files.slice(0, 3).join(', ')} that could not be set aside: ${lastLine(r)}`);
      stashed = { files, message };
      emitEvent({
        type: 'land.stashed',
        agent: process.env.STUDIO_LOCK_OWNER || 'launcher',
        to: 'human',
        status: 'warn',
        msg: `Uncommitted edits in the main checkout were in the way of ${taskId || branch}; they are in git stash "${message}"`,
        meta: { files },
      });
    }
  }
  if (git(root, 'update-ref', '-m', what, `refs/heads/${main}`, now, old).status !== 0)
    return no(`${main} moved while ${taskId || branch} was landing`);
  if (here) {
    const r = patient('read-tree', '-m', '-u', old, now);
    if (r.status !== 0) {
      git(root, 'update-ref', '-m', `${what}: undone`, `refs/heads/${main}`, old, now);
      return no(
        `the main checkout could not follow (${lastLine(r)}), so nothing moved${stashed ? `; its own edits are in git stash "${stashed.message}"` : ''}`,
      );
    }
  }
  return { ok: true, stashed };
}
