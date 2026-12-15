#!/usr/bin/env node
/**
 * harness/unity-gate.mjs — the Unity engine track's landing gate (harness side only).
 * Runs the configured land command under the machine:heavy lock (harness/heavy.mjs). Exit: 0 pass, 1 red, 2 conflict,
 * 3 refused (busy, low memory, another landing: not a failure), 4 error; anything else: error. Configured in protected
 * studio/game.json: "engines": { "unity": { "land": "<command>", "cwd", "timeoutMin": 120 } } (also "exits",
 * "landMany", "target", "gateWorktree"); the command may use {branch}, {task}, {folder}, {branches}, {target},
 * {flags}. No land command: skipped. {branch} is --branch, else the task's Unity branch (never the checked-out main).
 * node harness/unity-gate.mjs [--task T-012] [--branch <name>] [--json]  |  branch <T-ID> <branch>
 * `task done` runs it for a Unity-track task. Records: .studio/gates/unity-last.json, engine.land event,
 * studio/engine/LOG.md. Waits for STUDIO_UNITY_MIN_FREE_GB (12); an unmet floor or infrastructure abort is "not-run"
 * (exit 3).
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { runLimitedSync } from './run-limited.mjs';
import { retryHung } from './hang.mjs';
import { REPO_ROOT, emitEvent, readRecentEvents } from './event.mjs';
import { jobDone } from './jobs.mjs';
import { acquireHeavy, heavyRoot, agentEngineRun, trainFirst } from './heavy.mjs';
import { oomSignature, rigLive } from './heavy-budget.mjs';
import { readTrack, logEngine } from './engine.mjs';
import { infraAbort } from './engine-proof.mjs';
import { landWaitMin } from './engine-ram.mjs';
import { engineTarget, engineTask, engineFloor, recordDuration, readTune, tunePath, expectedMinutes } from './engine-tracks.mjs';
import { readJson } from './fsafe.mjs';
import { recordEcho } from './land-contract.mjs';
import { failingTests, failedLine } from './test-names.mjs';
import { gateConfig } from './engine-gates.mjs';
import { engineTimeouts, timeoutPatternsOf } from './timeout-rerun.mjs';
import { flagOf, gitOut, isOff, isOn, quoteArg as q, devSpeedOn } from './helpers.mjs';
import { compilerLines } from './engine-compile.mjs';
import { landKind, landScope, runSample, runNumbers, numbersText, readRun } from './run-cost.mjs';
import { stageHeadroom } from './machine.mjs';
import { sayWatchGap } from './watch-gap.mjs';

export const UNITY_EXIT = { 0: 'pass', 1: 'red', 2: 'conflict', 3: 'refused', 4: 'error' };
const WORDS = {
  pass: 'passed and landed',
  red: 'is red: a test or the build failed',
  conflict: 'found a merge conflict: the branch does not apply to the target; rebase it on the target and try again',
  refused: 'refused to start (busy: an editor open, too little memory or another landing). Not a failure of the work: try again later',
  error: 'failed to run',
  'not-run': 'did not run to the end for a reason outside the work (an infrastructure abort): not a failure of the work; try again later',
  killed: 'was killed from outside (the operating system ended it, for example a reboot): not a failure of the work; try again later',
};

/** Exit codes meaning the OS killed the land command: 0x40010004 (reboot, log-off), 0xC000013A (Ctrl+C). engines.<x>.killedExits replaces them. */
export const KILLED_EXITS = [1073807364, 3221225786];
export function killedExitsOf(cfg = {}) {
  return Array.isArray(cfg?.killedExits) ? cfg.killedExits.map(Number).filter(Number.isFinite) : KILLED_EXITS.slice();
}

/** studio/game.json engines.<engine> land settings, or null when no land command is set. */
export function unityConfig(root = REPO_ROOT, engine = 'unity') {
  const u = readJson(path.join(root, 'studio', 'game.json'))?.engines?.[engine];
  return u && typeof u.land === 'string' && u.land.trim() ? u : null;
}

/** A branch (or task) name safe to put on a shell command line as it is. */
export const safeRefName = (s) => typeof s === 'string' && /^[A-Za-z0-9][A-Za-z0-9._/-]*$/.test(s) && !s.includes('..') && !s.endsWith('.lock') && !s.endsWith('/');

/** The command that lands a list ({branches}): "landMany", else "land" if it takes {branches}; else null. */
export function landManyCommand(cfg) {
  if (!cfg) return null;
  if (typeof cfg.landMany === 'string' && cfg.landMany.includes('{branches}')) return cfg.landMany;
  return typeof cfg.land === 'string' && cfg.land.includes('{branches}') ? cfg.land : null;
}

/** The Unity track (engine/<game>/engine.json with engine "unity"), or null. */
export function unityTrack(engine = 'unity') {
  try {
    const t = readTrack();
    return t?.engine === engine ? t : null;
  } catch {
    return null;
  }
}

/** The track a task was added on (task add --track), from its task.added event. */
export function taskTrack(taskId) {
  if (!taskId) return null;
  // The engine record (.studio/engine/tasks.json) outlives the last 20000 events.
  try { const r = engineTask(taskId); if (r?.track) return r.track; } catch {}
  return readRecentEvents(20000).filter((e) => e.type === 'task.added' && e.task === taskId).pop()?.meta?.track || null;
}

// A task's Unity branch, and the names allowed into the land command.
const BRANCH_RE = /^(?!-)(?!.*\.\.)[A-Za-z0-9._\/-]{1,200}$/;
export const validBranch = (b) => typeof b === 'string' && BRANCH_RE.test(b) && !b.endsWith('/') && !b.endsWith('.lock');

/** The task's Unity branch: the last `unity-gate branch` record, else task add --branch. null when none. */
export function taskBranch(taskId) {
  if (!taskId) return null;
  try { const r = engineTask(taskId); if (r?.branch && r.from !== 'event') return r.branch; } catch {}
  const evs = readRecentEvents(20000).filter((e) => e.task === taskId && (e.type === 'task.unity_branch' || e.type === 'task.added'));
  const set = evs.filter((e) => e.type === 'task.unity_branch').pop()?.meta?.branch;
  return set || evs.filter((e) => e.type === 'task.added').pop()?.meta?.branch || null;
}

/** Record the Unity branch a task lands from (a task.unity_branch event). { ok, why }. */
export function setTaskBranch(taskId, branch, { agent = process.env.STUDIO_LOCK_OWNER || 'unity-gate' } = {}) {
  if (!/^[A-Z]+-\d+$/.test(String(taskId || ''))) return { ok: false, why: `"${taskId}" is not a task id (T-012)` };
  if (!validBranch(branch)) return { ok: false, why: `"${branch}" is not a branch name the land command can take (letters, digits, . _ / -)` };
  emitEvent({ type: 'task.unity_branch', agent, task: taskId, track: 'engine:unity', msg: `${taskId} lands from the Unity branch ${branch}`, meta: { branch } });
  return { ok: true, why: `${taskId} lands from the Unity branch ${branch}` };
}

/** 2.98 (b): the words for a lane whose tree adds nothing over the target (a train hands it back; the queue door and 2.99 an agent's own run refuse it). */
export const emptyWhy = (target) => `empty lane: nothing to land (its tree adds nothing over ${target})`;

