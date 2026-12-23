#!/usr/bin/env node
/**
 * harness/upgrade-guard.mjs — commits the board before a harness upgrade, never stashes it, and merges the update.
 *   npm run upgrade -- --check      exit 1 while a board file is uncommitted; also names stashes with board changes
 *   npm run upgrade -- --snapshot   copy the board files to .studio/board-snapshots/<time>/ (gitignored), then check
 *   npm run upgrade -- --merge <ref> --by <person> [--permission "…"] [--golden-reason "<why>"] [--during-train --why "<why now>"] [--not-main] [--no-fetch]
 *       needs --check to pass; fetches a <remote>/<branch> first; backs up as backup/pre-<version>; merges through the hooks
 *   npm run upgrade -- --restore-stash <sha> --by <person>   three-way merges a stash's board files back, keeps it
 *   npm run upgrade -- --rollback --by <person> [--permission "…"]   revert the last update's merge commit, no reset
 *   npm run upgrade -- --preflight [--ref <ref>] | --smoke [--keep]   before / right after an update
 *   npm run upgrade -- trial [clear --by <person>]   3.0: the first train after a merge is a trial (upgrade-trial.mjs)
 * Board files: studio/NEXT.md, DONE.md, task-holds.json, pending-review.json, handoffs/. A merge ends with `lanes refresh --all`.
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn, spawnSync } from 'node:child_process';
import { fileURLToPath, pathToFileURL } from 'node:url';

const SELF = fileURLToPath(import.meta.url);
export const BOARD_FILES = ['studio/NEXT.md', 'studio/DONE.md', 'studio/task-holds.json', 'studio/pending-review.json', 'studio/handoffs'];
// Board files whose conflicting rows are all kept (one task per line).
export const ROW_FILES = ['studio/NEXT.md', 'studio/DONE.md'];
const git = (args, cwd, opts = {}) => spawnSync('git', ['-c', 'core.quotePath=false', ...args], { windowsHide: true, cwd, encoding: 'utf8', maxBuffer: 64 * 1024 * 1024, ...opts });
const out1 = (r) => (r.status === 0 ? r.stdout.trim() : '');

/** The checkout to work on: git's top level for the current folder, never this file's folder (a copy runs anywhere). */
export function repoRoot(cwd = process.cwd()) {
  const r = git(['rev-parse', '--show-toplevel'], cwd);
  return r.status === 0 && r.stdout.trim() ? path.resolve(r.stdout.trim()) : null;
}
const ROOT = repoRoot() || process.cwd();

/** Board files with uncommitted changes: [{ file, state }], or null when not a git checkout. */
export function dirtyBoard(root = ROOT) {
  if (!root) return null;
  const r = git(['status', '--porcelain', '--untracked-files=all', '--', ...BOARD_FILES], root);
  if (r.status !== 0) return null;
  return r.stdout.split('\n').filter((l) => l.length > 3).map((l) => ({ state: l.slice(0, 2), file: l.slice(3).replace(/^.* -> /, '').replace(/^"|"$/g, '') }));
}

/** Board files a stash changed, including its untracked files (third parent). */
function stashBoardFiles(sha, root) {
  const files = new Set(git(['diff', '--name-only', '--no-renames', `${sha}^1`, sha, '--', ...BOARD_FILES], root).stdout.split('\n').filter(Boolean));
  const untracked = new Set();
  if (git(['rev-parse', '--verify', '--quiet', `${sha}^3`], root).status === 0) {
    for (const f of git(['ls-tree', '-r', '--name-only', `${sha}^3`, '--', ...BOARD_FILES], root).stdout.split('\n').filter(Boolean)) { files.add(f); untracked.add(f); }
  }
  return { files: [...files], untracked };
}

/** Stash entries that hold changes to board files: [{ ref, sha, message, files }]. */
export function stashesWithBoard(root = ROOT) {
  const list = git(['stash', 'list', '--format=%gd%x1f%H%x1f%gs'], root);
  if (list.status !== 0) return [];
  const out = [];
  for (const line of list.stdout.split('\n').filter(Boolean)) {
    const [ref, sha, message] = line.split('\x1f');
    const { files } = stashBoardFiles(sha, root);
    if (files.length) out.push({ ref, sha, message, files });
  }
  return out;
}

/** Copy the board files to .studio/board-snapshots/<time>/; returns that folder (repo-relative). */
export function snapshotBoard(root = ROOT, now = new Date()) {
  const rel = path.posix.join('.studio', 'board-snapshots', now.toISOString().replace(/[:.]/g, '-'));
  const dest = path.join(root, rel);
  for (const f of BOARD_FILES) {
    const src = path.join(root, f);
    if (!fs.existsSync(src)) continue;
    fs.mkdirSync(path.dirname(path.join(dest, f)), { recursive: true });
    fs.cpSync(src, path.join(dest, f), { recursive: true });
  }
  return rel;
}

export function checkUpgrade(root = ROOT) {
  const dirty = dirtyBoard(root);
  const stashes = dirty === null ? [] : stashesWithBoard(root);
  const lines = [];
  if (dirty === null) return { ok: false, dirty: [], stashes, lines: ['[upgrade] not a git checkout: nothing to check (run it inside the studio\'s main checkout)'] };
  if (dirty.length) {
    lines.push(`[upgrade] STOP: ${dirty.length} board file(s) are not committed, and an upgrade must never stash them:`);
    for (const d of dirty) lines.push(`  ${d.state} ${d.file}`);
    lines.push('[upgrade] Commit the board first (it is studio state; other agents keep writing it):');
    lines.push(`  git add -- ${BOARD_FILES.join(' ')}`);
    lines.push('  git commit -m "board: snapshot before harness upgrade"');
    lines.push('[upgrade] Then run npm run upgrade -- --check again. (--snapshot also copies them to .studio/board-snapshots/.)');
    lines.push('[upgrade] (npm run upgrade -- --merge <ref> --by <you> commits them itself, through the hooks, holding the board lock.)');
  } else lines.push('[upgrade] OK: every board file is committed.');
  if (stashes.length) {
    lines.push(`[upgrade] note: ${stashes.length} stash entr${stashes.length === 1 ? 'y holds' : 'ies hold'} board changes that may not be on the board now:`);
    for (const s of stashes) lines.push(`  ${s.ref} ${s.sha.slice(0, 10)} "${s.message}": ${s.files.join(', ')}`);
    lines.push('[upgrade] Restore by merge, never by dropping or checking out a side: commit the board as it is now, then');
    lines.push('  npm run upgrade -- --restore-stash <sha> --by <your name>   (keeps both sides\' rows, commits, never drops)');
    lines.push('  or by hand: git stash apply <sha>   (a three-way merge; resolve each board conflict by keeping the rows from both sides)');
    lines.push('  and commit. Drop the entry only after the board has every row (git stash list shows it until then).');
  }
  return { ok: dirty.length === 0, dirty, stashes, lines };
}

// ---- who may take an update, the merge, a stash's board rows ----

const AGENT_SHELL = ['CLAUDECODE', 'AI_AGENT', 'CODEX_SANDBOX', 'GEMINI_CLI'];
// The names harness/agent-env.mjs AGENTISH lists, for a studio too old to have it.
const AGENTISH = /^(prod|producer|director|builder|rnd|qa|qa-playtester|playtester|reviewer|planner|art|artist|scout|designer|balancer|agent|watch|supervisor|launcher|unknown|codex|claude|gemini|agy|gpt|grok|opus|sonnet|haiku|cursor|aider|hermes|nim|sound|composer|writer)\b/i;

const importFile = (f) => import(pathToFileURL(f).href);
const notLoaded = (f) => (e) => { console.error(`[upgrade] ${f} could not be loaded: ${e.message}`); return null; };
const tryImp = async (f) => (fs.existsSync(f) ? importFile(f).catch(notLoaded(f)) : null); // null: a copy may run alone
const WINDOW = await tryImp(path.join(path.dirname(SELF), 'train-invariants.mjs'));
const FSAFE = await tryImp(path.join(path.dirname(SELF), 'fsafe.mjs'));
const upLockOpts = (r) => ({ dir: path.join(r, '.studio', 'locks'), timeoutMs: 120000, what: 'Harness upgrade' });
const running = (pid) => { try { process.kill(pid, 0); return true; } catch (e) { return e.code === 'EPERM'; } };
const trainAlive = (h) => (WINDOW ? WINDOW.holderAlive(h) : running(Number(h.pid)));
/** harness/permission.mjs: beside this file, in the studio, or from the ref being merged. */
async function loadPermission(root, ref = null) {
  for (const f of [path.join(path.dirname(SELF), 'permission.mjs'), path.join(root, 'harness', 'permission.mjs')]) {
    if (fs.existsSync(f)) { try { return await importFile(f); } catch {} }
  }
  if (ref) {
    const r = git(['show', `${ref}:harness/permission.mjs`], root);
    if (r.status === 0 && r.stdout) {
      const f = path.join(root, '.studio', 'upgrade-permission.mjs');
      fs.mkdirSync(path.dirname(f), { recursive: true });
      fs.writeFileSync(f, r.stdout);
      try { return await importFile(f); } catch {}
    }
  }
  return null;
}
/** A helper with no harness imports (upgrade-baseline.mjs, upgrade-preflight.mjs): beside this file, in the studio, or from the ref (copied to .studio/). */
export async function loadHelper(name, root, ref = null) {
  const beside = path.join(path.dirname(SELF), name);
  // Beside this file only when it is a harness's own (a copy in .studio/ may sit beside an older one).
  const first = path.basename(path.dirname(SELF)) === 'harness' ? [beside] : [];
  for (const f of [...first, path.join(root, 'harness', name)]) {
    if (fs.existsSync(f)) { try { return await importFile(f); } catch {} }
  }
  if (ref) {
    const r = git(['show', `${ref}:harness/${name}`], root);
    if (r.status === 0 && r.stdout) {
      const f = path.join(root, '.studio', name);
      fs.mkdirSync(path.dirname(f), { recursive: true });
      fs.writeFileSync(f, r.stdout);
      try { return await importFile(`${f}`); } catch {}
    }
  }
  if (!first.length && fs.existsSync(beside)) { try { return await importFile(beside); } catch {} }
  return null;
}

/** The studio's event log, or [] when unreadable. */
async function studioEvents(root, limit = 200000) {
  const f = path.join(root, 'harness', 'event.mjs');
  if (!fs.existsSync(f)) return [];
  try { const m = await importFile(f); return m.readRecentEvents ? m.readRecentEvents(limit) : []; } catch { return []; }
}

