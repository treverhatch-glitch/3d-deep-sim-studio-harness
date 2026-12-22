/**
 * harness/fsafe.mjs — crash-safe studio state. Pure Node, no other studio modules.
 * writeAtomic(file, text)      readers see the old file or the new one: temp file in the same folder, renamed over
 * createExclusive(file, text)  make a file only if none exists, already holding all its text (hard link from a temp)
 * withFileLock(name, fn)       short cross-process lock (<dir>/<name>.mutex) around a synchronous read-modify-write;
 *                              a dead holder's lock is broken at once; after timeoutMs it throws (ELOCKBUSY)
 * appendLine(file, line)       append one line; a torn last line is closed first
 * moveAside(file, dest, raw)   rename a file away only if it still holds `raw`
 * sweepTempsDeep(roots)        remove temp files killed writers left;  onFsafeWarning(fn): send warnings to `fn`
 * Agents are killed at any moment, so no state file may be seen half-written. Windows: a rename over a file held open
 * can fail (EPERM/EBUSY/EACCES); writeAtomic retries (8 times), then writes in place; { strict: true } throws EATOMIC instead.
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { AsyncLocalStorage } from 'node:async_hooks';
import { fileURLToPath } from 'node:url';
import { num, relPosix } from './helpers.mjs';

const DEFAULT_LOCK_DIR = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', '.studio', 'locks');
const HOST = os.hostname();
let seq = 0;

/**
 * A recursive mkdir that loses a race with another process can throw EEXIST on Windows although the folder is there
 * (two agents launched in one pass both make .studio/...). This wraps a mkdir so that case is "done"; an EEXIST on
 * something that is not a folder, and every other error, is thrown as before.
 */
export function raceSafeMkdir(real, stat = fs.statSync) {
  const safe = function mkdirSync(p, o) {
    try { return real.call(fs, p, o); } catch (e) {
      if (e?.code === 'EEXIST' && o && (o === true || o.recursive)) { try { if (stat(p).isDirectory()) return undefined; } catch { /* the first error stands */ } }
      throw e;
    }
  };
  safe.raceSafe = true;
  return safe;
}
if (!fs.mkdirSync.raceSafe) fs.mkdirSync = raceSafeMkdir(fs.mkdirSync);

export const sleepMs = (ms) => { if (ms > 0) Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms); };

/** A temp name beside the target (same folder, so the rename never crosses a disk). Starts with a dot, ends .tmp. */
export const tempPath = (file) => path.join(path.dirname(file), `.${path.basename(file)}.${process.pid}-${Date.now().toString(36)}-${(seq++).toString(36)}.tmp`);
export const isTempName = (name) => /^\..+\.\d+-[0-9a-z]+-[0-9a-z]+\.tmp$/.test(name);

// fsync is cheap on Linux and macOS; on Windows FlushFileBuffers costs tens of ms, and the danger here is a killed
// process (which fsync doesn't help with), not a power cut. STUDIO_FSYNC=on|off overrides.
const fsyncOn = () => (process.env.STUDIO_FSYNC ? !/^(off|0|false|no)$/i.test(process.env.STUDIO_FSYNC) : process.platform !== 'win32');

function writeAll(fd, text) {
  const buf = Buffer.isBuffer(text) ? text : Buffer.from(String(text), 'utf8');
  let off = 0;
  while (off < buf.length) off += fs.writeSync(fd, buf, off, buf.length - off);
}

function writeTemp(tmp, text, { fsync = fsyncOn() } = {}) {
  const fd = fs.openSync(tmp, 'wx');
  try {
    writeAll(fd, text);
    if (fsync) try { fs.fsyncSync(fd); } catch { /* not every filesystem supports it */ }
  } finally {
    fs.closeSync(fd);
  }
}

const RETRY_CODES = new Set(['EPERM', 'EBUSY', 'EACCES']);
/** The waits between rename attempts: 10, 20, 40 ... ms, at most 250 each (8 tries, about 1 s). */
export const retryDelays = (n = 8) => Array.from({ length: Math.max(0, n) }, (_, i) => Math.min(250, 10 * 2 ** i));