/** 2.99 (b): an agent's own land run of `branch`: emptyWhy when its lane adds nothing over the target (as the queue door tests it), else ''. */
async function emptyLaneWhy(root, engine, task, branch) {
  const ut = await import('./unity-train.mjs');
  const s = ut.unityTrainSettings(root, engine);
  const rev = (b) => (s.error ? '' : gitOut(s.repo, 'rev-parse', '--verify', '--quiet', `refs/heads/${b}^{commit}`));
  const head = rev(branch);
  if (!head) return '';
  const c = ut.chainOnTarget(s.repo, rev(s.target), [{ task, branch, head }], 'agent-run', engine, { union: ut.unionOf(s.cfg) });
  return c.empty?.length || c.already?.length ? emptyWhy(s.target) : '';
}

/**
 * engines.<x>.agentLandMin: an agent's own land run's time limit in minutes (default 45; 0 or off: the land run's own).
 * Only where the engine lands through a train (engines.<x>.target): without one the agent's run is the verify itself.
 */
const agentLandMin = (cfg) => (!cfg?.target || isOff(cfg?.agentLandMin) ? 0 : Number(cfg?.agentLandMin) > 0 ? Number(cfg.agentLandMin) : 45);

const STATUSES = new Set(['pass', 'red', 'conflict', 'refused', 'error', 'not-run', 'killed']);
const stormSaid = new Set(); // 3.40 (s2): the engines told once that their storm rule is off

// Signs in a land command's output that the work's own tests or compile failed (then a red stays red).
const WORK_FAILED = /<test-case\b[^>]*\bresult="Failed"|\b[1-9]\d* (?:test\(s\)|tests?) failed\b|\[gate\] FAIL\b|\[engine-gate\] FAIL (?:test-failed|compile-error)\b|\bTest(?:Run)? ?Failed\b/i;
export { failingTests }; // 3.51 (f5): it lives in test-names.mjs, which the rules part runner reads too
const unXml = (x) => x.replace(/&quot;/g, '"').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&apos;/g, "'").replace(/&amp;/g, '&');

/**
 * 3.31: the files each failing test's own words name (its message and stack trace): an NUnit <test-case> body, or the
 * lines under an output's failed-test line (as failingTests) up to the next test line. A file: a path with a folder and
 * an extension, then a line number. { test: [path, 3 at most] }, 200 tests at most.
 */
export function failurePaths(text) {
  const t = String(text || '').replace(/\r\n?/g, '\n');
  const by = new Map();
  const add = (name, words) => {
    const ps = by.get(name) || [];
    if (!name || ps.length >= 3 || (!ps.length && by.size >= 200)) return;
    for (const m of String(words).matchAll(/((?:[A-Za-z]:)?[^\s:*?"<>|()[\]]*[\\/][^\s:*?"<>|()[\]\\/]+\.[A-Za-z][A-Za-z0-9]{0,7})(?::line \d|:\d|\(\d)/g)) { const p = m[1].replace(/\\/g, '/'); if (ps.length < 3 && !ps.includes(p)) ps.push(p); }
    if (ps.length) by.set(name, ps);
  };
  for (const m of t.matchAll(/<test-case\b([^>]*[^/>])?>([\s\S]*?)<\/test-case>/g)) {
    const n = /\bresult="(?:Failed|Error)"/.test(m[1] || '') && (/\bfullname="([^"]+)"/.exec(m[1]) || /\bname="([^"]+)"/.exec(m[1]))?.[1];
    if (n) add(unXml(n), unXml(m[2]));
  }
  let cur = null; let n = 0;
  for (const l of t.split('\n')) {
    const x = failedLine(l);
    if (x) { cur = x[1]; n = 0; } else if (/^\s*(?:\d+\)\s+)?(?:Passed|Skipped)\b|^\s*\[\s*(?:OK|RUN)\s*\]|<test-/.test(l)) cur = null;
    else if (cur && n++ < 40) add(cur, l);
  }
  return Object.fromEntries(by);
}

/**
/** Failing tests of an NUnit 3 results file ("Failed" or "Error"), sorted, unique. */
export function nunitFailures(text) {
  const names = new Set();
  for (const m of String(text || '').matchAll(/<test-case\b[^>]*>/g)) {
    if (!/\bresult="(?:Failed|Error)"/.test(m[0])) continue;
    const n = (/\bfullname="([^"]+)"/.exec(m[0]) || /\bname="([^"]+)"/.exec(m[0]))?.[1];
    if (n) names.add(unXml(n));
  }
  return [...names].sort();
}

/** Default results patterns when engines.unity.results is not set (relative to the gate worktree). */
export const UNITY_RESULTS = ['TestResults*.xml', 'Logs/*results*.xml', 'artifacts/*.xml'];

/**
/**
 * The results files a land run left: patterns are relative to base (the gate worktree) or absolute, either slash; `*` and
 * `?` match within one segment (no `**`). Only files modified at or after sinceMs (less 2 s) count. [{ file, mtimeMs, size }], newest first.
 */
export function resultFiles(patterns = [], { base = process.cwd(), sinceMs = 0, maxFiles = 20 } = {}) {
  const found = new Map();
  const ci = process.platform === 'win32';
  const segRe = (seg) => new RegExp(`^${seg.replace(/[.+^${}()|[\]\\]/g, '\\$&').replace(/\*/g, '.*').replace(/\?/g, '.')}$`, ci ? 'i' : '');
  for (const raw of Array.isArray(patterns) ? patterns : []) {
    const pat = String(raw || '').trim();
    if (!pat) continue;
    const abs = path.isAbsolute(pat) ? pat : path.join(base, pat);
    const parts = abs.split(/[\\/]+/);
    let dirs = [parts[0] === '' ? path.sep : `${parts[0]}${path.sep}`];
    for (let i = 1; i < parts.length && dirs.length; i += 1) {
      const seg = parts[i];
      if (!seg) continue;
      const next = [];
      for (const d of dirs) {
        if (!/[*?]/.test(seg)) { const p = path.join(d, seg); if (fs.existsSync(p)) next.push(p); continue; }
        let names = []; try { names = fs.readdirSync(d); } catch { continue; }
        const re = segRe(seg);
        for (const n of names) if (re.test(n)) next.push(path.join(d, n));
      }
      dirs = next.slice(0, 500);
    }
    for (const f of dirs) {
      let st; try { st = fs.statSync(f); } catch { continue; }
      if (!st.isFile() || st.mtimeMs < sinceMs - 2000) continue;
      found.set(path.resolve(f), { file: path.resolve(f), mtimeMs: st.mtimeMs, size: st.size });
    }
  }
  return [...found.values()].sort((a, b) => b.mtimeMs - a.mtimeMs).slice(0, Math.max(0, maxFiles));
}

/** The failing tests in results files, reading at most maxBytes in all (a larger file is skipped). */
export function resultFailures(files = [], { maxBytes = 20 * 1024 * 1024 } = {}) {
  const names = new Set();
  let left = maxBytes;
  for (const f of files) {
    if (f.size > left) continue;
    left -= f.size;
    try { for (const n of nunitFailures(fs.readFileSync(f.file, 'utf8'))) names.add(n); } catch { /* a file being written or gone: the output's names stand */ }
  }
  return [...names].sort();
}

/** The "failures" list in the land's stage report (STUDIO_LAND_RESULT), [] when none. */
export function reportFailures(file) {
  try {
    const j = file && fs.existsSync(file) ? JSON.parse(fs.readFileSync(file, 'utf8').replace(/^\uFEFF/, '')) : null;
    return Array.isArray(j?.failures) ? j.failures.filter((x) => typeof x === 'string' && x.trim()).map((x) => x.trim().slice(0, 400)).slice(0, 200) : [];
  } catch { return []; }
}

