/**
 * harness/engines/unity/cache-dedup.mjs: the Unity stage of the work-copy cache (harness/worktree-cache.mjs): one read-only
 * Library/PackageCache for every work copy with the same Packages/packages-lock.json, and optional hard links for
 * Library/ShaderCache. The rest of Library/ stays each copy's own.
 *   dedupLibrary({ root, worktree, store, cfg })   run it before EVERY editor start: a changed lock file drops the link
 *   releaseLibrary({ worktree, store })            run it before a copy is deleted: takes the link away, never its target
 *   shareLibrary(dir, root, log)                   dedupLibrary, then gcStore, in the studio's own store
 *   gcStore({ root, store, cfg })                  deletes entries no copy links to that are over storeMaxAgeDays old
 * <store>/packages/<hash>/{PackageCache/,entry.json}, <store>/shaders/<Unity version>/{ShaderCache/,entry.json}.
 * Settings: engines.<x>.cache (config-schemas/unity-cache.mjs). Every failure is { ok: false, why }.
 */
import fs from 'node:fs';
import path from 'node:path';
import { readJson, withFileLock, writeJson } from '../../fsafe.mjs';
import { freeDiskGb, isObj, readTextOrNull, sha256Hex } from '../../helpers.mjs';
import { gateFolders } from '../../gate-admit.mjs';
import { diskBudget } from '../../machine.mjs';
import { cacheKey } from './cache.mjs';

const DAY = 86400000;
const GB = 1024 ** 3;
const note = (m) => process.stderr.write(`[unity-cache-dedup] ${m}\n`);
const packageCache = (worktree) => path.join(worktree, 'Library', 'PackageCache');
const no = (why, extra = {}) => ({ ok: false, status: 'refused', why, ...extra });

/** The link type for a folder: a junction on Windows (needs no admin right), a plain symlink elsewhere. */
export const linkTypeFor = (platform = process.platform) => (platform === 'win32' ? 'junction' : 'dir');

/** engines.<engine>.cache over its defaults. */
export function cacheConfig(root, engine = 'unity') {
  const raw = root ? readJson(path.join(root, 'studio', 'game.json'), null)?.engines?.[engine]?.cache : null;
  const o = isObj(raw) ? raw : {};
  const days = o.storeMaxAgeDays;
  return { dedupPackageCache: o.dedupPackageCache === true, hardlinkShaderCache: o.hardlinkShaderCache === true,
    storeMaxAgeDays: typeof days === 'number' && days >= 0 ? days : 14 };
}

/** The shared store of a studio: beside the warm Library cache, not in it (that one is pruned by key). */
export const defaultStore = (root) => path.join(root, '.studio', 'unity-shared');

/** lstat, or null when nothing is there. Any other error throws: unknown is not "absent". */
function look(p) {
  try { return fs.lstatSync(p); } catch (e) {
    if (e.code === 'ENOENT' || e.code === 'ENOTDIR') return null;
    throw e;
  }
}
const isLink = (p) => Boolean(look(p)?.isSymbolicLink());

/** Where a link leads, or null when its target is gone. */
function targetOf(link) {
  try { return fs.realpathSync(link); } catch (e) {
    if (e.code === 'ENOENT') return null;
    throw e;
  }
}
const leadsTo = (link, dir) => isLink(link) && fs.existsSync(dir) && targetOf(link) === fs.realpathSync(dir);

/** Calls fn(path, isDirectory) for everything under dir, children first; links are neither followed nor given. */
function eachUnder(dir, fn) {
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    const p = path.join(dir, e.name);
    if (e.isSymbolicLink()) continue;
    if (e.isDirectory()) eachUnder(p, fn);
    fn(p, e.isDirectory());
  }
}
function bytesOf(dirs) {
  let n = 0;
  for (const d of dirs) eachUnder(d, (p, isDir) => { if (!isDir) n += fs.statSync(p).size; });
  return n;
}
/** Files read-only everywhere; folders too where the bit counts (on Windows it does nothing for a folder). */
function setReadOnly(dir) {
  const one = (p, isDir) => { if (!isDir) fs.chmodSync(p, 0o444); else if (process.platform !== 'win32') fs.chmodSync(p, 0o555); };
  eachUnder(dir, one);
  one(dir, true);
}
function removeEntry(dir) {
  // Top down: a folder must be writable before what is in it can go.
  const open = (d) => {
    fs.chmodSync(d, 0o755);
    for (const e of fs.readdirSync(d, { withFileTypes: true })) {
      if (e.isSymbolicLink()) continue;
      if (e.isDirectory()) open(path.join(d, e.name)); else fs.chmodSync(path.join(d, e.name), 0o644);
    }
  };
  open(dir);
  fs.rmSync(dir, { recursive: true, force: true, maxRetries: 3, retryDelay: 200 });
}

