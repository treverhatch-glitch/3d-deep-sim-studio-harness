#!/usr/bin/env node
/**
 * harness/lane-disk.mjs — the lane disk report, stale-lane proposals, the lane copies' size, the short-disk pass.
 *   npm run lanes -- disk [--top N] [--json]   each lane copy's size (.lanes/<x>, train scratch included), the top N (10),
 *       the total, and what the lane exclusions would save. Over STUDIO_LANES_MAX_GB (25% of the disk) a lanes.disk_over warning.
 * lanesPass (STUDIO_JANITOR_LANES_MIN, 360): the janitor's proposals as a dry run, then the disk report; never deletes.
 * shortPass: with studio/game.json disk.pruneUnderGb set and free disk under it, janitor.mjs pruneWhenShort removes
 *   landed, clean, idle copies, oldest first (off unless that setting is set).
 * laneCopiesSize: measured when shown (a walk capped at 2 s), never a number without its age.
 */
import fs from 'node:fs';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { REPO_ROOT, emitEvent } from './event.mjs';
import { laneExcludeConfig, laneSparseState, studioMain } from './lane-sparse.mjs';
import { globRe } from './merge-lane.mjs';
import { readJson } from './fsafe.mjs';
import { freeDiskGb, git, num } from './helpers.mjs';

const GB = 1024 ** 3;
const r2 = (x) => Math.round(x * 100) / 100;
export const human = (b) => (b >= GB ? `${r2(b / GB)} GB` : b >= 1024 ** 2 ? `${Math.round(b / 1024 ** 2)} MB` : `${Math.round(b / 1024)} KB`);
export const DISK_FILE = (root) => path.join(root, '.studio', 'lanes', 'disk.json');
export const PROPOSALS_FILE = (root) => path.join(root, '.studio', 'lanes', 'proposals.json');
const PASS_FILE = (root) => path.join(root, '.studio', 'lanes', 'pass.json');
const SHORT_FILE = (root) => path.join(root, '.studio', 'lanes', 'short-pass.json');
function writeJson(f, j) {
  try {
    fs.mkdirSync(path.dirname(f), { recursive: true });
    fs.writeFileSync(`${f}.${process.pid}.tmp`, `${JSON.stringify(j, null, 2)}\n`);
    fs.renameSync(`${f}.${process.pid}.tmp`, f);
  } catch {}
}

/** Bytes under p (links not followed), walking until the clock `until` (ms): { bytes, atLeast } (atLeast: the walk was cut short). */
export function measureTree(p, until = Date.now() + 20000) {
  let bytes = 0; let n = 0; let atLeast = false;
  const stack = [p];
  while (stack.length) {
    if (++n % 500 === 0 && Date.now() > until) { atLeast = true; break; }
    const q = stack.pop();
    let st; try { st = fs.lstatSync(q); } catch { continue; }
    if (st.isSymbolicLink() || !st.isDirectory()) { bytes += st.size || 0; continue; }
    try { for (const x of fs.readdirSync(q)) stack.push(path.join(q, x)); } catch {}
  }
  return { bytes, atLeast };
}
export const ago = (ms) => (ms < 60000 ? 'just now' : ms < 3600000 ? `${Math.round(ms / 60000)} min ago` : `${Math.round(ms / 3600000)} h ago`);

