/**
 * harness/train-invariants.mjs: the pure guard on train state changes, the upgrade window (.studio/locks/upgrade.lock
 * and the detached lanes refresh after an upgrade, .studio/lanes-refresh.pid.json), the overseer window's config, and
 * the check of a lane's own failing tests on main's tip.
 */
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { readJson, writeJson } from './fsafe.mjs';
import { liveAs, selfIdentity, spawnedIdentity } from './proc-identity.mjs';

export const TRAIN_INVARIANT_CODES = Object.freeze({
  NO_DUPLICATE_STAGE_ON_TIP: 'NO_DUPLICATE_STAGE_ON_TIP',
  NO_TRAIN_DURING_UPGRADE: 'NO_TRAIN_DURING_UPGRADE',
  RESPECT_RIDE_ALONE: 'RESPECT_RIDE_ALONE',
  RESPECT_AFTER_HOLDS: 'RESPECT_AFTER_HOLDS',
});

export const DEFAULT_OVERSEER_WINDOW_MIN = 12;

/** Normalize a stage+tip key for duplicate detection. */
const stageKey = (stage, tip) => `${String(stage || '').toLowerCase()}@${String(tip || '').trim()}`;

/**
 * Pure transition guard called before every train or stage start.
 * Enforces NO_DUPLICATE_STAGE_ON_TIP, NO_TRAIN_DURING_UPGRADE, RESPECT_RIDE_ALONE, RESPECT_AFTER_HOLDS.
 * Returns { ok, code, why }.
 */
export function checkTrainInvariants({
  stage = null, targetTip = null, runningStages = [], completedGreenStages = [],
  upgradeLockActive = false, batch = [], landedTasks = [], afterHolds = {},
} = {}) {
  if (upgradeLockActive) {
    return {
      ok: false, code: TRAIN_INVARIANT_CODES.NO_TRAIN_DURING_UPGRADE,
      why: 'an upgrade or its lanes refresh is running (.studio/locks/upgrade.lock, .studio/lanes-refresh.pid.json): no train starts',
    };
  }
  if (stage && targetTip) {
    const want = stageKey(stage, targetTip);
    const hasMatch = (list) => (list || []).some((e) => {
      if (typeof e === 'string') return e.toLowerCase() === want;
      return stageKey(e?.stage, e?.targetTip || e?.tip) === want;
    });
    if (hasMatch(runningStages)) {
      return {
        ok: false, code: TRAIN_INVARIANT_CODES.NO_DUPLICATE_STAGE_ON_TIP,
        why: `stage "${stage}" is already running on tip ${String(targetTip).slice(0, 8)}`,
      };
    }
    if (hasMatch(completedGreenStages)) {
      return {
        ok: false, code: TRAIN_INVARIANT_CODES.NO_DUPLICATE_STAGE_ON_TIP,
        why: `stage "${stage}" already completed green on tip ${String(targetTip).slice(0, 8)}`,
      };
    }
  }
  const lanes = Array.isArray(batch) ? batch : [];
  if (lanes.length > 1) {
    const solo = lanes.find((l) => l && (l.rideAlone === true || l.alone === true));
    if (solo) {
      return {
        ok: false, code: TRAIN_INVARIANT_CODES.RESPECT_RIDE_ALONE,
        why: `lane ${solo.task || '?'} is marked rideAlone and cannot be batched with ${lanes.length - 1} other lane(s)`,
      };
    }
  }
  const landed = new Set(Array.isArray(landedTasks) ? landedTasks : [...(landedTasks || [])]);
  for (const lane of lanes) {
    if (!lane) continue;
    const raw = [
      ...(Array.isArray(lane.afterHold) ? lane.afterHold : lane.afterHold ? [lane.afterHold] : []),
      ...(Array.isArray(lane.after) ? lane.after : lane.after ? [lane.after] : []),
      ...(lane.task && afterHolds?.[lane.task]
        ? (Array.isArray(afterHolds[lane.task]) ? afterHolds[lane.task] : [afterHolds[lane.task]]) : []),
    ].filter(Boolean);
    const missing = raw.filter((dep) => !landed.has(dep));
    if (missing.length) {
      return {
        ok: false, code: TRAIN_INVARIANT_CODES.RESPECT_AFTER_HOLDS,
        why: `lane ${lane.task || '?'} waits on unmet afterHold predecessor(s): ${missing.join(', ')}`,
      };
    }
  }
  return { ok: true, code: null, why: '' };
}