/**
 * Rename `from` over `to`, retrying the errors Windows gives while another program has `to` open. Returns true when
 * renamed, false when it still failed after the retries (the caller falls back). Other errors throw.
 * `rename` and `retryable` are for tests.
 */
export function renameWithRetry(from, to, { rename = fs.renameSync, retryable = (code) => (process.platform === 'win32' ? RETRY_CODES.has(code) : code === 'EBUSY'), delays = retryDelays() } = {}) {
  for (let i = 0; ; i++) {
    try {
      rename(from, to);
      return true;
    } catch (err) {
      if (!retryable(err.code)) throw err;
      if (i >= delays.length) return false;
      sleepMs(delays[i]);
    }
  }
}

// A warning only on the console reaches nobody when the agent's output isn't read. Whoever imports the event log
// registers a sink (harness/lock.mjs: a `fsafe.warning` event); fsafe itself stays free of it.
let warnSink = null;
let warning = false;
export function onFsafeWarning(fn) { warnSink = typeof fn === 'function' ? fn : null; }
export function fsafeWarn(msg, info = {}) {
  try { console.warn(msg); } catch { /* no console */ }
  if (!warnSink || warning) return;
  warning = true; // a sink that itself warns doesn't loop
  try { warnSink(msg, info); } catch { /* the console line is there */ } finally { warning = false; }
}

/**
 * A writer holding a withFileLock checks, right before it replaces a file, that every lock it holds is still its own. A
 * lock broken from under it (its process looked gone, or it was paused past the limit) throws ELOCKLOST here instead of
 * overwriting what the new holder wrote. Unreadable for another reason: assumed still ours.
 */
export function assertLocksHeld() {
  for (const [file, token] of held) {
    let now;
    try { now = fs.readFileSync(file, 'utf8'); } catch (err) { if (err.code !== 'ENOENT') continue; now = null; }
    if (now !== token) throw lostError(file, token);
  }
}
function lostError(file, token) {
  let at = null;
  try { at = JSON.parse(token).at; } catch { /* ours is always JSON */ }
  const s = Number.isFinite(at) ? ` after ${Math.round((Date.now() - at) / 1000)} s` : '';
  return Object.assign(new Error(`This process lost the lock ${path.basename(file)}${s} (another agent took it over, judging this one gone or stuck), so it stopped before writing over that agent's change. Check the result, then run the command again.`), { code: 'ELOCKLOST', file });
}

/**
 * Replace `file` with `text` so no reader ever sees it half-written, and a writer killed mid-way leaves the old file
 * whole. Returns 'renamed', or 'direct' when Windows kept refusing the rename (strict: true throws EATOMIC instead).
 */
export function writeAtomic(file, text, { fsync, rename, retryable, delays, warn = fsafeWarn, strict = false } = {}) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const tmp = tempPath(file);
  try {
    writeTemp(tmp, text, fsync === undefined ? {} : { fsync });
    assertLocksHeld();
    if (renameWithRetry(tmp, file, { ...(rename ? { rename } : {}), ...(retryable ? { retryable } : {}), ...(delays ? { delays } : {}) })) return 'renamed';
    const msg = `[fsafe] couldn't replace ${path.basename(file)} atomically (another program has it open)`;
    if (strict) { warn(msg, { file, kind: 'eatomic' }); throw Object.assign(new Error(msg), { code: 'EATOMIC', file }); }
    // Still locked by another program after about a second: write in place rather than lose the update.
    warn(`${msg}; wrote it in place`, { file, kind: 'in-place' });
    fs.writeFileSync(file, text); return 'direct';
  } finally {
    try { fs.rmSync(tmp, { force: true }); } catch { /* removed on the next sweep */ }
  }
}

// Hard links: NTFS, ext4, APFS have them; FAT/exFAT and some network or synced folders don't. These codes mean "no
// hard links in this folder"; EPERM/EACCES don't (on Windows they are what a file another program holds open, or one
// deleted a moment ago and still "delete pending", gives).
const NO_LINK = new Set(['ENOTSUP', 'EOPNOTSUPP', 'ENOSYS', 'EXDEV', 'EINVAL', 'EMLINK']);
const noLinkDirs = new Set();
// EPERM/EACCES on Windows that outlast the retries, though an exclusive create then works: a folder without hard
// links (FAT). After this many, the folder skips links.
const NO_LINK_AFTER = 3;
const permFallbacks = new Map();
/** The errors that mean "busy right now, try again": Windows' sharing errors; elsewhere only EBUSY. */
export const busyCode = (code) => (process.platform === 'win32' ? RETRY_CODES.has(code) : code === 'EBUSY');

