/**
 * Small helpers that several harness and scripts files need, kept once. Rules since 3.2:
 *  - one helper per job: a local copy that differs only in a buffer size, a default or a name uses the helper here;
 *    a difference that a call site depends on stays its own export and says so in its comment;
 *  - node: built-ins only, never an import from another harness file (a leaf: it cannot make a cycle); what needs
 *    the safe file writes is in harness/fsafe.mjs (readJson, writeJson);
 *  - a helper that read one local constant of its file is a factory taking it (flagOf(argv));
 *  - a file that must load alone keeps its own copy (hooks-upgrade-hint, upgrade-baseline, upgrade-preflight).
 */

import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';

// Factory over a. Local names it replaced: flag, opt, preOpt.
export const argAfterOf = (a) => (n) => (a.includes(n) ? a[a.indexOf(n) + 1] : null);

// Bytes under a folder, not following links; stops counting after maxEntries entries.
export function bytesUnder(p, maxEntries) {
  let n = 0; let seen = 0;
  const walk = (q) => {
    if (seen++ > maxEntries) return;
    let st; try { st = fs.lstatSync(q); } catch { return; }
    if (st.isSymbolicLink() || !st.isDirectory()) { n += st.size || 0; return; }
    let names = []; try { names = fs.readdirSync(q); } catch { return; }
    for (const x of names) walk(path.join(q, x));
  };
  walk(p);
  return n;
}

// Local names it replaced: item.
export const checkItem = (id, status, detail, fix = '') => ({ id, status, detail, ...(fix ? { fix } : {}) });

// Local names it replaced: cleanEnv.
export const cleanEnv = (extra = {}) => { const e = { ...process.env, ...extra }; for (const k of Object.keys(e)) if (/^GIT_(DIR|WORK_TREE|INDEX_FILE|COMMON_DIR|PREFIX|OBJECT_DIRECTORY|ALTERNATE_OBJECT_DIRECTORIES)$/.test(k)) delete e[k]; return e; };

// Local names it replaced: done, out.
export const doneExit = (r, line) => {
  if (!r.ok) {
    console.error(r.message);
    process.exit(1);
  }
  console.log(line(r));
  process.exit(0);
};

// Local names it replaced: esc, escRe, reEsc.
export const escapeRe = (s) => String(s).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

// Local names it replaced: fail.
export const failExit = (m) => { console.error(m); process.exit(1); };

// Factory over argv. Local names it replaced: fl, flag, opt.
export const flagOf = (argv) => (k) => (argv.includes(`--${k}`) ? argv[argv.indexOf(`--${k}`) + 1] : null);

// Factory over argv. Local names it replaced: flag, opt.
export const flagValueOf = (argv) => (k) => {
  const i = argv.indexOf(`--${k}`);
  return i >= 0 && argv[i + 1] && !argv[i + 1].startsWith('--') ? argv[i + 1] : null;
};

// The words of argv that are not a --flag or its value. Local names it replaced: pos, positional.
export function positionalOf(argv) {
  const out = [];
  for (let i = 0; i < argv.length; i++) {
    if (argv[i].startsWith('--')) {
      if (argv[i + 1] && !argv[i + 1].startsWith('--')) i++;
    } else out.push(argv[i]);
  }
  return out;
}

// Local names it replaced: fold, norm.
export const foldCase = (p) => (process.platform === 'win32' ? p.toLowerCase() : p);

// Factory over real. Local names it replaced: fold, n.
export const foldRealOf = (real) => (p) => (process.platform === 'win32' ? real(p).toLowerCase() : real(p));

// Factory over dir. Local names it replaced: g, git.
export const gitInDirOf = (dir) => (...a) => spawnSync('git', a, { cwd: dir, encoding: 'utf8', windowsHide: true });

// Factory over root. Local names it replaced: g, git.
export const gitInRootOf = (root) => (...a) => spawnSync('git', a, { windowsHide: true, cwd: root, encoding: 'utf8' });

