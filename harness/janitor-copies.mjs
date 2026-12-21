/**
 * harness/janitor-copies.mjs — NGS-9 (PR-02, INV-9.3): total janitor ownership of engine worktrees and scratch copies.
 * Maintains `.studio/janitor-copies.json` and reconciles/reaps orphaned copies both inside and outside `.lanes/`.
 * Never deletes a main checkout, engine repo root, configured gateWorktree, warm persistent worktree, dirty worktree,
 * or a copy with a live owner process/session, and never follows symlinks/junctions into shared caches.
 */
import fs from 'node:fs';
import path from 'node:path';
import { readJson, writeJson, withFileLock, pidAlive } from './fsafe.mjs';
import { foldCase, git, realOrResolved, slash } from './helpers.mjs';

export const COPIES_MANIFEST = '.studio/janitor-copies.json';
export const copiesFile = (root) => path.join(root, '.studio', 'janitor-copies.json');
const normKey = (p) => foldCase(realOrResolved(p)).replace(/[\\/]+$/, '');
const sameDir = (a, b) => Boolean(a && b) && normKey(a) === normKey(b);
const isLink = (p) => { try { return fs.lstatSync(p).isSymbolicLink(); } catch { return false; } };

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

/** True when a worktree has a warm-reuse marker (.studio-warm-worktree) and should not be deleted. */
function isWarmProtected(dir, entry) {
  if (entry?.warm) return true;
  return fs.existsSync(path.join(dir, '.studio-warm-worktree'));
}

/** Remove one orphan copy safely without following links into shared caches. */
function removeCopyDir(entry, abs) {
  if (isLink(abs)) { fs.unlinkSync(abs); return true; }
  if (entry.repo && fs.existsSync(path.join(entry.repo, '.git'))) {
    const rm = git(entry.repo, 'worktree', 'remove', abs);
    if (rm.status === 0) { git(entry.repo, 'worktree', 'prune'); return !fs.existsSync(abs); }
  }
  // Remove any top-level Library/ subdir symlinks/junctions first so rmSync never walks into shared caches.
  const lib = path.join(abs, 'Library');
  if (fs.existsSync(lib) && !isLink(lib)) {
    try {
      for (const n of fs.readdirSync(lib)) {
        const sub = path.join(lib, n);
        if (isLink(sub)) fs.unlinkSync(sub);
      }
    } catch {}
  }
  fs.rmSync(abs, { recursive: true, force: true, maxRetries: 3, retryDelay: 200 });
  if (entry.repo && fs.existsSync(path.join(entry.repo, '.git'))) git(entry.repo, 'worktree', 'prune');
  return !fs.existsSync(abs);
}

/** Judge whether a tracked/discovered copy is an orphan safe to reap: { reap, why }. */
function judgeCopy(entry, { root, protectedDirs, runningTasks, alive }) {
  const abs = path.resolve(root, entry.path);
  if (sameDir(abs, root) || protectedDirs.some((d) => sameDir(abs, d))) return { reap: false, why: 'protected root' };
  if (isWarmProtected(abs, entry)) return { reap: false, why: 'warm persistent worktree' };
  if (entry.task && runningTasks.has(entry.task)) return { reap: false, why: 'session active on task' };
  if (Number.isInteger(entry.pid) && alive(entry.pid)) return { reap: false, why: `owner pid ${entry.pid} alive` };
  if (fs.existsSync(path.join(abs, '.git'))) {
    const st = git(abs, 'status', '--porcelain');
    if (st.status !== 0 || String(st.stdout || '').trim()) return { reap: false, why: 'uncommitted changes' };
    if (entry.repo && entry.target) {
      const head = String(git(abs, 'rev-parse', '--verify', '--quiet', 'HEAD^{commit}').stdout || '').trim();
      const onTarget = head && git(entry.repo, 'merge-base', '--is-ancestor', head, entry.target).status === 0;
      if (!onTarget && entry.kind !== 'scratch') return { reap: false, why: `unlanded commits not on ${entry.target}` };
    }
    return { reap: true, why: entry.outsideLanes ? 'orphaned worktree outside .lanes/' : 'orphaned clean worktree' };
  }
  if (entry.kind === 'scratch' || entry.kind === 'orphan' || entry.outsideLanes) {
    return { reap: true, why: entry.outsideLanes ? 'orphaned copy outside .lanes/' : 'orphaned scratch copy' };
  }
  return { reap: false, why: 'not an orphan copy' };
}

/**
 * Reconcile `.studio/janitor-copies.json` against disk and engine repos; reap orphaned copies inside and outside `.lanes/`.
 * Returns { tracked, reaped, kept, prunedManifest }.
 */
export function reconcileCopies({ root, dryRun = false, runningTasks = new Set(), alive = pidAlive } = {}) {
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
  for (const raw of byKey.values()) {
    const abs = path.resolve(root, raw.path);
    if (!fs.existsSync(abs)) { prunedManifest += 1; continue; }
    const entry = { ...raw, outsideLanes: isOutside(abs) };
    const v = judgeCopy(entry, { root, protectedDirs, runningTasks, alive });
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
    try { lockManifest(root, () => saveManifest(root, nextCopies)); } catch {}
  }
  return { tracked: nextCopies, reaped, kept, prunedManifest };
}