// ---- upgrade window lock (.studio/locks/upgrade.lock) ----

export const upgradeLockFile = (root) => path.join(root, '.studio', 'locks', 'upgrade.lock');

export const refreshRecordFile = (root) => path.join(root, '.studio', 'lanes-refresh.pid.json');

/** Does the process a lock names ({ pid, identity? or start/proc }) still run? */
export const holderAlive = (h) => liveAs(Number(h.pid), h.identity || (h.start || h.proc ? h : null), { eperm: true });

/** The record in a pid file while its process still runs, else null. An unreadable file counts as held: { raw: true, file }. */
function heldBy(file, alive) {
  if (!fs.existsSync(file)) return null;
  const j = readJson(file, null);
  if (!j || !Number.isInteger(j.pid)) return fs.existsSync(file) ? { raw: true, file } : null;
  return alive(j.pid, j.identity || null) ? j : null;
}

/**
 * The running upgrade ({ pid, at, ref }), or the detached lanes refresh it left running ({ refresh: true, pid, at }),
 * or null. A record is stale only when its process is gone, by its start time too (proc-identity.mjs liveAs).
 */
export function readUpgradeLock(root, { alive = liveAs } = {}) {
  if (!root) return null;
  const up = heldBy(upgradeLockFile(root), alive);
  if (up) return up;
  const re = heldBy(refreshRecordFile(root), alive);
  return re ? { ...re, refresh: true } : null;
}

/** Record the detached lanes refresh `pid` as the owner of the upgrade window from here on; the record dies with it. */
export function recordRefresh(root, pid) {
  if (!Number.isInteger(pid)) throw new Error('the lanes refresh has no process number');
  fs.mkdirSync(path.join(root, '.studio'), { recursive: true });
  writeJson(refreshRecordFile(root), { pid, identity: spawnedIdentity(pid), at: new Date().toISOString() });
}

function busy(h, file) {
  const who = h.raw ? 'its record is unreadable: delete the file if no upgrade runs' : `pid ${h.pid}, since ${h.at}`;
  const why = h.refresh ? `the lanes refresh of the last upgrade still runs (pid ${h.pid}): wait for it`
    : `another upgrade holds ${path.basename(h.file || file)} (${who})`;
  return Object.assign(new Error(why), { code: 'ELOCKBUSY', holder: h });
}

/** Create the lock file only when none is there; a dead owner's file is moved aside first. Throws ELOCKBUSY when held. */
function takeUpgradeLock(root, meta) {
  const file = upgradeLockFile(root);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const text = `${JSON.stringify({ pid: process.pid, identity: selfIdentity(), at: new Date().toISOString(), ...meta })}\n`;
  for (let i = 0; i < 3; i += 1) {
    const h = readUpgradeLock(root);
    if (h) throw busy(h, file);
    try { fs.writeFileSync(file, text, { flag: 'wx' }); return { file, text }; } catch (e) { if (e.code !== 'EEXIST') throw e; }
    if (heldBy(file, liveAs)) continue;
    const aside = `${file}.stale-${process.pid}-${i}`;
    try { fs.renameSync(file, aside); fs.rmSync(aside, { force: true }); } catch (e) { if (e.code !== 'ENOENT') throw e; }
  }
  throw busy(readUpgradeLock(root) || { raw: true }, file);
}

/** Run `fn` (sync or async) while this process holds the upgrade lock; only its own lock file is removed after. */
export function withUpgradeLock(root, meta = {}, fn = () => {}) {
  const { file, text } = takeUpgradeLock(root, meta);
  const release = () => {
    try { if (fs.readFileSync(file, 'utf8') === text) fs.rmSync(file, { force: true }); } catch (e) {
      if (e.code !== 'ENOENT') process.stderr.write(`[upgrade] ${file} was not removed (${e.message}); it lapses when this process ends\n`);
    }
  };
  let out;
  try { out = fn(); } catch (e) { release(); throw e; }
  if (out && typeof out.then === 'function') return out.finally(release);
  release();
  return out;
}

// ---- overseer window config (LIB-008) ----

/**
 * Resolve overseer window config from engines.<x>: { windowMin, ackExtendMin, maxExtendMin }.
 * Uses engines.<x>.overseer.windowMin (default 12), falling back to legacy overseerWindowMin.
 */
