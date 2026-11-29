#!/usr/bin/env node
/**
 * harness/janitor.mjs — the temp-file janitor. Deletes ONLY the harness's own temporary files.
 *   npm run janitor [-- --json]           dry run (the default): what it would delete, and how much
 *   npm run janitor -- --yes              delete them
 *   npm run janitor -- --lanes            also list stale lane copies, as proposals
 *   npm run janitor -- --lanes --yes --by <name> [--permission "…"]   delete those stale lane copies too
 * Deletes: idle train scratch copies (.lanes/_train-<id>); .studio/tmp past STUDIO_JANITOR_TMP_H (24) h; old train
 * logs past STUDIO_JANITOR_KEEP_LOGS (40) or STUDIO_JANITOR_LOGS_MB (200); marked temp folders (STUDIO_JANITOR_TMPDIR);
 * caches over STUDIO_CACHE_MAX_GB (20); idle lane copies (STUDIO_LANE_IDLE_HOURS, 4); orphans
 * (STUDIO_JANITOR_ORPHAN_H). Never a lane copy with commits not on main (an engine task's: not on its target), uncommitted changes, a running session or a
 * held task. Runs after each train and verify job every STUDIO_JANITOR_EVERY_MIN (30); STUDIO_JANITOR=off stops it.
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { REPO_ROOT, emitEvent, getEventPaths } from './event.mjs';
import { pidAlive, readJson } from './fsafe.mjs';
import { bytesUnder, flagOf, freeDiskGb, mtimeMs as mtime, numTrimDefault as num } from './helpers.mjs';
import { tasksOf } from './landings.mjs';

const H = 3600000;
const git = (cwd, ...args) => spawnSync('git', args, { windowsHide: true, cwd, encoding: 'utf8', maxBuffer: 32 * 1024 * 1024 });
export const MARKER = '.studio-temp.json';
/** Name prefixes of the temp copies the harness itself makes in the system temp folder (builds.mjs snapshotBuild). */
export const HARNESS_TEMP_PREFIXES = ['studio-build-'];
const gb = (b) => Math.round((b / 1024 ** 3) * 100) / 100;
export const human = (b) => (b >= 1024 ** 3 ? `${gb(b)} GB` : b >= 1024 ** 2 ? `${Math.round(b / 1024 ** 2)} MB` : `${Math.round(b / 1024)} KB`);

/** The main checkout (a lane copy at <main>/.lanes/<x> names it), without importing worktree.mjs. */
export function studioRoot(env = process.env) {
  if (env.STUDIO_MAIN_ROOT) return path.resolve(env.STUDIO_MAIN_ROOT);
  const m = REPO_ROOT.replace(/\\/g, '/').match(/^(.*)\/\.lanes\/[^/]+$/);
  return m ? path.resolve(m[1]) : REPO_ROOT;
}
export function janitorLimits(env = process.env) {
  return {
    tmpMs: Math.max(0, num(env.STUDIO_JANITOR_TMP_H, 24)) * H,
    laneMs: Math.max(0, num(env.STUDIO_JANITOR_LANE_H, 24)) * H,
    // A lane copy whose work has landed (its task is done, or its branch was merged) is stale sooner.
    landedMs: Math.max(0, num(env.STUDIO_JANITOR_LANDED_H, 6)) * H,
    keepLogs: Math.max(0, Math.round(num(env.STUDIO_JANITOR_KEEP_LOGS, 40))),
    logsBytes: Math.max(0, num(env.STUDIO_JANITOR_LOGS_MB, 200)) * 1024 ** 2,
    cacheBytes: Math.max(0, num(env.STUDIO_CACHE_MAX_GB, 20)) * 1024 ** 3,
    orphanMs: Math.max(0, num(env.STUDIO_JANITOR_ORPHAN_H, 2)) * H,
    tempPrefixes: [...HARNESS_TEMP_PREFIXES, ...String(env.STUDIO_JANITOR_TEMP_PREFIXES || '').split(',').map((x) => x.trim()).filter((x) => x.length >= 3)],
    tmpDir: env.STUDIO_JANITOR_TMPDIR ? path.resolve(env.STUDIO_JANITOR_TMPDIR) : os.tmpdir(),
  };
}

/** Bytes under p, not following links (a link counts as itself). Stops counting past maxEntries. */
export function sizeOf(p, maxEntries = 200000) { return bytesUnder(p, maxEntries); }
/** The newest mtime of a folder, its direct children and their children (shallow: a play copy's files). */
function newestMtime(dir, depth = 2) {
  let t = mtime(dir);
  if (depth <= 0) return t;
  let names = []; try { names = fs.readdirSync(dir, { withFileTypes: true }); } catch { return t; }
  for (const e of names) {
    const p = path.join(dir, e.name);
    t = Math.max(t, e.isDirectory() && !e.isSymbolicLink() ? newestMtime(p, depth - 1) : mtime(p));
  }
  return t;
}
/** Same folder? Real paths (a temp folder reached through a link, as on macOS), else resolved paths. */
const samePath = (a, b) => { try { return fs.realpathSync(a) === fs.realpathSync(b); } catch { return path.resolve(String(a)) === path.resolve(String(b)); } };

/** Mark a temp folder the harness made (for tests), so the janitor may remove it once it is old and its process gone. */
export function markTemp(dir, { root = studioRoot(), by = 'harness' } = {}) {
  try { fs.writeFileSync(path.join(dir, MARKER), `${JSON.stringify({ studio: path.resolve(root), pid: process.pid, by, at: new Date().toISOString() })}\n`); return true; } catch { return false; }
}

/** The train lock, if a train is running: { id, pid } or null. */
function liveTrain(root) {
  const h = readJson(path.join(root, '.studio', 'locks', 'train.lock'));
  if (!h) return null;
  const stale = Number(process.env.STUDIO_TRAIN_STALE_MIN || 360) * 60000;
  return pidAlive(h.pid) && Date.now() - Number(h.at || 0) < stale ? h : null;
}

/** A train scratch copy's own work: { dirty, unique } (commits not on any other branch; merge commits don't count). */
export function scratchWork(root, dir, branch) {
  const dirty = Boolean((git(dir, 'status', '--porcelain').stdout || '').trim());
  let unique = 0;
  if (branch) {
    const others = (git(root, 'for-each-ref', '--format=%(refname)', 'refs/heads').stdout || '').split('\n').map((s) => s.trim()).filter((r) => r && r !== `refs/heads/${branch}`);
    const r = git(root, 'rev-list', '--count', '--no-merges', branch, '--not', ...others);
    unique = r.status === 0 ? Number(r.stdout.trim()) || 0 : 1; // unreadable: assume work
  }
  return { dirty, unique };
}

/**
 * What the janitor would delete now (lanes apart): { items: [{ kind, path, bytes, why, branch? }], kept: [{ path, why }],
 * bytes }. Sync, git and the file system only.
 */