/**
 * Create `file` holding `text`, only if it doesn't exist yet. Returns true when created, false when it exists (or is
 * still held busy after the retries: the caller treats that as taken). The file never appears empty: the text goes to
 * a temp file first and is hard-linked into place (EEXIST like exclusive create); without hard links, one exclusive
 * write. `link`, `open`, `busy`, `delays` and `platform` are for tests.
 */
export function createExclusive(file, text, { link = fs.linkSync, open = fs.openSync, busy = busyCode, delays = retryDelays(), platform = process.platform } = {}) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const dir = path.resolve(path.dirname(file));
  let permDenied = false;
  if (!noLinkDirs.has(dir)) {
    const tmp = tempPath(file);
    writeTemp(tmp, text, { fsync: false });
    try {
      for (let i = 0; ; i++) {
        try {
          link(tmp, file);
          permFallbacks.delete(dir);
          return true;
        } catch (err) {
          if (err.code === 'EEXIST') return false;
          if (busy(err.code) && i < delays.length) { sleepMs(delays[i]); continue; }
          if (NO_LINK.has(err.code)) { noLinkDirs.add(dir); break; }
          // EPERM/EACCES: this one call falls back to an exclusive create; links stay on.
          if (err.code === 'EPERM' || err.code === 'EACCES') { permDenied = true; break; }
          if (busy(err.code)) return false;
          throw err;
        }
      }
    } finally {
      try { fs.rmSync(tmp, { force: true }); } catch { /* removed on the next sweep */ }
    }
  }
  let fd;
  for (let i = 0; ; i++) {
    try {
      fd = open(file, 'wx');
      break;
    } catch (err) {
      if (err.code === 'EEXIST') return false;
      if (busy(err.code)) {
        if (i < delays.length) { sleepMs(delays[i]); continue; }
        return false; // still held (delete pending, a scanner): taken for now
      }
      throw err;
    }
  }
  try {
    writeAll(fd, text);
  } finally {
    fs.closeSync(fd);
  }
  if (permDenied && platform === 'win32') {
    const n = (permFallbacks.get(dir) || 0) + 1;
    permFallbacks.set(dir, n);
    if (n >= NO_LINK_AFTER) noLinkDirs.add(dir);
  }
  return true;
}

/**
 * Move `file` to `dest` (rename, never delete), only if it still holds `raw` when moved. If another agent replaced
 * it meanwhile, the newer file is put back (exclusively, so nothing newer still is overwritten). Returns true when
 * moved. `dest` null: the moved file is removed (for our own stale lock files).
 */
export function moveAside(file, dest, raw) {
  const to = dest || `${file}.${process.pid}-${(seq++).toString(36)}.gone`;
  fs.mkdirSync(path.dirname(to), { recursive: true });
  try {
    fs.renameSync(file, to);
  } catch {
    return false; // gone already, or (Windows) held open: the caller tries again later
  }
  let now = null;
  try { now = fs.readFileSync(to, 'utf8'); } catch { /* unreadable: treat as changed */ }
  if (raw !== undefined && now !== raw) {
    try { fs.linkSync(to, file); fs.rmSync(to, { force: true }); } catch (err) {
      if (err.code !== 'EEXIST') { try { if (!fs.existsSync(file)) fs.renameSync(to, file); } catch { /* left where it is */ } }
    }
    return false;
  }
  if (!dest) try { fs.rmSync(to, { force: true }); } catch { /* removed on the next sweep */ }
  return true;
}

/**
 * A JSON file as a value, or `d` when it is missing or doesn't parse. The harness's one quiet reader. A UTF-8 byte-order
 * mark (a Windows editor's save) is skipped, so a file saved that way reads as what it says instead of as missing.
 */
export function readJson(f, d = null) {
  try { return JSON.parse(fs.readFileSync(f, 'utf8').replace(/^\uFEFF/, '')); } catch { return d; }
}