/** The cache's last complete measure { bytes, engineBytes, at }, or null (a cut walk keeps the one before it). */
function fullOf(c) {
  const at = Date.parse(c.fullAt || (c.sizedAtLeast ? '' : c.sizedAt) || '');
  const bytes = c.fullAt ? c.fullBytes : c.sizedAtLeast ? NaN : c.sizedBytes;
  return Number.isFinite(bytes) && Number.isFinite(at) ? { bytes, engineBytes: (c.fullAt ? c.fullEngineBytes : c.sizedEngineBytes) ?? null, at } : null;
}
/** The size fields of disk.json after measure m ({ bytes, engineBytes, atLeast }) at time `at` (ms). */
function sizeFields(c, m, at) {
  const full = m.atLeast ? fullOf(c) : { bytes: m.bytes, engineBytes: m.engineBytes, at };
  return { sizedBytes: m.bytes, sizedEngineBytes: m.engineBytes, sizedAtLeast: m.atLeast, sizedAt: new Date(at).toISOString(), fullBytes: full?.bytes, fullEngineBytes: full?.engineBytes, fullAt: full ? new Date(full.at).toISOString() : undefined };
}
const bothSizes = (bytes, engineBytes, atLeast) => `${atLeast ? 'at least ' : ''}${human(bytes)}${engineBytes === null || engineBytes === undefined ? '' : `, engine worktrees ${atLeast ? 'at least ' : ''}${human(engineBytes)}`}`;
/** "21 GB, engine worktrees 112 GB, measured 2 min ago": what the status lines show after "lane copies" (see laneCopiesSize). */
export const laneSizeText = (l, now = Date.now()) => `${bothSizes(l.bytes, l.engineBytes, l.atLeast)}, measured ${ago(Math.max(0, now - l.at))}${l.full ? `; last full measure ${bothSizes(l.full.bytes, l.full.engineBytes, false)}, ${ago(Math.max(0, now - l.full.at))}` : ''}`;

/**
 * The lane copies' size now: the last measure when it is under maxAgeMs old (default 5 min), else a new bounded walk
 * (capMs, default 2 s) written to disk.json (write: false for a caller that must write nothing: the machine scan).
 * { bytes, engineBytes, gb, atLeast, at, full, text }: bytes is the lane copies, engineBytes the engine worktrees
 * (.lanes/engine, null with none), full the last complete measure when this one was cut short. null with no .lanes folder.
 */
export function laneCopiesSize({ root = studioMain(), now = Date.now(), maxAgeMs = 300000, capMs = 2000, write = true } = {}) {
  if (!fs.existsSync(path.join(root, '.lanes'))) return null;
  const c = readJson(DISK_FILE(root), {}) || {};
  const at = Date.parse(c.sizedAt || '');
  const show = (m, when) => { const f = m.atLeast ? fullOf(c) : null; const r = { bytes: m.bytes, engineBytes: m.engineBytes ?? null, gb: r2(m.bytes / GB), atLeast: m.atLeast, at: when, full: f && f.bytes + (f.engineBytes || 0) > m.bytes + (m.engineBytes || 0) ? f : null }; return { ...r, text: laneSizeText(r, now) }; };
  if (Number.isFinite(c.sizedBytes) && Number.isFinite(at) && now >= at && now - at < maxAgeMs) return show({ bytes: c.sizedBytes, engineBytes: c.sizedEngineBytes ?? null, atLeast: Boolean(c.sizedAtLeast) }, at);
  const m = lanesTotal(root, capMs);
  if (write) writeJson(DISK_FILE(root), { ...c, ...sizeFields(c, m, now) });
  return show(m, now);
}

/** Walk the lane copies, then .lanes/engine (the engine worktrees), within capMs of now: { bytes, engineBytes, atLeast }. */
function lanesTotal(root, capMs) {
  const start = Date.now();
  const dirs = (e) => { try { return fs.readdirSync(path.join(root, '.lanes'), { withFileTypes: true }).filter((x) => x.isDirectory() && (x.name === 'engine') === e).map((x) => x.name); } catch { return []; } };
  let bytes = 0; let atLeast = false; let engineBytes = null;
  for (const n of dirs(false)) { const m = measureTree(path.join(root, '.lanes', n), start + capMs / 2); bytes += m.bytes; atLeast = atLeast || m.atLeast; if (atLeast) break; }
  if (dirs(true).length) { const m = measureTree(path.join(root, '.lanes', 'engine'), start + capMs); engineBytes = m.bytes; atLeast = atLeast || m.atLeast; }
  return { bytes, engineBytes, atLeast };
}