// Git in a folder: the spawnSync result (text, up to 256 MB of output). The one git helper for `(cwd, ...args)`.
// A checkout of a game with large files moves gigabytes, so it gets the time a download gets.
export const GIT_TIMEOUT_MS = 10 * 60000;
export const GIT_NETWORK_TIMEOUT_MS = 30 * 60000;
const SLOW_GIT = /^(clone|fetch|push|pull|lfs|checkout|worktree)$/;
export const gitTimeoutMs = (args) => (args.some((a) => SLOW_GIT.test(a)) ? GIT_NETWORK_TIMEOUT_MS : GIT_TIMEOUT_MS);
// GIT_TERMINAL_PROMPT=0: a missing credential fails at once instead of waiting for a person nobody is there to be.
export const git = (cwd, ...args) => spawnSync('git', args, { cwd, encoding: 'utf8', windowsHide: true, maxBuffer: 256 * 1024 * 1024,
  timeout: gitTimeoutMs(args), env: { ...process.env, GIT_TERMINAL_PROMPT: '0' } });

// A git command's trimmed output, '' when it failed.
export const gitOut = (cwd, ...args) => gitText(cwd, ...args).trim();

// Local names it replaced: hhmm, hm.
export const hhmm = (ms) => new Date(ms).toTimeString().slice(0, 5);

// Local names it replaced: isOff, off, offWord.
export const isOff = (v) => /^(off|0|false|no)$/i.test(String(v ?? '').trim());

// Local names it replaced: isSha.
export const isSha40 = (s) => /^[0-9a-f]{40}$/.test(String(s || ''));

// Factory over AGENTS_DIR. Local names it replaced: attachFile, file, fileOf, flagFile, needFile, sessionFile, stateFile.
export const jsonFileOf = (AGENTS_DIR) => (agent) => path.join(AGENTS_DIR, `${agent}.json`);

// Local names it replaced: mtime, stamp.
export const mtimeMs = (f) => { try { return fs.statSync(f).mtimeMs; } catch { return 0; } };