const locked = (store, fn) => withFileLock('unity-shared', fn, { dir: path.join(store, 'locks'), timeoutMs: 120000,
  liveMaxMs: 60 * 60000, what: 'the shared Unity cache' });

/** The lock file's hash and packages: { hash, deps } or { why }. */
export function lockOf(worktree) {
  const text = readTextOrNull(path.join(worktree, 'Packages', 'packages-lock.json'));
  if (text === null) return { why: 'no Packages/packages-lock.json: nothing says which packages belong here' };
  const lf = text.replace(/^\uFEFF/, '').replace(/\r\n/g, '\n');
  try {
    const deps = JSON.parse(lf).dependencies;
    return isObj(deps) ? { hash: sha256Hex(lf), deps } : { why: 'Packages/packages-lock.json lists no dependencies' };
  } catch (e) { return { why: `Packages/packages-lock.json is not valid JSON: ${e.message}` }; }
}

/** The folders of a PackageCache that the lock file names: { folders } or { why } when a downloaded package is missing. */
function lockedFolders(cache, deps) {
  const have = new Map();
  for (const e of fs.readdirSync(cache, { withFileTypes: true })) {
    if (!e.isDirectory()) continue;
    const pkg = readJson(path.join(cache, e.name, 'package.json'), null);
    if (pkg?.name) have.set(pkg.name, [...(have.get(pkg.name) || []), { folder: e.name, version: pkg.version }]);
  }
  const folders = [];
  for (const [name, dep] of Object.entries(deps)) {
    const found = (have.get(name) || []).filter((h) => dep.source !== 'registry' || h.version === dep.version);
    if (!found.length && ['registry', 'git'].includes(dep.source)) return { why: `it does not hold ${name} ${dep.version}` };
    if (found.length > 1) return { why: `it holds ${name} ${found.length} times` };
    folders.push(...found.map((h) => h.folder));
  }
  return folders.length ? { folders: folders.sort() } : { why: 'it holds no package of the lock file' };
}

/** Room for `bytes` more in the store? '' or why not. An unreadable figure is a no. */
function noRoom({ root, store, bytes, statfs }) {
  const free = freeDiskGb(store, statfs);
  if (free === null || !Number.isFinite(free)) return 'free disk is unknown';
  if (!bytes) return '';
  const floor = diskBudget({ root: root || store, ...(statfs ? { statfs } : {}) });
  if (!floor.ok) return `the disk floor refuses: ${floor.why || floor.reason}`;
  const need = bytes / GB + (floor.minFreeGb || 0);
  return free >= need ? '' : `${free.toFixed(1)} GB free is under the ${need.toFixed(1)} GB the copy and the disk floor need`;
}

/** Copy folders into a new store entry: built beside it and renamed, so no reader sees half of one. */
function populate({ entry, from, folders, sub, meta, readOnly }) {
  const tmp = `${entry}.tmp-${process.pid}`;
  if (look(tmp)) removeEntry(tmp);
  try {
    fs.mkdirSync(path.join(tmp, sub), { recursive: true });
    const how = { recursive: true, preserveTimestamps: true };
    for (const f of folders) fs.cpSync(path.join(from, f), path.join(tmp, sub, f), how);
    if (readOnly) setReadOnly(path.join(tmp, sub));
    writeJson(path.join(tmp, 'entry.json'), meta);
    fs.renameSync(tmp, entry);
  } catch (e) {
    if (look(tmp)) removeEntry(tmp);
    throw e;
  }
}