export const COPIES_FILE = (root) => path.join(root, '.studio', 'lanes', 'copy-sizes.json');

/** The newest change time of a folder, its children and theirs (a checkout's edits and commits touch the top levels). */
export function newestChange(dir, depth = 2) {
  let t = 0; try { t = fs.statSync(dir).mtimeMs; } catch { return 0; }
  if (depth <= 0) return t;
  let names = []; try { names = fs.readdirSync(dir, { withFileTypes: true }); } catch { return t; }
  for (const e of names) {
    const p = path.join(dir, e.name);
    t = Math.max(t, e.isDirectory() && !e.isSymbolicLink() ? newestChange(p, depth - 1) : (() => { try { return fs.lstatSync(p).mtimeMs; } catch { return 0; } })());
  }
  return t;
}

/** Every work copy folder: .lanes/<x> (train scratch included) and .lanes/engine/<task>. */
export function copyDirs(root) {
  const sub = (d) => { try { return fs.readdirSync(d, { withFileTypes: true }).filter((e) => e.isDirectory()).map((e) => path.join(d, e.name)); } catch { return []; } };
  const lanes = path.join(root, '.lanes');
  return sub(lanes).flatMap((d) => (path.basename(d) === 'engine' ? sub(d) : [d]));
}

/**
 * The size of each work copy from a cache (.studio/lanes/copy-sizes.json): measured once, reused while its newest change time
 * is the same. A new walk starts only within `capMs` of the call (each walk gets `oneMs`); the copies it did not reach, or
 * could not finish, are unmeasured and cached for nothing. `only`: just these folders.
 * { bytes (the measured ones), n, unmeasured, items: [{ dir, bytes | null }] }.
 */
export function copySizes({ root = studioMain(), capMs = 4000, oneMs = 30000, only = null } = {}) {
  const cache = readJson(COPIES_FILE(root), {}) || {};
  const all = copyDirs(root);
  const key = (d) => path.relative(root, d).split(path.sep).join('/');
  const next = Object.fromEntries(all.map((d) => [key(d), cache[key(d)]]).filter(([, c]) => c));
  const start = Date.now(); const items = []; let changed = Object.keys(next).length !== Object.keys(cache).length;
  for (const dir of only || all) {
    const k = key(dir); const mt = newestChange(dir); const c = next[k];
    if (c && c.mt === mt && Number.isFinite(c.bytes)) { items.push({ dir, bytes: c.bytes }); continue; }
    const m = Date.now() - start < capMs ? measureTree(dir, Date.now() + oneMs) : null;
    if (m && !m.atLeast) { next[k] = { mt, bytes: m.bytes }; changed = true; items.push({ dir, bytes: m.bytes }); } else items.push({ dir, bytes: null });
  }
  if (changed) writeJson(COPIES_FILE(root), next);
  return { bytes: items.reduce((n, i) => n + (i.bytes || 0), 0), n: items.length, unmeasured: items.filter((i) => i.bytes === null).length, items };
}

/**
 * What a new engine work copy needs, in GB: the size of the newest existing copy of that engine, else the tracked size of the
 * engine's target. null when neither can be read. { gb, from }.
 */
export async function newCopyEstimate({ root = studioMain(), engine }) {
  const et = await import('./engine-tracks.mjs');
  const repo = et.engineRepo(engine, { root });
  if (!repo) return null;
  const { registeredLane } = await import('./engine-clean.mjs');
  const base = path.join(root, '.lanes', 'engine');
  const dirs = copyDirs(root).filter((d) => path.dirname(d) === base && fs.existsSync(path.join(d, '.git')) && registeredLane(repo, d))
    .map((d) => ({ d, t: fs.statSync(d).mtimeMs })).sort((a, b) => b.t - a.t);
  if (dirs.length) { const one = copySizes({ root, only: [dirs[0].d], capMs: 4000, oneMs: 15000 }).items[0]; if (one.bytes !== null) return { gb: r2(one.bytes / GB), from: `the newest ${engine} work copy, ${path.basename(dirs[0].d)}` }; }
  const target = et.engineTarget(engine, { root })?.cfg?.target;
  const r = target ? git(repo, 'ls-tree', '-r', '-l', '-z', target) : null;
  if (!r || r.status !== 0) return null;
  const bytes = String(r.stdout || '').split('\0').filter(Boolean).reduce((n, l) => n + (Number(l.slice(0, l.indexOf('\t')).split(/\s+/)[3]) || 0), 0);
  return { gb: r2(bytes / GB), from: `the tracked files of ${target}` };
}

