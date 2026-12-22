#!/usr/bin/env node
/**
 * harness/lock.mjs — atomic claim/release locks so two agents never edit the same thing.
 *   node harness/lock.mjs claim   task:T-001        --owner cursor-win2 [--ttl 3600]
 *   node harness/lock.mjs claim   path:src/sim/     --owner codex-a      (a folder lock covers everything under it)
 *   node harness/lock.mjs release <key>             --owner <same owner>
 *   node harness/lock.mjs status  <key>
 *   node harness/lock.mjs list
 *   node harness/lock.mjs check-staged [--owner me]  (pre-commit: refuse staged files locked by someone else)
 * Owners must be unique per running agent: tool and role names that several agents share are refused. A by-hand claim
 * on a game's (source) root or a folder of over STUDIO_LOCK_MAX_FILES (50) tracked files needs --wide (STUDIO_CLAIM_WIDTH=on:
 * also any repo's top-level folder, any claim). In a lane copy another agent's lock only warns at commit. `file:` is an alias of `path:`. Paths compare case-insensitively.
 */

import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { REPO_ROOT, STUDIO_STATE_DIR, emitEvent } from './event.mjs';
import { recordAlive } from './proc-identity.mjs';
import { createExclusive, moveAside, onFsafeWarning, readJson, sweepTemps, withFileLock, writeAtomic } from './fsafe.mjs';
import { watchCommand } from './workaround.mjs';
import { inNoteDir } from './reviewer-scope.mjs';
import { actorOf, outsideSigners } from './permission.mjs';
import { sha1Hex, realOrResolved as real, claimWidthOn } from './helpers.mjs';

// fsafe's warnings (a state file written in place because another program held it open) are logged as events too.
// Every command that changes studio state loads this.
onFsafeWarning((msg, info) => emitEvent({ type: 'fsafe.warning', agent: process.env.STUDIO_LOCK_OWNER || 'harness', status: 'warn', target: info?.file ? path.relative(REPO_ROOT, info.file).replace(/\\/g, '/') : null, msg: String(msg).replace(/^\[fsafe\]\s*/, '') }));

const LOCK_DIR = path.join(REPO_ROOT, '.studio', 'locks');
/** Unreadable lock files are moved here (renamed, never deleted) once they are this old. */
export const BROKEN_DIR = path.join(LOCK_DIR, 'broken');
export const brokenGraceMs = () => {
  const v = Number(process.env.STUDIO_BROKEN_LOCK_GRACE_SEC);
  return (process.env.STUDIO_BROKEN_LOCK_GRACE_SEC !== undefined && process.env.STUDIO_BROKEN_LOCK_GRACE_SEC !== '' && Number.isFinite(v) ? v : 10) * 1000;
};
export const SHARED_OWNERS = new Set([
  '', 'unknown', 'agent', 'default', 'ai', 'bot', 'me', 'user', 'human',
  'cursor', 'claude', 'codex', 'gemini', 'grok', 'copilot', 'aider', 'windsurf', 'cline',
  'producer', 'builder', 'qa', 'qa-playtester', 'playtester', 'reviewer', 'designer', 'designer-calibrator', 'balancer',
]);