/** The source files named in compiler errors ("Assets/Tests/Foo.cs(12,5): error CS0117: …"), forward slashes, unique, 20 at most (a compile error names no test). */
export function compileErrorFiles(text) {
  const files = new Set();
  for (const l of String(text || '').replace(/\r\n?/g, '\n').split('\n')) {
    const m = /^\s*(?:\[[^\]]*\]\s*)?((?:[A-Za-z]:)?[^\s():*?"<>|][^():*?"<>|\n]*\.[A-Za-z0-9]{1,8})\(\d+,\d+\):\s*error\b/.exec(l);
    if (m) files.add(m[1].trim().replace(/\\/g, '/'));
    if (files.size >= 20) break;
  }
  return [...files];
}

/**
/** Was a red or error land run an infrastructure abort (harness/engine-proof.mjs infraAbort)? { kind, text } or null. A timeout is never one. */
export function landInfra(text, { status = null, signal = null, timedOut = false } = {}) {
  if (timedOut) return null;
  const failed = WORK_FAILED.test(String(text || ''));
  return infraAbort({ log: text, status, signal, results: failed ? { failed: 1 } : null, engine: 'unity' });
}

/**
/**
 * What each stage of a land run took, from the file named in STUDIO_LAND_RESULT (JSON { "stages" | "gates": { "<name>":
 * { "status", "seconds" } } } or a list of { name, status, seconds }) or from output lines `[land-stage] <name> <status> <seconds>`.
 * [{ name, status, seconds }] in order ([] when none); they go on the engine.land event.
 */
export function landStages(file, text = '') {
  // 3.40 (a): a stage's "total" (the tests it ran) is kept when the report gives one.
  const clean = (name, status, seconds, total) => {
    const n = String(name || '').trim().toLowerCase().replace(/[^a-z0-9._-]/g, '-').slice(0, 24);
    const sec = Number(seconds);
    if (!n) return null;
    return { name: n, status: String(status || '').trim().toLowerCase().replace(/[^a-z-]/g, '').slice(0, 12) || 'unknown', seconds: Number.isFinite(sec) && sec >= 0 ? Math.round(sec) : null, ...(Number.isInteger(total) && total >= 0 ? { total } : {}) };
  };
  let rows = [];
  try {
    const j = file && fs.existsSync(file) ? JSON.parse(fs.readFileSync(file, 'utf8').replace(/^\uFEFF/, '')) : null;
    const g = Array.isArray(j) ? j : j && typeof j === 'object' ? j.stages || j.gates : null;
    if (Array.isArray(g)) rows = g.map((x) => clean(x?.name, x?.status, x?.seconds ?? x?.durationSec, x?.total));
    else if (g && typeof g === 'object') rows = Object.entries(g).map(([k, v]) => clean(k, v?.status, v?.seconds ?? v?.durationSec, v?.total));
  } catch { rows = []; }
  rows = rows.filter(Boolean);
  if (!rows.length) for (const m of String(text || '').matchAll(/^\[land-stage\]\s+(\S+)\s+(\S+)(?:\s+([0-9.]+))?\s*$/gm)) rows.push(clean(m[1], m[2], m[3]));
  return rows.filter(Boolean).slice(0, 12);
}

/** Map a land command's exit to a result; `exits` (studio/game.json engines.unity.exits) replaces the default contract. */
export function mapUnityExit(code, { signal = null, timedOut = false, timeoutMin = null, exits = null, killedExits = KILLED_EXITS } = {}) {
  if (timedOut) return { status: 'error', why: `timed out after ${timeoutMin} min (engines.unity.timeoutMin or STUDIO_UNITY_GATE_TIMEOUT_MIN)` };
  // A kill or terminate signal the harness did not send by a time-out: killed from outside.
  if ((code === null || code === undefined) && /^(SIGKILL|SIGTERM)$/.test(String(signal || ''))) return { status: 'killed', why: `killed by ${signal} from outside (not a time-out of the harness): ${WORDS.killed}` };
  if (code === null || code === undefined) return { status: 'error', why: `stopped${signal ? ` by ${signal}` : ''} before it ended` };
  const killed = (Array.isArray(killedExits) ? killedExits : []).some((k) => Number(k) >>> 0 === Number(code) >>> 0);
  const killedWhy = () => ({ status: 'killed', why: `exited ${code} (0x${(Number(code) >>> 0).toString(16).toUpperCase()}): ${WORDS.killed} (engines.<x>.killedExits)` });
  if (exits && typeof exits === 'object') {
    const e = exits[String(code)];
    if (typeof e === 'string' && e.trim()) return { status: code === 0 ? 'pass' : 'error', why: `exited ${code}: ${e.trim()} (studio/game.json engines.unity.exits)` };
    if (e && typeof e === 'object') {
      const status = STATUSES.has(e.status) ? e.status : 'error';
      return { status, why: `exited ${code}: ${String(e.why || WORDS[status] || status).trim()} (studio/game.json engines.unity.exits)` };
    }
    if (code === 0) return { status: 'pass', why: WORDS.pass };
    if (killed) return killedWhy();
    return { status: 'error', why: `exited ${code}, which the land script's contract (studio/game.json engines.unity.exits: ${Object.keys(exits).join(', ') || 'none'}) doesn't name: see its last lines` };
  }
  if (killed && !UNITY_EXIT[code]) return killedWhy();
  const status = UNITY_EXIT[code] || 'error';
  if (!UNITY_EXIT[code]) return { status, why: `exited ${code}, which the land contract doesn't define (0 pass, 1 red, 2 conflict, 3 refused, 4 error): see its last lines` };
  return { status, why: code === 0 ? WORDS[status] : `exited ${code}: ${WORDS[status]} (the default land contract; if the script means something else by ${code}, set studio/game.json engines.unity.exits)` };
}

/**
 * How a land run takes the machine:heavy slot: the engine table's job kind, RAM and floor (unity: STUDIO_UNITY_MIN_FREE_GB),
 * the engine line (STUDIO_ENGINE_SLOTS) and the RAM wait (the Line Producer's hold, else STUDIO_ENGINE_LAND_WAIT_MIN).
 * 2.95 (b): the playtest build takes it the same way. { hroot, heavyOpts }.
 */
export async function landHeavyOpts(engine, { env = process.env, log = () => {} } = {}) {
  const et = engineTarget(engine) || engineTarget('unity');
  const hroot = await heavyRoot();
  const landWait = (() => { try { return landWaitMin(hroot, env); } catch { return undefined; } })();
  const unity = et.heavyKind === 'unity';
  // The floor is read again at every poll of a waiting run (a tune made meanwhile counts), not once here.
  const floorNow = () => { const f = engineFloor(engine, { env, kind: landKind(env) }); return (unity ? f.src : f.gb > 0) ? { minFreeGb: f.gb, floorWhy: f.from } : {}; };
  const heavyOpts = { log, env, kind: et.heavyKind, engine, floorNow, ...(landWait && !(env.STUDIO_HEAVY_WAIT_MIN) ? { waitMin: landWait } : {}), ...(unity ? {} : { ramGb: et.rig.ramGb }) };
  return { hroot, heavyOpts };
}

/**
 * Run the landing gate. { status: pass|red|conflict|refused|error|not-run|killed|skipped, ok, code, why, ms, log }.
 * onlyUnityTask: a task not on the engine's track is skipped. A busy lock is a refusal, never a throw.
 */