/**
 * The start gate for a new engine work copy: { gb } when it may start, { gb, why } when free disk minus the estimate would fall
 * under the floor (STUDIO_DISK_MIN_FREE_GB, machine.mjs diskStop), with what the janitor could free. null: not an engine task
 * or no estimate. plusGb: what the copies this pass already started need; copies: how many with this one (3.51).
 */
export async function newCopyRefusal({ root = studioMain(), task, role, env = process.env, plusGb = 0, copies = 1 } = {}) {
  const et = await import('./engine-tracks.mjs');
  const rec = et.engineTask(task, { root });
  if (!rec && !et.isEngineRole(role, { root })) return null;
  const engine = rec?.engine || et.engineTargets({ root })[0]?.name;
  const est = engine ? await newCopyEstimate({ root, engine }) : null;
  if (!est) return null;
  const m = await import('./machine.mjs');
  const d = m.diskStop({ root, env, needGb: est.gb + plusGb, needFrom: est.from, copies, eachGb: est.gb });
  if (!d.stop) return { gb: est.gb };
  const can = await m.janitorFreeableGb(root);
  return { gb: est.gb, why: `${d.why}; the janitor could free ${can ? `${can.atLeast ? 'at least ' : ''}${can.gb} GB` : 'nothing it can name'} (npm run janitor)` };
}

/** The lanes' limit: STUDIO_LANES_MAX_GB, else 25% of the studio's disk (null when the disk can't be read). */
export function lanesMaxGb({ root, env = process.env, statfs = (p) => fs.statfsSync(p) } = {}) {
  const set = num(env.STUDIO_LANES_MAX_GB, null);
  if (set !== null) return set;
  try { const s = statfs(root); return r2(((Number(s.blocks) * Number(s.bsize)) / GB) * 0.25); } catch { return null; }
}

/** Tracked bytes on the main checkout's HEAD: [{ path, bytes }]. */
function trackedSizes(root) {
  const r = git(root, 'ls-tree', '-r', '-l', '-z', 'HEAD');
  if (r.status !== 0) return [];
  return String(r.stdout || '').split('\0').filter(Boolean).map((l) => { const tab = l.indexOf('\t'); const meta = l.slice(0, tab).split(/\s+/); return { path: l.slice(tab + 1), bytes: Number(meta[3]) || 0 }; });
}

/**
 * The report: { at, engineBytes, lanes: [{ name, bytes, sparse, kind }], top, totalBytes, totalGb, maxGb, over, exclude, excludeBytes,
 * saveBytes, savePct, biggest, line }.
 */
