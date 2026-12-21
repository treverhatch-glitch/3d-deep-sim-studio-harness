/**
 * harness/worktree-cache.mjs — engine cache hygiene for work copies (engine-agnostic; the paths come from game.json).
 *   seedWorktreeCache  links (or copies) each worktreeCache.sharedPaths entry into a new work copy, so a second copy
 *                      warms from the shared cache instead of reimporting
 *   orphanCaches       cache folders (worktreeCache.pruneGlobs) whose work copy has no live owner, with sizes
 *   pruneOrphanCaches  removes those folders; a link to a shared cache is never followed or removed
 * studio/game.json worktreeCache: { sharedPaths: [], pruneGlobs: [], activeLockFile }. false or enabled:false: all off.
 * The owner file holds a PID (plain number or { "pid": n }); no file or a dead PID means the copy has no live owner.
 * An engine gate's folder (engines.<x>.cwd / gateWorktree / gates) keeps its own cache: never seeded, never pruned.
 */
import fs from 'node:fs';
import path from 'node:path';
import { readJson } from './fsafe.mjs';
import { bytesUnder, nameGlobRe } from './helpers.mjs';
import { recordAlive } from './proc-identity.mjs';
import { gateFolders } from './gate-admit.mjs';

const say = (log, m) => { try { (log || (() => {}))(m); } catch { /* a log line only */ } };
const isLink = (p) => { try { return fs.lstatSync(p).isSymbolicLink(); } catch { return false; } };
const within = (p, dir) => { const r = path.relative(dir, p); return r === '' || (!r.startsWith('..') && !path.isAbsolute(r)); };
const real = (p) => { try { return fs.realpathSync(p); } catch { return path.resolve(p); } };

/** The worktreeCache config: null when off, else { sharedPaths: [{ path, mode, from }], pruneGlobs: [], activeLockFile }. */
export function worktreeCacheCfg(root, cfg) {
  const raw = cfg !== undefined ? cfg : readJson(path.join(root, 'studio', 'game.json'))?.worktreeCache;
  if (raw === false || raw?.enabled === false) return null;
  const o = raw && typeof raw === 'object' ? raw : {};
  const list = (v) => (Array.isArray(v) ? v : []);
  const sharedPaths = list(o.sharedPaths).map((e) => (typeof e === 'string' ? { path: e } : e))
    .filter((e) => e && typeof e.path === 'string' && e.path.trim())
    .map((e) => ({ path: e.path, mode: e.mode === 'copy' ? 'copy' : 'link', from: typeof e.from === 'string' ? e.from : e.path }));
  const okGlob = (g) => typeof g === 'string' && g.trim() && !path.isAbsolute(g) && !g.split(/[\\/]/).includes('..');
  const pruneGlobs = list(o.pruneGlobs).filter(okGlob);
  const activeLockFile = typeof o.activeLockFile === 'string' && o.activeLockFile.trim() ? o.activeLockFile.trim() : null;
  return { sharedPaths, pruneGlobs, activeLockFile };
}

/**
 * Before a second pipelining copy is warmed: link each shared path into `worktree` (a junction on Windows, else a symlink),
 * or copy it (mode copy). A non-empty folder, a missing source, or a path outside the main checkout or the copy is skipped.
 * Slot-2 warm-up call: seedWorktreeCache({ root, worktree, log }). Returns { linked, copied, skipped: [{ path, why }] }.
 */
export function seedWorktreeCache({ root, worktree, cfg, log, deps = {} } = {}) {
  const out = { linked: [], copied: [], skipped: [] };
  const c = worktreeCacheCfg(root, cfg);
  if (!c) return out;
  const fsx = { symlinkSync: fs.symlinkSync, cpSync: fs.cpSync, platform: process.platform, ...deps };
  const rootReal = real(root); const wtReal = real(worktree);
  if (isGate(root, worktree, deps)) {
    for (const e of c.sharedPaths) out.skipped.push({ path: e.path, why: 'an engine gate keeps its own cache' });
    say(log, `worktree cache: ${worktree} is an engine gate's folder: not seeded (each gate keeps its own cache)`);
    return out;
  }
  for (const e of c.sharedPaths) {
    const skip = (why) => { out.skipped.push({ path: e.path, why }); say(log, `worktree cache: ${e.path} skipped (${why})`); };
    const cleanRel = String(e.path || '').replace(/\\/g, '/').replace(/^\/+|\/+$/g, '').toLowerCase();
    if (e.mode !== 'copy' && ['library', 'temp', 'assets', 'projectsettings', 'usersettings'].includes(cleanRel)) {
      skip('writable root folder cannot be linked (link read-mostly subdirs only)'); continue;
    }
    const source = path.resolve(root, e.from); const link = path.resolve(worktree, e.path);
    if (!within(source, path.resolve(root)) || !within(link, path.resolve(worktree)) || link === path.resolve(worktree)) {
      skip('path leaves the main checkout or the work copy'); continue;
    }
    if (!fs.existsSync(source)) { skip('no shared folder in the main checkout'); continue; }
    if (!within(real(source), rootReal) || !within(real(path.dirname(link)), wtReal)) { skip('resolves outside the checkout'); continue; }
    if (isLink(link)) { skip('already a link'); continue; }
    if (fs.existsSync(link)) {
      const empty = fs.statSync(link).isDirectory() && fs.readdirSync(link).length === 0;
      if (!empty) { skip('the work copy already has a non-empty folder'); continue; }
      fs.rmdirSync(link);
    }
    try {
      fs.mkdirSync(path.dirname(link), { recursive: true });
      if (e.mode === 'copy') { fsx.cpSync(source, link, { recursive: true }); out.copied.push(e.path); }
      else {
        const isDir = fs.statSync(source).isDirectory();
        fsx.symlinkSync(real(source), link, isDir && fsx.platform === 'win32' ? 'junction' : undefined);
        out.linked.push(e.path);
      }
    } catch (err) { skip(`could not ${e.mode}: ${String(err?.code || err?.message || err).slice(0, 80)}`); }
  }
  return out;
}