/**
 * Is a process with this number running? The harness's one cheap check: a number or a numeric string; a process we may not
 * signal (EPERM) counts as running. Who the process is: proc-identity.mjs.
 */
export function pidAlive(pid) {
  const n = typeof pid === 'string' && pid.trim() !== '' ? Number(pid) : pid;
  if (!Number.isInteger(n) || n <= 0) return false;
  try {
    process.kill(n, 0);
    return true;
  } catch (err) {
    return err.code === 'EPERM';
  }
}

const held = new Map(), inside = new AsyncLocalStorage();
/**
 * Run `fn` holding the lock `<dir>/<name>.mutex`. Others wait up to timeoutMs (15 s), then get ELOCKBUSY. A lock is
 * broken: at once if its holder is on this machine and gone; never on age if alive, only past liveMaxMs (10 min); on
 * another machine, past staleMs (STUDIO_STATE_LOCK_STALE_MS, 10 s); if unreadable, after 2 s. A holder whose lock was
 * broken throws ELOCKLOST. A call inside `fn` (after an await too) re-enters; a concurrent one in this process is refused.
 */
export function withFileLock(name, fn, { dir = DEFAULT_LOCK_DIR, timeoutMs = 15000, staleMs = num(process.env.STUDIO_STATE_LOCK_STALE_MS, 10000), liveMaxMs = 600000, what = name } = {}) {
  const key = path.resolve(path.join(dir, `${name}.mutex`));
  if (held.has(key) && inside.getStore()?.has(key)) return fn();
  if (held.has(key)) throw Object.assign(new Error(`${what} is being changed by another task in this process: nothing was changed, run it again.`), { code: 'ELOCKBUSY', holder: null });
  const token = acquire(key, { timeoutMs, staleMs, liveMaxMs, what });
  held.set(key, token);
  const release = () => {
    held.delete(key);
    for (let i = 0; i < 3; i++) {
      if (moveAside(key, null, token)) return false;
      let now; try { now = fs.readFileSync(key, 'utf8'); } catch (e) { if (e.code === 'ENOENT') return true; continue; }
      if (now !== token) return true; sleepMs(20);
    }
    return false;
  };
  let out; try { out = inside.run(new Set([...(inside.getStore() || []), key]), fn); } catch (e) { release(); throw e; }
  if (out && typeof out.then === 'function') {
    return out.then((v) => { if (release()) throw lostError(key, token); return v; }, (e) => { release(); throw e; });
  }
  if (release()) throw lostError(key, token);
  return out;
}

function acquire(file, { timeoutMs, staleMs, liveMaxMs, what }) {
  const deadline = Date.now() + timeoutMs;
  let wait = 2;
  let last = null;
  let age = 0;
  for (;;) {
    const token = JSON.stringify({ pid: process.pid, host: HOST, at: Date.now(), n: seq++ });
    if (createExclusive(file, token)) return token;
    let raw = null;
    let mtime = Date.now();
    let gone = false;
    try {
      raw = fs.readFileSync(file, 'utf8');
      mtime = fs.statSync(file).mtimeMs;
    } catch (err) {
      gone = err.code === 'ENOENT'; // released between our create and read: try again at once (within the deadline)
    }
    if (!gone) {
      let h = null;
      try { h = JSON.parse(raw); } catch { /* being written, or torn */ }
      if (!h || typeof h !== 'object') h = null;
      last = h;
      age = Math.max(0, Date.now() - (Number.isFinite(h?.at) ? h.at : mtime));
      const here = h && Number.isInteger(h.pid) && (!h.host || h.host === HOST);
      let breakIt;
      if (!h) breakIt = age > 2000;
      // Our own pid: a leftover of this process (its removal failed), as it holds nothing re-entrant here.
      else if (here) breakIt = h.pid === process.pid || !pidAlive(h.pid) || age > liveMaxMs;
      else breakIt = age > staleMs;
      if (breakIt && raw !== null && moveAside(file, null, raw)) continue;
    }
    if (Date.now() > deadline) {
      const by = last?.pid ? ` (held by process ${last.pid}${last.host && last.host !== HOST ? ` on ${last.host}` : ''} for ${Math.round(age / 1000)} s)` : '';
      throw Object.assign(new Error(`${what} is being changed by another agent${by}; waited ${Math.round(timeoutMs / 1000)} s. Nothing was changed: run the command again.`), { code: 'ELOCKBUSY', holder: last });
    }
    if (gone) continue;
    sleepMs(wait);
    wait = Math.min(50, wait * 2);
  }
}