export function laneDiskReport({ root = studioMain(), env = process.env, top = 10, now = Date.now(), statfs, capMs = 60000 } = {}) {
  const dir = path.join(root, '.lanes');
  let names = [];
  // .lanes/engine holds the engine worktrees: not lane copies, so measured on their own (engineBytes) and left out of the total.
  try { names = fs.readdirSync(dir, { withFileTypes: true }).filter((e) => e.isDirectory() && e.name !== 'engine').map((e) => e.name); } catch {}
  const until = Date.now() + capMs; let atLeast = false;
  const lanes = names.map((n) => {
    const d = path.join(dir, n);
    let sparse = false;
    try { sparse = laneSparseState(d).on; } catch {}
    const m = measureTree(d, until);
    atLeast = atLeast || m.atLeast;
    return { name: n, kind: n.startsWith('_train-') ? 'train scratch' : 'lane', bytes: m.bytes, sparse };
  }).sort((a, b) => b.bytes - a.bytes);
  const totalBytes = lanes.reduce((s, l) => s + l.bytes, 0);
  const eng = fs.existsSync(path.join(dir, 'engine')) ? measureTree(path.join(dir, 'engine'), until) : null;
  atLeast = atLeast || Boolean(eng?.atLeast);
  const cfg = laneExcludeConfig({ root, env });
  const tracked = trackedSizes(root);
  let excludeBytes = 0;
  if (cfg.globs.length) { const res = cfg.globs.map((g) => globRe(g)); excludeBytes = tracked.filter((t) => res.some((re) => re.test(t.path))).reduce((s, t) => s + t.bytes, 0); }
  const full = lanes.filter((l) => l.kind === 'lane' && !l.sparse).length;
  const saveBytes = cfg.globs.length ? Math.min(totalBytes, excludeBytes * full) : 0;
  const folders = {};
  for (const t of tracked) { const parts = t.path.split('/'); const k = parts.length > 2 ? `${parts[0]}/${parts[1]}` : parts.length === 2 ? parts[0] : '(root files)'; folders[k] = (folders[k] || 0) + t.bytes; }
  const trackedTotal = tracked.reduce((s, t) => s + t.bytes, 0);
  const biggest = Object.entries(folders).sort((a, b) => b[1] - a[1]).slice(0, 5).map(([p, b]) => ({ path: p, bytes: b, pct: trackedTotal ? Math.round((b / trackedTotal) * 100) : 0 }));
  const maxGb = lanesMaxGb({ root, env, ...(statfs ? { statfs } : {}) });
  const totalGb = r2(totalBytes / GB);
  const over = maxGb !== null && maxGb > 0 && totalGb > maxGb;
  const savePct = totalBytes ? Math.round((saveBytes / totalBytes) * 100) : 0;
  const line = `Lane copies: ${lanes.length}, ${atLeast ? 'at least ' : ''}${human(totalBytes)}, measured just now${maxGb !== null ? ` (limit ${maxGb} GB, STUDIO_LANES_MAX_GB)` : ''}${cfg.globs.length ? (saveBytes ? `; laneExclude (${cfg.globs.join(', ')}) would save ${human(saveBytes)} (${savePct}%) in the ${full} lane(s) that still carry it` : `; laneExclude (${cfg.globs.join(', ')}) is in force`) : ''}`;
  return { at: new Date(now).toISOString(), atLeast, engineBytes: eng ? eng.bytes : null, lanes, top: lanes.slice(0, Math.max(1, top)), totalBytes, totalGb, maxGb, over, exclude: cfg.globs, excludeBytes, saveBytes, savePct, biggest, line };
}

/** Write the report, and warn (lanes.disk_over, at most every 6 h) when over the limit. */
export function recordLaneDisk({ root = studioMain(), env = process.env, now = Date.now(), emit = emitEvent, statfs } = {}) {
  const r = laneDiskReport({ root, env, now, ...(statfs ? { statfs } : {}) });
  const prev = readJson(DISK_FILE(root), {}) || {};
  let warnedAt = prev.warnedAt || null;
  if (r.over && !(now - (Date.parse(warnedAt || '') || 0) < 6 * 3600000)) {
    try { emit({ type: 'lanes.disk_over', agent: 'supervisor', to: 'producer', status: 'warn', msg: `Lane copies use ${r.totalGb} GB, over ${r.maxGb} GB (STUDIO_LANES_MAX_GB)${r.saveBytes ? `; laneExclude would save ${human(r.saveBytes)}` : r.exclude.length ? '' : '; a laneExclude in the game manifest (docs, media) leaves what code lanes never touch out of new lanes'}. npm run lanes -- disk; npm run janitor -- --lanes`, meta: { totalGb: r.totalGb, maxGb: r.maxGb, lanes: r.lanes.length, saveBytes: r.saveBytes } }); } catch {}
    warnedAt = new Date(now).toISOString();
  }
  writeJson(DISK_FILE(root), { at: r.at, ...sizeFields(prev, { bytes: r.totalBytes, engineBytes: r.engineBytes, atLeast: r.atLeast }, now), totalBytes: r.totalBytes, totalGb: r.totalGb, maxGb: r.maxGb, over: r.over, lanes: r.lanes.length, top: r.top, saveBytes: r.saveBytes, exclude: r.exclude, warnedAt });
  return r;
}