/** The "before" snapshot (harness/upgrade-baseline.mjs) just before a merge. A failure is one line, never a stop. */
export async function beforeSnapshot({ root, from, to, ref, sha, by, env = process.env, now = new Date() }) {
  try {
    const b = await loadHelper('upgrade-baseline.mjs', root, ref);
    if (!b?.writeSnapshot) return { lines: ['[upgrade] before snapshot: not taken (harness/upgrade-baseline.mjs was not found beside the guard, in the studio or on the ref)'] };
    const s = b.writeSnapshot({ root, from, to, ref, sha, by: String(by || '').trim().slice(0, 60) || null, events: await studioEvents(root), now: now.getTime(), env });
    return { file: s.file, lines: [b.snapshotLine(s)] };
  } catch (e) { return { lines: [`[upgrade] before snapshot: not taken (${String(e.message || e).slice(0, 200)})`] }; }
}

async function agentLike(root, who) {
  const f = path.join(root, 'harness', 'agent-env.mjs');
  if (fs.existsSync(f)) { try { const m = await importFile(f); if (m.agentLikeName) return m.agentLikeName(who, { stateDir: path.join(root, '.studio') }); } catch {} }
  return !who || AGENTISH.test(who);
}

/**
 * May this caller take an update (or restore board rows) for <by>? { ok, why, via, recordedBy, permission }. Workers
 * never; an agent (launched session, coding agent's shell, agent name in STUDIO_LOCK_OWNER) needs a person's direct
 * permission when needPermission (harness/permission.mjs); a person in their own terminal doesn't.
 */
export async function whoActs({ by, permission, env = process.env, root = ROOT, ref = null, needPermission = true }) {
  const who = String(by || '').trim();
  const perm = await loadPermission(root, ref);
  if (!perm) return { ok: false, why: 'harness/permission.mjs was not found (beside this file, in the studio or on the ref), so who may do this can\'t be checked' };
  const role = String(env.STUDIO_ROLE || '').trim();
  const owner = String(env.STUDIO_LOCK_OWNER || '').trim();
  if (role && !perm.DECIDER_ROLES.test(role)) return { ok: false, why: `a launched ${role} session can't do this; only a person, or with a person's direct permission a Producer or Director session or an agent outside the harness, can` };
  if (owner && perm.WORKER_NAME.test(owner)) return { ok: false, why: `${owner} is a worker agent; only a person, or with a person's direct permission a Producer or Director session or an agent outside the harness, can` };
  if (!who) return { ok: false, why: '--by <name> is required: the person taking the update (or who asked for it)' };
  if (await agentLike(root, who)) return { ok: false, why: `--by names the person; "${who}" is an agent's name` };
  const text = perm.permissionText(permission);
  const marker = AGENT_SHELL.find((k) => String(env[k] || '').trim());
  const agent = Boolean(role || marker || (owner && AGENTISH.test(owner)));
  if (!text) {
    if (agent && needPermission) return { ok: false, why: `an agent needs the person's direct permission: --by ${who} --permission "<their words, or a link to the message>"` };
    return { ok: true, via: agent ? 'agent' : 'person', recordedBy: agent ? (owner || (role ? `a ${role.toLowerCase()} session` : `a coding agent (${marker})`)) : 'a person\'s terminal', permission: '' };
  }
  const r = perm.agentOnPermission({ permission: text, env });
  if (!r.ok) return { ok: false, why: r.why };
  return { ok: true, via: r.via, recordedBy: r.recordedBy, permission: text.replace(/\s+/g, ' ').slice(0, 500) };
}

async function emit(root, event) {
  const f = path.join(root, 'harness', 'event.mjs');
  if (!fs.existsSync(f)) return;
  try { const m = await importFile(f); m.emitEvent?.(event); } catch {}
}
const versionAt = (root, rev) => { try { return JSON.parse(git(['show', `${rev}:package.json`], root).stdout).version || '?'; } catch { return '?'; } };
const gitPath = (root, name) => path.resolve(root, out1(git(['rev-parse', '--git-path', name], root)));
// Compared as real paths: a root reached through a link or a Windows 8.3 short name (RUNNER~1) would look like a lane copy.
const realOf = (p) => { let r = p; try { r = fs.realpathSync.native(p); } catch {} return process.platform === 'win32' ? r.toLowerCase() : r; };
export const isMainCheckout = (root) => {
  const d = out1(git(['rev-parse', '--absolute-git-dir'], root));
  const c = out1(git(['rev-parse', '--git-common-dir'], root));
  return Boolean(d) && realOf(path.resolve(root, d)) === realOf(path.resolve(root, c));
};
const unmergedFiles = (root) => git(['diff', '--name-only', '--diff-filter=U'], root).stdout.split('\n').filter(Boolean);

/** The recorded answers a merge changes: fromRef (exactly as on <sha>) or combined (with the studio's change). */
export function mergeGoldens(root, sha) {
  const names = git(['diff', '--cached', '--name-only', '--no-renames', 'HEAD', '--', ':(glob)engine/*/golden.json'], root).stdout.split('\n').filter(Boolean);
  const fromRef = [];
  const combined = [];
  for (const f of names) {
    const staged = out1(git(['rev-parse', '--verify', '--quiet', `:${f}`], root));
    const onRef = out1(git(['rev-parse', '--verify', '--quiet', `${sha}:${f}`], root));
    (staged === onRef ? fromRef : combined).push(f);
  }
  return { fromRef, combined };
}

const short = (files, n = 8) => `${files.slice(0, n).join(', ')}${files.length > n ? ` and ${files.length - n} more` : ''}`;

const sleepSync = (ms) => { try { Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms); } catch { /* no wait */ } };

/**
 * 2.86 (B-139): run `fn` (synchronous) holding the studio's board lock and its holds lock (.studio/locks/board.mutex,
 * holds.mutex: what every board and holds write takes, harness/task.mjs withBoard, harness/task-hold.mjs updateHolds),
 * through the studio's own harness/fsafe.mjs. { run, note }: a studio without it runs `fn` unlocked and says so.
 */
export async function boardLocked(root, env = process.env) {
  const f = path.join(root, 'harness', 'fsafe.mjs');
  let fsafe = null;
  try { if (fs.existsSync(f)) fsafe = await importFile(f); } catch { fsafe = null; }
  if (!fsafe?.withFileLock) return { run: (fn) => fn(), note: '[upgrade] WARN this studio has no board lock (harness/fsafe.mjs withFileLock): the board is committed and merged without holding it' };
  const dir = path.join(root, '.studio', 'locks');
  fs.mkdirSync(dir, { recursive: true });
  const timeoutMs = 120000;
  return {
    run: (fn) => {
      try {
        return fsafe.withFileLock('board', () => fsafe.withFileLock('holds', fn, { dir, timeoutMs, what: 'The task holds (studio/task-holds.json)' }), { dir, timeoutMs, what: 'The board (studio/NEXT.md)' });
      } catch (e) {
        if (e?.code === 'ELOCKBUSY') return { lines: [], stop: `the board stayed locked by another process for ${Math.round(timeoutMs / 1000)} s (${String(e.message).slice(0, 200)}); nothing was committed or merged: run it again` };
        throw e;
      }
    },
  };
}

/**
 * 2.86 (B-139): commit the board files that are not committed, as "board: snapshot before harness upgrade", through the
 * hooks (pre-commit and commit-msg run and stamp it; never --no-verify). A git busy with another command (index.lock) is
 * tried again; a board file written meanwhile by a writer that takes no lock (studio/handoffs/, pending-review.json) gets
 * another commit, up to 3. { ok, commits: [sha], why? }.
 */
export function commitBoardSnapshot({ root, ref, to, by, env = process.env, tries = 3 }) {
  const commits = [];
  for (let i = 0; i < tries; i++) {
    const dirty = dirtyBoard(root) || [];
    if (!dirty.length) return { ok: true, commits };
    const files = [...new Set(dirty.map((d) => d.file))];
    const add = git(['add', '-A', '--', ...files], root);
    if (add.status !== 0) return { ok: false, commits, why: `git add of the board refused: ${(add.stderr || add.stdout).trim().split('\n').slice(0, 4).join(' / ')}` };
    const msgFile = gitPath(root, 'board-snapshot-msg');
    fs.writeFileSync(msgFile, [`board: snapshot before harness upgrade to ${to} (${ref})`, '', `The upgrade committed the board itself, holding the board lock (${files.length} file(s)).`, '', `Upgrade-By: ${String(by).trim()}`, ''].join('\n'));
    let c = null;
    for (let k = 0; k < 4; k++) {
      c = git(['commit', '-F', msgFile, '--', ...files], root, { env });
      if (c.status === 0 || !/index\.lock|another git process/i.test(`${c.stdout}${c.stderr}`)) break;
      sleepSync(500 * (k + 1));
    }
    try { fs.rmSync(msgFile, { force: true }); } catch {}
    if (c.status !== 0) {
      git(['reset', '-q', '--', ...files], root);
      return { ok: false, commits, why: `the hooks refused the board snapshot commit (nothing was merged; fix what they say and run it again):\n${`${c.stdout}${c.stderr}`.trim().split('\n').slice(-12).map((l) => `  ${l}`).join('\n')}` };
    }
    commits.push(out1(git(['rev-parse', 'HEAD'], root)));
  }
  const left = dirtyBoard(root) || [];
  return left.length ? { ok: false, commits, why: `board files kept changing while it committed them (${short(left.map((d) => d.file))}); run it again` } : { ok: true, commits };
}

/**
 * The git half of --merge, synchronous so it can run under the board lock: the board snapshot commit, the backup branch,
 * the merge and its commit. { lines, stop?, conflicts?, backup?, g?, boardCommits? }. deps.inLock (tests) runs
 * once the locks are held, before anything is committed.
 */