export function janitorPlan({ root = studioRoot(), env = process.env, now = Date.now() } = {}) {
  const lim = janitorLimits(env);
  const items = []; const kept = [];
  const rel = (p) => path.relative(root, p).split(path.sep).join('/') || '.';
  // Train scratch copies.
  const lanesDir = path.join(root, '.lanes');
  const train = liveTrain(root);
  let names = []; try { names = fs.readdirSync(lanesDir, { withFileTypes: true }).filter((e) => e.isDirectory() && e.name.startsWith('_train-')).map((e) => e.name); } catch {}
  for (const name of names) {
    const dir = path.join(lanesDir, name);
    if (train) { kept.push({ path: rel(dir), why: `a train is running (${train.id || '?'}, pid ${train.pid})` }); continue; }
    const branch = (git(dir, 'symbolic-ref', '--short', 'HEAD').stdout || '').trim() || null;
    const w = scratchWork(root, dir, branch);
    if (w.dirty) { kept.push({ path: rel(dir), why: 'it has uncommitted changes' }); continue; }
    if (w.unique) { kept.push({ path: rel(dir), why: `${w.unique} commit(s) of its own aren't on any other branch` }); continue; }
    items.push({ kind: 'train-scratch', path: rel(dir), name, branch, bytes: sizeOf(dir), why: 'a train scratch copy left by a train that is no longer running; nothing of its own' });
  }
  // .studio/tmp
  const tmp = path.join(root, '.studio', 'tmp');
  let tnames = []; try { tnames = fs.readdirSync(tmp); } catch {}
  for (const n of tnames) {
    const p = path.join(tmp, n);
    const age = now - mtime(p);
    if (age >= lim.tmpMs) items.push({ kind: 'studio-tmp', path: rel(p), bytes: sizeOf(p), why: `in .studio/tmp, ${Math.round(age / H)} h old` });
  }
  // Train logs beyond the count or size budget (newest kept).
  const tdir = path.join(root, '.studio', 'train');
  let logs = []; try { logs = fs.readdirSync(tdir).filter((n) => n.endsWith('.log')).map((n) => ({ n, p: path.join(tdir, n), t: mtime(path.join(tdir, n)), b: sizeOf(path.join(tdir, n)) })).sort((a, b) => b.t - a.t); } catch {}
  let sum = 0;
  logs.forEach((l, i) => {
    sum += l.b;
    if (train?.id && l.n.startsWith(`${train.id}-`)) return;
    if (i >= lim.keepLogs || sum > lim.logsBytes) items.push({ kind: 'train-log', path: rel(l.p), bytes: l.b, why: i >= lim.keepLogs ? `beyond the newest ${lim.keepLogs} train logs` : `train logs over ${Math.round(lim.logsBytes / 1024 ** 2)} MB` });
  });
  // Temp folders the harness marked for this studio.
  let tdirs = []; try { tdirs = fs.readdirSync(lim.tmpDir, { withFileTypes: true }).filter((e) => e.isDirectory()).map((e) => path.join(lim.tmpDir, e.name)); } catch {}
  for (const d of tdirs) {
    const m = readJson(path.join(d, MARKER));
    if (!m || !m.studio || !samePath(String(m.studio), root)) continue;
    const age = now - (Date.parse(m.at) || mtime(d));
    if (age < lim.tmpMs) continue;
    if (pidAlive(m.pid) && m.pid !== process.pid) { kept.push({ path: d, why: `its process ${m.pid} is still running` }); continue; }
    items.push({ kind: 'test-temp', path: d, abs: true, bytes: sizeOf(d), why: `a temp folder the harness made (${m.by || 'harness'}), ${Math.round(age / H)} h old` });
  }
  // Orphan temp copies (a play or build copy whose run died): the harness's own prefixes and the studio's listed ones, old
  // by their newest file, and no live owner (the marker's pid, else the pid after the prefix in the name).
  for (const d of tdirs) {
    const name = path.basename(d);
    const pre = lim.tempPrefixes.find((x) => name.startsWith(x));
    if (!pre || fs.existsSync(path.join(d, MARKER))) continue;
    let st; try { st = fs.lstatSync(d); } catch { continue; }
    if (st.isSymbolicLink()) continue;
    const newest = newestMtime(d);
    if (now - newest < lim.orphanMs) continue;
    const pid = Number((name.slice(pre.length).match(/^(\d{2,})(?:[-_.]|$)/) || [])[1]) || 0;
    if (pid && pid !== process.pid && pidAlive(pid)) { kept.push({ path: d, why: `its process ${pid} is still running` }); continue; }
    items.push({ kind: 'temp-orphan', path: d, abs: true, bytes: sizeOf(d), why: `an orphan temp copy (${pre}…), untouched for ${Math.round((now - newest) / H)} h, no owner process` });
  }
  // Caches over the budget, oldest first.
  const entries = [];
  const ucache = path.join(root, '.studio', 'unity-cache');
  try {
    for (const e of fs.readdirSync(ucache, { withFileTypes: true })) {
      if (!e.isDirectory()) continue;
      const p = path.join(ucache, e.name);
      const lock = path.join(ucache, `${e.name}.lock`);
      entries.push({ p, t: mtime(p), b: sizeOf(p), locked: fs.existsSync(lock) && now - mtime(lock) < H });
    }
  } catch {}
  const lib = path.join(root, '.studio', 'assets', 'library');
  try { for (const n of fs.readdirSync(lib)) { const p = path.join(lib, n); entries.push({ p, t: mtime(p), b: sizeOf(p), locked: false }); } } catch {}
  let total = entries.reduce((s, e) => s + e.b, 0);
  for (const e of entries.sort((a, b) => a.t - b.t)) {
    if (total <= lim.cacheBytes) break;
    if (e.locked) { kept.push({ path: rel(e.p), why: 'a Unity run holds it' }); continue; }
    items.push({ kind: 'cache', path: rel(e.p), bytes: e.b, why: `caches are over STUDIO_CACHE_MAX_GB (${gb(lim.cacheBytes)} GB); oldest first` });
    total -= e.b;
  }
  return { root, items, kept, bytes: items.reduce((s, i) => s + i.bytes, 0) };
}

/**
 * Where a done engine task's work landed: { engine, target } when the task is done, its record (.studio/engine/tasks.json)
 * names an engine and a branch, and that branch in the engine's repo is an ancestor of the engine's target (refs only,
 * read-only, no checkout). Else null. `memo`: engine -> { repo, target }, so each engine's repo is looked up once.
 */