/** Is a store entry whole: its record names this hash and its folders are the recorded ones? '' or what is wrong. */
function damaged(entry, hash) {
  const meta = readJson(path.join(entry, 'entry.json'), null);
  if (meta?.hash !== hash || !Array.isArray(meta.folders)) return 'its record is missing or names another lock file';
  const now = fs.existsSync(path.join(entry, 'PackageCache')) ? fs.readdirSync(path.join(entry, 'PackageCache')).sort() : [];
  return JSON.stringify(now) === JSON.stringify(meta.folders) ? '' : 'its folders changed since it was stored';
}

const recordUse = (entry, change) => {
  const file = path.join(entry, 'entry.json');
  const meta = readJson(file, null);
  if (!meta) throw new Error(`${file} is unreadable`);
  writeJson(file, { ...meta, usedAt: Math.max(Date.now(), Number(meta.usedAt) || 0), links: change(meta.links || []) });
};

/** Put the link in place of the copy's own folder; a failure puts that folder back. */
function swapIn(cache, target, link) {
  const own = `${cache}.own-${process.pid}`;
  const had = Boolean(look(cache));
  if (had) fs.renameSync(cache, own);
  try { link(target, cache, linkTypeFor()); } catch (e) {
    if (had) fs.renameSync(own, cache);
    throw e;
  }
  if (!had) return;
  try { fs.rmSync(own, { recursive: true, force: true, maxRetries: 3, retryDelay: 200 }); } catch (e) {
    note(`${own} was left behind: ${e.message}`);
  }
}

function packageStage({ root, worktree, store, statfs, symlink }) {
  const cache = packageCache(worktree);
  const lock = lockOf(worktree);
  let entry = null;
  if (lock.hash) entry = path.join(store, 'packages', lock.hash.slice(0, 24));
  const target = entry && path.join(entry, 'PackageCache');
  if (isLink(cache)) {
    const bad = lock.why || (leadsTo(cache, target) ? damaged(entry, lock.hash) : 'the lock file changed');
    if (!bad) {
      recordUse(entry, (l) => [...new Set([...l, cache])]);
      return { ok: true, status: 'already', why: 'linked', entry };
    }
    const r = unlinkCache(worktree, store);
    if (!r.ok) return no(r.why);
    note(`${cache} is no longer linked: ${bad}`);
  }
  if (lock.why) return { ok: true, status: 'skipped', why: lock.why };
  const own = look(cache) && fs.readdirSync(cache).length > 0;
  let populated = false;
  if (!look(entry)) {
    if (!own) return { ok: true, status: 'skipped', why: 'no copy has these packages yet: the editor fetches them now' };
    const part = lockedFolders(cache, lock.deps);
    if (part.why) return { ok: true, status: 'skipped', why: `${cache} is not what the lock file says: ${part.why}` };
    const room = noRoom({ root, store, bytes: bytesOf(part.folders.map((f) => path.join(cache, f))), statfs });
    if (room) return no(room);
    populate({ entry, from: cache, folders: part.folders, sub: 'PackageCache', readOnly: true,
      meta: { hash: lock.hash, folders: part.folders, at: Date.now(), usedAt: Date.now(), links: [] } });
    populated = true;
  }
  const bad = damaged(entry, lock.hash);
  if (bad) return no(`the store entry ${entry} is not used: ${bad}`);
  // Recorded before the link exists: a crash in between leaves a record too many, never a link nobody knows of.
  recordUse(entry, (l) => [...new Set([...l, cache])]);
  swapIn(cache, target, symlink);
  return { ok: true, status: 'linked', why: populated ? 'stored and linked' : 'linked', entry, populated };
}