function mergeSection({ root, ref, sha, by, who, cont, from, to, branch, now, env, goldenReason, betaBefore, inLock, settle }) {
  const lines = [];
  if (typeof inLock === 'function') inLock();
  let boardCommits = [];
  if (!cont) {
    const bc = commitBoardSnapshot({ root, ref, to, by, env });
    boardCommits = bc.commits;
    for (const c of bc.commits) lines.push(`[upgrade] board committed through the hooks as ${c.slice(0, 10)} (board: snapshot before harness upgrade), holding the board lock.`);
    if (!bc.ok) return { lines, stop: bc.why, boardCommits };
    const check = checkUpgrade(root);
    if (!check.ok) return { lines: [...lines, ...check.lines], stop: 'commit the board first (above)', boardCommits };
  }
  // Backup of the branch (reused when it already points there).
  let backup = `backup/pre-${to}`;
  const head = out1(git(['rev-parse', 'HEAD'], root));
  const existing = out1(git(['rev-parse', '--verify', '--quiet', `refs/heads/${backup}`], root));
  if (existing && existing !== head) backup = `${backup}-${now.toISOString().replace(/[:.]/g, '-')}`;
  if (existing !== head) {
    const b = git(['branch', backup, head], root);
    if (b.status !== 0) return { lines, stop: `could not make the backup branch ${backup}: ${b.stderr.trim()}` };
  }
  lines.push(`[upgrade] ${branch} backed up as ${backup} (${head.slice(0, 10)}).`);
  if (!cont) {
    const m = git(['merge', '--no-ff', '--no-commit', sha], root, { env: { ...env, GIT_MERGE_AUTOEDIT: 'no' } });
    keepStudioBeta(root, betaBefore); // beta mode is the owner's switch: studio/beta.json stays as the studio had it
    const auto = settle?.({ root, sha, files: unmergedFiles(root), board: BOARD_FILES }); lines.push(...(auto?.lines || []));
    const conflicts = unmergedFiles(root);
    if (conflicts.length) {
      return {
        backup, conflicts,
        lines: [...lines, `[upgrade] STOP: merging ${ref} into ${branch} conflicts in ${conflicts.length} file(s). Nothing was committed${auto?.resolved.length ? '' : ' and nothing was resolved'}:`,
          ...conflicts.map((f) => `  ${f}`),
          '[upgrade] Undo it (the branch goes back to where it was): git merge --abort',
          `[upgrade] How to resolve an update's conflicts is the owner's call. A person who resolves them by hand (git add each file) finishes with: npm run upgrade -- --merge ${ref} --by <name> --continue`],
      };
    }
    if ((m.status !== 0 && !auto?.resolved.length) || !out1(git(['rev-parse', '-q', '--verify', 'MERGE_HEAD'], root))) return { lines, backup, stop: `git merge refused: ${(m.stderr || m.stdout).trim().split('\n').slice(0, 6).join(' / ')}` };
  }
  // Goldens exactly as on the ref carry the upgrade's reason; a combined one needs a person's.
  const g = mergeGoldens(root, sha);
  const reason = String(goldenReason || '').trim();
  if (g.combined.length && reason.length < 10) {
    if (!cont) git(['merge', '--abort'], root);
    return { lines, backup, stop: `${g.combined.length} golden file(s) differ from ${ref}'s (the merge combined the studio's change with the update's): ${short(g.combined)}. ${cont ? 'The merge is still in progress. ' : 'The merge was undone. '}Say why the recorded answers changed: --golden-reason "<why, 10+ characters>" (it is added as a Golden-Reason trailer).`, extra: { combinedGoldens: g.combined } };
  }

  if (cont) keepStudioBeta(root, betaBefore);
  const trailers = [`Upgrade-By: ${String(by).trim()}`];
  if (who.permission) trailers.push(`Upgrade-Permission: ${who.permission}`);
  trailers.push(`Upgrade-Recorded-By: ${who.recordedBy}`, `Upgrade-Ref: ${ref} ${sha}`, `Upgrade-Versions: ${from} -> ${to}`, `Upgrade-Backup: ${backup}`);
  if (g.fromRef.length) trailers.push(`Golden-Reason: from ${ref} (upgrade): ${short(g.fromRef, 20)}`);
  if (g.combined.length) trailers.push(`Golden-Reason: ${reason.replace(/\s+/g, ' ').slice(0, 300)} (${String(by).trim()}, for ${short(g.combined, 20)})`);
  const msg = [`upgrade: merge harness ${to} from ${ref} into ${branch} (${from} -> ${to})`, '', ...trailers, ''].join('\n');
  const msgFile = gitPath(root, 'STUDIO_UPGRADE_MSG');
  fs.writeFileSync(msgFile, msg);
  // STUDIO_UPGRADE_MERGE opens the main-checkout guard for this commit only; other hooks run as usual.
  const c = git(['commit', '-F', msgFile], root, { env: { ...env, STUDIO_UPGRADE_MERGE: sha } });
  try { fs.rmSync(msgFile, { force: true }); } catch {}
  if (c.status !== 0) {
    return { lines, backup, stop: `the hooks refused the merge commit (the merge is still in progress; fix what they say and run --continue, or undo it with git merge --abort):\n${`${c.stdout}${c.stderr}`.trim().split('\n').slice(-15).map((l) => `  ${l}`).join('\n')}` };
  }
  return { lines, backup, g, boardCommits };
}

/**
 * Merge trains running now (a live holder of .studio/locks/train.lock, <engine>-train.lock or train-next.lock, not past its
 * stale age): [{ kind: 'web' | <engine> | 'next', id, pid, at, by }]. 2.96: a train loads some modules late.
 */
export function runningTrains(root, env = process.env, now = Date.now()) {
  const dir = path.join(root, '.studio', 'locks');
  let names = [];
  try { names = fs.readdirSync(dir).filter((f) => /^(.+-)?train(-next)?\.lock$/.test(f)); } catch { return []; }
  const found = [];
  for (const f of names) {
    let h = null;
    try { h = JSON.parse(fs.readFileSync(path.join(dir, f), 'utf8')); } catch { continue; }
    const web = /^train(-next)?\.lock$/.test(f);
    const stale = (web ? 360 : 1440) * 60000;
    const at = typeof h?.at === 'number' ? h.at : Date.parse(h?.at);
    if (!h?.pid || now - at > stale || !trainAlive(h)) continue;
    found.push({ kind: f === 'train-next.lock' ? 'next' : web ? 'web' : f.replace(/-train\.lock$/, ''), id: h.id || null, pid: h.pid, at: Number.isFinite(at) ? new Date(at).toISOString() : null, by: h.by || null });
  }
  return found;
}

/** The refs an upgrade normally takes: origin/main and the one the watcher watches (studio/upgrade.json, STUDIO_HARNESS_REF, upstream). */
async function releaseRefs(root, env) {
  const refs = new Set(['origin/main']);
  try { const w = await (await import('./upgrade-watch.mjs')).watchRef(root, env); if (w.ref) refs.add(w.ref); } catch { /* origin/main only */ }
  return refs;
}

/** Why a git fetch failed: its first "fatal:" line, else its last line. */
const fetchWhy = (f) => { const ls = String(f.stderr || f.error?.message || `exit ${f.status}`).trim().split(/\r?\n/); return (ls.find((l) => /^fatal:/.test(l)) || ls.pop() || '').replace(/^fatal:\s*/, '').slice(0, 200); };