export function overseerWindowConfig(cfg = {}) {
  const o = cfg?.overseer && typeof cfg.overseer === 'object' ? cfg.overseer : {};
  const explicit = o.windowMin !== undefined ? Number(o.windowMin)
    : cfg?.overseerWindowMin !== undefined ? Number(cfg.overseerWindowMin) : NaN;
  const windowMin = Number.isFinite(explicit) && explicit >= 0 ? explicit : DEFAULT_OVERSEER_WINDOW_MIN;
  const ackExtendMin = Number.isFinite(Number(o.ackExtendMin)) && Number(o.ackExtendMin) > 0
    ? Number(o.ackExtendMin) : Math.max(windowMin, DEFAULT_OVERSEER_WINDOW_MIN);
  const maxExtendMin = Number.isFinite(Number(o.maxExtendMin)) && Number(o.maxExtendMin) >= 0
    ? Number(o.maxExtendMin) : 60;
  return { windowMin, ackExtendMin, maxExtendMin };
}

/** Window minutes for unity-train: 0 when neither overseer nor overseerWindowMin is configured (those trains have no window). */
export function overseerWindowForTrain(cfg = {}) {
  if (cfg?.overseer === undefined && cfg?.overseerWindowMin === undefined) return 0;
  return overseerWindowConfig(cfg).windowMin;
}

// ---- builder main-tip pre-flight check (INV-10.3) ----

/** One verdict in the shape callers print. */
function preflightVerdict(status, tests, failing, tip, source, note) {
  const said = { PASS: `PASS (${tests.length} test(s) green on main)`, RED: `RED (${failing.join(', ')})`, NOT_RUN: `not run: ${note}` };
  return { status, tests, failing, tip, source, line: `Main-Tip Pre-Flight: ${said[status]}` };
}

/**
 * A lane's own failing tests on main's tip, before its builder starts: from `cache` (test -> 'PASS'|'RED'), `runTest(tests,
 * { root, tip }) -> { ok, failing }`, or `dotnet test` of `csproj`. { status: PASS|RED|NOT_RUN, tests, failing, tip, line }:
 * with nothing that ran the tests it is NOT_RUN, never PASS.
 */
export function preflightMainTip({
  root = process.cwd(), tests = [], tip = null, cache = null, runTest = null, csproj = null,
} = {}) {
  const list = [...new Set((tests || []).map((t) => String(t || '').trim()).filter(Boolean))];
  if (!list.length) return { status: 'PASS', tests: [], failing: [], tip, line: 'Main-Tip Pre-Flight: PASS (no prior failing tests)' };
  if (cache && typeof cache === 'object' && list.every((t) => cache[t] === 'PASS' || cache[t] === 'RED')) {
    const failing = list.filter((t) => cache[t] === 'RED');
    return preflightVerdict(failing.length ? 'RED' : 'PASS', list, failing, tip, 'cache');
  }
  if (typeof runTest === 'function') {
    const r = runTest(list, { root, tip }) || {};
    const failing = Array.isArray(r.failing) ? r.failing : (r.ok === false ? list : null);
    if (!failing) return preflightVerdict(r.ok === true ? 'PASS' : 'NOT_RUN', list, [], tip, 'runner', 'the test runner gave no verdict');
    return preflightVerdict(failing.length ? 'RED' : 'PASS', list, failing, tip, 'runner');
  }
  if (csproj && fs.existsSync(path.resolve(root, csproj))) {
    const filter = list.map((t) => `FullyQualifiedName~${t.replace(/[|&()=!~]/g, '')}`).join('|');
    const r = spawnSync('dotnet', ['test', path.resolve(root, csproj), '--nologo', '--filter', filter], {
      cwd: root, encoding: 'utf8', windowsHide: true, timeout: 120000,
    });
    if (r.error || r.status === null) {
      return preflightVerdict('NOT_RUN', list, [], tip, 'dotnet', `dotnet did not finish (${r.error?.code || r.signal})`);
    }
    return preflightVerdict(r.status === 0 ? 'PASS' : 'RED', list, r.status === 0 ? [] : list, tip, 'dotnet');
  }
  return preflightVerdict('NOT_RUN', list, [], tip, 'no-runner', 'no test project configured');
}
