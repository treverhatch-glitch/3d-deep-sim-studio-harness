/**
 * harness/janitor-copies.mjs: the janitor's register of engine worktrees and scratch copies (.studio/janitor-copies.json).
 * reconcileCopies reaps orphans outside .lanes/ (a stray worktree, a copy whose owner died) and temp worktrees left locked
 * by a dead process, and names big engine caches outside .lanes/ (never deleted). A task's copy inside .lanes/ belongs to
 * the lane rules (engine-clean.mjs laneRemoval, the disk-floor and idle passes): it is only listed here.
 * Never deleted: a checkout or gate folder, a dirty or unlanded worktree, a copy with a live owner, or a warm worktree
 * within warmKept's limits (engines.<x>.trim.maxWarmWorktrees, maxWarmAgeHours, and the disk floor). Links are never followed.
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { emitEvent } from './event.mjs';
import { readJson, writeJson, withFileLock, pidAlive } from './fsafe.mjs';
import { foldCase, git, inside, readTextOrEmpty, realOrResolved, slash, stdoutOf } from './helpers.mjs';
import { measureTree } from './lane-disk.mjs';
import { diskBudget } from './machine.mjs';

export const WARM_MARKER = '.studio-warm-worktree';
export const WARM_DEFAULTS = Object.freeze({ maxWarmWorktrees: 2, maxWarmAgeHours: 72 });
export const copiesFile = (root) => path.join(root, '.studio', 'janitor-copies.json');
const normKey = (p) => foldCase(realOrResolved(p)).replace(/[\\/]+$/, '');
const sameDir = (a, b) => Boolean(a && b) && normKey(a) === normKey(b);
const isLink = (p) => Boolean(fs.lstatSync(p, { throwIfNoEntry: false })?.isSymbolicLink());
const warn = (m) => process.stderr.write(`[janitor-copies] ${m}\n`);

const lockManifest = (root, fn) => withFileLock('janitor-copies', fn, { dir: path.join(root, '.studio', 'locks') });

/** Read `.studio/janitor-copies.json` safely: { version: 1, copies: [...] }. */
export function readCopiesManifest(root) {
  const j = readJson(copiesFile(root), null);
  const copies = Array.isArray(j?.copies) ? j.copies.filter((c) => c && typeof c.path === 'string' && c.path.trim()) : [];
  return { version: 1, copies };
}

/** Write `.studio/janitor-copies.json` atomically under its file lock. */
function saveManifest(root, copies) {
  writeJson(copiesFile(root), { version: 1, copies });
}

/** Register or update a worktree/scratch copy in `.studio/janitor-copies.json`. */
export function registerCopy(root, entry = {}) {
  if (!root || !entry?.path) return null;
  const abs = path.resolve(root, String(entry.path));
  const key = normKey(abs);
  const at = new Date().toISOString();
  const rec = {
    path: slash(abs),
    kind: String(entry.kind || 'engine-worktree'),
    ...Object.fromEntries(['engine', 'task', 'agent', 'branch'].filter((k) => entry[k]).map((k) => [k, String(entry[k])])),
    ...(entry.repo ? { repo: slash(path.resolve(root, String(entry.repo))) } : {}),
    ...(Number.isInteger(entry.pid) ? { pid: entry.pid } : {}),
    ...(entry.warm ? { warm: true } : {}),
    createdAt: entry.createdAt || at,
    updatedAt: at,
  };
  return lockManifest(root, () => {
    const m = readCopiesManifest(root);
    const idx = m.copies.findIndex((c) => normKey(c.path) === key);
    if (idx >= 0) m.copies[idx] = { ...m.copies[idx], ...rec, createdAt: m.copies[idx].createdAt || at };
    else m.copies.push(rec);
    saveManifest(root, m.copies);
    return rec;
  });
}

/** Remove a worktree/scratch copy entry from `.studio/janitor-copies.json`. */
export function unregisterCopy(root, dir) {
  if (!root || !dir) return false;
  const key = normKey(path.resolve(root, String(dir)));
  return lockManifest(root, () => {
    const m = readCopiesManifest(root);
    const next = m.copies.filter((c) => normKey(c.path) !== key);
    if (next.length === m.copies.length) return false;
    saveManifest(root, next);
    return true;
  });
}