/** Record the janitor's lane proposals (dry run) and emit janitor.lanes_proposed when there are stale ones. */
export async function recordProposals({ root = studioMain(), env = process.env, now = Date.now(), emit = emitEvent, props = null } = {}) {
  const list = props || await (await import('./janitor.mjs')).laneProposals({ root, env, now });
  const stale = list.filter((l) => l.stale).map((l) => ({ agent: l.agent, path: l.path, task: l.task || null, bytes: l.bytes || 0, landed: Boolean(l.landed), why: l.why }));
  const bytes = stale.reduce((s, l) => s + l.bytes, 0);
  const rec = { at: new Date(now).toISOString(), stale, bytes, kept: list.length - stale.length };
  writeJson(PROPOSALS_FILE(root), rec);
  if (stale.length && emit) {
    try { emit({ type: 'janitor.lanes_proposed', agent: 'janitor', to: 'producer', msg: staleLine(rec), meta: { stale: stale.map((l) => l.agent), bytes, dryRun: true } }); } catch {}
  }
  return rec;
}

/** "N stale lane copies (X GB) proposed: npm run janitor -- --lanes --yes --by <name>" ('' when none). */
export function staleLine(rec) {
  const n = rec?.stale?.length || 0;
  if (!n) return '';
  return `${n} stale lane cop${n === 1 ? 'y' : 'ies'} (${human(rec.bytes || 0)}) proposed: npm run janitor -- --lanes --yes --by <name>`;
}
/** The line from the last recorded proposals ('' when none or the record is older than 2 days). */
export function staleLanesLine({ root = studioMain(), now = Date.now() } = {}) {
  const rec = readJson(PROPOSALS_FILE(root));
  if (!rec || now - (Date.parse(rec.at) || 0) > 2 * 86400000) return '';
  return staleLine(rec);
}

/** The whole pass (the detached child runs this): proposals, then the disk report. */
export async function runLanesPass({ root = studioMain(), env = process.env, now = Date.now(), emit = emitEvent } = {}) {
  const proposals = await recordProposals({ root, env, now, emit });
  const disk = recordLaneDisk({ root, env, now, emit });
  return { proposals, disk };
}

/**
 * The supervisor's call, every pass: at most every STUDIO_JANITOR_LANES_MIN (360) minutes (0 or off: never), the lane
 * pass in a detached child (inline: here, awaited; for tests). Never deletes. Returns { ran, detached?, why? }.
 */
export async function lanesPass({ root = studioMain(), env = process.env, now = Date.now(), inline = false, emit = emitEvent } = {}) {
  const raw = String(env.STUDIO_JANITOR_LANES_MIN || '').trim();
  if (/^(off|no|false)$/i.test(raw)) return { ran: false, why: 'STUDIO_JANITOR_LANES_MIN=off' };
  const min = num(raw, 360);
  if (!(min > 0)) return { ran: false, why: 'STUDIO_JANITOR_LANES_MIN=0' };
  const last = Date.parse(readJson(PASS_FILE(root), {})?.at || '') || 0;
  if (now - last < min * 60000 && now >= last) return { ran: false, why: 'ran recently' };
  if (!fs.existsSync(path.join(root, '.lanes'))) { writeJson(PASS_FILE(root), { at: new Date(now).toISOString() }); return { ran: false, why: 'no lane copies' }; }
  writeJson(PASS_FILE(root), { at: new Date(now).toISOString() });
  if (inline) return { ran: true, ...(await runLanesPass({ root, env, now, emit })) };
  try {
    const child = spawn(process.execPath, [fileURLToPath(import.meta.url), 'pass'], { cwd: root, env: { ...env, STUDIO_MAIN_ROOT: root }, detached: true, stdio: 'ignore', windowsHide: true });
    child.unref();
    return { ran: true, detached: true };
  } catch (err) { return { ran: false, why: err.message }; }
}