/** Fill ShaderCache from the store, file by file: a hard link, or a copy once linking is refused (another volume, no right). */
function shaderStage({ root, worktree, store, statfs, link }) {
  const mine = path.join(worktree, 'Library', 'ShaderCache');
  const { version } = cacheKey(worktree);
  if (!version) return { ok: true, status: 'skipped', why: 'no Unity version in ProjectSettings/ProjectVersion.txt' };
  if (isLink(mine)) return no(`${mine} is a link: it is left alone`);
  const entry = path.join(store, 'shaders', version.replace(/[^\w.-]/g, '_'));
  const out = { ok: true, status: 'linked', linked: 0, copied: 0, why: '' };
  if (!look(entry)) {
    if (!look(mine) || !fs.readdirSync(mine).length) return { ok: true, status: 'skipped', why: 'no shader cache to share yet' };
    const room = noRoom({ root, store, bytes: bytesOf([mine]), statfs });
    if (room) return no(room);
    populate({ entry, from: path.dirname(mine), folders: ['ShaderCache'], sub: '.',
      meta: { version, at: Date.now(), usedAt: Date.now(), links: [] } });
    return { ...out, status: 'stored', why: 'this copy\'s shader cache is stored' };
  }
  const from = path.join(entry, 'ShaderCache');
  const room = noRoom({ root, store: worktree, bytes: 0, statfs });
  if (room) return no(room);
  eachUnder(from, (p, isDir) => {
    const to = path.join(mine, path.relative(from, p));
    if (isDir || look(to)) return;
    fs.mkdirSync(path.dirname(to), { recursive: true });
    if (!out.why) {
      try { link(p, to); out.linked += 1; return; } catch (e) {
        if (!['EXDEV', 'EPERM', 'EACCES', 'EMLINK', 'ENOTSUP'].includes(e.code)) throw e;
        out.why = `copied, not linked: ${e.code}`;
        note(`${mine}: ${out.why}`);
      }
    }
    const short = noRoom({ root, store: worktree, bytes: fs.statSync(p).size, statfs });
    if (short) throw new Error(short);
    fs.copyFileSync(p, to);
    out.copied += 1;
  });
  recordUse(entry, (l) => l);
  return out;
}

/**
 * Share what may be shared of one project's Library. worktree: the Unity project folder; no editor may have it open.
 * { ok, status: linked | already | skipped | refused, why, entry, populated, shaders }. deps are for tests.
 */
export function dedupLibrary({ root = null, worktree, store = root && defaultStore(root), cfg = null, engine = 'unity', deps = {} } = {}) {
  if (!worktree || !store) return no('a work copy and a store (or the studio root) are needed');
  const c = { ...cacheConfig(root, engine), ...(cfg || {}) };
  const o = { root, worktree: path.resolve(worktree), store: path.resolve(store), statfs: deps.statfs,
    symlink: deps.symlink || fs.symlinkSync, link: deps.link || fs.linkSync };
  const cache = packageCache(o.worktree);
  if (!c.dedupPackageCache && !c.hardlinkShaderCache && !isLinkQuiet(cache)) {
    return { ok: true, status: 'skipped', why: 'engines.<x>.cache is off' };
  }
  try {
    const real = fs.realpathSync(o.worktree);
    const inside = (g) => fs.existsSync(g) && `${real}${path.sep}`.startsWith(`${fs.realpathSync(g)}${path.sep}`);
    if (root && gateFolders(root).some(inside)) {
      return { ok: true, status: 'skipped', why: 'an engine gate keeps its own cache' };
    }
    if (look(path.join(o.worktree, 'Temp', 'UnityLockfile'))) return no('an editor has this project open (Temp/UnityLockfile)');
    // A Library made here would count as warm (unity-cache.mjs seedLibrary) and keep the real one from being copied in.
    if (!look(path.dirname(cache))) return { ok: true, status: 'skipped', why: 'no Library/ yet: it is seeded or imported first' };
    if (isLink(path.dirname(cache))) return no('Library is itself a link: two editors would write one Library');
    fs.mkdirSync(o.store, { recursive: true });
    const unknown = noRoom({ ...o, bytes: 0 });
    if (unknown) return no(unknown);
    return locked(o.store, () => {
      let r;
      if (c.dedupPackageCache) r = packageStage(o);
      else r = { ...unlinkCache(o.worktree, o.store), status: 'skipped', why: 'engines.<x>.cache.dedupPackageCache is false' };
      const shaders = c.hardlinkShaderCache ? shaderStage(o) : null;
      if (!shaders) return r;
      return { ...r, shaders, ok: r.ok && shaders.ok, why: [r.why, shaders.why].filter(Boolean).join('; ') };
    });
  } catch (e) { return no(`${o.worktree}: ${e.code || ''} ${e.message}`.trim()); }
}

/** The one call before an editor starts on a work copy: shares what it can, clears old entries, says so; never throws. */
export function shareLibrary(dir, root, log = note) {
  const r = dedupLibrary({ root, worktree: dir });
  if (r.status !== 'skipped') log(`[unity] shared package cache: ${r.status}: ${r.why}`);
  const gc = gcStore({ root });
  if (!gc.ok || gc.removed.length) log(`[unity] shared package cache: ${gc.ok ? `${gc.removed.length} old entry(ies) deleted` : gc.why}`);
  return r;
}

