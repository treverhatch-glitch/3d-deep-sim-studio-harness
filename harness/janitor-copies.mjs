/**
 * harness/janitor-copies.mjs: the janitor's register of engine worktrees and scratch copies (.studio/janitor-copies.json).
 * reconcileCopies reaps orphans outside .lanes/ (a stray worktree, a copy whose owner died). A task's copy inside .lanes/
 * belongs to the lane rules (engine-clean.mjs laneRemoval, the disk-floor and idle passes): it is only listed here.
 * Never deleted: a checkout or gate folder, a dirty or unlanded worktree, a copy with a live owner, or a warm worktree
 * within warmKept's limits (engines.<x>.trim.maxWarmWorktrees, maxWarmAgeHours, and the disk floor). Links are never followed.
 */
import fs from 'node:fs';
import path from 'node:path';
import { readJson, writeJson, withFileLock, pidAlive } from './fsafe.mjs';
import { foldCase, git, realOrResolved, slash } from './helpers.mjs';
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
  const file = copiesFile(root);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  writeJson(file, { version: 1, copies });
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
    ...(entry.engine ? { engine: String(entry.engine) } : {}),
    ...(entry.task ? { task: String(entry.task) } : {}),
    ...(entry.agent ? { agent: String(entry.agent) } : {}),
    ...(entry.repo ? { repo: slash(path.resolve(root, String(entry.repo))) } : {}),
    ...(entry.branch ? { branch: String(entry.branch) } : {}),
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

/** List every configured engine repo and protected folder (repo root, gateWorktree, cwd) from studio/game.json. */
function configuredEngines(root) {
  const engines = readJson(path.join(root, 'studio', 'game.json'))?.engines || {};
  const out = [];
  for (const [name, cfg] of Object.entries(engines)) {
    if (!cfg || typeof cfg !== 'object') continue;
    const dirs = [cfg.repo, cfg.cwd, cfg.folder].filter((x) => typeof x === 'string' && x.trim());
    const repo = dirs.map((d) => path.resolve(root, d)).find((d) => fs.existsSync(path.join(d, '.git'))) || null;
    const keep = [repo, cfg.gateWorktree ? path.resolve(root, cfg.gateWorktree) : null].filter(Boolean);
    out.push({ name, repo, target: cfg.target || null, keep });
  }
  return out;
}

