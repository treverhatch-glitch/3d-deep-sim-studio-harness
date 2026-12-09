#!/usr/bin/env node
/**
 * harness/heavy.mjs — the machine:heavy lock, and the load a gate's timeout is scaled for.
 *
 * Heavy work (full verify, Unity runs, 3D browser playtests) takes one of STUDIO_HEAVY_SLOTS (1) slots in <main
 * checkout>/.studio/locks/machine-heavy-<n>.lock, shared by every lane copy; STUDIO_HEAVY_SLOTS=0 turns it off.
 * node harness/heavy.mjs status [--json] | jobs [--json] | run [--kind K --wait-min M] --label <what> -- <cmd> | stop [--label <x> | --all] --by <name>
 * | start (run, detached: docs/HEAVY-JOBS.md) | wait <id> | stop <id> | wait [--min-free-gb N] [--timeout-min M] [--kind K] [--hold <label>] | release --label <label>
 * A stale holder (dead, pid reused, older than STUDIO_HEAVY_STALE_MIN, 240) is taken over; a waiter fails HEAVY_BUSY
 * after STUDIO_HEAVY_WAIT_MIN (60) and never stops a running holder. Floors: STUDIO_UNITY_MIN_FREE_GB (12),
 * STUDIO_HEAVY_RAM_FLOOR_GB, STUDIO_RAM_FLOOR_GB. Load scaling: STUDIO_CPU_BUSY_THRESHOLD,
 * STUDIO_GAME_GATE_TIMEOUT_FLOOR (1.5), STUDIO_GAME_GATE_TIMEOUT_MAX_FACTOR (3).
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn, spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { selfIdentity, spawnedIdentity, pidAlive, processGroup, listProcesses, sameProcess, processArgs } from './proc-identity.mjs';
import { DECIDER_ROLES, WORKER_NAME } from './permission.mjs';
import { emitEvent } from './event.mjs';
import { ramCheck } from './ram.mjs';
import { pushSlots } from './engine-ram.mjs';
import { parseStudioEnv } from './dotenv.mjs';
import { JOB_KINDS, machineProfile, slotsFor, budgetState, jobClaim, admit, claimOf, describeBudget, oomSignature, maxConcurrent, capGroup, unityMinFreeGb, isUnityKind, scanFreeGb, engineLineRoom, rigLive } from './heavy-budget.mjs';
import { readJson, sleepMs as sleep } from './fsafe.mjs';
import { measuredAdmit } from './run-cost.mjs';
import { studioHold, playHold, landFit, landCap, sampleJob, unknownKind, jobsList, jobsText, startJob, jobEnded, waitJob, stopJob, JOB_ID_RE } from './heavy-jobs.mjs';
import { kindNeed, peaksOf } from './heavy-kinds.mjs';
import { numPos, argAfterOf, isOff as off, num, minutesOf as mins, waitSync } from './helpers.mjs';

const PREFIX = 'machine-heavy';
const SLOT_RE = /^machine-heavy-(\d+)\.lock$/;
const span = (ms) => (ms < 120000 ? `${Math.round(ms / 1000)} s` : `${mins(ms)} min`);

/** The main checkout (lane copies share its .studio/locks), else this checkout. */
export async function heavyRoot() {
  try { return (await import('./worktree.mjs')).mainRoot(); } catch { return path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..'); }
}
export const heavyDir = (root) => path.join(root, '.studio', 'locks');

// ---- a merge train waiting for a slot goes first ----
export const TRAIN_WAIT_FILE = `${PREFIX}-train-wait.json`;
/** STUDIO_TRAIN_SLOT_PRIORITY_MIN in ms (default 15 min; 0/off: trains get no slot priority). */
export function trainSlotPriorityMs(env = process.env) {
  const v = String(env.STUDIO_TRAIN_SLOT_PRIORITY_MIN ?? '').trim();
  if (off(v)) return 0;
  return num(v, 15) * 60000;
}
const HANDOFF_MS = 15000;
const daemonFreshMs = (env) => Math.max(5 * 60000, 3 * num(env.STUDIO_SUPERVISOR_SEC, 60) * 1000);
/**
 * Leave (or refresh) the marker: a merge train waits for a machine:heavy slot. handoff: a train's check just released
 * its slot and the train's next check follows (15 s). Returns the record, or null when the priority is off. Never throws.
 */
export function markTrainWait(root, { why = '', lanes = [], handoff = false, env = process.env, now = Date.now(), train = null } = {}) {
  const limit = trainSlotPriorityMs(env);
  if (!(limit > 0)) return null;
  try {
    const dir = heavyDir(root);
    fs.mkdirSync(dir, { recursive: true });
    const f = path.join(dir, TRAIN_WAIT_FILE);
    const was = readJson(f);
    const age = was ? now - Number(was.at || 0) : 0;
    // Held for STUDIO_TRAIN_SLOT_PRIORITY_MIN at most, then as long without (builders get their turn), then again.
    if (was && !handoff && !was.handoff && age > limit && age <= 2 * limit) return null;
    const keep = was && !handoff && !was.handoff && age <= limit && now - Number(was.seen || 0) <= Number(was.ttlMs || HANDOFF_MS);
    const rec = { at: keep ? was.at : now, seen: now, ttlMs: handoff ? HANDOFF_MS : daemonFreshMs(env), handoff: Boolean(handoff), why: String(why || '').slice(0, 240), lanes: (lanes || []).slice(0, 20), train: train || null, pid: process.pid };
    const t = `${f}.${process.pid}.tmp`;
    fs.writeFileSync(t, JSON.stringify(rec));
    fs.renameSync(t, f);
    return rec;
  } catch { return null; }
}
export function clearTrainWait(root) { try { fs.rmSync(path.join(heavyDir(root), TRAIN_WAIT_FILE), { force: true }); } catch {} }
/** The marker when it still holds (fresh, within STUDIO_TRAIN_SLOT_PRIORITY_MIN), else null. */
export function trainWaiting(root, { env = process.env, now = Date.now() } = {}) {
  const limit = trainSlotPriorityMs(env);
  const f = path.join(heavyDir(root), TRAIN_WAIT_FILE);
  const w = readJson(f);
  if (!w) return null;
  // Not removed when it lapses: markTrainWait reads it to give builders their turn before it is set again.
  if (!(limit > 0) || now - Number(w.seen || 0) > Number(w.ttlMs || HANDOFF_MS) || now - Number(w.at || 0) > limit) return null;
  return w;
}
// ---- a flake triager's quiet re-run holds new heavy work back ----
// A tag gives one process more than one hold (the Line Producer's chain-breaker push beside a flake re-run).
const QUIET_HOLD_RE = /^machine-heavy-quiet-hold-(\d+)(?:-[a-z0-9][a-z0-9.-]{0,40})?\.json$/;
const holdTag = (tag) => (tag ? `-${String(tag).toLowerCase().replace(/[^a-z0-9.-]+/g, '-').replace(/^[^a-z0-9]+/, '').slice(0, 40)}` : '');
export const quietHoldFile = (root, pid = process.pid, tag = '') => path.join(heavyDir(root), `${PREFIX}-quiet-hold-${pid}${holdTag(tag)}.json`);
/**
 * Leave the hold marker (one per process and tag): from the start of the flake triager's quiet wait to the end of its
 * re-run, a waiter that isn't a game landing doesn't start. ms: the bound (STUDIO_FLAKE_HOLD_MIN; 0: no hold). tag: a
 * second hold of the same process (the chain-breaker push). Returns the record, or null (no hold). Never throws.
 */
export function markQuietHold(root, { ms = 0, why = '', owner = null, train = null, file = '', tag = '', task = null, now = Date.now() } = {}) {
  if (!(Number(ms) > 0)) return null;
  try {
    fs.mkdirSync(heavyDir(root), { recursive: true });
    const f = quietHoldFile(root, process.pid, tag);
    const rec = { pid: process.pid, identity: selfIdentity(), at: now, until: now + Number(ms), owner: owner || null, train: train || null, file: String(file || '').slice(0, 300), why: String(why || '').slice(0, 240), ...(tag ? { tag: String(tag) } : {}), ...(task ? { task: String(task) } : {}) };
    const t = `${f}.${process.pid}.tmp`;
    fs.writeFileSync(t, JSON.stringify(rec));
    fs.renameSync(t, f);
    return rec;
  } catch { return null; }
}
/** Remove this process's hold marker (never another's); tag: that hold only. */
export function clearQuietHold(root, tag = '') { try { fs.rmSync(quietHoldFile(root, process.pid, tag), { force: true }); } catch {} }
/**
 * The live hold (the newest), else null. A marker past its bound (until) or whose process is gone (pid and start
 * identity, as for a holder) is removed: a train that died never blocks heavy work.
 */
export function quietHolding(root, { now = Date.now(), skipTags = [] } = {}) {
  let live = null;
  try {
    const dir = heavyDir(root);
    for (const nm of fs.readdirSync(dir)) {
      if (!QUIET_HOLD_RE.test(nm)) continue;
      const f = path.join(dir, nm);
      const h = readJson(f);
      if (!h || !(now < Number(h.until || 0)) || holderGone(h)) { try { fs.rmSync(f, { force: true }); } catch {} continue; }
      if (h.tag && skipTags.includes(h.tag)) continue; // the engine land ignores the hold made for it
      if (!live || Number(h.at || 0) > Number(live.at || 0)) live = h;
    }
  } catch {}
  return live;
}

// ---- the machine's slot counts are read where the machine's other settings live ----
/**
 * A machine-wide count (STUDIO_HEAVY_SLOTS, STUDIO_ENGINE_SLOTS) as it stands now: { value, from }. The main checkout's
 * .env (<root>/.env, read on every look) counts too, so lowering it reaches running processes: with both set, the lower
 * wins (0 still turns the lock off), else whichever is set; value null: neither. STUDIO_HEAVY_SLOTS_LIVE=off: the
 * process's own value only.
 */
export function liveCount(root, key, env = process.env) {
  const own = num(env[key], null);
  if (off(env.STUDIO_HEAVY_SLOTS_LIVE) || !root) return { value: own, from: own === null ? null : 'env' };
  let file = null;
  try { const v = parseStudioEnv(fs.readFileSync(path.join(root, '.env'), 'utf8'))[key]; file = num(v, null); } catch {}
  if (own !== null && file !== null) return file < own ? { value: file, from: `${key}=${file} in .env (lower than this process's ${own})` } : { value: own, from: 'env' };
  if (file !== null) return { value: file, from: `${key}=${file} in .env` };
  return { value: own, from: own === null ? null : 'env' };
}
/** The game's machine:heavy slots now (liveCount of STUDIO_HEAVY_SLOTS, else computed from the scan). */
export function heavySlotsAt(root, env = process.env, profile = null) {
  const c = liveCount(root, 'STUDIO_HEAVY_SLOTS', env);
  return slotsFor(profile, c.value === null ? { ...env, STUDIO_HEAVY_SLOTS: '' } : { ...env, STUDIO_HEAVY_SLOTS: String(c.value) });
}
/**
 * The engine line: how many engine lands (an engine train's land run, harness/unity-gate.mjs) run at once beside the
 * game's work, STUDIO_ENGINE_SLOTS (default 1; live like the slots), when a machine scan shows room for one beside a game
 * job (heavy-budget.mjs engineLineRoom). Without a scan an engine land shares the game's slots and still gives way to the
 * game's train. 0 or off: no engine line; an engine land shares the game's slots and goes as a landing. 3.41 (c)
 * STUDIO_RIG_LIVE, `engine` given, STUDIO_ENGINE_SLOTS unset: what fits (heavy-jobs.mjs landFit), 1..the gate copies. */
export function engineSlotsAt(root, env = process.env, { engine = null, profile } = {}) {
  if (off(env.STUDIO_ENGINE_SLOTS) && num(env.STUDIO_ENGINE_SLOTS, null) === null) return 0;
  const c = liveCount(root, 'STUDIO_ENGINE_SLOTS', env);
  const fit = () => { try { const p = profile === undefined ? machineProfile(root, { env }) : profile; return p ? landFit(root, engine, { env, profile: p }) : 1; } catch { return 1; } };
  const base = c.value === null ? (engine && rigLive(env) ? fit() : 1) : Math.max(0, Math.floor(c.value));
  try { return pushSlots(base, root, env); } catch { return base; } // an engine push, 2 slots if the RAM allows
}
/** A live game merge train's verify holding a slot now (a landing verify that isn't an engine land), or null. */
const gameTrainVerifying = (holders) => holders.find((h) => h && h.landing && claimOf(h).kind === 'verify' && !claimOf(h).engine) || null;
const staleOf = (env) => num(env.STUDIO_HEAVY_STALE_MIN, 240) * 60000;

/** Linux: a process that has ended but whose parent hasn't collected it yet (a zombie) still answers kill(pid, 0). */
function zombie(pid) {
  if (process.platform !== 'linux') return false;
  try { const st = fs.readFileSync(`/proc/${pid}/stat`, 'utf8'); return st.slice(st.lastIndexOf(')') + 2, st.lastIndexOf(')') + 3) === 'Z'; } catch { return false; }
}
/** A holder record is live: its process runs (same start identity where the OS tells) and it isn't too old. */
export function holderLive(h, { staleMs = 240 * 60000 } = {}) {
  return Boolean(h?.pid) && pidAlive(h.pid, h.identity) && !zombie(h.pid) && !(Date.now() - Number(h.at || 0) > staleMs);
}
/** A start-ahead child (land-ahead, rules-ahead): its state files `<engine>-<name><k>.json`, the clear-all, `train cancel`'s end, and whether its process lives. */
export function aheadFiles(name) {
  const fileOf = (root, engine, k) => path.join(root, '.studio', 'engine', `${engine}-${name}${k}.json`);
  const clear = (root, engine) => { for (const k of ['', '-out', '-job']) { try { fs.rmSync(fileOf(root, engine, k), { force: true }); } catch { /* gone */ } } };
  const endWith = (endIt) => async (root, engine, why) => { const m = readJson(fileOf(root, engine, '')); if (m) await endIt(root, engine, m, readJson(fileOf(root, engine, '-out')), why); };
  return { fileOf, clear, endWith };
}
export const aheadLive = (m, o) => Boolean(m?.pid) && pidAlive(m.pid, o?.pid === m.pid ? o.identity : undefined) && holderLive({ pid: m.pid, at: Date.now() });
export const describeHolder = (h) => `${h.label || 'heavy work'}${h.owner ? ` by ${h.owner}` : ''} (pid ${h.pid}, for ${span(Date.now() - Number(h.at || 0))})`;

/** Live machine:heavy holders: [{ pid, label, owner, at, file }]. Read-only (stale files are left to a waiter). */
export function heavyHolders(root, { env = process.env } = {}) {
  const dir = heavyDir(root);
  let names = [];
  try { names = fs.readdirSync(dir); } catch { return []; }
  const out = [];
  for (const n of names) {
    if (!SLOT_RE.test(n)) continue;
    const h = readJson(path.join(dir, n));
    if (holderLive(h, { staleMs: staleOf(env) })) out.push({ ...h, file: n });
  }
  return out;
}

// ---- a holder's process tree, and killing it ----

const TREE_TOL_MS = 3000;

/** This process as a tree root: its pid, its POSIX process group when it leads one, and how its tree is killed. */
export function selfTree({ platform = process.platform, group = undefined } = {}) {
  const g = group !== undefined ? group : platform === 'win32' ? null : processGroup(process.pid);
  const own = g === process.pid ? g : null;
  return { root: process.pid, groups: own ? [own] : [], kill: platform === 'win32' ? 'taskkill /T /F <root>' : own ? 'the process group' : 'the root and its descendants' };
}

/** The holder's root process has ended (or its number is another program's now, or it is a zombie). */
export function holderGone(h) {
  return !h?.pid || !pidAlive(h.pid, h.identity) || zombie(h.pid);
}

/**
 * Which processes in `procs` (listProcesses) belong to holder `h`'s tree: { members: [pid], top: [pid] (members whose
 * parent isn't one: what taskkill /T is pointed at), groups: [pgid], rootLive }. Root alive and the same process: it
 * and its descendants. Root gone or reused: its orphans. Never this process or its ancestors.
 */
export function holderTree(h, procs, { self = process.pid } = {}) {
  const list = (procs || []).filter((p) => p && Number.isInteger(Number(p.pid)));
  const byPid = new Map(list.map((p) => [Number(p.pid), p]));
  const kids = new Map();
  for (const p of list) {
    const k = Number(p.ppid);
    if (!kids.has(k)) kids.set(k, []);
    kids.get(k).push(p);
  }
  const root = Number(h?.tree?.root || h?.pid);
  const recId = h?.tree?.root && Number(h.tree.root) !== Number(h.pid) ? h.tree.rootIdentity : h?.identity;
  const cur = byPid.get(root);
  const sameAs = cur && !cur.zombie ? sameProcess(recId, cur) : false;
  const rootLive = Boolean(cur && !cur.zombie && sameAs !== false);
  const rootStart = Number(recId?.start) || 0;
  const earliest = rootStart ? rootStart - (recId?.self ? 10000 : TREE_TOL_MS) : 0;
  const reusedAt = cur && !rootLive ? Number(cur.start) || 0 : 0;
  const members = new Set();
  const startOf = (p) => Number(p.start) || 0;
  const walk = (pid, parentStart) => {
    for (const c of kids.get(pid) || []) {
      const cp = Number(c.pid);
      if (members.has(cp) || c.zombie || cp === pid) continue;
      if (parentStart && startOf(c) && startOf(c) < parentStart - TREE_TOL_MS) continue;
      members.add(cp);
      walk(cp, startOf(c) || parentStart);
    }
  };
  if (rootLive) {
    members.add(root);
    walk(root, rootStart);
  } else {
    for (const c of kids.get(root) || []) {
      const st = startOf(c);
      if (c.zombie || (st && earliest && st < earliest) || (st && reusedAt && st >= reusedAt)) continue;
      members.add(Number(c.pid));
      walk(Number(c.pid), st);
    }
  }
  {
    // Windows: the holder's own children are recorded (tree.children). When the holder dies, Node's job object takes its
    // direct child (the shell) with it, but the shell's children break away and live on, naming the dead shell as parent: they
    // are found through the recorded child. Also while the holder runs (a full verify's gate shell that ended and left
    // children: scripts/run-gates.mjs records each gate's shell, harness/gate-spawn.mjs); a live recorded child is already in the walk above then.
    for (const [cpRaw, cRec] of Object.entries(h?.tree?.children || {})) {
      const cp = Number(cpRaw);
      if (!Number.isInteger(cp) || cp <= 0 || cp === root) continue;
      const cur2 = byPid.get(cp);
      const same = cur2 && !cur2.zombie ? sameProcess(cRec, cur2) : false;
      const cStart = Number(cRec?.start) || 0;
      if (cur2 && !cur2.zombie && same !== false) {
        if (!(cStart && startOf(cur2) && startOf(cur2) < cStart - TREE_TOL_MS)) { members.add(cp); walk(cp, startOf(cur2) || cStart); }
        continue;
      }
      const reused2 = cur2 ? startOf(cur2) : 0;
      for (const c of kids.get(cp) || []) {
        const st = startOf(c);
        if (c.zombie || (st && cStart && st < cStart - TREE_TOL_MS) || (st && reused2 && st >= reused2)) continue;
        members.add(Number(c.pid));
        walk(Number(c.pid), st);
      }
    }
  }
  const groups = [];
  for (const g of [...new Set((h?.tree?.groups || []).map(Number).filter((x) => Number.isInteger(x) && x > 0))]) {
    const leader = byPid.get(g);
    if (g === root && cur && !rootLive) continue; // the root's number is another program's now
    const leaderRec = g === root ? recId : h?.tree?.groupIds?.[g];
    if (g !== root && leader && leaderRec && sameProcess(leaderRec, leader) === false) continue;
    const inG = list.filter((p) => Number(p.pgid) === g && !p.zombie && !(earliest && startOf(p) && startOf(p) < earliest));
    if (!inG.length) continue;
    groups.push(g);
    for (const p of inG) {
      members.add(Number(p.pid));
      walk(Number(p.pid), startOf(p));
    }
  }
  // Never this process or the processes it runs under.
  for (let p = self, n = 0; p && n < 64; n += 1) {
    members.delete(p);
    const rec = byPid.get(p);
    if (!rec || Number(rec.ppid) === p) break;
    p = Number(rec.ppid);
  }
  const selfGroup = byPid.get(self)?.pgid;
  const top = [...members].filter((pid) => !members.has(Number(byPid.get(pid)?.ppid)));
  return { members: [...members].sort((a, b) => a - b), top, groups: groups.filter((g) => Number(g) !== Number(selfGroup)), rootLive };
}

const safeEvent = (e) => { try { emitEvent(e); } catch {} };
const defaultSignal = (pid, sig) => { try { process.kill(pid, sig); return true; } catch { return false; } };
const defaultExec = (cmd, args) => spawnSync(cmd, args, { stdio: 'ignore', windowsHide: true, timeout: 30000 });

/**
 * Kill holder `h`'s tree and check it is gone: { members, killed, survivors, commands, rootLive }. Windows: taskkill
 * /T /F for each top member (the root while it lives, else each orphan). POSIX: SIGTERM to each group and each other
 * member, then after STUDIO_HEAVY_STOP_GRACE_MS (3000) SIGKILL to what is left. Injectable for tests: listProcs
 * (listProcesses), exec(cmd, args) (taskkill), signal(pid, sig) (process.kill), platform.
 */
export function killHolderTree(h, { listProcs = listProcesses, exec = defaultExec, signal = defaultSignal, platform = process.platform, graceMs = num(process.env.STUDIO_HEAVY_STOP_GRACE_MS, 3000), self = process.pid } = {}) {
  const t = holderTree(h, listProcs(), { self });
  const commands = [];
  if (!t.members.length) return { ...t, killed: [], survivors: [], commands };
  // The same process as before the kill (not a new one given its number): same /proc start, else start within 2 s.
  const before = new Map();
  const same = (a, b) => (a.proc && b.proc ? a.proc === b.proc : !a.start || !b.start || Math.abs(Number(a.start) - Number(b.start)) < 2000);
  const alive = () => {
    let now;
    try { now = listProcs(); } catch { return t.members; }
    const m = new Map(now.map((p) => [Number(p.pid), p]));
    return t.members.filter((pid) => { const p = m.get(pid); return p && !p.zombie && (!before.has(pid) || same(before.get(pid), p)); });
  };
  try { for (const p of listProcs()) if (t.members.includes(Number(p.pid))) before.set(Number(p.pid), p); } catch {}
  if (platform === 'win32') {
    for (const pid of t.top) { commands.push(['taskkill', '/T', '/F', '/PID', String(pid)]); exec('taskkill', ['/T', '/F', '/PID', String(pid)]); }
  } else {
    for (const g of t.groups) { commands.push(['kill', '-TERM', `-${g}`]); signal(-g, 'SIGTERM'); }
    for (const pid of t.members) { commands.push(['kill', '-TERM', String(pid)]); signal(pid, 'SIGTERM'); }
  }
  let left = alive();
  for (const t0 = Date.now(); left.length && Date.now() - t0 < graceMs; left = alive()) sleep(100);
  if (left.length) {
    if (platform === 'win32') for (const pid of left) { commands.push(['taskkill', '/T', '/F', '/PID', String(pid)]); exec('taskkill', ['/T', '/F', '/PID', String(pid)]); }
    else {
      for (const g of t.groups) { commands.push(['kill', '-KILL', `-${g}`]); signal(-g, 'SIGKILL'); }
      for (const pid of left) { commands.push(['kill', '-KILL', String(pid)]); signal(pid, 'SIGKILL'); }
    }
    for (const t0 = Date.now(); left.length && Date.now() - t0 < 5000; left = alive()) sleep(100);
  }
  return { ...t, killed: t.members.filter((p) => !left.includes(p)), survivors: left, commands };
}

/** A gone holder's leftovers, at a take (acquireHeavy): killed (STUDIO_HEAVY_REAP=off: only named). Never throws. */
function reapOrphans(h, { log = () => {}, env = process.env, ...opts } = {}) {
  try {
    if (off(env.STUDIO_HEAVY_REAP)) {
      const t = holderTree(h, (opts.listProcs || listProcesses)());
      if (t.members.length) log(`[heavy] ${describeHolder(h)} left ${t.members.length} process(es) running (pids ${t.members.join(', ')}); STUDIO_HEAVY_REAP=off: not stopped (node harness/heavy.mjs stop --all --by <name> stops them)`);
      return null;
    }
    const r = killHolderTree(h, opts);
    if (r.members.length) {
      log(`[heavy] ${describeHolder(h)} left ${r.members.length} process(es) of its tree running (pids ${r.members.join(', ')}): stopped ${r.killed.length}${r.survivors.length ? `, still running: ${r.survivors.join(', ')}` : ''}`);
      safeEvent({ type: 'heavy.reap', agent: env.STUDIO_LOCK_OWNER || 'heavy', status: r.survivors.length ? 'warn' : 'ok', msg: `machine:heavy: ${h.label || 'heavy work'} (pid ${h.pid}) was gone; ${r.killed.length} leftover process(es) of its tree stopped${r.survivors.length ? `, ${r.survivors.length} still running` : ''}`, meta: { label: h.label || null, pid: h.pid, killed: r.killed, survivors: r.survivors } });
    }
    return r;
  } catch (err) {
    log(`[heavy] couldn't check what ${describeHolder(h)} left running: ${String(err.message || err).slice(0, 120)}`);
    return null;
  }
}

/** Every machine:heavy slot record, live or not: [{ ...record, file, live }]. */
export function heavyRecords(root, { env = process.env } = {}) {
  const dir = heavyDir(root);
  let names = [];
  try { names = fs.readdirSync(dir); } catch { return []; }
  return names.filter((n) => SLOT_RE.test(n)).sort().map((n) => ({ h: readJson(path.join(dir, n)), n })).filter((x) => x.h?.pid).map(({ h, n }) => ({ ...h, file: n, live: holderLive(h, { staleMs: staleOf(env) }) }));
}

/** The worker session this is (a launched session of a role that does not decide, or a worker's name), else '' (harness/permission.mjs). */
export function workerSession(env = process.env) {
  const role = String(env.STUDIO_ROLE || '').trim();
  const owner = String(env.STUDIO_LOCK_OWNER || '').trim();
  if (role && !DECIDER_ROLES.test(role)) return `a launched ${role} session${owner ? ` (${owner})` : ''}`;
  return owner && WORKER_NAME.test(owner) ? `${owner} (a worker agent)` : '';
}

/** A worker session may not stop heavy work: why not, or ''. */
export function stopRefusal(env = process.env) {
  const w = workerSession(env);
  return w ? `${w} can't stop heavy work; a person, a Producer or Director session, or an agent outside the harness can` : '';
}

/**
 * 2.99 (b): an agent's own engine run: a worker session's, not the train's (the engine train's lock is held by this
 * process or its parent). The worker session, else '' (a person, a Producer or Director, an agent outside the harness).
 */
export function agentEngineRun(root, engine, env = process.env) {
  const who = engine ? workerSession(env) : '';
  const t = who ? readJson(path.join(heavyDir(root), `${engine}-train.lock`)) : null;
  return t?.pid && [process.pid, process.ppid].includes(Number(t.pid)) ? '' : who;
}

/** The engine's train runs now, or n lanes wait for it: { t (its lock), running, n }. */
export function trainBusy(root, engine) {
  const t = readJson(path.join(heavyDir(root), `${engine}-train.lock`));
  const running = Boolean(t?.pid) && pidAlive(t.pid, t.identity);
  const q = running ? null : readJson(path.join(root, '.studio', 'train', `${engine}-queue.json`));
  return { t, running, n: Array.isArray(q) ? q.length : 0 };
}

/**
 * 2.99 (b): the train goes first. An agent's engine run does not start while the engine's train runs or lanes wait for
 * it: why (with what to do instead), or ''. A person's run is never held back.
 */
export function trainFirst(root, engine, { env = process.env, task = '' } = {}) {
  const who = agentEngineRun(root, engine, env);
  if (!who) return '';
  const { t, running, n } = trainBusy(root, engine);
  if (!running && !n) return '';
  const id = task || '<ID>';
  return `${who} does not start an engine run while ${running ? `the ${engine} train ${t.id || ''} runs` : `${n} lane(s) wait for the ${engine} train`}: the train goes first. The train is the real verify: run npm run engine -- check --task ${id}, then npm run task -- done ${id} --train. Not a failure of your work (a person's own run is never held back)`;
}

/**
 * `heavy.mjs stop`: kill each chosen holder's tree, free its slot once its root is gone, record heavy.stop.
 * Returns { ok, code, lines, stopped: [{ label, pid, killed, survivors, freed }] }.
 */
export function stopHeavy(root, { label = null, pid = null, all = false, by = '', env = process.env, ...opts } = {}) {
  const lines = [];
  const refused = stopRefusal(env);
  if (refused) return { ok: false, code: 3, lines: [`[heavy] stop refused: ${refused}`], stopped: [] };
  if (!String(by || '').trim()) return { ok: false, code: 2, lines: ['[heavy] stop: say who stops it: --by <name>'], stopped: [] };
  let list;
  try { list = opts.listProcs ? opts.listProcs() : listProcesses(); } catch (err) { return { ok: false, code: 1, lines: [`[heavy] stop: couldn't list the processes: ${String(err.message || err).slice(0, 120)}`], stopped: [] }; }
  const recs = heavyRecords(root, { env }).map((r) => ({ r, t: holderTree(r, list, { self: opts.self || process.pid }) })).filter(({ r, t }) => r.live || t.members.length);
  const want = label ? String(label).toLowerCase() : null;
  let pick = pid ? recs.filter(({ r }) => Number(r.pid) === Number(pid)) : want ? recs.filter(({ r }) => String(r.label || '').toLowerCase() === want) : recs;
  if (want && !pick.length) pick = recs.filter(({ r }) => String(r.label || '').toLowerCase().includes(want));
  const shown = (xs) => xs.map(({ r }) => `${describeHolder(r)}${r.live ? '' : ' (gone; its tree still runs)'}`).join('; ');
  if (!pick.length) return { ok: false, code: 1, lines: [recs.length ? `[heavy] stop: no machine:heavy holder matches "${label}"; holding: ${shown(recs)}` : '[heavy] stop: machine:heavy is free; nothing to stop'], stopped: [] };
  if (pick.length > 1 && !all) return { ok: false, code: 1, lines: [`[heavy] stop: ${pick.length} holders match (${shown(pick)}); name one with --label or stop them all with --all`], stopped: [] };
  const stopped = [];
  for (const { r } of pick) {
    const k = killHolderTree(r, { ...opts, listProcs: opts.listProcs || (() => listProcesses()) });
    let freed = false;
    if (waitSync(() => holderGone(r), opts.goneMs ?? 5000)) { // 3.51 (f8): a killed root can take a moment to go
      const f = path.join(heavyDir(root), r.file);
      try { const cur = readJson(f); if (cur?.pid === r.pid && cur.at === r.at) fs.rmSync(f, { force: true }); freed = !fs.existsSync(f) || readJson(f)?.pid !== r.pid; } catch {}
    }
    stopped.push({ label: r.label || null, pid: r.pid, killed: k.killed, survivors: k.survivors, freed, commands: k.commands });
    lines.push(`[heavy] stopped ${describeHolder(r)} for ${by}: ${k.killed.length} process(es) of its tree killed (${r.tree?.kill || 'its root and descendants'})${k.killed.length ? `: pids ${k.killed.join(', ')}` : ''}${k.survivors.length ? `; still running: ${k.survivors.join(', ')}` : ''}; ${freed ? 'its machine:heavy slot is free' : 'its slot is still held'}`);
    safeEvent({ type: 'heavy.stop', agent: by, status: k.survivors.length ? 'warn' : 'ok', msg: `machine:heavy: ${by} stopped ${r.label || 'heavy work'} (pid ${r.pid}): ${k.killed.length} process(es) killed${k.survivors.length ? `, ${k.survivors.length} still running` : ''}${freed ? ', slot freed' : ''}`.slice(0, 400), meta: { by, recordedBy: env.STUDIO_LOCK_OWNER || null, label: r.label || null, pid: r.pid, owner: r.owner || null, killed: k.killed, survivors: k.survivors, freed } });
  }
  const bad = stopped.filter((x) => x.survivors.length || !x.freed);
  return { ok: !bad.length, code: bad.length ? 1 : 0, lines, stopped };
}

/**
 * POSIX: run this script again as the leader of a process group of its own and wait for it (its exit code), so every
 * process it starts can be killed with its group. null when not needed: Windows, already a group leader, inside a
 * parent's machine:heavy hold, STUDIO_HEAVY_SLOTS=0, or STUDIO_HEAVY_OWN_GROUP=off. Signals it gets go on to the
 * group.
 */
export async function heavyOwnGroup({ env = process.env, argv = process.argv.slice(1) } = {}) {
  if (process.platform === 'win32' || off(env.STUDIO_HEAVY_OWN_GROUP)) return null;
  const hr = await heavyRoot();
  if (!(heavySlotsAt(hr, env) > 0)) return null;
  if (env.STUDIO_HEAVY_REEXEC && env.STUDIO_HEAVY_REEXEC === String(process.ppid)) return null;
  if (heldByParent(heavyDir(hr), env)) return null;
  const g = processGroup(process.pid);
  if (g === null || g === process.pid) return null;
  const child = spawn(process.execPath, [...process.execArgv, ...argv], { windowsHide: true, stdio: 'inherit', detached: true, env: { ...env, STUDIO_HEAVY_REEXEC: String(process.pid) } });
  const fwd = (sig) => () => { try { process.kill(-child.pid, sig); } catch {} };
  const sigs = ['SIGINT', 'SIGTERM', 'SIGHUP'].map((s) => [s, fwd(s)]);
  for (const [s, f] of sigs) process.on(s, f);
  return new Promise((resolve) => {
    child.on('error', () => resolve(1));
    child.on('exit', (code, sig) => {
      for (const [s, f] of sigs) process.off(s, f);
      resolve(code ?? (sig ? 128 + (os.constants.signals[sig] || 1) : 1));
    });
  });
}

/** STUDIO_HEAVY_HELD="<lock file>:<pid>": a parent of this process holds machine:heavy (and still does). */
function heldByParent(dir, env) {
  const m = String(env.STUDIO_HEAVY_HELD || '').match(/^(machine-heavy-\d+\.lock):(\d+)$/);
  if (!m) return null;
  const h = readJson(path.join(dir, m[1]));
  return h && Number(h.pid) === Number(m[2]) && holderLive(h, { staleMs: staleOf(env) }) ? h : null;
}

/** The claim of the machine:heavy hold this process runs inside (STUDIO_HEAVY_HELD), or null. */
export function heldClaim(root, env = process.env) {
  try { const h = heldByParent(heavyDir(root), env); return h?.claim ? { ...h.claim, label: h.claim.label || h.label, holderPid: h.pid } : null; } catch { return null; }
}

/**
 * Take a machine:heavy slot (sync; waits). Returns { release(), held, waitedMs, claim, skipped?, inside? }. Throws
 * HEAVY_BUSY when the wait limit passes. While held, STUDIO_HEAVY_HELD names the slot so child processes don't wait.
 * The claim must fit the last scan's free RAM, GPU and CPU, and a slot be free; waiters queue (a landing first). 2.96
 * (a) measure { engine, kind }: measured admission (run-cost.mjs) replaces the claim's RAM/CPU and the floors.
 */
export function acquireHeavy(root, label, { log = () => {}, env = process.env, owner = null, freemem = undefined, kind = 'heavy', claim: givenClaim = null, machine = undefined, ramGb, vramGb, gpuOnly, minFreeGb = undefined, floorWhy = null, waitMin = undefined, engine = null, measure = null, floorNow = null, studio = null } = {}) {
  const profileNow = () => { try { return machineProfile(root, { env, machine }); } catch { return null; } };
  let profile = profileNow();
  // The slot count as it stands now (heavySlotsAt: the main checkout's .env counts too), looked at again each poll.
  let n = heavySlotsAt(root, env, profile);
  const none = { release: () => {}, update: () => false, held: null, waitedMs: 0, claim: null };
  if (!(n > 0)) return { ...none, skipped: true };
  const dir = heavyDir(root);
  fs.mkdirSync(dir, { recursive: true });
  const parent = heldByParent(dir, env);
  if (parent) return { ...none, inside: parent };
  const staleMs = staleOf(env);
  // waitMin (heavy.mjs wait/run --timeout-min) stands in for STUDIO_HEAVY_WAIT_MIN for this one take.
  const waitMs = (Number(waitMin) >= 0 && waitMin !== null && waitMin !== '' ? Number(waitMin) : num(env.STUDIO_HEAVY_WAIT_MIN, 60)) * 60000;
  // Free memory under STUDIO_RAM_FLOOR_GB holds the start back, for at most this long (no scan only).
  const ramWaitMs = Math.min(waitMs, num(env.STUDIO_HEAVY_RAM_WAIT_MIN, 10) * 60000);
  const poll = num(env.STUDIO_HEAVY_POLL_MS, 2000);
  // A studio job (heavy-kinds.mjs) says why it waits once a minute at most.
  const remind = Math.min(num(env.STUDIO_HEAVY_REMIND_MS, 5 * 60000), studio ? 60000 : Infinity);
  const landing = String(env.STUDIO_GATE_PRIORITY || '').toLowerCase() === 'landing';
  // An engine land (an engine train's land run: opts.engine) takes the engine line (STUDIO_ENGINE_SLOTS), never a game slot,
  // and gives way to the game's merge train: it isn't a landing for the game's queue, waits while the game's train verifies,
  // and waits for the train's slot priority and for a quiet hold. Its RAM still counts. The line needs a machine scan with
  // room for both at full size (heavy-budget.mjs engineLineRoom); with none the land shares the game's slots (still giving way to the train).
  let engineSlots = engine ? engineSlotsAt(root, env, { engine, profile }) : 0;
  const engineYield = Boolean(engine) && engineSlots > 0;
  const t0 = Date.now();
  // 3.41 (c) STUDIO_RIG_LIVE: a harness kind's recorded peaks size it (heavy-budget.mjs measuredNeed); an engine land's
  // need is its floor (engine-tracks.mjs engineFloor), and the catch-all "heavy" mixes commands, so it keeps its figure.
  const peaks = rigLive(env) && !studio && !engine && kind !== 'heavy' ? peaksOf(root, kind) : null;
  const baseClaim = givenClaim || jobClaim(kind, { root, env, label, profile, state: budgetState(profile, [], { env }), ramGb, vramGb, gpuOnly, studio, peaks });
  const room = engineYield && profile ? engineLineRoom(profile, baseClaim, { root, env }) : null;
  // With no machine scan, an owner who SET STUDIO_ENGINE_SLOTS (env or .env) asked for the engine's own slot: the land takes it (a game verify never does). Unset: shares the game's slots.
  const explicitLine = engineYield && !profile && Number.isFinite(liveCount(root, 'STUDIO_ENGINE_SLOTS', env).value);
  const engineLand = Boolean(room?.ok) || explicitLine;
  if (room && !room.ok) log(`[heavy] ${label}: ${room.why}`);
  const gameLanding = landing && !engineYield;
  const withEngine = (c) => (engineLand && c ? { ...c, engine: String(engine) } : c);
  const firstClaim = withEngine(baseClaim);
  const queueFile = path.join(dir, `${PREFIX}-queue-${process.pid}.wait`);
  // owner: a train's stall watch reads it; kind, need and why: `heavy.mjs jobs` lists the waiters.
  const queueRec = { pid: process.pid, identity: selfIdentity(), at: t0, label, landing, gpuOnly: Boolean(firstClaim.gpuOnly), owner: owner || env.STUDIO_LOCK_OWNER || null, kind: firstClaim.kind, need: { ramGb: Number(firstClaim.ramGb) || 0, src: firstClaim.ramSrc || 'set' }, ...(engineLand ? { engine: String(engine) } : {}) };
  let queuedWhy = '';
  const tellQueue = (why) => { if (why === queuedWhy) return; queuedWhy = why; try { fs.writeFileSync(queueFile, JSON.stringify({ ...queueRec, why })); } catch {} };
  tellQueue('');
  let mine = null;
  let claim = firstClaim;
  let toldAt = 0;
  let toldWhy = '';
  let holders = [];
  let ram = { low: false };
  let adm = { ok: false, line: '' };
  // STUDIO_HEAVY_RAM_FLOOR_GB, when set, is heavy work's own floor; else the agents' STUDIO_RAM_FLOOR_GB (3).
  const ownFloor = env.STUDIO_HEAVY_RAM_FLOOR_GB !== undefined && env.STUDIO_HEAVY_RAM_FLOOR_GB !== '';
  const ramVar = ownFloor ? 'STUDIO_HEAVY_RAM_FLOOR_GB' : 'STUDIO_RAM_FLOOR_GB';
  const ramEnv = ownFloor ? { ...env, STUDIO_RAM_FLOOR_GB: env.STUDIO_HEAVY_RAM_FLOOR_GB } : env;
  let ramTold = false;
  // A Unity editor run (every Unity kind) waits for a free-RAM floor (STUDIO_UNITY_MIN_FREE_GB, 12, never above 60% of the RAM); minFreeGb (heavy.mjs wait/run --min-free-gb) asks for one on any kind.
  // floorNow() gives { minFreeGb, floorWhy } afresh (a land run: engine-tracks.mjs engineFloor), so a waiting run follows a tune made meanwhile.
  // floorWhy says where the floor came from; "need of <kind>" reads as a need.
  let floorCfg = { gb: 0 };
  let floorText = '';
  const readFloor = () => {
    const o = floorNow ? floorNow() : { minFreeGb, floorWhy };
    const explicitFloor = o.minFreeGb !== undefined && o.minFreeGb !== null && o.minFreeGb !== '';
    floorCfg = studio ? { gb: Number(o.minFreeGb) || 0, why: '' } : explicitFloor ? unityMinFreeGb({ env: { ...env, STUDIO_UNITY_MIN_FREE_GB: String(o.minFreeGb) }, profile }) : isUnityKind(firstClaim.kind || kind) ? unityMinFreeGb({ env, profile }) : { gb: 0 };
    floorText = `${floorCfg.gb} GB ${/^need of/.test(o.floorWhy || '') ? o.floorWhy : `floor (${o.floorWhy || (explicitFloor ? `--min-free-gb ${o.minFreeGb}` : floorCfg.why)})`}`;
  };
  readFloor();
  let floor = { low: false };
  let floorTold = 0;
  let md = null;
  let mdTold = '';
  // 2.99 (b): an agent's engine run (a land run names its engine; a Unity editor run is Unity's) waits for no train.
  const trainEngine = engine || (isUnityKind(kind) ? 'unity' : null);
  try {
    while (!mine) {
      const first = trainFirst(root, trainEngine, { env });
      if (first) throw Object.assign(new Error(`[heavy] ${label} did not start: ${first}`), { code: 'HEAVY_BUSY', trainFirst: true, holders: [] });
      profile = profileNow();
      readFloor();
      n = heavySlotsAt(root, env, profile);
      holders = collectHolders(dir, { staleMs, log, env });
      md = measure ? measuredAdmit({ root, engine: measure.engine, kind: measure.kind, label, holders, env }) : null;
      if (md && !md.decided && !md.off && md.why !== mdTold) { log(`[heavy] ${label}: ${md.why}`); mdTold = md.why; }
      if (md?.decided) ram = { low: false };
      else if (!profile) {
        try { ram = ramCheck(freemem ? { freemem } : {}, ramEnv); } catch { ram = { low: false }; }
      } else ram = { low: false };
      const ramWhy = ram.low ? `free memory is ${ram.freeGb} GB, under the floor (${ramVar}=${ram.floorGb})` : '';
      if (ram.low && Date.now() - t0 >= ramWaitMs) {
        throw Object.assign(new Error(`[heavy] ${label} did not start: ${ramWhy} and stayed there for ${span(Date.now() - t0)} (STUDIO_HEAVY_RAM_WAIT_MIN). Heavy work never starts that low on memory (a Unity editor run takes 6-7 GB). Close what holds the memory (an open editor, a browser playtest) or run it again later; ${ramVar}=0 turns the check off.`), { code: 'HEAVY_BUSY', ram: true, holders });
      }
      if (ram.low && !ramTold) {
        log(`[heavy] ${label} waits: ${ramWhy}; it starts once more is free, waiting up to ${span(ramWaitMs)}`);
        ramTold = true;
        toldAt = Date.now();
      }
      if (!ram.low && ramTold) { log(`[heavy] ${label}: free memory is back over the floor (${ram.freeGb ?? '?'} GB)`); ramTold = false; }
      const state = budgetState(profile, holders, { env });
      // A verify's share of the cores also counts the lane checks running (gate slots).
      if (engineYield && rigLive(env)) engineSlots = engineSlotsAt(root, env, { engine, profile });
      claim = withEngine(givenClaim || jobClaim(kind, { root, env, label, profile, state, ramGb, vramGb, gpuOnly, studio, peaks, extraJobs: kind === 'verify' && profile ? laneCheckSlots(root, env).map(() => ({ kind: 'check', workers: null, threads: 0 })) : [] }));
      const ahead = queueAhead(dir, { landing, at: t0, gpuOnly: Boolean(profile && claim.gpuOnly), classed: Boolean(profile), staleMs, engine: engineLand });
      // An engine land gives way while the game's merge train verifies (train > builder verifies > engine).
      if (engineYield) { const tv = gameTrainVerifying(holders); if (tv) ahead.push({ pid: tv.pid || 0, label: `the game's merge train verifying (${describeHolder(tv)}): an engine land waits for it (train > builder verifies > engine; STUDIO_ENGINE_SLOTS=off lets it go beside)`, landing: true, yieldTo: true }); }
      // A merge train waiting for a slot goes ahead of every waiter that isn't a landing (CPU class).
      if (!gameLanding && !(profile && claim.gpuOnly)) { const tw = trainWaiting(root, { env }); if (tw) ahead.push({ pid: tw.pid || 0, label: `a merge train waiting for the next free slot${tw.why ? ` (${tw.why.slice(0, 120)})` : ''}; STUDIO_TRAIN_SLOT_PRIORITY_MIN`, landing: true, train: true }); }
      // A flake triager's quiet re-run is running: nothing but a landing starts (any class: quiet means quiet).
      if (!gameLanding) { const qh = quietHolding(root, engine ? { skipTags: ['engine-land'] } : {}); if (qh) ahead.push({ pid: qh.pid || 0, label: `${qh.tag ? `${qh.why || 'a quiet hold'}${qh.owner ? ` (${qh.owner})` : ''}` : `a flake check's quiet re-run${qh.file ? ` of ${qh.file}` : ''}${qh.owner ? ` by ${qh.owner}` : ''}`} holds new heavy work back until it ends (at most until ${new Date(Number(qh.until)).toISOString().slice(11, 19)} UTC, STUDIO_FLAKE_HOLD_MIN)`, landing: true, hold: true }); }
      // Measured: the claim's RAM and CPU areas and the floors give way to the measured need; the rest of admit stays.
      // 3.41 (c) STUDIO_RIG_LIVE: a land run's one-editor cap is its engine's gate copies (heavy-jobs.mjs landCap); any other
      // editor of the group still runs alone, so a land waits for one and one waits for a land (kindMax 1 below).
      const lc = claim.engine ? landCap(root, engine, claim.kind, { env }) : null;
      const grp = lc ? holders.filter((h) => capGroup(claimOf(h).kind) === capGroup(claim.kind)) : [];
      const lcLine = lc && (grp.some((h) => !claimOf(h).engine) || grp.length >= lc) ? `waiting: ${grp.length} ${capGroup(claim.kind)} job${grp.length === 1 ? '' : 's'} already running (max ${lc} land runs, one per gate copy, and none beside another editor; STUDIO_RIG_LIVE)` : '';
      adm = ahead.length ? { ok: false, area: 'queue', line: '' } : lcLine ? { ok: false, area: 'kind', line: lcLine } : admit(md?.decided ? { ...claim, ramGb: 0, cpuThreads: 0 } : claim, state, { slots: n, holders, kindMax: lc ? null : studio ? studio.max : maxConcurrent(claim.kind, { root, env }), groupMax: lc ? null : maxConcurrent(capGroup(claim.kind), { root, env }), engineSlots });
      if (studio && adm.ok) { const sh = studioHold(root, studio, { env, holders, freemem, profile }); if (sh) adm = { ok: false, area: sh.area, line: sh.why }; }
      // 3.41 (c) STUDIO_RIG_LIVE: a running Play Mode land run is kept whole (heavy-jobs.mjs playHold); it waits as a refused claim does.
      if (adm.ok && profile && rigLive(env)) { const ph = playHold(root, md?.decided ? md.needGb : claim.ramGb, { env, profile, reserve: state.reserveGb }); if (ph) adm = { ok: false, area: ph.area, line: ph.why }; }
      if (md?.decided && adm.ok) adm = md.ok ? { ...adm, line: [adm.line, md.line].filter(Boolean).join('; ') } : { ok: false, area: md.area, line: md.line };
      floor = floorCfg.gb > 0 && !md?.decided ? floorFree(floorCfg.gb, { env, freemem, profile }) : { low: false };
      if (adm.ok && !ram.low && !floor.low) {
        for (let i = 1; i <= n + 16 && !mine; i += 1) {
          const f = path.join(dir, `${PREFIX}-${i}.lock`);
          try {
            fs.writeFileSync(f, JSON.stringify({ pid: process.pid, identity: selfIdentity(), at: Date.now(), label, owner: owner || env.STUDIO_LOCK_OWNER || null, tree: selfTree(), ...(landing ? { landing: true } : {}), ...(measure ? { measure } : {}), ...(profile ? { claim } : { claim: { ...claim, unscanned: true } }), ...(profile?.mem ? { mem: profile.mem } : {}) }), { flag: 'wx' });
            mine = f;
          } catch (err) {
            if (err.code !== 'EEXIST') throw err;
          }
        }
      }
      if (mine) break;
      // Only the free-RAM floor holds it back: wait for memory, then "not run" (never a red) on timeout.
      const floorLine = floor.low ? `free RAM is ${freeSay(floor)}, under the ${floorText}` : '';
      if (floor.low && adm.ok && !ram.low) {
        if (Date.now() - t0 >= waitMs) {
          ramShort(root, label, floor, profile?.processes);
          throw Object.assign(new Error(`[heavy] NOT RUN ${label}: ${floorLine}, and it stayed there for ${span(Date.now() - t0)} (the wait limit: --timeout-min or STUDIO_HEAVY_WAIT_MIN). Not a failure of the work: it did not start, so nothing was tested. Close what holds the memory (a web verify's test workers, a browser playtest, an open editor) or run it again later${studio ? '.' : '; STUDIO_UNITY_MIN_FREE_GB=0 turns the floor off.'}`), { code: 'HEAVY_BUSY', floor: true, notRun: 'ram-floor', freeGb: floor.freeGb, floorGb: floorCfg.gb, holders });
        }
        const who = studio && holders.length ? `; running now: ${holders.map(describeHolder).join('; ')}` : '';
        if (studio) tellQueue(`${floorLine}${who}`);
        if (!floorTold || Date.now() - floorTold >= remind) { log(`[heavy] ${label} waits for memory: ${floorLine}${who}; it starts once enough is free, waiting up to ${span(waitMs)}`); floorTold = Date.now(); toldAt = floorTold; }
        sleep(poll);
        continue;
      }
      if (ram.low && !holders.length && !ahead.length) { sleep(poll); continue; }
      // With holders running, a hold or the train that also keeps this one back is named too.
      const keptBy = ahead.filter((w) => w.hold || w.yieldTo || w.train);
      const busyWith = holders.length ? `${holders.map(describeHolder).join('; ')}${keptBy.length ? `; and ${keptBy.map((w) => w.label).join(', ')}` : ''}` : ahead.length ? `${ahead.some((w) => w.hold) && !gameLanding ? 'a quiet hold on the machine' : ahead.some((w) => w.yieldTo) ? "the game's merge train" : ahead.some((w) => w.landing) && !gameLanding ? 'a landing waiting first' : 'earlier waiters'} (${ahead.map((w) => w.label).join(', ')})` : 'nobody';
      const why = [['ram', 'gpu', 'cpu', 'kind', 'pair', 'train', 'disk', 'land'].includes(adm.area) || (adm.area === 'slots' && claim?.engine) ? adm.line : '', floorLine].filter(Boolean).join('; ');
      if (Date.now() - t0 >= waitMs) {
        throw Object.assign(new Error(`[heavy] waited ${span(Date.now() - t0)} for the machine:heavy lock and it is still held: ${why ? `${why}; ` : ''}${busyWith}. ${label} did not run (it never runs on top of other heavy work). Run it again when that ends (node harness/heavy.mjs status shows the holder); STUDIO_HEAVY_WAIT_MIN sets the wait.`), { code: 'HEAVY_BUSY', holders, ...(why ? { area: adm.area } : {}) });
      }
      if (studio) tellQueue(`${why || 'the machine:heavy lock'}; held by ${busyWith}`);
      if (!toldAt || Date.now() - toldAt >= remind || (why && why !== toldWhy && (!studio || Date.now() - toldAt >= 60000))) {
        if (why) log(`[heavy] ${label} ${why}; held by ${busyWith}; waiting up to ${span(waitMs)}, which doesn't count toward its own timeouts`);
        else log(`[heavy] ${label} waits for the machine:heavy lock (${n} slot${n === 1 ? '' : 's'}, STUDIO_HEAVY_SLOTS), held by ${busyWith}${landing ? '; a landing: it takes the next free slot ahead of other waiters' : ''}; waiting up to ${span(waitMs)}, which doesn't count toward its own timeouts`);
        toldAt = Date.now();
        toldWhy = why;
      }
      sleep(poll);
    }
  } finally {
    try { fs.rmSync(queueFile, { force: true }); } catch {}
  }
  const waitedMs = Date.now() - t0;
  if (gameLanding) clearTrainWait(root); // the train has its slot (not an engine land's take)
  ramShort(root, label, null);
  if (toldAt) log(`[heavy] ${label} got the machine:heavy lock after ${Math.round(waitedMs / 1000)} s`);
  if (floorCfg.gb > 0) log(`[heavy] ${label}: free RAM ${freeSay(floor)}, over the ${floorText}`);
  if (adm.line) log(`[heavy] ${label}: ${adm.line}`);
  // One line naming the area a mostly-GPU job took and why (heavy-budget.mjs gpuAreaClaim).
  if (claim?.areaWhy) log(`[heavy] ${label} took ${claim.areaWhy}`);
  const token = `${path.basename(mine)}:${process.pid}`;
  const prevEnv = process.env.STUDIO_HEAVY_HELD;
  process.env.STUDIO_HEAVY_HELD = token;
  let released = false;
  const trainOwner = gameLanding && /^train-/.test(String(owner || env.STUDIO_LOCK_OWNER || ''));
  const release = () => {
    if (released) return;
    released = true;
    // A train's check hands its slot to the train's next check (15 s), not to a builder's verify.
    if (trainOwner) markTrainWait(root, { handoff: true, why: `${String(owner || env.STUDIO_LOCK_OWNER)} just ran a check`, env, train: String(owner || env.STUDIO_LOCK_OWNER).replace(/^train-/, '') });
    try { if (readJson(mine)?.pid === process.pid) fs.rmSync(mine, { force: true }); } catch {}
    if (process.env.STUDIO_HEAVY_HELD === token) { if (prevEnv === undefined) delete process.env.STUDIO_HEAVY_HELD; else process.env.STUDIO_HEAVY_HELD = prevEnv; }
  };
  // Add to the record while held (heavy.mjs run adds its command's process group to the tree).
  const update = (fn) => {
    if (released) return false;
    try {
      const cur = readJson(mine);
      if (cur?.pid !== process.pid) return false;
      fs.writeFileSync(mine, JSON.stringify(fn(cur)));
      return true;
    } catch { return false; }
  };
  return { release, update, held: path.basename(mine), waitedMs, claim, ...(profile?.mem ? { mem: profile.mem } : {}) };
}

/**
 * Free RAM now against a floor: { low, freeGb, floorGb, src }. The live figure (harness/ram.mjs ramCheck: os.freemem, and
 * on Windows the commit headroom of a machine scan at most 2 x STUDIO_MACHINE_SAMPLE_S old); test hooks: freemem /
 * STUDIO_TEST_FREEMEM_MB, else STUDIO_TEST_MACHINE's free figure. Never throws (unknown: not low).
 */
export function floorFree(floorGb, { env = process.env, freemem = undefined, profile = null } = {}) {
  const t = env.STUDIO_TEST_FREEMEM_MB;
  if (typeof freemem !== 'function' && !(t !== undefined && t !== '') && env.STUDIO_TEST_MACHINE && profile) {
    const f = scanFreeGb(profile);
    return Number.isFinite(f) ? { low: f < floorGb, freeGb: f, floorGb, src: 'the test machine profile' } : { low: false, freeGb: null, floorGb };
  }
  try {
    const r = ramCheck({ ...(freemem ? { freemem } : {}), ...(profile ? { machine: profile } : {}) }, { ...env, STUDIO_RAM_FLOOR_GB: String(floorGb) });
    if (!Number.isFinite(r.freeGb)) return { low: false, freeGb: null, floorGb };
    const commit = r.commitHeadroomGb !== undefined && r.commitHeadroomGb < r.availableGb;
    return { low: Boolean(r.low), freeGb: r.freeGb, floorGb, ...(commit ? { src: `commit headroom; ${r.availableGb} GB available` } : { physGb: r.physGb }) };
  } catch { return { low: false, freeGb: null, floorGb }; }
}

/** "8.3 GB, 13.1 GB with standby" when standby cache counts, else "8.3 GB" and where the figure came from. */
const freeSay = (f) => (f.physGb !== undefined && f.physGb < f.freeGb ? `${f.physGb} GB, ${f.freeGb} GB with standby` : `${f.freeGb ?? '?'} GB${f.src ? ` (${f.src})` : ''}`);

/**
 * A run refused for memory (floor = the reading), counted by label in .studio/ram-short.json. The second refusal of
 * the same run sends one machine.ram.short event to the producer: the figures and the biggest processes the machine
 * scan lists (Windows only; with no list the line has none). floor null: the run started, its count is dropped.
 */
function ramShort(root, label, floor, procs = []) {
  const file = path.join(root, '.studio', 'ram-short.json');
  try {
    const all = readJson(file, {}) || {};
    const now = Date.now();
    for (const k of Object.keys(all)) if (now - Number(all[k]?.at || 0) > 6 * 3600000) delete all[k];
    if (!floor) { if (!(label in all)) return; delete all[label]; } else {
      const e = all[label] = { n: (all[label]?.n || 0) + 1, told: Boolean(all[label]?.told), at: now };
      if (e.n >= 2 && !e.told) {
        e.told = true;
        const top = (Array.isArray(procs) ? procs : []).filter((x) => Number(x?.mb) > 0).slice(0, 5).map((x) => `${x.name} ${x.mb} MB`);
        safeEvent({ type: 'machine.ram.short', agent: 'supervisor', to: 'producer', msg: `${label} was refused twice for memory: free ${freeSay(floor)}, floor ${floor.floorGb} GB${top.length ? `; biggest: ${top.join(', ')}` : ''}`.slice(0, 900), meta: { label, floorGb: floor.floorGb, freeGb: floor.freeGb, physGb: floor.physGb ?? null, processes: top } });
      }
    }
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, `${JSON.stringify(all)}\n`);
  } catch { /* the alert only */ }
}

/** The live holders in every slot file; a stale one (dead, reused pid, too old) is cleared after its tree is reaped. */
function collectHolders(dir, { staleMs, log, env }) {
  let names = [];
  try { names = fs.readdirSync(dir); } catch { return []; }
  const out = [];
  for (const nm of names.filter((x) => SLOT_RE.test(x))) {
    const f = path.join(dir, nm);
    const h = readJson(f);
    if (h && holderLive(h, { staleMs })) { out.push(h); continue; }
    // Stale (dead holder, reused pid, too old) or unreadable for more than a moment: take it over.
    if (h || Date.now() - (fs.statSync(f, { throwIfNoEntry: false })?.mtimeMs || 0) > 5000) {
      if (h) log(`[heavy] ${describeHolder(h)} is gone: its machine:heavy slot is free again`);
      // What its tree left running (a killed parent's children) goes first.
      if (h && holderGone(h)) reapOrphans(h, { log, env });
      try { if (!h || readJson(f)?.pid === h.pid) fs.rmSync(f, { force: true }); } catch {}
    } else out.push({ pid: 0, label: 'a slot being written', at: Date.now() });
  }
  return out;
}

/**
 * Live waiters ahead of this one in its class: a landing first, then first come. A dead or stale entry is removed. Engine
 * lands (engine: true) are a class of their own: a game waiter never queues behind one, and an engine land queues behind
 * earlier engine lands and behind every game landing waiting.
 */
function queueAhead(dir, { landing, at, gpuOnly, classed, staleMs, self = process.pid, engine = false }) {
  let names = [];
  try { names = fs.readdirSync(dir); } catch { return []; }
  const out = [];
  for (const nm of names) {
    const m = nm.match(/^machine-heavy-queue-(\d+)\.wait$/);
    if (!m || Number(m[1]) === self) continue;
    const f = path.join(dir, nm);
    const w = readJson(f);
    if (!w) { try { if (Date.now() - fs.statSync(f).mtimeMs > 5000) fs.rmSync(f, { force: true }); } catch {} continue; }
    if (!pidAlive(w.pid, w.identity) || zombie(w.pid) || Date.now() - Number(w.at || 0) > staleMs) { try { fs.rmSync(f, { force: true }); } catch {} continue; }
    if (Boolean(w.engine) !== Boolean(engine)) {
      if (engine && w.landing && !w.engine) out.push({ pid: w.pid, label: `${w.label} (the game's landing goes before an engine land)`, landing: true, yieldTo: true });
      continue;
    }
    if (classed && Boolean(w.gpuOnly) !== gpuOnly) continue;
    const first = (w.landing && !landing) || (Boolean(w.landing) === landing && (Number(w.at) < at || (Number(w.at) === at && Number(w.pid) < self)));
    if (first) out.push({ pid: w.pid, label: w.label, landing: Boolean(w.landing) });
  }
  return out;
}

/** Run fn under machine:heavy (a returned promise is waited for before the slot is freed). */
export function withHeavy(root, label, fn, opts = {}) {
  const lk = acquireHeavy(root, label, opts);
  let out;
  try {
    out = fn(lk);
  } catch (err) {
    lk.release();
    throw err;
  }
  if (out && typeof out.then === 'function') return out.finally(() => lk.release());
  lk.release();
  return out;
}

/** Other gate-slot holders (merge-lane.mjs withGateSlot) than this process: [{ pid, label }]. */
function otherGateSlots(root, env) {
  const dir = heavyDir(root);
  let names = [];
  try { names = fs.readdirSync(dir); } catch { return []; }
  const staleMs = num(env.STUDIO_GATE_SLOT_STALE_MIN, 120) * 60000;
  return names.filter((n) => /^gate-slot-\d+\.lock$/.test(n)).map((n) => readJson(path.join(dir, n))).filter((h) => h?.pid && h.pid !== process.pid && pidAlive(h.pid, h.identity) && Date.now() - Number(h.at || 0) <= staleMs);
}

/**
 * The lane checks running now in other processes: gate-slot holders that are not the game check of a live machine:heavy
 * holder (a full verify's own check also took a gate slot: its record names the hold, heavyHeld, so it is counted once).
 * [{ pid, label, landing, at }].
 */
export function laneCheckSlots(root, env = process.env) {
  let slots = [];
  try { slots = otherGateSlots(root, env); } catch { return []; }
  if (!slots.length) return [];
  const live = heavyHolders(root, { env });
  const covered = (g) => {
    const m = String(g.heavyHeld || '').match(/^(machine-heavy-\d+\.lock):(\d+)$/);
    return Boolean(m && live.some((h) => h.file === m[1] && Number(h.pid) === Number(m[2])));
  };
  return slots.filter((g) => !covered(g)).map((g) => ({ pid: g.pid, label: g.label || null, landing: Boolean(g.landing), at: g.at || null }));
}
/** Game checks running now in other processes (gate-slot holders): a lane's share of the budget divides by them + 1. Not a verify's own. */
export function laneChecksRunning(root, env = process.env) {
  try { return laneCheckSlots(root, env).length; } catch { return 0; }
}

// ---- what loads the machine outside the lock ----

/** Heavy programs that may run outside the lock, lower-cased: STUDIO_HEAVY_PROGRAMS (comma list; '' or off: none). */
export function heavyPrograms(env = process.env) {
  const v = env.STUDIO_HEAVY_PROGRAMS === undefined ? 'Unity.exe,Unity' : String(env.STUDIO_HEAVY_PROGRAMS);
  return off(v) ? [] : v.split(',').map((s) => s.trim().toLowerCase()).filter(Boolean);
}

/**
 * Heavy programs (heavyPrograms: a Unity editor) running outside every live machine:heavy holder's tree, and not
 * this process or one it runs under: [{ pid, cmd, start }]. Only the topmost of a program's own processes counts
 * (Unity's asset-import workers are Unity.exe children of the editor). Never throws: [] when processes can't be
 * listed. Injectable: procs (a listProcesses array) or listProcs.
 */
export function implicitHolders(root, { env = process.env, procs = null, listProcs = listProcesses, self = process.pid } = {}) {
  const names = heavyPrograms(env);
  if (!names.length) return [];
  let list;
  try { list = (procs || listProcs()).filter((p) => p && Number.isInteger(Number(p.pid))); } catch { return []; }
  const isHeavy = (p) => Boolean(p && !p.zombie && names.includes(String(p.cmd || '').toLowerCase()));
  if (!list.some(isHeavy)) return [];
  const byPid = new Map(list.map((p) => [Number(p.pid), p]));
  const covered = new Set();
  for (const h of heavyHolders(root, { env })) { try { for (const m of holderTree(h, list, { self: -1 }).members) covered.add(m); } catch {} }
  for (let p = self, k = 0; p && k < 64; k += 1) { covered.add(p); const rec = byPid.get(p); if (!rec || Number(rec.ppid) === p) break; p = Number(rec.ppid); }
  const found = list.filter((p) => isHeavy(p) && !covered.has(Number(p.pid)) && !(isHeavy(byPid.get(Number(p.ppid)))));
  // A heavy program's background service is not an editor at work (Unity Hub keeps a `Unity.exe ... serve` process alive for
  // days): those whose command line matches STUDIO_HEAVY_IGNORE_ARGS (a regex; default the `serve` word; off: none) don't
  // count. A command line that can't be read still counts.
  const ignore = heavyIgnoreArgs(env);
  const args = ignore && found.length ? processArgs(found.map((p) => p.pid), { procs: procs || null }) : {};
  return found.filter((p) => !(ignore && typeof args[Number(p.pid)] === 'string' && ignore.test(args[Number(p.pid)]))).map((p) => ({ pid: Number(p.pid), cmd: p.cmd, start: p.start || null }));
}

/** STUDIO_HEAVY_IGNORE_ARGS: a heavy program whose command line matches this (case-insensitive) is a background service, not counted; default `(^|\s)(-?-?serve|-studioService)(\s|$)` (also when empty); off: none. A bad regex counts as the default. */
export function heavyIgnoreArgs(env = process.env) {
  const v = env.STUDIO_HEAVY_IGNORE_ARGS;
  // 2.84: the harness's own editor (harness/editor-service.mjs, started with -studioService) is a background service too.
  const def = '(^|\\s)(-?-?serve|-studioService)(\\s|$)';
  if (v !== undefined && off(String(v))) return null;
  try { return new RegExp(v === undefined || String(v).trim() === '' ? def : String(v), 'i'); } catch { return new RegExp(def, 'i'); }
}
export const describeImplicit = (p) => `${p.cmd} (pid ${p.pid}${p.start ? `, for ${span(Date.now() - Number(p.start))}` : ''})`;

/**
 * How busy every core is: two os.cpus() samples `ms` apart (sync), 0..1, or null when they can't be read. Used where
 * there is no load average (Windows). Injectable: cpus (os.cpus), wait(ms).
 */
export function cpuBusy({ ms = 500, cpus = os.cpus, wait = sleep } = {}) {
  const sum = (list) => (list || []).reduce((a, c) => {
    const t = c?.times || {};
    const busy = Number(t.user || 0) + Number(t.nice || 0) + Number(t.sys || 0) + Number(t.irq || 0);
    a.idle += Number(t.idle || 0);
    a.total += busy + Number(t.idle || 0);
    return a;
  }, { idle: 0, total: 0 });
  try {
    const a = sum(cpus());
    wait(ms);
    const b = sum(cpus());
    const total = b.total - a.total;
    if (!(total > 0)) return null;
    return Math.min(1, Math.max(0, 1 - (b.idle - a.idle) / total));
  } catch { return null; }
}

/**
 * The CPU's busy fraction when it stands in for the load average: STUDIO_TEST_CPU_BUSY (or opts.cpuBusy, a number
 * or a function) when given; else, only where there is no load average (Windows, or all zeros) and no
 * STUDIO_TEST_LOADAVG, the probe (STUDIO_CPU_PROBE=off: none). { busy, load }: load is the 1-min load to use instead.
 */
function cpuOrLoad({ env, loadavg, cpuBusy: given, platform, cpus }) {
  const testBusy = given !== undefined && given !== null ? given : env.STUDIO_TEST_CPU_BUSY !== undefined && env.STUDIO_TEST_CPU_BUSY !== '' ? Number(env.STUDIO_TEST_CPU_BUSY) : null;
  const load = loadavg ?? (env.STUDIO_TEST_LOADAVG !== undefined && env.STUDIO_TEST_LOADAVG !== '' ? Number(env.STUDIO_TEST_LOADAVG) : null);
  if (testBusy !== null) {
    const b = Number(typeof testBusy === 'function' ? testBusy() : testBusy);
    return { busy: Number.isFinite(b) ? b : null, load: null };
  }
  if (load !== null) return { busy: null, load };
  const la = os.loadavg();
  if (platform !== 'win32' && la.some((x) => x > 0)) return { busy: null, load: la[0] };
  return { busy: off(env.STUDIO_CPU_PROBE) ? null : cpuBusy(cpus ? { cpus } : {}), load: null };
}

/**
 * How loaded the machine is, as a factor for a gate's timeout: 1 + 1 per other live machine:heavy holder + 1 per heavy
 * program outside the lock (a Unity editor) + 0.5 per other running gate check + the 1-minute load above 1.5 per core;
 * without a load average (Windows) the CPU busy fraction over STUDIO_CPU_BUSY_THRESHOLD (0.6) adds 0.5 up to 2. Capped
 * at STUDIO_GAME_GATE_TIMEOUT_MAX_FACTOR (3), never below 1. { factor, why, busy, busyThreshold, load, cores }.
 */
export function loadFactor(root, { env = process.env, loadavg = null, cpus = null, cpuBusy: busyGiven = null, cpuSample = null, platform = process.platform, procs = null, listProcs = undefined } = {}) {
  const dir = heavyDir(root);
  const parent = heldByParent(dir, env);
  const heavy = heavyHolders(root, { env }).filter((h) => h.pid !== process.pid && !(parent && h.pid === parent.pid));
  const slots = otherGateSlots(root, env);
  const implicit = implicitHolders(root, { env, procs, ...(listProcs ? { listProcs } : {}) });
  const { busy, load } = cpuOrLoad({ env, loadavg, cpuBusy: busyGiven, platform, cpus: cpuSample });
  const cores = cpus ?? Math.max(1, (os.availableParallelism ? os.availableParallelism() : os.cpus().length) || 1);
  const why = [];
  let f = 1;
  if (heavy.length) { f += heavy.length; why.push(`${heavy.length} other heavy job${heavy.length === 1 ? '' : 's'} running: ${heavy.map(describeHolder).join('; ')}`); }
  if (implicit.length) { f += implicit.length; why.push(`${implicit.map(describeImplicit).join('; ')} running outside the machine:heavy lock`); }
  if (slots.length) { f += 0.5 * slots.length; why.push(`${slots.length} other game check${slots.length === 1 ? '' : 's'} running (${slots.map((s) => s.label).join(', ')})`); }
  const per = Number.isFinite(load) ? load / cores : 0;
  if (per > 1.5) { f += Math.min(2, per - 1); why.push(`load ${load.toFixed(1)} on ${cores} core${cores === 1 ? '' : 's'}`); }
  const thr = Math.min(0.99, Math.max(0.05, num(env.STUDIO_CPU_BUSY_THRESHOLD, 0.6)));
  if (Number.isFinite(busy) && busy > thr) { f += Math.min(2, 0.5 + (1.5 * (busy - thr)) / (1 - thr)); why.push(`CPU ${Math.round(busy * 100)}% busy (over ${Math.round(thr * 100)}%, STUDIO_CPU_BUSY_THRESHOLD; no load average here)`); }
  const cap = maxFactor(env);
  // The readings themselves, so the gate can print them even when nothing scales the timeout.
  return { factor: Math.round(Math.min(cap, Math.max(1, f)) * 10) / 10, why: why.join('; '), busy: Number.isFinite(busy) ? busy : null, busyThreshold: thr, load: Number.isFinite(load) ? load : null, cores };
}
const maxFactor = (env) => Math.max(1, num(env.STUDIO_GAME_GATE_TIMEOUT_MAX_FACTOR, 3));

// ---- the last quiet run of each game check ----

const timesFile = (root) => path.join(root, '.studio', 'gates', 'game-gate-times.json');
/** The last passing run of `label` at load factor 1: { ms, at } or null. */
export function lastQuietTime(root, label) {
  const r = readJson(timesFile(root))?.[label];
  return r && Number(r.ms) > 0 ? { ms: Number(r.ms), at: r.at || null } : null;
}
/**
 * The last pass of `label` in self-triage's one re-run at the cap, at any load factor: { ms, at, factor } or null. It stands
 * in for the floor only while no quiet run is recorded (scaledTimeout); it is never a quiet run.
 */
export function lastPassTime(root, label) {
  const r = readJson(timesFile(root))?.[label]?.lastPass;
  return r && Number(r.ms) > 0 ? { ms: Number(r.ms), at: r.at || null, factor: Number(r.factor) || 1 } : null;
}
function writeTimes(root, label, fn) {
  if (!label) return false;
  const f = timesFile(root);
  try {
    const cur = readJson(f) || {};
    cur[label] = fn(cur[label] && typeof cur[label] === 'object' ? cur[label] : {});
    fs.mkdirSync(path.dirname(f), { recursive: true });
    const tmp = `${f}.${process.pid}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify(cur, null, 2));
    fs.renameSync(tmp, f);
    return true;
  } catch { return false; }
}
/** Record a passing run of `label` at load factor 1 (the caller decides that). Never throws. */
export function recordGateTime(root, label, ms) {
  if (!(Number(ms) > 0)) return false;
  return writeTimes(root, label, (r) => ({ ...r, ms: Math.round(Number(ms)), at: new Date().toISOString() }));
}
/** Record a pass of self-triage's re-run (any factor) as `label`'s lastPass. Never throws. */
export function recordGatePass(root, label, ms, factor = 1) {
  if (!(Number(ms) > 0)) return false;
  return writeTimes(root, label, (r) => ({ ...r, lastPass: { ms: Math.round(Number(ms)), at: new Date().toISOString(), factor: Number(factor) || 1 } }));
}

/**
 * A timeout scaled for load: { ms, base, factor, why, floor }. Never shorter than the base;
 * STUDIO_GAME_GATE_TIMEOUT_SCALE=off keeps the base. With a `label`, at least STUDIO_GAME_GATE_TIMEOUT_FLOOR (1.5; 0
 * or off: none) times that check's last quiet run (lastQuietTime), capped at STUDIO_GAME_GATE_TIMEOUT_MAX_FACTOR times
 * the base; lastPassTime stands in without one. floor is null if unused.
 */
export function scaledTimeout(base, root, { env = process.env, label = null, ...rest } = {}) {
  if (off(env.STUDIO_GAME_GATE_TIMEOUT_SCALE)) return { ms: base, base, factor: 1, why: '', floor: null, scaleOff: true, label };
  const { factor, why, busy, busyThreshold, load, cores } = loadFactor(root, { env, ...rest });
  let ms = Math.max(base, Math.round(base * factor));
  let floor = null;
  const fv = env.STUDIO_GAME_GATE_TIMEOUT_FLOOR;
  const mult = off(fv) ? 0 : num(fv, 1.5);
  const quiet = label ? lastQuietTime(root, label) : undefined;
  const lastPass = label && !quiet ? lastPassTime(root, label) : null;
  const src = mult > 0 ? quiet || lastPass : null;
  let floorMs = null;
  if (src) {
    const want = Math.round(src.ms * mult);
    const cap = Math.round(base * maxFactor(env));
    const got = Math.min(want, cap);
    floorMs = got;
    if (got > ms) {
      ms = got;
      const what = quiet ? `its last quiet run of ${Math.round(src.ms / 1000)} s` : `its last passing run of ${Math.round(src.ms / 1000)} s (self-triage's re-run at load factor ${src.factor}; no quiet run recorded yet)`;
      floor = { lastMs: src.ms, mult, capped: want > cap, from: quiet ? 'quiet' : 'last pass', why: `at least ${mult} x ${what} (STUDIO_GAME_GATE_TIMEOUT_FLOOR)${want > cap ? `, capped at ${maxFactor(env)} x the base (STUDIO_GAME_GATE_TIMEOUT_MAX_FACTOR): the check's quiet time is near its base, raise STUDIO_GAME_GATE_TIMEOUT_MS` : ''}` };
    }
  }
  return { ms, base, factor, why, floor, busy, busyThreshold, load, cores, scaleOff: false, floorMult: mult, label, quiet: label ? quiet || null : undefined, lastPass, floorMs };
}

/**
 * For a studio's own scripts before they start Unity:
 *   heavy wait [--min-free-gb N] [--timeout-min M] [--kind K]: wait for the free-RAM floor (STUDIO_UNITY_MIN_FREE_GB)
 *     and a free machine:heavy slot (default kind unity); exit 0 when both were there, 3 when the wait ran out.
 *   heavy wait --hold <label> [--hold-max-min H]: keep the slot until `heavy release --label <label>` or H min.
 */
async function heavyWaitCli(root, argv, { preOpt, floorOpts }) {
  const cmd = argv[0];
  const kind = preOpt('--kind') || 'unity';
  if (cmd === 'release') {
    const want = preOpt('--label');
    if (!want) { console.error('Usage: npm run heavy -- release --label <label>   (ends a hold made by npm run heavy -- wait --hold <label>)'); return 2; }
    const recs = heavyRecords(root).filter((r) => r.hold && r.live && String(r.label || '') === want);
    if (!recs.length) { console.error(`[heavy] release: no hold named "${want}" (npm run heavy -- status shows the holders)`); return 1; }
    for (const r of recs) {
      try { process.kill(r.pid, 'SIGTERM'); } catch {}
      const f = path.join(heavyDir(root), r.file);
      for (const t0 = Date.now(); Date.now() - t0 < 5000 && readJson(f)?.pid === r.pid && !holderGone(r);) sleep(100);
      // Windows ends the holder without its exit handler: its record is removed here once it is gone.
      if (holderGone(r)) { try { if (readJson(f)?.pid === r.pid) fs.rmSync(f, { force: true }); } catch {} }
      console.log(`[heavy] released "${want}" (pid ${r.pid}): its machine:heavy slot is ${readJson(f)?.pid === r.pid ? 'still held (the holder did not end)' : 'free'}`);
    }
    return 0;
  }
  const label = preOpt('--hold') || preOpt('--label') || 'studio script';
  const fo = floorOpts();
  if (cmd === 'hold') {
    // The background holder `wait --hold` starts: take the slot, say so in the ready file, hold until told or max.
    const ready = preOpt('--ready');
    const lines = [];
    const tell = (o) => { if (ready) { try { fs.writeFileSync(`${ready}.tmp`, JSON.stringify({ ...o, lines })); fs.renameSync(`${ready}.tmp`, ready); } catch {} } };
    let lk;
    try { lk = acquireHeavy(root, label, { log: (m) => lines.push(m), kind, ...fo }); } catch (err) {
      tell({ ok: false, code: err.code === 'HEAVY_BUSY' ? 3 : 1, why: String(err.message || err) });
      return err.code === 'HEAVY_BUSY' ? 3 : 1;
    }
    const maxMin = Math.max(1, Math.min(num(preOpt('--hold-max-min'), 120), num(process.env.STUDIO_HEAVY_STALE_MIN, 240)));
    lk.update((cur) => ({ ...cur, hold: true, holdMaxMin: maxMin }));
    tell({ ok: true, pid: process.pid, held: lk.held, inside: Boolean(lk.inside), skipped: Boolean(lk.skipped), maxMin });
    await new Promise((resolve) => {
      const t = setTimeout(resolve, maxMin * 60000);
      for (const s of ['SIGINT', 'SIGTERM', 'SIGHUP']) process.on(s, () => { clearTimeout(t); resolve(); });
    });
    lk.release();
    return 0;
  }
  if (!preOpt('--hold')) {
    // wait: both the floor and a slot, at one moment; nothing is kept.
    let lk;
    try { lk = acquireHeavy(root, label, { log: (m) => console.error(m), kind, ...fo }); } catch (err) {
      if (err.code !== 'HEAVY_BUSY') throw err;
      console.error(err.message);
      if (!/NOT RUN/.test(err.message)) console.error(`[heavy] NOT RUN ${label}: the machine:heavy lock stayed busy (exit 3: start nothing heavy now; run it again later)`);
      return 3;
    }
    lk.release();
    console.log(`[heavy] ready: ${lk.skipped ? 'machine:heavy is off (STUDIO_HEAVY_SLOTS=0)' : lk.inside ? 'this runs inside a machine:heavy hold already' : 'the free-RAM floor holds and a machine:heavy slot was free'}; nothing is held now. Start Unity under the lock: npm run heavy -- run --kind ${kind} --label "${label}" -- <command> (or wait --hold <label>, then release --label <label>)`);
    return 0;
  }
  // wait --hold: a detached holder takes the slot and keeps it after this command ends.
  fs.mkdirSync(heavyDir(root), { recursive: true });
  const ready = path.join(heavyDir(root), `machine-heavy-hold-${process.pid}-${Date.now()}.ready`);
  const pass = ['--min-free-gb', '--timeout-min', '--hold-max-min'].flatMap((k) => (preOpt(k) !== null ? [k, preOpt(k)] : []));
  const child = spawn(process.execPath, [fileURLToPath(import.meta.url), 'hold', '--hold', label, '--kind', kind, '--ready', ready, ...pass], { detached: true, stdio: 'ignore', windowsHide: true, cwd: root, env: process.env });
  child.unref();
  const waitMs = (fo.waitMin !== undefined ? fo.waitMin : num(process.env.STUDIO_HEAVY_WAIT_MIN, 60)) * 60000;
  console.error(`[heavy] ${label}: waiting for the free-RAM floor and a machine:heavy slot (up to ${span(waitMs)}); a background holder (pid ${child.pid}) keeps the slot once it has it`);
  let r = null;
  for (const t0 = Date.now(); Date.now() - t0 < waitMs + 60000; sleep(200)) {
    r = readJson(ready);
    if (r) break;
    if (!pidAlive(child.pid) || zombie(child.pid)) { r = readJson(ready); break; }
  }
  try { fs.rmSync(ready, { force: true }); } catch {}
  for (const l of r?.lines || []) console.error(l);
  if (!r) { console.error(`[heavy] NOT RUN ${label}: the background holder did not report (pid ${child.pid}); nothing is held${pidAlive(child.pid) ? ': stop it with npm run heavy -- release --label ' + label : ''}`); return 3; }
  if (!r.ok) { console.error(r.why); if (!/NOT RUN/.test(r.why)) console.error(`[heavy] NOT RUN ${label}: the machine:heavy lock stayed busy (exit 3)`); return r.code === 3 ? 3 : 1; }
  console.log(`[heavy] held: machine:heavy for "${label}" by pid ${r.pid}${r.held ? ` (${r.held})` : r.inside ? ' (inside a hold already: nothing more taken)' : r.skipped ? ' (machine:heavy is off)' : ''}. Release it when Unity ends: npm run heavy -- release --label "${label}" (it lets go by itself after ${r.maxMin} min)`);
  return 0;
}

if (process.argv[1] && path.resolve(process.argv[1]) === path.resolve(fileURLToPath(import.meta.url))) {
  const argv = process.argv.slice(2);
  const root = await heavyRoot();
  const opt = argAfterOf(argv);
  // An option before `--` only (the wrapped command's own arguments are never read as ours).
  const pre = argv.indexOf('--') >= 0 ? argv.slice(0, argv.indexOf('--')) : argv;
  const preOpt = argAfterOf(pre);
  const floorOpts = () => {
    const o = {};
    const mf = preOpt('--min-free-gb');
    if (mf !== null) { if (!(Number(mf) >= 0)) { console.error(`[heavy] --min-free-gb takes a number of GB (got "${mf}")`); process.exit(2); } o.minFreeGb = Number(mf); }
    const tm = preOpt('--timeout-min') ?? preOpt('--wait-min');
    if (tm !== null) { if (!(Number(tm) >= 0)) { console.error(`[heavy] --timeout-min takes a number of minutes (got "${tm}")`); process.exit(2); } o.waitMin = Number(tm); }
    return o;
  };
  // 3.20 (a): a detached job's wait and stop name its id.
  if (argv[0] === 'wait' && JOB_ID_RE.test(argv[1] || '')) { const r = await waitJob(root, argv[1], { timeoutMin: numPos(preOpt('--timeout-min'), null) }); console.error(r.line); process.exit(r.code); }
  if (argv[0] === 'stop' && JOB_ID_RE.test(argv[1] || '')) { const r = stopJob(root, argv[1], { by: opt('--by') || '' }); for (const l of r.lines) (r.code ? console.error : console.log)(l); process.exit(r.code); }
  if (argv[0] === 'start') {
    const sep = argv.indexOf('--');
    const cmd = sep >= 0 ? argv.slice(sep + 1) : [];
    if (!cmd.length) { console.error('Usage: npm run heavy -- start --kind <kind> --label <what> [--name <unique name>] -- <command> [args]'); process.exit(2); }
    const j = startJob(root, { heavyPath: fileURLToPath(import.meta.url), pre: pre.slice(1).filter((a, i, l) => a !== '--json' && a !== '--name' && l[i - 1] !== '--name'), cmd, kind: preOpt('--kind') || 'heavy', label: preOpt('--label') || 'heavy command', name: preOpt('--name') });
    if (j.refused) { console.error(j.refused); process.exit(1); }
    console.log(argv.includes('--json') ? JSON.stringify(j) : `[heavy] started job ${j.id} (pid ${j.pid}), detached: it waits at the door and runs without this shell; log ${j.log}. npm run heavy -- jobs | wait ${j.id} | stop ${j.id} --by <name>`);
    process.exit(j.pid ? 0 : 1);
  }
  if (argv[0] === 'wait' || argv[0] === 'hold' || argv[0] === 'release') process.exit(await heavyWaitCli(root, argv, { preOpt, floorOpts }));
  if (argv[0] === 'run') {
    const sep = argv.indexOf('--');
    const label = opt('--label') || 'heavy command';
    const cmd = sep >= 0 ? argv.slice(sep + 1) : [];
    if (!cmd.length) { console.error('Usage: node harness/heavy.mjs run --label <what> -- <command> [args]'); process.exit(2); }
    const t0Run = Date.now();
    if (JOB_ID_RE.test(process.env.STUDIO_HEAVY_JOB || '')) process.on('exit', (c) => jobEnded(root, process.env.STUDIO_HEAVY_JOB, c));
    // The job's claim: --kind (browser-playtest, gpu-playtest, blender-preview, unity, asset-roundtrip, verify, unity-bake,
    // unity-visual, build-clip; default heavy), --ram-gb / --vram-gb / --gpu-only to override it. A mostly-GPU kind takes the
    // GPU area when the scan shows a GPU (heavy-budget.mjs gpuAreaClaim).
    const kindName = opt('--kind') || 'heavy';
    const refusal = unknownKind(root, kindName, opt('--ram-gb') || opt('--vram-gb'));
    if (refusal) console.error(refusal); // it still runs, as a plain heavy job, as it did before 3.10: a studio's own scripts may name any kind
    // A studio kind (studio/game.json machine.kinds): its need, set or measured, is the memory floor it waits for.
    const sk = JOB_KINDS[kindName] ? null : kindNeed(root, kindName);
    const skOpts = sk ? { studio: sk, minFreeGb: sk.ramGb, floorWhy: `need of ${kindName} (${sk.why})` } : {};
    const claimOpts = { kind: kindName, ...skOpts, ...(opt('--ram-gb') ? { ramGb: Number(opt('--ram-gb')) } : {}), ...(opt('--vram-gb') ? { vramGb: Number(opt('--vram-gb')) } : {}), ...(argv.slice(0, sep >= 0 ? sep : argv.length).includes('--gpu-only') ? { gpuOnly: true } : {}), ...floorOpts() };
    const runOnce = async () => {
      let lk;
      try {
        lk = acquireHeavy(root, label, { log: (m) => console.error(m), ...claimOpts });
      } catch (err) {
        if (err.code !== 'HEAVY_BUSY') throw err;
        console.error(err.message);
        // One line a studio's script can match: the command did not run (exit 3), why, and nothing failed.
        if (!/NOT RUN/.test(err.message)) console.error(`[heavy] NOT RUN ${label}: ${err.floor ? 'free RAM stayed under the floor' : 'the machine:heavy lock stayed busy'} (exit 3: not a failure of the work; run it again later)`);
        process.exit(3);
      }
      // One command line, run by the shell as written (no glob of ours; quoting is the caller's). On POSIX in a process group
      // of its own (recorded in the holder's tree), so `stop` and a later take find what it started even after this process is
      // killed; on Windows taskkill /T from this process covers it.
      const posix = process.platform !== 'win32';
      const child = spawn(cmd.join(' '), { cwd: process.cwd(), shell: true, stdio: ['inherit', 'inherit', 'pipe'], windowsHide: true, detached: posix });
      // On Windows the shell itself is recorded: it dies with this process (Node's job object), its children don't.
      if (!posix && child.pid) lk.update((cur) => ({ ...cur, tree: { ...(cur.tree || {}), children: { ...(cur.tree?.children || {}), [child.pid]: spawnedIdentity(child.pid, 'cmd') } } }));
      if (posix && child.pid) lk.update((cur) => ({ ...cur, tree: { ...(cur.tree || {}), groups: [...new Set([...(cur.tree?.groups || []), child.pid])], groupIds: { ...(cur.tree?.groupIds || {}), [child.pid]: spawnedIdentity(child.pid, 'sh') }, kill: 'the process groups' } }));
      const smp = sampleJob(root, kindName, label, child.pid);
      if (smp) lk.update((cur) => ({ ...cur, job: { kind: kindName, sample: smp.file } }));
      const fwd = (sig) => () => { try { if (posix) process.kill(-child.pid, sig); else child.kill(sig); } catch {} };
      for (const s of ['SIGINT', 'SIGTERM', 'SIGHUP']) process.on(s, fwd(s));
      // stderr is passed through and its tail kept, to spot "JavaScript heap out of memory".
      let stderrTail = '';
      child.stderr?.on('data', (d) => { process.stderr.write(d); stderrTail = (stderrTail + d.toString()).slice(-8192); });
      const code = await new Promise((resolve) => {
        child.on('error', (e) => { console.error(`[heavy] could not run ${label}: ${e.message}`); resolve(1); });
        child.on('exit', (c, sig) => {
          const done = () => resolve(c ?? (sig ? 128 + (os.constants.signals[sig] || 1) : 1));
          // The last of stderr, without waiting on a grandchild that keeps the pipe open.
          if (!child.stderr || child.stderr.readableEnded) done(); else { const t = setTimeout(done, 2000); child.stderr.once('end', () => { clearTimeout(t); done(); }); }
        });
      });
      smp?.stop(code);
      lk.release();
      return { code, stderrTail };
    };
    // A job killed for memory (heavy-budget.mjs oomSignature) is queued once more, with a note, not red.
    let { code, stderrTail } = await runOnce();
    const oom = oomSignature({ status: code, stderr: stderrTail });
    if (oom && !off(process.env.STUDIO_HEAVY_OOM_RETRY)) {
      console.error(`[heavy] ${label} died out of memory (${oom}): queued once more (it waits for the budget again); STUDIO_HEAVY_OOM_RETRY=off turns this off`);
      safeEvent({ type: 'heavy.oom_retry', agent: process.env.STUDIO_LOCK_OWNER || 'heavy', status: 'warn', msg: `machine:heavy: ${label} died out of memory (${oom}); re-queued once`.slice(0, 400), meta: { label, signature: oom } });
      ({ code, stderrTail } = await runOnce());
      if (oomSignature({ status: code, stderr: stderrTail })) console.error(`[heavy] ${label} died out of memory again: not retried a second time`);
    }
    // The uniform job.done (harness/jobs.mjs) for a heavy run.
    try { (await import('./jobs.mjs')).jobDone({ kind: 'heavy', id: label, code, ms: Date.now() - t0Run, extra: { command: cmd.join(' ').slice(0, 200) } }); } catch {}
    process.exit(code);
  }
  if (argv[0] === 'jobs') {
    const jobs = jobsList(root, heavyHolders(root));
    console.log(argv.includes('--json') ? JSON.stringify(jobs) : jobsText(jobs));
    process.exit(0);
  }
  if (argv[0] === 'stop') {
    const res = stopHeavy(root, { label: opt('--label'), all: argv.includes('--all'), by: opt('--by') || '' });
    for (const l of res.lines) (res.ok ? console.log : console.error)(l);
    process.exit(res.code);
  } else {
    const holders = heavyHolders(root);
    // A gone holder whose tree still runs (only then are the processes listed).
    const left = [];
    for (const r of heavyRecords(root).filter((x) => !x.live && holderGone(x))) {
      try { const t = holderTree(r, listProcesses()); if (t.members.length) left.push({ ...r, orphans: t.members }); } catch {}
    }
    for (const r of left) console.error(`[heavy] ${describeHolder(r)} is gone but ${r.orphans.length} process(es) of its tree still run (pids ${r.orphans.join(', ')}): the next heavy take stops them, or node harness/heavy.mjs stop --all --by <name>`);
    // A Unity editor (STUDIO_HEAVY_PROGRAMS) running outside the lock is an implicit holder.
    const implicit = implicitHolders(root);
    // The budget (heavy-budget.mjs) and each holder's claim.
    const profile = machineProfile(root);
    const slots = heavySlotsAt(root, process.env, profile);
    const budget = budgetState(profile, holders);
    const claimText = (h) => { const c = claimOf(h); return `claims ${c.ramGb} GB RAM${c.gpu?.vramGb ? `, ${c.gpu.vramGb} GB VRAM` : ''}${c.area === 'gpu' ? ' (GPU area)' : c.gpuOnly ? ' (GPU only)' : ''}${c.workers ? `, ${c.workers} test workers` : ''}`; };
    if (argv.includes('--json')) console.log(JSON.stringify({ slots, holders, orphaned: left, implicit, budget }));
    else {
      console.log(holders.length ? `machine:heavy (${slots} slot${slots === 1 ? '' : 's'}): ${holders.map((h) => `${describeHolder(h)}, ${claimText(h)}${h.tree ? `, tree root ${h.tree.root} (killed with ${h.tree.kill})` : ''}`).join('; ')}; node harness/heavy.mjs stop --by <name> stops it` : `machine:heavy is free (${slots} slot${slots === 1 ? '' : 's'}, STUDIO_HEAVY_SLOTS)`);
      console.log(`budget: ${describeBudget(budget, slots)}`);
      const nJobs = jobsList(root, holders);
      if (nJobs.length) console.log(`jobs at the door: ${nJobs.filter((j) => j.state === 'running').length} running, ${nJobs.filter((j) => j.state === 'waiting').length} waiting (npm run heavy -- jobs)`);
      if (implicit.length) console.log(`implicit holder${implicit.length === 1 ? '' : 's'} (outside the lock): ${implicit.map(describeImplicit).join('; ')}: counted as heavy work when game checks scale their timeouts; heavy jobs still start beside it. Run editor batch work with node harness/heavy.mjs run --label <what> -- <command> so it takes the lock`);
    }
  }
}