function isLinkQuiet(p) {
  try { return isLink(p); } catch (e) { note(`${p}: ${e.message}`); return true; }
}

/** Takes the link itself away (never recursive, so its target cannot be reached) and the entry's record of it. */
function unlinkCache(worktree, store) {
  const cache = packageCache(worktree);
  if (!isLink(cache)) return { ok: true, released: false, why: 'not linked' };
  const target = targetOf(cache);
  const packages = path.join(store, 'packages');
  const home = fs.existsSync(packages) ? fs.realpathSync(packages) : null;
  const inside = target && home && target.startsWith(home + path.sep);
  if (target && !inside) return { ok: false, released: false, why: `${cache} links outside the store (${target}): it is left alone` };
  fs.unlinkSync(cache);
  if (!target) return { ok: true, released: true, why: 'its target was already gone' };
  if (!fs.existsSync(target)) return { ok: false, released: true, why: `${target} is gone after its link was removed` };
  if (look(path.join(path.dirname(target), 'entry.json'))) recordUse(path.dirname(target), (l) => l.filter((x) => x !== cache));
  return { ok: true, released: true, why: 'the link is removed, the store entry stays' };
}

/** Before a work copy is deleted: remove its link into the store. { ok, released, why }. */
export function releaseLibrary({ root = null, worktree, store = root && defaultStore(root) } = {}) {
  if (!worktree || !store) return { ok: false, released: false, why: 'a work copy and a store (or the studio root) are needed' };
  const dir = path.resolve(worktree);
  try {
    if (!isLink(packageCache(dir))) return { ok: true, released: false, why: 'not linked' };
    return locked(path.resolve(store), () => unlinkCache(dir, path.resolve(store)));
  } catch (e) { return { ok: false, released: false, why: `${worktree}: ${e.message}` }; }
}

/** Why one store entry stays, or '' when it may go. An unreadable record or link counts as in use. */
function keepWhy(entry, maxAgeMs, now) {
  const meta = readJson(path.join(entry, 'entry.json'), null);
  if (!meta || !Array.isArray(meta.links)) return 'its record is unreadable: whether a copy links to it is unknown';
  const live = meta.links.filter((l) => {
    try { return leadsTo(l, path.join(entry, 'PackageCache')); } catch (e) { note(`${l}: ${e.message}`); return true; }
  });
  if (live.length) {
    writeJson(path.join(entry, 'entry.json'), { ...meta, links: live, usedAt: now });
    return `${live.length} work copy(ies) link to it`;
  }
  const age = now - Number(meta.usedAt);
  return age > maxAgeMs ? '' : `last used ${Math.max(0, Math.floor(age / DAY))} day(s) ago`;
}

/** Delete old store entries nothing links to. { ok, removed: [path], kept: [{ path, why }] }; dryRun only lists. */
export function gcStore({ root = null, store = root && defaultStore(root), cfg = null, engine = 'unity', now = Date.now(),
  dryRun = false } = {}) {
  const removed = []; const kept = [];
  if (!store) return { ok: false, why: 'no store', removed, kept };
  const maxAgeMs = { ...cacheConfig(root, engine), ...(cfg || {}) }.storeMaxAgeDays * DAY;
  if (!Number.isFinite(maxAgeMs)) return { ok: false, why: 'storeMaxAgeDays is not a number', removed, kept };
  if (!fs.existsSync(store)) return { ok: true, removed, kept };
  try {
    return locked(store, () => {
      for (const kind of ['packages', 'shaders']) {
        const dir = path.join(store, kind);
        for (const name of fs.existsSync(dir) ? fs.readdirSync(dir) : []) {
          const p = path.join(dir, name);
          // Under the lock nobody is copying, so a .tmp- folder is what a stopped run left.
          const why = /\.tmp-\d+$/.test(name) ? '' : keepWhy(p, maxAgeMs, now);
          if (why) { kept.push({ path: p, why }); continue; }
          if (!dryRun) removeEntry(p);
          removed.push(p);
        }
      }
      return { ok: true, removed, kept };
    });
  } catch (e) { return { ok: false, why: e.message, removed, kept }; }
}