/** Is dir a configured engine gate's folder (deps.gates: the folders, for tests)? */
function isGate(root, dir, deps = {}) {
  const r = real(dir);
  return (deps.gates || gateFolders(root)).some((g) => real(g) === r);
}

/** Real (non-link) paths under base matching a relative glob, one segment at a time; links are never entered or listed. */
function globMatches(base, pattern) {
  const segs = pattern.split(/[\\/]+/).filter(Boolean);
  const out = [];
  const walk = (dir, i) => {
    let names = [segs[i]];
    if (/[*?]/.test(segs[i])) {
      const re = nameGlobRe(segs[i]);
      try { names = fs.readdirSync(dir).filter((n) => re.test(n)); } catch { return; }
    }
    for (const nm of names) {
      if (nm === '.git') continue;
      const p = path.join(dir, nm);
      let st; try { st = fs.lstatSync(p); } catch { continue; }
      if (st.isSymbolicLink()) continue;
      if (i === segs.length - 1) out.push(p);
      else if (st.isDirectory()) walk(p, i + 1);
    }
  };
  if (segs.length) walk(base, 0);
  return out;
}

/** Why a work copy has no live owner, or null when its owner file names a live process. */
function ownerGone(worktree, lockRel, alive) {
  let txt;
  try { txt = fs.readFileSync(path.join(worktree, lockRel), 'utf8').trim(); } catch { return 'no owner file'; }
  let pid = Number(txt);
  if (!Number.isInteger(pid)) { try { pid = Number(JSON.parse(txt)?.pid); } catch { pid = NaN; } }
  if (!Number.isInteger(pid) || pid <= 0) return 'owner file names no process';
  return alive({ pid }) ? null : `owner process ${pid} is gone`;
}

/** The known work copies: lane copies and engine worktrees, from the harness's own listers. */
async function knownWorktrees(root) {
  const dirs = new Set();
  try { for (const l of (await import('./worktree.mjs')).cheapLaneCopies(root)) dirs.add(l.dir); } catch { /* none listed */ }
  try { for (const l of (await import('./engine-clean.mjs')).engineLaneList({ root })) dirs.add(l.dir); } catch { /* none listed */ }
  return [...dirs];
}

/**
 * Cache folders to remove: every pruneGlobs match inside a known work copy whose activeLockFile is missing or names a dead
 * process. `worktrees` (dirs) replaces the listers. Without activeLockFile nothing is orphaned (no way to tell).
 * Returns [{ path, worktree, bytes, why }], oldest first.
 */
export async function orphanCaches({ root, cfg, worktrees, now = Date.now(), deps = {} } = {}) {
  const c = worktreeCacheCfg(root, cfg);
  if (!c || !c.pruneGlobs.length || !c.activeLockFile) return [];
  const alive = deps.alive || recordAlive;
  const out = [];
  for (const wt of worktrees || await knownWorktrees(root)) {
    if (isGate(root, wt, deps)) continue;
    const why = fs.existsSync(wt) ? ownerGone(wt, c.activeLockFile, alive) : 'work copy is gone';
    if (!why) continue;
    for (const pat of c.pruneGlobs) {
      for (const p of globMatches(wt, pat)) {
        if (!within(p, wt) || isLink(p)) continue;
        let last = now; try { last = fs.statSync(p).mtimeMs; } catch { /* keep now */ }
        out.push({ path: p, worktree: wt, bytes: bytesUnder(p, 200000), last, why: `engine cache of a work copy with ${why}` });
      }
    }
  }
  return out.sort((a, b) => a.last - b.last);
}

/** Removes the orphaned cache folders (one log line each); dryRun lists only. Returns { bytes, removed, items }. */
export async function pruneOrphanCaches({ root, cfg, log, dryRun = false, worktrees, deps = {} } = {}) {
  const items = await orphanCaches({ root, cfg, worktrees, deps });
  let bytes = 0; const removed = [];
  for (const it of items) {
    if (isLink(it.path)) continue;
    if (!dryRun) {
      try { fs.rmSync(it.path, { recursive: true, force: true, maxRetries: 2, retryDelay: 200 }); } catch { continue; }
      if (fs.existsSync(it.path)) continue;
    }
    bytes += it.bytes; removed.push(it.path);
    say(log, `worktree cache: ${dryRun ? 'would remove' : 'removed'} ${it.path} (${it.bytes} bytes; ${it.why})`);
  }
  return { bytes, removed, items };
}