export async function runUnityGate({ engine = 'unity', task = null, branch = null, branches = null, label = null, env = process.env, log = () => {}, onlyUnityTask = false, only = null, timeoutMin: timeoutOverride = null, stagesBefore = [], gate = 1, onOom = null, landMeta = null } = {}) {
  // only 'compile': the train's compile-only run (STUDIO_LAND_ONLY=compile in env); it lands nothing, so no
  // engine.land event or duration. stagesBefore: the train's earlier stages, first in the report.
  const t0 = Date.now();
  let ranAt = 0;
  const probe = env.STUDIO_LAND_PROBE === '1';
  const et = engineTarget(engine) || engineTarget('unity');
  const L = et.label;
  if (task && onlyUnityTask) {
    const track = taskTrack(task);
    if (track !== `engine:${engine}`) return { status: 'skipped', ok: true, notUnity: true, why: `${task} is not on the ${L} track (${track || 'no track'})` };
  }
  // 2.90: gate k > 1 is engines.<x>.gates[k - 2] over the engine's own keys (harness/engine-gates.mjs); its files carry -g<k>.
  const cfg0 = unityConfig(REPO_ROOT, engine);
  const cfg = cfg0 && gate > 1 ? gateConfig(cfg0, gate) : cfg0;
  const gs = gate > 1 ? `-g${gate}` : '';
  const withGs = (f) => (gs ? String(f).replace(/(\.[^.]+)?$/, (x) => `${gs}${x}`) : f);
  const track = unityTrack(engine);
  if (cfg0 && !cfg) return { status: 'error', ok: false, why: `gate ${gate} is not configured (studio/game.json engines.${engine}.gates)` };
  if (!cfg) return { status: 'skipped', ok: true, why: `no ${L} land command is configured (studio/game.json "engines": { "${engine}": { "land": "<command>" } })${track ? '' : ` and there is no ${L} track`}: nothing to run` };
  // --branch, else the task's Unity branch; never the folder's checked-out branch (checked below).
  let br = branch || (task ? taskBranch(task) : null);
  // Declared before any finish(), which reads it.
  const many = Array.isArray(branches) ? branches : null;
  // engines.unity.folder, else the track's folder; a missing one is an error, never a guess.
  const folderSet = typeof cfg.folder === 'string' && cfg.folder.trim() ? cfg.folder.trim() : null;
  const folder = folderSet ? path.resolve(REPO_ROOT, folderSet) : track?.folder ? path.resolve(REPO_ROOT, track.folder) : null;
  const folderFrom = folderSet ? `studio/game.json engines.${engine}.folder` : `the ${L} track's folder (engine.json "folder")`;
  if (folder && !fs.existsSync(folder) && (folderSet || /\{folder\}/.test(cfg.land))) return finish({ status: 'error', ok: false, code: null, why: `the Unity folder ${folder} (${folderFrom}) doesn't exist: set "folder" in studio/game.json engines.unity to the Unity checkout that has the land script` });
  if (!folder && /\{folder\}/.test(cfg.land)) return finish({ status: 'error', ok: false, code: null, why: 'the land command needs {folder} and none is known: set "folder" in studio/game.json engines.unity' });
  const cwd = cfg.cwd ? path.resolve(REPO_ROOT, cfg.cwd) : folder && fs.existsSync(folder) ? folder : REPO_ROOT;
  const template = many ? landManyCommand(cfg) : cfg.land;
  if (many && !template) return finish({ status: 'error', ok: false, code: null, why: 'the land command takes one {branch}, not a list: set "landMany" (a command with {branches}) in studio/game.json engines.unity, or land one branch at a time' });
  for (const name of [...(many || []), ...(branch ? [branch] : []), ...(task ? String(task).split(',') : [])]) {
    if (!safeRefName(name)) return finish({ status: 'error', ok: false, code: null, why: `"${String(name).slice(0, 80)}" is not a plain branch or task name (letters, digits, . _ / - only): it is not put on a command line` });
  }
  if (many) br = many.length === 1 ? many[0] : null;
  if (br && !validBranch(br)) return finish({ status: 'error', ok: false, code: null, why: `"${br}" is not a branch name the land command can take (letters, digits, . _ / -)` });
  if (!many && !br && /\{branch\}/.test(cfg.land)) {
    const here = gitOut(folder && fs.existsSync(folder) ? folder : cwd, 'rev-parse', '--abbrev-ref', 'HEAD');
    return finish({ status: 'error', ok: false, code: null, why: `the land command needs {branch} and no Unity branch is known${task ? ` for ${task}` : ''}: ${task ? `node harness/unity-gate.mjs branch ${task} <branch> records it (or add the task with --branch <branch>)` : 'pass --branch <name>'}. The Unity folder's checked-out branch${here && here !== 'HEAD' ? ` (${here})` : ''} is not used: landing it could merge the target into itself` });
  }
  if (/\{task\}/.test(template) && !task) return finish({ status: 'error', ok: false, code: null, why: 'the land command needs {task}: pass --task <ID>' });
  if (/\{target\}/.test(template) && !safeRefName(cfg.target)) return finish({ status: 'error', ok: false, code: null, why: 'the land command needs {target}: set "target" (the branch it lands on) in studio/game.json engines.unity' });
  // The lane's tuned settings go to the command ({flags}; STUDIO_ENGINE_TUNE*).
  const tune = (() => { try { return readTune(engine).values; } catch { return {}; } })();
  const flags = Array.isArray(tune['batch-flags']) && et.tune.includes('batch-flags') ? tune['batch-flags'].filter((f) => /^-{1,2}[A-Za-z][A-Za-z0-9_-]*(=[A-Za-z0-9_.:,/-]+)?$/.test(f)) : [];
  const cmd = template.replaceAll('{flags}', flags.join(' ')).replaceAll('{branches}', many ? many.join(' ') : '').replaceAll('{branch}', br ? q(br) : '').replaceAll('{task}', task ? q(task) : '').replaceAll('{target}', cfg.target ? q(cfg.target) : '').replaceAll('{folder}', folder ? q(folder) : '');
  // 2.99 (b): an agent's own run (not the train's, not a person's) is refused on an empty lane or while the train goes
  // first, and has a time limit of its own (engines.<x>.agentLandMin): the train is the real verify.
  const { hroot, heavyOpts } = await landHeavyOpts(engine, { env, log });
  const agent = agentEngineRun(hroot, engine, env);
  if (agent) {
    const empty = !many && br ? await emptyLaneWhy(hroot, engine, task, br) : '';
    const first = empty ? '' : trainFirst(hroot, engine, { env, task });
    const id = task || '<ID>';
    if (empty || first) return finish({ status: 'refused', ok: false, code: 3, agentRun: true, why: empty ? `${empty}: ${br} changes no file, so nothing was run. Put the work on ${br}, run npm run engine -- check --task ${id}, then npm run task -- done ${id} --train` : first });
  }
  const ownMin = Number(timeoutOverride || cfg.timeoutMin || env.STUDIO_UNITY_GATE_TIMEOUT_MIN || 120);
  const agentMin = agent ? agentLandMin(cfg) : 0;
  const agentLimited = agentMin > 0 && agentMin < ownMin;
  const timeoutMin = agentLimited ? agentMin : ownMin;
  const landLabel = label || `${engine} land${task ? ` (${task})` : ''}`;
  // 2.96 (a): the run is sampled and its kind (rules stage or not, Play Mode) is what the measured reservation is for.
  const runKind = only === 'compile' ? 'compile' : landKind(env);
  heavyOpts.measure = { engine, kind: runKind };
  let lk;
  try {
    lk = acquireHeavy(await heavyRoot(), landLabel, heavyOpts);
  } catch (err) {
    if (err.code !== 'HEAVY_BUSY') throw err;
    // Free RAM stayed under STUDIO_UNITY_MIN_FREE_GB: Unity never started, so not run (never red).
    if (err.floor) return finish({ status: 'not-run', ok: false, code: 3, infra: { kind: 'ram-floor', text: err.message.replace(/^\[heavy\]\s*NOT RUN\s*/, '') }, why: `not run: ${err.message.replace(/^\[heavy\]\s*NOT RUN\s*/, '')}` });
    return finish({ status: 'refused', ok: false, code: 3, why: `${err.trainFirst ? '' : 'the machine:heavy lock stayed busy: '}${err.message.replace(/^\[heavy\]\s*/, '')}` });
  }
  let r;
  const landStart = Date.now();
  ranAt = landStart;
  // 3.40 (a): the target's tip before and after: a pass says "landed" only when it moved.
  const tipNow = () => (safeRefName(cfg.target) ? gitOut(cwd, 'rev-parse', '--verify', '--quiet', `refs/heads/${cfg.target}`) : '');
  const tip0 = only || probe ? '' : tipNow();
  // The land command may write its stages' results there (landStages).
  const stageFile = path.join(REPO_ROOT, '.studio', 'gates', `${engine}-land-stages${gs}.json`);
  try { fs.mkdirSync(path.dirname(stageFile), { recursive: true }); fs.rmSync(stageFile, { force: true }); } catch { /* an old file is only ever read after a run that wrote it again */ }
  const tuneEnv = { STUDIO_ENGINE: engine, STUDIO_ENGINE_TUNE: JSON.stringify({ ...(tune || {}), ...(landMeta?.hints ? { run: landMeta.hints } : {}) }), STUDIO_ENGINE_TUNE_FILE: tunePath(REPO_ROOT, engine), STUDIO_ENGINE_FLAGS: flags.join(' '), STUDIO_LAND_RESULT: stageFile };
  // Edit Mode assemblies still to run after the .NET tests (harness/unity.mjs editModePlan; "SKIP": none); none on a
  // full run (STUDIO_LAND_FULL=1). The owner may set the arguments (engines.unity.editModeArgs, e.g. `-testCategory "!Slow"`).
  // 2.85 (B-137): nor on the compile check, which runs no test.
  if (engine === 'unity' && (env.STUDIO_LAND_FULL === '1' || only === 'compile')) { /* no plan on a full run or a compile check */ }
  else if (engine === 'unity' && typeof cfg.editModeArgs === 'string' && cfg.editModeArgs.trim()) tuneEnv.STUDIO_UNITY_EDITMODE_ARGS = cfg.editModeArgs.trim();
  else if (engine === 'unity' && !/^(off|0|false|no)$/i.test(String(env.STUDIO_UNITY_EDITMODE_PLAN || ''))) {
    try {
      const proj = [cfg.gateWorktree ? path.resolve(REPO_ROOT, cfg.gateWorktree) : null, folder, cwd].find((d) => d && fs.existsSync(path.join(d, 'Assets')));
      if (proj) {
        const plan = (await import('./unity.mjs')).editModePlan(proj);
        if (plan.skip) tuneEnv.STUDIO_UNITY_EDITMODE_ARGS = 'SKIP';
        else if (plan.args.length) tuneEnv.STUDIO_UNITY_EDITMODE_ARGS = plan.args.join(' ');
      }
    } catch { /* a help for the script, never a condition of the land run */ }
  }
  let sample = null;
  // 3.30: the rules.inputs files this run rewrites (play tests saving a file) are noted, from a snapshot before and after.
  let watched = () => {};
  if (only !== 'compile') { try { watched = (await import('./engine-rules.mjs')).landWatch({ root: REPO_ROOT, engine, from: [...new Set([folder, cfg.gateWorktree ? path.resolve(REPO_ROOT, cfg.gateWorktree) : null, cwd].filter(Boolean))], env }); } catch { /* a help, never a condition of the land run */ } }
  // 3.40 (b): engines.<x>.play.watch: the run's test log is watched (harness/land-watch.mjs); not loaded without it.
  const lwFile = path.join(hroot, '.studio', 'engine', `${engine}-land-watch.json`);
  // 3.40 (s2) STUDIO_STORM_GUARD: engines.<x>.play.storm rides on that watch (a "fail" regex); without it, said once.
  const storm = only !== 'compile' ? (await import('./land-watch.mjs')).stormOf(cfg.play, env) : null;
  // 3.41 (a) STUDIO_EARLY_RED: a train's complete batch run (lanes; not by name, the target alone, the full run or a probe) tells
  // its first failure at once, and ends there when the train allows it (landMeta.stop: once per train). Listed flaky tests,
  // known reds and the names the train passes (skip) count for neither.
  const early = only !== 'compile' ? (await import('./land-watch.mjs')).earlyOf(cfg.play, env) : null;
  const batchRun = landMeta?.train && (landMeta.mode || 'batch') === 'batch' && !probe && !env.STUDIO_LAND_RETRY_TESTS && env.STUDIO_LAND_FULL !== '1';
  const batch = early && batchRun && Array.isArray(landMeta.lanes) && landMeta.lanes.length > 0;
  // 3.42 (f) STUDIO_DEV_SPEED: only such a run, given the stored speed by the train (landMeta.speed), is told it; the caller's own never.
  const sp = only !== 'compile' && batchRun && devSpeedOn(env) && Number(landMeta.speed?.n) > 1 && Number(landMeta.speed.n) <= 100 && Number(landMeta.speed.slip) >= 1 && Number(landMeta.speed.slip) <= 3 ? { n: Number(landMeta.speed.n), slip: Number(landMeta.speed.slip) } : null;
  if (sp) Object.assign(tuneEnv, { STUDIO_GAME_SPEED: String(sp.n), STUDIO_GAME_SPEED_SLIP: String(sp.slip), ...(landMeta.speed.pinned?.length ? { STUDIO_GAME_SPEED_1X: landMeta.speed.pinned.join(';') } : {}) });
  const ownEnv = { ...env };
  for (const k of ['STUDIO_GAME_SPEED', 'STUDIO_GAME_SPEED_SLIP', 'STUDIO_GAME_SPEED_1X']) delete ownEnv[k];
  const skip = batch ? [...(Array.isArray(cfg.flakyTests) ? cfg.flakyTests : []), ...String(env.STUDIO_LAND_KNOWN_RED || '').split(';'), ...(Array.isArray(landMeta.skip) ? landMeta.skip : [])].filter((x) => typeof x === 'string' && x.trim()) : [];
  const told = batch ? { first: { engine, train: landMeta.train, round: landMeta.round ?? null, lanes: landMeta.lanes.map((l) => ({ task: l.task, agent: l.agent, head: l.head })), repo: landMeta.repo, tip: landMeta.tip, skip }, early: landMeta.stop === true ? { fails: early.fails, skip } : null } : {};
  const lw = only !== 'compile' && cfg.play?.watch ? (await import('./land-watch.mjs')).watchOf(cfg.play.watch, cwd, lwFile, storm, { ...told, speed: sp }) : null;
  if (cfg.play?.watch && only !== 'compile' && !lw) log(`[unity-gate] engines.${engine}.play.watch is set but has no log glob, or no valid "test" or "stuck" regex: the log is not watched`);
  sayWatchGap({ engine, cfg, storm, early, lw, said: stormSaid, log, train: landMeta?.train }); // 3.70 (g): the log lines and one event per train
  if (early && lw?.fail && !/[*?[]/.test(cfg.play.watch.log)) tuneEnv.STUDIO_TEST_LINES = lw.log; // 3.41 (a): the file the template's listener writes
  const landOnce = () => runLimitedSync(cmd, { watch: lw, sample: (sample = runSample(hroot, engine, runKind, { label: landLabel, scope: landScope(env) })), cwd, encoding: 'utf8', env: { ...ownEnv, ...tuneEnv, STUDIO_HEAVY_HELD: process.env.STUDIO_HEAVY_HELD || '' }, maxBuffer: 256 * 1024 * 1024, timeoutMs: timeoutMin * 60000, windowsHide: true });
  try {
    log(`[unity-gate] running the studio's ${L} land command${task ? ` for ${task}` : ''}${many ? ` (branches ${many.join(' ')})` : br ? ` (branch ${br})` : ''} in ${path.relative(REPO_ROOT, cwd) || '.'}; up to ${timeoutMin} min`);
    r = retryHung(landOnce, { root: hroot, engine, step: 'land run', train: task || '', log });
  } finally {
    lk.release();
    try { watched(); } catch { /* as above */ }
    if (lw) fs.rmSync(lwFile, { force: true });
  }
  const measured = runNumbers(sample);
  // A run killed for memory (heavy-budget.mjs oomSignature) queues once more.
  const oom = !/^(off|0|false|no)$/i.test(String(env.STUDIO_HEAVY_OOM_RETRY || '')) ? oomSignature(r) : '';
  if (oom) {
    log(`[unity-gate] the Unity land command died out of memory (${oom}): queued once more for the machine:heavy budget`);
    // 2.94: the train ends its check ahead first (harness/rules-ahead.mjs), so the retry has the memory.
    if (onOom) { try { await onOom(oom); } catch { /* the retry goes on */ } }
    try { emitEvent({ type: 'heavy.oom_retry', agent: env.STUDIO_LOCK_OWNER || 'gates', status: 'warn', msg: `Unity land${task ? ` for ${task}` : ''} died out of memory (${oom}); re-queued once`, meta: { signature: oom } }); } catch {}
    try {
      lk = acquireHeavy(await heavyRoot(), landLabel, heavyOpts);
    } catch (err) {
      if (err.code !== 'HEAVY_BUSY') throw err;
      if (err.floor) return finish({ status: 'not-run', ok: false, code: 3, infra: { kind: 'out-of-memory', text: `the Unity land command died out of memory (${oom})` }, why: `not run: the Unity land command died out of memory (${oom}), and free RAM stayed under the floor for its one retry: ${err.message.replace(/^\[heavy\]\s*NOT RUN\s*/, '')}` });
      return finish({ status: 'refused', ok: false, code: 3, why: `out of memory (${oom}), and the machine:heavy lock stayed busy for its one retry: ${err.message.replace(/^\[heavy\]\s*/, '')}` });
    }
    try { r = landOnce(); } finally { lk.release(); try { watched(); } catch { /* as above */ } }
  }
  const text = `${r.stdout || ''}${r.stderr || ''}`;
  // 3.42 (f): the run honoured the speed only when it says so ("[game-speed] honoured <n>", or "speed": <n> in its stage report).
  const lwm = sp ? await import('./land-watch.mjs') : null;
  const speed = sp ? { asked: sp.n, honoured: Number(lwm.HONOURED_RE.exec(text)?.[1]) === sp.n || (() => { try { return Number(JSON.parse(fs.readFileSync(stageFile, 'utf8').replace(/^\uFEFF/, ''))?.speed) === sp.n; } catch { return false; } })(), slip: sp.slip } : null;
  if (speed && !speed.honoured) lwm.speedNotHonoured(hroot, engine, { n: sp.n, train: landMeta?.train ?? null });
  const out = path.join(REPO_ROOT, '.studio', 'gates', 'out', withGs(et.files.gateLog));
  try { fs.mkdirSync(path.dirname(out), { recursive: true }); fs.writeFileSync(out, text); } catch {}
  const timedOut = r.error?.code === 'ETIMEDOUT';
  let m = timedOut && agentLimited ? { status: 'not-run', why: `stopped at the time limit of an agent's own land run (${agentMin} min, engines.${engine}.agentLandMin): not a failure of your work. The train is the real verify: run npm run engine -- check --task ${task || '<ID>'}, then npm run task -- done ${task || '<ID>'} --train` }
    : r.error && !timedOut ? { status: 'error', why: `could not run it: ${r.error.code || r.error.message}` } : mapUnityExit(r.status, { signal: r.signal, timedOut, timeoutMin, exits: cfg.exits && typeof cfg.exits === 'object' ? cfg.exits : null, killedExits: killedExitsOf(cfg) });
  // An infrastructure abort is "not run", never red.
  let infra = null;
  // 3.10 (k): a land run that hung on its last try is an infrastructure error.
  if (r.hungOut) { infra = { kind: 'hung', text: r.hungOut }; m = { status: 'not-run', why: `not run (hung): the ${r.hungOut}: ${WORDS['not-run']}` }; }
  else if ((m.status === 'red' || (m.status === 'error' && !r.error)) && (infra = landInfra(text, { status: r.status, signal: r.signal, timedOut }))) {
    m = { status: 'not-run', why: `not run (${infra.kind}): ${infra.text}; the land command exited ${r.status ?? r.signal ?? '?'} (${m.status} by its contract), but nothing in its output shows a failing test or a compile error: ${WORDS['not-run']}` };
  } else if (m.status === 'not-run' && !(timedOut && agentLimited)) m = { ...m, why: `not run: ${m.why}` };
  // 3.40 (b): the land watch ended a hung test: red on that test (none named: red on the batch), never "not run".
  const hung = lw && r.landHung ? r.landHung : null;
  const stormHit = hung?.rule === 'storm' ? { fails: hung.fails, minutes: hung.minutes } : null;
  // 3.41 (a): savedMin, the median recorded land run (none on record: null) less the minutes this one ran.
  const earlyHit = hung?.rule === 'early' ? { test: hung.test, minute: hung.minutes, fails: hung.fails, savedMin: (() => { const x = expectedMinutes(engine, { kind: 'land', ...(speed?.honoured ? { speed: sp.n, slip: sp.slip } : {}) }); return x.n ? Math.max(0, Math.round((x.minutes - hung.minutes) * 10) / 10) : null; })() } : null;
  if (stormHit || earlyHit) {
    infra = null;
    m = { status: 'red', why: stormHit ? `ended early: ${hung.fails} tests failed in ${hung.minutes} minutes (storm, engines.${engine}.play.storm); the land command was ended` : `ended at the first failure: ${hung.test} failed at minute ${hung.minutes} (STUDIO_EARLY_RED, engines.${engine}.play.early); the land command was ended and other failures may exist` };
    log(`[unity-gate] ${L} land: ${m.why}`);
  } else if (hung && (hung.rule === 'stalled' || hung.rule === 'no-progress')) {
    // The log stopped (play.watch.progress): the run is the machine's, not a test's. Not run, never red; the train starts it once more.
    infra = { kind: 'hung', text: hung.why || `${hung.rule} for ${hung.minutes} min` };
    m = { status: 'not-run', why: `not run (hung): ${infra.text} (engines.${engine}.play.watch.progress); the land command was ended: ${WORDS['not-run']}` };
    try { emitEvent({ type: 'engine.land.hung', agent: env.STUDIO_LOCK_OWNER || 'gates', task: task && !String(task).includes(',') ? task : undefined, track: `engine:${engine}`, status: 'warn', msg: `${L} land: ${m.why}`.slice(0, 400), meta: { engine, test: null, rule: hung.rule, minutes: hung.minutes, lastLine: String(hung.lastLine || '').slice(0, 200), train: landMeta?.train ?? null } }); } catch {}
  } else if (hung) {
    infra = null;
    m = { status: 'red', why: `hung: ${hung.test ? `${hung.test} was` : `"${hung.lastLine}"`} ${hung.rule === 'test' ? 'the test running' : 'unchanged'} for ${hung.minutes} min (engines.${engine}.play.watch); the land command was ended` };
    try { emitEvent({ type: 'engine.land.hung', agent: env.STUDIO_LOCK_OWNER || 'gates', task: task && !String(task).includes(',') ? task : undefined, track: `engine:${engine}`, status: 'blocked', msg: `${L} land: ${m.why}`.slice(0, 400), meta: { engine, test: hung.test || null, rule: hung.rule, minutes: hung.minutes, lastLine: String(hung.lastLine || '').slice(0, 200), train: landMeta?.train ?? null } }); } catch {}
  }
  // 2.95 (b): a green land run's built player (gates.build.output in its result) is kept for npm run engine -- playtest.
  if (m.status === 'pass' && !only) m = probe ? { ...m, why: 'probe passed (nothing landed)' } : tip0 && tip0 === tipNow() ? { ...m, why: `passed, but ${cfg.target} did not move: nothing landed` } : m;
  if (m.status === 'pass' && !only && !probe) { try { (await import('./playtest.mjs')).recordLandBuild(engine, stageFile, { cwd, tasks: task ? String(task).split(',') : [] }); } catch { /* a record only */ } }
  const tail = text.trimEnd().split('\n').slice(-12).join('\n');
  // A red run's failing test names: from the output, results files (engines.<x>.results) and the stage report.
  const gw = cfg.gateWorktree ? path.resolve(REPO_ROOT, cfg.gateWorktree) : cwd;
  let resultsText = '';
  const failures = stormHit || earlyHit ? (hung.tests || []).slice().sort() : hung ? (hung.test ? [hung.test] : []) : m.status === 'red' ? (() => {
    const names = new Set(failingTests(text));
    try {
      const pats = Array.isArray(cfg.results) ? cfg.results : engine === 'unity' ? UNITY_RESULTS : [];
      const rf = resultFiles(pats, { base: gw, sinceMs: landStart });
      for (const n of resultFailures(rf)) names.add(n);
      resultsText = rf.filter((f) => f.size < 8 * 1024 * 1024).map((f) => { try { return fs.readFileSync(f.file, 'utf8'); } catch { return ''; } }).join('\n');
    } catch { /* the output's names stand */ }
    for (const n of reportFailures(stageFile)) names.add(n);
    return [...names].sort();
  })() : [];
  // 2.92: engines.<x>.logs (as results): the engine's own logs this run wrote, read for compiler errors (their last 4 MB in all).
  let cap = 4 * 1024 * 1024;
  const logText = m.status === 'red' && Array.isArray(cfg.logs) ? resultFiles(cfg.logs, { base: gw, sinceMs: landStart }).map((f) => { const n = Math.min(f.size, cap); cap -= n; if (n <= 0) return ''; try { const fd = fs.openSync(f.file, 'r'); try { const b = Buffer.alloc(n); fs.readSync(fd, b, 0, n, f.size - n); return b.toString('utf8'); } finally { fs.closeSync(fd); } } catch { return ''; } }).join('\n') : '';
  const errorFiles = m.status === 'red' ? compileErrorFiles(`${text}\n${logText}`) : [];
  const errorLines = errorFiles.length ? compilerLines(`${text}\n${logText}`, gw) : [];
  const stages = (() => { try { return [...(Array.isArray(stagesBefore) ? stagesBefore : []), ...landStages(stageFile, text), ...(earlyHit ? [{ name: 'play', status: 'fail', early: true }] : [])].slice(0, 12); } catch { return []; } })();
  // 3.41 (c) STUDIO_RIG_LIVE: a Play Mode land run's headroom in that stage (machine.mjs stageHeadroom), for engine.land.
  const ram = rigLive(env) && / play-/.test(runKind) ? (() => { try { return stageHeadroom(hroot, { from: landStart, to: Date.now(), stages: landStages(stageFile, text), startGb: lk.mem?.headroomGb, rows: (sample?.file && readRun(sample.file)?.rows) || [] }); } catch { return null; } })() : null;
  // 2.86: a land script told STUDIO_LAND_PROBE=1 (land nothing) says it honoured that: an output line "[land-probe] honoured", or
  // "probe": true in its stage report. The engine train runs by-name steps on lanes only for a script that said so.
  const probeAck = env.STUDIO_LAND_PROBE === '1' && (/^\[land-probe\]\s+honoured\b/m.test(text) || (() => { try { return JSON.parse(fs.readFileSync(stageFile, 'utf8').replace(/^\uFEFF/, ''))?.probe === true; } catch { return false; } })());
  // 3.31: what each failing test's own words name (the output and the results files; the stage report gives names only).
  const fpAll = failures.length ? failurePaths(`${text}\n${resultsText}`) : {};
  const fp = Object.fromEntries(failures.filter((n) => fpAll[n]).slice(0, 200).map((n) => [n, fpAll[n]]));
  // 3.20: the failures that ran out of time (engines.<x>.timeoutPatterns), or the stage report's "timeouts".
  const timeouts = failures.length && !hung ? [...new Set([...engineTimeouts(`${text}\n${resultsText}`, failures, timeoutPatternsOf(cfg)), ...(() => { try { const j = JSON.parse(fs.readFileSync(stageFile, 'utf8').replace(/^\uFEFF/, '')); return Array.isArray(j?.timeouts) ? j.timeouts.filter((x) => failures.includes(x)) : []; } catch { return []; } })()])].sort() : [];
  // 3.20: a run told STUDIO_QUARANTINE says it left those tests out: "[quarantine] honoured", or "quarantine": true in its report.
  // The land script's contract echo (land-contract.mjs), kept for the features that turn on by it; never for a compile-only run.
  if (!only) { try { recordEcho(hroot, engine, text); } catch { /* a record only */ } }
  const quarantineAck = Boolean(env.STUDIO_QUARANTINE) && (/^\[quarantine\]\s+honoured\b/m.test(text) || (() => { try { return JSON.parse(fs.readFileSync(stageFile, 'utf8').replace(/^\uFEFF/, ''))?.quarantine === true; } catch { return false; } })());
  const quarantineWhy = Boolean(env.STUDIO_QUARANTINE) && !quarantineAck ? (/^\[quarantine\]\s+not honoured:?[ \t]*(.*)$/m.exec(text)?.[1] || '').trim().slice(0, 300) : '';
  return finish({ ...m, ok: m.status === 'pass', code: r.status, ...(ram ? { ram } : {}), ...(timedOut ? { timedOut: true } : {}), ...(measured ? { measured } : {}), ...(probeAck ? { probeAck: true } : {}), ...(quarantineAck ? { quarantineAck: true } : {}), ...(quarantineWhy ? { quarantineWhy } : {}), ...(speed ? { speed } : {}), ...(timeouts.length ? { timeouts } : {}), ...(infra ? { infra } : {}), ...(stormHit ? { storm: stormHit } : earlyHit ? { early: earlyHit } : hung ? { hung: { test: hung.test || null, rule: hung.rule, minutes: hung.minutes } } : {}), ...(failures.length ? { failures } : {}), ...(Object.keys(fp).length ? { failurePaths: fp } : {}), ...(errorFiles.length ? { errorFiles, errorLines } : {}), ...(stages.length ? { stages } : {}), log: path.relative(REPO_ROOT, out).split(path.sep).join('/'), ...(m.status === 'pass' ? {} : { tail }) });

  function finish(res) {
    const full = { ...res, engine, ms: Date.now() - t0, ...(ranAt ? { waitMs: ranAt - t0 } : {}), ...(task ? { task } : {}), ...(br ? { branch: br } : {}), ...(many ? { branches: many } : {}), at: new Date().toISOString() };
    try { fs.mkdirSync(path.join(REPO_ROOT, '.studio', 'gates'), { recursive: true }); fs.writeFileSync(path.join(REPO_ROOT, '.studio', 'gates', withGs(et.files.gateLast)), JSON.stringify({ ...full, engine }, null, 2)); } catch {}
    // A run that ran to the end keeps its length for the Line Producer's schedule.
    if (!only && !full.hung && !full.storm && !full.early && ['pass', 'red', 'conflict'].includes(full.status)) { try { recordDuration(engine, { kind: 'land', ms: full.ms, status: full.status, ...(full.speed?.honoured ? { speed: full.speed.asked } : {}) }); } catch {} }
    // 3.40 (a): a run told STUDIO_LAND_PROBE=1 (a probe, a by-name step, the target alone) lands nothing and says so.
    const said = probe && full.status === 'pass' ? full.why : `${full.status} (${full.why})`;
    if (!only) try { emitEvent({ type: 'engine.land', agent: env.STUDIO_LOCK_OWNER || 'gates', task: task && !String(task).includes(',') ? task : undefined, track: `engine:${engine}`, status: full.ok ? 'ok' : full.status === 'refused' || full.status === 'not-run' || full.status === 'killed' ? 'warn' : 'blocked', msg: `${L} land${task ? ` for ${task}` : ''}: ${said}`.slice(0, 400), meta: { engine, ...(probe ? { probe: true } : {}), train: landMeta?.train ?? null, round: landMeta?.round ?? null, mode: landMeta?.mode || 'batch', tests: landMeta?.tests || 'all', status: full.status, code: full.code ?? null, ms: full.ms, ...(full.infra ? { infra: full.infra.kind } : {}), ...(full.storm ? { storm: full.storm } : {}), ...(full.early ? { early: full.early } : {}), ...(full.speed ? { speed: full.speed } : {}), ...(full.stages ? { stages: full.stages } : {}), ...(many ? { branches: many } : {}), ...(String(task || '').includes(',') ? { tasks: String(task).split(',') } : {}), ...(env.STUDIO_PLAY_MODE ? { playMode: env.STUDIO_PLAY_MODE, playFilter: env.STUDIO_PLAY_FILTER || '' } : {}), ...(env.STUDIO_LAND_FULL === '1' ? { full: true, ...(env.STUDIO_LAND_PART ? { part: env.STUDIO_LAND_PART } : {}) } : {}), ...(full.measured ? { kind: runKind, ...full.measured } : {}), ...(full.ram ? { ram: full.ram } : {}) } }); } catch {}
    // playMode / playFilter: what the train told the Play Mode stage. 2.85 (B-137): full, the daily full land run (STUDIO_LAND_FULL=1). job.done (harness/jobs.mjs) goes beside engine.land.
    if (full.status !== 'skipped') jobDone({ kind: `${engine}-gate`, id: task || br || null, code: full.code ?? null, result: full.status, ms: full.ms, tail: full.tail || full.why || '', log: full.log || null, task: task && !String(task).includes(',') ? task : null, agent: env.STUDIO_LOCK_OWNER || 'gates' });
    try { logEngine(`${engine} land${task ? ` ${task}` : ''}: ${full.status === 'not-run' ? `not run${full.infra ? ` (${full.infra.kind})` : ''}` : probe && full.status === 'pass' ? full.why : full.status}${full.code !== null && full.code !== undefined ? ` (exit ${full.code})` : ''}`, env.STUDIO_LOCK_OWNER || undefined); } catch {}
    return full;
  }
}

/** One line for people: "PASS unity: ..." etc. */
export const unityLine = (res) => `[unity-gate] ${res.status === 'skipped' ? 'SKIP' : res.status === 'not-run' ? 'NOT RUN' : res.status === 'killed' ? 'KILLED' : res.status.toUpperCase()} ${res.engine || 'unity'}: ${res.why}${res.ms && res.status !== 'skipped' ? ` (${Math.round(res.ms / 1000)} s${res.measured ? `; ${numbersText(res.measured)}` : ''})` : ''}`;

// 3.0: the command part is an async function, not top-level await: code it calls imports a module that imports this
// file back, and with a top-level await the command waited on itself (exit 13).
if (process.argv[1] && path.resolve(process.argv[1]) === path.resolve(fileURLToPath(import.meta.url))) (async () => {
  const argv = process.argv.slice(2);
  const flag = flagOf(argv);
  const json = argv.includes('--json');
  if (argv[0] === 'branch') {
    const r = setTaskBranch(argv[1], argv[2]);
    (r.ok ? console.log : console.error)(`[unity-gate] ${r.why}`);
    process.exit(r.ok ? 0 : 2);
  }
  // 2.85: with no --task and no --branch there is nothing to land. An agent's probe (`node harness/unity-gate.mjs
  // --engine unity`, as the docs showed the gate) ran a land with no branch and logged an engine.land error and a failed
  // job; now it prints how to call it and runs nothing (no event). The train passes its branches itself.
  if (argv.includes('--help') || argv.includes('-h') || (!flag('task') && !flag('branch') && !flag('branches'))) {
    const help = argv.includes('--help') || argv.includes('-h');
    (help ? console.log : console.error)('Usage: node harness/unity-gate.mjs --task <ID> [--engine <x>] [--json] | --branch <name> [--engine <x>] | branch <ID> <branch>. It runs a land of that branch (the engine train runs these for queued work: npm run task -- done <ID> --train queues it). Nothing was run.');
    process.exit(help ? 0 : 2);
  }
  // 2.90: --gate k (the engine train's second gate), --branches a,b (a landMany command).
  const res = await runUnityGate({ engine: flag('engine') || 'unity', task: flag('task'), branch: flag('branches') ? null : flag('branch'), branches: flag('branches') ? String(flag('branches')).split(',').filter(Boolean) : null, gate: Math.max(1, Math.floor(Number(flag('gate')) || 1)), log: (m) => console.error(m), onlyUnityTask: argv.includes('--if-unity-task') });
  if (json) console.log(JSON.stringify(res));
  else {
    console.log(unityLine(res));
    if (res.tail) console.log(`[unity-gate] its last lines (all of it: ${res.log}):\n${res.tail}`);
  }
  process.exit(res.status === 'pass' || res.status === 'skipped' ? 0 : res.status === 'refused' || res.status === 'not-run' || res.status === 'killed' ? 3 : 1);
})().catch((e) => { console.error(e?.stack || String(e)); process.exit(1); });