/** task:T-001 stays as is; path:/file: keys become path:<repo-relative posix path> (case kept as typed). */
export function normalizeKey(key) {
  const raw = String(key || '').trim();
  const m = /^(path|file):(.*)$/.exec(raw);
  if (!m) return raw;
  let p = m[2].replace(/\\/g, '/').replace(/^\.\//, '').replace(/\/+$/, '');
  if (path.isAbsolute(p)) p = path.relative(REPO_ROOT, p).replace(/\\/g, '/');
  return `path:${p}`;
}

/** A path as compared between claims: lower case (Windows and macOS folders ignore case). */
export const foldPath = (p) => String(p || '').toLowerCase();

function lockPath(key) {
  const n = normalizeKey(key);
  const k = n.startsWith('path:') ? `path:${foldPath(n.slice(5))}` : n;
  const name = (x) => path.join(LOCK_DIR, `${x.replace(/[^a-zA-Z0-9._-]/g, '_').slice(0, 60)}.${sha1Hex(x, 10)}.lock`);
  return k !== n && !fs.existsSync(name(k)) && fs.existsSync(name(n)) ? name(n) : name(k);
}

function assertOwner(owner) {
  const value = String(owner || '').trim();
  if (SHARED_OWNERS.has(value.toLowerCase())) {
    return { ok: false, reason: 'owner-required', message: `Pass a unique --owner (e.g. cursor-win2, claude-a). "${value}" is shared by many agents.` };
  }
  return { ok: true, owner: value };
}

/**
 * What a lock file holds: { lock, raw } (a claim), { expired, raw }, { broken, raw, ageMs } (empty, torn, or not a
 * claim), or { missing }. Never throws.
 */
function inspectLock(file) {
  let raw;
  try {
    raw = fs.readFileSync(file, 'utf8');
  } catch (err) {
    if (err.code === 'ENOENT') return { missing: true };
    return { broken: true, raw: null, ageMs: ageOf(file) };
  }
  let lock = null;
  try { lock = JSON.parse(raw); } catch { /* empty or half-written */ }
  if (!lock || typeof lock !== 'object' || typeof lock.key !== 'string') return { broken: true, raw, ageMs: ageOf(file), parsed: lock };
  if (lock.expiresAt && Date.parse(lock.expiresAt) < Date.now()) return { expired: true, raw, lock };
  return { lock, raw };
}
// Never negative: a file's mtime can be a fraction of a millisecond ahead of Date.now(), which made a grace of 0 skip a file.
function ageOf(file) {
  try { return Math.max(0, Date.now() - fs.statSync(file).mtimeMs); } catch { return 0; }
}

function readLock(file) {
  const seen = inspectLock(file);
  // An expired claim is removed, but only if it is still the one we read (another agent may have just re-claimed it).
  if (seen.expired) moveAside(file, null, seen.raw);
  return seen.lock && !seen.expired ? seen.lock : null;
}

/** Moves an unreadable lock file to .studio/locks/broken/<name>.<time> (kept, never deleted), only if it still holds what was read. Returns the new path, or null. */
function setAside(file, raw, why) {
  const dest = path.join(BROKEN_DIR, `${path.basename(file)}.${new Date().toISOString().replace(/[-:]/g, '').replace('.', '')}`);
  if (!moveAside(file, dest, raw === null ? undefined : raw)) return null;
  try {
    emitEvent({ type: 'lock.broken', agent: 'locks', status: 'warn', msg: `Set aside an unreadable lock file (${why}): .studio/locks/${path.basename(file)} → .studio/locks/broken/${path.basename(dest)}` });
  } catch { /* the move is what matters */ }
  return dest;
}

/**
 * The watcher's sweep. Lock files that can't be read as JSON and are older than the grace (STUDIO_BROKEN_LOCK_GRACE_SEC,
 * 10) go to .studio/locks/broken/; temp files a killed writer left are removed. Lock files that parse but aren't claims
 * (the land lock's) are left alone. Returns the names set aside.
 */
export function sweepBrokenLocks({ graceMs = brokenGraceMs(), dryRun = false } = {}) {
  const out = [];
  if (!fs.existsSync(LOCK_DIR)) return out;
  for (const f of fs.readdirSync(LOCK_DIR).filter((x) => x.endsWith('.lock'))) {
    const file = path.join(LOCK_DIR, f);
    let raw;
    try { raw = fs.readFileSync(file, 'utf8'); } catch { continue; }
    let ok = true;
    try { ok = Boolean(JSON.parse(raw)) && typeof JSON.parse(raw) === 'object'; } catch { ok = false; }
    if (ok || (graceMs > 0 && ageOf(file) < graceMs)) continue;
    if (dryRun || setAside(file, raw, raw.trim() ? 'half-written' : 'empty')) out.push(f);
  }
  if (!dryRun) sweepTemps(LOCK_DIR);
  return out;
}

/**
 * A short studio-wide mutex around "check for overlapping folder locks, then write": two agents claiming a folder and a
 * file inside it at once could both pass the check. It is harness/fsafe.mjs's lock (a dead holder's is broken at once, a stale one after 10 s).
 */
function withMutex(fn) {
  try {
    return withFileLock('claims', fn, { dir: LOCK_DIR, timeoutMs: 5000, what: 'Another agent claiming a folder' });
  } catch (err) {
    if (err.code !== 'ELOCKBUSY') throw err;
    return { ok: false, reason: 'busy', message: 'Another agent is claiming right now; try again.' };
  }
}

/** Top-level folders: claiming one blocks every other agent, so it needs a stated reason. */
export const WIDE_PATHS = new Set(['', 'studio', 'qa', 'cartridges', 'src', 'game', 'harness', 'scripts', 'docs', 'tools', 'assets', 'public']);

/**
 * The repos a claim can name: this checkout and each engine's own repo (studio/game.json engines.<x>.gateWorktree|folder|cwd,
 * engine/<game>/engine.json folder). Paths are compared by their native real path: git names a repo by its long name, and a
 * Windows short name (RUNNER~1) for the same folder would otherwise not match it.
 */
function claimRepos(cwd) {
  const at = [];
  for (const e of Object.values(readJson(path.join(cwd, 'studio', 'game.json'), {})?.engines || {})) at.push(e?.gateWorktree, e?.folder, e?.cwd);
  try { for (const g of fs.readdirSync(path.join(cwd, 'engine'))) at.push(readJson(path.join(cwd, 'engine', g, 'engine.json'))?.folder); } catch { /* no engine tracks */ }
  const tops = new Set([real(cwd)]);
  for (const c of at) { const top = typeof c === 'string' && c.trim() ? gitLines(['rev-parse', '--show-toplevel'], path.resolve(cwd, c))?.[0] : null; if (top) tops.add(real(top)); }
  return [...tops];
}

/**
 * STUDIO_CLAIM_WIDTH=on: why a path is too wide to claim without --wide, or null. A top-level folder of a repo the studio
 * works in (read from the repo's own tree, not a list) or a folder of over STUDIO_LOCK_MAX_FILES (50) tracked files.
 * { why, child } (child: its largest sub-folder or file, for the hint). The path is resolved first: ./, \\, .., case and a slash at the end change nothing.
 */
export function wideWhy(rel, { cwd = REPO_ROOT, env = process.env } = {}) {
  if (!claimWidthOn(env)) return null;
  const abs = real(path.resolve(cwd, String(rel || '').replace(/\\/g, '/')));
  const max = Number(env.STUDIO_LOCK_MAX_FILES ?? 50);
  for (const repo of claimRepos(cwd)) {
    const inside = path.relative(repo, abs).replace(/\\/g, '/');
    if (inside === '..' || inside.startsWith('../') || path.isAbsolute(inside)) continue;
    const name = path.basename(repo);
    if (!inside) return { why: `is the whole ${name} repository`, child: null };
    const files = (gitLines(['ls-files', '--', `:(icase,literal)${inside}/`], repo) || []).map((f) => f.slice(inside.length + 1).split('/')[0]);
    const sizes = new Map();
    for (const c of files) sizes.set(c, (sizes.get(c) || 0) + 1);
    const child = [...sizes].sort((a, b) => b[1] - a[1])[0]?.[0] || null;
    const top = !inside.includes('/') && ((repo === real(cwd) && WIDE_PATHS.has(inside.toLowerCase())) || (gitLines(['ls-tree', '-d', '--name-only', 'HEAD'], repo) || []).some((n) => n.toLowerCase() === inside.toLowerCase()));
    if (top) return { why: `is a whole top-level folder of ${name}`, child };
    if (max > 0 && files.length > max) return { why: `holds ${files.length} tracked files (more than STUDIO_LOCK_MAX_FILES, ${max})`, child };
  }
  return null;
}

/**
 * A folder too broad to claim by hand without --wide: a game's root or source root (game|web|engine/<name>, .../<name>/src),
 * or one with more than STUDIO_LOCK_MAX_FILES (50) tracked files. Returns why, or null. A file is never too broad.
 * (The launcher's lane claims are not checked here.)
 */
export function tooBroad(rel, { cwd = REPO_ROOT, env = process.env } = {}) {
  const at = String(rel || '').replace(/\\/g, '/').replace(/\/+$/, '');
  if (!at) return null;
  const wide = wideWhy(at, { cwd, env });
  if (wide) return `${at} ${wide.why}`;
  if (/^(game|web|engine)\/[^/]+(\/src)?$/i.test(at)) return `${at} is a game's ${/\/src$/i.test(at) ? 'source root' : 'folder'}`;
  const max = Number(env.STUDIO_LOCK_MAX_FILES ?? 50);
  if (!(max > 0)) return null;
  let full = null;
  try { full = fs.statSync(path.join(cwd, at)); } catch { return null; }
  if (!full.isDirectory()) return null;
  const n = (gitLines(['ls-files', '--', `${at}/`], cwd) || []).length;
  return n > max ? `${at} holds ${n} tracked files (more than STUDIO_LOCK_MAX_FILES, ${max})` : null;
}

export function claim(key, owner, ttlSec = 3600, { wide = null, byHand = false, kept = null } = {}) {
  const check = assertOwner(owner);
  if (!check.ok) return check;
  const k = normalizeKey(key);
  if (k.startsWith('path:') && WIDE_PATHS.has(k.slice(5).replace(/\/+$/, '')) && !wide) {
    const at = k.slice(5).replace(/\/+$/, '');
    return { ok: false, reason: 'too-wide', message: `path:${at} is a whole top-level folder and would block every other agent. Claim the narrowest folder or file you will edit (for example path:${at || '<folder>'}/<subfolder or file>), or pass --wide "<why you need all of it>".` };
  }
  const tooWide = k.startsWith('path:') && !wide ? wideWhy(k.slice(5)) : null;
  const mine = tooWide && listLocks().some((l) => l.key === k && l.owner === check.owner);
  if (tooWide && !mine) {
    const at = k.slice(5);
    return { ok: false, reason: 'too-wide', message: `path:${at} ${tooWide.why} and would block every other agent. Claim the narrowest folder or file you will edit (for example path:${at}/${tooWide.child || '<subfolder or file>'}), or pass --wide "<why you need all of it>".` };
  }
  // A note folder (studio/reviews: one file per review) is never claimed whole, or every other reviewer and commit waits.
  // Claim the one file you write.
  if (byHand && k.startsWith('path:') && !wide && inNoteDir(k.slice(5))?.isDir) {
    const at = k.slice(5).replace(/\/+$/, '');
    return { ok: false, reason: 'too-wide', message: `path:${at} holds one file per note (each review is its own file), so nobody claims the whole folder: a folder lock held every other reviewer and every commit that carried a note. Claim only the file you write (path:${at}/<date>-<ID>-<you>.md), or write it without a claim.` };
  }
  if (byHand && k.startsWith('path:') && !wide && !mine) {
    const why = tooBroad(k.slice(5));
    if (why) return { ok: false, reason: 'too-wide', message: `path:${k.slice(5)} is too broad to claim: ${why}. Claim the files your task changes (path:<file>, one claim each), or the narrowest folder, or pass --wide "<why you need all of it>". A file many tasks share (the sim's main file) needs no claim in a lane copy: overlapping edits are caught when the lane lands.` };
  }
  return k.startsWith('path:') ? withMutex(() => claimUnlocked(k, check.owner, ttlSec)) : claimUnlocked(k, check.owner, ttlSec, false, kept);
}

// 2.86: kept: who made the claim again in the owner's name (busy.mjs keepClaim), recorded on the lock as kept: { by, at }.
function claimUnlocked(k, owner, ttlSec, again = false, kept = null) {
  const check = { ok: true, owner };
  if (k.startsWith('path:')) {
    // A folder lock covers its files, and a file lock blocks locking its folder: refuse overlaps, compared without regard
    // to case (on Windows game/Branding and game/branding are one folder).
    const at = foldPath(k.slice(5));
    let took = null;
    const overlap = listLocks().find((l) => {
      if (!l.key.startsWith('path:') || l.owner === check.owner) return false;
      const other = foldPath(l.key.slice(5));
      return (other === '' || at === '' || at === other || at.startsWith(`${other}/`) || other.startsWith(`${at}/`)) && !(takeOver(l, owner) && (took = l.owner));
    });
    if (overlap) return { ok: false, reason: 'claimed', lock: overlap };
    if (took) { const r = claimUnlocked(k, owner, ttlSec, again); return r.ok ? { ...r, message: `took over an expired lock of ${took} (no live session)` } : r; }
  }
  const file = lockPath(k);
  const now = Date.now();
  const payload = { key: k, owner: check.owner, claimedAt: new Date(now).toISOString(), expiresAt: new Date(now + ttlSec * 1000).toISOString(), holder: holderOf(), ...(kept ? { kept: { by: String(kept), at: new Date(now).toISOString() } } : {}) };
  // The lock file appears already holding its payload (never empty, even if this process is killed).
  if (createExclusive(file, JSON.stringify(payload, null, 2))) return { ok: true, lock: payload };
  const seen = inspectLock(file);
  if (seen.lock && !seen.expired) {
    if (seen.lock.owner === check.owner) return { ok: true, lock: seen.lock, reused: true };
    if (!again && takeOver(seen.lock, owner, file, seen.raw)) { const r = claimUnlocked(k, owner, ttlSec, true, kept); return r.ok ? { ...r, message: `took over an expired lock of ${seen.lock.owner} (no live session)` } : r; }
    return { ok: false, reason: 'claimed', lock: seen.lock };
  }
  // An unreadable lock file (an agent killed between creating and writing it) must not recurse forever. Young: someone is
  // writing it right now. Old: set it aside and claim once more. Never more than one retry.
  if (seen.broken) {
    if (brokenGraceMs() > 0 && seen.ageMs < brokenGraceMs()) return { ok: false, reason: 'claimed', writing: true, lock: null, message: `${k} is claimed (lock being written): its lock file is still being written. Pick another task, or try again in a few seconds.` };
    setAside(file, seen.raw, seen.raw === null ? 'unreadable' : seen.raw.trim() ? 'half-written' : 'empty');
  } else if (seen.expired) moveAside(file, null, seen.raw);
  if (again) return { ok: false, reason: 'busy', lock: null, message: `${k} is changing hands right now; try again in a moment.` };
  return claimUnlocked(k, owner, ttlSec, true, kept);
}

/**
 * A path or task lock whose owner's launched session is over (holderGone: its record says ended, or its process is gone)
 * counts as expired for a taker. An owner with no session record (a person, the orchestrator) is never taken over this
 * way. Moves the lock aside; true when it did.
 */
function takeOver(lock, taker, file = lockPath(lock.key), raw = undefined) {
  if (!/^(path|task):/.test(lock.key) || holderGone(lock) !== true) return false;
  if (raw === undefined) { const seen = inspectLock(file); if (!seen.lock || seen.lock.owner !== lock.owner) return false; raw = seen.raw; }
  if (!moveAside(file, null, raw)) return false;
  emitEvent({ type: 'lock.taken_over', agent: taker, status: 'warn', target: lock.key, msg: `took over an expired lock of ${lock.owner} (no live session)`, meta: { owner: lock.owner, claimedAt: lock.claimedAt || null } });
  return true;
}

export function release(key, owner, { caller = null } = {}) {
  const check = assertOwner(owner);
  if (!check.ok) return check;
  let file = lockPath(key);
  let existing = fs.existsSync(file) ? readLock(file) : null;
  // A folder claimed as game/Branding can be released as game/branding (the owner's own claim).
  if (!existing && normalizeKey(key).startsWith('path:')) {
    const want = foldPath(normalizeKey(key).slice(5));
    const mine = listLocks().find((l) => l.owner === check.owner && l.key.startsWith('path:') && foldPath(l.key.slice(5)) === want);
    if (mine) { file = lockPath(mine.key); existing = readLock(file); }
  }
  if (!existing) return { ok: true, released: false };
  if (existing.owner !== check.owner) return { ok: false, reason: 'not-owner', lock: existing, message: `${existing.key} is held by ${existing.owner}, not ${check.owner}: only ${existing.owner} releases it` };
  // `lock release` from the command line is bound to the holder, not only to the name it was given.
  if (caller) {
    const refused = releaseRefused(existing, check.owner, caller);
    if (refused) return refused;
  }
  fs.rmSync(file, { force: true });
  return { ok: true, released: true };
}

/**
 * Who is claiming, recorded on the lock: { lane: the lane copy it was claimed from (null: the main checkout), as:
 * STUDIO_LOCK_OWNER then }. The launcher's session record (.studio/agents/<owner>.json: pid and start identity,
 * harness/proc-identity.mjs) says whether the owner's session still runs.
 */
export function holderOf({ root = REPO_ROOT, env = process.env } = {}) {
  return { lane: laneCopyName(root), as: String(env.STUDIO_LOCK_OWNER || '').trim() || null };
}

/** true: the owner's launched session is over (the record says ended, or its process is gone); false: it runs; null: no record says. */
export function holderGone(lock) {
  let s = null;
  try { s = JSON.parse(fs.readFileSync(path.join(STUDIO_STATE_DIR, 'agents', `${lock.owner}.json`), 'utf8')); } catch { return null; }
  if (!s || typeof s !== 'object') return null;
  // A claim made after that session ended is someone else's under the same name: nothing says it is over. 2.86: unless the
  // harness made it again in the owner's name (lock.kept, busy.mjs keepClaim): then it is still the ended session's.
  if (s.status !== 'running') return s.endedAt && Date.parse(lock.claimedAt || '') > Date.parse(s.endedAt) && !lock.kept ? null : true;
  return !recordAlive(s);
}

/**
 * The refusal for a release by someone who isn't the holder, or null. The caller ({ lane, as }: holderOf() of the
 * releasing process) is another agent when STUDIO_LOCK_OWNER names someone else, or when it runs in another agent's
 * lane copy (.lanes/<name>) than the one the lock was claimed from. Allowed anyway when the holder's session is over
 * (the watcher's rule for dead holders, harness/agent.mjs releaseDeadLocks).
 */
export function releaseRefused(lock, owner, caller) {
  const me = caller?.as || null;
  const lane = caller?.lane || null;
  const other = (me && me !== lock.owner) || (lane && lane !== lock.owner && lane !== (lock.holder?.lane || null));
  if (!other) return null;
  const gone = holderGone(lock);
  if (gone === true) return null;
  const where = lock.holder?.lane ? ` in lane copy ${lock.holder.lane}` : lock.holder ? ' in the main checkout' : '';
  const you = [me ? `STUDIO_LOCK_OWNER=${me}` : '', lane ? `lane copy ${lane}` : ''].filter(Boolean).join(', ');
  return { ok: false, reason: 'not-holder', lock, message: `${lock.key} is held by ${lock.owner} (claimed ${lock.claimedAt || '?'}${where}${gone === false ? '; its session is running' : ''}), and this release comes from someone else (${you}). Only ${lock.owner} releases it; it is freed when ${lock.owner}'s session ends. Need it? Ask ${lock.owner} or the Producer, or pick another task.` };
}

/**
 * Drops every lock an agent holds whose process is gone. `isDead(owner)` decides (the launcher's session records); owners
 * it doesn't know (a person, a CLI user) are never touched. Returns the keys freed.
 */
export function releaseDeadOwners(isDead) {
  const freed = [];
  for (const l of listLocks()) {
    if (!isDead(l.owner, l)) continue;
    fs.rmSync(lockPath(l.key), { force: true });
    freed.push(`${l.key} (${l.owner})`);
  }
  return freed;
}

/**
 * Extends every claim an owner holds to at least `ttlSec` from now. The launcher calls it on each heartbeat, so a long
 * task never loses its claim while the agent is alive.
 */
export function renewOwner(owner, ttlSec = 3600) {
  if (!owner || !fs.existsSync(LOCK_DIR)) return 0;
  const until = Date.now() + ttlSec * 1000;
  let n = 0;
  for (const f of fs.readdirSync(LOCK_DIR).filter((x) => x.endsWith('.lock'))) {
    const file = path.join(LOCK_DIR, f);
    const seen = inspectLock(file);
    const lock = seen.lock && !seen.expired ? seen.lock : null;
    if (!lock || lock.owner !== owner || Date.parse(lock.expiresAt) >= until - 60000) continue;
    try {
      // Renewed by replacing the file whole: a reader polling during an in-place rewrite saw "unlocked". Skipped if released meanwhile.
      if (fs.readFileSync(file, 'utf8') !== seen.raw) continue;
      writeAtomic(file, JSON.stringify({ ...lock, expiresAt: new Date(until).toISOString(), renewedAt: new Date().toISOString() }, null, 2), { fsync: false });
      n += 1;
    } catch {}
  }
  return n;
}

export function status(key) {
  const file = lockPath(key);
  const lock = fs.existsSync(file) ? readLock(file) : null;
  return lock ? { locked: true, lock } : { locked: false };
}

export function listLocks() {
  if (!fs.existsSync(LOCK_DIR)) return [];
  return fs
    .readdirSync(LOCK_DIR)
    .filter((f) => f.endsWith('.lock'))
    .map((f) => readLock(path.join(LOCK_DIR, f)))
    // Only claims: the land lock's files share the folder and the .lock ending, but have no key.
    .filter((l) => l && typeof l.key === 'string' && typeof l.owner === 'string');
}

/** The path lock that covers a repo-relative file (the file itself or any parent folder), if any. Case-blind. */
export function coveringLock(relFile, locks = listLocks()) {
  const p = foldPath(normalizeKey(`path:${relFile}`).slice(5));
  return locks
    .filter((l) => l.key.startsWith('path:'))
    .map((l) => ({ lock: l, at: foldPath(l.key.slice(5)) }))
    .filter(({ at }) => at === '' || p === at || p.startsWith(`${at}/`))
    .sort((a, b) => b.at.length - a.at.length)[0]?.lock || null;
}

const gitLines = (args, cwd) => {
  try { return execFileSync('git', args, { windowsHide: true, cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'], maxBuffer: 64 * 1024 * 1024 }).split('\n').filter(Boolean); } catch { return null; }
};

/**
 * The files a commit being made changes, as the lock gate judges them. For a merge commit (MERGE_HEAD set) only the files
 * the result doesn't simply take from the branch merged in: the lane's own diff and its conflict resolutions, so
 * `git merge main` in a lane isn't refused over main's locked files. { files, merge } (merge: heads merged, or 0).
 */
export function stagedForLocks(cwd = REPO_ROOT) {
  const staged = execFileSync('git', ['diff', '--cached', '--name-only', '--diff-filter=ACMRD'], { windowsHide: true, cwd, encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 }).split('\n').filter(Boolean);
  let heads = [];
  const mh = gitLines(['rev-parse', '--git-path', 'MERGE_HEAD'], cwd)?.[0];
  try { if (mh) heads = fs.readFileSync(path.resolve(cwd, mh), 'utf8').split(/\r?\n/).map((x) => x.trim()).filter((x) => /^[0-9a-f]{7,64}$/i.test(x)); } catch { /* not merging */ }
  if (!heads.length) return { files: staged, merge: 0 };
  let files = staged;
  for (const h of heads) {
    const differs = gitLines(['diff', '--cached', '--name-only', '--no-renames', h], cwd);
    if (!differs) return { files: staged, merge: heads.length }; // can't tell: judge every staged file, as before
    const set = new Set(differs);
    files = files.filter((f) => set.has(f));
  }
  return { files, merge: heads.length };
}

/** The lane copy this checkout is (<main>/.lanes/<name>), or null for the main checkout. */
export function laneCopyName(root = REPO_ROOT) {
  const m = String(root).replace(/\\/g, '/').match(/\/\.lanes\/([^/]+)\/?$/);
  return m ? m[1] : null;
}

/**
 * The task a commit is for, for the commit-msg hook's Studio-Task trailer (one task, not every task the agent holds).
 * In order: the lane's own task (.studio/lane-branches.json, or the session record .studio/agents/<lane>.json); the
 * subject's leading task id ("T-093: ...") when the agent holds it; the agent's only task lock; none, with a note.
 * Returns { tasks: [ids], from: 'lane'|'subject'|'only-lock'|null, note }.
 */
export function commitTasks({ owner = process.env.STUDIO_LOCK_OWNER || '', subject = '', root = REPO_ROOT, locks = null } = {}) {
  const held = owner ? (locks || listLocks()).filter((l) => l.owner === owner && l.key.startsWith('task:')).map((l) => l.key.slice(5)) : [];
  const lane = laneCopyName(root);
  if (lane) {
    let branch = '';
    try { branch = execFileSync('git', ['symbolic-ref', '-q', '--short', 'HEAD'], { windowsHide: true, cwd: root, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim(); } catch {}
    const found = new Set();
    if (branch) {
      const b = readJson(path.join(REPO_ROOT, '.studio', 'lane-branches.json')) || {};
      for (const [k, v] of Object.entries(b)) if (!k.includes(':') && v === branch) found.add(k);
      const s = readJson(path.join(REPO_ROOT, '.studio', 'agents', `${lane}.json`));
      if (s?.task && s.copy?.branch === branch) found.add(String(s.task));
    }
    if (found.size === 1) return { tasks: [...found], from: 'lane', note: null };
  }
  const lead = String(subject || '').match(/^\s*\[?([A-Z]+-\d+)\b/);
  if (lead && held.includes(lead[1])) return { tasks: [lead[1]], from: 'subject', note: null };
  if (held.length === 1) return { tasks: held, from: 'only-lock', note: null };
  if (!held.length) return { tasks: [], from: null, note: null };
  return { tasks: [], from: null, note: `no Studio-Task trailer: ${owner} holds ${held.length} tasks (${held.join(', ')}) and nothing says which this commit is for. Start the subject with its id ("${held[0]}: …"), or add the trailer yourself (git commit -m "…" -m "Studio-Task: ${held[0]}").` };
}

/**
 * For pre-commit: staged files locked by another owner fail; STUDIO_LOCK_STRICT=1 also requires your own lock.
 * In a lane copy (.lanes/<name>, its own working copy) another agent's path lock is a warning, not a refusal: the two
 * can't collide here, and overlapping edits are caught when the lane lands (task done rebases and stops on a conflict).
 * Only a lock held in this lane's own name still refuses. The main checkout is judged strictly.
 */
export function checkStaged(owner, { strict = process.env.STUDIO_LOCK_STRICT === '1', files, lane = laneCopyName(), env = process.env } = {}) {
  const picked = files ? { files, merge: 0 } : stagedForLocks();
  const staged = picked.files;
  const locks = listLocks();
  const problems = [];
  const warnings = [];
  for (const file of staged) {
    const lock = coveringLock(file, locks);
    if (lock && lock.owner !== owner) {
      const line = `${file} is locked by ${lock.owner} (${lock.key}, until ${lock.expiresAt})`;
      // A file in a note folder (studio/reviews, STUDIO_LOCK_NOTE_DIRS) is its own note: another owner's lock there is a
      // note, not a refusal.
      if (inNoteDir(file, env)) warnings.push(`${line}: a note folder (one file per note), so the commit goes ahead`);
      else if (lane && lock.owner !== lane) warnings.push(`${line}: this is lane copy ${lane}, so it is checked when the lane lands`);
      else problems.push(line);
    } else if (!lock && strict) problems.push(`${file} has no lock. Run: node harness/lock.mjs claim path:${file} --owner ${owner || '<you>'}`);
  }
  return { ok: problems.length === 0, checked: staged.length, problems, warnings, ...(picked.merge ? { merge: picked.merge } : {}) };
}

if (process.argv[1] && path.resolve(process.argv[1]) === path.resolve(fileURLToPath(import.meta.url))) {
  const [cmd, maybeKey, ...rest] = process.argv.slice(2);
  const all = process.argv.slice(2);
  const flag = (name) => (all.includes(name) ? all[all.indexOf(name) + 1] : undefined);
  const owner = flag('--owner') || process.env.STUDIO_LOCK_OWNER || '';
  // --force and a refused claim re-run again and again are detected workarounds (harness/workaround.mjs).
  if (cmd !== 'check-staged') { try { watchCommand('lock', all, { agent: owner || null }); } catch { /* evidence only */ } }
  const out = (res, ok = res.ok) => {
    console.log(JSON.stringify(res, null, 2));
    process.exit(ok ? 0 : 1);
  };
  if (cmd === 'list') out({ ok: true, locks: listLocks() });
  if (cmd === 'check-staged') {
    const res = checkStaged(owner);
    for (const w of res.warnings || []) console.error(`[locks] note: ${w}`);
    if (!res.ok) {
      console.error('[locks] FAIL');
      for (const p of res.problems) console.error(`  x ${p}`);
      process.exit(1);
    }
    console.log(`[locks] PASS ${res.checked} staged file(s)${res.merge ? ' (a merge: only files it doesn\'t take as they are from the branch merged in)' : ''}`);
    process.exit(0);
  }
  if (!cmd || !maybeKey || maybeKey.startsWith('--')) {
    console.log('Usage: node harness/lock.mjs claim|release|status <key> --owner <unique-name> | list | check-staged');
    process.exit(1);
  }
  if (cmd === 'claim') out(claim(maybeKey, owner, Number(flag('--ttl') || 3600), { wide: flag('--wide') || null, byHand: true }));
  if (cmd === 'release') {
    // `--owner X` naming someone else acts for X when the caller is a person (no STUDIO_LOCK_OWNER), a Producer/Director
    // session or an outside agent the owner named (the owner proxy, beta mode, STUDIO_OUTSIDE_SIGNERS); anyone else (a
    // worker, an agent naming itself) is refused naming that rule: naming the holder is not enough.
    const actor = actorOf({ root: REPO_ROOT });
    const named = Boolean(flag('--owner')) && flag('--owner') !== actor.name;
    // Also the owner's stand-ins by the studio's own grants (the owner proxy, an agent beta mode names): the crew's
    // orchestrator is the proxy, not an outside signer.
    let standIn = false;
    if (named && actor.tier === 'outside' && actor.name) { try { standIn = (await import('./owner-proxy.mjs')).proxyShell({ from: REPO_ROOT }).ok || (await import('./beta-mode.mjs')).betaActor({ from: REPO_ROOT, kind: 'hold' }).ok; } catch { standIn = false; } }
    const may = named && (actor.tier === 'decider' || (actor.tier === 'outside' && (!actor.name || standIn || outsideSigners(REPO_ROOT).includes(actor.name))));
    const res = release(maybeKey, owner, { caller: may ? null : named ? { ...holderOf(), as: actor.name || `a ${actor.role || 'worker'} session` } : holderOf() });
    if (named && !may && !res.ok && res.reason === 'not-holder') res.message = `lock release --owner ${owner}: only a person, a Producer/Director session or an outside agent the owner named (STUDIO_OUTSIDE_SIGNERS), the owner's proxy or an agent beta mode names releases another's lock. ${res.message}`;
    if (may && res.released) emitEvent({ type: 'lock.released_for', agent: actor.name || 'owner', target: normalizeKey(maybeKey), msg: `released ${owner}'s lock` });
    out(res);
  }
  if (cmd === 'status') out(status(maybeKey), true);
  void rest;
  process.exit(1);
}