/**
 * Append one line (a newline is added). If the file's last line was torn (a writer killed mid-line, so no newline
 * at the end), a newline goes first: the torn line stays unreadable on its own, and this one stays whole.
 */
export function appendLine(file, line) {
  const text = String(line).endsWith('\n') ? String(line) : `${line}\n`;
  const fd = fs.openSync(file, 'a+');
  try {
    const size = fs.fstatSync(fd).size;
    let lead = '';
    if (size > 0) {
      const b = Buffer.alloc(1);
      if (fs.readSync(fd, b, 0, 1, size - 1) === 1 && b[0] !== 0x0a) lead = '\n';
    }
    writeAll(fd, lead + text); // one write in append mode lands at the end, whole
  } finally {
    fs.closeSync(fd);
  }
}

/** Remove our own temp files older than maxAgeMs left in `dir` by a process killed mid-write. Returns the names. */
export function sweepTemps(dir, maxAgeMs = 60000) {
  const out = [];
  let names = [];
  try { names = fs.readdirSync(dir); } catch { return out; }
  for (const n of names) {
    if (!isTempName(n) && !/\.\d+-[0-9a-z]+\.gone$/.test(n)) continue;
    const f = path.join(dir, n);
    try {
      if (Date.now() - fs.statSync(f).mtimeMs < maxAgeMs) continue;
      fs.rmSync(f, { force: true });
      out.push(n);
    } catch { /* gone already */ }
  }
  return out;
}

const SKIP_DIRS = new Set(['node_modules', '.git', '.lanes']);
/**
 * The same sweep through whole folders (studio/ and .studio/ for the watcher): writeAtomic leaves a full-size
 * `.<name>.<pid>-<time>-<n>.tmp` beside its target when killed between writing and renaming. Only files with fsafe's own
 * temp names, older than maxAgeMs (a live write takes milliseconds), at most `depth` folders down. Returns what it
 * removed (or would, with dryRun) as posix paths from each root's parent folder (studio/.NEXT.md.<…>.tmp).
 */
export function sweepTempsDeep(roots, { maxAgeMs = 5 * 60000, depth = 4, dryRun = false } = {}) {
  const out = [];
  const now = Date.now();
  const walk = (root, dir, left) => {
    let entries = [];
    try { entries = fs.readdirSync(dir, { withFileTypes: true }); } catch { return; }
    for (const e of entries) {
      const f = path.join(dir, e.name);
      if (e.isDirectory()) {
        if (left > 0 && !SKIP_DIRS.has(e.name)) walk(root, f, left - 1);
        continue;
      }
      if (!e.isFile() || (!isTempName(e.name) && !/\.\d+-[0-9a-z]+\.gone$/.test(e.name))) continue;
      try {
        if (now - fs.statSync(f).mtimeMs < maxAgeMs) continue;
        if (!dryRun) fs.rmSync(f, { force: true });
        out.push(relPosix(path.dirname(root), f));
      } catch { /* gone already */ }
    }
  };
  for (const root of roots) walk(root, root, depth);
  return out;
}

/** Writes v as pretty JSON through writeAtomic, making the folder first. Throws as writeAtomic does. */
export function writeJson(file, v) { fs.mkdirSync(path.dirname(file), { recursive: true }); writeAtomic(file, `${JSON.stringify(v, null, 2)}\n`); }

/** As writeJson, and a write that fails is dropped (a status file that must not stop its caller). */
export function writeJsonQuiet(file, v) { try { writeJson(file, v); } catch { /* a status file is not worth a stop */ } }

/** A JSON file's top-level value when it is an object (a list counts), else {}. As readJson, for state files that are maps. */
export const readJsonObj = (f) => { const j = readJson(f, {}); return j && typeof j === 'object' ? j : {}; };