/** Every configured engine: its repo, target, engine cache folder, and the folders never touched (repo, each gate's copy). */
function configuredEngines(root) {
  const engines = readJson(path.join(root, 'studio', 'game.json'))?.engines || {};
  const out = [];
  for (const [name, cfg] of Object.entries(engines)) {
    if (!cfg || typeof cfg !== 'object') continue;
    const dirs = [cfg.repo, cfg.cwd, cfg.folder].filter((x) => typeof x === 'string' && x.trim());
    const repo = dirs.map((d) => path.resolve(root, d)).find((d) => fs.existsSync(path.join(d, '.git'))) || null;
    const gates = (Array.isArray(cfg.gates) ? cfg.gates : []).flatMap((g) => [g?.gateWorktree, g?.cwd, g?.folder]);
    const keep = [...dirs, cfg.gateWorktree, ...gates].filter((x) => typeof x === 'string' && x.trim()).map((d) => path.resolve(root, d));
    out.push({ name, repo, target: cfg.target || null, keep, cacheDir: cfg.cacheDir || 'Library' });
  }
  return out;
}

/** Discover all git worktrees attached to an engine repo (catches copies outside `.lanes/`). */
function discoverRepoWorktrees(repo) {
  const field = (block, k) => block.match(new RegExp(`^${k} (.+)$`, 'm'))?.[1].trim() || null;
  return stdoutOf(git(repo, 'worktree', 'list', '--porcelain')).replace(/\r/g, '').split('\n\n')
    .map((b) => ({ dir: field(b, 'worktree'), branch: field(b, 'branch')?.replace(/^refs\/heads\//, '') || null }))
    .filter((w) => w.dir && !sameDir(w.dir, repo));
}

/** The live holder of task:<id>'s claim in <root>/.studio/locks, or null. Throws when the locks cannot be read. */
export function claimHolder(task, root, now = Date.now()) {
  const dir = path.join(root, '.studio', 'locks');
  if (!task || !fs.existsSync(dir)) return null;
  for (const n of fs.readdirSync(dir).filter((x) => x.endsWith('.lock'))) {
    const j = readJson(path.join(dir, n));
    if (j?.key === `task:${task}` && (!j.expiresAt || Date.parse(j.expiresAt) > now)) return j.owner || 'someone';
  }
  return null;
}

/** `git status --porcelain` lines of a copy without the warm marker's own, or null when git cannot say. */
export function copyChanges(dir) {
  const st = git(dir, 'status', '--porcelain');
  if (st.status !== 0) return null;
  return String(st.stdout || '').split(/\r?\n/).filter((l) => l.trim() && l.slice(3).trim() !== WARM_MARKER);
}

/** Files the board and the runtime rewrite in any copy, never work. Every other path under studio/ is work. */
const BOARD_NOISE = /^"?(\.studio(\/|"?$)|studio\/(CURRENT_TASK|NEXT|DONE|CHEATSHEET)\.md$)/;
const pathsOf = (line) => line.slice(3).split(' -> ');

/** copyChanges split: { work, noise } (a rename is noise only when both its paths are), or null when git cannot say. */
function splitChanges(dir) {
  let lines = copyChanges(dir);
  if (lines?.includes('?? studio/')) {
    const all = git(dir, 'status', '--porcelain', '-uall', '--', 'studio');
    if (all.status !== 0) return null;
    lines = [...new Set([...lines.filter((l) => l !== '?? studio/'), ...all.stdout.split(/\r?\n/).filter((l) => l.trim())])];
  }
  const isNoise = (l) => pathsOf(l).every((p) => BOARD_NOISE.test(p));
  return lines && { work: lines.filter((l) => !isNoise(l)), noise: lines.filter(isNoise) };
}

/** A copy's uncommitted work: copyChanges without the board noise. Null when git cannot say. */
export const workChanges = (dir) => splitChanges(dir)?.work ?? null;

/** Puts a copy's board noise back as committed, so a plain `git worktree remove` takes the copy. A link goes, unfollowed. */
export function clearBoardNoise(dir) {
  const changes = splitChanges(dir);
  if (!changes || changes.work.length) return;
  for (const rel of new Set(changes.noise.flatMap(pathsOf).map((p) => p.replace(/^"|"$/g, '').replace(/\/$/, '')))) {
    const link = rel.split('/').map((_, i, all) => path.join(dir, ...all.slice(0, i + 1))).find(isLink);
    if (link) fs.unlinkSync(link);
    git(dir, 'reset', '-q', '--', rel);
    if (git(dir, 'checkout', 'HEAD', '--', rel).status !== 0) fs.rmSync(path.join(dir, rel), { recursive: true, force: true });
  }
}

/** When a copy was last marked warm (ms: its marker's time, else the marker file's), or null when it is not marked. */
function warmAt(dir) {
  const f = path.join(dir, WARM_MARKER);
  const st = fs.statSync(f, { throwIfNoEntry: false });
  if (!st) return null;
  const at = Date.parse(readJson(f, null)?.at || '');
  return Number.isFinite(at) ? at : st.mtimeMs;
}

/** engines.<engine>.trim's warm limits, a bad value read as its default. */
export function warmLimits(root, engine) {
  const t = readJson(path.join(root, 'studio', 'game.json'), null)?.engines?.[engine]?.trim;
  const ok = (v, test) => typeof v === 'number' && Number.isFinite(v) && test(v);
  return {
    max: ok(t?.maxWarmWorktrees, (v) => Number.isInteger(v) && v >= 0) ? t.maxWarmWorktrees : WARM_DEFAULTS.maxWarmWorktrees,
    ageMs: (ok(t?.maxWarmAgeHours, (v) => v >= 0) ? t.maxWarmAgeHours : WARM_DEFAULTS.maxWarmAgeHours) * 3600000,
  };
}

/**
 * The warm copies the marker still protects: Set of path keys. Per engine the newest maxWarmWorktrees, each younger than
 * maxWarmAgeHours, and none while free disk is under its floor. copies: [{ dir, engine }]. disk: diskBudget's answer.
 */
export function warmKept({ root, copies = [], now = Date.now(), disk = diskBudget({ root }) }) {
  const kept = new Set();
  if (disk.reason === 'disk_below_hard_floor') return kept;
  const byEngine = new Map();
  for (const c of copies) {
    const at = warmAt(c.dir);
    if (at !== null) byEngine.set(c.engine || '', [...(byEngine.get(c.engine || '') || []), { dir: c.dir, at }]);
  }
  for (const [engine, list] of byEngine) {
    const lim = warmLimits(root, engine);
    for (const w of list.sort((a, b) => b.at - a.at).slice(0, lim.max)) if (now - w.at < lim.ageMs) kept.add(normKey(w.dir));
  }
  return kept;
}

/** Is this one copy protected by its warm marker, counted among every registered copy and every engine lane copy? */
export function isWarmKept({ root, dir, engine }) {
  if (warmAt(dir) === null) return false;
  const lanes = path.join(root, '.lanes', 'engine');
  const there = fs.existsSync(lanes) ? fs.readdirSync(lanes).map((n) => ({ dir: path.join(lanes, n), engine })) : [];
  const listed = readCopiesManifest(root).copies.map((c) => ({ dir: path.resolve(root, c.path), engine: c.engine || engine }));
  const copies = [{ dir, engine }, ...there, ...listed];
  const one = [...new Map(copies.map((c) => [normKey(c.dir), c])).values()];
  return warmKept({ root, copies: one }).has(normKey(dir));
}

/** The untracked links in a copy's first two levels (a shared cache is linked there), as paths. */
function untrackedLinks(abs) {
  const inGit = fs.existsSync(path.join(abs, '.git'));
  const names = (d) => fs.readdirSync(d).filter((n) => n !== '.git').map((n) => path.join(d, n));
  const isDir = (p) => !isLink(p) && fs.lstatSync(p).isDirectory();
  const top = names(abs);
  return [...top, ...top.filter(isDir).flatMap(names)].filter(isLink)
    .filter((p) => !inGit || git(abs, 'ls-files', '--error-unmatch', '--', slash(path.relative(abs, p))).status !== 0);
}

/** Remove one orphan copy. Its untracked links and the warm marker go first, so nothing walks into a shared cache. */
function removeCopyDir(entry, abs) {
  if (isLink(abs)) { fs.unlinkSync(abs); return true; }
  for (const l of untrackedLinks(abs)) fs.unlinkSync(l);
  fs.rmSync(path.join(abs, WARM_MARKER), { force: true });
  if (fs.existsSync(path.join(abs, '.git'))) clearBoardNoise(abs);
  const inRepo = entry.repo && fs.existsSync(path.join(entry.repo, '.git'));
  if (inRepo && fs.existsSync(path.join(abs, '.git'))) {
    const rm = git(entry.repo, 'worktree', 'remove', abs);
    if (rm.status !== 0) { warn(`git kept ${slash(abs)}: ${String(rm.stderr || rm.stdout).trim().slice(0, 200)}`); return false; }
  } else fs.rmSync(abs, { recursive: true, force: true, maxRetries: 3, retryDelay: 200 });
  if (inRepo) git(entry.repo, 'worktree', 'prune');
  return !fs.existsSync(abs);
}

/** Judge whether a tracked/discovered copy is an orphan safe to reap: { reap, why }. */
function judgeCopy(entry, { root, protectedDirs, runningTasks, alive, warm, locked }) {
  const abs = path.resolve(root, entry.path);
  if (sameDir(abs, root) || protectedDirs.some((d) => sameDir(abs, d))) return { reap: false, why: 'protected root' };
  if (locked.has(normKey(abs))) return { reap: false, why: 'its worktree is locked' };
  if (warm().has(normKey(abs))) return { reap: false, why: 'warm worktree within its limits' };
  if (!entry.outsideLanes && !['scratch', 'orphan'].includes(entry.kind)) return { reap: false, why: 'a lane copy: the lane rules decide' };
  if (entry.task && runningTasks.has(entry.task)) return { reap: false, why: 'session active on task' };
  if (Number.isInteger(entry.pid) && alive(entry.pid)) return { reap: false, why: `owner pid ${entry.pid} alive` };
  if (fs.existsSync(path.join(abs, '.git'))) {
    const dirty = workChanges(abs);
    if (!dirty) return { reap: false, why: 'git cannot read its state' };
    if (dirty.length) return { reap: false, why: 'uncommitted changes' };
    if (entry.repo && entry.target) {
      const head = String(git(abs, 'rev-parse', '--verify', '--quiet', 'HEAD^{commit}').stdout || '').trim();
      const onTarget = head && git(entry.repo, 'merge-base', '--is-ancestor', head, entry.target).status === 0;
      if (!onTarget && entry.kind !== 'scratch') return { reap: false, why: `unlanded commits not on ${entry.target}` };
    }
    return { reap: true, why: entry.outsideLanes ? 'orphaned worktree outside .lanes/' : 'orphaned clean copy' };
  }
  if (entry.kind === 'scratch' || entry.kind === 'orphan' || entry.outsideLanes) {
    return { reap: true, why: entry.outsideLanes ? 'orphaned copy outside .lanes/' : 'orphaned scratch copy' };
  }
  return { reap: false, why: 'not an orphan copy' };
}

const LOCK_STALE_MS = 24 * 3600000;

/** A repo's locked worktrees: [{ dir, lockedAt, pid }]; pid is the owner the lock's reason names ("pid 1234"), or null. */
function lockedWorktrees(repo) {
  const base = path.resolve(repo, stdoutOf(git(repo, 'rev-parse', '--git-common-dir')) || '.git', 'worktrees');
  return (fs.existsSync(base) ? fs.readdirSync(base) : []).flatMap((id) => {
    const st = fs.statSync(path.join(base, id, 'locked'), { throwIfNoEntry: false });
    const gitdir = readTextOrEmpty(path.join(base, id, 'gitdir')).trim();
    if (!st || !gitdir) return [];
    const pid = Number(readTextOrEmpty(path.join(base, id, 'locked')).match(/\bpid\W{0,3}(\d+)/i)?.[1]) || null;
    return [{ dir: path.dirname(path.resolve(base, id, gitdir)), lockedAt: st.mtimeMs, pid }];
  });
}

/** Why a locked temp worktree stays, or '' when its lock is over 24 hours old, its owner is dead and it holds no work. */
function lockKept(w, { now, alive, task, runningTasks }) {
  if (!(now - w.lockedAt > LOCK_STALE_MS)) return 'its lock is under 24 hours old';
  if (!w.pid) return 'its lock names no owner pid';
  if (alive(w.pid)) return `its lock's owner pid ${w.pid} is alive`;
  if (task && runningTasks.has(task)) return 'session active on task';
  const work = fs.existsSync(w.dir) ? workChanges(w.dir) : [];
  return !work ? 'git cannot read its state' : work.length ? 'uncommitted changes' : '';
}

/** Unlock, remove and prune one worktree. A commit no ref holds is kept as refs/studio/reaped/<name> first. */
function removeLocked(repo, dir) {
  if (fs.existsSync(dir)) {
    const head = stdoutOf(git(dir, 'rev-parse', '--verify', '--quiet', 'HEAD^{commit}'));
    const held = head && stdoutOf(git(repo, 'for-each-ref', '--count=1', '--contains', head));
    const ref = `refs/studio/reaped/${path.basename(dir).replace(/[^\w-]/g, '-')}-${head.slice(0, 8)}`;
    if (!head || (!held && git(repo, 'update-ref', ref, head).status !== 0)) return false;
    for (const l of untrackedLinks(dir)) fs.unlinkSync(l);
  }
  git(repo, 'worktree', 'unlock', dir);
  if (fs.existsSync(dir)) git(repo, 'worktree', 'remove', '--force', dir);
  git(repo, 'worktree', 'prune');
  return !fs.existsSync(dir);
}

/** Reaps the stale locked worktrees in the temp folders. { reaped, kept, locked: Set of path keys still locked }. */
function reapLocked({ root, repos, protectedDirs, tasks, dryRun, now, ...facts }) {
  const temps = [os.tmpdir(), path.join(root, '.studio', 'tmp')].flatMap((d) => [path.resolve(d), realOrResolved(d)]);
  const out = { reaped: [], kept: [], locked: new Set() };
  for (const repo of repos) {
    for (const w of lockedWorktrees(repo)) {
      const key = normKey(w.dir);
      out.locked.add(key);
      if (!temps.some((t) => inside(foldCase(w.dir), foldCase(t))) || protectedDirs.some((d) => sameDir(d, w.dir))) continue;
      const why = lockKept(w, { ...facts, now, task: tasks.get(key) });
      const hit = { path: slash(w.dir), kind: 'locked-temp', outsideLanes: true, why: why || `locked by pid ${w.pid}, which is gone` };
      if (why) out.kept.push(hit);
      else if (dryRun) out.reaped.push({ ...hit, dryRun: true });
      else if (!removeLocked(repo, w.dir)) out.kept.push({ ...hit, why: 'could not remove' });
      else { out.reaped.push(hit); out.locked.delete(key); }
    }
  }
  return out;
}

const GB = 1024 ** 3;
/**
 * Registered worktrees outside .lanes/ whose engine cache is over 1 GB: [{ path, gb, atLeast }]. Said, never deleted: one
 * janitor.outside_library event a day each, or when it grew by 1 GB. A repo's own checkout and a gate's copy are not listed.
 */
function outsideLibraries({ root, repos, protectedDirs, engines, isOutside, dryRun, now, emit }) {
  const dirs = [...new Set(repos.flatMap((r) => discoverRepoWorktrees(r).map((w) => path.resolve(w.dir))))];
  const caches = dirs.filter((d) => isOutside(d) && !protectedDirs.some((p) => sameDir(p, d)))
    .flatMap((d) => [...new Set(engines.map((e) => path.join(d, e.cacheDir)))]).filter((p) => fs.existsSync(p) && !isLink(p));
  const file = path.join(root, '.studio', 'janitor-outside-libraries.json');
  const said = readJson(file, null) || {};
  const next = {};
  const found = [];
  for (const p of caches) {
    const m = measureTree(p, Date.now() + 5000);
    if (m.bytes <= GB) continue;
    const w = { path: slash(p), gb: Math.round((m.bytes / GB) * 10) / 10, atLeast: m.atLeast };
    found.push(w);
    const last = said[w.path];
    next[w.path] = last && now - last.at < 24 * 3600000 && w.gb - last.gb < 1 ? last : { gb: w.gb, at: now };
    if (dryRun || next[w.path] === last) continue;
    emit({ type: 'janitor.outside_library', agent: 'janitor', to: 'producer', status: 'warn', meta: w,
      msg: `${w.path} holds ${w.atLeast ? 'at least ' : ''}${w.gb} GB of engine cache outside .lanes/: nothing deletes it` });
  }
  if (!dryRun && (found.length || fs.existsSync(file))) writeJson(file, next);
  return found;
}

/** What the janitor prints of a reconcileCopies result. */
export const copyLines = (c) => [
  ...(c?.reaped || []).map((r) => `  ${r.dryRun ? 'would remove' : 'removed'} ${r.path}: ${r.why}`),
  ...(c?.outsideLibraries || []).map((w) => `  WARN ${w.path} holds ${w.gb} GB of engine cache outside .lanes/ (not deleted)`),
];

/**
 * Reconcile `.studio/janitor-copies.json` against disk and the engine repos, and reap the orphans judgeCopy names; warm
 * copies past their limits go oldest first, and free disk is measured again before each one.
 * Returns { tracked, reaped, kept, prunedManifest, outsideLibraries }.
 */
export function reconcileCopies({
  root, dryRun = false, runningTasks = new Set(), alive = pidAlive, disk = () => diskBudget({ root }), now = Date.now(), emit = emitEvent,
} = {}) {
  if (!root) return { tracked: [], reaped: [], kept: [], prunedManifest: 0, outsideLibraries: [] };
  const lanesRoot = path.join(root, '.lanes');
  const isOutside = (p) => { const r = path.relative(lanesRoot, p); return r.startsWith('..') || path.isAbsolute(r); };
  const engines = configuredEngines(root);
  const protectedDirs = engines.flatMap((e) => e.keep);
  const byKey = new Map();
  const manifest = readCopiesManifest(root);
  for (const c of manifest.copies) byKey.set(normKey(path.resolve(root, c.path)), { ...c });
  const repos = [...new Set([root, ...engines.map((e) => e.repo), ...manifest.copies.map((c) => c.repo)]
    .filter((d) => d && fs.existsSync(path.join(d, '.git'))).map(realOrResolved))];
  const tasks = new Map([...byKey].map(([k, c]) => [k, c.task]));
  const { reaped, kept, locked } = reapLocked({ root, repos, protectedDirs, tasks, runningTasks, alive, dryRun, now });
  for (const eng of engines) {
    if (!eng.repo) continue;
    for (const wt of discoverRepoWorktrees(eng.repo)) {
      const k = normKey(wt.dir);
      const prev = byKey.get(k) || {};
      byKey.set(k, {
        ...prev, path: slash(path.resolve(wt.dir)), kind: prev.kind || 'engine-worktree', engine: prev.engine || eng.name,
        repo: slash(eng.repo), target: eng.target || prev.target || null, branch: wt.branch || prev.branch || null,
      });
    }
  }
  const nextCopies = [];
  let prunedManifest = 0;
  const marked = (c) => warmAt(path.resolve(root, c.path)) ?? 0;
  const queue = [...byKey.values()].sort((a, b) => marked(a) - marked(b));
  const warm = () => warmKept({ root, disk: disk(), copies: queue.map((c) => ({ dir: path.resolve(root, c.path), engine: c.engine })) });
  for (const raw of queue) {
    const abs = path.resolve(root, raw.path);
    if (!fs.existsSync(abs)) { prunedManifest += 1; continue; }
    const entry = { ...raw, outsideLanes: isOutside(abs) };
    const v = judgeCopy(entry, { root, protectedDirs, runningTasks, alive, warm, locked });
    if (v.reap) {
      const hit = { path: entry.path, kind: entry.kind, outsideLanes: entry.outsideLanes, why: v.why };
      if (dryRun) { reaped.push({ ...hit, dryRun: true }); nextCopies.push(raw); }
      else if (removeCopyDir(entry, abs)) reaped.push(hit);
      else { kept.push({ path: entry.path, why: 'could not remove' }); nextCopies.push(raw); }
    } else { kept.push({ path: entry.path, why: v.why }); nextCopies.push(raw); }
  }
  if (!dryRun || byKey.size !== manifest.copies.length || prunedManifest > 0) {
    try { lockManifest(root, () => saveManifest(root, nextCopies)); } catch (e) {
      warn(`${slash(copiesFile(root))} was not written: ${e.message}`);
    }
  }
  const libraries = outsideLibraries({ root, repos, protectedDirs, engines, isOutside, dryRun, now, emit });
  return { tracked: nextCopies, reaped, kept, prunedManifest, outsideLibraries: libraries };
}