/** A <remote>/<branch> ref: { remote, branch, main (the remote's default branch, else 'main') }, or null (a local ref, a commit). */
export function remoteRef(root, ref) {
  const r = String(ref || '').replace(/^refs\/remotes\//, '');
  const i = r.indexOf('/');
  if (i <= 0 || !out1(git(['remote'], root)).split(/\r?\n/).includes(r.slice(0, i))) return null;
  const remote = r.slice(0, i);
  const head = out1(git(['symbolic-ref', '-q', '--short', `refs/remotes/${remote}/HEAD`], root));
  return { remote, branch: r.slice(i + 1), main: head.startsWith(`${remote}/`) ? head.slice(remote.length + 1) : 'main' };
}

/** `--merge` (see the header; `cont` = --continue). Returns { ok, code, lines, commit?, backup?, conflicts? }. */
export async function upgradeMerge(opts = {}) {
  const root = opts.root ?? ROOT;
  if (!root || !repoRoot(root)) {
    return { ok: false, code: 1, lines: ['[upgrade] Not merged: this isn\'t a git checkout; run it in the studio\'s main checkout'] };
  }
  const fsafe = FSAFE || await tryImp(path.join(root, 'harness', 'fsafe.mjs'));
  const win = WINDOW || await tryImp(path.join(root, 'harness', 'train-invariants.mjs'));
  const run = (fn) => (fsafe?.withFileLock ? fsafe.withFileLock('upgrade', fn, upLockOpts(root)) : fn());
  const inWindow = (fn) => (win?.withUpgradeLock ? win.withUpgradeLock(root, { ref: opts.ref || null }, fn) : fn());
  const merge = () => run(() => upgradeMergeBody({ ...opts, root }));
  const both = async () => { const m = await merge(); return [m, m._post && runAfterMerge(m._post)]; };
  let r; let post; try { [r, post] = await inWindow(both); }
  catch (e) { if (e?.code === 'ELOCKBUSY') return { ok: false, code: 1, lines: [`[upgrade] Not merged: ${e.message}`] }; throw e; }
  if (!r._post) return r;
  const { _post: p, lines, commit, backup, g, who, ref, sha, from, to, branch, boardCommits } = r;
  if (!post.ok) return { ok: false, code: 1, commit, backup, lanes: null, oldCode: [], boardCommits, lines: [...lines, ...post.lines] };
  const { pre, lanes, old, trap } = post;
  return {
    ok: true, code: 0, commit, backup, lanes, oldCode: old.processes, boardCommits,
    lines: [...lines, ...pre, `[upgrade] PASS merged ${ref} (${sha.slice(0, 10)}, harness ${from} -> ${to}) into ${branch}: ${commit.slice(0, 10)}, recorded for ${p.by}${who.permission ? ` on their permission (recorded by ${who.recordedBy})` : ''}.`,
      ...(g.fromRef.length ? [`[upgrade] ${g.fromRef.length} golden file(s) came unchanged from ${ref}: Golden-Reason added for them only.`] : []),
      ...lanes.lines, ...old.lines, ...(trap ? [`[upgrade] Note: ${trap.detail}. Remove the trap: ${trap.fix}`] : []),
      `[upgrade] Next: npm run verify -- --all, then npm run task -- drain off --by <you>. Undo: git reset --hard ${backup} (only before anything else lands).`],
  };
}
async function upgradeMergeBody({ ref, by, permission = '', goldenReason = '', cont = false, duringTrain = false, why = '', notMain = false, noFetch = false, root = ROOT, env = process.env, now = new Date(), deps = {} } = {}) {
  const lines = [];
  const stop = (why, extra = {}) => ({ ok: false, code: 1, lines: [...lines, `[upgrade] Not merged: ${why}`], ...extra });
  if (!ref) return stop('which ref? npm run upgrade -- --merge <ref> --by <your name> (for example upstream/main, after git fetch upstream)');
  if (!isMainCheckout(root)) return stop('this is a lane copy; take the update in the studio\'s main checkout (the board and main live there)');
  const branch = out1(git(['symbolic-ref', '-q', '--short', 'HEAD'], root));
  if (!branch) return stop('HEAD is not on a branch; check out the studio\'s branch (main) first');
  // 2.97 (d): a <remote>/<branch> is fetched first (the copy here may be hours old) and must be the remote's main.
  const rr = cont ? null : remoteRef(root, ref);
  if (rr && !notMain && rr.branch !== rr.main && !(await releaseRefs(root, env)).has(ref)) return stop(`${ref} is not ${rr.remote}/${rr.main}: a branch can change, or fail its checks, after you take it. Take ${rr.remote}/${rr.main}, or add --not-main if you mean it.`);
  if (rr && !noFetch) {
    const f = git(['fetch', '--quiet', '--no-tags', rr.remote, `+refs/heads/${rr.branch}:refs/remotes/${rr.remote}/${rr.branch}`], root, { timeout: Math.max(1000, Number(env.STUDIO_UPGRADE_FETCH_MS) || 60000), env: { ...process.env, ...env, GIT_TERMINAL_PROMPT: '0' } });
    if (f.status !== 0) return stop(`couldn't fetch ${ref} (${fetchWhy(f)}); nothing was merged; \`--no-fetch\` merges the copy that is here`);
  }
  const sha = out1(git(['rev-parse', '--verify', '--quiet', `${ref}^{commit}`], root));
  if (!sha) return stop(`"${ref}" doesn't name a commit here. Give it as <remote>/<branch> (fetched first), a local branch or a commit id`);
  if (!cont) lines.push(`[upgrade] ${ref}${rr ? (noFetch ? ' (not fetched: the copy here)' : ' (fetched now)') : ''} is ${out1(git(['log', '-1', '--format=%h (%cs) %s', sha], root))}`);
  const who = await whoActs({ by, permission, env, root, ref });
  if (!who.ok) return stop(who.why);
  const mergeHead = out1(git(['rev-parse', '-q', '--verify', 'MERGE_HEAD'], root));
  if (cont) {
    if (mergeHead !== sha) return stop(mergeHead ? `the merge in progress is of ${mergeHead.slice(0, 10)}, not ${ref}` : 'no merge in progress to continue');
    const left = unmergedFiles(root);
    if (left.length) return stop(`these files still have conflicts: ${short(left)}`, { conflicts: left });
  } else {
    if (mergeHead) return stop('a merge is already in progress here: finish it (a person resolves the files, then --continue) or undo it with git merge --abort');
    if (git(['diff', '--cached', '--quiet'], root).status !== 0) return stop('there are staged changes; they would go into the merge commit. Commit them or unstage them (git restore --staged <files>) first');
  }
  const from = versionAt(root, 'HEAD'); const to = versionAt(root, sha);
  if (!cont && git(['merge-base', '--is-ancestor', sha, 'HEAD'], root).status === 0) return { ok: true, code: 0, lines: [...lines, `[upgrade] ${branch} already has ${ref} (${sha.slice(0, 10)}): nothing to merge.`] };

  // 2.96: a train loads some modules late, so an upgrade under it leaves it on half of each version.
  const running = cont ? [] : runningTrains(root, env, now.getTime());
  const trains = duringTrain ? [] : running;
  if (running.length && duringTrain && !String(why).trim()) return stop('--during-train takes the update under a running train only with the reason: add --why "<why now>" (it is recorded in the upgrade.merged event)');
  if (trains.length) return stop(`${trains.map((t) => `a ${t.kind === 'next' ? 'next (speculative)' : t.kind} train is running (train ${t.id || '?'}, pid ${t.pid}, since ${t.at ? t.at.slice(0, 16).replace('T', ' ') : 'a time not recorded'} UTC)`).join('; ')}. Nothing was merged. Wait for it to end (npm run lanes shows it), then run this again. To take the update anyway: add --during-train --why "<why now>".`);
  if (!cont && !(rr && rr.branch === rr.main) && !(await releaseRefs(root, env)).has(ref)) lines.push('[upgrade] this is not main: a branch can still change and its online checks may not have finished');
  const leH = cont ? null : await loadHelper('upgrade-local-edits.mjs', root, ref); // a helper: this file also runs as a lone copy
  const le = leH?.localEditsGate({ root, sha, lines, board: BOARD_FILES }) || null; if (le?.stop) return stop(le.stop);
  // The scorecard just before the update (.studio/upgrades/<from>-to-<to>.json; kept on --continue).
  const snap = await beforeSnapshot({ root, from, to, ref, sha, by, env, now });
  lines.push(...snap.lines); const betaBefore = betaAt(root, 'HEAD');
  // 2.86 (B-139): the board is committed, checked, merged and committed under the studio's own board and holds locks, so a
  // running supervisor or agent can't write the board between the snapshot commit and the merge commit (they wait, then
  // write). The board snapshot commit goes through the hooks like any other (stamped by them).
  const locked = await boardLocked(root, env);
  if (locked.note) lines.push(locked.note);
  const res = locked.run(() => mergeSection({ root, ref, sha, by, who, cont, from, to, branch, now, env, goldenReason, betaBefore, inLock: deps.inLock, settle: leH?.resolveKnownBlobs }));
  lines.push(...res.lines);
  if (res.conflicts) {
    await emit(root, { type: 'upgrade.merge_conflict', agent: String(by).trim().slice(0, 60), msg: `harness update ${ref} (${from} -> ${to}) stopped on ${res.conflicts.length} conflicting file(s): ${short(res.conflicts, 5)}`.slice(0, 600), meta: { ref, sha, from, to, backup: res.backup, files: res.conflicts.slice(0, 50), recordedBy: who.recordedBy } });
    return { ok: false, code: 1, conflicts: res.conflicts, backup: res.backup, lines };
  }
  if (res.stop) return stop(res.stop, { ...(res.backup ? { backup: res.backup } : {}), ...(res.extra || {}) });
  const { backup, g } = res;
  const commit = out1(git(['rev-parse', 'HEAD'], root));
  lines.push(betaAcrossLine(betaBefore, betaAt(root, 'HEAD')));
  await emit(root, {
    type: 'upgrade.merged', agent: String(by).trim().slice(0, 60),
    msg: `harness update ${ref} (${from} -> ${to}) merged into ${branch} as ${commit.slice(0, 10)} for ${String(by).trim()}${who.permission ? ` (recorded by ${who.recordedBy} on their permission: "${who.permission.slice(0, 120)}")` : ''}; backup ${backup}`.slice(0, 600),
    meta: { ref, sha, from, to, branch, backup, commit, by: String(by).trim().slice(0, 60), recordedBy: who.recordedBy, permission: who.permission || null, goldens: g.fromRef.length + g.combined.length, ...(le ? { localEdits: le.meta } : {}), ...(running.length ? { duringTrain: { why: String(why).trim().slice(0, 300), trains: running.map(({ kind, id, at }) => ({ kind, id, at })) } } : {}), ...(snap.file ? { baseline: snap.file } : {}) },
  });
  return {
    _post: { root, ref, from, to, backup, by: String(by).trim(), since: now.getTime(), env },
    lines, commit, backup, g, who, ref, sha, from, to, branch, boardCommits: res.boardCommits || [],
  };
}

/**
 * 3.3.1: what follows the merge commit, run by the merged checkout's own guard (`--after-merge`): the hooks gate's exempt
 * list, the engine-tracks backfill, the upgrade trial, the lanes refresh, the long-running processes report and the
 * pull-trap note. Returns { pre, lanes, old, trap }; every failure is a line, never a throw.
 */
export async function afterMerge({ root = ROOT, ref, from, to, backup, by, since = Date.now(), env = process.env } = {}) {
  const pre = [];
  const head = out1(git(['rev-parse', 'HEAD^1'], root));
  const sha = out1(git(['rev-parse', 'HEAD^2'], root)) || out1(git(['rev-parse', '--verify', '--quiet', `${ref}^{commit}`], root));
  // List the update's commits (made without this studio's hooks) as exempt; a failure is said, never fatal.
  try {
    const hs = await importFile(path.join(root, 'harness', 'hook-stamp.mjs'));
    // From the hooks gate's own base, so an earlier unlisted update is covered too.
    const b = hs.changeBase ? await hs.changeBase(env).catch(() => null) : null;
    const gf = hs.grandfatherRange ? await hs.grandfatherRange(`${b?.base || head}..${sha}`, root) : null;
    if (gf?.ok && gf.added) pre.push(`[upgrade] ${gf.added} commit(s) of the update listed as made without this studio's hooks (exempt from the hooks gate)${gf.merges ? `, ${gf.merges} of them its own merge commits (2.78.1)` : ''}.`);
    else if (gf && !gf.ok) pre.push(`[upgrade] WARN couldn't list the update's commits for the hooks gate (${gf.why}): node harness/hook-stamp.mjs grandfather adds them by hand.`);
  } catch (e) { pre.push(`[upgrade] WARN couldn't list the update's commits for the hooks gate (${String(e?.message || e).slice(0, 160)}).`); }
  // Open engine-porter tasks get their track (the studio's only engine; with several they are listed for a person);
  // "unity" reads as engine:unity. A missing helper or failure is said, never fatal.
  const etf = path.join(root, 'harness', 'engine-tracks.mjs');
  const et = fs.existsSync(etf) ? await importFile(etf).catch((e) => e) : null;
  try {
    if (et instanceof Error) throw et;
    if (et?.backfillEngineTracks) pre.push(...(await et.backfillEngineTracks({ root, by: String(by).trim().slice(0, 60), env })).lines);
  } catch (e) { pre.push(`[upgrade] WARN couldn't backfill the engine tracks of open engine-porter tasks (${String(e?.message || e).slice(0, 160)}): node harness/engine-tracks.mjs backfill --by <you> does it.`); }
  // 3.0: the first train of each kind on the new harness is a trial (harness/upgrade-trial.mjs, from the merged tree).
  try {
    const kinds = ['web'];
    if (et && !(et instanceof Error)) kinds.push(...et.engineTargets({ root }).filter((t) => t.land).map((t) => t.name));
    (await importFile(path.join(root, 'harness', 'upgrade-trial.mjs'))).startTrial(root, { from, to, backup, by: String(by).trim(), kinds, now: since });
    pre.push(`[upgrade] trial: the first ${kinds.join(' / ')} train on ${to} decides it: a harness error pauses automatic trains (npm run upgrade -- trial).`);
  } catch (e) { pre.push(`[upgrade] WARN no upgrade trial was set (${String(e?.message || e).slice(0, 160)})`); }
  // Lane copies take the update now, so the next train doesn't hand them back as stale.
  const lanes = refreshLanesAfterUpgrade({ root, by: String(by).trim(), env });
  // 2.86 (B-139): which long-running processes still run the old code, and what happens to each.
  const old = await oldCodeAfterUpgrade({ root, since, from, to, by, env });
  // 2.90: the studio's branch still tracks the harness's remote: one line, and the one command (the config is not touched here).
  let trap = null;
  try { trap = (await loadHelper('upgrade-preflight.mjs', root))?.pullTrap?.(root, ref) || null; } catch { trap = null; }
  return { pre, lanes, old, trap };
}

/** The by-hand command for `afterMerge` (it reads the merge commit's trailers). */
const AFTER_HAND = 'npm run upgrade -- --after-merge';

/** Start `afterMerge` as a fresh node process from the merged checkout and wait for it. { ok, pre, lanes, old, trap } or { ok: false, lines }. */
export function runAfterMerge({ root, ref, from, to, backup, by, since, env = process.env }) {
  const script = path.join(root, 'harness', 'upgrade-guard.mjs');
  const args = [script, '--after-merge', '--json', '--ref', ref, '--from', from, '--to', to, '--backup', backup, '--by', by, '--since', String(since)];
  const fail = (why) => ({ ok: false, lines: [`[upgrade] The merge is committed, but its last steps did NOT run (${why}): nothing below is done (the upgrade trial, the lanes refresh, the engine-tracks backfill, the old-code report). Run them by hand from the merged checkout: ${AFTER_HAND}`] });
  if (!fs.existsSync(script)) return fail('the merged checkout has no harness/upgrade-guard.mjs');
  const r = spawnSync(process.execPath, args, { cwd: root, env, encoding: 'utf8', windowsHide: true, maxBuffer: 64 * 1024 * 1024 });
  if (r.error) return fail(`couldn't start node: ${String(r.error.message).slice(0, 160)}`);
  let j = null;
  try { j = JSON.parse(String(r.stdout || '').trim().split('\n').filter((l) => l.startsWith('{')).pop()); } catch { j = null; }
  if (!j?.pre) return fail(`the fresh process gave no result, exit ${r.status}: ${`${r.stderr || ''}${r.stdout || ''}`.trim().split('\n').slice(-3).join(' / ').slice(0, 300)}`);
  return { ok: true, ...j };
}

/**
 * After a merge: the long-running processes still on the code they loaded before it (harness/code-stamp.mjs
 * oldCodeReport), with what happens to each (restarts itself, or the command to restart it). Work that finishes on the
 * old code is fine. One upgrade.old_code event when anything still runs old code. { lines, processes }.
 */
export async function oldCodeAfterUpgrade({ root, since = Date.now(), from = '?', to = '?', by = '', env = process.env } = {}) {
  try {
    const cs = await loadHelper('code-stamp.mjs', root);
    if (!cs?.oldCodeReport) return { lines: ['[upgrade] long-running processes: not checked (harness/code-stamp.mjs is missing)'], processes: [] };
    let pidAlive = null;
    try { pidAlive = (await importFile(path.join(root, 'harness', 'proc-identity.mjs'))).pidAlive; } catch { pidAlive = null; }
    const alive = (p, id) => { if (pidAlive) return pidAlive(p, id, { eperm: false }); try { process.kill(p, 0); return true; } catch { return false; } };
    const stateDir = path.join(root, '.studio');
    const installed = cs.codeStamp({ root, fresh: true });
    const processes = cs.oldCodeReport({ stateDir, installed, since, alive, env });
    const work = cs.workStillRunning(stateDir, { alive });
    const lines = processes.length ? processes.map((p) => `[upgrade] still on the old code: ${p.line}`) : ['[upgrade] long-running processes: none runs the old code (no supervisor or watcher loop started before this update is running).'];
    if (work.sessions.length || work.trains.length) {
      const what = [work.sessions.length ? `${work.sessions.length} agent session(s) (${work.sessions.slice(0, 6).join(', ')}${work.sessions.length > 6 ? ', …' : ''})` : null, ...work.trains].filter(Boolean).join(' and ');
      lines.push(`[upgrade] ${what} keep running on the code they started with until they end; nothing of theirs was stopped or changed, and that is fine: each new session and train starts on ${to}.`);
    }
    if (processes.length) await emit(root, { type: 'upgrade.old_code', agent: String(by).trim().slice(0, 60) || 'upgrade', to: 'producer', status: processes.every((p) => p.restarts) ? 'info' : 'warn', msg: `after the harness update ${from} -> ${to}: ${processes.map((p) => p.line).join('; ')}`.slice(0, 600), meta: { from, to, processes: processes.map((p) => ({ name: p.name, pid: p.pid, runs: p.runs, restarts: p.restarts })), sessions: work.sessions.length, trains: work.trains.length } });
    return { lines, processes };
  } catch (e) { return { lines: [`[upgrade] long-running processes: not checked (${String(e?.message || e).slice(0, 160)})`], processes: [] }; }
}

/** studio/beta.json as committed at `rev`: { present, on, text }. Read from git (this file also runs from a ref). */
export const BETA_FILE = 'studio/beta.json';
export function betaAt(root, rev = 'HEAD') {
  const r = git(['show', `${rev}:${BETA_FILE}`], root);
  if (r.status !== 0) return { present: false, on: false, text: null };
  let on = false;
  try { on = JSON.parse(r.stdout)?.on === true; } catch { /* unreadable: off */ }
  return { present: true, on, text: r.stdout };
}
/** Put studio/beta.json back (staged) as the studio had it before the merge. */
export function keepStudioBeta(root, before) {
  const now = git(['show', `:${BETA_FILE}`], root);
  const unmerged = git(['ls-files', '-u', '--', BETA_FILE], root).stdout.trim() !== '';
  if (before.present) {
    if (!unmerged && now.status === 0 && now.stdout === before.text) return false;
    git(['checkout', 'HEAD', '--', BETA_FILE], root);
    return true;
  }
  if (now.status !== 0 && !unmerged) return false;
  git(['rm', '-q', '-f', '--cached', '--', BETA_FILE], root);
  try { fs.rmSync(path.join(root, BETA_FILE), { force: true }); } catch { /* gone */ }
  return true;
}
/** Beta mode before and after the update, one line. */
export function betaAcrossLine(before, after) {
  if (before.on && after.on) return '[upgrade] Beta mode was on before the upgrade and is on after (studio/beta.json kept as the studio had it).';
  if (!before.on && !after.on) return `[upgrade] Beta mode was off before the upgrade and is off after${before.present ? '' : ' (no studio/beta.json)'}.`;
  if (before.on) return `[upgrade] WARN beta mode was on before the upgrade and is OFF after: studio/beta.json ${after.present ? 'says on: false' : 'is gone'} in the merge commit. The owner turns it on again (npm run beta -- on --by <owner>).`;
  return '[upgrade] WARN beta mode was off before the upgrade and is ON after: the update brought a studio/beta.json; the owner turns it off (npm run beta -- off --by <owner>).';
}

/**
 * 2.85 (e): after an update, the hooks gate as it will judge the next `task done`: when its unstamped commits all came
 * in with a harness release merged by a plain `git merge`, one line "hooks check: N upstream commits are unstamped; run:
 * <command>" (harness/hooks-upgrade-hint.mjs; it exempts nothing). '' when there are none, or the helper isn't there.
 * deps.check (tests): () -> { open, baseSha } instead of running `node harness/hook-stamp.mjs check --json`.
 */
export async function hooksAfterUpgrade(root = ROOT, { env = process.env, deps = {} } = {}) {
  try {
    const helper = path.join(root, 'harness', 'hooks-upgrade-hint.mjs');
    if (!fs.existsSync(helper)) return '';
    let r = deps.check ? await deps.check() : null;
    if (!r) {
      const c = spawnSync(process.execPath, [path.join(root, 'harness', 'hook-stamp.mjs'), 'check', '--json'], { windowsHide: true, cwd: root, encoding: 'utf8', env, timeout: 180000, maxBuffer: 32 * 1024 * 1024 });
      const l = String(c.stdout || '').trim().split('\n').filter((x) => x.startsWith('{')).pop();
      r = l ? JSON.parse(l) : null;
    }
    if (!r || r.ok || !(r.open || []).length) return '';
    const hint = await (await importFile(helper)).upgradeMergeHint(r.open, { cwd: root, base: r.baseSha || null, env });
    if (!hint) return '';
    return `[upgrade smoke] hooks check: ${hint.count} upstream commit(s) are unstamped (the release ${hint.from || '?'} -> ${hint.to} came in by a plain git merge); run: ${hint.command} (${hint.who})`;
  } catch { return ''; }
}

/** `--preflight` or `--smoke` (see the header). Returns { ok, items, lines, scratch? }. */
export async function prePost({ root = ROOT, smokeRun = false, ref = null, keep = false, env = process.env } = {}) {
  if (smokeRun) {
    const f = path.join(root, 'harness', 'upgrade-smoke.mjs');
    if (!fs.existsSync(f)) return { ok: false, items: [], lines: ['[upgrade smoke] FAIL: this studio has no harness/upgrade-smoke.mjs (2.73.0+): take the update first (npm run upgrade -- --merge <ref> --by <you>)'] };
    const sm = await importFile(f);
    const pf = await loadHelper('upgrade-preflight.mjs', root);
    const r = await sm.smoke({ root, env, keep });
    const lines = pf?.itemLines ? pf.itemLines('smoke', r.items) : r.items.map((i) => `[upgrade smoke] ${i.status} ${i.id}: ${i.detail}${i.fix && i.status === 'FAIL' ? `\n  Fix: ${i.fix}` : ''}`);
    if (r.scratch) lines.push(`[upgrade smoke] the scratch copy is kept at ${r.scratch} (remove it when done)`);
    { const h = await hooksAfterUpgrade(root, { env }); if (h) lines.push(h); }
    return { ...r, lines };
  }
  const pf = await loadHelper('upgrade-preflight.mjs', root, ref);
  if (!pf?.preflight) return { ok: false, items: [], lines: ['[upgrade preflight] FAIL: harness/upgrade-preflight.mjs was not found (beside this guard, in the studio or on --ref <ref>)'] };
  return pf.preflight({ root, ref, env, deps: { checkUpgrade, isMainCheckout } });
}

/** The last update merge (first-parent commit with an Upgrade-Backup trailer) no Upgrade-Rollback-Of undid: { sha, backup, ref, versions } or null. */
export function lastUpgradeMerge(root = ROOT, { depth = 2000 } = {}) {
  const r = git(['log', '--first-parent', `-n${depth}`, '--format=%H%x1f%P%x1f%B%x1e', 'HEAD'], root);
  if (r.status !== 0) return null;
  const undone = new Set();
  for (const rec of r.stdout.split('\x1e')) {
    const [sha, parents, body] = rec.replace(/^\s+/, '').split('\x1f');
    if (!sha || !body) continue;
    const trailer = (k) => (body.match(new RegExp(`^${k}:\\s*(.+)$`, 'mi')) || [])[1]?.trim() || null;
    const of = trailer('Upgrade-Rollback-Of');
    if (of) { undone.add(of.split(/\s+/)[0]); continue; }
    const backup = trailer('Upgrade-Backup');
    if (!backup || String(parents).trim().split(/\s+/).length < 2) continue;
    if ([...undone].some((u) => sha.startsWith(u))) continue;
    return { sha, backup, by: trailer('Upgrade-By'), ref: trailer('Upgrade-Ref'), versions: trailer('Upgrade-Versions'), first: String(parents).trim().split(/\s+/)[0] };
  }
  return null;
}

/**
 * `--rollback`: git revert -m 1 of the last update's merge (the studio's own work stays), through the hooks with the
 * guard opened (STUDIO_UPGRADE_REVERT = the merge); then refreshes the lanes and records an upgrade.rolled_back event.
 * Refuses with uncommitted tracked changes, in a lane copy, mid-merge or mid-revert, and on a conflict. Who may: as
 * --merge. Returns { ok, code, lines, commit?, merge?, backup? }.
 */
export async function upgradeRollback({ by, permission = '', root = ROOT, env = process.env } = {}) {
  const lines = [];
  const stop = (why, extra = {}) => ({ ok: false, code: 1, lines: [...lines, `[upgrade] Not rolled back: ${why}`], ...extra });
  if (!root || !repoRoot(root)) return stop('this isn\'t a git checkout; run it in the studio\'s main checkout');
  if (!isMainCheckout(root)) return stop('this is a lane copy; roll back in the studio\'s main checkout (the board and main live there)');
  const branch = out1(git(['symbolic-ref', '-q', '--short', 'HEAD'], root));
  if (!branch) return stop('HEAD is not on a branch; check out the studio\'s branch (main) first');
  const who = await whoActs({ by, permission, env, root });
  if (!who.ok) return stop(who.why);
  for (const h of ['MERGE_HEAD', 'REVERT_HEAD', 'CHERRY_PICK_HEAD']) {
    if (out1(git(['rev-parse', '-q', '--verify', h], root))) return stop(`a ${h === 'MERGE_HEAD' ? 'merge' : h === 'REVERT_HEAD' ? 'revert' : 'cherry-pick'} is in progress here: finish it or undo it (git ${h === 'MERGE_HEAD' ? 'merge' : h === 'REVERT_HEAD' ? 'revert' : 'cherry-pick'} --abort) first`);
  }
  const check = checkUpgrade(root);
  if (!check.ok) return { ok: false, code: 1, lines: [...check.lines, '[upgrade] Not rolled back: commit the board first (above).'] };
  const dirty = git(['-c', 'core.quotePath=false', 'status', '--porcelain', '--untracked-files=no'], root).stdout.split('\n').filter((l) => l.length > 3).map((l) => l.slice(3));
  if (dirty.length) return stop(`uncommitted changes to tracked files (${short(dirty, 5)}): commit them or put them aside first; a rollback never stashes or discards anything`);
  const m = lastUpgradeMerge(root);
  if (!m) return stop(`no harness update merged into ${branch} to roll back (no merge commit with an Upgrade-Backup trailer that a rollback hasn't undone)`);
  const backupSha = out1(git(['rev-parse', '--verify', '--quiet', `refs/heads/${m.backup}`], root));
  const [toV, fromV] = String(m.versions || '').split(/\s*->\s*/).reverse();
  const after = out1(git(['rev-list', '--first-parent', '--count', `${m.sha}..HEAD`], root));
  lines.push(`[upgrade] rolling back ${m.sha.slice(0, 10)} (harness ${m.versions || '?'}${m.ref ? `, from ${m.ref.split(' ')[0]}` : ''}); the studio returns to ${m.backup}${backupSha ? '' : ' (that branch is gone; its commit is the merge\'s first parent)'}${Number(after) ? `, keeping the ${after} commit(s) that landed since` : ''}.`);
  const rv = git(['revert', '--no-commit', '-m', '1', m.sha], root, { env: { ...env, GIT_MERGE_AUTOEDIT: 'no' } });
  const conflicts = unmergedFiles(root);
  if (conflicts.length || rv.status !== 0) {
    git(['revert', '--abort'], root);
    if (conflicts.length) {
      await emit(root, { type: 'upgrade.rollback_conflict', agent: String(by).trim().slice(0, 60), msg: `rolling back harness update ${m.sha.slice(0, 10)} conflicts in ${conflicts.length} file(s): ${short(conflicts, 5)}`.slice(0, 600), meta: { merge: m.sha, backup: m.backup, files: conflicts.slice(0, 50), recordedBy: who.recordedBy } });
      return stop(`reverting the update conflicts with work that landed since in ${conflicts.length} file(s): ${short(conflicts)}. The revert was undone; nothing changed. How to resolve that is the owner's call (git revert -m 1 ${m.sha.slice(0, 10)} by hand).`, { conflicts, merge: m.sha, backup: m.backup });
    }
    return stop(`git revert refused: ${(rv.stderr || rv.stdout).trim().split('\n').slice(0, 6).join(' / ')}`, { merge: m.sha, backup: m.backup });
  }
  // Goldens back exactly as before the update carry the rollback's reason.
  const goldens = git(['diff', '--cached', '--name-only', '--no-renames', 'HEAD', '--', ':(glob)engine/*/golden.json'], root).stdout.split('\n').filter(Boolean);
  const trailers = [`Upgrade-Rollback-Of: ${m.sha}`, `Upgrade-Rollback-By: ${String(by).trim()}`];
  if (who.permission) trailers.push(`Upgrade-Permission: ${who.permission}`);
  trailers.push(`Upgrade-Recorded-By: ${who.recordedBy}`, `Upgrade-Backup: ${m.backup}`);
  if (goldens.length) trailers.push(`Golden-Reason: rollback of the harness update ${m.sha.slice(0, 10)} (upgrade rollback): ${short(goldens, 20)}`);
  const msg = [`upgrade: roll back harness ${toV || '?'} -> ${fromV || '?'} (revert ${m.sha.slice(0, 10)}) on ${branch}`, '', ...trailers, ''].join('\n');
  const msgFile = gitPath(root, 'STUDIO_UPGRADE_MSG');
  fs.writeFileSync(msgFile, msg);
  const c = git(['commit', '-F', msgFile], root, { env: { ...env, STUDIO_UPGRADE_REVERT: m.sha } });
  try { fs.rmSync(msgFile, { force: true }); } catch {}
  if (c.status !== 0) {
    git(['revert', '--abort'], root);
    return stop(`the hooks refused the rollback commit; the revert was undone, nothing changed:\n${`${c.stdout}${c.stderr}`.trim().split('\n').slice(-15).map((l) => `  ${l}`).join('\n')}`, { merge: m.sha, backup: m.backup });
  }
  const commit = out1(git(['rev-parse', 'HEAD'], root));
  const sameAsBackup = backupSha && out1(git(['rev-parse', `${commit}^{tree}`], root)) === out1(git(['rev-parse', `${backupSha}^{tree}`], root));
  await emit(root, {
    type: 'upgrade.rolled_back', agent: String(by).trim().slice(0, 60),
    msg: `harness update ${m.sha.slice(0, 10)} (${m.versions || '?'}) rolled back on ${branch} as ${commit.slice(0, 10)} for ${String(by).trim()}${who.permission ? ` (recorded by ${who.recordedBy} on their permission)` : ''}; backup ${m.backup}`.slice(0, 600),
    meta: { merge: m.sha, commit, branch, backup: m.backup, versions: m.versions || null, by: String(by).trim().slice(0, 60), recordedBy: who.recordedBy, permission: who.permission || null, sameTreeAsBackup: Boolean(sameAsBackup) },
  });
  // The decision log (harness/decisions-log.mjs); an older harness without it gets none.
  let logged = false;
  for (const f of [path.join(root, 'harness', 'decisions-log.mjs'), path.join(path.dirname(SELF), 'decisions-log.mjs')]) {
    if (logged || !fs.existsSync(f)) continue;
    try {
      const dm = await importFile(f);
      if (dm.logDecision) { dm.logDecision({ action: 'upgrade-rollback', subject: m.sha, by: String(by).trim(), as: who.permission ? `permission "${who.permission.slice(0, 200)}"` : who.via === 'person' ? 'person' : 'agent', why: `roll back harness ${m.versions || ''}`.trim(), evidence: `revert ${commit.slice(0, 10)} of ${m.sha.slice(0, 10)}; backup ${m.backup}`, undo: { kind: 'text', text: `git revert ${commit.slice(0, 10)} (takes the update again), or npm run upgrade -- --merge ${m.ref ? m.ref.split(' ')[0] : '<ref>'} --by <name>` }, root }); logged = true; }
    } catch {}
  }
  fs.rmSync(path.join(root, '.studio', 'upgrade-trial.json'), { force: true }); // 3.0: a rollback ends the trial
  const lanes = refreshLanesAfterUpgrade({ root, by: String(by).trim(), env });
  return {
    ok: true, code: 0, commit, merge: m.sha, backup: m.backup, lanes, logged,
    lines: [...lines, `[upgrade] PASS rolled back: ${commit.slice(0, 10)} reverts ${m.sha.slice(0, 10)} on ${branch}${sameAsBackup ? `; the tree is ${m.backup}'s again` : ''}. Recorded for ${String(by).trim()}${who.permission ? ` on their permission (recorded by ${who.recordedBy})` : ''}${logged ? ' (decision log too)' : ''}. No branch was deleted.`,
      ...lanes.lines,
      '[upgrade] Next: npm run verify -- --all. To take the update again: npm run upgrade -- --merge <ref> --by <you> (or git revert the rollback commit).'],
  };
}

/**
 * After a merged update, `lanes refresh --all` (harness/lanes.mjs) from the updated harness. A lane with a running
 * session, uncommitted work or a merge in progress is skipped; a conflict is aborted and named. Honours
 * STUDIO_UPGRADE_REFRESH. Returns { ran, refreshed, conflicted, red, skipped, results, lines }; never throws.
 */
export function refreshLanesAfterUpgrade({ root = ROOT, by, env = process.env } = {}) {
  const mode = String(env.STUDIO_UPGRADE_REFRESH || '').trim().toLowerCase();
  const empty = (why) => ({ ran: false, why, refreshed: [], conflicted: [], red: [], skipped: [], results: [], lines: [`[upgrade] lanes: not refreshed (${why})`] });
  if (/^(off|0|false|no)$/.test(mode)) return empty('STUDIO_UPGRADE_REFRESH=off; run npm run lanes -- refresh --all --by <you> when ready');
  const script = path.join(root, 'harness', 'lanes.mjs');
  if (!fs.existsSync(script)) return empty('this studio has no harness/lanes.mjs');
  const args = [script, 'refresh', '--all', '--by', String(by || ''), '--json', ...(mode === 'no-tests' ? ['--no-tests'] : [])];
  // Detached (it outlives a caller's shell time limit); waits at most STUDIO_UPGRADE_REFRESH_WAIT_S (120) seconds. The
  // train refreshes a lagging lane first (harness/train-refresh.mjs).
  const r = runRefreshBackground(root, args, env);
  let j = null;
  try { j = JSON.parse(String(r.stdout || '').trim().split('\n').filter((l) => l.startsWith('{')).pop()); } catch { j = null; }
  if (!j && r.running) {
    return { ran: 'background', why: 'still running', pid: r.pid, log: r.log, refreshed: [], conflicted: [], red: [], skipped: [], results: [], lines: [`[upgrade] lanes: refresh still running in the background (pid ${r.pid}, log ${r.log}; waited ${r.waitedS} s, STUDIO_UPGRADE_REFRESH_WAIT_S). It goes on by itself; a lane it hasn't reached yet is refreshed by the next train before its checks. npm run lanes shows each lane.`] };
  }
  if (!j) {
    const tail = `${r.stdout || ''}${r.stderr || ''}`.trim().split('\n').slice(-3).join(' / ');
    return empty(`lanes refresh gave no result (exit ${r.status}${tail ? `: ${tail.slice(0, 300)}` : ''}); run npm run lanes -- refresh --all --by <you>`);
  }
  if (j.refused) return empty(`lanes refresh refused: ${j.why}`);
  const results = Array.isArray(j.results) ? j.results : [];
  const pick = (s) => results.filter((x) => x.status === s);
  const out = { ran: true, refreshed: pick('ok'), conflicted: pick('conflict'), red: pick('red'), skipped: pick('refused').concat(pick('skipped')), results };
  const word = { ok: 'refreshed', conflict: 'conflicted', red: 'red', refused: 'skipped', skipped: 'skipped' };
  out.lines = [
    results.length
      ? `[upgrade] lanes: ${out.refreshed.length} refreshed, ${out.conflicted.length} conflicted, ${out.red.length} red, ${out.skipped.length} skipped (npm run lanes -- refresh --all${mode === 'no-tests' ? ' --no-tests' : ''})`
      : '[upgrade] lanes: no lane copy to refresh',
    ...results.map((x) => `  ${word[x.status] || x.status} ${x.lane}: ${String(x.why || '').slice(0, 300)}`),
  ];
  return out;
}

/** Run `lanes refresh` detached (log .studio/upgrades/lanes-refresh-<time>.log), waiting at most STUDIO_UPGRADE_REFRESH_WAIT_S. { stdout, status, running, pid, log, waitedS }. */
export function runRefreshBackground(root, args, env = process.env) {
  const go = () => {
    const dir = path.join(root, '.studio', 'upgrades'); fs.mkdirSync(dir, { recursive: true });
    const logFile = path.join(dir, `lanes-refresh-${new Date().toISOString().replace(/[:.]/g, '-')}.log`);
    const record = WINDOW ? WINDOW.refreshRecordFile(root) : `${logFile}.pid`; const exitFile = `${logFile}.exit`;
    const rel = path.relative(root, logFile).split(path.sep).join('/');
    const wrapper = `const { spawnSync } = require('node:child_process'); const fs = require('node:fs');
const r = spawnSync(process.execPath, ${JSON.stringify(args)}, { cwd: ${JSON.stringify(root)}, stdio: ['ignore', 'inherit', 'inherit'], windowsHide: true });
fs.rmSync(${JSON.stringify(record)}, { force: true });
fs.writeFileSync(${JSON.stringify(exitFile)}, String(r.status === null ? 'signal ' + (r.signal || '') : r.status));`;
    const fd = fs.openSync(logFile, 'a'); let child;
    try {
      child = spawn(process.execPath, ['-e', wrapper], { cwd: root, env, detached: true, stdio: ['ignore', fd, fd], windowsHide: true });
      child.unref(); if (child.pid) WINDOW?.recordRefresh(root, child.pid);
    } finally { fs.closeSync(fd); }
    const waitS = Number(env.STUDIO_UPGRADE_REFRESH_WAIT_S ?? 120);
    const limit = Number.isFinite(waitS) && waitS >= 0 ? waitS * 1000 : 120000;
    const t0 = Date.now(); const nap = new Int32Array(new SharedArrayBuffer(4));
    while (!fs.existsSync(exitFile) && Date.now() - t0 < limit) Atomics.wait(nap, 0, 0, 200);
    const done = fs.existsSync(exitFile); if (done) fs.rmSync(record, { force: true });
    let stdout = ''; try { stdout = fs.readFileSync(logFile, 'utf8'); } catch {}
    let status = null; try { const t = fs.readFileSync(exitFile, 'utf8').trim(); status = /^\d+$/.test(t) ? Number(t) : t; } catch {}
    return { stdout, status, running: !done, pid: child?.pid ?? null, log: rel, waitedS: Math.round((Date.now() - t0) / 1000) };
  };
  return FSAFE?.withFileLock ? FSAFE.withFileLock('upgrade', go, upLockOpts(root)) : go();
}

/** Is every line of a conflict side a task row (a list item or a table row) or blank? */
const rowLine = (l) => { const t = l.replace(/\r$/, ''); return !t.trim() || /^\s*([-*+]|\d+[.)])\s/.test(t) || /^\s*\|/.test(t); };

