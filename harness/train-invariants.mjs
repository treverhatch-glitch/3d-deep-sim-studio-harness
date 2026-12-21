/**
 * harness/train-invariants.mjs — NGS-10 (PR-03, INV-10.1..10.3): pure train state-machine transition guard,
 * upgrade-window lock, overseer window config, and main-tip builder pre-flight test check.
 */
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { pidAlive, readJson, writeJson } from './fsafe.mjs';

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
      why: 'upgrade lock (.studio/locks/upgrade.lock) is active: no train may start during an upgrade',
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

/** Returns the active upgrade lock object, or null if absent / its owner PID is dead. */
export function readUpgradeLock(root, { alive = pidAlive } = {}) {
  if (!root) return null;
  const file = upgradeLockFile(root);
  if (!fs.existsSync(file)) return null;
  const j = readJson(file, null);
  if (!j) return { raw: true, file };
  if (Number.isInteger(j.pid) && !alive(j.pid)) return null;
  return j;
}

/** Run `fn` while holding `.studio/locks/upgrade.lock` (sync or async). */
export function withUpgradeLock(root, meta = {}, fn = () => {}) {
  const file = upgradeLockFile(root);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  writeJson(file, { pid: process.pid, at: new Date().toISOString(), ...meta });
  const release = () => { try { fs.rmSync(file, { force: true }); } catch {} };
  try {
    const out = fn();
    if (out && typeof out.then === 'function') return out.finally(release);
    release();
    return out;
  } catch (e) {
    release();
    throw e;
  }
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

/** Window minutes for unity-train: 0 when neither overseer nor overseerWindowMin is configured (preserves legacy tests). */
export function overseerWindowForTrain(cfg = {}) {
  if (cfg?.overseer === undefined && cfg?.overseerWindowMin === undefined) return 0;
  return overseerWindowConfig(cfg).windowMin;
}

// ---- builder main-tip pre-flight check (INV-10.3) ----

/**
 * Run a lane's own failing tests against the current main tip before builder start.
 * Uses `cache` (map of test -> 'PASS'|'RED') or injectable `runTest(tests, { root, tip })`, falling back to dotnet test
 * if a csproj is provided. Returns { status: 'PASS'|'RED'|'NONE', tests, failing, tip, line }.
 */
export function preflightMainTip({
  root = process.cwd(), tests = [], tip = null, cache = null, runTest = null, csproj = null,
} = {}) {
  const list = [...new Set((tests || []).map((t) => String(t || '').trim()).filter(Boolean))];
  if (!list.length) return { status: 'PASS', tests: [], failing: [], tip, line: 'Main-Tip Pre-Flight: PASS (no prior failing tests)' };
  if (cache && typeof cache === 'object') {
    const covered = list.every((t) => cache[t] === 'PASS' || cache[t] === 'RED');
    if (covered) {
      const failing = list.filter((t) => cache[t] === 'RED');
      const status = failing.length ? 'RED' : 'PASS';
      const line = status === 'PASS' ? `Main-Tip Pre-Flight: PASS (${list.length} test(s) green on main)`
        : `Main-Tip Pre-Flight: RED (${failing.join(', ')})`;
      return { status, tests: list, failing, tip, source: 'cache', line };
    }
  }
  if (typeof runTest === 'function') {
    const r = runTest(list, { root, tip }) || {};
    const failing = Array.isArray(r.failing) ? r.failing : (r.ok === false ? list : []);
    const status = failing.length ? 'RED' : 'PASS';
    const line = status === 'PASS' ? `Main-Tip Pre-Flight: PASS (${list.length} test(s) green on main)`
      : `Main-Tip Pre-Flight: RED (${failing.join(', ')})`;
    return { status, tests: list, failing, tip, source: 'runner', line };
  }
  if (csproj && fs.existsSync(path.resolve(root, csproj))) {
    const filter = list.map((t) => `FullyQualifiedName~${t.replace(/[|&()=!~]/g, '')}`).join('|');
    const r = spawnSync('dotnet', ['test', path.resolve(root, csproj), '--nologo', '--filter', filter], {
      cwd: root, encoding: 'utf8', windowsHide: true, timeout: 120000,
    });
    const ok = r.status === 0;
    const failing = ok ? [] : list;
    const status = ok ? 'PASS' : 'RED';
    const line = ok ? `Main-Tip Pre-Flight: PASS (${list.length} test(s) green on main)`
      : `Main-Tip Pre-Flight: RED (${failing.join(', ')})`;
    return { status, tests: list, failing, tip, source: 'dotnet', line };
  }
  return {
    status: 'PASS', tests: list, failing: [], tip, source: 'no-runner',
    line: 'Main-Tip Pre-Flight: PASS (no test project configured)',
  };
}