/** STUDIO_DISK_PASS: 'on' (remove), 'off' (start nothing), anything else 'report' (judge, remove nothing; the default). */
export const diskPassMode = (env = process.env) => { const v = String(env.STUDIO_DISK_PASS || '').trim().toLowerCase(); return v === 'on' || v === 'off' ? v : 'report'; };

/** One disk.pass_failed event, at most one a day (the time is kept in short-pass.json). */
function passFailed(root, why, { now = Date.now(), emit = emitEvent } = {}) {
  const rec = readJson(SHORT_FILE(root), {}) || {};
  if (now - (Date.parse(rec.failedAt || '') || 0) < 86400000) return false;
  writeJson(SHORT_FILE(root), { ...rec, failedAt: new Date(now).toISOString() });
  try { emit({ type: 'disk.pass_failed', agent: 'supervisor', to: 'producer', status: 'warn', msg: `The disk pass did not finish: ${why}`.slice(0, 500), meta: { why: String(why).slice(0, 300) } }); } catch {}
  return true;
}

/**
 * The disk pass itself (the detached child runs it; inline for tests): pruneWhenShort, then the result in short-pass.json (ended,
 * mode, ok, and the counts or the error). report mode removes nothing and says what it would, in one disk.report an hour.
 */
export async function runShortPass({ root = studioMain(), env = process.env, now = Date.now(), emit = emitEvent, freeGb = null, remove = null } = {}) {
  const mode = diskPassMode(env);
  const done = (j) => { const rec = readJson(SHORT_FILE(root), {}) || {}; writeJson(SHORT_FILE(root), { ...rec, ...j, ended: new Date().toISOString(), mode }); };
  try {
    const r = await (await import('./janitor.mjs')).pruneWhenShort({ root, env, now, emit, report: mode === 'report', ...(freeGb ? { freeGb } : {}), ...(remove ? { remove } : {}) });
    const list = mode === 'report' ? r.would : r.removed;
    const bytes = list.reduce((n, x) => n + (x.bytes || 0), 0);
    done({ ok: true, error: undefined, short: Boolean(r.short), free: Math.round((Number(r.free) || 0) * 10) / 10, removed: r.removed.length, kept: r.kept.length, would: r.would.length, bytes });
    const last = Date.parse((readJson(SHORT_FILE(root), {}) || {}).reportAt || '') || 0;
    if (mode === 'report' && r.would.length && !(now - last < 3600000 && now >= last)) {
      writeJson(SHORT_FILE(root), { ...readJson(SHORT_FILE(root), {}), reportAt: new Date(now).toISOString() });
      try { emit({ type: 'disk.report', agent: 'supervisor', to: 'producer', msg: `The disk pass would remove ${r.would.length} item(s), ${r2(bytes / GB)} GB, and removed nothing (STUDIO_DISK_PASS=report): ${r.would.slice(0, 6).map((w) => `${w.what} [${w.kind}] (${w.why})`).join('; ')}. STUDIO_DISK_PASS=on makes it act.`.slice(0, 900), meta: { would: r.would.slice(0, 20), count: r.would.length, bytes } }); } catch {}
    }
    return { ...r, mode };
  } catch (err) {
    const msg = String(err?.message || err).slice(0, 300);
    done({ ok: false, error: msg });
    passFailed(root, msg, { now, emit });
    return { error: msg, mode };
  }
}