/** Resolve git merge-file's conflict blocks by keeping both sides' rows. Returns { text } or { refused: '<first line of a block that isn't only rows>' }. */
export function unionRows(merged) {
  const src = merged.split('\n');
  const outL = [];
  for (let i = 0; i < src.length; i++) {
    if (!src[i].startsWith('<<<<<<< ')) { outL.push(src[i]); continue; }
    const ours = [];
    const theirs = [];
    let side = ours;
    let j = i + 1;
    for (; j < src.length && !src[j].startsWith('>>>>>>> '); j++) {
      if (src[j].replace(/\r$/, '') === '=======') { side = theirs; continue; }
      side.push(src[j]);
    }
    if (j >= src.length) return { refused: 'an unfinished conflict block' };
    const bad = [...ours, ...theirs].find((l) => !rowLine(l));
    if (bad !== undefined) return { refused: bad.replace(/\r$/, '').slice(0, 120) };
    const seen = new Set(ours.map((l) => l.replace(/\r$/, '').trim()).filter(Boolean));
    outL.push(...ours, ...theirs.filter((l) => !seen.has(l.replace(/\r$/, '').trim()) || !l.trim()));
    i = j;
  }
  return { text: outL.join('\n') };
}

/** `npm run upgrade -- --restore-stash <sha> --by <person>`. Returns { ok, code, lines, commit?, restored? }. */
export async function restoreStash({ stash, by, permission = '', root = ROOT, env = process.env } = {}) {
  const stop = (why, extra = {}) => ({ ok: false, code: 1, lines: [`[upgrade] Not restored: ${why}`], ...extra });
  if (!root || !repoRoot(root)) return stop('this isn\'t a git checkout');
  if (!stash) return stop('which stash? npm run upgrade -- --restore-stash <sha> --by <your name> (npm run upgrade -- --check lists the ones with board rows)');
  const who = await whoActs({ by, permission, env, root, needPermission: false });
  if (!who.ok) return stop(who.why);
  const dirty = dirtyBoard(root);
  if (dirty === null) return stop('this isn\'t a git checkout');
  if (dirty.length) return { ok: false, code: 1, lines: [...checkUpgrade(root).lines, '[upgrade] Not restored: commit the board as it is now first (above); the restore merges into the committed board.'] };
  const sha = out1(git(['rev-parse', '--verify', '--quiet', `${stash}^{commit}`], root));
  const entries = git(['stash', 'list', '--format=%gd%x1f%H%x1f%gs'], root).stdout.split('\n').filter(Boolean).map((l) => l.split('\x1f'));
  const entry = entries.find((e) => e[1] === sha);
  if (!sha || !entry) return stop(`"${stash}" is not an entry of git stash list`);
  const { files, untracked } = stashBoardFiles(sha, root);
  if (!files.length) return stop(`${entry[0]} holds no board changes; nothing to restore`);
  const show = (rev, f) => { const r = git(['show', `${rev}:${f}`], root); return r.status === 0 ? r.stdout : null; };
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'studio-restore-'));
  const results = [];
  const refused = [];
  try {
    for (const f of files) {
      const theirs = show(untracked.has(f) ? `${sha}^3` : sha, f);
      const base = untracked.has(f) ? null : show(`${sha}^1`, f);
      const abs = path.join(root, f);
      const ours = fs.existsSync(abs) ? fs.readFileSync(abs, 'utf8') : null;
      if (theirs === null) { refused.push(`${f}: the stash deletes it`); continue; }
      if (ours === theirs) continue;
      if (ours === null && base !== null) { refused.push(`${f}: the board no longer has it, the stash changes it`); continue; }
      if (ours === null) { results.push({ f, text: theirs }); continue; }
      const p = (n, t) => { const x = path.join(tmp, n); fs.writeFileSync(x, t); return x; };
      const r = spawnSync('git', ['merge-file', '-p', '-L', 'board', '-L', 'stash base', '-L', 'stash', p('ours', ours), p('base', base ?? ''), p('theirs', theirs)], { windowsHide: true, encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 });
      if (r.status === 0) { results.push({ f, text: r.stdout }); continue; }
      if (r.status === null || r.status < 0 || r.status > 127) { refused.push(`${f}: git merge-file failed (${(r.stderr || '').trim().slice(0, 120)})`); continue; }
      if (!ROW_FILES.includes(f)) { refused.push(`${f}: both sides changed the same lines (only rows of ${ROW_FILES.join(' and ')} are merged by keeping both)`); continue; }
      const u = unionRows(r.stdout);
      if (u.refused !== undefined) { refused.push(`${f}: both sides changed a line that isn't a task row: "${u.refused}"`); continue; }
      results.push({ f, text: u.text, union: true });
    }
  } finally { try { fs.rmSync(tmp, { recursive: true, force: true }); } catch {} }
  if (refused.length) {
    return stop(`nothing was written; restore these by hand (git stash show -p ${sha.slice(0, 10)} -- <file>), keeping both sides:\n${refused.map((x) => `  ${x}`).join('\n')}`, { refused });
  }
  const others = git(['diff', '--name-only', `${sha}^1`, sha], root).stdout.split('\n').filter((f) => f && !files.includes(f));
  const dropLine = (ref) => `[upgrade] The stash is kept. When the board has every row you need: git stash drop ${ref}   (check git stash list first: the numbers shift as entries come and go)`;
  if (!results.length) return { ok: true, code: 0, lines: [`[upgrade] the board already has every row of ${entry[0]} (${sha.slice(0, 10)}); nothing to restore.`, ...(others.length ? [] : [dropLine(entry[0])])] };
  for (const r of results) { fs.mkdirSync(path.dirname(path.join(root, r.f)), { recursive: true }); fs.writeFileSync(path.join(root, r.f), r.text); }
  const add = git(['add', '--', ...results.map((r) => r.f)], root);
  if (add.status !== 0) return stop(`git add failed: ${add.stderr.trim()}`);
  const msg = [`board: restore rows from stash ${sha.slice(0, 10)} ("${entry[2]}")`, '', `Upgrade-By: ${String(by).trim()}`, ...(who.permission ? [`Upgrade-Permission: ${who.permission}`] : []), `Upgrade-Recorded-By: ${who.recordedBy}`, `Upgrade-Restored-Stash: ${sha}`, ''].join('\n');
  const c = git(['commit', '-m', msg], root, { env });
  if (c.status !== 0) return stop(`the merged board is written and staged, but the commit was refused:\n${`${c.stdout}${c.stderr}`.trim().split('\n').slice(-10).map((l) => `  ${l}`).join('\n')}`);
  const commit = out1(git(['rev-parse', 'HEAD'], root));
  const now = git(['stash', 'list', '--format=%gd%x1f%H'], root).stdout.split('\n').map((l) => l.split('\x1f')).find((e) => e[1] === sha);
  await emit(root, { type: 'upgrade.stash_restored', agent: String(by).trim().slice(0, 60), msg: `board rows from stash ${sha.slice(0, 10)} restored by merge (${results.map((r) => r.f).join(', ')}) for ${String(by).trim()}; the stash is kept`.slice(0, 600), meta: { stash: sha, commit, files: results.map((r) => r.f), recordedBy: who.recordedBy } });
  return {
    ok: true, code: 0, commit, restored: results.map((r) => r.f),
    lines: [`[upgrade] PASS restored the board rows of ${entry[0]} (${sha.slice(0, 10)}) by merge, both sides' rows kept: ${results.map((r) => `${r.f}${r.union ? ' (conflicting rows: both kept)' : ''}`).join(', ')}. Committed ${commit.slice(0, 10)}.`,
      ...(others.length ? [`[upgrade] note: the stash also holds ${others.length} file(s) outside the board (${short(others, 5)}); they were not restored, so keep the stash until they are.`] : []),
      dropLine(now ? now[0] : entry[0])],
  };
}