async function engineLanding(task, root, memo) {
  if ((await import('./engine-clean.mjs')).boardStatus(task, { root, events: [] }) !== 'done') return null;
  const t = await import('./engine-tracks.mjs');
  const rec = t.readEngineTasks(root)[task];
  const engine = rec?.engine || t.engineOfTrack(rec?.track);
  const branch = String(rec?.branch || '').replace(/^refs\/heads\//, '');
  if (!engine || !branch) return null;
  if (!memo.has(engine)) memo.set(engine, { repo: t.engineRepo(engine, { root }), target: t.engineTarget(engine, { root })?.cfg?.target || null });
  const { repo, target } = memo.get(engine);
  if (!repo || !target) return null;
  return git(repo, 'merge-base', '--is-ancestor', `refs/heads/${branch}`, `refs/heads/${target}`).status === 0 ? { engine, target } : null;
}

/**
 * Lane copies (not train scratch): each with why it is kept, or a stale proposal. Async: reads the launcher's sessions,
 * the holds and the lane helpers. [{ agent, dir, path, task, bytes, stale, why }]. engineLanded: false leaves out the
 * "landed on an engine's target" rule (the idle prune in a run's --auto keeps the rule it had).
 */
export async function laneProposals({ root = studioRoot(), env = process.env, now = Date.now(), idleMs = null, engineLanded = true } = {}) {
  const lim = janitorLimits(env);
  const { laneCopies, laneLive } = await import('./worktree.mjs');
  let running = new Set();
  try { running = new Set((await import('./agent.mjs')).sessions().filter((s) => s.running).map((s) => s.agent)); } catch {}
  let holds = {}; try { holds = (await import('./task-hold.mjs')).readHolds(); } catch {}
  const landed = landedLanes(root);
  // A copy whose task waits for a train is kept (the train makes the lane from its branch, but never from a copy someone
  // removed under it), read through the queue's own reader.
  let queue = []; try { queue = (await import('./train.mjs')).readQueue(root); } catch {}
  let locks = []; try { locks = (await import('./lock.mjs')).listLocks(); } catch {}
  const out = []; const engines = new Map();
  for (const c of laneCopies(root)) {
    const rec = readJson(path.join(root, '.studio', 'agents', `${c.agent}.json`)) || {};
    const task = rec.task || null;
    const relp = path.relative(root, c.dir).split(path.sep).join('/');
    const last = Math.max(mtime(c.dir), Number((git(c.dir, 'log', '-1', '--format=%ct').stdout || '').trim()) * 1000 || 0);
    // An engine task lands on its engine's target, never on main: its copy counts as landed there.
    const el = engineLanded && c.unmerged > 0 && task ? await engineLanding(task, root, engines) : null;
    let why = '';
    if (running.has(c.agent)) why = 'its session is running';
    else if (c.unmerged > 0 && !el) why = `${c.unmerged} commit(s) not on main`;
    else if (c.dirty) why = 'it has uncommitted changes';
    else if (task && holds[task]?.held) why = `its task ${task} is held`;
    else if (task && holds[task]?.parked) why = `its task ${task} is parked`;
    else if (queue.some((e) => e && ((task && e.task === task) || e.agent === c.agent || (c.branch && e.branch === c.branch)))) why = 'its task is queued for a train';
    else if (locks.some((l) => l.owner === c.agent && Date.parse(l.expiresAt) > now)) why = `${c.agent} still holds a claim`;
    else { const l = laneLive(c.agent, root); if (l.live) why = `someone is working in it (${l.why})`; }
    const done = !why && (Boolean(el) || landed.agents.has(c.agent) || (task && landed.tasks.has(task)));
    const limMs = idleMs !== null ? idleMs : done ? lim.landedMs : lim.laneMs;
    if (!why && now - last < limMs) why = `used ${Math.round((now - last) / H)} h ago (under ${idleMs !== null ? `the idle limit, ${Math.round(limMs / H)} h` : done ? `STUDIO_JANITOR_LANDED_H, ${Math.round(limMs / H)} h, its work has landed` : `STUDIO_JANITOR_LANE_H, ${Math.round(limMs / H)} h`})`;
    out.push({ agent: c.agent, dir: c.dir, path: relp, task, last, landed: Boolean(done), bytes: why ? 0 : sizeOf(c.dir), stale: !why, why: why || `stale: ${Math.round((now - last) / H)} h untouched, ${el ? `landed on ${el.target} (engine ${el.engine})` : `${done ? 'its work has landed, ' : ''}nothing unique`}, clean, nobody in it` });
  }
  return out;
}

/** STUDIO_LANE_IDLE_HOURS (default 4) in hours; null when it is 0 or off (the janitor then leaves idle copies alone). */
export function laneIdleHours(env = process.env) {
  const raw = String(env.STUDIO_LANE_IDLE_HOURS ?? '').trim();
  if (/^(off|no|false)$/i.test(raw)) return null;
  const n = num(raw, 4);
  return n > 0 ? n : null;
}

/**
 * Removes the idle lane copies, now. A copy goes when its session has ended, its task isn't queued for a train
 * and isn't held or parked, nobody works in it (no process, no claim, no change in the last minutes), it has no
 * uncommitted change and no commit that isn't on the studio's branch, and nothing touched it for `hours`. Only the
 * worktree goes: the branch stays. dryRun lists them. Returns { hours, removed, kept, freed, dryRun }.
 */
export async function pruneIdleLanes({ hours = laneIdleHours(), dryRun = false, root = studioRoot(), env = process.env, now = Date.now(), emit = emitEvent, by = 'janitor' } = {}) {
  if (!(hours > 0)) return { hours: null, removed: [], kept: [], freed: 0, dryRun, off: true };
  const props = await laneProposals({ root, env, now, idleMs: hours * H, engineLanded: false });
  const removed = []; const kept = props.filter((l) => !l.stale).map((l) => ({ agent: l.agent, path: l.path, why: l.why }));
  const { removeLaneCopy } = await import('./worktree.mjs');
  for (const l of props.filter((x) => x.stale)) {
    if (dryRun) { removed.push({ agent: l.agent, path: l.path, bytes: l.bytes, why: l.why }); continue; }
    // Re-check this one copy right before it goes.
    const again = (await laneProposals({ root, env, now: Date.now(), idleMs: hours * H, engineLanded: false })).find((x) => x.agent === l.agent);
    if (!again?.stale) { kept.push({ agent: l.agent, path: l.path, why: again?.why || 'gone' }); continue; }
    removeLaneCopy(l.agent, { keepBranch: true });
    if (fs.existsSync(l.dir)) kept.push({ agent: l.agent, path: l.path, why: 'could not remove it' });
    else removed.push({ agent: l.agent, path: l.path, bytes: l.bytes, why: l.why });
  }
  const freed = removed.reduce((n, x) => n + (x.bytes || 0), 0);
  if (removed.length) emit({ type: 'lanes.pruned', agent: String(by).slice(0, 60), msg: `${dryRun ? 'Would remove' : 'Removed'} ${removed.length} idle lane copy(ies) (idle over ${hours} h, nothing unsaved or unlanded; the branches are kept), ${human(freed)}`, meta: { dryRun, hours, agents: removed.map((x) => x.agent), freedBytes: freed } });
  return { hours, removed, kept, freed, dryRun };
}

/** studio/game.json `disk`: { underGb, idleHours } when pruneUnderGb is set (above 0), else null: pruning is off. */
export function diskPruneConfig(root) {
  const d = readJson(path.join(root, 'studio', 'game.json'))?.disk;
  const under = Number(d?.pruneUnderGb);
  return under > 0 ? { underGb: under, idleHours: Number(d.idleHours) > 0 ? Number(d.idleHours) : 1 } : null;
}

/** studio/game.json disk.leftoverHours (default 24): how long a done task's worktree sits untouched before its small edit is saved. */
export function leftoverHours(root) {
  const raw = readJson(path.join(root, 'studio', 'game.json'))?.disk?.leftoverHours;
  const n = raw === undefined || raw === null || raw === '' ? NaN : Number(raw);
  return n >= 0 ? n : 24;
}
// "Small" leftover: at most 20 changed lines in tracked files, and at most 20 new text files of at most 100 KB each.
const LEFTOVER = { lines: 20, files: 20, fileBytes: 100 * 1024 };

/** What an engine worktree holds uncommitted: { lines, files, untracked: [{ name, bytes, text }], big?, newest } or { error }. */
function leftoverState(dir) {
  const num = git(dir, 'diff', 'HEAD', '--numstat', '--no-renames');
  const names = git(dir, 'diff', 'HEAD', '--name-only', '--no-renames', '-z');
  const others = git(dir, 'ls-files', '--others', '--exclude-standard', '-z');
  if (num.status !== 0 || names.status !== 0 || others.status !== 0) return { error: 'git could not list its changes' };
  let lines = 0; let binary = false;
  for (const l of String(num.stdout).split(/\r?\n/).filter(Boolean)) { const [a, d] = l.split('\t'); if (a === '-') binary = true; else lines += Number(a) + Number(d); }
  const files = String(names.stdout).split('\0').filter(Boolean);
  const untracked = String(others.stdout).split('\0').filter(Boolean).map((name) => {
    let bytes = 0; let text = null;
    try { bytes = fs.statSync(path.join(dir, name)).size; if (bytes <= LEFTOVER.fileBytes) { const b = fs.readFileSync(path.join(dir, name)); text = b.includes(0) ? null : b.toString('utf8'); } } catch {}
    return { name, bytes, text };
  });
  const big = binary ? 'it changes a binary file' : lines > LEFTOVER.lines ? `${lines} changed lines (the limit is ${LEFTOVER.lines})` : untracked.length > LEFTOVER.files ? `${untracked.length} new files (the limit is ${LEFTOVER.files})` : untracked.find((u) => u.text === null) ? `${untracked.find((u) => u.text === null).name} is a binary file or over ${LEFTOVER.fileBytes / 1024} KB` : null;
  const newest = Math.max(mtime(dir), Number((git(dir, 'log', '-1', '--format=%ct').stdout || '').trim()) * 1000 || 0, ...files.map((f) => mtime(path.join(dir, f))), ...untracked.map((u) => mtime(path.join(dir, u.name))));
  return { lines, files, untracked, big, newest };
}

/** Save patch text as .studio/lane-leftovers/<task>-<date>.patch (the same text again reuses the file), read back: { file } or { error }. */
function savePatch(root, task, text, now) {
  const dir = path.join(root, '.studio', 'lane-leftovers');
  try {
    fs.mkdirSync(dir, { recursive: true });
    const day = new Date(now).toISOString().slice(0, 10);
    for (let i = 1; i < 100; i++) {
      const file = path.join(dir, `${task}-${day}${i > 1 ? `-${i}` : ''}.patch`);
      if (fs.existsSync(file)) { if (fs.readFileSync(file, 'utf8') === text) return { file }; continue; }
      fs.writeFileSync(file, text, { flag: 'wx' });
      return fs.statSync(file).size > 0 && fs.readFileSync(file, 'utf8') === text ? { file } : { error: 'the patch file did not read back' };
    }
    return { error: 'there are already 99 patch files for that day' };
  } catch (err) { return { error: err.message }; }
}

/**
 * Engine worktrees (.lanes/engine/<task>) holding a small uncommitted edit of a DONE task whose commit has landed, in
 * props' shape ({ agent: 'engine/<task>', stale, why, patch?, ... }). Offered (stale) only when nobody works on it, the edit
 * is small and it is older than disk.leftoverHours. The patch is written and read back only with `save` (the roads that
 * remove); the dry run says it would. The rest is kept and named. Never removes anything. `only`: one task.
 */
export async function engineLeftovers({ root = studioRoot(), now = Date.now(), only = null, save = false } = {}) {
  const ec = await import('./engine-clean.mjs');
  const hours = leftoverHours(root);
  let running = new Set(); try { running = new Set((await import('./agent.mjs')).sessions().filter((x) => x.running && x.task).map((x) => x.task)); } catch {}
  const ut = await import('./unity-train.mjs').catch(() => null);
  const out = [];
  for (const l of ec.engineLaneList({ root })) {
    if (!l.engine || (only && l.task !== only)) continue;
    const f = ec.laneFacts({ root, engine: l.engine, task: l.task, dir: l.dir, events: [] });
    // Open work is its builder's, and a clean worktree is the other passes' (laneRemoval): neither is listed here.
    if (f.error || !f.dirty.length || f.status !== 'done') continue;
    const rel = path.relative(root, l.dir).split(path.sep).join('/');
    const entry = (why, extra = {}) => out.push({ agent: `engine/${l.task}`, dir: l.dir, path: rel, task: l.task, engine: l.engine, repo: f.repo, landed: true, bytes: 0, stale: false, why, ...extra });
    if (f.merging) { entry('a merge is in progress there'); continue; }
    if (!f.onTarget) { entry(`its commit is not on ${f.target} yet`); continue; }
    if (f.claimed || f.queued) { entry(f.claimed ? `its task is claimed by ${f.claimed}` : 'its task is queued for a train'); continue; }
    if (running.has(l.task) || (ut?.runningUnityTrain?.(root, l.engine)?.lanes || []).includes(l.task)) { entry('a session or a running train is on its task'); continue; }
    const st = leftoverState(l.dir);
    if (st.error) { entry(st.error); continue; }
    if (st.big) { entry(`its uncommitted change is too large to save (${st.big}): the owner removes it`); continue; }
    if (now - st.newest < hours * H) { entry(`its uncommitted change is ${Math.round((now - st.newest) / H)} h old (under disk.leftoverHours, ${hours} h)`); continue; }
    if (!save) { entry(`its task is done and landed on ${f.target}; it would save its ${st.lines + st.untracked.reduce((n, u) => n + String(u.text).split('\n').length - 1, 0)}-line change as a patch, then remove it`, { stale: true, bytes: sizeOf(l.dir), last: st.newest }); continue; }
    const diff = git(l.dir, 'diff', 'HEAD', '--no-renames');
    const text = `# Saved by the janitor before removing ${rel} (task ${l.task}, engine ${l.engine}): git diff, then the new files\n${diff.stdout || ''}${st.untracked.map((u) => `\n# new file: ${u.name} (${u.bytes} bytes)\n${u.text}`).join('')}`;
    const saved = diff.status === 0 && ((diff.stdout || '').trim() || st.untracked.length) ? savePatch(root, l.task, text, now) : { error: 'there is no change to save' };
    if (saved.error) { entry(`its change could not be saved as a patch (${saved.error})`); continue; }
    entry(`its task is done and landed on ${f.target}; its small change (${st.lines} changed line(s), ${st.untracked.length} new file(s)) is saved in ${path.relative(root, saved.file).split(path.sep).join('/')}`, { stale: true, patch: saved.file, bytes: sizeOf(l.dir), last: st.newest });
  }
  return out;
}

/** Remove one such worktree after judging it again and saving its patch: git worktree remove --force; the branch and the patch stay. { removed, why, patch } */
export async function removeLeftover({ root = studioRoot(), task, now = Date.now() } = {}) {
  const e = (await engineLeftovers({ root, now, only: task, save: true })).find((x) => x.task === task);
  if (!e?.stale) return { removed: false, why: e?.why || 'it is not a leftover any more' };
  git(e.repo, 'worktree', 'remove', '--force', e.dir);
  if (fs.existsSync(e.dir)) { try { fs.rmSync(e.dir, { recursive: true, force: true, maxRetries: 3, retryDelay: 200 }); } catch {} }
  git(e.repo, 'worktree', 'prune');
  return fs.existsSync(e.dir) ? { removed: false, why: 'could not remove it' } : { removed: true, why: e.why, patch: e.patch };
}

/**
 * May the work copy of an open (paused) task go now? Judged from fresh facts each time (pausedRemoval, then: no session on the
 * task, no running train on it, idle for idleMs by the short-disk prune's own measure). { safe, why, last, repo } ; a fact
 * that cannot be read keeps the copy.
 */
async function judgePaused({ root, engine, task, dir, idleMs, now = Date.now(), f = null }) {
  const ec = await import('./engine-clean.mjs');
  const fx = f || ec.laneFacts({ root, engine, task, dir, events: [] });
  const v = ec.pausedRemoval(fx);
  const keep = (why) => ({ safe: false, why });
  if (!v.safe) return keep(v.why);
  let running; try { running = new Set((await import('./agent.mjs')).sessions().filter((x) => x.running && x.task).map((x) => x.task)); } catch { return keep('the running sessions could not be read'); }
  if (running.has(task)) return keep('a session is on its task');
  const ut = await import('./unity-train.mjs').catch(() => null);
  if (!ut?.runningUnityTrain) return keep('the train state could not be read');
  if ((ut.runningUnityTrain(root, engine)?.lanes || []).includes(task)) return keep('a train that is running holds its task');
  const last = Math.max(mtime(dir), Number((git(dir, 'log', '-1', '--format=%ct').stdout || '').trim()) * 1000 || 0);
  if (now - last < idleMs) return keep(`used ${Math.round((now - last) / H)} h ago (under the idle limit)`);
  return { safe: true, why: v.why, last, repo: fx.repo };
}

/** Remove one paused task's work copy after judging it again: plain git worktree remove (never --force); the branch stays. { removed, why } */
async function removePausedCopy({ root, engine, task, idleMs }) {
  const dir = path.join(root, '.lanes', 'engine', String(task));
  const j = await judgePaused({ root, engine, task, dir, idleMs });
  if (!j.safe) return { removed: false, why: j.why };
  const rm = git(j.repo, 'worktree', 'remove', dir);
  if (rm.status !== 0) return { removed: false, why: `git refused to remove it: ${String(rm.stderr || rm.stdout).trim().split(/\r?\n/)[0].slice(0, 200)}` };
  git(j.repo, 'worktree', 'prune');
  return fs.existsSync(dir) ? { removed: false, why: 'could not remove it' } : { removed: true, why: j.why };
}
const PAUSED_NOTE = 'the branch is kept; the copy is added back when the task starts again';

/**
 * The paused tasks' work copies the short-disk prune could remove, in props' shape (agent 'engine/<task>', paused: true), with
 * their measured size (one shared walk cap: atLeast when cut). Empty unless disk.pruneUnderGb is set. Never removes.
 */
export async function pausedProposals({ root = studioRoot(), now = Date.now(), capMs = 20000 } = {}) {
  const cfg = diskPruneConfig(root);
  if (!cfg) return [];
  const ec = await import('./engine-clean.mjs');
  const { measureTree } = await import('./lane-disk.mjs');
  const until = Date.now() + capMs; const out = [];
  for (const l of ec.engineLaneList({ root })) {
    if (!l.engine) continue;
    const f = ec.laneFacts({ root, engine: l.engine, task: l.task, dir: l.dir, events: [] });
    if (f.error || f.status !== 'open' || ec.laneRemoval(f).safe) continue;
    const j = await judgePaused({ root, engine: l.engine, task: l.task, dir: l.dir, idleMs: cfg.idleHours * H, now, f });
    if (!j.safe) continue;
    const m = measureTree(l.dir, until);
    out.push({ agent: `engine/${l.task}`, dir: l.dir, path: path.relative(root, l.dir).split(path.sep).join('/'), task: l.task, engine: l.engine, paused: true, landed: false, last: j.last, bytes: m.bytes, atLeast: m.atLeast, stale: true, why: `its task ${l.task} is paused and the copy is clean at its branch tip, idle over ${cfg.idleHours} h; ${PAUSED_NOTE}` });
  }
  return out;
}

/** The engine worktrees (.lanes/engine/<task>) as removal candidates, or kept with the test they failed. */
async function engineCandidates(root, idleMs, now, cands, kept) {
  const ec = await import('./engine-clean.mjs');
  let running = new Set(); try { running = new Set((await import('./agent.mjs')).sessions().filter((x) => x.running && x.task).map((x) => x.task)); } catch {}
  const ut = await import('./unity-train.mjs').catch(() => null);
  for (const l of ec.engineLaneList({ root })) {
    const rel = path.relative(root, l.dir).split(path.sep).join('/');
    const keep = (why) => kept.push({ what: rel, why });
    if (!l.engine) { keep(l.why); continue; }
    const f = ec.laneFacts({ root, engine: l.engine, task: l.task, dir: l.dir });
    const v = f.error ? { safe: false, why: f.error } : ec.laneRemoval(f);
    if (!v.safe && f.dirty?.length && f.status === 'done') {
      // A done task's small edit: judged by engineLeftovers (its patch is saved when it is removed); only then a candidate.
      const e = (await engineLeftovers({ root, now, only: l.task })).find((x) => x.task === l.task);
      if (e?.stale) cands.push({ kind: 'engine-leftover', what: rel, dir: l.dir, engine: l.engine, task: l.task, last: e.last, why: e.why });
      else keep(e?.why || v.why);
      continue;
    }
    if (!v.safe && f.status === 'open') {
      const j = await judgePaused({ root, engine: l.engine, task: l.task, dir: l.dir, idleMs, now, f });
      if (j.safe) cands.push({ kind: 'engine-paused', what: rel, dir: l.dir, engine: l.engine, task: l.task, last: j.last, why: j.why }); else keep(j.why);
      continue;
    }
    if (!v.safe) { keep(v.why); continue; }
    if (!f.onTarget) { keep(`its commit is not on ${f.target} yet`); continue; }
    if (running.has(l.task)) { keep('a session is on its task'); continue; }
    if ((ut?.runningUnityTrain?.(root, l.engine)?.lanes || []).includes(l.task)) { keep('a train that is running holds its task'); continue; }
    const last = Math.max(mtime(l.dir), Number((git(l.dir, 'log', '-1', '--format=%ct').stdout || '').trim()) * 1000 || 0);
    if (now - last < idleMs) { keep(`used ${Math.round((now - last) / H)} h ago (under the idle limit)`); continue; }
    cands.push({ kind: 'engine', what: rel, dir: l.dir, engine: l.engine, task: l.task, last, why: v.why });
  }
}

/**
 * Prune when disk is short. Off unless studio/game.json disk.pruneUnderGb is set. Under it, removes a copy only when it is
 * clean, no session, claim, queue or running train holds it, it is unused for disk.idleHours, and either it has landed or
 * (after those) it is an open task's engine copy at its branch's tip (judgePaused). Oldest first, one event each, stops once
 * free disk is over the line; branches stay. freeGb: a function (tests inject it). { off?, short, free, removed, kept }.
 */
const c2 = (c) => (c.kind === 'engine-paused' ? 1 : 0);
export async function pruneWhenShort({ root = studioRoot(), env = process.env, now = Date.now(), freeGb = () => freeDiskGb(root), emit = emitEvent, by = 'janitor' } = {}) {
  const cfg = diskPruneConfig(root);
  if (!cfg) return { off: true, short: false, removed: [], kept: [] };
  const free = freeGb();
  if (!Number.isFinite(free) || free >= cfg.underGb) return { short: false, free, removed: [], kept: [] };
  const idleMs = cfg.idleHours * H;
  const cands = []; const kept = []; const removed = [];
  for (const l of await laneProposals({ root, env, now, idleMs })) {
    if (!l.stale) kept.push({ what: l.path, why: l.why });
    else if (!l.landed) kept.push({ what: l.path, why: 'its work has not landed (its task is not done, its branch not merged)' });
    else cands.push({ kind: 'lane', what: l.path, dir: l.dir, agent: l.agent, last: l.last, why: l.why });
  }
  try { await engineCandidates(root, idleMs, now, cands, kept); } catch {}
  const { removeLaneCopy } = await import('./worktree.mjs');
  const { measureTree } = await import('./lane-disk.mjs');
  // Landed copies first, then paused tasks' copies (their work lives on a branch, so it costs a checkout to get back); oldest first in each.
  for (const c of cands.sort((a, b) => (c2(a) - c2(b)) || a.last - b.last)) {
    const now2 = freeGb();
    if (Number.isFinite(now2) && now2 >= cfg.underGb) { kept.push({ what: c.what, why: `free disk is back over ${cfg.underGb} GB` }); continue; }
    const size = measureTree(c.dir, Date.now() + 10000);
    let why = c.why;
    if (c.kind === 'lane') {
      const again = (await laneProposals({ root, env, now: Date.now(), idleMs })).find((x) => x.agent === c.agent);
      if (!again?.stale || !again.landed) { kept.push({ what: c.what, why: again?.why || 'gone' }); continue; }
      removeLaneCopy(c.agent, { keepBranch: true });
    } else {
      const r = c.kind === 'engine-leftover' ? await removeLeftover({ root, task: c.task }) : c.kind === 'engine-paused' ? await removePausedCopy({ root, engine: c.engine, task: c.task, idleMs }) : (await import('./engine-clean.mjs')).removeLandedLane({ root, engine: c.engine, task: c.task });
      if (!r.removed) { kept.push({ what: c.what, why: r.why }); continue; }
      if (c.kind === 'engine-leftover') why = r.why;
    }
    if (fs.existsSync(c.dir)) { kept.push({ what: c.what, why: 'could not remove it' }); continue; }
    const msg = `Disk is short (${Math.round(free)} GB free, under ${cfg.underGb} GB): removed ${c.what} (${size.atLeast ? 'at least ' : ''}${human(size.bytes)}). Safe because ${why}; unused over ${cfg.idleHours} h; ${c.kind === 'engine-paused' ? PAUSED_NOTE : 'the branch is kept'}.`;
    removed.push({ what: c.what, bytes: size.bytes, why });
    try { emit({ type: 'disk.pruned', agent: String(by).slice(0, 60), msg: msg.slice(0, 500), meta: { what: c.what, kind: c.kind, bytes: size.bytes, why, freeGb: Math.round(free * 10) / 10, underGb: cfg.underGb } }); } catch {}
  }
  if (kept.length || removed.length) try { emit({ type: 'disk.short', agent: String(by).slice(0, 60), to: 'producer', status: removed.length ? 'ok' : 'warn', msg: `Disk is short (${Math.round(free)} GB free, under ${cfg.underGb} GB): removed ${removed.length} copy(ies), kept ${kept.length}${kept.length ? `: ${kept.slice(0, 6).map((k) => `${k.what} (${k.why})`).join('; ')}` : ''}`.slice(0, 600), meta: { free, underGb: cfg.underGb, removed: removed.length, kept: kept.length } }); } catch {}
  return { short: true, free, removed, kept };
}

/** The tasks an engine train has landed: task.train.<engine>.landed events name them in meta.lanes. */
export function engineLandedTasks(root) {
  const tasks = new Set();
  try {
    const text = fs.readFileSync(getEventPaths().primary, 'utf8');
    for (const l of text.slice(-8 * 1024 * 1024).split('\n')) {
      if (!l.includes('.landed"') || !l.includes('task.train.')) continue;
      try { for (const t of tasksOf(JSON.parse(l), 'engine')) tasks.add(t); } catch {}
    }
  } catch {}
  return tasks;
}

/**
 * Removes the worktree of an engine pass (.lanes/engine/<task>) once its pass has landed (the engine train's landed event
 * names the task): it holds a full engine checkout, several GB. Kept when it has uncommitted changes or a session is on
 * the task. Only the worktree goes (git worktree remove, from the engine repo):
 * the branch stays. { removed: [{ task, path, bytes }], kept: [{ task, path, why }] }.
 */
export async function pruneEnginePasses({ root = studioRoot(), dryRun = false, emit = emitEvent, by = 'janitor' } = {}) {
  const removed = []; const kept = [];
  const base = path.join(root, '.lanes', 'engine');
  let names = []; try { names = fs.readdirSync(base, { withFileTypes: true }).filter((e) => e.isDirectory()).map((e) => e.name); } catch {}
  if (!names.length) return { removed, kept };
  const landed = engineLandedTasks(root);
  let running = new Set();
  try { running = new Set((await import('./agent.mjs')).sessions().filter((x) => x.running && x.task).map((x) => x.task)); } catch {}
  for (const task of names) {
    const dir = path.join(base, task);
    const rel = path.relative(root, dir).split(path.sep).join('/');
    if (!landed.has(task)) { kept.push({ task, path: rel, why: 'its pass has not landed' }); continue; }
    if (running.has(task)) { kept.push({ task, path: rel, why: 'a session is on its task' }); continue; }
    if (!fs.existsSync(path.join(dir, '.git'))) { kept.push({ task, path: rel, why: 'not a git worktree' }); continue; }
    const st = git(dir, 'status', '--porcelain');
    if (st.status !== 0 || (st.stdout || '').trim()) { kept.push({ task, path: rel, why: 'it has uncommitted changes' }); continue; }
    const wl = git(dir, 'worktree', 'list', '--porcelain');
    const repo = (String(wl.stdout || '').match(/^worktree (.+)$/m) || [])[1]?.trim();
    if (!repo || samePath(repo, dir)) { kept.push({ task, path: rel, why: 'its engine repo could not be found' }); continue; }
    const bytes = dryRun ? sizeOf(dir) : 0;
    if (dryRun) { removed.push({ task, path: rel, bytes }); continue; }
    const size = sizeOf(dir);
    git(repo, 'worktree', 'remove', '--force', dir);
    if (fs.existsSync(dir)) { try { fs.rmSync(dir, { recursive: true, force: true, maxRetries: 3, retryDelay: 200 }); } catch {} }
    git(repo, 'worktree', 'prune');
    if (fs.existsSync(dir)) kept.push({ task, path: rel, why: 'could not remove it' });
    else removed.push({ task, path: rel, bytes: size });
  }
  if (removed.length) emit({ type: 'janitor.engine_pass', agent: String(by).slice(0, 60), msg: `${dryRun ? 'Would remove' : 'Removed'} ${removed.length} engine pass worktree(s) whose pass has landed (${removed.map((x) => x.task).join(', ')}), ${human(removed.reduce((n, x) => n + (x.bytes || 0), 0))}; the branches are kept`.slice(0, 400), meta: { dryRun, tasks: removed.map((x) => x.task) } });
  return { removed, kept };
}

/**
 * Lanes whose work has landed: { tasks, agents } from studio/DONE.md (tasks marked done) and lane.merged
 * events (the agent that landed, the task).
 */
export function landedLanes(root) {
  const tasks = new Set(); const agents = new Set();
  try { for (const m of fs.readFileSync(path.join(root, 'studio', 'DONE.md'), 'utf8').matchAll(/^\s*[-*]\s+\[[xX]\]\s+\*\*([A-Z]+-\d+)\*\*/gm)) tasks.add(m[1]); } catch {}
  try {
    const text = fs.readFileSync(getEventPaths().primary, 'utf8');
    for (const l of text.slice(-4 * 1024 * 1024).split('\n')) {
      if (!l.includes('"lane.merged"')) continue;
      try { const e = JSON.parse(l); if (e.type === 'lane.merged') { if (e.task) tasks.add(e.task); if (e.agent) agents.add(e.agent); } } catch {}
    }
  } catch {}
  return { tasks, agents };
}

function removeItem(root, it, env = process.env) {
  const p = it.abs ? it.path : path.join(root, it.path);
  if (it.kind === 'test-temp') {
    // Inside the system temp folder only, a real folder (not a link), with this studio's marker.
    const m = readJson(path.join(p, MARKER));
    if (!m || !m.studio || !samePath(String(m.studio), root) || fs.lstatSync(p).isSymbolicLink()) return false;
  }
  if (it.kind === 'temp-orphan') {
    // A real folder (not a link) directly in the system temp folder, still carrying one of the allowed prefixes.
    const lim = janitorLimits(env);
    if (fs.lstatSync(p).isSymbolicLink() || !lim.tempPrefixes.some((x) => path.basename(p).startsWith(x))) return false;
  }
  fs.rmSync(p, { recursive: true, force: true, maxRetries: 3, retryDelay: 200 });
  return !fs.existsSync(p);
}

/**
 * Run it. yes: delete (else a dry run); lanes: also lanes (proposals; deleted with yes + by). Returns
 * { dryRun, items, deleted, freed, lanes, lanesDeleted, kept, refused, text }.
 */
export async function runJanitor({ yes = false, lanes = false, by = '', permission = '', auto = false, env = process.env, now = Date.now(), root = studioRoot(env), emit = emitEvent } = {}) {
  const plan = janitorPlan({ root, env, now });
  const deleted = []; const failed = [];
  if (yes) {
    for (const it of plan.items) {
      try {
        if (it.kind === 'train-scratch') {
          // Re-check right before: a train may have started, or the copy gained work.
          const dir = path.join(root, it.path);
          if (liveTrain(root)) { failed.push({ ...it, why: 'a train started' }); continue; }
          const w = scratchWork(root, dir, it.branch);
          if (w.dirty || w.unique) { failed.push({ ...it, why: 'it has work now' }); continue; }
          (await import('./train.mjs')).removeScratch({ dir, branch: it.branch, name: it.name, root });
          if (fs.existsSync(dir)) { failed.push({ ...it, why: 'could not remove it' }); continue; }
        } else if (!removeItem(root, it, env)) { failed.push({ ...it, why: 'could not remove it' }); continue; }
        deleted.push(it);
      } catch (err) { failed.push({ ...it, why: err.message }); }
    }
  }
  let props = []; const lanesDeleted = []; let refused = null;
  if (lanes) {
    props = await laneProposals({ root, env, now });
    // A done task's engine worktree with a small leftover edit (saved as a patch first): the same list, the same grant.
    try { props.push(...await engineLeftovers({ root, now })); } catch {}
    try { props.push(...await pausedProposals({ root, now })); } catch {}
    const stale = props.filter((l) => l.stale);
    if (yes && stale.length) {
      const { deciderCheck } = await import('./decider.mjs');
      // The owner's delegation for exactly this action (janitor-lanes), not the one for hold.
      const d = await deciderCheck({ by, permission, env, action: 'janitor-lanes', what: 'delete lane copies' });
      if (!d.ok) refused = d.why;
      else {
        const { removeLaneCopy } = await import('./worktree.mjs');
        for (const l of stale) {
          // Re-check this one lane right before deleting it (an engine worktree: removeLeftover judges it again).
          if (l.engine) {
            const r = l.paused ? await removePausedCopy({ root, engine: l.engine, task: l.task, idleMs: (diskPruneConfig(root)?.idleHours || 1) * H }) : await removeLeftover({ root, task: l.task });
            if (!r.removed) { failed.push({ kind: 'lane', path: l.path, why: r.why }); continue; }
            l.patch = r.patch; l.why = l.paused ? `${r.why}; ${PAUSED_NOTE}` : r.why;
          } else {
            const again = (await laneProposals({ root, env, now: Date.now() })).find((x) => x.agent === l.agent);
            if (!again?.stale) { failed.push({ kind: 'lane', path: l.path, why: again?.why || 'gone' }); continue; }
            removeLaneCopy(l.agent);
          }
          if (fs.existsSync(l.dir)) failed.push({ kind: 'lane', path: l.path, why: 'could not remove it' });
          else {
            lanesDeleted.push({ ...l, decided: { by: d.by, via: d.via, recordedBy: d.recordedBy, permission: d.permission || null } });
            try { const dm = await import('./decisions-log.mjs'); dm.logDecision({ action: 'janitor-lanes', subject: l.path || l.agent, by: d.by, as: dm.asOf(d), why: l.why || 'a stale lane copy', evidence: `${l.agent}, ${Math.round((l.bytes || 0) / 1048576)} MB${l.patch ? `, patch kept at ${path.relative(root, l.patch).split(path.sep).join('/')}` : ''}`, undo: null, root }); } catch {}
          }
        }
      }
    }
  }
  // The automatic run (after a train or verify job) also removes idle lane copies: pruneIdleLanes' rule is stricter than a
  // stale proposal's (nothing unsaved or unlanded, no queued task), and it keeps the branch.
  let enginePasses = null;
  if (yes) { try { enginePasses = await pruneEnginePasses({ root, emit, by: auto ? 'janitor' : by || 'janitor' }); } catch {} }
  let pruned = null;
  if (auto && yes) { try { pruned = await pruneIdleLanes({ root, env, now, emit, by: 'janitor' }); } catch {} }
  // The janitor has time the status line has not: it writes the full size (lane copies and engine worktrees) to the cache.
  if (lanes || auto) { try { (await import('./lane-disk.mjs')).laneCopiesSize({ root, maxAgeMs: lanes ? 0 : H, capMs: 120000 }); } catch {} }
  // What the digest, status --brief and the War Room show (harness/lane-disk.mjs), kept current.
  if (lanes) {
    try { await (await import('./lane-disk.mjs')).recordProposals({ root, env, now, emit: null, props: props.filter((l) => !lanesDeleted.some((x) => x.agent === l.agent)) }); } catch {}
  }
  const freed = deleted.reduce((s, i) => s + i.bytes, 0) + lanesDeleted.reduce((s, l) => s + l.bytes, 0);
  const staleLanes = props.filter((l) => l.stale);
  if (plan.items.length || staleLanes.length || deleted.length) {
    emit({ type: 'janitor.run', agent: auto ? 'janitor' : String(by || 'janitor').slice(0, 60), status: failed.length || refused ? 'warn' : 'ok', msg: `${yes ? `Janitor freed ${human(freed)}: ${deleted.length} item(s)${lanesDeleted.length ? ` and ${lanesDeleted.length} stale lane copy(ies) (${by})` : ''}` : `Janitor dry run: ${plan.items.length} item(s), ${human(plan.bytes)} could be freed`}${staleLanes.length && !lanesDeleted.length ? `; ${staleLanes.length} stale lane copy(ies) proposed (npm run janitor -- --lanes)` : ''}${failed.length ? `; ${failed.length} kept on re-check` : ''}${refused ? `; lanes not deleted: ${refused}` : ''}`.slice(0, 600), meta: { dryRun: !yes, auto, items: plan.items.length, deleted: deleted.length, freedBytes: freed, possibleBytes: plan.bytes, byKind: Object.fromEntries([...new Set(plan.items.map((i) => i.kind))].map((k) => [k, plan.items.filter((i) => i.kind === k).length])), staleLanes: staleLanes.map((l) => l.agent), lanesDeleted: lanesDeleted.map((l) => l.agent), failed: failed.length } });
  }
  const L = [];
  L.push(yes ? `Deleted ${deleted.length} item(s)${lanesDeleted.length ? ` and ${lanesDeleted.length} stale lane copy(ies)` : ''}, freed ${human(freed)}.` : `Dry run: ${plan.items.length} item(s), ${human(plan.bytes)} could be freed${plan.items.length ? ' (npm run janitor -- --yes deletes them)' : ''}.`);
  for (const it of yes ? deleted : plan.items) L.push(`  ${yes ? 'deleted' : 'would delete'} ${it.path} (${human(it.bytes)}): ${it.why}`);
  for (const f of failed) L.push(`  kept ${f.path}: ${f.why}`);
  for (const k of plan.kept) L.push(`  kept ${k.path}: ${k.why}`);
  if (lanes) {
    const pz = staleLanes.filter((l) => l.paused);
    L.push(staleLanes.length ? `Stale lane copies (proposals; deleted only with --lanes --yes --by <name>): ${staleLanes.length}${pz.length ? `; ${pz.length} of them paused tasks' work copies, ${pz.some((l) => l.atLeast) ? 'at least ' : ''}${human(pz.reduce((n, l) => n + l.bytes, 0))} would be freed` : ''}` : 'Stale lane copies: none.');
    for (const l of props) L.push(`  ${lanesDeleted.some((x) => x.agent === l.agent) ? 'deleted' : l.stale ? 'proposed' : 'kept'} ${l.path}${l.stale ? ` (${l.atLeast ? 'at least ' : ''}${human(l.bytes)})` : ''}: ${l.why}`);
    if (refused) L.push(refused);
  }
  return { dryRun: !yes, pruned, enginePasses, items: plan.items, deleted, freed, lanes: props, lanesDeleted, kept: plan.kept, failed, refused, text: L.join('\n') };
}

/** For the disk monitor: { bytes, gb, line } (lanes not counted: they need a person). */
export function janitorEstimate({ root = studioRoot(), env = process.env } = {}) {
  let bytes = 0;
  try { bytes = janitorPlan({ root, env }).bytes; } catch {}
  return { bytes, gb: gb(bytes), line: bytes > 0 ? `the janitor can free ${gb(bytes) >= 0.1 ? `${gb(bytes)} GB` : human(bytes)} (npm run janitor -- --yes; npm run janitor -- --lanes lists stale lane copies)` : '' };
}

/** For the disk-low warning: what the paused tasks' work copies would free when disk is short: { bytes, atLeast, n } (a 10 s walk). */
export async function pausedFreeable({ root = studioRoot(), now = Date.now() } = {}) {
  const ps = await pausedProposals({ root, now, capMs: 10000 });
  return { bytes: ps.reduce((n, p) => n + p.bytes, 0), atLeast: ps.some((p) => p.atLeast), n: ps.length };
}

/**
 * For the disk-low warning (harness/machine.mjs): GB a `--yes` run would free now. A dry-run estimate only: it never
 * deletes anything, and lanes (which need a person) aren't counted. 0 when nothing can be freed or the scan fails.
 */
export function janitorFreeableGb({ root = studioRoot(), env = process.env } = {}) {
  return janitorEstimate({ root, env }).gb;
}
export const freeableGb = janitorFreeableGb;

if (process.argv[1] && path.resolve(process.argv[1]) === path.resolve(fileURLToPath(import.meta.url))) {
  const argv = process.argv.slice(2);
  const flag = flagOf(argv);
  const known = new Set(['--yes', '--lanes', '--json', '--auto', '--by', '--permission', '--root']);
  const bad = argv.filter((a, i) => a.startsWith('--') ? !known.has(a) : !['--by', '--permission', '--root'].includes(argv[i - 1]));
  if (bad.length) { console.error('Usage: npm run janitor [-- --yes] [--lanes] [--by <name> [--permission "…"]] [--json]   (a dry run without --yes)'); process.exit(2); }
  const r = await runJanitor({ yes: argv.includes('--yes'), lanes: argv.includes('--lanes'), by: flag('by') || '', permission: flag('permission') || '', auto: argv.includes('--auto'), root: flag('root') ? path.resolve(flag('root')) : studioRoot() });
  if (argv.includes('--json')) console.log(JSON.stringify({ ...r, text: undefined }, null, 2));
  else if (!argv.includes('--auto')) console.log(r.text);
  process.exit(r.refused ? 1 : 0);
}