/**
 * The supervisor's call, every pass: when studio/game.json disk.pruneUnderGb is set and free disk is under it (or disk.copiesMaxGb,
 * engines.<x>.dropQueued or disk.sweep is set), at most every 10 minutes, the disk pass (runShortPass) in a detached child (inline:
 * awaited, for tests; freeGb: injected reading). STUDIO_DISK_PASS: report (default: judges, removes nothing), on, off. { ran, why? }.
 */
export async function shortPass({ root = studioMain(), env = process.env, now = Date.now(), inline = false, freeGb = null, emit = emitEvent, remove = null } = {}) {
  const mode = diskPassMode(env);
  if (mode === 'off') return { ran: false, why: 'STUDIO_DISK_PASS=off' };
  const f = SHORT_FILE(root);
  const prev = readJson(f, {}) || {};
  const at = Date.parse(prev.at || '') || 0;
  if (at && !prev.ended && now - at > 30 * 60000) passFailed(root, `the disk pass started at ${prev.at} and left no result`, { now, emit });
  const jn = await import('./janitor.mjs');
  const c = jn.diskCfg(root);
  const free = freeGb ? freeGb() : freeDiskGb(root);
  const short = c.underGb > 0 && Number.isFinite(free) && free < c.underGb;
  if (!short && !c.maxGb && !c.dropQueued.length && !c.sweep.length) return { ran: false, why: c.underGb > 0 ? 'free disk is over the line' : 'disk.pruneUnderGb is not set' };
  if (now - at < 600000 && now >= at) return { ran: false, why: 'ran recently' };
  const keep = readJson(f, {}) || {};
  writeJson(f, { at: new Date(now).toISOString(), reportAt: keep.reportAt, failedAt: keep.failedAt });
  if (inline) return { ran: true, ...(await runShortPass({ root, env, now, emit, freeGb, remove })) };
  try {
    const child = spawn(process.execPath, [fileURLToPath(import.meta.url), 'short'], { cwd: root, env: { ...env, STUDIO_MAIN_ROOT: root }, detached: true, stdio: 'ignore', windowsHide: true });
    child.unref();
    return { ran: true, detached: true };
  } catch (err) { return { ran: false, why: err.message }; }
}

export function diskText(r) {
  const L = [r.line];
  for (const l of r.top) L.push(`  ${human(l.bytes).padStart(9)}  .lanes/${l.name}${l.kind !== 'lane' ? ` (${l.kind})` : ''}${l.sparse ? ' (sparse)' : ''}`);
  if (r.lanes.length > r.top.length) L.push(`  … ${r.lanes.length - r.top.length} more`);
  if (!r.exclude.length && r.biggest.length) L.push(`No laneExclude declared. Biggest tracked folders: ${r.biggest.map((b) => `${b.path} ${human(b.bytes)} (${b.pct}%)`).join(', ')}. A "laneExclude" list in the game manifest leaves paths code lanes never touch out of new lanes (docs/CONDUCTOR.md).`);
  if (r.over) L.push(`Over the limit (${r.maxGb} GB): npm run janitor -- --lanes lists stale lane copies.`);
  return L.join('\n');
}

if (process.argv[1] && path.resolve(process.argv[1]) === path.resolve(fileURLToPath(import.meta.url))) {
  const argv = process.argv.slice(2);
  // Not a top-level await: the verbs import janitor.mjs, which imports this module back, and an entry still evaluating never settles that (exit 13).
  const verb = async () => {
    if (argv[0] === 'pass') {
      try { await runLanesPass({}); } catch (err) { const root = studioMain(); writeJson(PASS_FILE(root), { ...(readJson(PASS_FILE(root), {}) || {}), error: String(err?.message || err).slice(0, 300) }); }
    } else await runShortPass({});
  };
  if (argv[0] === 'pass' || argv[0] === 'short') verb().finally(() => process.exit(0));
  else {
    console.log('Usage: npm run lanes -- disk [--top N] [--json]   (node harness/lane-disk.mjs pass: the supervisor\'s lane pass)');
    process.exit(argv.includes('--help') || argv.includes('-h') ? 0 : 2);
  }
}
void REPO_ROOT;