// Local names it replaced: norm.
export const normRel = (p) => String(p || '').trim().replace(/\\/g, '/').replace(/^\.\//, '').replace(/\/+$/, '');

// Local names it replaced: now.
export const nowIso = () => new Date().toISOString();

// Factory over ev. Local names it replaced: T, count.
export const ofTypeIn = (ev) => (type) => ev.filter((e) => e.type === type);

// Factory over argv. Local names it replaced: opt.
export const optValueOf = (argv) => (k) => { const i = argv.indexOf(k); return i >= 0 && argv[i + 1] !== undefined && !String(argv[i + 1]).startsWith('--') ? argv[i + 1] : null; };

// Local names it replaced: p, pad.
export const pad2 = (x) => String(x).padStart(2, '0');

// Factory over byTask. Local names it replaced: add, hold, push.
export const pushToOf = (byTask) => (t, e) => { if (!byTask.has(t)) byTask.set(t, []); byTask.get(t).push(e); };

// Local names it replaced: q.
export const quoteArg = (s) => (/[\s"]/.test(s) ? `"${String(s).replace(/"/g, '\\"')}"` : s);

/** Whole minutes in a span of milliseconds, never under 0. */
export const minutesOf = (ms) => Math.max(0, Math.round(ms / 60000));

// Factory over read. Local names it replaced: json, readAsmdef, readJson.
export const readJsonVia = (read) => (rel) => {
  try {
    return JSON.parse(read(rel));
  } catch {
    return null;
  }
};

// Local names it replaced: read.
export const readTextOrEmpty = (f) => { try { return fs.readFileSync(f, 'utf8'); } catch { return ''; } };

// Local names it replaced: read, readText.
export const readTextOrNull = (f) => { try { return fs.readFileSync(f, 'utf8'); } catch { return null; } };

// Local names it replaced: real, realOrResolved.
export const realOrResolved = (p) => { try { return fs.realpathSync.native(p); } catch { return path.resolve(p); } };

// Local names it replaced: rel.
export const relPosix = (root, f) => path.relative(root, f).split(path.sep).join('/');

// Local names it replaced: key, roleKey.
export const roleKey = (role) => String(role || '').toUpperCase().replace(/[^A-Z0-9]+/g, '_');

// Local names it replaced: sha, sha256.
export const sha256Hex = (data) => crypto.createHash('sha256').update(data).digest('hex');

// Local names it replaced: short.
export const short8 = (h) => String(h || '').slice(0, 8);

// Local names it replaced: short.
export const shortIso16 = (iso) => String(iso || '').slice(0, 16).replace('T', ' ');

// Local names it replaced: gitOut, ok1, out, out1.
export const stdoutOf = (r) => (r.status === 0 ? String(r.stdout || '').trim() : '');

// Local names it replaced: strs.
export const strList = (a) => (Array.isArray(a) ? a.map((x) => String(x).trim()).filter(Boolean) : []);

// The code files under root/rel (relative paths, posix style) whose name matches `code`; stops 12 folders deep.
export function walkCodeFiles(root, rel, out, code, depth = 0) {
  if (depth > 12) return out;
  let st;
  try { st = fs.statSync(path.join(root, rel)); } catch { return out; }
  if (st.isFile()) { if (code.test(rel)) out.push(slash(rel)); return out; }
  let list = [];
  try { list = fs.readdirSync(path.join(root, rel), { withFileTypes: true }); } catch { return out; }
  for (const e of list) {
    if (['node_modules', '.git', 'dist', 'build', '.lanes', '.studio', 'coverage'].includes(e.name)) continue;
    walkCodeFiles(root, path.join(rel, e.name), out, code, depth + 1);
  }
  return out;
}

// Local names it replaced: at, ts.
export const tsMs = (e) => Date.parse(e?.ts) || 0;

// Local names it replaced: read (repo-relative text, CRLF as LF).
export const readTextLf = (f) => readTextOrNull(f)?.replace(/\r\n/g, '\n') ?? null;

/** Free GB on the drive that holds `root`, null when it cannot be read. Here (a leaf) so the janitor and asks share it. */
export function freeDiskGb(root, statfs = (p) => fs.statfsSync(p)) {
  try { const s = statfs(root); return (Number(s.bavail) * Number(s.bsize)) / 1024 ** 3; } catch { return null; }
}

/** 3.51 (f8): poll fn() every stepMs, blocking, for up to ms: true as soon as it is true, false when the time is up. */
export function waitSync(fn, ms, stepMs = 100) {
  const end = Date.now() + ms;
  for (;;) {
    if (fn()) return true;
    if (Date.now() >= end) return false;
    Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, stepMs);
  }
}

/** A name glob (`*` any run, `?` one character) as a whole-name regexp. */
export const nameGlobRe = (pat) => new RegExp(`^${String(pat).replace(/[.+^${}()|[\]\\]/g, '\\$&').replace(/\*/g, '.*').replace(/\?/g, '.')}$`);

// A number from a setting: missing, blank or not a number gives d. The one number reader.
export const num = (v, d) => { const t = String(v ?? '').trim(); const n = Number(t); return t !== '' && Number.isFinite(n) ? n : d; };

// As num, and a negative number gives d too.
export const numPos = (v, d) => { const n = num(v, null); return n !== null && n >= 0 ? n : d; };

// Text on one line, at most n characters, ending in an ellipsis when cut.
export const cut = (s, n = 110) => { const t = String(s ?? '').replace(/\s+/g, ' ').trim(); return t.length > n ? `${t.slice(0, n - 1)}…` : t; };

// The first k of a list, then how many more.
export const listCut = (items, k = 6) => (items.length <= k ? items.join(', ') : `${items.slice(0, k).join(', ')} +${items.length - k} more`);

// The median (the mean of the middle two for an even count); null for an empty list.
// 3.42 (f) STUDIO_DEV_SPEED: a time figure T set at normal speed, for a run honoured at speed n with slip s: T x s / n, never above
// T, never under the floor (30 s) unless T itself is. Speed 1 (or none): T.
export const SPEED_FLOOR_MIN = 0.5;
export const speedScaled = (t, sp) => (Number(sp?.n) > 1 ? Math.min(Number(t), Math.max(SPEED_FLOOR_MIN, (Number(t) * Number(sp.slip || 1)) / Number(sp.n))) : Number(t));
export const median = (xs) => { if (!xs.length) return null; const s = [...xs].sort((a, b) => a - b); const m = s.length >> 1; return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2; };

// The q-quantile by nearest rank (q in 0..1); null for an empty list.
export const pctl = (xs, q) => { const s = [...xs].sort((a, b) => a - b); return s.length ? s[Math.min(s.length - 1, Math.max(0, Math.ceil(q * s.length) - 1))] : null; };

// One decimal.
export const r1 = (x) => Math.round(x * 10) / 10;

// Forward slashes, on every platform.
export const slash = (p) => String(p ?? '').replace(/\\/g, '/');

// A promise that resolves after ms.
export const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// The sha-256 hex of a file's bytes (throws if unreadable).
export const sha256File = (f) => sha256Hex(fs.readFileSync(f));

// "HH:MM" of a time in UTC.
export const hhmmUtc = (ms) => new Date(ms).toISOString().slice(11, 16);

// The local date, YYYY-MM-DD.
export const localDate = (now = Date.now()) => { const d = new Date(now); return `${d.getFullYear()}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate())}`; };

// A path with forward slashes and no leading "./".
export const slashRel = (p) => String(p || '').replace(/\\/g, '/').replace(/^\.\//, '');

// A full git object id: 40 hex (sha1) or 64 hex (sha256).
export const isGitSha = (s) => /^[0-9a-f]{40}([0-9a-f]{24})?$/.test(String(s || ''));

// Full paths of the files under dir, folders first-to-last as listed; keep(name) picks files, skipDir(name) prunes folders. [] when unreadable.
export function walkFiles(dir, keep = () => true, skipDir = () => false, out = []) {
  let ents = [];
  try { ents = fs.readdirSync(dir, { withFileTypes: true }); } catch { return out; }
  for (const e of ents) {
    if (e.isDirectory()) { if (!skipDir(e.name)) walkFiles(path.join(dir, e.name), keep, skipDir, out); } else if (keep(e.name)) out.push(path.join(dir, e.name));
  }
  return out;
}

// Is a program on the PATH (where on Windows, which elsewhere)?
export const onPath = (bin) => spawnSync(process.platform === 'win32' ? 'where' : 'which', [bin], { windowsHide: true, stdio: 'ignore' }).status === 0;

// A span in ms as "12 min", "5 h" or "3 days".
export const agoText = (ms) => { const m = Math.max(0, Math.round(ms / 60000)); return m < 90 ? `${m} min` : m < 2880 ? `${Math.round(m / 60)} h` : `${Math.round(m / 1440)} days`; };

// A time as a file-name stamp: 2026-01-02T03-04-05-678Z.
export const stampCompact = (d = new Date()) => d.toISOString().replace(/[:.]/g, '-');

// A plain object (not null, not a list).
export const isObj = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);

// The wall-clock parts of a moment in an IANA zone (month 0-11). The formatter is kept per zone.
const ZFMT = new Map();
export function zoneParts(ms, zone) {
  const k = zone || 'UTC';
  if (!ZFMT.has(k)) ZFMT.set(k, new Intl.DateTimeFormat('en-US', { timeZone: k, hourCycle: 'h23', year: 'numeric', month: 'numeric', day: 'numeric', hour: 'numeric', minute: 'numeric', second: 'numeric' }));
  const p = Object.fromEntries(ZFMT.get(k).formatToParts(new Date(ms)).map((x) => [x.type, x.value]));
  return { y: Number(p.year), mo: Number(p.month) - 1, d: Number(p.day), h: Number(p.hour) % 24, mi: Number(p.minute), s: Number(p.second) };
}

// A zone's offset from UTC in minutes at a moment (zone: an IANA name).
export const zoneOffsetMin = (ms, zone) => { const w = zoneParts(ms, zone); return Math.round((Date.UTC(w.y, w.mo, w.d, w.h, w.mi, w.s) - Math.floor(ms / 1000) * 1000) / 60000); };

/**
 * "--until" as an instant: { ms } for `2h`, `+30m`, `90s`, a full ISO time with a zone or any text Date.parse reads;
 * { ms, next, off, zone } for a clock time ("09:35", "tonight 09:35", "2026-12-01 09:35", "09:35+07:00", "09:35Z"): read in `zone`
 * unless it names an offset (then zone is null); a bare clock is today's, or tomorrow's (next) when it has passed.
 * { error: 'not a time' | 'not a time of day' } otherwise.
 */
export function parseUntil(text, { now = Date.now(), zone = 'UTC' } = {}) {
  const t = String(text ?? '').trim();
  const rel = /^\+?\s*(\d+(?:\.\d+)?)\s*([hms])$/i.exec(t);
  if (rel) return { ms: now + Number(rel[1]) * { h: 3600000, m: 60000, s: 1000 }[rel[2].toLowerCase()] };
  const full = /^\d{4}-\d{2}-\d{2}T[\d:.]+(Z|[+-]\d{2}:?\d{2})$/i.test(t) ? Date.parse(t) : NaN;
  if (Number.isFinite(full)) return { ms: full };
  const m = t.match(/^(?:(\d{4})-(\d{2})-(\d{2})[T ]|(?:tonight|today)\s+)?(\d{1,2}):(\d{2})(?::\d{2})?\s*(Z|[+-]\d{2}:?\d{2})?$/i);
  if (!m) { const any = Date.parse(t); return Number.isFinite(any) ? { ms: any } : { error: 'not a time' }; }
  const [, Y, Mo, D, H, Mi, z] = m;
  let off = null;
  if (z) { const u = z.toUpperCase().replace(':', ''); off = u === 'Z' ? 0 : (u[0] === '-' ? -1 : 1) * (Number(u.slice(1, 3)) * 60 + Number(u.slice(3, 5))); }
  const w = new Date(now + (off ?? zoneOffsetMin(now, zone)) * 60000);
  const day = Y ? [Number(Y), Number(Mo) - 1, Number(D)] : [w.getUTCFullYear(), w.getUTCMonth(), w.getUTCDate()];
  const at = (d) => {
    const guess = Date.UTC(day[0], day[1], d, Number(H), Number(Mi));
    return off !== null ? guess - off * 60000 : guess - zoneOffsetMin(guess - zoneOffsetMin(guess, zone) * 60000, zone) * 60000;
  };
  let ms = at(day[2]); let next = false;
  if (!Y && ms <= now) { next = true; ms = at(day[2] + 1); }
  if (!Number.isFinite(ms) || Number(H) > 23 || Number(Mi) > 59) return { error: 'not a time of day' };
  return { ms, next, off, zone: off === null ? zone : null };
}

// A git command's stdout as it came, '' when it failed.
export const gitText = (cwd, ...args) => { const r = git(cwd, ...args); return r.status === 0 ? String(r.stdout || '') : ''; };

// As git, with the GIT_* repository variables of a hook or a parent git left out of the environment.
export const gitClean = (cwd, ...args) => spawnSync('git', args, { cwd, encoding: 'utf8', env: cleanEnv(), maxBuffer: 64 * 1024 * 1024, windowsHide: true });

// A setting switch on unless the variable says off/0/false/no: export const xOn = switchOf('STUDIO_X'). Local names it replaced: xOn.
export const switchOf = (name) => (env = process.env) => !isOff(env[name]);

// The 3.4.x mechanisms, on since 3.5.0 unless STUDIO_X is off, 0, false or no (the off word is an escape hatch, listed for removal).
// Each name has one reading site, here; anything else calls the predicate. A mode switch (STUDIO_AGENT_CLEAN) keeps its own in its module.
export const sessionSchemaOn = switchOf('STUDIO_SESSION_SCHEMA');
export const briefCeilingsOn = switchOf('STUDIO_BRIEF_CEILINGS');
export const retrySameTreeOn = switchOf('STUDIO_RETRY_SAME_TREE');
export const baseRedOn = switchOf('STUDIO_BASE_RED');
export const stormGuardOn = switchOf('STUDIO_STORM_GUARD');
export const failureClassOn = switchOf('STUDIO_FAILURE_CLASS');
export const doorV2 = switchOf('STUDIO_DOOR_V2');
export const claimWidthOn = switchOf('STUDIO_CLAIM_WIDTH');
export const opsBasicsOn = switchOf('STUDIO_OPS_BASICS');
export const earlyRedOn = switchOf('STUDIO_EARLY_RED');
export const guiltyLaneOn = switchOf('STUDIO_GUILTY_LANE');
export const playMapFillOn = switchOf('STUDIO_PLAY_MAP_FILL');
export const fullRedLanesOn = switchOf('STUDIO_FULL_RED_LANES');
export const devSpeedOn = switchOf('STUDIO_DEV_SPEED');

// The sha-1 hex of text or bytes, cut to n characters. For short ids and cache keys, not for security.
export const sha1Hex = (data, n = 40) => crypto.createHash('sha1').update(data).digest('hex').slice(0, n);

// The UTC day of a time, YYYY-MM-DD.
export const isoDay = (ms = Date.now()) => new Date(ms).toISOString().slice(0, 10);

// A name safe for a file name: anything but letters, digits, "_", "." and "-" becomes "_".
export const fileSafe = (s) => String(s).replace(/[^\w.-]/g, '_');

// The JSON lines of a file as a list; a line that is not JSON is skipped, an unreadable file gives [].
export const readJsonl = (f) => { try { return fs.readFileSync(f, 'utf8').split(/\r?\n/).filter(Boolean).map((l) => { try { return JSON.parse(l); } catch { return null; } }).filter(Boolean); } catch { return []; } };

// How many whitespace-separated words a text has.
export const wordCount = (s) => (String(s || '').match(/\S+/g) || []).length;

// The first n words of a text on one line, then an ellipsis when cut.
export const firstWords = (s, n) => { const w = String(s || '').replace(/\s+/g, ' ').trim().split(' '); return w.length <= n ? w.join(' ') : `${w.slice(0, n).join(' ')}…`; };

// Is a setting on: on, 1, true or yes (any case).
export const isOn = (v) => /^(on|1|true|yes)$/i.test(String(v ?? '').trim());

// A per-engine state file under .studio/<dir>: const gapsFile = engineFileOf('play-gaps.jsonl'); gapsFile(root, engine).
export const engineFileOf = (name, dir = 'engine') => (root, engine) => path.join(root, '.studio', dir, `${engine}-${name}`);

// A fail/warn/off setting (`dflt`, warn unless given, when unset or not one of the three): export const pinMode = modeOf('STUDIO_X').
export const modeOf = (name, dflt = 'warn') => (env = process.env) => { const v = String(env[name] || dflt).toLowerCase(); return v === 'fail' || v === 'off' || v === 'warn' ? v : dflt; };

// Two texts equal ignoring case and outer spaces, and not blank.
export const sameText = (a, b) => String(a || '').trim() !== '' && String(a || '').trim().toLowerCase() === String(b || '').trim().toLowerCase();

// Is child the folder parent or inside it (by path, no links followed)?
export const inside = (child, parent) => { const r = path.relative(parent, child); return r === '' || (!r.startsWith('..') && !path.isAbsolute(r)); };

// A UTC stamp for ids and file names: 20261201-093500.
export const stampId = (d = new Date()) => d.toISOString().replace(/[-:]/g, '').replace(/\..*$/, '').replace('T', '-');

// A hand-back's cause in the fixed words of its event (meta.cause): `as` when the call site knows, else the recorded cause.
const CAUSES = ['land-red', 'rules', 'compile', 'conflict', 'empty', 'own-tests', 'precheck', 'target', 'infra'];
const CAUSE_OF = { 'pre-queue': 'precheck', red: 'land-red', evidence: 'land-red', capped: 'land-red', ratchet: 'land-red', 'queue-compile': 'compile' };
export const dropCause = (as, cause, handBack = true) => [as, CAUSE_OF[cause] || cause, handBack ? 'land-red' : 'other'].find((c) => CAUSES.includes(c)) || 'other';

// One id for one act, written on every record of it (an event and its decision, meta.act).
export const actId = () => `A-${Date.now().toString(36)}${crypto.randomBytes(2).toString('hex')}`;
export { wholeMs } from './whole-ms.mjs';