/** Discover all git worktrees attached to an engine repo (catches copies outside `.lanes/`). */
function discoverRepoWorktrees(repo) {
  const r = git(repo, 'worktree', 'list', '--porcelain');
  if (r.status !== 0) return [];
  const out = [];
  let cur = null;
  for (const line of String(r.stdout || '').split(/\r?\n/)) {
    if (line.startsWith('worktree ')) { cur = { dir: line.slice(9).trim(), head: null, branch: null }; out.push(cur); }
    else if (cur && line.startsWith('HEAD ')) cur.head = line.slice(5).trim();
    else if (cur && line.startsWith('branch ')) cur.branch = line.slice(7).trim().replace(/^refs\/heads\//, '');
  }
  return out.filter((w) => w.dir && !sameDir(w.dir, repo));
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
  const inRepo = entry.repo && fs.existsSync(path.join(entry.repo, '.git'));
  if (inRepo && fs.existsSync(path.join(abs, '.git'))) {
    const rm = git(entry.repo, 'worktree', 'remove', abs);
    if (rm.status !== 0) { warn(`git kept ${slash(abs)}: ${String(rm.stderr || rm.stdout).trim().slice(0, 200)}`); return false; }
  } else fs.rmSync(abs, { recursive: true, force: true, maxRetries: 3, retryDelay: 200 });
  if (inRepo) git(entry.repo, 'worktree', 'prune');
  return !fs.existsSync(abs);
}

/** Judge whether a tracked/discovered copy is an orphan safe to reap: { reap, why }. */
function judgeCopy(entry, { root, protectedDirs, runningTasks, alive, warm }) {
  const abs = path.resolve(root, entry.path);
  if (sameDir(abs, root) || protectedDirs.some((d) => sameDir(abs, d))) return { reap: false, why: 'protected root' };
  if (warm().has(normKey(abs))) return { reap: false, why: 'warm worktree within its limits' };
  if (!entry.outsideLanes && !['scratch', 'orphan'].includes(entry.kind)) return { reap: false, why: 'a lane copy: the lane rules decide' };
  if (entry.task && runningTasks.has(entry.task)) return { reap: false, why: 'session active on task' };
  if (Number.isInteger(entry.pid) && alive(entry.pid)) return { reap: false, why: `owner pid ${entry.pid} alive` };
  if (fs.existsSync(path.join(abs, '.git'))) {
    const dirty = copyChanges(abs);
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

/**
 * Reconcile `.studio/janitor-copies.json` against disk and the engine repos, and reap the orphans judgeCopy names; warm
 * copies past their limits go oldest first, and free disk is measured again before each one.
 * Returns { tracked, reaped, kept, prunedManifest }.
 */
export function reconcileCopies({
  root, dryRun = false, runningTasks = new Set(), alive = pidAlive, disk = () => diskBudget({ root }),
} = {}) {
  if (!root) return { tracked: [], reaped: [], kept: [], prunedManifest: 0 };
  const lanesRoot = path.join(root, '.lanes');
  const isOutside = (p) => { const r = path.relative(lanesRoot, p); return r.startsWith('..') || path.isAbsolute(r); };
  const engines = configuredEngines(root);
  const protectedDirs = engines.flatMap((e) => e.keep);
  const byKey = new Map();
  const manifest = readCopiesManifest(root);
  for (const c of manifest.copies) byKey.set(normKey(path.resolve(root, c.path)), { ...c });
  for (const eng of engines) {
    if (!eng.repo) continue;
    for (const wt of discoverRepoWorktrees(eng.repo)) {
      const k = normKey(wt.dir);
      const prev = byKey.get(k) || {};
      byKey.set(k, {
        ...prev,
        path: slash(path.resolve(wt.dir)),
        kind: prev.kind || 'engine-worktree',
        engine: prev.engine || eng.name,
        repo: slash(eng.repo),
        target: eng.target || prev.target || null,
        branch: wt.branch || prev.branch || null,
      });
    }
  }
  const reaped = [];
  const kept = [];
  const nextCopies = [];
  let prunedManifest = 0;
  const marked = (c) => warmAt(path.resolve(root, c.path)) ?? 0;
  const queue = [...byKey.values()].sort((a, b) => marked(a) - marked(b));
  const warm = () => warmKept({ root, disk: disk(), copies: queue.map((c) => ({ dir: path.resolve(root, c.path), engine: c.engine })) });
  for (const raw of queue) {
    const abs = path.resolve(root, raw.path);
    if (!fs.existsSync(abs)) { prunedManifest += 1; continue; }
    const entry = { ...raw, outsideLanes: isOutside(abs) };
    const v = judgeCopy(entry, { root, protectedDirs, runningTasks, alive, warm });
    if (v.reap) {
      const hit = { path: entry.path, kind: entry.kind, outsideLanes: entry.outsideLanes, why: v.why };
      if (dryRun) { reaped.push({ ...hit, dryRun: true }); nextCopies.push(raw); }
      else if (removeCopyDir(entry, abs)) reaped.push(hit);
      else { kept.push({ path: entry.path, why: 'could not remove' }); nextCopies.push(raw); }
    } else {
      kept.push({ path: entry.path, why: v.why });
      nextCopies.push(raw);
    }
  }
  if (!dryRun || byKey.size !== manifest.copies.length || prunedManifest > 0) {
    try { lockManifest(root, () => saveManifest(root, nextCopies)); } catch (e) {
      warn(`${slash(copiesFile(root))} was not written: ${e.message}`);
    }
  }
  return { tracked: nextCopies, reaped, kept, prunedManifest };
}