if (process.argv[1] && fs.realpathSync.native(process.argv[1]) === fs.realpathSync.native(SELF)) { // no import: it also runs as a lone copy
  const a = process.argv.slice(2);
  const flag = (n) => { const i = a.indexOf(n); return i >= 0 && a[i + 1] !== undefined && !a[i + 1].startsWith('--') ? a[i + 1] : null; };
  const show = (r) => { for (const l of r.lines) (r.ok ? console.log : console.error)(l); process.exit(r.code ?? (r.ok ? 0 : 1)); };
  if (a.includes('--help') || a.includes('-h')) {
    console.log([
      'Usage: npm run upgrade -- --check | --snapshot   (before taking a harness update: the board must be committed, never stashed)',
      '       npm run upgrade -- --merge <ref> --by <person> [--permission "<their words or a link>"] [--golden-reason "<why>"] [--continue] [--during-train --why "<why now>"] [--not-main] [--no-fetch]',
      '         (2.97: a <remote>/<branch> is fetched first; a branch other than the remote\'s main needs --not-main; --no-fetch merges the copy here)',
      '       npm run upgrade -- --after-merge   (3.3.1: the steps after a merge: trial, lanes refresh, engine tracks, old-code report; reads the last merge\'s trailers)',
      '       npm run upgrade -- --restore-stash <sha> --by <person>',
      '       npm run upgrade -- --rollback --by <person> [--permission "<their words or a link>"]   (2.71.1: reverts the last update\'s merge; never resets or deletes)',
      '       npm run upgrade -- --preflight [--ref <ref>] [--json]   (2.73.0: before an update, read-only: PASS/WARN/FAIL per item, exit 1 on a FAIL)',
      '       npm run upgrade -- --smoke [--keep] [--json]            (2.73.0: right after one: a tiny verify and train in a scratch copy, the machine scan, a dry supervisor pass)',
      '       npm run upgrade -- watch [--json] | watch status | watch auto on --by <person> [--permission "…"] [--ref <remote>/<branch>] | watch auto off',
      '         (2.69.0, harness/upgrade-watch.mjs: a newer harness on the harness remote, its CI, and STUDIO_UPGRADE_WINDOW)',
      '       npm run upgrade -- trial | trial clear --by <person>   (3.0: the first train after a merge is a trial; a harness error pauses automatic trains until a person rolls back or clears it)',
      '       npm run upgrade -- firstday [--quick] [--json]   (3.20: right after an update, on the real machine: supervisor, hang watch, queue compile, removable copies, changed defaults; exit 1 on a FAIL)',
      'docs/RELEASE.md "Taking a harness update into a studio" has the steps, and the one-liner for a studio too old to have these.',
    ].join('\n'));
    process.exit(0);
  }
  const needRoot = (m = '[upgrade] not a git checkout: run it in the studio\'s main checkout') => {
    const r = repoRoot(); if (!r) { console.error(m); process.exit(1); } return r;
  };
  if (a.includes('--preflight') || a.includes('--smoke')) {
    const root = needRoot();
    const r = await prePost({ root, smokeRun: a.includes('--smoke'), ref: flag('--ref'), keep: a.includes('--keep') });
    if (a.includes('--json')) console.log(JSON.stringify({ ok: r.ok, items: r.items, ...(r.scratch ? { scratch: r.scratch } : {}) }, null, 2));
    else for (const l of r.lines) (r.ok ? console.log : console.error)(l);
    process.exit(r.ok ? 0 : 1);
  }
  if (a[0] === 'watch') {
    const uw = await import(pathToFileURL(path.join(path.dirname(SELF), 'upgrade-watch.mjs')).href);
    const root = needRoot('[upgrade watch] not a git checkout');
    const self = { repoRoot, isMainCheckout, whoActs, upgradeMerge };
    if (a[1] === 'auto') {
      if (!['on', 'off'].includes(a[2])) { console.error('Usage: npm run upgrade -- watch auto on --by <person> [--permission "<their words or a link>"] [--ref <remote>/<branch>] | watch auto off [--by <name>]'); process.exit(1); }
      const r = await uw.setAuto({ on: a[2] === 'on', by: flag('--by') || '', permission: flag('--permission') || '', ref: flag('--ref') || '', root, commit: !a.includes('--no-commit'), guard: self });
      (r.ok ? console.log : console.error)(r.message); process.exit(r.ok ? 0 : 1);
    }
    if (a[1] === 'status') {
      const auto = await uw.readAuto(root); const st = uw.readWatchState(root);
      console.log(`[upgrade watch] auto-upgrade ${auto.on ? `on for ${auto.by}${auto.setBy !== auto.by ? ` (set by ${auto.setBy})` : ''}` : `off (${auto.why})`}; window ${process.env.STUDIO_UPGRADE_WINDOW || 'unset (report only)'}`);
      console.log(st.lastPoll ? `[upgrade watch] last check ${st.lastPoll}: ${st.line}` : '[upgrade watch] no check yet'); process.exit(0);
    }
    const r = await uw.upgradeWatch({ root, guard: self });
    if (a.includes('--json')) console.log(JSON.stringify({ status: r.status, ref: r.ref || null, sha: r.sha || null, ours: r.ours || null, theirs: r.theirs || null, ci: r.ci || null, filed: r.filed || [], lines: r.lines }));
    else for (const l of r.lines) console.log(l);
    process.exit(r.status === 'failed' ? 1 : 0);
  }
  if (a[0] === 'firstday') {
    const root = needRoot();
    const fd = await importFile(path.join(root, 'harness', 'upgrade-firstday.mjs'));
    fd.printRows(await fd.firstDay({ root, quick: a.includes('--quick') }), a.includes('--json')); process.exit(process.exitCode || 0);
  }
  if (a[0] === 'trial') {
    const root = needRoot('[upgrade] not a git checkout');
    const tr = await importFile(path.join(root, 'harness', 'upgrade-trial.mjs'));
    if (a[1] === 'clear') {
      const by = flag('--by'); const no = (await importFile(path.join(root, 'harness', 'task-hold.mjs'))).holdRefusal(by);
      if (no) { console.error(`[upgrade] ${no.replace('hold a lane', 'clear the trial').replace('holds lanes', 'clears it').replace('Say who holds it', 'Say who clears it')}`); process.exit(1); }
      const had = tr.clearTrial(root);
      if (had) await emit(root, { type: 'upgrade.trial.cleared', agent: by, to: 'producer', msg: `The upgrade trial was cleared by ${by}: automatic trains start again.` });
      console.log(had ? `[upgrade] trial cleared by ${by}: automatic trains start again.` : '[upgrade] no upgrade trial is open.'); process.exit(0);
    }
    const lines = tr.trialLines(root); console.log(lines.length ? lines.join('\n') : '[upgrade] no upgrade trial is open.'); process.exit(0);
  }
  if (a.includes('--after-merge')) {
    const root = needRoot();
    const last = lastUpgradeMerge(root); const [vf, vt] = String(last?.versions || '').split(/\s*->\s*/);
    const v = { ref: flag('--ref') || String(last?.ref || '').split(/\s+/)[0], from: flag('--from') || vf, to: flag('--to') || vt, backup: flag('--backup') || last?.backup, by: flag('--by') || last?.by };
    const miss = Object.keys(v).filter((k) => !v[k]);
    if (miss.length) { console.error(`[upgrade] --after-merge: no update merge in this branch's history to read ${miss.join(', ')} from; give --ref --from --to --backup --by`); process.exit(1); }
    const r = await afterMerge({ root, ...v, since: Number(flag('--since')) || Date.now() });
    if (a.includes('--json')) console.log(JSON.stringify(r));
    else console.log([...r.pre, ...r.lanes.lines, ...r.old.lines, ...(r.trap ? [`[upgrade] Note: ${r.trap.detail}. Remove the trap: ${r.trap.fix}`] : [])].join('\n'));
    process.exit(0);
  }
  if (a.includes('--merge')) show(await upgradeMerge({ ref: flag('--merge'), by: flag('--by'), permission: flag('--permission') || '', goldenReason: flag('--golden-reason') || '', cont: a.includes('--continue'), duringTrain: a.includes('--during-train'), why: flag('--why') || '', notMain: a.includes('--not-main'), noFetch: a.includes('--no-fetch') }));
  if (a.includes('--rollback')) show(await upgradeRollback({ by: flag('--by'), permission: flag('--permission') || '' }));
  if (a.includes('--restore-stash')) {
    show(await restoreStash({ stash: flag('--restore-stash'), by: flag('--by'), permission: flag('--permission') || '' }));
  }
  if (a.includes('--snapshot')) {
    try { console.log(`[upgrade] board copied to ${snapshotBoard()}`); }
    catch (e) { console.error(`[upgrade] could not copy the board: ${e.message}`); process.exit(1); }
  }
  const r = checkUpgrade(repoRoot()); for (const l of r.lines) (r.ok ? console.log : console.error)(l); process.exit(r.ok ? 0 : 1);
}
