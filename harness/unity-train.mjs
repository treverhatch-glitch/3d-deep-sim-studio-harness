#!/usr/bin/env node
/**
 * harness/unity-train.mjs — the Unity merge train: several Unity branches land on ONE run of the studio's Unity land
 * command, one train at a time.
 *    node harness/unity-train.mjs status [--json] [--engine <name>]
 *    node harness/unity-train.mjs queue --task <ID> [--engine x] [--agent a] [--branch b] [--alone]
 * `npm run task -- train --unity` runs a train, `train status` shows it. `task done <ID> --train` queues a branch in
 * .studio/train/unity-queue.json; the train runs ONE land command and bisects by prefix on red. Refused, error or
 * "not run" retries (STUDIO_UNITY_TRAIN_RETRIES, _RETRY_MIN).
 * Runs under machine:heavy; lock .studio/locks/unity-train.lock; STUDIO_GATE_PRIORITY=landing;
 * STUDIO_UNITY_MIN_FREE_GB. Never imports harness/task.mjs. Engine <x>: own queue, lock, events (task.train.<x>.*),
 * land command (engines.<x>).
 */
import fs from 'node:fs';
import os from 'node:os'; import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { runLimitedSync } from './run-limited.mjs';
import { hangStep } from './land-hang.mjs';
import { footprintOf, footprintOwners } from './lane-groups.mjs';
import { clockHints } from './game-clock.mjs';
import { recycleDefaults, recycleHint } from './test-recycle.mjs';
import { machineHeadroom, secondStageAdmit } from './machine-headroom.mjs';
import { REPO_ROOT, emitEvent } from './event.mjs';
import { mainRoot } from './worktree.mjs';
import { asCaller, logDecision } from './decisions-log.mjs';
import { personOrOverseer } from './permission.mjs';
import { readOverseer } from './overseer.mjs';
import { withLandLock, matchAny } from './merge-lane.mjs';
import { engineWeakening } from './engine-weakening.mjs';
import { selfIdentity, pidAlive } from './proc-identity.mjs';
import { runUnityGate, unityConfig, unityTrack, landManyCommand, safeRefName, taskBranch, emptyWhy } from './unity-gate.mjs';
import { engineTarget, engineFiles, engineTask, setEngineTask, targetMergeCommand, engineFloor, expectedMinutes } from './engine-tracks.mjs';
import { boardSettings, boardCost, rideLine } from './train-board.mjs';
import { selectBatch, batchLimits, oldBatchKeys, laneClass, laneAloneWhy, onlyList, tagCounts, autoLine, configChanges, tagsWhenIdle, tagMaxWaitHours, hoursSetting, nextTag } from './engine-train-control.mjs';
import { writeAtomic, readJson, writeJson, sleepMs as sleep } from './fsafe.mjs';
import { playFocusConfig, writtenLines, rulesConfig, rulesGate, testOwners, ownPaths, inputsPrint, inputIndex, inputsChanged, shareInputs, changedPaths, playSelection, blameList, blameSuspect, rulesCheckout, removeCheckout, rulesNoJudge, fullRulesOwed, fullRulesRun, rulesFullRed, rulesKey, rulesLanded, keptFull, ignoredOnly, allRatchets, perPartOn, rulesPlan, partStats } from './engine-rules.mjs';
import { noteUnmatched, playCostLines, proposeGaps, playMap, asmFolderOf, playMapMiss } from './play-gaps.mjs';
import { playFixtures, recordPlayTimes } from './rules-times.mjs';
import { compileSearchOf, compileSearch, compileAt, compilerLines } from './engine-compile.mjs';
import { parallelState, parallelUse, parallelLine, runGateChild } from './engine-gates.mjs';
import { engineSlotsAt, heavySlotsAt, floorFree } from './heavy.mjs';
import { landCap, engineHold } from './heavy-jobs.mjs';
import { maxConcurrent, capGroup, rigLive, machineProfile } from './heavy-budget.mjs';
import { removeLandedLane, pruneBuilds, buildsConfig } from './engine-clean.mjs';
import { studioZone } from './autonomy.mjs'; import { classMeta } from './breaker.mjs';
import { dropCause, engineFileOf, flagOf, foldRealOf, git, num, parseUntil, realOrResolved as real, short8 as short, stampId as stamp, stdoutOf as out, baseRedOn, stormGuardOn, retrySameTreeOn, opsBasicsOn, doorV2, fullRedLanesOn, guiltyLaneOn, playMapFillOn, devSpeedOn } from './helpers.mjs';
import { targetRedTask, targetRedSeen, targetRedLine, targetCheckSay, taskOpen } from './engine-target-red.mjs';
import { quarantineEnv, unsafeQuarantineNames, noteAck, quarantineAck, activeQuarantine, liftDue, judged, quarantineLines, quarantineTargetRed } from './engine-quarantine.mjs';
import { commonStep, retryNote, retrySkip, byNameCheck, runKind, targetSay, noteTarget, targetKind, notePlayRun, playFullAt, overdueAdds, holdsToRelease, recordedHolds } from './red-repeat.mjs';
import { stateFileOf, stormOf, earlyOf, speedOf, speedFileOf, speedMiss } from './land-watch.mjs';
import { speedNotes } from './speed-say.mjs';
import { flakyMatcher, readFlakes, editFlakes, noteFlakes, flakeLines, noteTimeoutFlake } from './engine-flakes.mjs';
import { aheadStart, aheadVerdict, aheadFor, aheadLine, aheadNotStarted } from './rules-ahead.mjs';
import { landAheadAsked, landAheadUse, landAheadStart, landAheadVerdict, landAheadFor, landAheadLanded, landAheadLine } from './land-ahead.mjs';
import { mergeRules, unionMerge, unionWhy, mergeSay, newerSay, mergeTree, mergeTreeError } from './merge-union.mjs';
import { runningLines, liveRuns } from './run-cost.mjs';
import { slowLines, runLine } from './rules-slow.mjs'; import { hangLines } from './hang.mjs';
import { processHarness } from './harness-version.mjs';
import { trainGate, gateResult } from './train-gate.mjs';
import { heldAt, liftExpired, cancelGap, cancelGapWhy, waitDecision, decideLine, staleDecision, aloneExpiry, aloneLine, releaseLane } from './train-hold.mjs';
import { readHolds, setHold, stackOf, stackLine, releaseFrozenPaths } from './task-hold.mjs';
import { trialRun } from './upgrade-trial.mjs';
import { runLaneChecks } from './lane-checks.mjs';
import { afterLandLine } from './after-land.mjs';
import { twoPhaseOf, twoPhaseTick, preLandEnv, recordLanding, readState as twoPhaseState, twoPhaseLine, preLandStep, runPlaythrough } from './two-phase.mjs';
import { engineShadow, shadowFlush } from './train-shadow.mjs';
import { retryNames, nextStep, bisectPlan, ownVerdict, stackOwners, OWN_CAP, sameTree, stepInput, redWaitMin } from './engine-steps.mjs';
import { queueCompileOn, doorCombined, compileCached, compiledGreen, noteCompiled, recheckStart, queueCompileLine, doorTests, proveDoor, doorMissed, crowdedFiles, crowdedSay, queueTestsLines, queueTestsMode } from './queue-compile.mjs';

const labelOf = (engine) => engineTarget(engine)?.label || engine;
const evTop = (type, id, msg, extra = {}) => { const e = extra.engine || 'unity'; try { emitEvent({ type: `task.train.${e}.${type}`, agent: extra.agent || `${e}-train`, task: extra.task, to: extra.to, status: extra.status, track: `engine:${e}`, msg: `${labelOf(e)} train ${id}: ${msg}`.slice(0, 600), meta: { train: id, engine: e, ...(extra.meta || {}), ...classMeta(`task.train.${e}.${type}`, extra.meta, extra.klass) } }); } catch {} };

export const UNITY_REF_PREFIX = 'unity-train/';
const queueFile = (root, engine = 'unity') => path.join(root, '.studio', 'train', engineFiles(engine).queue);
const lastFile = (root, engine = 'unity') => path.join(root, '.studio', 'train', engineFiles(engine).last);
const lockFile = (root, engine = 'unity') => path.join(root, '.studio', 'locks', engineFiles(engine).lock);
const refPrefix = (engine = 'unity') => engineFiles(engine).refPrefix;

// ---- settings ----

const isRepo = (dir) => Boolean(dir) && fs.existsSync(dir) && git(dir, 'rev-parse', '--git-dir').status === 0;

/** The Unity repo the harness reads refs in: engines.unity.gateWorktree, else the Unity track's folder, else engines.unity.cwd. Only ref and object commands run there (rev-parse, merge-base, merge-tree --write-tree, commit-tree, update-ref): never checkout, merge, reset or clean. */
export function unityRepo(cfg, root = REPO_ROOT, engine = 'unity') {
  const track = unityTrack(engine);
  for (const d of [cfg?.gateWorktree, track?.folder, cfg?.cwd]) {
    if (typeof d !== 'string' || !d.trim()) continue;
    const abs = path.resolve(root, d);
    if (isRepo(abs)) return abs;
  }
  return null;
}

/** What the train needs from studio/game.json engines.unity: { cfg, many, target, repo, folder } or { error, message }. */
export function unityTrainSettings(root = REPO_ROOT, engine = 'unity') {
  const cfg = unityConfig(root, engine);
  const L = labelOf(engine);
  if (!cfg) return { error: 'no-land', message: `No ${L} land command is configured (studio/game.json "engines": { "${engine}": { "land": "<command>" } }): there is nothing to land ${L} branches with.` };
  const many = Boolean(landManyCommand(cfg));
  if (!many && !String(cfg.land).includes('{branch}')) return { error: 'no-branch', message: `The ${L} land command takes no {branch} (nor {branches}, nor a "landMany" command): the train could not tell it what to land. The owner adds {branch} or a "landMany" command with {branches} to studio/game.json engines.${engine}.` };
  if (!safeRefName(cfg.target)) return { error: 'no-target', message: `The ${L} train needs "target" in studio/game.json engines.${engine}: the branch the land script lands on (the train checks each branch against it and that the target contains them after a pass).` };
  const repo = unityRepo(cfg, root, engine);
  if (!repo) return { error: 'no-repo', message: `The ${L} repo was not found: engines.${engine}.gateWorktree, the ${L} track's folder (engine/<game>/engine.json) or engines.${engine}.cwd must be a git checkout of it.` };
  if (git(repo, 'rev-parse', '--verify', '--quiet', `refs/heads/${cfg.target}`).status !== 0) return { error: 'no-target', message: `The ${L} repo (${repo}) has no branch ${cfg.target} (engines.${engine}.target).` };
  const track = unityTrack(engine);
  const folder = track?.folder && isRepo(path.resolve(root, track.folder)) ? path.resolve(root, track.folder) : cfg.cwd && isRepo(path.resolve(root, cfg.cwd)) ? path.resolve(root, cfg.cwd) : repo;
  return { cfg, many, target: cfg.target, repo, folder, engine };
}

const headOf = (repo, branch) => out(git(repo, 'rev-parse', '--verify', '--quiet', `refs/heads/${branch}^{commit}`));
const isAncestor = (repo, a, b) => git(repo, 'merge-base', '--is-ancestor', a, b).status === 0;
/** The Play Mode variables a land run is told for a selection (playSelection). */
// A Unity -testFilter of names: the quarantined ones are left out of a positive list (all quarantined: the list as it was).
const unityFilterArg = (tests, q = []) => { const l = tests.filter((n) => !q.includes(n)); return `-testFilter "${(l.length ? l : tests).join(';')}"`; };
const playEnvOf = (play, engine, q = []) => ({ STUDIO_PLAY_MODE: play.mode, ...(play.mode === 'focus' ? { STUDIO_PLAY_FILTER: play.filter, ...(engine === 'unity' ? { STUDIO_UNITY_PLAYMODE_ARGS: unityFilterArg(play.filter.split(';'), q) } : {}) } : {}) });

/** 2.90: engines.<x>.preQueue, checked: [{ touches: [glob], titles: [regex], run, say, timeoutMin, env }]; an entry needs a run and touches or titles (2.93); a bad regex leaves it out and is added to `bad`. */
const envVars = (o) => (o && typeof o === 'object' && !Array.isArray(o) ? Object.fromEntries(Object.entries(o).filter(([k, v]) => /^[A-Za-z_][A-Za-z0-9_]*$/.test(k) && typeof v === 'string')) : {});
export function preQueueOf(cfg = {}, bad = []) {
  const v = Array.isArray(cfg?.preQueue) ? cfg.preQueue : [];
  const res = (x) => { try { return new RegExp(x, 'i'); } catch { bad.push(x); return null; } };
  const strs = (a) => (Array.isArray(a) ? a : [a]).filter((x) => typeof x === 'string' && x.trim());
  return v.map((e) => ({ titles: strs(e?.titles).map(res), touches: (Array.isArray(e?.touches) ? e.touches : [e?.touches]).filter((x) => typeof x === 'string' && x.trim()).map((x) => x.trim().replace(/\\/g, '/')), run: typeof e?.run === 'string' ? e.run.trim() : '', say: typeof e?.say === 'string' ? e.say.trim().slice(0, 300) : '', timeoutMin: Math.max(1, num(e?.timeoutMin, 10)), env: envVars(e?.env) })).filter((e) => (e.touches.length || e.titles.length) && !e.titles.includes(null) && e.run);
}

const badWords = (bad, engine) => (bad.length ? `\nLeft out of engines.${engine}.preQueue: an entry whose "titles" has ${bad.map((x) => `"${x}"`).join(', ')}, not a valid regular expression.` : '');

/** 2.92: the lane's head merged with the target tip, a commit object only (no ref): { tip, head } | { tip, conflict } | { tip, error }. */
function mergedOnTarget(s, lane) {
  const tip = headOf(s.repo, s.target);
  const c = chainOnTarget(s.repo, tip, [lane], 'queue', s.engine || 'unity', { union: unionOf(s.cfg) });
  if (c.error) return { tip, error: c.error };
  return c.conflictTarget[0] ? { tip, conflict: `${lane.branch}: ${c.conflictTarget[0].why}` } : { tip, head: c.head };
}

/**
 * 2.90: run the preQueue entries whose "touches" match a file the lane's branch changes (against its merge base with the
 * target), in one throwaway checkout of its head merged with the target tip (2.92; a conflict refuses, nothing runs). Env:
 * the entry's own "env", then STUDIO_LANE_COMMIT (the head), STUDIO_TARGET_COMMIT, STUDIO_LANE_DIR, STUDIO_ENGINE_REPO,
 * STUDIO_ENGINE_LANE_DIR when the porter's lane folder exists. { ran: [run], files, target, refused?: text, skipped?: why }.
 */
export function runPreQueue(s, lane, { root, env = process.env, announce = null } = {}) {
  const bad = [];
  const list = preQueueOf(s.cfg, bad);
  const res = { ran: [], files: [], bad };
  if (!list.length) return res;
  const base = out(git(s.repo, 'merge-base', `refs/heads/${s.target}`, lane.head));
  const changed = base ? changedPaths(s.repo, base, lane.head) || [] : [];
  const due = list.map((e) => ({ e, files: e.touches.length ? changed.filter((f) => matchAny(f, e.touches)) : [] })).filter((x) => (!x.e.touches.length || x.files.length) && (!x.e.titles.length || x.e.titles.some((t) => t.test(lane.title || ''))));
  if (!due.length) return res;
  res.files = [...new Set(due.flatMap((x) => x.files))];
  const m = mergedOnTarget(s, lane);
  res.target = m.tip;
  if (m.conflict) return { ...res, refused: m.conflict, conflict: true };
  if (m.error) return { ...res, skipped: m.error };
  announce?.(`running ${due.length} pre-queue check(s) (engines.${s.engine || 'unity'}.preQueue, up to ${Math.max(...due.map((x) => x.e.timeoutMin))} min each)`);
  const dir = path.join(root, '.studio', 'tmp', `prequeue-${String(lane.task).replace(/[^A-Za-z0-9._-]/g, '_')}`);
  fs.mkdirSync(path.dirname(dir), { recursive: true });
  removeCheckout(s.repo, dir);
  const co = rulesCheckout({ repo: s.repo, sha: m.head, dir, cfg: {}, env });
  if (!co.ok) return { ...res, skipped: `could not check ${short(lane.head)} out: ${co.why}` };
  const laneDir = path.join(root, '.lanes', 'engine', String(lane.task));
  try {
    for (const { e, files } of due) {
      const r = runLimitedSync(e.run, { cwd: dir, encoding: 'utf8', windowsHide: true, maxBuffer: 16 * 1024 * 1024, timeoutMs: e.timeoutMin * 60000, env: { ...env, ...e.env, STUDIO_TASK_ID: String(lane.task), STUDIO_TASK_TITLE: lane.title || '', STUDIO_LANE_COMMIT: lane.head, STUDIO_TARGET_COMMIT: m.tip, STUDIO_LANE_DIR: dir, STUDIO_ENGINE_REPO: s.repo, ...(fs.existsSync(laneDir) ? { STUDIO_ENGINE_LANE_DIR: laneDir } : {}) } });
      if (r.error && r.error.code !== 'ETIMEDOUT') return { ...res, skipped: `${e.run}: ${r.error.code || r.error.message}` };
      if (r.status === 0 && !r.error) { res.ran.push(e.run); continue; }
      const lines = `${r.stdout || ''}${r.stderr || ''}`.replace(/\r\n?/g, '\n').trimEnd().split('\n').slice(-8);
      return { ...res, refused: `${lane.branch}${files.length ? ` changes ${files.slice(0, 3).join(', ')}` : ` is for ${lane.task}`}, and the check for it (engines.${s.engine || 'unity'}.preQueue: ${e.run}) ${r.error ? `timed out after ${e.timeoutMin} min` : `exited ${r.status ?? r.signal ?? '?'}`}:\n${lines.map((x) => `  ${x}`).join('\n')}\n${e.say ? e.say.replace(/[.\s]+$/, '') : `Fix it on ${lane.branch}`}, then task done ${lane.task} --train again.` };
    }
    return res;
  } finally { removeCheckout(s.repo, dir); }
}

// ---- the queue ----

export function readUnityQueue(root = mainRoot(), engine = 'unity') {
  const q = readJson(queueFile(root, engine));
  return Array.isArray(q) ? q : [];
}
const withQueue = (root, fn, engine = 'unity') => withLandLock(root, () => { const q = readUnityQueue(root, engine); const r = fn(q); writeJson(queueFile(root, engine), q); return r; }, { name: `${engine}-train-queue`, waitMs: 30000 });
/**
 * 3.30: one lane held off trains and marked to land alone; the train's own-tests hold and `train decide` both call it. '' or
 * why it failed. 3.40 (a): a decision's hold records who decided, the tests of its window and whether the lane was queued alone.
 * 3.40 (s2): markBy 'train' (STUDIO_STORM_GUARD) records on a new mark that the train set it (aloneBy), for `train unalone`.
 */
export function holdOwnLane(root, engine, task, { why, head = null, train = null, decided = null, tests = null, markBy = null } = {}) {
  const was = readUnityQueue(root, engine).some((e) => e.task === task && e.alone);
  try { setHold(task, { trainHold: { by: `${engine}-train`, why, at: new Date().toISOString(), engine, ownRed: { head, train, ...(decided || tests?.length ? { ...(decided ? { decided } : {}), tests: (tests || []).slice(0, 40), ...(was ? { alone: true } : {}) } : {}) } } }); } catch (e) { return `could not hold ${task}: ${e.message}`; }
  try { withQueue(root, (q) => { for (const e of q) if (e.task === task) { if (markBy && !e.alone) e.aloneBy = markBy; if (!e.alone) { e.aloneAt = new Date().toISOString(); e.aloneUntil = aloneExpiry(); } e.alone = true; } }, engine); } catch { /* the hold keeps it out */ }
  try { emitEvent({ type: 'task.train.hold', agent: `${engine}-train`, task, to: 'producer', status: 'warn', msg: `${labelOf(engine)} train ${train} held ${task} off the ${engine} train: ${why}; it keeps its place, lands alone next time, and a new head lifts the hold`.slice(0, 600), meta: { engine, why, cause: 'own-tests', head, train } }); } catch { /* the hold stands */ }
  return '';
}
/** 3.40 (a): a queued lane no longer lands alone (a decision's hold that was wrong). 3.40 (s2): only where `only(e)`; how many. */
export const clearAlone = (root, task, engine = 'unity', only = () => true) => withQueue(root, (q) => { let n = 0; for (const e of q) if (e.task === task && only(e)) { delete e.alone; delete e.aloneBy; delete e.aloneAt; delete e.aloneUntil; n += 1; } return n; }, engine);
/**
 * 3.40 (j) STUDIO_BASE_RED: a run of the target alone at `at`, its head now, is red on `tests`: every hold the train placed for
 * a lane's own tests (never a person's or a decision's) whose tests are all among them is lifted and the lane is queued as
 * before the hold. The lane is not landed: it goes through a whole train. The lanes lifted.
 */
export function liftBaseRed(root, engine, { tests = [], at = null, head = null, task = null, target = 'the target', train = null, env = process.env } = {}) {
  if (!baseRedOn(env) || !at || at !== head || !tests.length) return [];
  let hs = {};
  try { hs = readHolds(); } catch { return []; }
  const lifted = []; const kept = fullRedKept(root, engine, env); const stay = [];
  for (const [t, h] of Object.entries(hs)) {
    const th = h?.trainHold; const o = th?.ownRed;
    if (th?.by !== `${engine}-train` || th.engine !== engine || !o || o.decided || !o.tests?.length || !o.tests.every((x) => tests.includes(x))) continue;
    if (kept && o.tests.some((x) => kept.tests.includes(x))) { stay.push(t); continue; }
    try { setHold(t, { trainHold: null }); if (!o.alone) clearAlone(root, t, engine); } catch { continue; }
    lifted.push(t);
    try { emitEvent({ type: 'task.train.release', agent: `${engine}-train`, task: t, to: 'producer', status: 'ok', msg: `${t}: the test is red on ${target} alone (fix task ${task || 'not filed'}): the hold train ${o.train} placed for ${o.tests.slice(0, 2).join(', ')} is lifted; it is queued as before and lands only through a whole train`.slice(0, 600), meta: { engine, cause: 'base-red', tests: o.tests.slice(0, 20), head, task, train } }); } catch { /* lifted */ }
  }
  if (stay.length) fullRedKeptSay(engine, kept, `STUDIO_BASE_RED lifts no hold on them (${stay.join(', ')} stay held)`, train);
  return lifted;
}
export const dequeueUnity = (root, task, engine = 'unity') => withQueue(root, (q) => { const i = q.findIndex((e) => e.task === task); if (i >= 0) q.splice(i, 1); return i >= 0; }, engine);
/** Set (a word) or clear (null) a queued lane's tag in place. The entry, or null when the task is not queued. */
/** 2.99 (e): tagAt is when the lane joined its tag group (a tag's wait counts from it); the same tag again keeps it. */
export const setQueueTag = (root, task, tag, engine = 'unity') => withQueue(root, (q) => { const e = q.find((x) => x.task === task); if (!e) return null; if (tag && e.tag !== tag) { e.tag = tag; e.tagAt = new Date().toISOString(); } else if (!tag) { delete e.tag; delete e.tagAt; } return { ...e }; }, engine);

/**
 * Queue a Unity-track task's branch (task done <ID> --train, after its checks). { ok, entry, message } or { ok: false, error,
 * message }. The branch: `branch`, else the task's recorded Unity branch, else the Unity folder's current branch (never the target).
 */
export function queueUnityTask(root, { engine = 'unity', task, agent = null, branch = null, note = '', alone = null, tag = null, again = false, meta = null, title = '', waits = [], announce = null } = {}) {
  const s = unityTrainSettings(root, engine);
  const L = labelOf(engine);
  const UNITY_REF_PREFIX = refPrefix(engine);
  if (s.error) return { ok: false, error: s.error, message: `${task} was not queued. ${s.message}` };
  // --branch, else the task's recorded Unity branch (task add --branch, unity-gate branch), else the Unity folder's current branch (refused below when it is the target itself).
  let br = typeof branch === 'string' && branch ? branch : (taskBranch(task) || '');
  if (!br) {
    const cur = out(git(s.folder, 'symbolic-ref', '--short', 'HEAD'));
    if (!cur) return { ok: false, error: 'no-branch', message: `${task} was not queued: which ${L} branch? Pass --branch <name> (the ${L} folder is not on a branch).` };
    br = cur;
  }
  if (!safeRefName(br) || br.startsWith(UNITY_REF_PREFIX)) return { ok: false, error: 'bad-branch', message: `${task} was not queued: "${br.slice(0, 80)}" is not a plain branch name (letters, digits, . _ / - only, not ${UNITY_REF_PREFIX}...).` };
  if (br === s.target) return { ok: false, error: 'bad-branch', message: `${task} was not queued: ${br} is the target itself; queue the branch the work is on (--branch <name>).` };
  const head = headOf(s.repo, br);
  if (!head) return { ok: false, error: 'no-branch', message: `${task} was not queued: the ${L} repo has no branch ${br}.` };
  const ahead = Number(out(git(s.repo, 'rev-list', '--count', `refs/heads/${s.target}..${head}`))) || 0;
  if (!ahead) return { ok: false, error: 'nothing', message: `${task} was not queued: ${br} has no commits that ${s.target} doesn't have.` };
  // 2.98 (b): commits that change nothing (only a merge of the target, say) are refused here, not landed by a train.
  const tipAt = headOf(s.repo, s.target);
  const ec = chainOnTarget(s.repo, tipAt, [{ task, branch: br, head }], 'queue', engine, { union: unionOf(s.cfg) });
  if (ec.empty?.length) return { ok: false, error: 'empty', message: `${task} was not queued: ${emptyWhy(s.target)}. Its ${ahead} commit(s) change no file. Put the work on ${br}, then task done ${task} --train again.` };
  // 2.85: a branch the train handed back is not queued again unchanged (only merges of the target since that red, and the target
  // changed nothing the red's evidence names): the same red would repeat. --again (the overseer or a planner) queues it anyway, logged.
  // An entry already in the queue (task alone, a re-tag) is not asked.
  if (!readUnityQueue(root, engine).some((e) => e.task === task)) {
    const rec = (() => { try { return unchangedSinceRed(s, readHandbacks(root, engine)[task], br, head); } catch { return null; } })();
    if (rec && !again) return { ok: false, error: 'unchanged', handback: rec, message: `${task} was not queued: nothing changed since ${L} train ${rec.train} handed ${br} back for ${rec.reason}: the same red would repeat (since then ${br} has only merges of ${s.target}${(rec.files || []).length ? `, and ${s.target} changed none of ${rec.files.slice(0, 4).join(', ')}` : `, and ${s.target} has not moved`}). Fix it, or \`npm run task -- impossible ${task} --why "<what contradicts what>"\`. (add --again if a person wants it run again as it is).` };
    if (rec && again) evTop('requeued_unchanged', 'queue', `${task}: ${br} at ${short(head)} queued again with --again though nothing changed since train ${rec.train} handed it back (${rec.reason})`, { engine, agent: agent || `${engine}-train`, task, to: 'producer', status: 'warn', meta: { branch: br, head, handback: rec.train, reason: String(rec.reason).slice(0, 200) } });
  }
  // 2.95 (d): the same branch at the same head, already queued, and the task waits for another task: nothing to do again.
  const queued = readUnityQueue(root, engine).find((e) => e.task === task);
  // 3.30: a hold the train placed because the lane's own test was red with a batch lifts when the lane comes back at a new head.
  const oh = readHolds()[task]?.trainHold;
  if (oh?.ownRed && oh.ownRed.head !== head) { setHold(task, { trainHold: null }); try { emitEvent({ type: 'task.train.release', agent: `${engine}-train`, task, to: 'producer', status: 'ok', msg: `${task} handed in again at ${short(head)} (held at ${short(oh.ownRed.head)}: its own test was red with train ${oh.ownRed.train}'s batch): the train hold is lifted; it lands alone next time`, meta: { engine, head, was: oh.ownRed.head } }); } catch { /* lifted */ } }
  if (queued && queued.head === head && queued.branch === br && alone == null && tag == null) {
    if (waits.length) return { ok: true, entry: queued, message: `${task} is already queued; it waits for ${waits.join(', ')} (task after); nothing changed.` };
  }
  // 2.90: engines.<x>.preQueue: the checks keyed to the files this branch changes, before it is queued (not again for the same head).
  const q0 = readUnityQueue(root, engine);
  const inQueue = q0.find((e) => e.task === task);
  // 2.92: what the door found is kept on the entry (preQueue: the target tip it judged; clash: the queued lanes it does not compile with).
  let kept = inQueue && inQueue.head === head ? { ...(inQueue.preQueue ? { preQueue: inQueue.preQueue } : {}), ...(inQueue.clash ? { clash: inQueue.clash } : {}), ...(inQueue.weakening ? { weakening: inQueue.weakening } : {}) } : {};
  let say = ''; let crowdMeta = {};
  // 3.40 (x): announce(line) says each long door step before it starts (task done --train), so a shell ended early saw why.
  let told = false;
  const step = (what) => { if (!announce) return; announce(`[task done] ${task}: ${what} ...${told ? '' : ' It is queued only when these checks end: do not end this command.'}`); told = true; };
  if (!inQueue || inQueue.head !== head) {
    const pq = runPreQueue(s, { task, branch: br, head, title }, { root, announce: step });
    say += badWords(pq.bad, engine);
    if (pq.refused) {
      evTop('pre_queue', 'queue', `${task}: not queued: ${pq.refused.split('\n')[0]}`, { engine, agent: agent || `${engine}-train`, task, to: agent || 'producer', status: 'blocked', meta: { branch: br, head, files: pq.files.slice(0, 10) } });
      return { ok: false, error: 'pre-queue', message: `${task} was not queued: ${pq.refused}${say}` };
    }
    if (pq.ran.length || pq.skipped) evTop('pre_queue', 'queue', `${task}: ${pq.skipped ? `the pre-queue check could not run (${pq.skipped}); queued without it` : `pre-queue check(s) passed: ${pq.ran.join('; ')}`}`, { engine, agent: agent || `${engine}-train`, task, status: pq.skipped ? 'warn' : 'ok', meta: { branch: br, head, ran: pq.ran.length } });
    kept = pq.ran.length && !pq.skipped ? { preQueue: { target: pq.target, head } } : {};
    // 2.92: the compile search at the door: lanes queued ahead are the untagged ones that do not land alone or wait for the target.
    const rec0 = (() => { try { return engineTask(task, { root }); } catch { return null; } })();
    const apart = (alone == null ? Boolean(rec0?.alone || inQueue?.alone) : Boolean(alone)) || Boolean(tag == null ? rec0?.tag || inQueue?.tag : tag);
    const waits = waitingOnTarget(root, engine, q0);
    const ahead = apart ? [] : q0.slice(0, inQueue ? q0.indexOf(inQueue) : q0.length).filter((e) => !e.tag && !e.alone && !waits.has(e.task));
    // 3.30: crowded files (2 or more queued lanes change them too), from refs; said, never refused.
    const rc = (() => { try { return rulesConfig(engine, { root, repo: s.repo, ref: s.target }); } catch { return null; } })();
    const lanesOf = (es) => es.map((e) => ({ task: e.task, branch: e.branch, head: headOf(s.repo, e.branch) || e.head })).filter((l) => l.head);
    const crowded = (() => { try { return crowdedFiles(s.repo, tipAt, changedPaths(s.repo, out(git(s.repo, 'merge-base', tipAt, head)) || tipAt, head) || [], lanesOf(q0.filter((e) => e.task !== task)), { union: unionOf(s.cfg), ignore: rc?.ignore || [] }); } catch { return {}; } })();
    crowdMeta = Object.keys(crowded).length ? { crowded } : {};
    if (compileSearchOf(s.cfg)) step(`checking that it compiles on ${s.target}${ahead.length ? ` and with the ${ahead.length} lane(s) queued ahead` : ''} (up to ${num(process.env.STUDIO_QUEUE_COMPILE_MIN, 10)} min, STUDIO_QUEUE_COMPILE_MIN${ahead.length && queueCompileOn(s.cfg) ? `; a clash search up to ${num(s.cfg.queueCompileMaxMin, 10)} min more, engines.${engine}.queueCompileMaxMin` : ''})`);
    const qc = queueCompile(s, { task, branch: br, head }, { root, engine, ahead });
    if (qc) {
      evTop('queue_compile', 'queue', `${task}: ${qc.verdict}: ${qc.say.split('\n')[0]}`, { engine, agent: agent || `${engine}-train`, task, to: qc.refused || qc.clash ? agent || 'producer' : undefined, status: qc.refused ? 'blocked' : qc.verdict === 'pass' ? 'ok' : 'warn', meta: { branch: br, head, verdict: qc.verdict, runs: qc.runs, ahead: ahead.length, ...(qc.clash ? { with: qc.clash.with } : {}), ...(qc.cause ? { cause: qc.cause } : {}), ...crowdMeta } });
      if (qc.refused) return { ok: false, error: 'compile', message: `${task} was not queued: ${qc.say}` };
      if (qc.clash) kept.clash = qc.clash;
      if (qc.verdict !== 'pass') say = `\n${qc.say}`;
    }
    // 3.30 (engines.<x>.queueTests): the lane's own changed tests by name with the lanes queued ahead.
    const qt = !qc || qc.verdict === 'pass' ? doorTests({ root, engine, s, lane: { task, branch: br, head }, lanes: lanesOf(ahead), tip: tipAt, rules: rc, from: rulesFromOf(root, s), probe: doorProbe(root, engine, s, task), probeWhy: doorV2() ? probeOff(root, engine, { cfg: s.cfg, warn: true }).split('; ')[0] : '', stageOf: () => runningUnityTrain(root, engine)?.stage || null, chain: (t, ls) => chainOnTarget(s.repo, t, ls, 'queue', engine, { union: unionOf(s.cfg) }), announce: step }) : null;
    if (qt) {
      // 3.40 (v2), STUDIO_PROVE_TEST: its new test classes without the change (qt.prove): words, event fields, a block refusal.
      const pv = qt.prove ? proveDoor(root, engine, { lane: { task, branch: br, head }, target: s.target, prove: qt.prove }) : null;
      evTop('queue_tests', 'queue', `${task}: ${qt.verdict}: ${qt.say.split('\n')[0]}`, { engine, agent: agent || `${engine}-train`, task, to: qt.refused ? agent || 'producer' : undefined, status: qt.refused ? 'blocked' : qt.verdict === 'pass' ? 'ok' : 'warn', meta: { branch: br, head, verdict: qt.verdict, tests: qt.tests, runs: qt.runs, minutes: qt.minutes, with: qt.with, ran: qt.ran, notJudged: qt.notJudged, ...(qt.judged ? { judged: qt.judged } : {}), ...crowdMeta, ...pv?.meta } });
      if (qt.refused) return { ok: false, error: 'queue-tests', message: `${task} was not queued: ${qt.say}` };
      if (pv?.refused) return { ok: false, error: 'unproven-tests', message: `${task} was not queued: ${pv.say}` };
      say += `\n${qt.say}${pv?.say ? `\n${pv.say}` : ''}`;
    }
    if (crowdMeta.crowded) say += `\n${crowdedSay(crowded)}`;
    // 3.40 (h): the lane's own weakened tests in the engine repo (engines.<x>.weakening.mode: report, hold, off).
    { const w = engineWeakening(s, { task, branch: br, head }, { root, engine }); if (w) { kept.weakening = w.kept; say += w.say; } }
  }
  const holds = readHolds();
  const entry = withQueue(root, (q) => {
    const i = q.findIndex((e) => e.task === task);
    // A branch that must land alone (task done --train --alone, or the task's record: task alone <ID> on).
    const solo = alone === null || alone === undefined ? Boolean((() => { try { return engineTask(task, { root })?.alone; } catch { return false; } })() || (i >= 0 && q[i].alone)) : Boolean(alone);
    // A lane tag (task done --train --tag <word>, task tag <ID> <word>): only a train for that tag takes it.
    // tag null: the task's record, else the entry's own; '' clears it.
    const tg = tag === null || tag === undefined ? (() => { try { return engineTask(task, { root })?.tag || null; } catch { return null; } })() || (i >= 0 ? q[i].tag || null : null) : tag || null;
    const now = new Date().toISOString();
    // 3.40 (s2): a train's mark (aloneBy) stays the train's while nothing else asks the lane to land alone.
    const markOf = alone == null && i >= 0 && q[i].aloneBy && !(() => { try { return engineTask(task, { root })?.alone; } catch { return false; } })() ? { aloneBy: q[i].aloneBy } : {};
    const rec = { task, agent, branch: br, head, note: note || '', at: now, ...(solo ? { alone: true, ...markOf } : {}), ...(tg ? { tag: tg, tagAt: i >= 0 && q[i].tag === tg ? q[i].tagAt || q[i].at : now } : {}), ...(tipAt ? { targetAt: tipAt } : {}), ...kept };
    // 3.00 (k): a base queued again goes ahead of the lanes built on it, so they can land in the same train after it.
    const ahead = i >= 0 ? -1 : q.findIndex((e) => stackOf(e.task, holds)?.task === task);
    if (i >= 0) q.splice(i, 1, { ...rec, at: q[i].at });
    else if (ahead >= 0) q.splice(ahead, 0, rec);
    else q.push(rec);
    return rec;
  }, engine);
  try { const f = fullLandFile(root, engine); writeJson(f, { ...(readJson(f) || {}), handedAt: entry.at }); } catch { /* the idle time counts from the older hand-in */ }
  if (tag !== null && tag !== undefined) { try { const r0 = engineTask(task, { root }); if (r0?.engine === engine || !r0) setEngineTask(task, { engine, ...(r0?.track ? { track: r0.track } : {}), tag: tag || null }, { root }); } catch { /* the queue entry carries it */ } }
  evTop('queued', 'queue', `${task}: ${br} at ${short(head)} waits for the next ${L} train${entry.alone ? ' (it lands alone)' : ''}${entry.tag ? ` (tag ${entry.tag}: only train --engine ${engine} --tag ${entry.tag} takes it)` : ''}`, { engine, agent: agent || `${engine}-train`, task, to: 'producer', meta: { branch: br, head, ...(entry.alone ? { alone: true } : {}), ...(entry.tag ? { tag: entry.tag } : {}), ...crowdMeta, ...(meta && typeof meta === 'object' ? meta : {}) } }); // 2.85: meta.auto when the harness queued it
  // The lane's new shared input files (engines.<x>.rules.share: content-addressed files a lane adds, git-ignored) go to the
  // engine's input folder now, so the rules check and the land run find them. Never overwrites.
  try { shareLaneInputs(root, engine, s, task, (m) => console.error(m)); } catch { /* the train tries again */ }
  // 3.00 (k): the frozen lane lets go of its folder claims (a new task there starts built on it); a stacked lane says what it stands on.
  try { releaseFrozenPaths(task, [agent]); } catch { /* the claims run out by themselves */ }
  try { const sl = stackLine(task, null, holds, root); if (sl) say = `${say}\n${sl}`; } catch { /* the queue entry stands */ }
  return { ok: true, entry, message: `${task} is checked and its ${L} branch ${br} (at ${short(head)}, ${ahead} commit(s) ahead of ${s.target}) is queued for the next ${L} train${entry.tag ? `, tagged ${entry.tag}: npm run task -- train --engine ${engine} --tag ${entry.tag} takes it${tagsWhenIdle(s.cfg) ? `, and the automatic start once no untagged lane waits${tagMaxWaitHours(s.cfg) ? ` or the group has waited ${tagMaxWaitHours(s.cfg)} h` : ''}` : ' (the automatic start never does)'}` : ''}. npm run task -- train --engine ${engine} lands every queued branch on ONE land run (the Line Producer starts it in a quiet window); until then the task stays in progress.${say}` };
}

/** 3.30: queueTests "play": the door's by-name probe on the land script (lands nothing), only once it honours STUDIO_LAND_PROBE. */
const doorProbe = (root, engine, s, task = null) => (!probeHonoured(root, engine, s.cfg) ? null : (sha, tests, min) => {
  const ref = `${refPrefix(engine)}door-${process.pid}`;
  const tip = headOf(s.repo, s.target);
  const ran = (r, hung = false) => { probeRan(root, engine, { r, hung, limitMin: min, cfg: s.cfg, task }); return r; }; // 3.40 (x2)
  if (git(s.repo, 'update-ref', `refs/heads/${ref}`, sha, '').status !== 0) return ran({ status: 'error', why: `could not make the ref ${ref}` });
  const e = { ...process.env, STUDIO_MAIN_ROOT: root, STUDIO_LAND_PROBE: '1', STUDIO_LAND_RETRY: '1', STUDIO_LAND_RETRY_STAGE: 'play', STUDIO_LAND_RETRY_TESTS: tests.join(';'), STUDIO_LAND_RETRY_TESTS_PLAY: tests.join(';'), ...(engine === 'unity' ? { STUDIO_UNITY_PLAYMODE_ARGS: unityFilterArg(tests) } : {}) };
  for (const x of ['STUDIO_LAND_ONLY', 'STUDIO_LAND_KNOWN_RED', 'STUDIO_LAND_FULL', 'STUDIO_LAND_PART', 'STUDIO_LAND_VERIFIED', 'STUDIO_RULES_GREEN', 'STUDIO_RULES_MODE', 'STUDIO_PLAY_FILTER']) delete e[x];
  try {
    const r = spawnSync(process.execPath, [fileURLToPath(new URL('./unity-gate.mjs', import.meta.url)), '--json', '--engine', engine, ...(s.many ? ['--branches', ref] : ['--branch', ref])], { cwd: root, env: e, encoding: 'utf8', windowsHide: true, timeout: Math.max(1, Math.round(min * 60000)) }); // 3.40 (x2): a whole number of ms (a fraction threw)
    const why = headOf(s.repo, s.target) !== tip ? `${s.target} moved during a probe that must land nothing: a land script does not honour STUDIO_LAND_PROBE` : '';
    if (why) { revokeProbe(root, engine, { repo: s.repo, from: tip, to: headOf(s.repo, s.target), why, task }); return { status: 'error', why }; }
    const hung = r.error?.code === 'ETIMEDOUT';
    try { return ran(JSON.parse(String(r.stdout || '').trim().split('\n').filter((x) => x.startsWith('{')).pop()), hung); } catch { return ran({ status: 'error', why: `the land script gave no result (exit ${r.status ?? r.signal ?? '?'})` }, hung); }
  } finally { git(s.repo, 'update-ref', '-d', `refs/heads/${ref}`); }
});

/** The 2.90 compile hand-back words: x { lane, with: [lane], lines, tail }, where: what the lanes in `with` are doing. */
export function noCompileText(x, { target, engine, cc, where }) {
  const w = x.with.map((l) => `${l.task} (${l.branch})`).join(', ');
  const said = x.lines.length ? x.lines : (x.tail || '').split('\n').filter(Boolean).slice(-6);
  return `it does not compile ${w ? `together with ${w}, ${where}` : `on ${target} by itself`} (engines.${engine}.${cc.source}: ${cc.command}). ${w ? `Once ${x.with.length === 1 ? 'it has' : 'they have'} landed, bring ${target} in (${targetMergeCommand(x.lane.task)}) and fix the lines below${x.lines.some((l) => /\bCS01(01|02|11)\b/.test(l)) ? ' (both branches declare the same member or type: keep one)' : ''}` : `Bring ${target} in (${targetMergeCommand(x.lane.task)}) and fix the lines below`}, then task done ${x.lane.task} --train again.\nThe compiler:\n${said.map((l) => `  ${l}`).join('\n')}`;
}

/**
 * 2.92: the compile search at the queue door (engines.<x>.quickCheck): the branch merged with the target (red: refused), then
 * the target + the lanes queued ahead + the branch (a clash: queued, marked). At most STUDIO_QUEUE_COMPILE_RUNS (6) runs for
 * the second, STUDIO_QUEUE_COMPILE_MIN (10) in all. Anything that stops the check queues as before. null when off, else
 * { verdict: pass|red|conflict|clash|unfinished|not-run, say, runs, refused?, clash? }.
 */
function queueCompile(s, lane, { root, engine, ahead = [], env = process.env }) {
  const cc = compileSearchOf(s.cfg);
  // 3.1: engines.<x>.queueCompile true with no compile command: queued as before, said once.
  if (!cc) return queueCompileOn(s.cfg) ? { verdict: 'not-run', runs: 0, say: `The combined compile with the queue was not judged (engines.${engine} has no quickCheck or compileSearch command): queued as before.` } : null;
  const qOn = queueCompileOn(s.cfg);
  const maxRuns = Math.max(1, Math.floor(num(env.STUDIO_QUEUE_COMPILE_RUNS, 6)));
  const end = Date.now() + Math.max(0.1, num(env.STUDIO_QUEUE_COMPILE_MIN, 10)) * 60000;
  let runs = 0; let cap = Infinity; let stop = '';
  const memo = new Map();
  const notRun = (why) => ({ verdict: 'not-run', runs, say: `The compile check at the queue door judged nothing (${why}): queued without it.` });
  try {
    const m = mergedOnTarget(s, lane);
    if (m.conflict) return { verdict: 'conflict', runs, refused: true, say: m.conflict };
    if (m.error) return notRun(m.error);
    const rules = (() => { try { return rulesConfig(engine, { root, env, repo: s.repo, ref: s.target }); } catch { return null; } })();
    const at = (sha) => {
      const tree = out(git(s.repo, 'rev-parse', `${sha}^{tree}`)) || sha;
      if (memo.has(tree)) return memo.get(tree);
      if (runs >= cap || Date.now() >= end) { stop = stop || (runs >= cap ? `${maxRuns} compile runs (STUDIO_QUEUE_COMPILE_RUNS)` : 'its time limit (STUDIO_QUEUE_COMPILE_MIN)'); return { status: 'error', why: stop }; }
      runs += 1;
      const run = () => compileAt({ repo: s.repo, sha, cmd: { ...cc, timeoutMin: Math.min(cc.timeoutMin, Math.max(0.1, (end - Date.now()) / 60000)) }, root, id: `queue-${lane.task}`, engine, rules, env });
      const r = compileCached({ on: qOn, root, engine, repo: s.repo, sha, command: cc.command, by: `queue door (${lane.task})`, run });
      if (r.reused) runs -= 1;
      if (r.status !== 'pass' && r.status !== 'red') stop = stop || r.why;
      memo.set(tree, r);
      return r;
    };
    const chain = (t, ls) => chainOnTarget(s.repo, t, ls, 'queue', engine, { union: unionOf(s.cfg) });
    const one = compileSearch({ repo: s.repo, tip: m.tip, lanes: [lane], chain, at, maxRuns: 99 });
    const ctx = { target: s.target, engine, cc };
    if (one.left.length) return { verdict: 'red', runs, refused: true, say: `${lane.branch}: ${noCompileText(one.left[0], { ...ctx, where: '' })}` };
    if (!one.green) return notRun(one.why);
    const lanes = ahead.map((e) => ({ task: e.task, branch: e.branch, head: headOf(s.repo, e.branch) || e.head })).filter((l) => l.head);
    if (!lanes.length) return { verdict: 'pass', runs, say: '' };
    // 3.1 (harness/queue-compile.mjs): ONE compile with every lane queued ahead; a clash refuses the branch.
    if (qOn) { const d = doorCombined({ root, engine, s, lane, lanes, tip: m.tip, chain, at, cc, rules, env, say: (x) => noCompileText(x, { ...ctx, where: 'queued ahead of it' }) }); return { ...d, runs: runs + d.runs }; }
    runs = 0; cap = maxRuns; stop = '';
    const two = compileSearch({ repo: s.repo, tip: m.tip, lanes: [...lanes, lane], chain, at, maxRuns: 99 });
    const x = two.left.find((y) => y.lane.task === lane.task);
    if (x && x.with.length) {
      const said = noCompileText(x, { ...ctx, where: 'queued ahead of it' });
      return { verdict: 'clash', runs, clash: { with: x.with.map((l) => l.task), lines: x.lines.slice(0, 8), target: m.tip, at: new Date().toISOString() }, say: `Queued, but ${said}\nUntil then a train leaves ${lane.task} out of a batch with ${x.with.map((l) => l.task).join(', ')}; it is checked again once ${x.with.length === 1 ? 'that lane has' : 'they have'} landed or left the queue.` };
    }
    if (stop || two.targetRed || !two.ran) return { verdict: 'unfinished', runs, say: `The compile check with the ${lanes.length} lane(s) queued ahead did not finish (${stop || two.why}): queued as before.` };
    return { verdict: 'pass', runs, say: '' };
  } catch (e) { return notRun(e.message); }
}

/** Copy a lane's new shared input files (rules.share) into the engine's input folder. { copied, skipped } | null. */
export function shareLaneInputs(root, engine, s, task, log = () => {}) {
  const cfg = (() => { try { return rulesConfig(engine, { root, repo: s.repo, ref: s.target }); } catch { return null; } })();
  if (!cfg || !Array.isArray(cfg.share) || !cfg.share.length) return null;
  const laneDir = path.join(root, '.lanes', 'engine', String(task));
  if (!fs.existsSync(laneDir)) return null;
  const to = s.cfg.cwd ? path.resolve(root, s.cfg.cwd) : s.folder;
  if (!to || !fs.existsSync(to)) return null;
  const r = shareInputs({ cfg, laneDir, to, log });
  if (r?.copied?.length) { log(`[unity-train] ${task}: ${r.copied.length} new shared input file(s) copied to ${to.split(path.sep).join('/')}: ${r.copied.slice(0, 4).join(', ')}${r.copied.length > 4 ? ', ...' : ''}`); evTop('inputs_shared', 'queue', `${task}: ${r.copied.length} new shared input file(s) copied to the ${engine} input folder`, { engine, task, meta: { files: r.copied.slice(0, 20) } }); }
  return r;
}

/** The stage a red land run failed in first (from its stage report), or null when it reported none. */
/** 2.99 (a): engines.<x>.landParts splits a batch only when part 1's rules check again costs this many minutes at most. */
const PART_RECHECK_MIN = 3;
const redStagesOf = (r) => (Array.isArray(r?.stages) ? r.stages.filter((x) => x && x.name && !/^(pass|passed|ok|skip|skipped)$/i.test(String(x.status || ''))).map((x) => x.name) : []);
export const firstRedStage = (r) => redStagesOf(r)[0] || null;

/**
 * The stages a red land run is tried once more for before anyone is blamed: engines.<x>.retryStages (a list), or
 * STUDIO_ENGINE_RETRY_STAGES (comma-separated; off: none); for Unity, "play" when neither is set (Play Mode tests wait on frames
 * and time, and fail under load).
 */
export function retryStagesOf(cfg = {}, env = process.env, engine = 'unity') {
  const raw = String(env.STUDIO_ENGINE_RETRY_STAGES ?? '').trim();
  if (raw) return /^(off|0|false|no|none)$/i.test(raw) ? [] : raw.split(',').map((x) => x.trim().toLowerCase()).filter(Boolean);
  if (Array.isArray(cfg.retryStages)) return cfg.retryStages.map((x) => String(x).trim().toLowerCase()).filter(Boolean);
  return engine === 'unity' ? ['play'] : [];
}

/**
 * Blame by evidence, rule 1: for a red batch with named failing tests, the lanes that change a file naming a failing test's class (the
 * test itself, or the code named after it). [{ lane, tests, files }]. Reads refs only; a lane with too many changed files, or a test name
 * with no usable class, yields no evidence.
 */
export function suspectsByFiles({ repo, tip, lanes = [], files = [] } = {}) {
  const named = files.slice(0, 20).map((f) => String(f).replace(/\\/g, '/').replace(/^\.\//, '')).filter((f) => f.includes('.'));
  if (!named.length) return [];
  const found = [];
  for (const lane of lanes) {
    const changed = out(git(repo, 'diff', '--name-only', '--no-renames', `${tip}...${lane.head}`)).split('\n').filter(Boolean);
    if (!changed.length || changed.length > 300) continue;
    const same = (n, c) => n === c || n.endsWith(`/${c}`) || c.endsWith(`/${n}`);
    const hit = changed.filter((c) => named.some((n) => same(n, c)));
    // cover: the named files this lane changes (2.92: every one covered by some lane hands those lanes back at once).
    if (hit.length) found.push({ lane, tests: [], files: hit.slice(0, 6), cover: named.filter((n) => hit.some((c) => same(n, c))) });
  }
  return found;
}
export function suspectsOf({ repo, tip, lanes = [], failures = [] } = {}) {
  const tokens = new Map();
  for (const f of failures.slice(0, 20)) {
    const parts = String(f).replace(/\(.*$/, '').split('.').map((x) => x.trim()).filter(Boolean);
    const cls = parts.length >= 2 ? parts[parts.length - 2] : parts[0];
    if (cls && /^[A-Za-z_][A-Za-z0-9_]{3,}$/.test(cls)) tokens.set(String(f), cls);
  }
  if (!tokens.size) return [];
  const found = [];
  for (const lane of lanes) {
    const files = out(git(repo, 'diff', '--name-only', '--no-renames', `${tip}...${lane.head}`)).split('\n').filter(Boolean);
    if (!files.length || files.length > 300) continue;
    const tests = []; const hit = new Set();
    for (const [name, cls] of tokens) {
      const r = git(repo, 'grep', '-l', '-F', '-w', '-e', cls, lane.head, '--', ...files);
      const fs2 = r.status === 0 ? String(r.stdout || '').split('\n').filter(Boolean).map((l) => l.slice(l.indexOf(':') + 1)) : [];
      if (fs2.length) { tests.push(name); for (const x of fs2) hit.add(x); }
    }
    if (tests.length) found.push({ lane, tests, files: [...hit].slice(0, 6) });
  }
  return found;
}

/**
 * Blame by evidence, rule 2, when the class name finds no single lane (a helper or fixture beside the test changed): a lane matches a test
 * when it changes a test file (Tests.cs, or under /Tests/) whose text at the lane's head declares the test's namespace (its full name less
 * class and method), or a file named after its class. [{ lane, tests, files }], as suspectsOf.
 */
export function suspectsByNamespace({ repo, tip, lanes = [], failures = [] } = {}) {
  const want = [];
  for (const f of failures.slice(0, 20)) {
    const parts = String(f).replace(/\(.*$/, '').split('.').map((x) => x.trim()).filter(Boolean);
    if (parts.length < 2) continue;
    const cls = parts[parts.length - 2];
    const ns = parts.slice(0, -2).join('.');
    if (!/^[A-Za-z_][A-Za-z0-9_]*$/.test(cls) || (ns && !/^[A-Za-z_][A-Za-z0-9_.]*$/.test(ns))) continue;
    want.push({ name: String(f), cls, ns });
  }
  if (!want.length) return [];
  const found = [];
  for (const lane of lanes) {
    const files = out(git(repo, 'diff', '--name-only', '--no-renames', '--diff-filter=ACMR', `${tip}...${lane.head}`)).split('\n').filter(Boolean);
    if (!files.length || files.length > 300) continue;
    const testFiles = files.filter((x) => /Tests\.cs$/i.test(x) || /(^|\/)Tests\//.test(x)).slice(0, 60);
    const texts = new Map();
    const textOf = (x) => { if (!texts.has(x)) texts.set(x, String(git(repo, 'show', `${lane.head}:${x}`).stdout || '')); return texts.get(x); };
    const tests = []; const hit = new Set();
    for (const w of want) {
      const byName = files.filter((x) => path.posix.basename(x).replace(/\.[^.]*$/, '') === w.cls);
      const nsRe = w.ns ? new RegExp(`\\bnamespace\\s+${w.ns.replace(/\./g, '\\s*\\.\\s*')}\\s*[;{\\r\\n]`) : null;
      const byNs = nsRe ? testFiles.filter((x) => nsRe.test(textOf(x))) : [];
      if (byName.length || byNs.length) { tests.push(w.name); for (const x of [...byName, ...byNs]) hit.add(x); }
    }
    if (tests.length) found.push({ lane, tests, files: [...hit].slice(0, 6) });
  }
  return found;
}

/** A test's full name in parts: { name, cls, ns } (cls null when it has no usable class). */
const testParts = (f) => {
  const parts = String(f).replace(/\(.*$/, '').split('.').map((x) => x.trim()).filter(Boolean);
  const cls = parts.length >= 2 ? parts[parts.length - 2] : null;
  return { name: String(f), cls: cls && /^[A-Za-z_][A-Za-z0-9_]{2,}$/.test(cls) ? cls : null, ns: parts.slice(0, -2).join('.') };
};

/** 2.85: the files at `ref` that declare a class (C#, GDScript, Python), 5 at most. */
export function testFilesAt(repo, ref, cls) {
  if (!ref || !cls || !/^[A-Za-z_][A-Za-z0-9_]*$/.test(cls)) return [];
  const r = git(repo, 'grep', '-l', '-E', '-e', `(class|struct|record|class_name)[[:space:]]+${cls}([^A-Za-z0-9_]|$)`, ref, '--');
  return r.status === 0 ? String(r.stdout || '').split('\n').filter(Boolean).map((l) => l.slice(l.indexOf(':') + 1)).slice(0, 5) : [];
}

/**
 * Which lanes are tied to which failing tests, by every evidence rule: the class rule, the namespace rule, the class
 * file less "Tests" (ShopTests: Shop.cs), and the assembly folder (.asmdef that holds the test's file). { byTest: {
 * name: [task] }, byLane: Map task -> { lane, tests, files, rules }, unjudged: [task] } (unjudged: too many files).
 */
export function tiesOf({ repo, tip, lanes = [], failures = [] } = {}) {
  const want = [...new Set(failures)].slice(0, 20).map(testParts);
  const byTest = Object.fromEntries(want.map((w) => [w.name, []]));
  const byLane = new Map();
  const unjudged = [];
  const asmCache = new Map();
  const tie = (lane, test, files, rule) => {
    if (!byLane.has(lane.task)) byLane.set(lane.task, { lane, tests: [], files: [], rules: [] });
    const t = byLane.get(lane.task);
    if (!t.tests.includes(test)) t.tests.push(test);
    for (const f of files) if (!t.files.includes(f) && t.files.length < 6) t.files.push(f);
    if (!t.rules.includes(rule)) t.rules.push(rule);
    if (!byTest[test].includes(lane.task)) byTest[test].push(lane.task);
  };
  if (!want.length) return { byTest, byLane, unjudged };
  for (const [rule, found] of [['class', suspectsOf({ repo, tip, lanes, failures: want.map((w) => w.name) })], ['namespace', suspectsByNamespace({ repo, tip, lanes, failures: want.map((w) => w.name) })]]) {
    for (const f of found) for (const t of f.tests) tie(f.lane, t, f.files, rule);
  }
  const atTip = new Map(want.map((w) => [w.name, w.cls ? testFilesAt(repo, tip, w.cls) : []]));
  for (const lane of lanes) {
    const changed = out(git(repo, 'diff', '--name-only', '--no-renames', `${tip}...${lane.head}`)).split('\n').filter(Boolean);
    if (changed.length > 300) { unjudged.push(lane.task); continue; }
    if (!changed.length) continue;
    for (const w of want) {
      if (!w.cls) continue;
      const stem = w.cls.replace(/Tests?$/, '');
      const byStem = stem.length >= 3 && stem !== w.cls ? changed.filter((x) => path.posix.basename(x).replace(/\.[^.]*$/, '') === stem) : [];
      if (byStem.length) tie(lane, w.name, byStem, 'class-file');
      const homes = [...atTip.get(w.name).map((f) => asmFolderOf(repo, tip, f, asmCache)), ...testFilesAt(repo, lane.head, w.cls).map((f) => asmFolderOf(repo, lane.head, f, asmCache))];
      const inAsm = changed.filter((x) => homes.some((d) => d && d !== '.' && x.startsWith(`${d}/`)));
      if (inAsm.length) tie(lane, w.name, inAsm, 'assembly');
    }
  }
  return { byTest, byLane, unjudged };
}

// 2.85: the target's own red tests in the daily full land run, and the train's hand-back records.
const baselineFile = (root, engine) => path.join(root, '.studio', 'train', `${engine}-full-baseline.json`);
/** The engine's full-run baseline: { at, target, failing: [names], source, told } ({ failing: [] } when none). */
export function readFullBaseline(root, engine = 'unity') {
  const j = readJson(baselineFile(root, engine));
  return j && typeof j === 'object' && Array.isArray(j.failing) ? { ...j, failing: j.failing.filter((x) => typeof x === 'string') } : { failing: [] };
}
const handbacksFile = (root, engine) => path.join(root, '.studio', 'train', `${engine}-handbacks.json`);
/** What the train handed each task back for: { [task]: { train, branch, head, reason, cause, files, tests, targetAt, at } }. */
export function readHandbacks(root, engine = 'unity') {
  const j = readJson(handbacksFile(root, engine));
  return j && typeof j === 'object' && !Array.isArray(j) ? j : {};
}
const editHandbacks = (root, engine, fn) => { try { withLandLock(root, () => { const h = readHandbacks(root, engine); fn(h); writeJson(handbacksFile(root, engine), h); }, { name: `${engine}-train-handbacks`, waitMs: 30000 }); } catch { /* a record only */ } };

/**
 * 2.85: would queueing `br` at `head` repeat the red the train handed it back for? The record when every commit on the branch since
 * that red is a merge of the target (no commit of its own) and the target changed none of the files the red's evidence names (with
 * no file named: the target has not moved); else null.
 */
export function unchangedSinceRed(s, rec, br, head) {
  if (!rec || rec.branch !== br || !rec.head || !rec.reason) return null;
  // 2.86: a hand-back for a merge conflict with the target is fixed by merging the target: a new head that holds the target's current
  // tip counts as changed, even when the target touched none of the conflicting files.
  if (head !== rec.head && /(^|: )it conflicts with the target/.test(String(rec.reason))) { const tip = headOf(s.repo, s.target); if (tip && isAncestor(s.repo, tip, head)) return null; }
  if (head !== rec.head) {
    if (!isAncestor(s.repo, rec.head, head)) return null;
    // Commits on the branch since the red that the target does not hold: none may be a commit of its own.
    if (out(git(s.repo, 'rev-list', '--no-merges', `${rec.head}..${head}`, '--not', `refs/heads/${s.target}`))) return null;
    for (const line of out(git(s.repo, 'rev-list', '--merges', '--parents', `${rec.head}..${head}`, '--not', `refs/heads/${s.target}`)).split('\n').filter(Boolean)) {
      const others = line.split(' ').slice(2);
      if (!others.length || !others.every((p) => isAncestor(s.repo, p, `refs/heads/${s.target}`))) return null;
    }
  }
  const tipNow = headOf(s.repo, s.target);
  const files = Array.isArray(rec.files) ? rec.files.filter(Boolean) : [];
  if (!rec.targetAt || !tipNow) return null;
  if (files.length) { const d = git(s.repo, 'diff', '--name-only', `${rec.targetAt}..${tipNow}`, '--', ...files); if (d.status !== 0 || out(d)) return null; }
  else if (tipNow !== rec.targetAt) return null;
  return rec;
}


// ---- 2.86: what the train keeps about tests and trees ----
// A crew's one flaky Play Mode test (red about half the time) cost two one-branch trains their branch and a 6-branch
// train 6.5 h: a red on a listed flaky test was a branch's fault after one retry, with no look at the target alone.

/** engines.<x>.flakyRetries: how often a red on listed flaky tests only is run again by name (default 2, 0 to 5). */
export function flakyRetriesOf(cfg = {}) {
  const n = Number(cfg?.flakyRetries);
  return Number.isFinite(n) ? Math.max(0, Math.min(5, Math.floor(n))) : 2;
}

/**
 * 2.86: the listed flaky tests a probe found red on the target alone within engines.<x>.knownRedHours (default 0: off).
 * { names, probes: [{ test, train, at, target }] }. Never a test that is not on flakyTests.
 */
export function knownRedOf(root, engine, cfg = {}, now = Date.now(), env = process.env) {
  const h = Number(cfg?.knownRedHours);
  if (!Number.isFinite(h) || h <= 0) return { names: [], probes: [] };
  const isFlaky = flakyMatcher(cfg.flakyTests);
  const all = Object.entries(readFlakes(root, engine).tests).filter(([n, t]) => isFlaky(n) && t?.probeRed && now - Date.parse(t.probeRed.at) <= h * 3600000 && !(t.probeGreen && Date.parse(t.probeGreen.at) > Date.parse(t.probeRed.at))).map(([n, t]) => ({ test: n, ...t.probeRed }));
  // 3.41 (e): a test the last full run found red, with lanes landed since the last green one, is never known red.
  const k = fullRedKept(root, engine, env);
  const probes = all.filter((p) => !k?.tests.includes(p.test));
  const kept = all.filter((p) => !probes.includes(p)).map((p) => p.test);
  return { names: probes.map((p) => p.test), probes, ...(kept.length ? { kept, keptBy: k } : {}) };
}

/** 2.86: tests a probe found red on the target alone at exactly this tip (a later green probe on it clears one). */
export const targetRedAt = (root, engine, tip) => Object.entries(readFlakes(root, engine).tests).filter(([, t]) => t?.probeRed?.target && t.probeRed.target === tip && !(t.probeGreen?.target === tip && Date.parse(t.probeGreen.at) > Date.parse(t.probeRed.at))).map(([n]) => n);

const probeFile = (root, engine) => path.join(root, '.studio', 'train', `${engine}-probe.json`);
/**
 * 2.86: does the engine's land script honour STUDIO_LAND_PROBE=1 (land nothing)? A run of the target alone is safe either way (its
 * branch is the target itself); a by-name step on lanes is not, so it is used only when the script said so in a run told
 * STUDIO_LAND_PROBE=1 (an output line "[land-probe] honoured", or "probe": true in its stage report), or the owner set
 * engines.<x>.landProbe true. A run that moved the target anyway withdraws it until a person removes .studio/train/<x>-probe.json.
 */
export function probeHonoured(root, engine = 'unity', cfg = {}) {
  const j = readJson(probeFile(root, engine));
  if (j?.revoked) return false;
  return cfg?.landProbe === true || j?.honoured === true;
}
const noteProbe = (root, engine, rec) => { try { const j = readJson(probeFile(root, engine)); if (j?.revoked && !rec.revoked) return; if (j?.honoured === rec.honoured && !rec.revoked) return; writeJson(probeFile(root, engine), { ...rec, ...(j?.armed && !rec.revoked ? { armed: j.armed } : {}), at: new Date().toISOString() }); } catch { /* a record only */ } };
/** 3.40 (p): the probe moved the target: revoked; with doorV2 the record keeps the two heads and the moving commit's subject. 3.40 (x2): of an armed probe, its turn-off (failed). */
export const revokeProbe = (root, engine, { repo, from, to, why, train, task = null, env = process.env }) => {
  const rec = { honoured: false, revoked: true, why, ...(train ? { train } : {}), ...(doorV2(env) ? { from, to, subject: out(git(repo, 'log', '-1', '--format=%s', to)) } : {}) };
  const j = doorV2(env) ? readJson(probeFile(root, engine)) : null;
  if (j?.armed && !j.revoked) probeAutoOff(root, engine, { kind: 'failed', why: `failed: ${why}`, armed: j.armed, train, task, rec }); else noteProbe(root, engine, rec);
};
/**
 * 3.40 (x2), doorV2: an armed probe (probe on) turns itself off: the record revoked with auto, kind, why and the armed block it
 * undoes; one warn event to the overseer and a decision record. Nobody is blamed: no lane is touched.
 */
function probeAutoOff(root, engine, { kind, why, armed, train = null, task = null, log = null, rec = {} }) {
  try { writeJson(probeFile(root, engine), { ...rec, honoured: false, revoked: true, auto: true, kind, why, armed, ...(train ? { train } : {}), ...(task ? { task } : {}), at: new Date().toISOString() }); } catch { return; }
  const msg = `The ${engine} Play Mode probe turned itself off (${why}); it undoes ${armed.by}'s probe on of ${String(armed.at || '').slice(0, 16)} ("${armed.why}"). Nobody is blamed. Back on: npm run engine -- probe on --engine ${engine} --by <name> --why "<text>" (a person or the overseer).`;
  try { log?.(msg); emitEvent({ type: `task.train.${engine}.probe_auto_off`, agent: `${engine}-train`, to: 'overseer', status: 'warn', msg: msg.slice(0, 600), meta: { engine, kind, why: why.slice(0, 300), armedBy: armed.by, armedWhy: armed.why, armedAt: armed.at || null, ...(train ? { train } : {}), ...(task ? { task } : {}) } }); } catch { /* the record says it */ }
  logDecision({ action: 'engine probe auto-off', subject: `${engine} Play Mode probe`, by: `${engine}-train`, as: 'agent', why, evidence: `armed by ${armed.by} at ${String(armed.at || '').slice(0, 16)}: ${armed.why}`, root });
}
/**
 * 3.40 (x2), doorV2: one probe run (STUDIO_LAND_PROBE=1, tests by name) of an armed probe. Clean (a verdict: pass, or red with
 * named tests; shown honoured; the target did not move) ends its trial and resets the count; failed (no verdict) or hung (past its
 * limit) turns it off on trial, after it engines.<x>.play.probeOffAfter (3) in a row. A run that never ran counts for nothing.
 */
export function probeRan(root, engine, { r, hung = false, limitMin = null, cfg = {}, train = null, task = null, log = null, env = process.env } = {}) {
  try {
    const j = doorV2(env) ? readJson(probeFile(root, engine)) : null;
    const a = j?.armed;
    if (!a || j.revoked || !r || r.reused || ['not-run', 'refused', 'killed', 'cancelled', 'skipped', 'conflict', 'rules-dropped'].includes(r.status) && !hung) return;
    const verdict = r.status === 'pass' || (r.status === 'red' && r.failures?.length > 0);
    const shown = r.probeAck || cfg?.landProbe === true;
    const kind = hung || r.timedOut ? 'hung' : verdict && shown ? 'clean' : 'failed';
    if (kind === 'clean') { if (!a.passedAt || a.inRow) writeJson(probeFile(root, engine), { ...j, armed: { ...a, passedAt: a.passedAt || new Date().toISOString(), inRow: 0 } }); return; }
    const n = Number.isInteger(cfg?.play?.probeOffAfter) && cfg.play.probeOffAfter >= 1 ? cfg.play.probeOffAfter : 3;
    const inRow = (a.inRow || 0) + 1;
    if (a.passedAt && inRow < n) { writeJson(probeFile(root, engine), { ...j, armed: { ...a, inRow } }); return; }
    const said = `${r.status}${r.code !== undefined && r.code !== null ? `, exit ${r.code}` : ''}: ${String(r.why || '').split('\n')[0].slice(0, 200)}`;
    const seen = kind === 'hung' ? `ran past its time limit${limitMin ? ` of ${Math.round(limitMin * 100) / 100} min` : ''} (${said})` : verdict ? `${r.status === 'pass' ? 'passed' : 'was red'} but did not show it honours STUDIO_LAND_PROBE (no "[land-probe] honoured")` : `gave no verdict (${said})`;
    probeAutoOff(root, engine, { kind, why: `${kind}: ${a.passedAt ? `${inRow} failed or hung probe runs in a row (engines.${engine}.play.probeOffAfter ${n}); the last ` : 'on trial, the probe run '}${seen}`, armed: a, train, task, log });
  } catch { /* a record only */ }
}
const probeOffFile = engineFileOf('probe-off.json', 'train');
/**
 * 3.40 (p), doorV2: while the probe is revoked (or, with queueTests "play", not shown honoured yet) one line: since when,
 * why, how many hand-in checks could not judge engine tests since, and how it comes back. warn: one warn event a day.
 */
export function probeOff(root, engine = 'unity', { cfg = {}, now = Date.now(), warn = false, env = process.env } = {}) {
  if (!doorV2(env)) return '';
  const j = readJson(probeFile(root, engine)) || {};
  if (!j.revoked && (queueTestsMode(cfg) !== 'play' || probeHonoured(root, engine, cfg))) return '';
  const since = j.revoked ? String(j.at || '') : '';
  const n = (readJson(engineFileOf('queue-tests.json')(root, engine)) || []).filter((x) => String(x?.at || '') >= since && (x.notJudged || []).some((m) => m.runner === 'Play Mode probe')).length;
  const line = j.revoked
    ? `The ${engine} Play Mode probe is off since ${since.slice(0, 16).replace('T', ' ')} UTC: ${j.why || 'revoked'}${j.to ? ` (${j.from ? short(j.from) : '?'} -> ${short(j.to)}, "${j.subject || ''}")` : ''}; ${n} hand-in check(s) since could not judge engine tests. Turn it back on: npm run engine -- probe on --engine ${engine} --by <name> --why "<text>" (a person or the overseer; the next probe has to show it honours STUDIO_LAND_PROBE again).`
    : `The ${engine} Play Mode probe has not shown it honours STUDIO_LAND_PROBE yet (engines.${engine}.queueTests is "play"); ${n} hand-in check(s) could not judge engine tests. It comes on once the land script prints "[land-probe] honoured" in a run told STUDIO_LAND_PROBE=1, or with engines.${engine}.landProbe true (docs/NATIVE-ENGINE.md).`;
  const day = new Date(now).toISOString().slice(0, 10);
  if (warn && readJson(probeOffFile(root, engine))?.day !== day) {
    try { writeJson(probeOffFile(root, engine), { day }); emitEvent({ type: `task.train.${engine}.probe_off`, agent: `${engine}-train`, to: 'overseer', status: 'warn', msg: line.slice(0, 600), meta: { engine, revoked: Boolean(j.revoked), since: since || null, checks: n } }); } catch { /* the status line says it */ }
  }
  return line;
}
/** 3.40 (p): `npm run engine -- probe on`: a person or the overseer clears a revoke (logged); refused for any other agent shell. */
export function probeOn(root, { engine = 'unity', by = '', why = '', env = process.env } = {}) {
  const who = String(by || '').trim().slice(0, 60); const reason = String(why || '').trim().slice(0, 300);
  if (!who || !reason) return { ok: false, message: `Usage: npm run engine -- probe on --engine ${engine} --by <name> --why "<text>"` };
  const no = personOrOverseer({ by: who, env, overseer: readOverseer(root).agent || '', what: `turn the ${engine} Play Mode probe back on` });
  if (no) return { ok: false, message: no };
  const j = readJson(probeFile(root, engine));
  if (!j?.revoked) return { ok: true, message: `The ${engine} Play Mode probe is not revoked: nothing to turn on.` };
  // 3.40 (x2): with doorV2 the switch-on is kept (armed) and on trial until one probe run ends cleanly.
  if (doorV2(env)) writeJson(probeFile(root, engine), { armed: { by: who, why: reason, at: new Date().toISOString() }, at: new Date().toISOString() }); else fs.rmSync(probeFile(root, engine), { force: true });
  fs.rmSync(probeOffFile(root, engine), { force: true });
  logDecision({ action: 'engine probe on', subject: `${engine} Play Mode probe`, by: who, as: asCaller(null, env), why: reason, evidence: `revoked ${String(j.at || '').slice(0, 16)}: ${j.why || ''}`, root });
  try { emitEvent({ type: `task.train.${engine}.probe_on`, agent: who, to: 'producer', msg: `${who} turned the ${engine} Play Mode probe back on: ${reason}`.slice(0, 600), meta: { engine, revokedAt: j.at || null } }); } catch { /* the decision log has it */ }
  return { ok: true, message: `The ${engine} Play Mode probe's revoke is cleared (logged as a decision). The next probe has to show it honours STUDIO_LAND_PROBE again before by-name steps use it.${doorV2(env) ? ' It is on trial: a probe run that fails or hangs before one ends cleanly turns it off again by itself (docs/NATIVE-ENGINE.md).' : ''}` };
}

/**
 * 3.42 (f) STUDIO_DEV_SPEED: `speed <1-100|off> [--slip 1-3]` or `speed unpin <class>`, --by and --why: a person, the overseer or
 * a Producer session (permission.mjs personOrOverseer). Kept in .studio/engine/<x>-speed.json; a decision and one event.
 */
export function speedSet(root, { engine = 'unity', value = '', cls = '', slip = null, by = '', why = '', env = process.env } = {}) {
  if (!devSpeedOn(env)) return { ok: false, message: 'speed: STUDIO_DEV_SPEED is off: nothing was changed, and a stored speed is ignored everywhere (docs/NATIVE-ENGINE.md, "Dev speed").' };
  const who = String(by || '').trim().slice(0, 60); const reason = String(why || '').trim().slice(0, 300); const unpin = value === 'unpin';
  if (!who || !reason || !value || (unpin && !cls)) return { ok: false, message: `Usage: npm run engine -- speed <1-100|off> --engine ${engine} --by <name> --why "<text>" [--slip <1-3>]  |  speed unpin <class> --engine ${engine} --by <name> --why "<text>"` };
  const no = personOrOverseer({ by: who, env, overseer: readOverseer(root).agent || '', what: `set the ${engine} game speed`, producer: true });
  if (no) return { ok: false, message: no };
  const f = speedFileOf(root, engine); const j = readJson(f) || {}; const at = new Date().toISOString();
  const n = /^off$/i.test(value) ? 1 : /^\d+(\.\d+)?$/.test(value) ? Number(value) : NaN;
  const sl = slip == null ? 1.25 : /^\d+(\.\d+)?$/.test(String(slip)) ? Number(slip) : NaN;
  if (!unpin && !(n >= 1 && n <= 100)) return { ok: false, message: `speed: "${String(value).slice(0, 40)}" is not a speed from 1 to 100 (or off): nothing was changed.` };
  if (!unpin && !(sl >= 1 && sl <= 3)) return { ok: false, message: `speed: --slip "${String(slip).slice(0, 40)}" is not from 1 to 3: nothing was changed.` };
  const pins = Array.isArray(j.pinned) ? j.pinned : [];
  if (unpin && !pins.includes(cls)) return { ok: true, message: `${cls} is not pinned to normal speed: nothing to take off.` };
  writeJson(f, unpin ? { ...j, pinned: pins.filter((c) => c !== cls) } : { ...j, speed: n, slip: sl, by: who, why: reason, at });
  const said = unpin ? `${who} took ${cls} off the ${engine} normal-speed pin list` : `${who} set the ${engine} game speed to ${n}x (slip ${sl}) for the train's complete batch runs`;
  logDecision({ action: unpin ? 'engine speed unpin' : 'engine speed', subject: unpin ? cls : `${engine} game speed`, by: who, as: asCaller(null, env), why: reason, evidence: unpin ? `pinned since a speed miss` : `${Number(j.speed) || 1}x -> ${n}x, slip ${sl}; ${speedNotes(root, { engine, n }).join('; ')}`, root });
  try { emitEvent({ type: `task.train.${engine}.speed`, agent: who, to: 'producer', msg: `${said}: ${reason}`.slice(0, 600), meta: { engine, ...(unpin ? { unpin: cls } : { speed: n, slip: sl, was: Number(j.speed) || 1 }) } }); } catch { /* the decision log has it */ }
  return { ok: true, message: `${said} (logged as a decision).${unpin ? '' : ` ${speedNotes(root, { engine, n }).join('. ')}.`}${unpin || n === 1 ? '' : ' By-name steps, the full run, the target alone, probes and land-ahead runs stay at normal speed (docs/NATIVE-ENGINE.md, "Dev speed").'}` };
}

const greenFile = (root, engine) => path.join(root, '.studio', 'train', `${engine}-green.json`);
/** 2.86: the green record: [{ tree, target, kind, train, at }], newest last, 200 at most. */
export function readGreen(root, engine = 'unity') { const j = readJson(greenFile(root, engine)); return Array.isArray(j) ? j.filter((x) => x && x.tree && x.target && x.kind) : []; }
export const greenHas = (root, engine, { tree, target, kind }) => readGreen(root, engine).find((x) => x.tree === tree && x.target === target && x.kind === kind) || null;
const noteGreen = (root, engine, rec) => { try { withLandLock(root, () => { const g = readGreen(root, engine).filter((x) => !(x.tree === rec.tree && x.target === rec.target && x.kind === rec.kind)); g.push({ ...rec, at: new Date().toISOString() }); writeJson(greenFile(root, engine), g.slice(-200)); }, { name: `${engine}-train-green`, waitMs: 30000 }); } catch { /* a record only */ } };

/**
 * 2.86: the queued lanes that wait for the target: a train ended "waiting for the target" on them (red on the target alone)
 * and the target has not moved since. A Set of task ids.
 */
export function waitingOnTarget(root, engine = 'unity', queue = null) {
  const q = Array.isArray(queue) ? queue : readUnityQueue(root, engine);
  if (!q.some((e) => e?.waitTarget?.target)) return new Set();
  const s = unityTrainSettings(root, engine);
  const tip = s.error ? null : headOf(s.repo, s.target);
  const qd = new Set(activeQuarantine(root, engine).map((e) => e.test));
  return new Set(q.filter((e) => e?.waitTarget?.target && e.waitTarget.target === tip && !(e.waitTarget.tests?.length && e.waitTarget.tests.every((t) => qd.has(t)))).map((e) => e.task));
}

/** 2.90: one line when the rules check judged no lane on 2 or more trains in a row (engine-rules.mjs rulesNoJudge), else ''. */
export function rulesIdleLine(root, engine = 'unity') {
  const L = [];
  try { const nj = rulesNoJudge(root, engine); if (nj && nj.n >= 2) L.push(`The ${labelOf(engine)} rules check judged no lane on the last ${nj.n} trains (${Math.round(nj.minutes)} min spent on it since ${String(nj.since).slice(0, 16)}): ${nj.why}. Change: ${nj.fix}.`); } catch { /* none */ }
  // 2.91: the owed full rules run red (or timed out) on the target alone: no lane is blamed; it waits for the target to change.
  try { const fr = rulesFullRed(root, engine); if (fr) L.push(`The ${labelOf(engine)} full rules run on the target alone is ${fr.status === 'red' ? 'red' : 'not green'} at ${short(fr.tip)} (${String(fr.at).slice(0, 16)}): ${fr.why}${fr.failures?.length ? ` (${fr.failures.slice(0, 3).join(', ')})` : ''}. No lane is blamed; it runs again when the target changes under what the rules tests read. A fix task is wanted.`); } catch { /* none */ }
  return L.join('\n');
}

/**
 * 2.90: may this train use the second gate now (harness/engine-gates.mjs parallelUse)? The switch, a second gate, the probe
 * record, and the machine budget: the engine line's, the heavy slots and the job kind's cap (the smallest), and free RAM against
 * two runs' floor.
 */
export function parallelNow(root, engine, cfg = {}, env = process.env) {
  const state = parallelState(root, engine);
  let admit = null;
  try {
    // 3.41 (c) STUDIO_RIG_LIVE: the machine's own numbers (live headroom, slots from the scan), not the defaults.
    const profile = rigLive(env) ? machineProfile(root, { env }) : null;
    const es = engineSlotsAt(root, env, { engine, ...(profile ? { profile } : {}) });
    const kind = engineTarget(engine, { root })?.heavyKind || 'heavy';
    const lc = landCap(root, engine, kind, { env });
    const caps = (lc ? [lc] : [maxConcurrent(kind, { root, env }), maxConcurrent(capGroup(kind), { root, env })]).filter((x) => Number.isFinite(x));
    const slots = Math.min(es > 0 ? es : Infinity, heavySlotsAt(root, env, profile), ...caps);
    const needGb = 2 * (Number(engineFloor(engine, { env, root }).gb) || 0);
    admit = { slots, needGb, freeGb: floorFree(needGb, { env, ...(profile ? { profile } : {}) }).freeGb };
  } catch { admit = { slots: 1 }; }
  return { ...parallelUse({ state, cfg, probeOk: probeHonoured(root, engine, cfg), admit, env }), state, admit };
}

export { retryNames, nextStep, bisectPlan, unityFilterArg };

/** The cancel file a person's `train cancel` writes before it stops a train (read only, never written here). */
export const cancelFile = (root, engine = 'unity') => path.join(root, '.studio', 'train', `${engine}-cancel.json`);
export function cancelledTrain(root, engine, id) {
  try {
    const j = JSON.parse(fs.readFileSync(cancelFile(root, engine), 'utf8').replace(/^\uFEFF/, ''));
    if (!j || typeof j !== 'object') return null;
    const named = [j.train, j.id, j.trainId].map((x) => (x == null ? '' : String(x)));
    return named.includes(String(id)) ? { by: typeof j.by === 'string' ? j.by.slice(0, 60) : null, onBehalfOf: typeof j.onBehalfOf === 'string' ? j.onBehalfOf.slice(0, 60) : null, why: typeof j.why === 'string' ? j.why.slice(0, 200) : null } : null;
  } catch { return null; }
}

/**
 * The one right to announce a train's cancel: the train that notices it and `train cancel` both ask, the first gets true
 * (an exclusive create of a marker named for the train), so exactly one `cancelled` event is written whoever is first.
 */
export function claimCancelEvent(root, engine, id) {
  const f = path.join(root, '.studio', 'train', `${engine}-cancel-${id}.announced`);
  try { fs.mkdirSync(path.dirname(f), { recursive: true }); fs.writeFileSync(f, new Date().toISOString(), { flag: 'wx' }); return true; } catch (e) { return e?.code !== 'EEXIST'; }
}

/**
 * Is a full land run due? Every STUDIO_ENGINE_FULL_LAND_HOURS (engines.<x>.fullLandHours, 24; 0 or off: never), counted
 * from the last full pass (at in .studio/engine/<engine>-full-land.json; no record: the clock starts now). Overdue past
 * engines.<x>.fullLandMaxHours (default 2 x). 2.98: not due while it backs off (next): { why, overdue, hours, maxHours, wait }.
 */
const fullLandFile = (root, engine) => path.join(root, '.studio', 'engine', `${engine}-full-land.json`);
export function fullLandDue(root, engine, cfg = {}, env = process.env, now = Date.now(), { start = true } = {}) {
  const raw = String(env.STUDIO_ENGINE_FULL_LAND_HOURS ?? cfg.fullLandHours ?? '').trim();
  const no = { why: '', overdue: false, hours: null, maxHours: null };
  if (/^(off|false|no)$/i.test(raw)) return no;
  const h = raw === '' ? 24 : Number(raw);
  if (!Number.isFinite(h) || h <= 0) return no;
  const mx = Number(cfg.fullLandMaxHours);
  const maxHours = Number.isFinite(mx) && mx >= h ? mx : 2 * h;
  const rec = readJson(fullLandFile(root, engine)) || {};
  const at = Date.parse(rec.at || '');
  if (!Number.isFinite(at)) {
    if (start) { try { writeJson(fullLandFile(root, engine), { at: new Date(now).toISOString(), id: null, clock: 'started', ...(rec.landed ? { landed: rec.landed } : {}) }); } catch { /* asked again next time */ } }
    return { ...no, hours: h, maxHours };
  }
  const age = now - at;
  // 3.41 (e): after a red full run, its fix task closed: the next full run is owed at once.
  const owed = fullRedLanesOn(env) && rec.red?.task && !taskOpen(root, rec.red.task) ? `the fix task ${rec.red.task} of the red full run is closed: a full run is owed now to confirm the fix (STUDIO_FULL_RED_LANES)` : '';
  if (age < h * 3600000 && !owed) return { ...no, hours: h, maxHours };
  if (now < Date.parse(rec.next || '')) return { ...no, hours: h, maxHours, wait: { until: rec.next, why: rec.nextWhy || 'the last try gave no result' } };
  const overdue = age >= maxHours * 3600000;
  if (owed && !overdue) return { why: owed, overdue, hours: h, maxHours };
  return { why: overdue ? `the last full land run that passed is older than ${maxHours} h (engines.${engine}.fullLandMaxHours): overdue` : `the last full land run that passed is older than ${h} h`, overdue, hours: h, maxHours };
}

/**
 * 3.41 (e) STUDIO_FULL_RED_LANES (off by default). The full-land record keeps the landings since the last green full run
 * (landed: [{ task, agent, head, lane, from, at }]) and the last red full run (red: { tests, task, at, train }); a green full
 * run clears both. fullRedLanes: those landings, newest first, and per failing class the ones tied to it (tiesOf, with each
 * landing's own change). fullRedKept: the tests no known-red allowance may take while landings are recorded.
 */
function fullRedLanes(root, engine, { repo, tests = [], env = process.env } = {}) {
  if (!fullRedLanesOn(env)) return null;
  const landed = (readJson(fullLandFile(root, engine))?.landed || []).slice().reverse();
  const byTest = {};
  for (const from of [...new Set(landed.map((x) => x.from))]) {
    try { const t = tiesOf({ repo, tip: from, lanes: landed.filter((x) => x.from === from).map((x) => ({ task: x.task, head: x.lane })), failures: tests }); for (const [n, ls] of Object.entries(t.byTest)) byTest[n] = [...(byTest[n] || []), ...ls]; } catch { /* nothing narrows it */ }
  }
  const byClass = {};
  for (const n of [...new Set(tests)].slice(0, 20)) { const c = testParts(n).cls || n; byClass[c] = landed.map((x) => x.task).filter((t) => (byClass[c] || []).includes(t) || (byTest[n] || []).includes(t)); }
  return { lanes: landed.map(({ task, agent, head, at }) => ({ task, agent, head, at })), byClass };
}
function fullRedKept(root, engine, env = process.env) {
  if (!fullRedLanesOn(env)) return null;
  const rec = readJson(fullLandFile(root, engine)) || {};
  return rec.landed?.length && rec.red?.tests?.length ? { tests: rec.red.tests, task: rec.red.task || null, lanes: rec.landed.map((x) => x.task) } : null;
}
const fullRedKeptSay = (engine, k, what, train) => { try { emitEvent({ type: `task.train.${engine}.full_red_kept`, agent: `${engine}-train`, to: 'producer', status: 'warn', track: `engine:${engine}`, msg: `${k.tests.slice(0, 3).join(', ')}${k.tests.length > 3 ? ', ...' : ''} not taken as already red: the last full run found ${k.tests.length === 1 ? 'it' : 'them'} red with ${k.lanes.length} lane(s) landed since the last green full run (${k.lanes.slice(-5).join(', ')}; fix task ${k.task || 'not filed'}); ${what}. Only a green full run clears this (STUDIO_FULL_RED_LANES)`.slice(0, 600), meta: { engine, tests: k.tests.slice(0, 20), lanes: k.lanes.slice(-20), task: k.task, train } }); } catch { /* the train goes on */ } };

/**
 * 3.41 (d), STUDIO_PLAY_MAP_FILL: why the Play Mode selection is suspended ('' when it is not): the full land run is switched off
 * (fullLandHours 0, off, false or no: it never runs), or none was done in fullLandMaxHours (a back-off does not count as done).
 */
export function playHeld(root, engine, cfg = {}, env = process.env, now = Date.now()) {
  if (!playMapFillOn(env) || !playFocusConfig(cfg)) return '';
  const d = fullLandDue(root, engine, cfg, env, now, { start: false });
  if (d.hours == null) return `the daily full land run is switched off (engines.${engine}.fullLandHours or STUDIO_ENGINE_FULL_LAND_HOURS), so a focused studio never runs every test`;
  const at = Math.max(Date.parse((readJson(fullLandFile(root, engine)) || {}).at || '') || 0, playFullAt(root, engine) || 0) || NaN;
  return Number.isFinite(at) && now - at >= d.maxHours * 3600000 ? `the full land run is overdue: none was done in ${d.maxHours} h (engines.${engine}.fullLandMaxHours)` : '';
}

/**
 * 2.98: engines.<x>.fullLand { parts, partTimeoutMin, backoffHours }. With parts the full run is one land run per part, in
 * order (STUDIO_LAND_PART=<name>), each with its own time limit (default 60 min); without, one part: the whole run (the
 * engine's timeoutMin unless partTimeoutMin is set). A try with no result (a time limit, an error) backs off backoffHours (12).
 */
const PART_RE = /^[A-Za-z0-9][A-Za-z0-9_.-]{0,39}$/;
const partKey = (p) => p || 'whole';
function fullLandCfg(cfg = {}) {
  const f = cfg.fullLand && typeof cfg.fullLand === 'object' ? cfg.fullLand : {};
  const parts = [...new Set((Array.isArray(f.parts) ? f.parts : []).map(String).filter((p) => PART_RE.test(p)))];
  const t = Number(f.partTimeoutMin);
  const b = Number(f.backoffHours);
  return { parts: parts.length ? parts : [null], timeoutMin: t > 0 ? t : parts.length ? 60 : null, backoffHours: Number.isFinite(b) && b >= 0 ? b : 12 };
}
/** The parts still missing on this target tree (a part that passed on it is not run again). */
function fullLandTodo(root, engine, cfg, tree) {
  const rec = readJson(fullLandFile(root, engine)) || {};
  const done = tree && rec.tree === tree && rec.parts && typeof rec.parts === 'object' ? rec.parts : {};
  const parts = fullLandCfg(cfg).parts;
  const todo = parts.filter((p) => !done[partKey(p)]);
  return todo.length ? todo : parts;
}
/**
 * 3.30 (f): would a full land run start now, and why not? { run, parts, why, due, noFit }. engines.<x>.fullLandWhen:
 * "HH:MM-HH:MM" (studio zone): inside it a due run starts at the start of a train, lanes waiting or not, if the usual time
 * fits before the window closes (or none is on record). Otherwise never with a lane waiting; on an empty queue once nothing was
 * handed in for FULL_IDLE_MIN. Never while it backs off.
 */
const FULL_IDLE_MIN = 30;
export function fullLandNow(root, engine, cfg = {}, { lanes = 0, tree = null, env = process.env, now = Date.now(), start = false } = {}) {
  const due = fullLandDue(root, engine, cfg, env, now, { start });
  if (!due.why) return { run: false, due, why: due.wait ? `it backs off until ${due.wait.until.slice(0, 16)} UTC: ${due.wait.why}` : 'it is not due' };
  const rec = readJson(fullLandFile(root, engine)) || {};
  const win = /^(\d{1,2}:\d{2})-(\d{1,2}:\d{2})$/.exec(String(cfg.fullLandWhen ?? '').trim());
  if (win) {
    const zone = studioZone(env).zone;
    const [from, to] = win.slice(1).map((t) => parseUntil(t, { now, zone }).ms);
    if (to < from) {
      const parts = fullLandTodo(root, engine, cfg, tree);
      const usual = parts.reduce((n, p) => n + (Number(rec.partMin?.[partKey(p)] ?? (p ? 0 : rec.minutes)) || 0), 0);
      if (usual && now + usual * 60000 > to) return { run: false, due, noFit: true, windowEnd: new Date(to).toISOString(), why: `the usual ${usual} min do not fit before ${win[2]} (engines.${engine}.fullLandWhen)` };
      return { run: true, due, parts, why: due.why };
    }
  }
  if (lanes) return { run: false, due, why: `${lanes} lane(s) wait, so it waits for an empty queue${win ? ` or its quiet window ${win[0]}` : ''}` };
  const handed = Date.parse(rec.handedAt || '');
  if (now - handed < FULL_IDLE_MIN * 60000) return { run: false, due, why: `a lane was handed in at ${new Date(handed).toISOString().slice(0, 16)} UTC: it waits until nothing came in for ${FULL_IDLE_MIN} min` };
  return { run: true, due, parts: fullLandTodo(root, engine, cfg, tree), why: due.why };
}
/**
 * 2.98: one part's outcome into the record: every try (time, part, minutes, outcome) and the parts green on the tree. All
 * green on one tree: a full pass. A try with no result (not pass, red or cancelled) sets the next try. { complete, next }.
 */
function fullPartDone(root, engine, cfg, { part, tree, after = null, status, timedOut = false, names = 0, minutes = null, train, now = Date.now() }) {
  if (status === 'cancelled') return { complete: false };
  const fc = fullLandCfg(cfg);
  const rec = readJson(fullLandFile(root, engine)) || {};
  const at = new Date(now).toISOString();
  const outcome = timedOut ? 'timeout' : status;
  const next = { ...rec, tries: [...(Array.isArray(rec.tries) ? rec.tries : []), { at, part, minutes, outcome, train }].slice(-20) };
  if (['pass', 'red'].includes(status) && minutes) next.partMin = { ...(rec.partMin || {}), [partKey(part)]: minutes };
  delete next.next; delete next.nextWhy;
  let complete = false;
  if (status === 'pass') {
    const parts = { ...(rec.tree === tree && rec.parts ? rec.parts : {}), [partKey(part)]: { at, train, minutes } };
    complete = fc.parts.every((p) => parts[partKey(p)]);
    Object.assign(next, complete ? { at, id: train, tree: null, parts: null, clock: undefined, served: undefined } : { tree: after || tree, parts });
  } else if (status === 'red') Object.assign(next, { tree: null, parts: null });
  // A red that names its tests is a result (fullRunVerdict serves the clock); anything else is a try with no result.
  if (status !== 'pass' && !(status === 'red' && names > 0)) Object.assign(next, { next: new Date(now + fc.backoffHours * 3600000).toISOString(), nextWhy: `${part ? `part ${part}` : 'the whole run'} ${outcome === 'timeout' ? `hit its time limit after ${minutes ?? '?'} min` : `ended ${outcome}`} at ${at.slice(0, 16)} UTC (engines.${engine}.fullLand.backoffHours ${fc.backoffHours})` });
  try { writeJson(fullLandFile(root, engine), next); } catch { /* asked again next time */ }
  return { complete, next: next.next || null };
}
/** 2.98: the full run's state in one line for train status and rules show ('' when there is nothing to say). */
export function fullLandLine(root, engine, now = Date.now()) {
  const rec = readJson(fullLandFile(root, engine)) || {};
  const done = rec.parts && typeof rec.parts === 'object' ? Object.keys(rec.parts) : [];
  const last = Array.isArray(rec.tries) ? rec.tries[rec.tries.length - 1] : null;
  const wait = now < Date.parse(rec.next || '') ? `the next try is not before ${rec.next.slice(0, 16)} UTC: ${rec.nextWhy || 'the last try gave no result'}` : '';
  if (!wait && !done.length) return '';
  return `Daily full land run: ${[wait, done.length ? `passed so far on the target's tree ${short(rec.tree)}: ${done.join(', ')}` : '', last ? `last try: ${last.part || 'the whole run'} ${last.outcome}${last.minutes ? ` after ${last.minutes} min` : ''} (train ${last.train || '?'})` : ''].filter(Boolean).join('; ')}.`;
}

/** The folders the rules check copies its inputs from: the engine's folder, the land worktree, its cwd, the repo. */
const rulesFromOf = (root, s) => [...new Set([s.folder, s.cfg.gateWorktree ? path.resolve(root, s.cfg.gateWorktree) : null, s.cfg.cwd ? path.resolve(root, s.cfg.cwd) : null, s.repo].filter(Boolean))];
/**
 * 2.97: the lanes' own input sources for the rules check. A lane copy that is a git checkout is read at the lane's head (what
 * lands), never from its working files, which a session may still be editing; any other lane folder is read as it is.
 */
const laneSources = (root, lanes) => lanes.map((l) => { const d = path.join(root, '.lanes', 'engine', String(l.task)); return fs.existsSync(path.join(d, '.git')) && l.head ? { dir: d, sha: l.head } : fs.existsSync(d) ? d : null; }).filter(Boolean);

/** 2.91: is the full rules run owed now on the target as it is (engine-rules.mjs fullRulesOwed)? { why, overdue, blocked }. */
export function fullRulesOwedNow(root, engine = 'unity', env = process.env, now = Date.now()) {
  const s = unityTrainSettings(root, engine);
  if (s.error) return { why: '' };
  const rc = rulesConfig(engine, { root, env, repo: s.repo, ref: s.target });
  return rc ? fullRulesOwed(root, engine, rc, { repo: s.repo, tip: headOf(s.repo, s.target), now, from: rulesFromOf(root, s) }) : { why: '' };
}

/**
 * Does the land command run a script that differs from the target branch's copy (so a landed change to it would have no effect)?
 * { file, rel, branch } | null (no script named, not in the engine repo, or the same).
 */
export function landScriptDrift(s, root = mainRoot()) {
  try {
    const base = s.cfg.cwd ? path.resolve(root, s.cfg.cwd) : s.folder;
    const words = String(s.cfg.land || '').match(/"[^"]+"|'[^']+'|\S+/g) || [];
    for (const w0 of words) {
      const w = w0.replace(/^["']|["']$/g, '');
      if (!/\.(ps1|sh|mjs|cjs|js|py|cmd|bat)$/i.test(w)) continue;
      const file = path.isAbsolute(w) ? w : path.resolve(base || root, w);
      if (!fs.existsSync(file)) continue;
      const dir = path.dirname(file);
      const top = out(git(dir, 'rev-parse', '--show-toplevel'));
      if (!top) continue;
      // Native real paths: on Windows git prints long names while a temp folder is often spelled with its 8.3 short name.
      const fold = foldRealOf(real);
      const common = (d) => { const c = out(git(d, 'rev-parse', '--git-common-dir')); return c ? fold(path.resolve(d, c)) : ''; };
      if (!common(dir) || common(dir) !== common(s.repo)) continue;
      const rel = path.relative(real(top), real(file)).split(path.sep).join('/');
      if (!rel || rel.startsWith('..') || path.isAbsolute(rel)) continue;
      const want = out(git(s.repo, 'rev-parse', '--verify', '--quiet', `refs/heads/${s.target}:${rel}`));
      const have = out(git(dir, 'hash-object', '--', file));
      if (!want) return { file, rel, branch: out(git(dir, 'symbolic-ref', '--short', '-q', 'HEAD')) || 'a detached HEAD', missing: true };
      if (have && have !== want) return { file, rel, branch: out(git(dir, 'symbolic-ref', '--short', '-q', 'HEAD')) || 'a detached HEAD' };
      return null;
    }
  } catch { /* a warning only */ }
  return null;
}

// ---- one Unity train at a time ----

/** The running Unity train's record (a live holder of .studio/locks/unity-train.lock), or null. */
export function runningUnityTrain(root = mainRoot(), engine = 'unity') {
  const h = readJson(lockFile(root, engine));
  return h && h.pid && pidAlive(h.pid, h.identity) ? h : null;
}

/**
 * Hold .studio/locks/unity-train.lock while fn runs. A lock whose holder is gone (or older than
 * 1440 min) is taken over. Busy past waitMs: { busy: holder } and fn doesn't run.
 * fn gets update(patch): what the train is doing now, for `train status`.
 */
export async function withUnityTrainLock(root, info, fn, { waitMs = 0, poll = 2000, log = () => {}, engine = 'unity' } = {}) {
  const f = lockFile(root, engine);
  fs.mkdirSync(path.dirname(f), { recursive: true });
  const stale = 1440 * 60000;
  const deadline = Date.now() + waitMs;
  let told = false;
  const rec = { pid: process.pid, identity: selfIdentity(), at: Date.now(), ...info };
  for (;;) {
    try { fs.writeFileSync(f, JSON.stringify(rec), { flag: 'wx' }); break; } catch (err) {
      if (!['EEXIST', 'EPERM', 'EBUSY', 'EACCES'].includes(err.code)) throw err;
      const h = readJson(f);
      if (!h) { try { if (Date.now() - fs.statSync(f).mtimeMs > 5000) fs.rmSync(f, { force: true }); } catch {} }
      else if (!h.pid || !pidAlive(h.pid, h.identity) || Date.now() - Number(h.at || 0) > stale) { try { fs.rmSync(f, { force: true }); } catch {} log(`[unity-train] the Unity train lock of ${h.id || '?'} (pid ${h.pid}) was left by a train that is gone: taken over`); continue; }
      if (Date.now() >= deadline) return { busy: h || { why: 'unreadable lock' } };
      if (!told && h) { log(`[unity-train] another Unity train is running (${h.id || '?'}, by ${h.by || '?'}); waiting for it`); told = true; }
      sleep(poll);
    }
  }
  const update = (patch) => { try { const cur = readJson(f); if (cur?.pid === process.pid) fs.writeFileSync(f, JSON.stringify({ ...cur, ...patch })); } catch {} };
  try { return await fn(update); } finally { try { if (readJson(f)?.pid === process.pid) fs.rmSync(f, { force: true }); } catch {} }
}

// ---- integration from refs only ----

const BOT = { GIT_AUTHOR_NAME: 'launcher', GIT_AUTHOR_EMAIL: 'launcher@studio.local', GIT_COMMITTER_NAME: 'launcher', GIT_COMMITTER_EMAIL: 'launcher@studio.local' };

/** The files a `git merge-tree --write-tree` conflict names (its "<mode> <oid> <stage>\t<path>" lines). */
const conflictFiles = (text) => [...new Set(String(text || '').split('\n').filter((l) => /^\d{6} [0-9a-f]+ [123]\t/.test(l)).map((l) => l.split('\t')[1]))];

/** 2.96 (c4), 2.99 (e): the merge rules (merge.union, merge.newer) a train uses: none when a landMany command merges the branches itself. */
export const unionOf = (cfg) => (cfg && !landManyCommand(cfg) ? mergeRules(cfg) : []);

/**
 * target + each lane, in order, as commit objects only (no worktree, index or ref moved). Already in the chain: `already`;
 * a conflict: `conflictTarget` (with the target alone) or `deferred` (with lanes before it); a conflict the merge rules
 * resolve: `union` ([{ task, files, with, newer? }]: 2.96 union files, 2.99 (e) merge.newer files { file, field, from });
 * 2.98 (b) a merge that leaves the tree as it was: `empty`. { head, included, deferred, conflictTarget, already, empty, union } | { error }.
 */
export function chainOnTarget(repo, base, lanes, id, engine = 'unity', { union = unionOf(unityConfig(REPO_ROOT, engine)) } = {}) {
  let tip = base;
  const res = { included: [], deferred: [], conflictTarget: [], already: [], empty: [], union: [] };
  const treeOf = (c) => out(git(repo, 'rev-parse', `${c}^{tree}`));
  const adds = (from, tree) => tree !== treeOf(from);
  const emptyOn = (tree, lane) => !adds(tip, tree) && (tip === base || !adds(base, String(git(repo, 'merge-tree', '--write-tree', base, lane.head).stdout).split('\n')[0].trim()));
  for (const lane of lanes) {
    if (isAncestor(repo, lane.head, tip)) { (tip === base ? res.already : res.included).push({ ...lane }); continue; }
    if (isAncestor(repo, tip, lane.head)) {
      if (tip === base && !adds(base, treeOf(lane.head))) { res.empty.push({ ...lane }); continue; }
      tip = lane.head; res.included.push({ ...lane }); continue;
    }
    const mt = mergeTree(repo, tip, lane.head);
    const un = mt.status === 1 ? unionMerge(repo, tip, lane.head, union) : null;
    if (mt.status === 0 || un) {
      const tree = un ? un.tree : String(mt.stdout).split('\n')[0].trim();
      if (!un && emptyOn(tree, lane)) { res.empty.push({ ...lane }); continue; }
      const ours = tip === base ? 'the target' : res.included.map((l) => l.task).join(', ') || 'the target';
      const newer = (un?.newer || []).map((n) => ({ ...n, from: n.from === 'theirs' ? lane.task : ours }));
      const msg = `${engine} train ${id}: land ${lane.task} (${lane.branch})\n\n${un?.files.length ? `Union-Merge: ${un.files.join(', ')} (engines.${engine}.merge.union: both sides only added lines)\n` : ''}${newer.length ? `Newer-Merge: ${newer.map(newerSay).join('; ')} (engines.${engine}.merge.newer)\n` : ''}Studio-Train: ${id} ${lane.task}`;
      const c = spawnSync('git', ['commit-tree', tree, '-p', tip, '-p', lane.head, '-m', msg], { windowsHide: true, cwd: repo, encoding: 'utf8', env: { ...process.env, ...BOT } });
      if (c.status !== 0) return { error: `git commit-tree failed: ${String(c.stderr || '').trim().split('\n').pop()}` };
      if (un) res.union.push({ task: lane.task, files: un.files, with: ours, ...(newer.length ? { newer } : {}) });
      tip = c.stdout.trim();
      res.included.push({ ...lane, ...(un ? { union: [...un.files, ...newer.map((n) => n.file)] } : {}) });
      continue;
    }
    if (mt.status !== 1) return { error: mergeTreeError(mt, repo), infra: true }; // 3.51 (f4): what happened, not a version guess
    const files = conflictFiles(mt.stdout);
    const alone = tip === base ? mt : git(repo, 'merge-tree', '--write-tree', base, lane.head);
    const noUnion = (from) => { const w = unionWhy(repo, from, lane.head, union); return w ? `; merge.union did not apply: ${w}` : ''; };
    if (alone.status === 0 || (tip !== base && unionMerge(repo, base, lane.head, union))) res.deferred.push({ ...lane, files, why: `it conflicts with ${res.included.map((l) => `${l.task} (${l.branch})`).join(', ') || 'the branches before it'} in this train${files.length ? ` in ${files.slice(0, 5).join(', ')}` : ''}${noUnion(tip)}; it goes in the next ${labelOf(engine)} train` });
    else res.conflictTarget.push({ ...lane, files: conflictFiles(alone.stdout), why: `it conflicts with the target${conflictFiles(alone.stdout).length ? ` in ${conflictFiles(alone.stdout).slice(0, 5).join(', ')}` : ''}${noUnion(base)}: bring the target into it with ${targetMergeCommand(lane.task)} (it leaves the conflicts in the task's worktree to resolve; small conflicts in project files usually want both sides kept), then task done --train again` });
  }
  return { ...res, head: tip };
}

/** What a lane was handed back for (.studio/engine handbacks): an unchanged branch is not queued again (queueUnityTask). */
function recordHandBack(root, engine, lane, { train, why, cause = null, files = [], tests = [], targetAt = null, at = new Date().toISOString() }) {
  editHandbacks(root, engine, (h) => { h[lane.task] = { train, branch: lane.branch, head: lane.head, reason: `${cause ? `${cause}: ` : ''}${why.split('\n')[0]}`.slice(0, 240), cause: cause || 'red', files, tests, targetAt, at }; });
}

/** 2.99 (e): engines.<x>.queueRetestHours (6; 0: off): how often at most the waiting lanes are tested against a moved target. */
export const queueRetestHours = (cfg = {}) => hoursSetting(cfg?.queueRetestHours, 6);
const retestFile = (root, engine) => path.join(root, '.studio', 'engine', `${engine}-queue-check.json`);

/**
 * 2.99 (e): the hand-back loop, done early. Each queued lane (tagged and held ones too) last tested against another target
 * tip (the queue door's targetAt, then this check's record) is merged with the target alone, as a train does
 * (chainOnTarget: refs only, merge.union and merge.newer included). One that conflicts or adds nothing is handed back now,
 * with the train's words and event. Never while a train runs; at most every queueRetestHours. { tested, handed, why }.
 */
export async function retestQueue(root, engine = 'unity', { now = Date.now(), by = `${engine}-train`, handBack = null } = {}) {
  const s = unityTrainSettings(root, engine);
  const L = labelOf(engine);
  const res = { tested: 0, handed: [], why: '' };
  if (s.error) return { ...res, why: s.message };
  const hours = queueRetestHours(s.cfg);
  const rec = readJson(retestFile(root, engine)) || {};
  if (!hours) return { ...res, why: `engines.${engine}.queueRetestHours is 0` };
  if (now - (Date.parse(rec.at || '') || 0) < hours * 3600000) return { ...res, why: `tested at ${String(rec.at).slice(0, 16)}, under ${hours} h ago` };
  const tip = headOf(s.repo, s.target);
  const lanes = {};
  for (const e of readUnityQueue(root, engine)) {
    if (runningUnityTrain(root, engine)) return { ...res, why: 'a train runs: it tests its own lanes' };
    const head = headOf(s.repo, e.branch);
    if (!head || !tip) continue;
    const was = rec.lanes?.[e.task]?.head === head ? rec.lanes[e.task].target : e.head === head ? e.targetAt : null;
    lanes[e.task] = { head, target: tip };
    if (was === tip) continue;
    res.tested += 1;
    const c = chainOnTarget(s.repo, tip, [{ ...e, head }], 'queue-check', engine, { union: unionOf(s.cfg) });
    if (c.error) { delete lanes[e.task]; continue; }
    const bad = c.conflictTarget[0] || (c.empty[0] && { why: `${emptyWhy(s.target)}; the task stays open: put the work on ${e.branch}, then task done ${e.task} --train again`, cause: 'empty' });
    if (!bad) continue;
    delete lanes[e.task];
    const lane = { ...e, head };
    recordHandBack(root, engine, lane, { train: 'queue-check', why: bad.why, cause: bad.cause, files: (bad.files || []).slice(0, 20), targetAt: tip, at: new Date(now).toISOString() });
    dequeueUnity(root, e.task, engine);
    evTop('dropped', 'queue-check', `${e.task} handed back: ${bad.why.split('\n')[0]}`, { engine, task: e.task, agent: by, to: e.agent, status: 'blocked', meta: { check: 'queue', target: tip, cause: dropCause(bad.cause ? null : 'conflict', bad.cause), head } });
    try { await handBack?.(lane, `Not landed: the ${L} queue check tested it against ${s.target} at ${short(tip)} while it waited: ${bad.why}`, bad.cause ? { cause: bad.cause } : undefined); } catch { /* the event and the record stand */ }
    res.handed.push({ task: e.task, why: bad.why });
  }
  if (res.tested) writeJson(retestFile(root, engine), { at: new Date(now).toISOString(), target: tip, lanes });
  return { ...res, why: res.tested ? `${res.tested} lane(s) tested against ${s.target} at ${short(tip)}` : `${s.target} has not moved since each lane was tested` };
}

// ---- the train ----

/** The batch a train takes from `queued` (harness/engine-train-control.mjs selectBatch with this engine's settings). */
function pickBatch(root, engine, s, queued, { only = [], tag = null, max = 0, env = process.env, held = null } = {}) {
  const { repo, target } = s;
  // 2.86: lanes a train left waiting for the target (red on it alone) sit out until it moves; engines.<x>.batchAlone paths land alone.
  return selectBatch(queued, { only, tag, max, ...batchLimits(s.cfg, env), waits: waitingOnTarget(root, engine, queued), aloneOf: (l) => laneAloneWhy({ repo, target, cfg: s.cfg, lane: l }), held });
}

/** 2.96 (c1): queued lanes whose task waits for another task (task after), as the train reads the board now: Map task -> why. */
function heldLanes(root, queued, board, holdMod) {
  const m = new Map();
  for (const e of queued) { let w = heldAt(root, e.task); if (!w && board && holdMod) try { w = holdMod.laneWaits(e.task, board, queued); } catch { w = ''; } if (w) m.set(e.task, w); } // 3.00 (k): a stack base earlier in this list counts
  return m;
}
/** 2.96 (c1): the same for `train status` (task.mjs passes the board); null without one (status then shows the last train's record). */
export async function heldNow(root, engine, board) {
  if (!board) return null;
  try { return heldLanes(root, readUnityQueue(root, engine), board, await import('./task-hold.mjs')); } catch { return null; }
}
const heldFile = (root, engine) => path.join(root, '.studio', 'engine', `${engine}-held.json`);
/**
 * 2.96 (c1): record the lanes left out as held; one event per lane the first time (again only after its hold cleared or
 * its reason changed). add: keep the others (a lane left out before a land run), else the record is this pick's set.
 */
function noteHeld(root, engine, held, { id, by, queued, add = false, when = 'when the batch was picked' }) {
  const prev = readJson(heldFile(root, engine)) || {};
  const next = add ? { ...prev } : {};
  for (const [task, why] of held) {
    if (prev[task]?.why === why) { next[task] = prev[task]; continue; }
    next[task] = { why, since: new Date().toISOString(), train: id };
    evTop('held', id, `${task} held: ${why}; left out ${when}: it stays queued, takes no seat and is not handed back; the first train after the hold clears takes it`, { engine, task, agent: by, to: queued.find((e) => e.task === task)?.agent, status: 'warn', meta: { why, when: add ? 'land' : 'pick' } });
  }
  try { writeJson(heldFile(root, engine), next); } catch { /* the event stands */ }
}

/** Each lane of a batch as it is now: { lane, defer } or { lane, drop } (nobody blamed), else { lane (its head now), moved }. */
function laneStates(lanes, { repo, target, board, holdMod, L }) {
  return lanes.map((lane) => {
    const held = holdMod ? holdMod.laneWaits(lane.task, board, lanes) : ''; // 3.00 (k): a stack base earlier in the batch counts
    if (held) return { lane, defer: /^waits/.test(held) ? `it ${held}` : held };
    // 2.92: the queue door found it does not compile with a lane of this batch: it waits, as a lane that conflicts with one.
    const clash = (lane.clash?.with || []).filter((t) => lanes.some((l) => l.task === t));
    if (clash.length) return { lane, defer: `it does not compile with ${clash.join(', ')} in this train (found when it was queued); it is checked again once ${clash.length === 1 ? 'that lane has' : 'they have'} landed or left the queue` };
    const head = headOf(repo, lane.branch);
    if (!head) return { lane, drop: `its branch ${lane.branch} is gone from the ${L} repo; queue it again` };
    const moved = head !== lane.head ? head : null;
    if (isAncestor(repo, head, `refs/heads/${target}`)) return { lane, moved, drop: `${lane.branch} has no commits that ${target} doesn't have; task done ${lane.task} closes it` };
    return { lane: { ...lane, head }, moved };
  });
}

/**
 * 2.96 (c2): the lanes as they are now (laneStates) and their merge on the target (chainOnTarget). A lane that cannot go
 * (deferred, dropped, a conflict) is an `out` and, with `repick`, the batch is picked again without it (at most 3 times),
 * so it decides no class and takes no seat. { sel, lanes, outs: [{ lane, kind, why, files? }], moved, pre, repicked } | { error }.
 */
function formBatch(sel0, { repick, repo, target, tip, board, holdMod, L, id, engine, union }) {
  let sel = sel0;
  const outs = [];
  const moved = new Map();
  const skip = new Set();
  for (let pass = 0; ; pass += 1) {
    const now = [];
    const ready = [];
    for (const x of laneStates(sel.lanes, { repo, target, board, holdMod, L })) {
      if (x.moved) moved.set(x.lane.task, { lane: x.lane, from: sel.lanes.find((l) => l.task === x.lane.task).head, to: x.moved });
      if (x.defer) now.push({ lane: x.lane, kind: 'defer', why: x.defer });
      else if (x.drop) now.push({ lane: x.lane, kind: 'gone', why: x.drop });
      else ready.push(x.lane);
    }
    const pre = chainOnTarget(repo, tip, ready, id, engine, { union });
    if (pre.error) return { error: pre.error, infra: Boolean(pre.infra) };
    for (const l of pre.conflictTarget) now.push({ lane: l, kind: 'conflictTarget', why: l.why, files: l.files });
    for (const l of pre.deferred) now.push({ lane: l, kind: 'defer', why: l.why });
    for (const l of pre.already) now.push({ lane: l, kind: 'already' });
    for (const l of pre.empty) now.push({ lane: l, kind: 'empty', why: emptyWhy(target) });
    outs.push(...now);
    if (!now.length || !repick || pass >= 3) return { sel, lanes: sel.lanes, outs, moved, pre, repicked: pass };
    for (const o of now) skip.add(o.lane.task);
    const nx = repick(skip);
    const keep = new Set(pre.included.map((l) => l.task));
    if (nx.error || nx.lanes.every((l) => keep.has(l.task))) return { sel, lanes: sel.lanes, outs, moved, pre, repicked: pass };
    sel = { ...nx, why: `${nx.why}; picked again without ${[...skip].join(', ')} (${skip.size === 1 ? 'it' : 'they'} could not go)` };
  }
}

/** 2.94: a kept check ahead's lanes, all queued and unchanged, when the target is the tree it was built on: { train, lanes } or null. */
function aheadSet(root, engine, queued, { repo, tip, cfg }) {
  const m = readJson(path.join(root, '.studio', 'engine', `${engine}-rules-ahead.json`));
  if (m?.verdict !== 'kept' || !Array.isArray(m.tasks) || readJson(path.join(root, '.studio', 'engine', `${engine}-rules-ahead-out.json`))?.state === 'not-started') return null;
  const ls = m.tasks.map((t, i) => queued.find((e) => e.task === t && e.head === m.heads[i]));
  try { return ls.every(Boolean) && rulesKey({ repo, sha: tip, cfg }) === m.baseKey ? { train: m.train, lanes: ls } : null; } catch { return null; }
}

/**
 * Run one Unity train. opts: root, by, max, dryRun, waitMs (for a running Unity train; default 0: busy at once),
 * log, env, deps { close(lane, ctx{ train, head, repo, target }) -> { ok, message?, target? }, handBack(lane, note),
 * stopped() -> reason|null, drained() -> line|'', restart() -> pid, markRunning(task, agent), clearRunning(task) }.
 * Returns { ok, id, landed, dropped: [{ task, why }], deferred: [{ task, why }], runs, refused?, busy?, message }.
 */
export async function runUnityTrain(opts = {}) { return trialRun(opts.root || mainRoot(), opts.engine || 'unity', () => runUnityTrainBody(opts)); } // 3.0: the first train after an upgrade is a trial
async function runUnityTrainBody(opts = {}) {
  const root = opts.root || mainRoot();
  const log = opts.log || ((m) => console.error(m));
  const deps = opts.deps || {};
  const id = `${stamp()}-${process.pid}`;
  // 3.31 (c): every run this train starts (harness/run-limited.mjs) watches for this train's cancel file and ends its own tree.
  process.env.STUDIO_TRAIN_CANCEL = `${cancelFile(root, opts.engine || 'unity')}|${id}`;
  const by = opts.by || process.env.STUDIO_LOCK_OWNER || 'human';
  const engine = opts.engine || 'unity';
  const L = labelOf(engine);
  const empty = { id, engine, landed: [], dropped: [], deferred: [], runs: 0 };
  const stopped = deps.stopped?.();
  if (stopped) return { ...empty, ok: false, message: `The studio is stopped (${stopped}); no ${L} train runs until npm run task -- resume.` };
  const s = unityTrainSettings(root, engine);
  if (s.error) return { ...empty, ok: false, message: s.message };
  // --only ids (STUDIO_UNITY_TRAIN_ONLY, deprecated, is its alias) must all be queued: refused before anything starts.
  const only = onlyList(opts.only ?? (opts.env || process.env).STUDIO_UNITY_TRAIN_ONLY ?? '');
  { const miss = only.filter((t) => !readUnityQueue(root, engine).some((e) => e.task === t)); if (miss.length) return { ...empty, ok: false, unknown: miss, message: `No ${L} train was started: ${miss.join(', ')} ${miss.length === 1 ? 'is' : 'are'} not in the ${L} queue (--only takes queued tasks; npm run task -- train status --engine ${engine} lists them).` }; }
  // 2.97 (d): no train starts during a drain; the gate (drain, then harness) runs again as the lock is taken.
  const gateEnd = (g) => gateResult(g, { id, deps, log: (m) => log(m.replace(/^\[train\]/, '[unity-train]')), extra: { engine, runs: 0 } });
  if (!opts.dryRun) { processHarness(); const dl = await deps.drained?.(); if (dl) return gateEnd({ drain: dl }); }
  // The lock names its engine and the RAM a land run takes (3.51: its measured p90, as the Line's hold), for engineTrainReserve.
  const rigRam = ((h) => (h.measured ? h.gb : 0))(engineHold(engine, { root })) || Number(engineTarget(engine)?.rig?.ramGb) || null;
  const locked = await withUnityTrainLock(root, { id, by, lanes: [], engine, ...(rigRam ? { ramGb: rigRam } : {}) }, async (update) => { const g = opts.dryRun ? null : await trainGate(deps); return g ? { gate: g } : unityTrainBody({ ...opts, only, engine, root, log, deps, id, by, s, update }); }, { waitMs: opts.waitMs ?? 0, log, engine });
  if (!opts.dryRun) shadowFlush(root, id, { track: engine, core: deps.shadowCore }); // 3.40 (s), outside the lock
  if (locked?.gate) return gateEnd(locked.gate);
  if (locked?.busy) return { ...empty, ok: false, busy: locked.busy, message: `Another ${L} train is running (${locked.busy.id || '?'}, by ${locked.busy.by || '?'}, pid ${locked.busy.pid || '?'}); one ${L} train at a time: run this again when it ends (npm run task -- train status shows it).` };
  // 3.1: the target moved: the waiting lanes are compiled together once, in a detached child (harness/queue-compile.mjs).
  if (!opts.dryRun && locked?.landed?.length) { try { const m = await recheckStart(root, engine, { env: opts.env || process.env }); if (m) log(`[unity-train] ${locked.id}: ${m}`); } catch { /* the next train compiles its batch */ } }
  // 3.30: `train decide --restart`: this train ended after the hold; the rest start at once in a train of their own.
  if (locked?.restart && !opts.restarted) { log(`[unity-train] ${locked.id}: restarted by the overseer's decision: a new train takes the lanes left`); return { ...(await runUnityTrainBody({ ...opts, restarted: true })), first: locked }; }
  return locked;
}

async function unityTrainBody({ engine = 'unity', root, log, deps, id, by, s, update: update0, max = 0, dryRun = false, env = process.env, only = [], tag = null }) {
  const update = stageUpdate(update0);
  // 2.93: where the train's time went, in ms: compile, rules, wait (for the machine before a land run), land (the runs themselves).
  const t0 = Date.now();
  const spent = { compile: 0, rules: 0, wait: 0, land: 0, playthrough: 0 };
  let landRuns = 0;
  // 3.41 (b) STUDIO_GUILTY_LANE: a lane leaves on a run's proof only (docs/ENGINE-RED.md); blameN goes on the done event.
  const guiltyOn = guiltyLaneOn(env);
  const blameN = { proven: 0, suspected: 0, byNameRuns: 0 }; let ranker = null; // ranker: red-rank.mjs once it was asked
  // 2.99 (e): the tag is kept in the last train's record: after a tag train, an untagged one goes before the next overdue group.
  const res = { ok: true, id, engine, landed: [], dropped: [], deferred: [], runs: 0, message: '', ...(tag ? { tag } : {}) };
  // 3.20: the quarantine in force (engines.<x>.quarantine, lifted when due) and tests quarantined for this train only.
  if (!dryRun) liftDue(root, engine, Date.now(), by);
  const qActive = activeQuarantine(root, engine).map((e) => e.test);
  const trainQ = new Set();
  // A Unity name with ; " or a newline cannot be in the filter: it stays judged (not quarantined) and the train says so once.
  const qNames = () => [...new Set([...qActive, ...trainQ])].filter((n) => engine !== 'unity' || !unsafeQuarantineNames([n]).length);
  if (engine === 'unity' && !dryRun) { const bad = unsafeQuarantineNames([...qActive, ...trainQ]); if (bad.length) log(`[unity-train] ${id}: WARN quarantine: ${bad.length} name(s) with ; " or a newline cannot go in a -testFilter and stay judged (not quarantined): ${bad.slice(0, 3).map((n) => JSON.stringify(n)).join(', ')}`); }
  const L = labelOf(engine);
  const UNITY_REF_PREFIX = refPrefix(engine);
  const ev = (type, idd, msg, extra = {}) => evTop(type, idd, msg, { engine, ...extra });
  const { repo, target } = s;
  // 2.98 (b): engines.<x> is read again before each step (the batch, compile search, rules check, each round, each land run,
  // the full run): a change is one line and one event; what a step already started keeps its values. repo and target stay.
  let rcfg = null;
  let union = [];
  const fresh = (step) => {
    const n = unityTrainSettings(root, engine);
    if (n.error) { log(`[unity-train] ${id}: engines.${engine} could not be read again before ${step} (${n.message}); the last read stands`); return; }
    const d = configChanges(s.cfg, n.cfg);
    if (d.length) { const m = `config changed while this train ran: ${d.join('; ')} (read again before ${step})`; log(`[unity-train] ${id}: ${m}`); ev('config_changed', id, m, { agent: by, to: 'producer', status: 'warn', meta: { step, changes: d } }); }
    s.cfg = n.cfg; s.many = n.many;
    rcfg = dryRun ? null : (() => { try { return rulesConfig(engine, { root, env, repo, ref: target }); } catch { return null; } })();
    union = unionOf(s.cfg);
  };
  fresh('picking the batch');
  // Integration refs a killed train left (only while holding the train lock).
  for (const r of out(git(repo, 'for-each-ref', '--format=%(refname)', `refs/heads/${UNITY_REF_PREFIX}`)).split('\n').filter(Boolean)) git(repo, 'update-ref', '-d', r);
  // The batch (harness/engine-train-control.mjs selectBatch), oldest first: --only / --tag first (a train with neither takes untagged
  // lanes only), then an alone lane, then the cap (--max, engines.<x>.batchMax). Everything else stays queued.
  // 3.00 (j): one batch of every Play Mode class; the old class settings are named once per train.
  if (s.cfg.shots !== undefined) { try { const l = (await import('./after-land.mjs')).oldShotsLine(s.cfg, engine); if (l) log(`[unity-train] ${id}: ${l}`); } catch { /* a notice, never a stop */ } }
  { const old = oldBatchKeys(s.cfg); if (old.length) log(`[unity-train] ${id}: engines.${engine}.${old.join(' and engines.' + engine + '.')} ${old.length > 1 ? 'are' : 'is'} no longer read: since 3.00 one batch takes lanes of every Play Mode class (a mixed batch runs only the mapped Play Mode fixtures, and landParts lands the rule-only lanes first); remove ${old.length > 1 ? 'them' : 'it'} from studio/game.json`); }
  if (!dryRun) await liftExpired(root);
  const queued = readUnityQueue(root, engine);
  // Two-phase landing (engines.<x>.twoPhase, off by default; docs/TWO-PHASE-LANDING.md): a held engine stays held, a due
  // post-land check of earlier landings runs here, under this train's lock. Off: nothing is read or run.
  if (!dryRun && twoPhaseOf(s.cfg).on) {
    const tp = await twoPhaseTick({ root, engine, cfg: s.cfg, repo, target, queued: queued.length, id, log: (m) => log(`[unity-train] ${id}: ${m}`), env, deps, refPrefix: UNITY_REF_PREFIX, update });
    if (!tp.go) { res.postLand = true; res.message = tp.message || 'two-phase landing: the post-land check holds this train'; return finish(); }
  }
  // 2.93: the board gives a lane's task title (preQueue "titles") and the "task after" holds; 2.96 (c1): a held lane is left out before the pick.
  const board = (() => { try { return deps.board?.() || null; } catch { return null; } })();
  const holdMod = board ? await import('./task-hold.mjs') : null;
  const heldPick = heldLanes(root, queued, board, holdMod);
  if (!dryRun) noteHeld(root, engine, heldPick, { id, by, queued });
  if (heldPick.size) log(`[unity-train] ${id}: left out, held: ${[...heldPick].map(([t, w]) => `${t} (${w})`).join('; ')}; they stay queued`);
  let sel = pickBatch(root, engine, s, queued, { only, tag, max, env, held: heldPick });
  if (sel.error) { res.ok = false; res.message = `No ${L} branch landed: ${sel.why} (--only takes queued tasks).`; return finish(); }
  let lanes = sel.lanes;
  res.batch = sel.why;
  if (heldPick.size) res.held = [...heldPick].map(([task, why]) => ({ task, why }));
  // 2.91: the periodic full runs (the full rules run rules.focus.fullEveryHours owes, the daily full land run) are runs of the target
  // alone and never go ahead of a waiting batch: due, they run when this train has no lane; overdue, after the batch's rounds.
  // 2.94: the set a check ahead ran for, when every one of its lanes is unchanged (rules.ahead; harness/rules-ahead.mjs).
  const pref0 = rcfg?.ahead && !only.length && !tag ? aheadSet(root, engine, queued, { repo, tip: headOf(repo, target), cfg: rcfg }) : null;
  const pref = pref0 && !pref0.lanes.some((l) => heldPick.has(l.task)) ? pref0 : null;
  // 2.99 (b): the checked set only where it is the better deal: without rules.shards.keep "reads" (its result answers only
  // the tree it checked) and when the normal pick is not larger. With "reads" the normal pick goes and its rules check
  // reuses the shard greens the check ahead kept by what they read (rules-ahead.mjs aheadFor); only the others run.
  let fixed = null;
  const names = (ls) => ls.map((l) => l.task).join(', ');
  if (pref && names(pref.lanes) !== names(lanes)) {
    const reads = rcfg.shards?.keep === 'reads';
    fixed = !reads && lanes.length <= pref.lanes.length ? pref : null;
    const road = reads ? `the normal pick (${names(lanes)}) goes: with rules.shards.keep "reads" the check ahead's shard greens are reused where these lanes leave those files unchanged`
      : fixed ? `this train takes that set: the normal pick (${lanes.length} lane(s)) is not larger, and without rules.shards.keep "reads" the check ahead answers only the tree it checked${queued.length > pref.lanes.length ? `; the ${queued.length - pref.lanes.length} other queued lane(s) ride the train after` : ''}`
        : `the normal pick (${names(lanes)}) is larger, so it goes; without rules.shards.keep "reads" the check ahead answers only the tree it checked, so its result is not used`;
    log(`[unity-train] ${id}: the check ahead of train ${pref.train} ran for ${names(pref.lanes)}; ${road}`);
    if (fixed) { lanes = fixed.lanes; res.batch = `${sel.why}; the set checked ahead`; }
  }
  const fromAll = rulesFromOf(root, s);
  const owed0 = rcfg ? fullRulesOwed(root, engine, rcfg, { repo, tip: headOf(repo, target), from: fromAll }) : { why: '' };
  // 3.30 (f): the daily full run starts only on an empty queue (fullLandNow); never while it backs off.
  const fullNow = dryRun ? { run: false, due: { why: '' } } : fullLandNow(root, engine, s.cfg, { lanes: lanes.length, env, start: true });
  const fullDue = fullNow.due;
  const fullFirst = fullNow.run;
  // 3.41 (d): the full run overdue or off suspends the Play Mode selection; that, and play.focus.unmatched "smoke", is said once a day.
  const playHold = playHeld(root, engine, s.cfg, env);
  if (!dryRun && playMapFillOn(env) && playFocusConfig(s.cfg)) {
    const day = new Date().toISOString().slice(0, 10); const f0 = fullLandFile(root, engine); const r0 = readJson(f0) || {};
    const say = [playHold && r0.heldTold !== day && ['full_run_overdue', 'heldTold', `Play Mode selection is suspended: ${playHold}. Every land run's Play Mode stage runs in full until a full land run is done${overdueAdds(root, engine)}`],
      playFocusConfig(s.cfg).unmatched === 'smoke' && r0.smokeTold !== day && ['play_unmatched_smoke', 'smokeTold', `engines.${engine}.play.focus.unmatched is "smoke": an unmapped path runs the smoke set only, which contradicts the rule that any unmapped change runs everything`]].filter(Boolean);
    for (const [t, , m] of say) { log(`[unity-train] ${id}: ${m}`); ev(t, id, m, { agent: by, to: 'producer', status: 'warn', meta: { why: t === 'full_run_overdue' ? playHold : 'play.focus.unmatched is "smoke"' } }); }
    if (say.length) { try { writeJson(f0, { ...r0, ...Object.fromEntries(say.map(([, k]) => [k, day])) }); } catch { /* said again next train */ } }
  }
  // The usual time does not fit the window: said once per window.
  if (fullNow.noFit) { const f0 = fullLandFile(root, engine); const r0 = readJson(f0) || {}; if (r0.fitTold !== fullNow.windowEnd) { log(`[unity-train] ${id}: the daily full run does not start: ${fullNow.why}`); try { writeJson(f0, { ...r0, fitTold: fullNow.windowEnd }); } catch { /* said again next time */ } ev('full_land', id, `the daily full run does not start: ${fullNow.why}; it waits for the next window`, { agent: by, to: 'producer', status: 'warn', meta: { why: fullDue.why, noFit: true, windowEnd: fullNow.windowEnd } }); } }
  const rulesFirst = Boolean(owed0.why && !lanes.length);
  if (owed0.blocked) log(`[unity-train] ${id}: the full rules run is owed (${owed0.blocked.owed}) but was ${owed0.blocked.status} on ${target} at ${short(owed0.blocked.tip)} (${String(owed0.blocked.at).slice(0, 16)}) and the rules tests see no change since: not run again yet`);
  if (!lanes.length && !fullFirst && !rulesFirst) { res.message = `${queued.length ? `No ${L} branch for this train (${sel.why}).` : `No ${L} branch is waiting to land (task done <ID> --train on a ${L}-track task queues one).`}${fullDue.wait || fullDue.why ? ` The daily full land run does not start: ${fullNow.why}.` : ''}`; return finish(); }
  // 2.96 (c2): a lane that cannot go (deferred, dropped, a conflict) is taken out and the batch picked again without it.
  const tip0 = headOf(repo, target);
  const formed = formBatch(fixed ? { ...sel, lanes } : sel, { repick: fixed || only.length ? null : (skip) => pickBatch(root, engine, s, queued.filter((e) => !skip.has(e.task)), { only, tag, max, env, held: heldPick }), repo, target, tip: tip0, board, holdMod, L, id, engine, union });
  if (formed.error) { res.ok = false; res.message = `The ${L} train could not check the branches: ${formed.error}. Nothing ran; the queue is kept.`; if (formed.infra && !dryRun) ev('merge_failed', id, res.message, { agent: by, to: 'producer', status: 'blocked', meta: { train: id, lanes: lanes.map((l) => l.task) } }); return finish(); }
  if (formed.repicked) { sel = formed.sel; lanes = formed.lanes; res.batch = sel.why; }
  if (sel.alone) res.alone = sel.alone;
  if (sel.waiting || formed.repicked) log(`[unity-train] ${id}: batch ${sel.why}`);
  if (lanes.length && fullDue.overdue && !fullFirst) {
    // Overdue never lets it go ahead of waiting lanes: one page per overdue stretch (the record's last pass is its key).
    const f0 = fullLandFile(root, engine); const rec0 = readJson(f0) || {};
    if (rec0.pagedFor !== (rec0.at || 'none')) {
      const m = `the full run is overdue (older than ${fullDue.maxHours} h) and the queue has not been empty (${lanes.length} lane(s) wait): it waits for an empty queue. Set engines.${engine}.fullLandWhen to a quiet window ("HH:MM-HH:MM", studio time zone) and it starts at the first train inside it, even with lanes waiting; there is no command to start it by hand`;
      log(`[unity-train] ${id}: ${m}`);
      try { writeJson(f0, { ...rec0, pagedFor: rec0.at || 'none' }); } catch { /* paged again next time */ }
      ev('full_land', id, m, { agent: by, to: 'producer', status: 'warn', meta: { why: fullDue.why, tasks: lanes.map((l) => l.task), waits: 'empty-queue', overdue: true } });
    }
  }
  if (lanes.length && owed0.why) {
    const m = `the full rules run is owed (${owed0.why}) and ${lanes.length} lane(s) wait: this train's rules check runs as if it were not, and the full run ${owed0.overdue ? `runs on ${target} alone at the end of this train, after the batch's rounds` : `waits for an empty queue (past rules.focus.fullEveryMaxHours it runs at the end of a train)`}`;
    log(`[unity-train] ${id}: ${m}`);
    ev('rules_full', id, m, { agent: by, to: 'producer', meta: { why: owed0.why, tasks: lanes.map((l) => l.task), waits: owed0.overdue ? 'end' : 'empty-queue', overdue: Boolean(owed0.overdue) } });
  }
  const live = new Set(lanes.map((l) => l.task));
  const liveNow = () => { try { update({ lanes: [...live] }); } catch { /* the status line only */ } };
  if (!dryRun) {
    const sd = landScriptDrift(s, root);
    if (sd) { res.landScript = sd; const m = `the land command runs ${sd.file.split(path.sep).join('/')} (on ${sd.branch}), ${sd.missing ? `which ${target} does not have` : `which differs from ${target}'s copy of ${sd.rel}`}: a change landed to that script is not in use until that folder is updated`; log(`[unity-train] ${id}: WARNING: ${m}`); ev('land_script', id, m, { agent: by, to: 'producer', status: 'warn', meta: { file: sd.rel, branch: sd.branch } }); }
  }
  update({ lanes: lanes.map((l) => l.task), stage: 'boarding', now: 'checking the branches', batch: sel.why, targetAt: headOf(repo, target) || null, ...(tag ? { tag } : {}) });
  ev('start', id, `${lanes.length} branch(es): ${lanes.map((l) => `${l.task} (${l.branch})`).join(', ')}${dryRun ? ' (dry run)' : ''}; batch ${sel.why}${rcfg?.maxLanes > 0 && lanes.length > rcfg.maxLanes ? `; more than rules.maxLanes ${rcfg.maxLanes}: the rules check runs in slices, then once on the whole batch` : ''}`, { agent: by, meta: { lanes: lanes.map((l) => l.task), dryRun, batch: sel.why, ...(tag ? { tag } : {}), ...(only.length ? { only } : {}) } });

  // 3.41 (a) STUDIO_EARLY_RED: complete runs of this train ended at their first failure (play.early.perTrain), and what the red event and hand-backs say then.
  let earlyStops = 0;
  let earlyNote = '';
  const drop = (lane, why, { handBack = true, cause = null, evidence = null, as = null } = {}) => {
    res.dropped.push({ task: lane.task, why, ...(cause ? { cause } : {}) });
    if (dryRun) return;
    // 2.85: what this lane was handed back for, so an unchanged branch is not queued again (queueUnityTask): its head, the reason and
    // the files the red's evidence names (the failing tests' files, the conflict or compile files).
    if (handBack) {
      try {
        const tests = (evidence?.tests || []).slice(0, 10);
        const files = [...new Set([...(evidence?.files || []), ...tests.flatMap((t) => testFilesAt(repo, lane.head, testParts(t).cls))])].slice(0, 20);
        recordHandBack(root, engine, lane, { train: id, why, cause, files, tests, targetAt: headOf(repo, target) || null });
      } catch { /* a record only */ }
    }
    try { dequeueUnity(root, lane.task, engine); } catch {}
    // Handed back means out of this train now: its fix can start at once, not after the train's remaining runs.
    live.delete(lane.task); liveNow();
    try { deps.clearRunning?.(lane.task); } catch { /* the finally below clears it too */ }
    ev('dropped', id, `${lane.task} handed back: ${why.split('\n')[0]}`, { task: lane.task, agent: by, to: lane.agent, status: 'blocked', meta: { cause: dropCause(as, cause, handBack), head: headOf(repo, lane.branch) || lane.head || null } });
    if (handBack) { try { deps.handBack?.(lane, `Not landed by ${L} train ${id}: ${why}${cause === 'conflict' ? '' : earlyNote}`, cause ? { cause } : undefined); } catch (e) { log(`[unity-train] ${id}: could not hand ${lane.task} back: ${e.message}`); } }
  };
  // 3.30: a red's owners (testOwners), one task.train.<x>.red event; with no unique owner, engines.<x>.overseerWindowMin
  // for a `train decide`, which ends the wait early. { owners, hold: lanes to leave (or null), restart }. 3.31: every
  // failing test (OWN_CAP at most) is judged, and owned also by the lane that alone changes a file its failure names (paths).
  const ownWhy = new Map();
  const decidedBy = new Map();
  const ownTests = new Map(); // 3.40 (j): the failing tests each lane held for its own tests owns
  // 3.40 (s2) STUDIO_STORM_GUARD: over play.storm.holdsOver failing tests, ownership is not judged (fallout of one lane).
  const ownCap = Math.min(OWN_CAP, stormOf(s.cfg.play, env)?.holdsOver || OWN_CAP);
  const redSeen = (tests0, ls, stage, paths = {}) => {
    const base = new Set(readFullBaseline(root, engine).failing);
    const all = [...new Set(tests0)].filter((t) => !base.has(t));
    const tests = all.slice(0, OWN_CAP);
    const tip = headOf(repo, target);
    const cls = Object.fromEntries(tests.map((t) => [t, []]));
    const capped = [];
    try { for (let i = 0; i < tests.length; i += 40) { const o = testOwners({ repo, tip, lanes: ls, failures: tests.slice(i, i + 40) }); Object.assign(cls, o); for (const x of o.capped || []) if (!capped.includes(x)) capped.push(x); } } catch { /* no class owner known */ }
    let byFile = {};
    try { byFile = stackOwners({ paths: Object.fromEntries(tests.filter((t) => paths?.[t]).map((t) => [t, paths[t]])), changed: Object.fromEntries(ls.map((l) => [l.task, ownPaths(repo, tip, l.head) || []])) }); } catch { byFile = {}; }
    // A failing test nobody owns by class or file is suspected of the lanes whose footprint (the Play focus map over their
    // diff) holds its class. A suspicion only, so only where an owner leaves on the alone-proof (the guilty-lane rule).
    let byFoot = {};
    if (guiltyOn && probeHonoured(root, engine, s.cfg)) {
      try {
        const loose = tests.filter((t) => !(cls[t] || []).length && !(byFile[t] || []).length);
        const map = playFocusConfig(s.cfg)?.map || [];
        if (loose.length && map.length) byFoot = footprintOwners({ tests: loose, lanes: ls.map((l) => ({ task: l.task, footprint: footprintOf({ files: ownPaths(repo, tip, l.head) || [], map }) })) });
      } catch { byFoot = {}; }
    }
    const owners = Object.fromEntries(tests.map((t) => [t, [...new Set([...(cls[t] || []), ...(byFile[t] || []), ...(byFoot[t] || [])])]]));
    Object.defineProperty(owners, 'capped', { value: capped });
    const v = ownVerdict({ tests: all, owners, lanes: ls.map((l) => l.task), cap: ownCap });
    const hunt = s.cfg.ownTestsRed === 'hunt';
    const said = `${tests.slice(0, 3).join(', ')}${tests.length > 3 ? ', ...' : ''}`;
    const owned = tests.filter((t) => v.lanes.some((x) => owners[t].includes(x))).length;
    const whose = v.lanes.map((x) => `${x} (${v.byOwner[x]})`).join(', ');
    const then = hunt && v.leave.length ? ` (engines.${engine}.ownTestsRed "hunt": the search as before)` : guiltyOn && v.leave.length ? `: a suspicion (STUDIO_GUILTY_LANE): an owner leaves only when the failing tests are red with it alone on ${target}` : v.unique ? ': they leave the batch, held off trains and landing alone next time; the rest go on' : v.leave.length ? `: they leave the batch, held off trains and landing alone next time; the other ${all.length - owned} are judged by the next run of the lanes left` : ': the retry and the search as before';
    const win = Number(s.cfg.overseerWindowMin) || 0;
    const missed = [...new Set(tests.flatMap((t) => cls[t] || []))].map((t) => doorMissed(root, engine, t)).filter(Boolean);
    const leaves = v.leave.length > 0 && !hunt;
    // The window opens only when the harness has no proof of its own to run (harness/engine-steps.mjs redWaitMin).
    const opens = !leaves && redWaitMin({ cfg: s.cfg, owners, tests, lanes: ls.map((l) => l.task), byNameOk: probeHonoured(root, engine, s.cfg) }) > 0;
    const cmd = `npm run task -- train decide ${id} --hold <IDs> [--restart] --by <name> --why "…"`;
    // 3.31: a window that opens is in the red event (the Communicator pages the overseer from it: tests, minutes left, command).
    ev('red', id, `red in ${stage} on ${said}: ${all.length > ownCap ? `${all.length} failing tests, more than ${ownCap}: ownership is not judged${ownCap < OWN_CAP ? ` (engines.${engine}.play.storm.holdsOver: the fallout of one lane holds nobody)` : ''}` : `${owned} of ${all.length} failing tests are owned by ${whose || 'no lane of the batch'}`}${capped.length ? ` (the own change of ${capped.join(', ')} is too large to read: nobody leaves on ownership)` : ''}${then}${opens ? `; the overseer has ${win} min: ${cmd}` : ''}${missed.length ? ` (its own tests were not judged at hand-in: ${[...new Set(missed.map((m) => m.why))].join('; ')})` : ''}${earlyNote}`, { agent: by, to: 'producer', status: 'warn', meta: { train: id, stage, ...(earlyNote ? { early: true } : {}), tests: tests.slice(0, 40), owners: Object.fromEntries(tests.slice(0, 40).map((t) => [t, owners[t]])), unique: v.unique, failed: all.length, byOwner: v.byOwner, ...(missed.length ? { doorMissed: missed } : {}), ...(capped.length ? { capped } : {}), ...(opens ? { window: { until: new Date(Date.now() + win * 60000).toISOString(), cmd } } : {}) } });
    if (leaves) { const hs = (() => { try { return readHolds(); } catch { return {}; } })();
      for (const x of v.leave) { const b = stackOf(x, hs)?.task; const on = b && v.leave.includes(b) ? `; it is built on ${b}, which is held with it` : b ? `; it is built on ${b}` : '';
        ownTests.set(x, tests.filter((t) => owners[t].includes(x)));
        ownWhy.set(x, `${tests.some((t) => (cls[t] || []).includes(x)) ? `its own test is red with the batch (${said})` : `a file only it changes is named in the failure of ${tests.filter((t) => owners[t].includes(x)).slice(0, 2).join(', ')} (red with the batch)`}${on}`); }
      return { owners, hold: v.leave }; }
    const cs = commonStep({ root, engine, train: id, repo, tip, lanes: ls, tests: all, stage, cfg: s.cfg, paths, targetRed: (t) => targetRedAt(root, engine, tip).includes(t), ev: (t, i, m, x) => ev(t, i, m, { agent: by, ...x }), log }); if (cs?.hold) { for (const t of cs.hold) ownWhy.set(t, `in every red batch of ${cs.c.test} (engines.${engine}.redRank "on")`); return { owners, hold: cs.hold, decided: true }; } if (!opens) return { owners, hold: null };
    update({ stage: 'overseer window', now: `red on ${said}: waiting up to ${win} min for ${cmd}` });
    log(`[unity-train] ${id}: the overseer window (engines.${engine}.overseerWindowMin ${win}): waiting for a decision before ${stage === 'rules' ? 'the narrowing' : 'the retry or the search'}`);
    const t0 = Date.now();
    const d = waitDecision(root, engine, id, win, tests, ls.map((l) => l.task));
    const hold = (d?.hold || []).filter((t) => ls.some((l) => l.task === t));
    update({ now: d ? `${d.by}'s decision taken: hold ${hold.join(', ') || 'none of this batch'}${d.restart ? ', then restart' : ''}` : `no decision in ${win} min: the ${stage === 'rules' ? 'narrowing' : 'retry or the search'} as before` });
    log(`[unity-train] ${id}: ${d ? `${d.by}'s decision after ${Math.round((Date.now() - t0) / 1000)} s: hold ${hold.join(', ') || 'none of this batch'}${d.restart ? ', then restart' : ''}` : `no decision in ${win} min: as before`}`);
    for (const t of hold) { ownWhy.set(t, `held by ${d.by}'s decision (train decide): ${d.why}`); decidedBy.set(t, { decided: d.by, tests }); }
    return { owners, hold: hold.length ? hold : null, decided: hold.length > 0, restart: Boolean(d?.restart && hold.length) };
  };
  // 3.30: lanes whose own test is red with the batch (or a person's decision): held off trains, marked to land alone, handed
  // back with cause 'own-tests' (not counted as a failed attempt); they keep their place in the queue.
  const holdOwn = (ls) => {
    for (const l of ls) {
      const why = ownWhy.get(l.task) || 'its own test is red with the batch';
      live.delete(l.task);
      res.held = [...(res.held || []), { task: l.task, why, at: 'own' }];
      const bad = holdOwnLane(root, engine, l.task, { why, head: l.head, train: id, ...(baseRedOn(env) ? { tests: ownTests.get(l.task) } : {}), ...(stormGuardOn(env) && !decidedBy.has(l.task) ? { markBy: 'train' } : {}), ...decidedBy.get(l.task) });
      if (bad) log(`[unity-train] ${id}: ${bad}`);
      try { deps.clearRunning?.(l.task); } catch { /* the finally clears it too */ }
      try { deps.handBack?.(l, `Not landed by ${L} train ${id}: ${why}. It stays queued, held off trains, and lands alone next time; fix it on ${l.branch}, then task done ${l.task} --train again (a new head lifts the hold).${earlyNote}`, { cause: 'own-tests' }); } catch (e) { log(`[unity-train] ${id}: could not hand ${l.task} back: ${e.message}`); }
    }
    liveNow();
  };
  // 3.40 (a): a lane a decision held for tests that another lane (the culprit found) breaks no longer lands alone; the hold stays the person's.
  const innocent = (fails, culprits) => {
    let hs = {};
    try { hs = readHolds(); } catch { return; }
    const q = readUnityQueue(root, engine);
    for (const [t, h] of Object.entries(hs)) {
      const o = h?.trainHold?.ownRed;
      if (!o?.decided || o.alone || h.trainHold.engine !== engine || culprits.includes(t) || !q.some((e) => e.task === t && e.alone) || !(o.tests || []).some((x) => fails.includes(x))) continue;
      try { clearAlone(root, t, engine); } catch { continue; }
      log(`[unity-train] ${id}: ${t} was held by ${o.decided}'s decision on ${o.tests.slice(0, 2).join(', ')}, which ${culprits.join(', ')} turned out to break: it no longer lands alone (the hold stays until a person releases it)`);
    }
  };
  // 2.96 (c3): lanes whose hold was set after the pick: out of this train, still queued, nobody blamed.
  const leaveOutHeld = (now) => {
    for (const [task, why] of now) {
      live.delete(task);
      res.held = [...(res.held || []), { task, why, at: 'land' }];
      log(`[unity-train] ${id}: ${task} held: ${why}; set after this train started, so it is left out before the land run: it stays queued and is not handed back`);
      try { deps.clearRunning?.(task); } catch { /* the finally clears it too */ }
    }
    liveNow();
    noteHeld(root, engine, now, { id, by, queued, add: true, when: 'before the land run (the hold was set after the train started)' });
  };
  const defer = (lane, why) => { res.deferred.push({ task: lane.task, why }); if (!dryRun) ev('deferred', id, `${lane.task} waits for the next ${L} train: ${why.split('\n')[0]}`, { task: lane.task, agent: by, to: lane.agent, status: 'warn' }); };

  const titleOf = (t) => [...(board?.inProgress || []), ...(board?.backlog || []), ...(board?.done || [])].find((x) => x.id === t)?.title || '';
  // (a) Each branch as it is now and (b) its conflicts against the target and between branches, from refs only (formBatch).
  for (const m of formed.moved.values()) log(`[unity-train] ${id}: ${m.lane.task}'s branch ${m.lane.branch} moved since it was queued (${short(m.from)} -> ${short(m.to)}); the branch as it is now goes in`);
  for (const o of formed.outs) {
    if (o.kind === 'defer') defer(o.lane, o.why);
    else if (o.kind === 'gone') drop(o.lane, o.why, { handBack: false });
    else if (o.kind === 'conflictTarget') drop(o.lane, o.why, { as: 'conflict', evidence: { files: o.files || [] } });
    else if (o.kind === 'empty') drop(o.lane, `${o.why}; the task stays open: put the work on ${o.lane.branch}, then task done ${o.lane.task} --train again`, { cause: 'empty' });
    else drop(o.lane, `${o.lane.branch} is already in ${target}; task done ${o.lane.task} closes it`, { handBack: false });
  }
  const pre = formed.pre;
  // 2.96 (c4): files merged as a union, in the log, one event and the summary.
  if (pre.union.length) {
    res.union = pre.union;
    const m = `${mergeSay(pre.union, engine)}; the compile check and the tests decide`;
    log(`[unity-train] ${id}: ${m}`);
    if (!dryRun) ev('union', id, m, { agent: by, meta: { union: pre.union } });
    update({ union: [...new Set(pre.union.flatMap((u) => u.files))], newer: pre.union.flatMap((u) => (u.newer || []).map(newerSay)) });
  }
  let set = pre.included;
  if (dryRun) { res.message = `Dry run: ${set.length} branch(es) would land on ONE ${L} land run (${set.map((l) => l.task).join(', ') || 'none'}) on ${target} at ${short(tip0)}${s.many ? ' (the land command takes the list)' : set.length > 1 ? ` (through one integration branch, ${UNITY_REF_PREFIX}${id})` : ''}; ${summary(res)}`; return finish(); }
  // The engine's per-lane pre-land checks (engines.<x>.preLand and laneChecks, harness/lane-checks.mjs), before the long land run: a lane that fails it is handed back with cause
  // 'precheck' (not a red land run); a check that can't run defers the lane (nobody is blamed). 2.92: a lane's preQueue check that
  // judged another target tip (or head) runs again on the lane merged with this tip. 3.00 (j): also for a lane that boards.
  // null when the lane goes, else { defer } or { drop, cause, files }.
  let toldBad = false;
  const preChecks = (l) => {
    const pl = runLaneChecks(s, l, { root, id, env, log, rerun: `npm run engine -- lane-check --engine ${engine} --task ${l.task}`, report: (m, meta) => ev('lane_check', id, m, { agent: by, status: 'warn', meta }) });
    if (pl.error) return { defer: `${pl.error}; the next ${L} train tries again` };
    if (!pl.ok) return { drop: `refused before the land run: ${pl.why}\nFix it on ${l.branch}${pl.rerun ? ` (re-run the check: ${pl.rerun})` : ''}, then task done ${l.task} --train again.`, cause: 'precheck' };
    if (!preQueueOf(s.cfg).length || (l.preQueue && l.preQueue.target === tip0 && l.preQueue.head === l.head)) return null;
    const q0 = Date.now();
    const pq = runPreQueue(s, { ...l, title: titleOf(l.task) }, { root, env });
    spent.rules += Date.now() - q0;
    if (pq.bad.length && !toldBad) { toldBad = true; log(`[unity-train] ${id}:${badWords(pq.bad, engine).replace(/\n/g, ' ')}`); }
    if (pq.refused) return { drop: `refused before the land run: ${pq.refused}`, cause: 'pre-queue', files: pq.files };
    if (pq.ran.length || pq.skipped) log(`[unity-train] ${id}: pre-queue check of ${l.task} on ${target} at ${short(tip0)}: ${pq.skipped ? `could not run (${pq.skipped}); it goes on` : 'passed'}`);
    return null;
  };
  set = set.filter((l) => { const c = preChecks(l); if (c?.defer) defer(l, c.defer); else if (c) drop(l, c.drop, { cause: c.cause, ...(c.files ? { evidence: { files: c.files } } : {}) }); return !c; });
  // 2.90: the compile search (harness/engine-compile.mjs): the batch compiled with the cheap compile command before anything long.
  // Lanes that do not compile with the ones before them are handed back with the compiler's lines (cause 'compile').
  // 2.92: also a batch of one the queue door marked, once its clash partner has landed or left the queue.
  fresh('the compile search');
  const cc = compileSearchOf(s.cfg);
  if (cc && (set.length > 1 || set.some((l) => l.clash))) {
    update({ stage: 'compile', now: `compile search: ${set.map((l) => l.task).join(', ')}` });
    const rc = rcfg;
    const cs0 = Date.now();
    const cs = compileSearch({ repo, tip: tip0, lanes: set, chain: (t, ls) => chainOnTarget(repo, t, ls, id, engine, { union }), at: (sha) => compileCached({ on: queueCompileOn(s.cfg), root, engine, repo, sha, command: cc.command, by: `train ${id}`, run: () => compileAt({ repo, sha, cmd: cc, root, id, engine, rules: rc, env, log }) }) });
    spent.compile += Date.now() - cs0;
    log(`[unity-train] ${id}: compile search (engines.${engine}.${cc.source}): ${cs.why} (${cs.runs} compile run(s))`);
    res.compile = { runs: cs.runs, left: cs.left.map((x) => x.lane.task), ...(cs.targetRed ? { targetRed: true } : {}) };
    if (cs.left.length || cs.targetRed) ev('compile_search', id, `${cs.why}; ${cs.runs} compile run(s) of engines.${engine}.${cc.source}, no land run`, { agent: by, status: cs.left.length ? 'warn' : 'ok', meta: { runs: cs.runs, left: cs.left.map((x) => x.lane.task), kept: cs.kept.map((l) => l.task), ...(cs.targetRed ? { targetRed: true } : {}) } });
    for (const x of cs.left) drop(x.lane, `refused before the land run: ${noCompileText(x, { target, engine, cc, where: 'which go on in this train' })}`, { cause: 'compile', evidence: { files: x.files } });
    set = set.filter((l) => !cs.left.some((x) => x.lane.task === l.task));
  }
  // The rules check on the batch as it would land (harness/engine-rules.mjs), before the long land run. A lane that turns the batch red is
  // handed back with cause 'rules'; a check that is red on the target itself judges nobody. The land run then gets STUDIO_RULES_GREEN=1 while it
  // lands exactly the checked batch on the checked target with the checked inputs (re-looked at right before the land run).
  let rulesGreen = null;
  // 3.00 (j): the green of a checked tree (the batch's, or the bigger tree after boarding): greenOf(head, mode, lanes, checkedOn, idx).
  let greenOf = null;
  // A lane the rules check refuses (here, or when a land run's group is checked again: 2.99) is handed back with its cause.
  const dropRules = (d) => drop(d.lane, d.compile ? `refused before the land run: ${noCompileText({ lane: d.lane, ...d.compile }, { target, engine, cc: { source: 'rules.build', command: rcfg.build.command }, where: 'which go on in this train' })}` : `refused before the land run: ${d.why}\nFix it on ${d.lane.branch} (bring ${target} in first: ${targetMergeCommand(d.lane.task)}), then task done ${d.lane.task} --train again.`, { as: d.compile ? 'compile' : 'rules', cause: d.compile ? 'compile' : d.ratchet ? 'ratchet' : 'rules', ...(d.compile ? { evidence: { files: d.compile.files } } : {}) });
  if (set.length) fresh('the rules check');
  {
    const rc = rcfg;
    if (rc && set.length) {
      // 2.96: a batch over rules.maxLanes is checked in slices, then once whole: said where people look (log, start event, status).
      const sl = rc.maxLanes > 0 && set.length > rc.maxLanes ? `the batch has ${set.length} lanes, more than rules.maxLanes ${rc.maxLanes}: the rules check runs in ${Math.ceil(set.length / rc.maxLanes)} slices, then once on the whole batch, so the land run can be told the rules are green` : '';
      if (sl) { log(`[unity-train] ${id}: ${sl}`); ev('rules_slices', id, sl, { agent: by, meta: { lanes: set.length, maxLanes: rc.maxLanes } }); }
      update({ stage: 'rules check', now: `rules check: ${set.map((l) => l.task).join(', ')}${sl ? ` (${Math.ceil(set.length / rc.maxLanes)} slices of at most ${rc.maxLanes}, then the whole batch)` : ''}` });
      const from = fromAll;
      // Each lane's new shared input files first (rules.share), and the lanes' own folders as further input sources.
      for (const l of set) { try { shareLaneInputs(root, engine, s, l.task, log); } catch { /* the check says what is missing */ } }
      const checkedOn = set.map((l) => ({ ...l }));
      const extraFrom = laneSources(root, checkedOn);
      const idx0 = inputIndex(rc, [...from, ...extraFrom]);
      // 2.94: a check ahead for exactly this batch's tree is waited for (never run twice); one for another tree is ended.
      const aw0 = Date.now();
      // 3.00: one lent by shard (its running shard has the same key here) is waited for at that shard only, after the others.
      let head0;
      const myHead = () => { if (head0 === undefined) { try { head0 = chainOnTarget(repo, tip0, set, id, engine, { union }).head || null; } catch { head0 = null; } } return head0; };
      const aw = await aheadFor(root, engine, { train: id, log: (m) => log(`[unity-train] ${id}: the check ahead ${m}`), key: () => { try { return myHead() ? rulesKey({ repo, sha: myHead(), cfg: rc }) : null; } catch { return null; } }, tree: { repo, cfg: rc, from, extraFrom, head: myHead } });
      spent.rules += Date.now() - aw0;
      const rg0 = Date.now();
      let restart = false;
      // 3.40 (a): a decision with --restart ends the check at once, as in the land stage.
      const onRed = (x) => { const o = redSeen(x.tests, x.lanes, 'rules'); restart = restart || Boolean(o.restart); return o.hold && (o.decided || !guiltyOn) ? { hold: o.hold, stop: Boolean(o.restart) } : null; };
      const rg = (deps.rulesGate || rulesGate)({ engine, repo, tip: tip0, lanes: set, cfg: rc, from, extraFrom, owe: true, root, id, env: { ...env, ...quarantineEnv(root, engine, qNames()) }, log, onRed, chain: (t, ls) => chainOnTarget(repo, t, ls, id, engine, { union }), ...(aw?.admit ? { admit: aw.admit, later: aw.later } : {}) });
      if (aw?.settle) Object.assign(aw, await aw.settle());
      spent.rules += Date.now() - rg0;
      log(`[unity-train] ${id}: rules check: ${rg.why}${rg.runs ? ` (${rg.runs} run(s), ${Math.round(rg.ms / 1000)} s)` : ''}${rg.runsSaid ? `; ${rg.runsSaid}` : ''}${aw && ['pass', 'red'].includes(aw.status) ? `; the batch's result came from the check ahead of train ${aw.train}${aw.waitedMs >= 1000 ? ` (waited ${Math.round(aw.waitedMs / 6000) / 10} min for it)` : ''}` : ''}${aw?.status === 'partial' ? `; the check ahead of train ${aw.train} finished some shards, this train ran the rest` : ''}${aw?.status === 'other' ? `; ${aw.shards} shard green(s) came from the check ahead of train ${aw.train}` : ''}`);
      // 2.90: a check that judged no lane because of the target is said where people look (event; train status after 2 in a row).
      if (rg.noJudge) ev('rules_no_judge', id, `the rules check judged no lane${rg.noJudge.n > 1 ? ` (${rg.noJudge.n} trains in a row, ${Math.round(rg.noJudge.minutes)} min spent)` : ''}: ${rg.why}`, { agent: by, to: 'producer', status: 'warn', meta: { n: rg.noJudge.n, minutes: rg.noJudge.minutes, timeout: Boolean(rg.timedOut), fix: rg.noJudge.fix } });
      if (rg.noJudge && rg.calibration === 'red' && !rg.timedOut) targetRedTask(root, { engine, target, source: 'rules', tests: rg.redTests, why: rg.noJudge.why, train: id, landed: fullRedLanes(root, engine, { repo, tests: rg.redTests || [], env }) }); else if (rg.ran) targetRedSeen(root, engine, { source: 'the rules check', green: Boolean(rg.green), all: rg.mode === 'full', red: (rg.dropped || []).flatMap((d) => d.failures || []), count: false, days: s.cfg.knownRedDays });
      if (rg.timeoutFlake?.length) log(`[unity-train] ${id}: ${noteTimeoutFlake(root, engine, { tests: rg.timeoutFlake, train: id, where: 'the rules check', by, lanes: set.map((l) => l.task) })}`);
      // 2.98: a lane whose build fails (rules.build) is a compile red, said as the compile search says one.
      for (const d of rg.dropped) dropRules(d);
      holdOwn((rg.owned || []).map((o) => o.lane));
      for (const d of rg.dropped) innocent(d.failures || [], [d.lane.task]);
      staleDecision(root, engine, id, 'the rules check ended without it (the harness judged the batch itself)');
      set = rg.kept;
      if (restart) { res.restart = true; set = []; }
      // 2.98: a build fault twice is no answer: nobody is handed back, the batch stays queued for the next train.
      if (rg.notJudged) { for (const l of set) defer(l, `the rules check was ${rg.why}`); ev('rules_not_judged', id, `the rules check was ${rg.why}`, { agent: by, to: 'producer', status: 'warn', meta: { line: rg.notJudged, lanes: set.map((l) => l.task) } }); set = []; }
      res.rules = { ran: rg.ran, runs: rg.runs, ms: rg.ms, dropped: rg.dropped.map((d) => d.lane.task), ...(rg.skipped ? { skipped: rg.why } : {}), ...(rg.notJudged ? { notJudged: rg.notJudged } : {}), ...(rg.mode ? { mode: rg.mode } : {}), ...(rg.selWhy ? { why: rg.selWhy } : {}), ...(rg.parts ? { parts: rg.parts } : {}), ...(rg.splitAtOnce ? { splitAtOnce: rg.splitAtOnce } : {}), ...(rg.filter ? { filter: rg.filter } : {}), ...(rg.groups ? { groups: rg.groups } : {}), ...(rg.reused ? { reused: rg.reused } : {}), ...(rg.sliced ? { sliced: rg.sliced, slices: rg.slices, ...(rg.wholeCheck ? { whole: rg.wholeCheck } : {}) } : {}), ...(rg.shards ? { shards: rg.shards } : {}), ...(rg.filtered?.runs ? { filtered: rg.filtered, wholeRuns: rg.wholeRuns } : {}) };
      // 2.91: with rules.paths or rules.ignore, a target that moved only where the rules tests do not read keeps the green.
      const scope = rc.paths?.length ? 'outside rules.paths' : rc.ignore?.length ? 'under rules.ignore' : '';
      const keeps = (t) => { if (!scope) return false; try { const k = rulesKey({ repo, sha: tip0, cfg: rc }); return Boolean(k) && k === rulesKey({ repo, sha: t, cfg: rc }); } catch { return false; } };
      // 2.97: lost(group, tip): '' while the green holds for this land run, else why not. The inputs are read as the run lands
      // them: a branch landed by name at its head now, else the checked heads; a lane copy at its commit, not its working files.
      // 2.95: shards without rules.shards.rest did not run every test: the land run is told focus, never full.
      greenOf = (head, mode, ls, checked, idx) => { const g = { head, tip: tip0, tasks: ls.map((l) => l.task).join(','), mode: mode === 'shards' ? 'focus' : mode || 'full', scope, lost: (group, tip) => {
        const gk = group.map((l) => l.task).join(',');
        if (gk !== g.tasks) return `the batch changed (checked: ${g.tasks}; this land run: ${gk || `${target} alone`})`;
        if (tip !== tip0 && !keeps(tip)) return `${target} moved (${short(tip0)} -> ${short(tip)}) in files the rules tests read`;
        const byName = s.many || group.length === 1;
        const now = checked.map((l) => (byName && group.some((x) => x.task === l.task) ? { ...l, head: headOf(repo, l.branch) || l.head } : l));
        try { const ch = inputsChanged(rc, [...from, ...laneSources(root, now)], idx); if (ch) return `an input changed since the check: ${ch}`; } catch (e) { return `the inputs could not be read again (${e.message})`; }
        const i = now.findIndex((l, k) => l.head !== checked[k].head);
        return i < 0 ? '' : `${now[i].task}'s branch ${now[i].branch} moved since the check (${short(checked[i].head)} -> ${short(now[i].head)}): this land run would land commits that were not checked`;
      } }; return g; };
      if (rg.green) rulesGreen = greenOf(rg.green, rg.mode, set, checkedOn, idx0);
    }
  }
  // 3.00 (j): late boarding (harness/train-board.mjs). Lanes queued since the pick join before the first land run: merged on
  // the batch, their own checks, then the compile and rules checks of the bigger tree. One that does not merge, compile or
  // fit engines.<x>.boardMaxMin stays queued and is not handed back; a red bigger tree takes its round off again.
  const bs = boardSettings(s.cfg);
  const cap = Math.min(...[Number(max) || 0, batchLimits(s.cfg, env).batchMax].filter((n) => n > 0), Infinity);
  const tried = new Set([...formed.outs.map((o) => o.lane.task), ...(res.held || []).map((h) => h.task)]);
  for (let round = 1; bs.on && !only.length && !sel.alone && set.length && (!rcfg || rulesGreen) && round <= bs.rounds && set.length < cap && !cancelledTrain(root, engine, id); round += 1) {
    const b0 = Date.now();
    const after = round === 1 ? `the ${rcfg ? 'rules' : cc ? 'compile' : 'merge'} check` : `boarding round ${round - 1}`;
    const gone = new Set([...set.map((l) => l.task), ...tried, ...res.dropped.map((d) => d.task), ...res.deferred.map((d) => d.task)]);
    const qNow = readUnityQueue(root, engine).filter((e) => !gone.has(e.task));
    // Held as the batch will be after boarding (3.00 (k)): a lane built on a batch lane may board, one on a lane outside may not.
    const nx = qNow.length ? pickBatch(root, engine, s, qNow, { tag, max: cap - set.length, env, held: heldLanes(root, [...set, ...qNow], (() => { try { return deps.board?.() || null; } catch { return null; } })(), holdMod) }) : null;
    const cands = !nx || nx.error || nx.alone ? [] : nx.lanes;
    if (!cands.length) break;
    for (const l of cands) tried.add(l.task);
    update({ stage: 'boarding', now: `boarding after ${after}: checking ${cands.map((l) => l.task).join(', ')} with the batch` });
    const not = (l, why) => log(`[unity-train] ${id}: ${l.task} did not board: ${why}; it stays queued for the next ${L} train`);
    let joiners = [];
    let cost = { n: 0, minutes: 0 };
    for (const x of laneStates([...set, ...cands], { repo, target, board, holdMod, L }).slice(set.length)) {
      if (x.defer || x.drop) { not(x.lane, x.defer || x.drop); continue; }
      const l = x.lane;
      const c = chainOnTarget(repo, tip0, [...set, ...joiners, l], id, engine, { union });
      const bad = c.error ? { why: c.error } : [...c.conflictTarget, ...c.deferred, ...c.empty, ...c.already].find((y) => y.task === l.task);
      if (bad || !c.included.some((y) => y.task === l.task) || c.included.length !== set.length + joiners.length + 1) { not(l, bad?.why || 'it does not merge with the batch'); continue; }
      const pc = preChecks(l);
      if (pc) { not(l, pc.defer || pc.drop.split('\n')[0]); continue; }
      if (rcfg) {
        const ls = [...set, ...joiners, l];
        const pl = await rulesPlan(root, { engine, lanes: ls, extraFrom: laneSources(root, ls), env });
        const k = pl.error ? null : boardCost(pl);
        if (!k) { not(l, `its rules time could not be told (${pl.message})`); continue; }
        if (k.minutes === null) { not(l, `${k.n} rules ${pl.shards ? 'shard(s)' : 'run(s)'} with no recorded time would run for it`); continue; }
        if (k.minutes > bs.maxMin) { not(l, `boarding would add about ${k.minutes} min of rules check (${k.n} ${pl.shards ? 'shard(s)' : 'run(s)'} to run), more than engines.${engine}.boardMaxMin ${bs.maxMin}: the train is not held for it`); continue; }
        cost = k;
      }
      joiners.push(l);
    }
    if (!joiners.length) break;
    let next = [...set, ...joiners];
    if (cc) {
      const c0 = Date.now();
      const cs = compileSearch({ repo, tip: tip0, lanes: next, chain: (t, ls) => chainOnTarget(repo, t, ls, id, engine, { union }), at: (sha) => compileAt({ repo, sha, cmd: cc, root, id, engine, rules: rcfg, env, log }) });
      spent.compile += Date.now() - c0;
      if (!cs.green || cs.left.some((y) => set.includes(y.lane))) { for (const l of joiners) not(l, `the compile check of the bigger tree did not pass (${cs.why})`); break; }
      for (const y of cs.left) not(y.lane, `it does not compile with the batch (${(y.lines || [])[0] || cs.why})`);
      joiners = joiners.filter((l) => !cs.left.some((y) => y.lane === l));
      next = [...set, ...joiners];
      if (!joiners.length) break;
    }
    let said = 'no rules check';
    if (rcfg) {
      for (const l of joiners) { try { shareLaneInputs(root, engine, s, l.task, log); } catch { /* the check says what is missing */ } }
      const checked = next.map((l) => ({ ...l }));
      const idx = inputIndex(rcfg, [...fromAll, ...laneSources(root, checked)]);
      const r0 = Date.now();
      const rg = (deps.rulesGate || rulesGate)({ engine, repo, tip: tip0, lanes: next, cfg: rcfg, from: fromAll, extraFrom: laneSources(root, checked), owe: true, root, id: `${id}-board${round}`, env, log, chain: (t, ls) => chainOnTarget(repo, t, ls, id, engine, { union }), batchOnly: true });
      spent.rules += Date.now() - r0;
      if (rg.ahead !== 'pass' || !rg.green) {
        const m = `${joiners.map((l) => l.task).join(', ')} did not board: the rules check of the batch with ${joiners.length === 1 ? 'it' : 'them'} is ${rg.ahead || 'not judged'} (${String(rg.why || '').split('\n')[0]}); ${joiners.length === 1 ? 'it waits' : 'they wait'} for the next ${L} train, nobody is handed back, the batch keeps its own green and boarding stops`;
        log(`[unity-train] ${id}: ${m}`);
        ev('boarded', id, m, { agent: by, status: 'warn', meta: { tasks: [], off: joiners.map((l) => l.task), round, after } });
        break;
      }
      rulesGreen = greenOf(rg.green, rg.mode, next, checked, idx);
      said = `${rg.shards ? `${rg.shards.ran} shard(s) ran` : `${rg.runs} rules run(s)`} (estimate ${cost.n} to run, about ${cost.minutes} min)`;
    }
    set = next;
    for (const l of joiners) live.add(l.task);
    liveNow();
    const secs = Math.round((Date.now() - b0) / 1000);
    const m = `${joiners.map((l) => l.task).join(', ')} boarded after ${after}: ${said}, ${secs} s`;
    log(`[unity-train] ${id}: ${m}`);
    ev('boarded', id, m, { agent: by, meta: { tasks: joiners.map((l) => l.task), round, after, seconds: secs, estimate: cost } });
    res.boarded = [...(res.boarded || []), { tasks: joiners.map((l) => l.task), after, said, seconds: secs }];
    res.batch = `${res.batch}; ${joiners.length} boarded late`;
  }
  for (const l of set) deps.markRunning?.(l.task, l.agent);
  const partOf = new Map();
  // Compile first (engines.<x>.compileFirst, read at each land run): STUDIO_LAND_ONLY=compile before a group's land run.
  // compileOff: the land script showed it does not honour that, so this train stops asking.
  let compileOff = false;
  const compiledGroups = new Set();
  const playedGroups = new Set();
  const compiledLanes = new Set();
  res.compileRuns = 0;
  // 2.94: the check ahead (harness/rules-ahead.mjs): started once per train, settled when the land run answers.
  let ahead = null;
  let aheadTried = false;
  const aheadSay = (m) => log(`[unity-train] ${id}: the check ahead ${m}`);
  // 2.97: every way it does not start is one log line and the check ahead's last outcome (rules show).
  const aheadNot = (why, keep = true) => { aheadSay(`did not start: ${why}`); if (keep) aheadNotStarted(root, engine, id, why); return null; };
  // The lanes the next train would take after `group`: the same pick, without the ones that would be deferred or dropped.
  const nextLanes = (group) => {
    const inIt = new Set(group.map((l) => l.task));
    const rest = readUnityQueue(root, engine).filter((e) => !inIt.has(e.task));
    const nx = pickBatch(root, engine, s, rest, { env, held: heldLanes(root, rest, board, holdMod) });
    return nx.error ? [] : laneStates(nx.lanes, { repo, target, board, holdMod, L }).filter((x) => !x.defer && !x.drop).map((x) => x.lane);
  };
  const aheadBegin = (group, landLabel) => {
    if (par.ok) return aheadNot(`a second gate (engines.${engine}.gates) is in use`);
    const ok = nextLanes(group);
    const c = ok.length ? chainOnTarget(repo, rulesGreen.head, ok, `${id}-ahead`, engine, { union }) : { included: [] };
    if (c.error || !c.included.length) return aheadNot(`no lane waits for the next train${c.error ? ` (${c.error})` : ''}`);
    try { return aheadStart({ root, engine, repo, target, head: rulesGreen.head, next: c.head, lanes: c.included, cfg: rcfg, from: fromAll, extraFrom: laneSources(root, c.included), train: id, landLabel, env, log: aheadSay }); } catch (e) { return aheadNot(`it could not be started (${e.message})`); }
  };
  // Kept only when this land run landed the batch unchanged (the landed target has the checked head's rules key).
  // 3.10 (l): the next batch's land run on gate 2 beside this one (harness/land-ahead.mjs): tried once per train, said when asked.
  let la = null;
  let laTried = false;
  const laSay = (m) => log(`[unity-train] ${id}: the land run ahead ${m}`);
  const treeAt = (c) => out(git(repo, 'rev-parse', `${c}^{tree}`));
  // 3.40 (j) STUDIO_RETRY_SAME_TREE: the tree `group` lands on `tip`, merged as the land command gets it (branches by name: their heads now).
  const sameTreeOn = retrySameTreeOn(env);
  const treeToLand = (group, tip) => {
    const ls = group.map((l) => (s.many || group.length === 1 ? { ...l, head: headOf(repo, l.branch) || l.head } : l));
    let tree = '';
    try { const c = chainOnTarget(repo, tip, ls, id, engine, { union }); if (!c.error && c.head && !c.conflictTarget.length && !c.deferred.length) tree = treeAt(c.head); } catch { tree = ''; }
    return { tree, tip, lanes: ls.map((l) => `${l.task}@${l.head}`).join(',') };
  };
  const laBegin = async (group, landLabel, aHead0, tip) => {
    laTried = true;
    const use = landAheadUse({ root, engine, cfg: s.cfg, admit: parallelNow(root, engine, s.cfg, env).admit, probeOk: probeHonoured(root, engine, s.cfg), env });
    if (!use.ok) { laSay(`did not start: ${use.why}`); return null; }
    const aHead = aHead0 || chainOnTarget(repo, tip, group, id, engine, { union }).head;
    const c = aHead ? chainOnTarget(repo, aHead, nextLanes(group), `${id}-land-ahead`, engine, { union }) : { error: 'this batch could not be merged' };
    if (c.error || !c.included?.length) { laSay(`did not start: no lane waits for the next train${c.error ? ` (${c.error})` : ''}`); return null; }
    const play = playSelection({ changed: changedPaths(repo, aHead, c.head), cfg: s.cfg, full: Boolean(playHold), fullWhy: playHold, fixtures: playFixtures(root, engine) });
    try { return await landAheadStart({ root, engine, repo, target, aHead, next: c.head, lanes: c.included, cfg: s.cfg, told: playEnvOf(play, engine), many: s.many, train: id, landLabel, env, log: laSay }); } catch (e) { laSay(`did not start: ${e.message}`); return null; }
  };
  const aheadSettle = async (r, why = '') => {
    if (la) {
      const h = la;
      la = null;
      let keep = false;
      if (!why) { try { keep = r?.status === 'pass' && Boolean(r.newTip) && treeAt(r.newTip) === treeAt(h.aHead); } catch { keep = false; } }
      for (const l of await landAheadVerdict(root, engine, { keep, why: why || (r?.status === 'pass' ? `${target} did not land as this batch's tree` : `the land run ended ${r?.status || 'without an answer'}`) })) laSay(l);
    }
    if (!ahead) return;
    const h = ahead;
    ahead = null;
    let keep = false;
    if (!why) { try { keep = r?.status === 'pass' && Boolean(r.newTip) && rulesKey({ repo, sha: r.newTip, cfg: rcfg }) === h.baseKey; } catch { keep = false; } }
    const w = why || (r?.status === 'pass' ? `${target} did not land as the checked batch` : `the land run ended ${r?.status || 'without an answer'}`);
    for (const l of await aheadVerdict(root, engine, { keep, why: w })) aheadSay(l);
  };
  // A land killed from outside is tried once more after STUDIO_ENGINE_KILLED_RETRY_SEC (60 s).
  let killedRetried = false;
  let hungRetried = false;
  const killedWaitMs = Math.max(0, num(env.STUDIO_ENGINE_KILLED_RETRY_SEC, 60)) * 1000;

  /** 2.96: the kept full rules pass of `group` merged on `tip` (with the lanes' own input folders), or null. */
  const treeGreen = (group, tip) => {
    try {
      const c = chainOnTarget(repo, tip, group, `${id}-green`, engine);
      if (c.error || !c.head || c.conflictTarget.length || c.deferred.length) return null;
      return keptFull(root, engine, { repo, sha: c.head, cfg: rcfg, print: inputsPrint(rcfg, [...fromAll, ...laneSources(root, group)]) });
    } catch { return null; }
  };
  /**
   * 2.99 (a): a land group that is part of the checked batch (a lane was dropped, or the batch lands in parts) and lost the
   * train's green is checked again on the tree it would land, the lanes as they would land. Kept shards (keep "reads") and
   * parts answer in seconds; only the others run. A studio with one whole rules command is not checked again (its land
   * script's own stage may be cheaper). { green, mode, said, dropped, rg } or null when not asked.
   */
  const recheck = (group, tip, why0 = '') => {
    const ids = new Set(String(rulesGreen?.tasks || '').split(','));
    if (!rcfg || !rulesGreen || !group.length || !group.every((l) => ids.has(l.task)) || !(rcfg.shards || perPartOn(rcfg))) return null;
    const byName = s.many || group.length === 1;
    const lanesNow = group.map((l) => (byName ? { ...l, head: headOf(repo, l.branch) || l.head } : l));
    const t0 = Date.now();
    update({ stage: 'rules check', now: `rules check again before the land run: ${group.map((l) => l.task).join(', ')}${why0 ? ` (${why0})` : ''}` }); // 3.40 (v)
    const rg = (deps.rulesGate || rulesGate)({ engine, repo, tip, lanes: lanesNow, cfg: rcfg, from: fromAll, extraFrom: laneSources(root, lanesNow), owe: true, root, id: `${id}-again`, env, log, chain: (t, ls) => chainOnTarget(repo, t, ls, id, engine, { union }) });
    spent.rules += Date.now() - t0;
    const n = rg.shards?.n || rg.parts || 0;
    const kept = rg.shards ? rg.shards.kept : rg.reused || 0;
    const said = `${n ? `${kept} of ${n} ${rg.shards ? 'shards' : 'parts'} kept, ${Math.max(0, n - kept)} re-run` : `${rg.runs} run(s)`} (${Math.round((Date.now() - t0) / 6000) / 10} min)`;
    const green = Boolean(rg.green) && !rg.dropped.length;
    update({ now: `rules check again ended: ${said}: ${green ? 'green' : rg.why || 'red'}` });
    return { green, mode: rg.mode === 'shards' ? 'focus' : rg.mode || 'full', head: rg.green || null, said, dropped: rg.dropped, why: rg.why };
  };
  /**
   * One land run of `group` on the target as it is now (refused runs tried again). The gate's result, checked. opts.play: the Play Mode
   * selection to reuse (a retry of a red play stage runs with the same filter). opts.retry: { stage, tests } for the retry of a red stage:
   * the land command is told to re-run only those tests (STUDIO_LAND_RETRY*; for a Unity play stage also STUDIO_UNITY_PLAYMODE_ARGS).
   * A retry is not compiled first.
   */
  let targetChecked = false;
  const timeoutRetried = new Set();
  /**
   * The playthrough stage of the pre-land gate for `group` on `tip`. Red: the lanes it names (one lane alone is its own red;
   * several lanes that it does not tell apart are each played alone on the target) are handed back by name, never a halving
   * search. { dropped: true, why } | { stage } (the record of a pass) | {} (no verdict: the land run goes on).
   */
  const playGate0 = async (group, tip, { merged = null } = {}) => {
    const tasks = group.map((l) => l.task);
    const play1 = (lanesOf, name) => {
      // Always the lanes merged on the target (what would land), on a ref of its own that is removed after the run.
      const c = lanesOf === group && merged ? { head: merged } : chainOnTarget(repo, tip, lanesOf, id, engine, { union });
      if (!c.head || c.error) return { status: 'error', why: c.error || 'the lanes do not merge', failures: [], redLanes: [], seconds: 0 };
      const made = `${UNITY_REF_PREFIX}${id}-play-${name}`;
      if (git(repo, 'update-ref', `refs/heads/${made}`, c.head).status !== 0) return { status: 'error', why: `could not make the ref ${made}`, failures: [], redLanes: [], seconds: 0 };
      // {dir} in the command: a throwaway checkout of that commit (the rules check's kind, with its sparse paths), removed after.
      const wantDir = /\{dir\}/.test(String(s.cfg.preLand?.playthrough?.command || ''));
      const dir = wantDir ? path.join(root, '.studio', 'tmp', `playthrough-${id}-${name}`) : '';
      try {
        if (wantDir) {
          fs.mkdirSync(path.dirname(dir), { recursive: true });
          removeCheckout(repo, dir);
          const co = rulesCheckout({ repo, sha: c.head, dir, cfg: rcfg || {}, env });
          if (!co.ok) return { status: 'error', why: `could not check ${short(c.head)} out for the playthrough: ${co.why}`, failures: [], redLanes: [], seconds: 0 };
        }
        return (deps.playthrough || runPlaythrough)({ cfg: s.cfg, branch: made, target, folder: s.folder || repo, dir: dir.split(path.sep).join('/'), cwd: s.cfg.cwd ? path.resolve(root, s.cfg.cwd) : (s.folder || repo), lanes: lanesOf.map((l) => l.task), env, run: runLimitedSync });
      } finally { if (wantDir) removeCheckout(repo, dir); git(repo, 'update-ref', '-d', `refs/heads/${made}`); }
    };
    update({ stage: 'playthrough', now: `pre-land playthrough: ${tasks.join(', ')}` });
    const p0 = Date.now();
    const first = await play1(group, 'batch');
    const say = (status, msg, meta = {}) => ev('playthrough', id, msg, { agent: by, status, ...(status === 'blocked' ? { to: 'producer' } : {}), meta: { status: first.status, seconds: first.seconds, lanes: tasks, ...meta } });
    if (first.status === 'pass') { log(`[unity-train] ${id}: pre-land playthrough of ${tasks.join(', ')}: green in ${first.seconds} s`); say('ok', `pre-land playthrough of ${tasks.join(', ')}: green in ${first.seconds} s; the land run starts now`); return { stage: { name: 'playthrough', status: 'pass', seconds: first.seconds } }; }
    if (first.status !== 'red') { log(`[unity-train] ${id}: pre-land playthrough of ${tasks.join(', ')} gave no verdict (${first.status}: ${String(first.why).split('\n')[0]}); the land run goes on`); say('warn', `pre-land playthrough of ${tasks.join(', ')}: no verdict (${first.status}: ${String(first.why).split('\n')[0].slice(0, 200)}); the land run goes on without it`); return {}; }
    const done = [{ stage: 'playthrough', status: 'red', redLanes: first.redLanes }];
    let st = preLandStep({ cfg: s.cfg, done, lanes: tasks });
    const alone = {};
    if (st.step === 'each') {
      for (const l of group) { update({ stage: 'playthrough', now: `pre-land playthrough of ${l.task} alone (the batch's was red)` }); alone[l.task] = await play1([l], String(l.task).replace(/[^A-Za-z0-9._-]/g, '_')); }
      done[0] = { ...done[0], each: true, redLanes: group.filter((l) => alone[l.task].status === 'red').map((l) => l.task) };
      st = preLandStep({ cfg: s.cfg, done, lanes: tasks });
    }
    if (st.step !== 'eject') { log(`[unity-train] ${id}: pre-land playthrough of ${tasks.join(', ')} is red, but no lane is red alone: the land run judges the batch`); say('warn', `pre-land playthrough of ${tasks.join(', ')}: red together, no lane red alone; the land run judges the batch`, { failures: first.failures }); return {}; }
    const out = group.filter((l) => st.lanes.includes(l.task));
    for (const l of out) {
      const mine = alone[l.task] || first;
      const tests = mine.failures.length ? mine.failures : first.failures;
      drop(l, `refused before the land run: the pre-land playthrough (engines.${engine}.preLand.playthrough) is red with ${l.branch} on ${target} at ${short(tip)}${tests.length ? `: ${tests.slice(0, 5).join(', ')}` : ''}.\n${String(mine.why || '').split('\n').slice(-6).map((x) => `  ${x}`).join('\n')}\nFix it on the branch and queue it again.`, { cause: 'playthrough', evidence: { tests } });
    }
    const why = `the pre-land playthrough is red: ${out.map((l) => l.task).join(', ')} handed back by name in ${Math.round((Date.now() - p0) / 1000)} s${tasks.length > out.length ? `; ${tasks.filter((t) => !st.lanes.includes(t)).join(', ')} go on` : ''}`;
    log(`[unity-train] ${id}: ${why}`);
    say('blocked', why, { ejected: out.map((l) => l.task), failures: first.failures, byName: true });
    return { dropped: true, why };
  };
  // Lockstep game time (game-clock.mjs): a studio that sets engines.<x>.play.lockstep { tickHz, seed } has its test runner
  // told the fixed tick, the seed and the dev speed (the "lockstep" key of the run hints), so tests wait in game time
  // and two runs tick alike.
  const lockstepHint = () => {
    const l = s.cfg.play?.lockstep;
    if (!l || typeof l !== 'object') return {};
    try { return clockHints({ tickHz: Number(l.tickHz) || 60, speed: Number(speedOf(root, engine, env)?.n) || 1, seed: l.seed ?? 1 }); } catch { return {}; }
  };
  // The run hints a land command gets as the "run" key of its STUDIO_ENGINE_TUNE JSON (unity-gate.mjs). recycle: when the
  // test runner restarts its process (test-recycle.mjs: after K groups, or over an RSS cap), from a recorded per-group RAM
  // trace when the studio has one (.studio/engine/<x>-ram-trace.json), else from the machine's headroom, said once.
  let recycleTold = null;
  let recycleAt = 0;
  let recycleSaid = false;
  const recycleEnv = () => {
    if (!recycleTold || Date.now() - recycleAt > 60000) {
      recycleAt = Date.now();
      const trace = readJson(path.join(root, '.studio', 'engine', `${engine}-ram-trace.json`));
      const d = recycleDefaults({ trace: Array.isArray(trace?.rows) ? trace.rows : Array.isArray(trace) ? trace : [], totalRamGb: os.totalmem() / 1024 ** 3, headroom: machineHeadroom({ env }) });
      // Play's two halves (headless and with a graphics device) may run at once only when the machine has the room now
      // (machine-headroom.mjs secondStageAdmit): arithmetic at every land run, never a switch. A missing sensor says no.
      const two = secondStageAdmit({ headroom: machineHeadroom({ env }) });
      recycleTold = { ...recycleHint(d), playParallel: two.ok };
      if (!two.ok && two.missing?.length && !dryRun && !recycleSaid) log(`[unity-train] ${id}: Play's halves run one after the other: ${two.why}`);
      if (d.missing && !dryRun && !recycleSaid) log(`[unity-train] ${id}: MISSING TELEMETRY: no per-group RAM trace for ${engine}; the test runner is told to recycle after ${d.k} groups or at ${d.capGb} GB (from the machine's headroom)`);
      recycleSaid = true;
    }
    return recycleTold;
  };
  const playGate = async (...a) => { const p0 = Date.now(); try { return await playGate0(...a); } finally { spent.playthrough += Date.now() - p0; } };
  const landGroup = async (group, what, opts = {}) => {
    fresh(opts.full ? 'the full run' : `the ${what}`);
    const retries = Math.max(0, num(env.STUDIO_UNITY_TRAIN_RETRIES ?? s.cfg.trainRetries, 2));
    const retryMs = Math.max(0, num(env.STUDIO_UNITY_TRAIN_RETRY_MIN ?? s.cfg.trainRetryMin, 10) * 60000);
    const compileOn = s.cfg.compileFirst === true;
    const compileMin = Math.max(1, num(s.cfg.compileTimeoutMin, 10));
    const tip = headOf(repo, target);
    let arg;
    let ref = null;
    let merged = null;
    // 2.86: the target alone (a probe, the daily full run): a ref at the target's tip, so a land script that takes {branch} or
    // {branches} lands nothing new; it is told STUDIO_LAND_PROBE=1 (land nothing). opts.noLand: a by-name step of a red's search on
    // a group of lanes, also STUDIO_LAND_PROBE=1 (only once the land script showed it honours that: probeHonoured). A recorded green
    // of the same tree, target and kind of run is not run again.
    const alone = !group.length;
    const noLand = alone || Boolean(opts.noLand);
    // 2.99 (a): a by-name run on lanes runs only the stage(s) its names came from: no play stage for edit names, no rules stage.
    const redSt = (opts.retry?.stages?.length ? opts.retry.stages : [opts.retry?.stage]).filter(Boolean).map((x) => String(x).toLowerCase());
    const nameRun = noLand && !alone && Boolean(opts.retry?.tests?.length);
    const namedPlay = redSt.some((x) => x.startsWith('play'));
    const testStages = redSt.length > 0 && redSt.every((x) => /^(edit|play)/.test(x));
    const nameMin = Math.max(0.05, num(s.cfg.byNameMin, 20));
    const named = [...(opts.retry?.tests || [])].sort().join(';');
    const kind = alone ? (opts.full ? 'full' : `probe:${named}`) : noLand ? `name:${named}` : null;
    const tested = sameTreeOn && !noLand && !opts.retry?.tests?.length && !opts.knownRed ? treeToLand(group, tip) : null;
    // 2.96: a group whose tree as it would land has a kept full rules pass (same command and inputs) is told green too.
    const kept0 = !noLand && rcfg && !opts.full && !(rulesGreen && rulesGreen.tasks === group.map((l) => l.task).join(',')) ? treeGreen(group, tip) : null;
    // 2.99 (a): else a group of the checked batch that lost the green is checked again (recheck); a lane it refuses goes back.
    const lost0 = !noLand && !opts.full && rulesGreen && !kept0 ? rulesGreen.lost(group, tip) : '';
    const again = lost0 ? recheck(group, tip, lost0) : null;
    if (again) {
      log(`[unity-train] ${id}: ${what}: the rules check of this train does not answer for it (${lost0}); checked again on its tree: ${again.said}: ${again.green ? 'green' : again.why}`);
      if (again.dropped.length) { for (const d of again.dropped) dropRules(d); return { status: 'rules-dropped', ok: false, why: again.why, failures: [] }; }
    }
    if (noLand) {
      let head0 = tip;
      let u1 = false;
      if (!alone) { const c = chainOnTarget(repo, tip, group, id, engine, { union }); if (c.error) return { status: 'error', why: c.error }; const bad = [...c.conflictTarget, ...c.deferred][0]; if (bad) return { status: 'conflict', why: bad.why, lane: bad }; head0 = c.head; u1 = c.union.length > 0; }
      const tree = out(git(repo, 'rev-parse', `${head0}^{tree}`));
      const g0 = kind !== 'full' && tree ? greenHas(root, engine, { tree, target: tip, kind }) : null;
      if (g0) {
        log(`[unity-train] ${id}: ${what}: not run again: the same tree on ${target} at ${short(tip)} is recorded green for this run (train ${g0.train || '?'}, ${String(g0.at).slice(0, 16)})`);
        ev('green_reused', id, `${what}: not run: the same tree on ${target} at ${short(tip)} is recorded green for the same run by train ${g0.train || '?'}`, { agent: by, meta: { tree, target: tip, kind, from: g0.train || null, lanes: group.map((l) => l.task) } });
        return { status: 'pass', ok: true, reused: g0, why: 'recorded green', failures: [], play: opts.play || null };
      }
      if (alone) {
        ref = `${UNITY_REF_PREFIX}${id}-target`;
        merged = tip;
        if (git(repo, 'update-ref', `refs/heads/${ref}`, tip, '').status !== 0) return { status: 'error', why: `could not make the ref ${ref} at the target` };
        arg = s.many ? { branches: [ref] } : { branch: ref };
      } else if (s.many) { merged = head0; arg = { branches: group.map((l) => l.branch) }; }
      else if (group.length === 1 && !u1) { merged = head0; arg = { branch: group[0].branch }; }
      else {
        ref = `${UNITY_REF_PREFIX}${id}`;
        merged = head0;
        if (git(repo, 'update-ref', `refs/heads/${ref}`, head0, '').status !== 0) return { status: 'error', why: `could not make the integration branch ${ref}` };
        arg = { branch: ref };
      }
    } else if (s.many) arg = { branches: group.map((l) => l.branch) };
    // 2.96 (c4): one lane merged with the target as a union lands through the integration branch (its own merge would conflict).
    else if (group.length === 1 && (!union.length || !(chainOnTarget(repo, tip, group, id, engine, { union }).union || []).length)) arg = { branch: group[0].branch };
    else {
      const c = chainOnTarget(repo, tip, group, id, engine, { union });
      if (c.error) return { status: 'error', why: c.error };
      if (c.union.length) log(`[unity-train] ${id}: ${what}: ${mergeSay(c.union, engine)}`);
      const bad = [...c.conflictTarget, ...c.deferred][0];
      if (bad) return { status: 'conflict', why: bad.why, lane: bad };
      ref = `${UNITY_REF_PREFIX}${id}`;
      merged = c.head;
      if (git(repo, 'update-ref', `refs/heads/${ref}`, c.head, '').status !== 0) return { status: 'error', why: `could not make the integration branch ${ref}` };
      arg = { branch: ref };
    }
    // The batch's changed paths against the target (as it would land), for the Play Mode focus. Null when git can't tell: then the play stage runs in full.
    const batchPaths = () => {
      try {
        let head = merged;
        if (!head) { const c = chainOnTarget(repo, tip, group, id, engine, { union }); head = c.error ? null : c.head; }
        return head ? changedPaths(repo, tip, head) : null;
      } catch { return null; }
    };
    let r = null;
    let knownRedUsed = null;
    let verified = null;
    try {
      for (let a = 0; ; a += 1) {
        // 2.97: a rules check that passed in this train and is not used here is said once, with why.
        const fullWhy = alone && opts.full ? String(opts.full) : '';
        const lost = !rulesGreen ? 'no rules check passed in this train' : fullWhy ? `a full land run is due (${fullWhy})` : noLand ? 'this run lands nothing' : rulesGreen.lost(group, tip);
        const greenUsed = !noLand && !lost;
        const checked = greenUsed || (!noLand && Boolean(kept0 || again?.green));
        if (again?.green && a === 0) log(`[unity-train] ${id}: the land run is told the rules are green by the check of its own tree (${again.said})`);
        if (rulesGreen && lost && !kept0 && !again?.green && a === 0 && (!noLand || fullWhy)) log(`[unity-train] ${id}: the rules check passed in this train, but this land run is not told the rules are green: ${lost}; it runs its own rules stage`);
        if (kept0 && a === 0) log(`[unity-train] ${id}: ${group.map((l) => l.task).join(' + ')} on ${target} at ${short(tip)} is a tree with a kept full rules pass (${String(kept0.at || '').slice(0, 16)}): the land run is told the rules are green`);
        if (checked && !kept0 && a === 0 && rulesGreen.tip !== tip) log(`[unity-train] ${id}: the rules green stands: ${target} moved (${short(rulesGreen.tip)} -> ${short(tip)}) only ${rulesGreen.scope}, where the rules tests do not read`);
        // Once a day (STUDIO_ENGINE_FULL_LAND_HOURS) a land run is told nothing that lets it skip its own tests (no STUDIO_RULES_GREEN, no Edit Mode
        // plan, STUDIO_LAND_FULL=1): the shortcuts rest on tests run outside the editor, and this run would see a difference between the runtimes.
        // 2.86: only ever a run of the target alone (opts.full: its why), never a batch's run or a step of a red (fullWhy above).
        // 2.85 (B-137): the daily full run is said wherever a person looks: the train's "now" line, train status, an event at its start.
        const fl0 = fullWhy ? readJson(fullLandFile(root, engine)) || {} : {};
        const fullMin = fullWhy ? Number(fl0.partMin?.[partKey(opts.part)] ?? (opts.part ? null : fl0.minutes)) || null : null;
        const runText = fullWhy ? `${what}, the daily full run${opts.part ? `, part ${opts.part}` : ''}: every test${opts.part ? ' of the part' : ''} runs, expect about ${fullMin ? `${fullMin} min` : 'the longest land run of the day'}` : what;
        update({ stage: 'land', now: `${runText}: ${group.map((l) => l.task).join(', ') || `${target} alone`}${a ? ` (try ${a + 1})` : ''}`, runs: res.runs + 1, full: fullWhy ? { why: fullWhy, minutes: fullMin, ...(opts.part ? { part: opts.part } : {}) } : null });
        log(`[unity-train] ${id}: ${what}: ${alone ? `the target alone, no branch (${ref} at ${short(tip)}; STUDIO_LAND_PROBE=1)` : `${noLand ? 'run' : 'land'} ${group.map((l) => `${l.task} (${l.branch})`).join(', ')}`} on ${target} at ${short(tip)}${ref && !alone ? ` through ${ref}` : ''}${noLand && opts.retry?.tests?.length ? `; by name: ${opts.retry.tests.length} test(s), does not land` : noLand ? '; does not land' : ''}`);
        if (fullWhy) log(`[unity-train] ${id}: a full land run (${fullWhy}): the land command is not told the rules are green and gets no Edit Mode plan`);
        if (fullWhy && a === 0 && !dryRun) ev('full_land', id, `the daily full run${opts.part ? `, part ${opts.part},` : ','} on ${target} alone with no branch (${fullWhy}), runs now: ${lanes.length ? 'at the start of the train, inside its quiet window' : 'no lane waits'}${fullMin ? `, expect about ${fullMin} min` : ', no usual time on record yet'}; every test runs; its red goes to the target's own full-run failures`, { agent: by, to: 'producer', meta: { why: fullWhy, tasks: [], alone: true, ...(opts.part ? { part: opts.part } : {}), ...(fullMin ? { minutes: fullMin } : {}) } });
        // The Play Mode focus (engines.<x>.play.focus): a hint the land script may use. Never on a full land run; a retry of a red play stage
        // gets the selection of the run it repeats.
        const play = fullWhy ? { mode: 'full', filter: '', why: fullWhy } : nameRun && redSt.length && !namedPlay ? { mode: 'skip', filter: '', why: `a by-name run of the ${redSt.join(' and ') || 'red'} stage's tests` } : opts.play || (alone ? { mode: 'full', filter: '', why: 'the target alone' } : playSelection({ changed: batchPaths(), cfg: s.cfg, full: Boolean(playHold), fullWhy: playHold, fixtures: playFixtures(root, engine, (({ n, slip } = {}) => ({ speed: n, slip }))(speedOf(root, engine, env) || {})) }));
        for (const b of play.ignoreBad || []) log(`[unity-train] ${id}: play.focus.ignore pattern ${JSON.stringify(b).slice(0, 120)} is not a valid regex; skipped`);
        if (play.refused) log(`[unity-train] ${id}: play focus: ${play.why}; the play stage runs in full`);
        else if (play.mode === 'focus') log(`[unity-train] ${id}: play focus: ${play.why} (${play.filter})`);
        else if (play.mode === 'skip') log(`[unity-train] ${id}: play stage skipped: ${play.why}`);
        // 2.85: a full play stage says why, naming the paths no play.focus.map entry takes.
        else if (play.unmatched?.length) { log(`[unity-train] ${id}: play stage in full: ${play.why}`); res.playUnmatched = play.unmatched; if (!dryRun) noteUnmatched(root, engine, { train: id, paths: play.unmatchedAll }); }
        if (play.mode === 'focus' && play.unmatchedAll?.length && !dryRun) noteUnmatched(root, engine, { train: id, paths: play.unmatchedAll, mode: 'smoke' });
        const playEnv = playEnvOf(play, engine, qNames());
        const landEnv = { ...env, STUDIO_GATE_PRIORITY: 'landing', ...(fullWhy ? { STUDIO_LAND_FULL: '1', ...(opts.part ? { STUDIO_LAND_PART: opts.part } : {}) } : checked ? { STUDIO_RULES_GREEN: '1', STUDIO_RULES_MODE: kept0 ? 'full' : greenUsed ? rulesGreen.mode : again.mode } : {}), ...playEnv };
        if (play.mode !== 'focus') { delete landEnv.STUDIO_PLAY_FILTER; delete landEnv.STUDIO_UNITY_PLAYMODE_ARGS; }
        // Two-phase landing (off by default): a landing run is told STUDIO_LAND_ONLY=pre-land and its Play Mode stage by twoPhase.preLandPlay.
        const preLand = !noLand && !fullWhy && twoPhaseOf(s.cfg).on ? preLandEnv(twoPhaseOf(s.cfg), twoPhaseState(root, engine)) : null;
        if (preLand) { for (const k of preLand.del) delete landEnv[k]; if (preLand.set.STUDIO_PLAY_MODE) landEnv.STUDIO_PLAY_MODE = preLand.set.STUDIO_PLAY_MODE; if (preLand.note && a === 0) log(`[unity-train] ${id}: ${preLand.note}`); }
        // What the harness tells a land script is its own: nothing of these comes from the train's environment.
        for (const k of ['STUDIO_LAND_ONLY', 'STUDIO_LAND_RETRY', 'STUDIO_LAND_RETRY_STAGE', 'STUDIO_LAND_RETRY_TESTS', 'STUDIO_LAND_RETRY_TESTS_EDIT', 'STUDIO_LAND_RETRY_TESTS_PLAY', 'STUDIO_LAND_PROBE', 'STUDIO_LAND_KNOWN_RED', 'STUDIO_LAND_VERIFIED', 'STUDIO_EDITOR_SERVICE', 'STUDIO_EDITOR_SERVICE_CLI', ...(opts.part ? [] : ['STUDIO_LAND_PART'])]) delete landEnv[k];
        // 2.86: the target alone lands nothing (a probe or the full run).
        if (noLand) landEnv.STUDIO_LAND_PROBE = '1';
        if (preLand) landEnv.STUDIO_LAND_ONLY = preLand.set.STUDIO_LAND_ONLY;
        // Names from the Edit or Play Mode stage only: the rules tests need no run in a run that lands nothing.
        if (nameRun && testStages) Object.assign(landEnv, { STUDIO_RULES_GREEN: '1', STUDIO_RULES_MODE: 'full' });
        // 2.86 (engines.<x>.knownRedHours, off by default): listed flaky tests a probe found red on the target alone are named to the
        // land script, which may leave them out of its verdict. Never on the target alone; each use is an event naming the probe.
        if (!noLand && a === 0) {
          const kr = knownRedOf(root, engine, s.cfg, Date.now(), env);
          const isF = flakyMatcher(s.cfg.flakyTests);
          if (kr.kept && (opts.knownRed || kr.kept).some((n) => isF(n) && kr.kept.includes(n))) fullRedKeptSay(engine, kr.keptBy, `the land run of ${group.map((l) => l.task).join(', ')} is not told they are known red (STUDIO_LAND_KNOWN_RED)`, id);
          const names = (opts.knownRed || kr.names).filter((n) => isF(n) && kr.names.includes(n));
          if (names.length) {
            knownRedUsed = names;
            const pr = kr.probes.filter((p) => names.includes(p.test));
            ev('known_red', id, `${what}: the land script is told ${names.length} test(s) are red on ${target} alone (STUDIO_LAND_KNOWN_RED, engines.${engine}.knownRedHours): ${names.slice(0, 3).join(', ')}; proved by the probe of train ${pr[0]?.train || '?'} at ${String(pr[0]?.at || '').slice(0, 16)}`, { agent: by, to: 'producer', status: 'warn', meta: { tests: names.slice(0, 10), probes: pr.slice(0, 10), lanes: group.map((l) => l.task) } });
          }
        }
        if (!noLand && knownRedUsed) landEnv.STUDIO_LAND_KNOWN_RED = knownRedUsed.join(';');
        for (const k of ['STUDIO_QUARANTINE', 'STUDIO_QUARANTINE_FILE']) delete landEnv[k];
        Object.assign(landEnv, quarantineEnv(root, engine, qNames(), Boolean(landEnv.STUDIO_UNITY_PLAYMODE_ARGS || opts.retry?.tests?.length)));
        // The warm editor (engines.<x>.warm, harness/editor-service.mjs): offered to the land script, never required. Not healthy after one restart:
        // the variables stay unset (the cold path) and engine.warm.fallback says why.
        if (s.cfg.warm && !dryRun) { try { Object.assign(landEnv, await (await import('./editor-service.mjs')).warmLandEnv({ root, engine, cfg: s.cfg, env, log })); } catch { /* the cold path */ } }
        // 3.10 (l): the very tree a land run ahead on gate 2 passed: the land script is told so and may land it without its tests.
        if (a === 0 && !noLand && !fullWhy && !opts.retry && group.length && !dryRun && landAheadAsked(s.cfg)) {
          const c = merged ? null : chainOnTarget(repo, tip, group, id, engine, { union });
          const nHead = merged || (c.error || c.conflictTarget.length || c.deferred.length ? null : c.head);
          verified = nHead ? await landAheadFor(root, engine, { train: id, repo, head: nHead, told: landEnv, cfg: s.cfg, log: laSay }) : null;
          if (verified) { ref = ref || `${UNITY_REF_PREFIX}${id}`; if (git(repo, 'update-ref', `refs/heads/${ref}`, nHead).status !== 0) verified = null; else arg = s.many ? { branches: [ref] } : { branch: ref }; }
        }
        if (verified) landEnv.STUDIO_LAND_VERIFIED = verified.tree;
        const rt = opts.retry || null;
        if (rt) {
          landEnv.STUDIO_LAND_RETRY = '1';
          if (rt.stage) landEnv.STUDIO_LAND_RETRY_STAGE = rt.stage;
          if (rt.tests?.length) {
            landEnv.STUDIO_LAND_RETRY_TESTS = rt.tests.join(';');
            // 2.99 (a): the names per stage; names from two red stages go to both (the result does not say which failed where).
            if (redSt.some((x) => x.startsWith('edit'))) landEnv.STUDIO_LAND_RETRY_TESTS_EDIT = rt.tests.join(';');
            if (namedPlay) landEnv.STUDIO_LAND_RETRY_TESTS_PLAY = rt.tests.join(';');
            // Only for a red play stage: a filter of other tests would make the Play Mode stage run none of its own.
            if (engine === 'unity' && String(rt.stage || '').toLowerCase() === 'play') landEnv.STUDIO_UNITY_PLAYMODE_ARGS = unityFilterArg(rt.tests, qNames());
          }
        }
        const land = deps.land || runUnityGate;
        const label = `${engine} train ${id} (${group.map((l) => l.task).join(', ')})`;
        const gkey = group.map((l) => l.task).join(',');
        // Compile first. A red compile is handled as a red land run (its compile errors name the lane); a land script that lands anyway, or
        // answers with an error or not-run code, does not honour STUDIO_LAND_ONLY.
        let decided = null;
        let stagesBefore = [];
        // The pre-land gate's first stage (two-phase.mjs preLandStep): the playthrough of the batch as it would land, about two
        // minutes, before any long stage. A lane it convicts is handed back now and the round starts again with the lanes left.
        if (!noLand && !rt && !verified && !fullWhy && a === 0 && !dryRun && !playedGroups.has(gkey) && preLandStep({ cfg: s.cfg, done: [], lanes: group.map((l) => l.task) }).stage === 'playthrough') {
          const pt = await playGate(group, tip, { merged });
          if (pt.dropped) return { status: 'rules-dropped', ok: false, why: pt.why, failures: [] };
          if (pt.stage) stagesBefore = [pt.stage];
          playedGroups.add(gkey);
        }
        // 3.1: a group whose tree on this tip compiled green with the same land command before (any train) is not compiled again.
        const cfKey = `land:${s.cfg.land}`;
        const cfTree = compileOn && queueCompileOn(s.cfg) && !alone && !rt && !verified ? (() => { const c = merged ? { head: merged } : chainOnTarget(repo, tip, group, id, engine, { union }); return c.head ? out(git(repo, 'rev-parse', `${c.head}^{tree}`)) : ''; })() : '';
        const cfGreen = cfTree && !compiledGroups.has(gkey) ? compiledGreen(root, engine, { tree: cfTree, command: cfKey }) : null;
        if (cfGreen) { compiledGroups.add(gkey); ev('compile', id, `compile check of ${gkey}: not run: the same tree on ${target} at ${short(tip)} compiled green with the land command (${cfGreen.by || '?'}, ${String(cfGreen.at).slice(0, 16)})`, { agent: by, status: 'ok', meta: { status: 'reused', tree: cfTree, lanes: group.map((l) => l.task) } }); log(`[unity-train] ${id}: compile check of ${gkey} not run: ${cfTree.slice(0, 10)} compiled green before (${cfGreen.by || '?'})`); }
        if (compileOn && !compileOff && !rt && !verified && !alone && !compiledGroups.has(gkey) && !(group.length === 1 && compiledLanes.has(group[0].task))) {
          update({ stage: 'compile', now: `compile check: ${group.map((l) => l.task).join(', ')}${fullWhy ? ' (the daily full land run comes after it)' : ''}` });
          log(`[unity-train] ${id}: compile check (STUDIO_LAND_ONLY=compile) of ${group.map((l) => l.task).join(', ')}, up to ${compileMin} min`);
          const c0 = Date.now();
          // 2.85 (B-137): the compile check carries only what a compile needs: no full-run, rules, retry or Play Mode filter variables.
          // STUDIO_PLAY_MODE stays (2.84's qa/selftest-284t.mjs pins it on the compile run).
          const compileEnv = { ...landEnv, STUDIO_LAND_ONLY: 'compile' };
          for (const k of Object.keys(compileEnv)) if (/^STUDIO_(LAND_(FULL|RETRY.*)|RULES_(GREEN|MODE)|PLAY_FILTER|UNITY_(PLAYMODE|EDITMODE)_ARGS)$/.test(k)) delete compileEnv[k];
          const rc = await land({ engine, ...arg, task: gkey, label: `${label} compile`, env: compileEnv, log, only: 'compile', timeoutMin: compileMin });
          const secs = Math.round((Date.now() - c0) / 1000);
          spent.compile += Date.now() - c0;
          res.compileRuns += 1;
          const notHonoured = (why) => {
            compileOff = true;
            const m = `the land command does not honour STUDIO_LAND_ONLY=compile (${why}): this train no longer asks it to compile first`;
            log(`[unity-train] ${id}: ${m}`);
            ev('compile', id, m, { agent: by, to: 'producer', status: 'warn', meta: { status: 'ignored', seconds: secs, why: String(why).slice(0, 300) } });
          };
          const nowTip = headOf(repo, target);
          if (rc.status === 'pass' && nowTip !== tip && group.every((l) => isAncestor(repo, l.head, nowTip))) {
            notHonoured('it landed the branches');
            decided = { ...rc, stages: [{ name: 'compile', status: 'pass', seconds: secs }, ...(rc.stages || [])].slice(0, 12) };
            res.runs += 1;
          } else if (rc.status === 'pass') {
            compiledGroups.add(gkey); for (const l of group) compiledLanes.add(l.task);
            if (cfTree) noteCompiled(root, engine, { tree: cfTree, command: cfKey, status: 'pass', tasks: group.map((l) => l.task), target: tip, by: `train ${id}` });
            stagesBefore = [...stagesBefore, { name: 'compile', status: 'pass', seconds: secs }];
            ev('compile', id, `compile check of ${gkey}: passed in ${secs} s; the land run starts now${fullWhy ? ' (the daily full run)' : ''}`, { agent: by, status: 'ok', meta: { status: 'pass', seconds: secs, lanes: group.map((l) => l.task), ...(fullWhy ? { full: true } : {}) } });
            update({ stage: 'land', now: `compile check passed in ${secs} s; ${runText} starts now: ${group.map((l) => l.task).join(', ')}` });
          } else if (rc.status === 'red' || rc.status === 'conflict') {
            decided = { ...rc, compileOnly: true, stages: [{ name: 'compile', status: 'fail', seconds: secs }] };
            ev('compile', id, `compile check of ${gkey}: ${rc.status} (${secs} s)${rc.errorFiles?.length ? `: ${rc.errorFiles.slice(0, 3).join(', ')}` : ''}`, { agent: by, status: 'blocked', meta: { status: rc.status, seconds: secs, lanes: group.map((l) => l.task), files: (rc.errorFiles || []).slice(0, 10), failures: (rc.failures || []).slice(0, 10) } });
          } else if (rc.status === 'killed') decided = rc;
          else if (rc.status === 'refused' || (rc.status === 'not-run' && rc.infra)) log(`[unity-train] ${id}: the compile check ${rc.status === 'refused' ? 'was refused' : 'did not run'} (${rc.why}); the land run goes on without it`);
          else notHonoured(`${rc.status}: ${String(rc.why || '').split('\n')[0]}`);
        }
        if (decided) r = decided;
        else {
          // 2.94: the next batch's rules check beside this land run (rules.ahead), once per train, only for the checked batch.
          // 2.97: with rules.ahead on, every land run says whether it started and why not (rcfg is null on a dry run).
          if (rcfg?.ahead && !opts.quiet) { if (aheadTried) aheadNot('it was already tried in this train', false); else if (!greenUsed) aheadNot(`the rules green was not used: ${kept0 && rulesGreen ? 'a kept full pass told this land run instead' : lost}`); else { aheadTried = true; ahead = aheadBegin(group, label); } }
          if (!laTried && !verified && !noLand && !fullWhy && !rt && landAheadAsked(s.cfg) && group.length === set.length && group.every((l) => set.some((x) => x.task === l.task))) la = await laBegin(group, label, merged, tip);
          const l0 = Date.now();
          const eo = !noLand && !fullWhy && group.length ? earlyOf(s.cfg.play, env) : null;
          const em = eo ? { lanes: group.map((l) => ({ task: l.task, agent: l.agent, head: l.head })), repo, tip, stop: !rt?.tests?.length && earlyStops < eo.perTrain, skip: [...qNames(), ...readFullBaseline(root, engine).failing] } : {};
          // 3.42 (f) STUDIO_DEV_SPEED: the main checkout's stored speed, for the batch's complete run only (never a repeat, a step or a verified tree).
          const spd = !noLand && !fullWhy && !rt && !verified && group.length && group.length === set.length && group.every((l) => set.some((x) => x.task === l.task)) ? speedOf(root, engine, env) : null;
          r = await land({ engine, ...arg, task: gkey, label, env: landEnv, log, landMeta: { train: id, hints: { ...recycleEnv(), ...lockstepHint(), lanes: group.map((l) => l.task) }, round: res.rounds || null, mode: fullWhy ? 'full' : nameRun ? 'by-name' : alone ? 'target' : 'batch', tests: (() => { const sk = [...(landEnv.STUDIO_RULES_GREEN === '1' ? ['rules'] : []), ...(play.mode === 'skip' ? ['play'] : [])]; return sk.length ? `skipped:${sk.join(',')}` : 'all'; })(), ...em, ...(spd ? { speed: spd } : {}) }, ...(fullWhy && opts.timeoutMin ? { timeoutMin: opts.timeoutMin } : nameRun ? { timeoutMin: nameMin } : {}), ...(stagesBefore.length ? { stagesBefore } : {}), ...(ahead || la ? { onOom: () => aheadSettle(null, 'the land run died out of memory; it is ended before the land run is tried once more, and not started again in this train') } : {}) });
          res.runs += 1;
          landRuns += 1;
          // 3.41 (a): a run ended at its first failure is never a complete run: no quarantine verdict, no tested tree, no green.
          if (r.early) { earlyStops += 1; earlyNote = `; a land run of this train was ended at its first failure (${r.early.test}, STUDIO_EARLY_RED): other failures may exist, and nothing lands before a complete green run`; }
          else noteAck(root, engine, r, Boolean(landEnv.STUDIO_QUARANTINE));
          // The run says how long it waited (waitMs); else the wall time not in its own ms.
          const wall = Date.now() - l0;
          spent.wait += Math.max(0, Number(r.waitMs ?? (wall - (r.ms ?? wall))));
          spent.land += Math.max(0, Number(r.ms ?? wall) - Number(r.waitMs ?? 0));
          if (fullWhy) res.fullLand = (res.fullLand || 0) + 1;
        }
        // 2.85: never the previous stage while the next runs: the run ended, the train decides what comes next.
        update({ stage: 'deciding', closeDetail: (r.stages || []).filter((x) => x?.name && Number(x.seconds) > 0).map((x) => `${x.name} ${minText(x.seconds)}`).join(', '), now: `${runText} of ${group.map((l) => l.task).join(', ')} ended ${r.status}; deciding what runs next`, full: null });
        r = { ...r, play, ...(fullWhy ? { full: true } : {}), ...(playMapFillOn(env) && !noLand ? { playPaths: (batchPaths() || []).slice(0, 200) } : {}) }; if (!dryRun && !opts.retry?.tests?.length) notePlayRun(root, engine, r);
        res.playMode = play.mode;
        res.playFilter = play.filter;
        if (play.mode === 'skip') res.playSkipped = (res.playSkipped || 0) + 1;
        // The Play Mode times of a land run whose play stage passed (engines.<x>.play.times); a retry of a red stage ran only some tests.
        else if (!dryRun && !opts.retry && (r.stages || []).some((x) => /play/i.test(x?.name) && /^pass/i.test(x?.status || ''))) recordPlayTimes(root, engine, { dir: s.folder, since: Date.now() - Number(r.ms || 0), ...(r.speed?.honoured ? { speed: r.speed.asked } : {}) });
        // A person cancelled this train (the cancel file names it): nobody is blamed, nothing is retried.
        if (r.status !== 'pass') {
          const cx = cancelledTrain(root, engine, id);
          if (cx) { r = { ...r, status: 'cancelled', why: `the train was cancelled${cx.by ? ` by ${cx.by}` : ''}${cx.why ? ` (${cx.why})` : ''}; the land command ended ${r.status}: ${r.why}` }; break; }
        }
        // Killed from outside (a reboot): tried once more in this train; a second kill ends it.
        if (r.status === 'killed') {
          if (killedRetried) break;
          killedRetried = true;
          log(`[unity-train] ${id}: the land command was killed from outside (${r.why}); nobody is blamed; trying it once more in ${Math.round(killedWaitMs / 1000)} s`);
          ev('killed_retry', id, `the land of ${gkey} was killed from outside (${String(r.why || '').slice(0, 160)}): one more run in ${Math.round(killedWaitMs / 1000)} s; nobody is blamed`, { agent: by, to: 'producer', status: 'warn', meta: { lanes: group.map((l) => l.task), code: r.code ?? null, waitSec: Math.round(killedWaitMs / 1000) } });
          update({ stage: 'waiting', now: `waiting after a kill from outside (${String(r.why || '').slice(0, 120)})` });
          sleep(killedWaitMs);
          const cx = cancelledTrain(root, engine, id);
          if (cx) { r = { ...r, status: 'cancelled', why: `the train was cancelled${cx.by ? ` by ${cx.by}` : ''} while it waited to retry a killed land run` }; break; }
          a -= 1;
          continue;
        }
        if (r.compileOnly) break;
        // The machine's failures (land-hang.mjs: a hung run the train's own watcher ended, the graphics device, a native crash):
        // once more at once, no wait; a second one stops here, labelled infrastructure. Never a lane's red.
        const hs = hangStep({ kind: r.status === 'not-run' ? r.infra?.kind : null, retried: hungRetried });
        if (hs.step === 'retry') {
          hungRetried = true;
          log(`[unity-train] ${id}: ${hs.why} (${String(r.why || '').slice(0, 200)})`);
          ev('infra_retry', id, `the land of ${gkey} did not run (${r.infra.kind}: ${String(r.infra?.text || '').slice(0, 160)}): one more run now; nobody is blamed`, { agent: by, to: 'producer', status: 'warn', meta: { lanes: group.map((l) => l.task), kind: r.infra.kind } });
          a -= 1;
          continue;
        }
        if (hs.step === 'stop') { r = { ...r, infra: { ...r.infra, label: hs.label } }; log(`[unity-train] ${id}: ${hs.why}`); break; }
        if ((r.status !== 'refused' && r.status !== 'not-run') || a >= retries) break;
        log(`[unity-train] ${id}: the land command ${r.status === 'not-run' ? 'did not run' : 'refused'} (${r.why}); nobody is blamed; trying again in ${Math.round(retryMs / 1000)} s (${a + 1} of ${retries} retries)`);
        update({ stage: 'waiting', now: `waiting after a refusal (${r.why.slice(0, 120)})` });
        sleep(retryMs);
      }
    } finally {
      if (ref) git(repo, 'update-ref', '-d', `refs/heads/${ref}`);
    }
    // 2.86: a run that lands nothing (the target alone, a by-name step) must leave the target where it was. If it moved, the land
    // script did not honour STUDIO_LAND_PROBE: the run is an error (nobody is blamed, the train holds its lanes), and by-name steps
    // stop for this engine until a person clears .studio/train/<x>-probe.json.
    if (noLand && !dryRun) {
      const now = headOf(repo, target);
      // 2.86.1: a run of the target alone merges no branch, so a target that moved during it cannot be a landing: a land script
      // that commits its own record of every run moves it. The result stands for the tip run; one note says so. 3.20: never the check before blame.
      if (now !== tip && !group.length && !opts.check) {
        r = { ...r, movedAlone: now };
        log(`[unity-train] ${id}: ${target} moved (${short(tip)} -> ${short(now)}) during ${what}; no branch was in that run, so nothing was landed by it and its result stands for ${short(tip)}`);
        ev('target_moved_alone', id, `${target} moved (${short(tip)} -> ${short(now)}) during ${what}: no branch was in that run, so its result stands for ${short(tip)}. A land script that honours STUDIO_LAND_PROBE=1 writes nothing to the target (docs/NATIVE-ENGINE.md)`, { agent: by, to: 'producer', status: 'warn', meta: { from: tip, to: now } });
      } else if (now !== tip) {
        r = { ...r, status: 'error', ok: false, moved: now, why: `${target} moved (${short(tip)} -> ${short(now)}) during ${what}, a run that must land nothing (STUDIO_LAND_PROBE=1): the land script does not honour it` };
        revokeProbe(root, engine, { repo, from: tip, to: now, why: r.why, train: id });
        log(`[unity-train] ${id}: STOP: ${r.why}; nobody is blamed, the lanes stay queued; by-name steps are off for ${engine} until .studio/train/${engine}-probe.json is cleared`);
        ev('probe_moved_target', id, `${r.why}. Nobody is blamed; the lanes stay queued; by-name steps are off until a person clears .studio/train/${engine}-probe.json (docs/NATIVE-ENGINE.md)`, { agent: by, to: 'producer', status: 'blocked', meta: { from: tip, to: now, lanes: group.map((l) => l.task) } });
      } else if (r.probeAck) noteProbe(root, engine, { honoured: true, train: id });
      if (now === tip && opts.retry?.tests?.length) probeRan(root, engine, { r, limitMin: nameRun ? nameMin : null, cfg: s.cfg, train: id, log: (m) => log(`[unity-train] ${id}: ${m}`), env });
    }
    if (knownRedUsed) r = { ...r, knownRed: knownRedUsed };
    if (tested && !r.compileOnly && !knownRedUsed && !r.early) r = { ...r, tested };
    if (alone) r = { ...r, tipRan: tip }; // 3.40 (j): the target head a run of the target alone ran on
    if (nameRun && r.timedOut) r = { ...r, cut: nameMin };
    // 2.86: the flake record (named: the tests a retry or a probe ran by name) and the green record of runs that land nothing.
    if (!dryRun) {
      // A by-name step of a search judges branches, not the test: it is not counted.
      if (alone || !noLand) {
        noteFlakes(root, engine, { cfg: s.cfg, r, named: opts.retry?.tests || null, train: id, target: tip, probe: alone && !r.full });
        // 3.00: a known red is judged by this run's evidence, as a by-name run or a full run gives it.
        if (['pass', 'red'].includes(r.status) && !r.compileOnly) targetRedSeen(root, engine, { source: 'a land run', green: r.status === 'pass', all: Boolean(r.full), ran: opts.retry?.tests || [], red: r.failures || [], days: s.cfg.knownRedDays, ...(r.early ? { count: false } : {}) });
      }
      if (noLand && r.status === 'pass' && !r.moved && merged) { const tree = out(git(repo, 'rev-parse', `${merged}^{tree}`)); if (tree) noteGreen(root, engine, { tree, target: tip, kind, train: id }); }
    }
    if (r.status === 'pass' && noLand) return { ...r, noLand: true };
    // 3.40 (a): a by-name landing retry whose stage report shows its named stage(s) ran no test (skipped, or a total of 0)
    // proved nothing: red on the same names, nothing is closed. A target that moved anyway stops the train (the script landed).
    const asked = opts.retry?.tests?.length ? (r.stages || []).filter((x) => redSt.includes(x.name)) : [];
    if (r.status === 'pass' && !dryRun && asked.length && asked.every((x) => x.status === 'skipped' || x.total === 0)) {
      const now = headOf(repo, target);
      const why = `the by-name retry ran no test (${asked.map((x) => `${x.name} ${x.status === 'skipped' ? 'skipped' : '0 tests'}`).join(', ')}): it proves nothing`;
      r = now === tip ? { ...r, status: 'red', ok: false, failures: opts.retry.tests.slice(), why: `${why}; red, nothing landed` } : { ...r, status: 'error', ok: false, moved: now, why: `${why}, yet the land script landed it (${target} ${short(tip)} -> ${short(now)}): the script's fault, a person must look` };
      log(`[unity-train] ${id}: ${what}: ${r.why}`);
      ev('empty_retry', id, `${what}: ${r.why}`, { agent: by, to: 'producer', status: r.moved ? 'blocked' : 'warn', meta: { stages: asked, tests: opts.retry.tests.slice(0, 10), lanes: group.map((l) => l.task), ...(r.moved ? { from: tip, to: now } : {}) } });
    }
    if (r.status === 'pass') {
      const now = headOf(repo, target);
      const missing = group.filter((l) => !isAncestor(repo, l.head, now));
      if (missing.length) return { ...r, status: 'error', ok: false, why: `the land command said pass, but ${target} (now ${short(now)}) doesn't contain ${missing.map((l) => `${l.branch} at ${short(l.head)}`).join(', ')}: nothing was closed` };
      if (verified) laSay(landAheadLanded(root, engine, { used: verified, r, repo, newTip: now }));
      return { ...r, newTip: now, ...(again?.green ? { rulesHead: again.head, rulesMode: again.mode } : {}), ...(twoPhaseOf(s.cfg).on ? { landedFrom: tip } : {}) };
    }
    return r;
  };
  /**
   * The daily full run against the target's own full-run failures (.studio/train/<engine>-full-baseline.json). Green:
   * the baseline is cleared. Red with named tests: the names go to the baseline, a name the run no longer shows is
   * cleared, the director is told once per set of names (engine.full_red_on_target) and the full-run clock counts as
   * served. 2.98: whole is false for one part of several: a green part clears nothing and a red part clears no name.
   */
  const fullRunVerdict = (r, whole = true) => {
    const base = readFullBaseline(root, engine);
    const emitB = (type, status, msg, meta) => { try { emitEvent({ type, agent: by, to: 'director', status, track: `engine:${engine}`, msg: `${L} train ${id}: ${msg}`.slice(0, 600), meta: { train: id, engine, ...meta } }); } catch {} };
    const save = (failing, extra = {}) => { try { writeJson(baselineFile(root, engine), { at: new Date().toISOString(), target: headOf(repo, target), failing, source: `the full land run of ${L} train ${id}`, ...(base.told ? { told: base.told } : {}), ...extra }); } catch { /* asked again next time */ } };
    const clear = (gone) => { if (!gone.length) return; emitB('engine.full_baseline_cleared', 'ok', `the daily full run no longer fails ${gone.length} test(s) the target was red on: ${gone.slice(0, 5).join(', ')}${gone.length > 5 ? ', ...' : ''}; removed from the known-red list`, { tests: gone.slice(0, 20) }); log(`[unity-train] ${id}: full-run baseline: ${gone.length} name(s) pass again: ${gone.slice(0, 5).join(', ')}`); };
    if (r.status === 'pass') { if (!whole) return; targetRedSeen(root, engine, { source: 'the full land run', green: true, all: true, count: false, days: s.cfg.knownRedDays }); if (base.failing.length) { save([], { told: '' }); clear(base.failing); } if (fullRedLanesOn(env)) { try { const p = readJson(fullLandFile(root, engine)) || {}; delete p.landed; delete p.red; writeJson(fullLandFile(root, engine), p); } catch { /* cleared by the next green */ } } return; }
    const names = r.status === 'red' && !r.compileOnly && Array.isArray(r.failures) ? [...new Set(r.failures)] : [];
    if (!names.length) return;
    speedMiss(root, engine, { names, was: base.failing, train: id, env }); // 3.42 (f) STUDIO_DEV_SPEED
    const st = Array.isArray(r.stages) ? r.stages.map((x) => x?.name) : [];
    const red0 = firstRedStage(r);
    const ranOn = red0 && st.indexOf(red0) >= 0 && st.indexOf(red0) < st.length - 1;
    const gone = ranOn && whole ? base.failing.filter((n) => !names.includes(n)) : [];
    const kept = base.failing.filter((n) => !gone.includes(n));
    const failing = [...new Set([...kept, ...names])].sort();
    const key = failing.join('\n');
    const told = base.told === key;
    save(failing, { told: key });
    clear(gone);
    const landed = fullRedLanes(root, engine, { repo, tests: failing, env });
    if (!told) emitB('engine.full_red_on_target', 'warn', `the daily full land run, on ${target} alone with no branch, is red on ${names.length} test(s): ${names.slice(0, 5).join(', ')}${names.length > 5 ? ', ...' : ''}. They fail on the target itself; no branch is counted against them. A fix task for them is wanted.`, { tests: names.slice(0, 20), failing: failing.slice(0, 50), lanes: landed ? landed.lanes.map((x) => x.task) : [] });
    const filed = targetRedTask(root, { engine, target, source: 'full-land', tests: failing, why: `the full land run is red on ${names[0]}`, train: id, landed });
    playMapMiss(root, engine, { tests: names, stage: red0, train: id, env });
    // The full-run clock counts as served: the next full run is due after the usual hours.
    try { const prev = readJson(fullLandFile(root, engine)) || {}; writeJson(fullLandFile(root, engine), { ...prev, at: new Date().toISOString(), id, served: 'red only on the target\'s own tests', ...(landed ? { red: { tests: failing, task: filed?.task || null, at: new Date().toISOString(), train: id } } : {}) }); } catch { /* due again next time */ }
    liftBaseRed(root, engine, { tests: names, at: r.tipRan, head: headOf(repo, target), task: filed?.task, target, train: id, env });
    log(`[unity-train] ${id}: the full run of ${target} alone is red on ${names.slice(0, 5).join(', ')}: known red on the target; nobody is blamed`);
    res.fullRedOnTarget = names.slice(0, 20);
  };
  const afterJobs = [];
  const close = (group, r) => {
    for (const lane of group) {
      // 3.40 (q): a task's done-condition is checked out as the rules check is (rcfg: rules.paths makes it sparse).
      const c = deps.close ? deps.close(lane, { train: id, head: r.newTip, repo, target, checkout: { engine, cfg: rcfg || {}, make: rulesCheckout, remove: removeCheckout } }) : { ok: true };
      if (c?.ok === false) { ev('close_failed', id, `${lane.task} landed but couldn't be closed: ${c.message}`, { task: lane.task, agent: by, to: 'producer', status: 'warn' }); res.unclosed = [...(res.unclosed || []), { task: lane.task, why: c.message }]; }
      try { dequeueUnity(root, lane.task, engine); } catch {}
      if (!dryRun) editHandbacks(root, engine, (h) => { delete h[lane.task]; });
      res.landed.push(lane.task);
      live.delete(lane.task);
      // A landed lane's engine worktree is removed (kept, with the reason, when anything unlanded is in it).
      if (!dryRun && !/^(off|0|false|no)$/i.test(String(env.STUDIO_ENGINE_LANE_CLEAN || ''))) { try { const rm = removeLandedLane({ root, engine, task: lane.task, log }); if (rm && !rm.removed && rm.why && rm.dir && rm.why !== 'no such folder') log(`[unity-train] ${id}: kept ${lane.task}'s engine worktree: ${rm.why}`); } catch (e) { log(`[unity-train] ${id}: could not clean ${lane.task}'s engine worktree: ${e.message}`); } }
    }
    liveNow();
    // 2.93: the landed tree's rules answer (rules.landGate's pass, or the checked full green landed unchanged) for the next train.
    if (!dryRun && rcfg) {
      const gk = group.map((l) => l.task).join(',');
      try { const how = rulesLanded({ root, engine, repo, cfg: rcfg, tip: r.newTip, head: r.rulesHead || (rulesGreen?.tasks === gk ? rulesGreen.head : null), mode: r.rulesMode || rulesGreen?.mode, stages: r.stages, from: fromAll }); if (how) log(`[unity-train] ${id}: ${how === 'gate' ? `the land run's ${rcfg.landGate} gate passed: kept as a full rules pass of ${short(r.newTip)}` : `the checked full rules pass landed unchanged: it is the full pass of ${short(r.newTip)}`}`); } catch { /* the next train asks again */ }
    }
    // Old gate builds are pruned (engines.<x>.builds; absent: nothing is touched).
    if (!dryRun) { try { const bc = buildsConfig(engine, { root, env }); if (bc) { const pb = pruneBuilds({ ...bc, root, log }); if (pb?.removed?.length) log(`[unity-train] ${id}: pruned ${pb.removed.length} old build(s) in ${String(bc.dir).split(path.sep).join('/')}; kept ${pb.kept.length}`); } } catch (e) { log(`[unity-train] ${id}: could not prune old builds: ${e.message}`); } }
    const pt = partOf.get(group[0]?.task);
    if (!dryRun && fullRedLanesOn(env)) { try { const f = fullLandFile(root, engine); const p = readJson(f) || {}; writeJson(f, { ...p, landed: [...(p.landed || []), ...group.map((l) => ({ task: l.task, agent: l.agent || null, head: r.newTip, lane: l.head, from: tip0, at: new Date().toISOString() }))].slice(-50) }); } catch { /* a record only */ } }
    ev('landed', id, `${target} moved to ${short(r.newTip)} on one land run${pt ? `, ${pt}` : ''}: ${group.map((l) => l.task).join(', ')}`, { agent: by, status: 'ok', meta: { head: r.newTip, lanes: group.map((l) => l.task), ...(pt ? { part: pt } : {}), ...(playMapFillOn(env) ? { playMode: r.play?.mode || null, playFilter: r.play?.filter || '', paths: r.playPaths || [] } : {}) } });
    // Two-phase landing: a landing whose script deferred a stage waits for its post-land check (recordLanding never throws).
    if (!dryRun && r.landedFrom && twoPhaseOf(s.cfg).on) recordLanding({ root, engine, repo, train: id, from: r.landedFrom, to: r.newTip, lanes: group, text: (() => { try { return fs.readFileSync(path.join(root, r.log || ''), 'utf8'); } catch { return ''; } })(), report: readJson(path.join(root, '.studio', 'gates', `${engine}-land-stages.json`)), play: r.play || null, log: (m) => log(`[unity-train] ${id}: ${m}`) });
    // 3.00 (g): pictures after the landing (engines.<x>.afterLand); detached, never waited for, never throws into the train.
    if (!dryRun) afterJobs.push(import('./after-land.mjs').then((m) => m.afterLandStart({ root, engine, train: id, tasks: group.map((l) => l.task), from: tip0, to: r.newTip, repo, env })).catch(() => {}));
    // 3.10 (q): studio commands after the landing (engines.<x>.onLanded); detached, never throws into the train.
    if (!dryRun) afterJobs.push(import('./land-hooks.mjs').then((m) => m.onLandedStart({ root, engine, train: id, tasks: group.map((l) => l.task), from: tip0, to: r.newTip, env })).catch(() => {}));
  };
  /** Refused or error: nobody is blamed, every branch left waits (stays queued). */
  let held = null;
  const hold = (group, r) => {
    held = r.status;
    if (r.status === 'refused') res.refused = { at: new Date().toISOString(), why: r.why };
    // An infrastructure abort: not run, not red; the branches wait for the next train.
    if (r.status === 'not-run') res.notRun = { at: new Date().toISOString(), why: r.why, kind: r.infra?.kind || null, ...(r.infra?.label ? { label: r.infra.label } : {}) };
    res.ok = false;
    // Killed twice from outside, or cancelled by a person: nobody is blamed, the branches stay queued.
    if (r.status === 'killed') res.killed = { at: new Date().toISOString(), why: r.why };
    if (r.status === 'cancelled') res.cancelled = { at: new Date().toISOString(), why: r.why };
    for (const l of group) defer(l, r.status === 'refused' ? `the land command refused (${r.why}); not a failure of the work: the next ${L} train tries again` : r.status === 'not-run' ? `${r.why.startsWith('not run') ? r.why : `not run: ${r.why}`}; the next ${L} train tries again` : r.status === 'killed' ? `the land command was killed from outside twice (${r.why}); nobody is blamed: the next ${L} train tries again` : r.status === 'cancelled' ? `${r.why}; it stays queued` : `the land command failed to run (${r.why}); nobody is blamed: fix it, then run npm run task -- train --engine ${engine}`);
    if (r.status === 'cancelled') { if (claimCancelEvent(root, engine, id)) ev('cancelled', id, `${r.why.split('\n')[0]}; ${group.map((l) => l.task).join(', ')} stay queued, nobody is handed back`, { agent: by, to: 'producer', status: 'warn', meta: { status: r.status, actor: cancelledTrain(root, engine, id)?.by || null, onBehalfOf: cancelledTrain(root, engine, id)?.onBehalfOf || null } }); return; }
    ev(r.status === 'refused' ? 'refused' : r.status === 'not-run' ? 'not_run' : r.status === 'killed' ? 'killed' : 'error', id, `${r.status}: ${r.why}; ${group.map((l) => l.task).join(', ')} stay queued, nobody is handed back`, { agent: by, to: 'producer', status: r.status === 'refused' || r.status === 'not-run' || r.status === 'killed' ? 'warn' : 'blocked', meta: { status: r.status, log: r.log, ...(r.infra ? { infra: r.infra.kind } : {}) } });
  };
  const blame = (r) => `${r.compileOnly ? `the compile check (the land command with STUDIO_LAND_ONLY=compile) is ${r.status}` : r.status === 'conflict' ? 'the land command found a merge conflict' : 'the land command is red'}: ${r.why}${r.tail ? `\n${r.tail.split('\n').map((x) => `  ${x}`).join('\n')}` : ''}\nIts log: ${r.log || '.studio/gates/out/unity.log'}.`;

  /**
   * 2.86: the evidence for a red round (what 2.85 did inline): the failing tests less the target's own full-run failures, tied to
   * lanes by the compiler's files or the evidence rules. null when there is none to go by; else { suspect, tied, untied, sp }.
   * The plan is said in the log and in task.train.<x>.blame.
   */
  const tiesFor = async (left, r) => {
    const baseNames = new Set(readFullBaseline(root, engine).failing);
    const namedAll = Array.isArray(r.failures) ? r.failures : [];
    const namedTests = namedAll.filter((n) => !baseNames.has(n));
    if (namedTests.length < namedAll.length) log(`[unity-train] ${id}: ${namedAll.length - namedTests.length} failing test(s) are known red on the target in the full run and are not counted against anyone: ${namedAll.filter((n) => baseNames.has(n)).slice(0, 5).join(', ')}`);
    const namedFiles = Array.isArray(r.errorFiles) ? r.errorFiles : [];
    if (!(r.status === 'red' && left.length > 1 && (namedTests.length || namedFiles.length) && !/^(off|0|false|no)$/i.test(String(env.STUDIO_ENGINE_BLAME_EVIDENCE || '')))) return null;
    let sp = null; let what = ''; let rule = '';
    let apart = null;
    const redStage = firstRedStage(r);
    try {
      const tipNow = headOf(repo, target);
      // 2.92: each file the compiler names is changed by exactly one lane (two that clash in a file: the search), not all: they go back now.
      const cf = namedFiles.length ? suspectsByFiles({ repo, tip: tipNow, lanes: left, files: namedFiles }) : [];
      const all = namedFiles.slice(0, 20).map((f) => String(f).replace(/\\/g, '/').replace(/^\.\//, '')).filter((f) => f.includes('.'));
      if (cf.length && cf.length < left.length && all.every((f) => cf.filter((h) => h.cover.includes(f)).length === 1)) {
        const lanesC = cf.map((h) => h.lane.task);
        const planText = `every file the compiler names (${all.slice(0, 3).join(', ')}) is changed by ${lanesC.join(', ')} and no other branch: ${lanesC.length === 1 ? 'it goes' : 'they go'} back now and ${left.filter((l) => !lanesC.includes(l.task)).map((l) => l.task).join(', ')} run again, no halving search`;
        log(`[unity-train] ${id}: blame plan: ${planText}`);
        ev('blame', id, `red on a compile error${redStage ? ` in ${redStage}` : ''}: ${planText}`, { agent: by, meta: { plan: 'compile', lanes: lanesC, next: left.filter((l) => !lanesC.includes(l.task)).map((l) => l.task), files: all.slice(0, 10), stage: redStage } });
        return { suspect: null, tied: lanesC, untied: [], compile: lanesC, byLane: Object.fromEntries(cf.map((h) => [h.lane.task, h.files])) };
      }
      // 2.90: engines.<x>.blame first: the studio's own tie from a failing test to the files that explain it.
      const bl = namedTests.length ? blameList(s.cfg.blame).blame : [];
      const bs = bl.length ? blameSuspect({ repo, tip: tipNow, lanes: left, failures: namedTests, blame: bl, text: r.tail || '' }) : null;
      if (bs?.lane) { sp = { lane: bs.lane, tests: bs.tests, files: bs.files, say: bs.entry.say }; rule = 'blame'; what = `${bs.entry.touches.join(', ')}, which engines.${engine}.blame ties to ${bs.tests.slice(0, 3).join(', ')}`; }
      else if (bs?.tied && left.some((l) => !bs.tied.includes(l))) apart = { tied: bs.tied, untied: left.filter((l) => !bs.tied.includes(l)), byTest: Object.fromEntries(bs.tests.map((t) => [t, bs.tied.map((l) => l.task)])) };
      const byFile = sp || apart ? [] : namedFiles.length ? suspectsByFiles({ repo, tip: tipNow, lanes: left, files: namedFiles }) : [];
      if (sp || apart) { /* engines.<x>.blame decided */ }
      else if (byFile.length === 1) { sp = byFile[0]; rule = 'compile-files'; what = `the file(s) the compiler names (${sp.files.slice(0, 3).join(', ')})`; }
      else if (!byFile.length && namedTests.length) {
        const sus = suspectsOf({ repo, tip: tipNow, lanes: left, failures: namedTests });
        if (sus.length === 1 && sus[0].tests.length === Math.min(namedTests.length, 20)) { sp = sus[0]; rule = 'class'; what = `files naming the failing test(s) (${sp.tests.slice(0, 3).join(', ')}: ${sp.files.slice(0, 3).join(', ')})`; }
        else {
          const ns = suspectsByNamespace({ repo, tip: tipNow, lanes: left, failures: namedTests });
          if (ns.length === 1 && ns[0].tests.length === Math.min(namedTests.length, 20)) { sp = ns[0]; rule = 'namespace'; what = `test files of the failing test's namespace or class (${sp.tests.slice(0, 3).join(', ')}: ${sp.files.slice(0, 3).join(', ')})`; }
        }
        if (!sp) {
          const t = tiesOf({ repo, tip: tipNow, lanes: left, failures: namedTests });
          const tiedSet = new Set([...t.byLane.keys(), ...t.unjudged]);
          if (tiedSet.size === 1 && t.byLane.size === 1) { sp = [...t.byLane.values()][0]; rule = sp.rules.join('+'); what = `files tied to the failing test(s) by ${sp.rules.join(', ')} (${sp.tests.slice(0, 3).join(', ')}: ${sp.files.slice(0, 3).join(', ')})`; }
          else if (tiedSet.size >= 2 && left.some((l) => !tiedSet.has(l.task))) apart = { tied: left.filter((l) => tiedSet.has(l.task)), untied: left.filter((l) => !tiedSet.has(l.task)), byTest: t.byTest };
        }
      }
    } catch { sp = null; apart = null; }
    if (!sp && !apart && namedTests.length) { const rk = await (ranker ||= await import('./red-rank.mjs')).rankRed({ engine, cfg: s.cfg, repo, tip: headOf(repo, target), lanes: left, tests: namedTests, tail: r.tail || '', titleOf, root, id, log, ev: (t, i, m, x) => ev(t, i, m, { agent: by, ...x }) }); if (rk.sp) ({ sp, rule, what } = rk); } const plan = sp ? { plan: 'without', suspect: sp.lane.task, next: left.filter((l) => l.task !== sp.lane.task).map((l) => l.task), rule } : apart ? { plan: 'apart', tied: apart.tied.map((l) => l.task), next: apart.untied.map((l) => l.task) } : { plan: 'bisect', next: left.map((l) => l.task) };
    const planText = plan.plan === 'without' ? `${rule === 'ranker' ? `the red ranker names ${plan.suspect} first (no file rule tied one branch)` : `exactly one branch is tied to the failing test(s), ${plan.suspect}`}: the next land run is the batch without it (${plan.next.join(', ')}), not a halving search` : plan.plan === 'apart' ? `${plan.tied.length} branches are tied to the failing test(s) (${plan.tied.join(', ')}): the untied ones (${plan.next.join(', ')}) land first, apart from them` : `no single branch is tied to the failing test(s)${namedTests.length ? '' : ' (only a compile error)'}: the search by land runs`;
    log(`[unity-train] ${id}: blame plan: ${planText}`);
    ev('blame', id, `red${redStage ? ` in ${redStage}` : ''} on ${namedTests.slice(0, 3).join(', ') || namedFiles.slice(0, 3).join(', ')}: ${planText}`, { agent: by, meta: { ...plan, tests: namedTests.slice(0, 10), files: namedFiles.slice(0, 10), stage: redStage, ...(apart ? { byTest: Object.fromEntries(Object.entries(apart.byTest).slice(0, 10)) } : {}) } });
    if (sp) return { suspect: sp.lane.task, tied: [sp.lane.task], untied: plan.next, sp: { ...sp, what, rule, stage: redStage } };
    if (apart) return { suspect: null, tied: plan.tied, untied: plan.next };
    return null;
  };
  /** 2.99 (a): every failing test's class is declared at the suspect's head and nowhere in the tree of `group` merged on the target. */
  const ownNewTests = (group, suspect, tests = []) => {
    try {
      const c = chainOnTarget(repo, headOf(repo, target), group, id, engine, { union });
      if (!suspect || c.error || !c.head || !tests.length) return false;
      return tests.every((t) => { const cls = testParts(t).cls; return Boolean(cls) && !testFilesAt(repo, c.head, cls).length && testFilesAt(repo, suspect.head, cls).length > 0; });
    } catch { return false; }
  };
  const redEvidenceOf = (x) => { const baseNames = new Set(readFullBaseline(root, engine).failing); return { tests: (Array.isArray(x?.failures) ? x.failures : []).filter((n) => !baseNames.has(n)).slice(0, 10), files: (Array.isArray(x?.errorFiles) ? x.errorFiles : []).slice(0, 10) }; };
  /** 2.86: a round ended "waiting for the target": its lanes stay queued (marked, in place), nobody is handed back or counted. */
  const waitForTarget = (st, lanesNow, proof, probeAt = null) => {
    const tip = headOf(repo, target);
    const at = new Date().toISOString();
    // 3.20: the check of the target alone was red: the fix task (source blame), one plain line, one page with the quarantine command.
    const ck = proof === 'check' ? targetCheckSay(root, { engine, target, tests: st.tests, others: st.others || [], lanes: st.group, train: id, landed: fullRedLanes(root, engine, { repo, tests: st.tests, env }) }) : null;
    if (ck) res.targetCheck = { say: ck.line, tests: st.tests.slice(0, 20), task: ck.task };
    try { withQueue(root, (q) => { for (const e of q) if (st.group.includes(e.task)) e.waitTarget = { target: tip, tests: st.tests.slice(0, 10), train: id, at }; }, engine); } catch { /* they are tried again at the next train */ }
    res.waitTarget = { target: tip, tests: st.tests.slice(0, 20), lanes: st.group.slice() };
    for (const l of lanesNow) { live.delete(l.task); try { deps.clearRunning?.(l.task); } catch {} }
    liveNow();
    const msg = ck ? ck.line : `red on ${st.tests.slice(0, 3).join(', ')}${st.tests.length > 3 ? ', ...' : ''}, and ${proof === 'probe' ? 'a run of those tests on' : 'an earlier probe found them red on'} ${target} alone (no branch) is red too: the target is red. Nobody is handed back; ${st.group.join(', ')} stay queued and wait until ${target} moves (a fix lands)`;
    log(`[unity-train] ${id}: ${msg}`);
    ev('waiting_target', id, msg, { agent: by, to: 'producer', status: 'warn', meta: { tests: st.tests.slice(0, 10), target: tip, lanes: st.group, proof } });
    // The planner is paged once per set of tests and target tip.
    const key = `${tip}:${[...st.tests].sort().join(';')}`;
    let told = false;
    editFlakes(root, engine, (f) => { told = Boolean(f.told[key]); if (!told) f.told[key] = at; });
    // 3.40 (j): the evidence counts only at the head now: a probe's run, or (earlier) a probe recorded at this very head.
    liftBaseRed(root, engine, { tests: st.tests, at: proof === 'earlier' ? (st.tests.every((x) => targetRedAt(root, engine, tip).includes(x)) ? tip : null) : probeAt, head: tip, task: ck?.task, target, train: id, env });
    if (!told) { try { emitEvent({ type: 'engine.red_on_target', agent: by, to: 'planner', status: 'warn', track: `engine:${engine}`, msg: ck ? `${L} train ${id}: ${ck.page}`.slice(0, 1200) : `${L} train ${id}: ${target} alone (no branch) is red on ${st.tests.slice(0, 5).join(', ')}${st.tests.length > 5 ? ', ...' : ''}${((k) => (k.play ? ` (${k.play === 'by-name' ? `${k.count} test(s) by name` : `a ${k.play} Play run of ${k.count ?? 'an unknown number of'} test(s)`})` : ''))(targetKind(root, engine, st.tests[0]))} (engines.${engine}.flakyTests lists ${st.tests.length === 1 ? 'it' : 'them'}). No branch is blamed; ${st.group.length} lane(s) wait for the target to move. A fix task for ${st.tests.length === 1 ? 'this test' : 'these tests'} is wanted.`.slice(0, 600), meta: { train: id, engine, tests: st.tests.slice(0, 20), target: tip, lanes: st.group, proof, ...targetKind(root, engine, st.tests[0]) } }); } catch {} }
  };

  /**
   * 2.90: two narrowing steps by name at once, one per gate, each its own process (harness/unity-gate.mjs --gate k) with its own
   * machine:heavy admission; neither lands (STUDIO_LAND_PROBE=1). { results: [r | null] } (null: no answer, that step runs again on
   * one gate), or { moved } when the target moved under them (the land script ignored the probe: as landGroup, nobody is blamed).
   */
  const pairRun = async (steps, firstRun) => {
    const tip = headOf(repo, target);
    const refs = [];
    const stage = firstRedStage(firstRun);
    try {
      const jobs = steps.map((st, k) => {
        const c = chainOnTarget(repo, tip, st.lanes, id, engine, { union });
        if (c.error || c.conflictTarget.length || c.deferred.length) return Promise.resolve(null);
        const tests = retryNames(st.tests) || [];
        const kind = `name:${[...tests].sort().join(';')}`;
        const tree = out(git(repo, 'rev-parse', `${c.head}^{tree}`));
        const g0 = tree ? greenHas(root, engine, { tree, target: tip, kind }) : null;
        if (g0) return Promise.resolve({ status: 'pass', ok: true, reused: g0, failures: [] });
        const ref = `${UNITY_REF_PREFIX}${id}-g${k + 1}`;
        if (git(repo, 'update-ref', `refs/heads/${ref}`, c.head, '').status !== 0) { probeRan(root, engine, { r: { status: 'error', why: `could not make the ref ${ref}` }, cfg: s.cfg, train: id, env }); return Promise.resolve(null); }
        refs.push(ref);
        const e = { ...env, STUDIO_MAIN_ROOT: root, STUDIO_GATE_PRIORITY: 'landing', STUDIO_LAND_PROBE: '1', STUDIO_LAND_RETRY: '1', STUDIO_HEAVY_WAIT_MIN: String(Math.min(num(env.STUDIO_HEAVY_WAIT_MIN, 2), 2)), ...(stage ? { STUDIO_LAND_RETRY_STAGE: stage } : {}), ...(tests.length ? { STUDIO_LAND_RETRY_TESTS: tests.join(';') } : {}), ...(firstRun?.play?.mode ? { STUDIO_PLAY_MODE: firstRun.play.mode } : {}), ...quarantineEnv(root, engine, qNames(), tests.length > 0) };
        for (const x of ['STUDIO_LAND_ONLY', 'STUDIO_LAND_KNOWN_RED', 'STUDIO_LAND_FULL', 'STUDIO_LAND_PART', 'STUDIO_RULES_GREEN', 'STUDIO_RULES_MODE', 'STUDIO_HEAVY_HELD', 'STUDIO_EDITOR_SERVICE', 'STUDIO_EDITOR_SERVICE_CLI', 'STUDIO_PLAY_FILTER', 'STUDIO_UNITY_PLAYMODE_ARGS']) delete e[x];
        if (engine === 'unity' && String(stage || '').toLowerCase() === 'play' && tests.length) e.STUDIO_UNITY_PLAYMODE_ARGS = unityFilterArg(tests, qNames());
        log(`[unity-train] ${id}: gate ${k + 1}: run ${st.group.join(', ')} on ${target} at ${short(tip)} through ${ref}; by name, does not land`);
        return runGateChild({ root, engine, gate: k + 1, args: s.many ? ['--branches', ref] : ['--branch', ref], env: e }).then((r) => ({ ...r, tree, kind }));
      });
      const rs = await Promise.all(jobs);
      const now = headOf(repo, target);
      if (now !== tip) {
        const why = `${target} moved (${short(tip)} -> ${short(now)}) during two runs that must land nothing (STUDIO_LAND_PROBE=1): a land script does not honour it`;
        revokeProbe(root, engine, { repo, from: tip, to: now, why, train: id });
        ev('probe_moved_target', id, `${why}. Nobody is blamed; the lanes stay queued; by-name steps and the second gate are off until a person clears .studio/train/${engine}-probe.json (docs/NATIVE-ENGINE.md)`, { agent: by, to: 'producer', status: 'blocked', meta: { from: tip, to: now } });
        return { moved: now, why };
      }
      return { results: rs.map((r) => {
        if (r) probeRan(root, engine, { r, cfg: s.cfg, train: id, log: (m) => log(`[unity-train] ${id}: ${m}`), env });
        if (!r || !['pass', 'red'].includes(r.status)) { if (r) log(`[unity-train] ${id}: gate ${r.gate || '?'} gave no answer (${r.status}: ${String(r.why || '').split('\n')[0]}); that step runs again on one gate`); return null; }
        if (r.status === 'pass' && !r.reused && r.tree) noteGreen(root, engine, { tree: r.tree, target: tip, kind: r.kind, train: id });
        if (r.probeAck) noteProbe(root, engine, { honoured: true, train: id });
        return r;
      }) };
    } finally { for (const ref of refs) git(repo, 'update-ref', '-d', `refs/heads/${ref}`); }
  };
  // 2.90: whether this train may use the second gate (said once in the log when it is on and not used).
  const par = parallelNow(root, engine, s.cfg, env);
  if (par.state.on && !par.ok) log(`[unity-train] ${id}: two land runs at once are on, not used: ${par.why}`);
  res.rounds = 0;
  // 2.91: the periodic full runs on the target alone, the full rules run first (it is shorter), then the full land run. when:
  // 'idle' (no lane: the due ones) or 'end' (after the batch's rounds: the overdue ones). true when the train was cancelled.
  const fullsOnTarget = async (when) => {
    fresh('the full run');
    const tipN = headOf(repo, target);
    const ow = when === 'idle' ? (rulesFirst ? owed0 : { why: '' }) : rcfg ? fullRulesOwed(root, engine, rcfg, { repo, tip: tipN, from: fromAll }) : { why: '' };
    if (ow.why && (when === 'idle' || ow.overdue)) {
      const say = when === 'idle' ? 'runs now: no lane waits' : 'runs now: the end of the train, after the batch\'s rounds';
      update({ stage: 'full rules run', now: `the full rules run on ${target} alone (${ow.why})` });
      log(`[unity-train] ${id}: the full rules run on ${target} alone at ${short(tipN)} (${ow.why}); it ${say}`);
      const fr = (deps.fullRulesRun || fullRulesRun)({ engine, repo, tip: tipN, cfg: rcfg, from: fromAll, root, id, env, log });
      res.fullRules = { status: fr.status, ...(fr.notFull ? { notFull: true } : {}), why: ow.why, overdue: Boolean(ow.overdue), when, tip: tipN, ...(fr.cached ? { cached: true } : {}) };
      const ok = fr.status === 'pass';
      const m = ok && fr.notFull ? `the rules shards on ${target} alone at ${short(tipN)} passed (${ow.why}; it ${say}), but rules.shards has no rest, so a test no shard filter matches did not run: this is not the full run and it stays owed. Set rules.shards.rest`
        : ok ? `the full rules run on ${target} alone at ${short(tipN)} passed${fr.cached ? ' (a kept result of this tree)' : ''} (${ow.why}; it ${say}): the next one is owed in ${ow.hours} h`
        : `the full rules run on ${target} alone at ${short(tipN)} ${fr.timedOut ? 'timed out' : `is ${fr.status}`} (${String(fr.why || '').split('\n')[0]}${fr.failures?.length ? `: ${fr.failures.slice(0, 3).join(', ')}` : ''}): no lane is blamed; it is not run again until ${target} changes under what the rules tests read${fr.timedOut && !fr.timeoutSet ? ' or the doubled timeout applies' : ''}. A fix task is wanted`;
      log(`[unity-train] ${id}: ${m}`);
      ev('rules_full', id, m, { agent: by, to: 'producer', status: ok && !fr.notFull ? 'ok' : 'warn', meta: { status: fr.status, ...(fr.notFull ? { notFull: true } : {}), why: ow.why, overdue: Boolean(ow.overdue), when, tip: tipN, ...(fr.failures?.length ? { failures: fr.failures.slice(0, 10) } : {}), ...(fr.timedOut ? { timeout: true } : {}) } });
      if (cancelledTrain(root, engine, id)) return true;
    }
    if (when !== 'idle' || !fullFirst) return false;
    // 2.98: the parts still missing on the target's tree, each its own land run. A try with no
    // result ends the run and backs off (fullPartDone); a red part ends it as a red full run does.
    const fc = fullLandCfg(s.cfg);
    const treeOf = (sha) => out(git(repo, 'rev-parse', `${sha}^{tree}`)) || null;
    let tree = treeOf(headOf(repo, target));
    const todo = fullLandTodo(root, engine, s.cfg, tree);
    for (const part of todo) {
      update({ stage: 'land', now: `the daily full run on the target alone${part ? `, part ${part}` : ''}` });
      const t0f = Date.now();
      const fr = await landGroup([], `${target} alone`, { full: fullDue.why, part, timeoutMin: fc.timeoutMin });
      const minutes = Math.max(1, Math.round((Date.now() - t0f) / 60000));
      const after = fr.movedAlone ? treeOf(fr.movedAlone) : null;
      const names = fr.status === 'red' && Array.isArray(fr.failures) ? fr.failures.length : 0;
      const done = fullPartDone(root, engine, s.cfg, { part, tree, after, status: fr.status, timedOut: Boolean(fr.timedOut), names, minutes, train: id });
      fullRunVerdict(fr, fc.parts.length === 1 || done.complete);
      if (after) tree = after;
      res.full = { status: fr.status, why: fullDue.why, overdue: fullDue.overdue, ...(part ? { part } : {}), ...(done.complete ? { complete: true } : {}) };
      res.fullParts = [...(res.fullParts || []), { part, status: fr.status, minutes }];
      if (done.complete && fc.parts.length > 1) log(`[unity-train] ${id}: the daily full run passed: every part (${fc.parts.join(', ')}) is green on ${target}'s tree ${short(tree)}`);
      if (fr.status === 'pass') continue;
      if (done.next) {
        const m = `the daily full run${part ? `, part ${part},` : ''} on ${target} alone gave no result (${fr.status}: ${String(fr.why || '').split('\n')[0]}): it counts as a try, and the next try is not before ${done.next.slice(0, 16)} UTC (engines.${engine}.fullLand.backoffHours ${fc.backoffHours} h)${fr.timedOut ? '' : '. A land script must take a branch that is the target itself and land nothing (STUDIO_LAND_PROBE=1, docs/NATIVE-ENGINE.md)'}`;
        log(`[unity-train] ${id}: ${m}`);
        ev('full_land', id, m, { agent: by, to: 'producer', status: 'warn', meta: { status: fr.status, why: fullDue.why, alone: true, ...(part ? { part } : {}), next: done.next, ...(fr.timedOut ? { timeout: true } : {}) } });
      }
      return fr.status === 'cancelled' || Boolean(cancelledTrain(root, engine, id));
    }
    return Boolean(cancelledTrain(root, engine, id));
  };

  try {
    // 2.86: one round per set of lanes; each step comes from nextStep (pure), the train runs it.
    let fullCancelled = false;
    if ((fullFirst || rulesFirst) && await fullsOnTarget('idle')) { hold(set, { status: 'cancelled', why: 'the train was cancelled during the full run' }); fullCancelled = true; }
    // The rounds still to run, in order (a round starts with a complete land run of its lanes).
    // 2.99 (a): engines.<x>.landParts (3.00: on unless false): a green batch of lanes whose Play Mode class is skip and lanes
    // that need a play run lands in two rounds, the skip lanes first (no Play Mode), then the rest on the moved target. Only when
    // part 1 keeps its green cheaply: its tree checked again (recheck) must reuse kept shards or parts, PART_RECHECK_MIN at most.
    // Without play.focus every lane needs a play run: nothing is split and nothing is said.
    const parts = await (async () => {
      if (s.cfg.landParts === false || !rulesGreen || set.length < 2) return null;
      const skip = set.filter((l) => laneClass({ repo, target, cfg: s.cfg, lane: l }) === 'skip');
      const rest = set.filter((l) => !skip.includes(l));
      if (!skip.length || !rest.length) return null;
      const no = (why) => { log(`[unity-train] ${id}: engines.${engine}.landParts: the batch lands whole: ${why}`); return null; };
      if (!treeGreen(skip, tip0)) {
        if (!(rcfg.shards || perPartOn(rcfg))) return no('the rules check is one whole command, so part 1 could not be told the rules are green without its own rules stage');
        const pl = await rulesPlan(root, { engine, branches: skip.map((l) => l.branch), env });
        if (pl.error || pl.minutes === null || pl.minutes > PART_RECHECK_MIN) return no(`part 1 (${skip.map((l) => l.task).join(', ')}) would run the rules check again for ${pl.error ? `an unknown time (${pl.message})` : pl.minutes === null ? 'an unknown time (a shard or part has no measured run)' : `about ${pl.minutes} min`}, more than ${PART_RECHECK_MIN} min`);
      }
      skip.forEach((l) => partOf.set(l.task, 'part 1 of 2 (skip lanes)'));
      rest.forEach((l) => partOf.set(l.task, 'part 2 of 2 (lanes with Play Mode)'));
      const m = `the batch lands in parts (engines.${engine}.landParts): part 1 of 2 (skip lanes, no Play Mode): ${skip.map((l) => l.task).join(', ')}; part 2 of 2 (lanes with Play Mode), on the target part 1 moved: ${rest.map((l) => l.task).join(', ')}; the Edit Mode stage runs once per part`;
      log(`[unity-train] ${id}: ${m}`);
      ev('land_parts', id, m, { agent: by, meta: { part1: skip.map((l) => l.task), part2: rest.map((l) => l.task) } });
      return [skip, rest];
    })();
    const pending = fullCancelled || !set.length ? [] : parts || [set];
    let rounds = 0;
    let again; let isFlaky; let fRetries; let krOn;
    const bisectMax = bisectCap();
    let stageRetried = false;
    let stop = false;
    const byTask = new Map(set.map((l) => [l.task, l]));
    const lanesOf = (ids) => (ids || []).map((t) => byTask.get(t)).filter(Boolean);
    const baseNames = new Set(readFullBaseline(root, engine).failing);
    // 2.99 (a): a by-name run that hit engines.<x>.byNameMin: the steps after it are complete land runs.
    let nameCut = 0;
    const gone0 = res.dropped.length + (res.held?.length || 0);
    while (pending.length && !stop && rounds++ <= 2 * set.length + 4) {
      const round = pending.shift().filter((l) => live.has(l.task) && !res.landed.includes(l.task));
      if (!round.length) continue;
      fresh('a round');
      again = retryStagesOf(s.cfg, env, engine); isFlaky = flakyMatcher(s.cfg.flakyTests); fRetries = flakyRetriesOf(s.cfg); krOn = Number(s.cfg.knownRedHours) > 0;
      // A hold the red ranker's common-lane rule placed for a test that has since joined the flaky list is released (harness/red-repeat.mjs).
      try { for (const h of holdsToRelease({ holds: recordedHolds(root, engine), flaky: isFlaky })) { const rl = await releaseLane(root, { task: h.task, by: `${engine}-train`, env }); if (rl.ok) log(`[unity-train] ${id}: ${h.test} is on the flaky list now: the hold on ${h.task} is released`); } } catch { /* a hold that stays is said by train status */ }
      const results = [];
      let ties; let owners; let decided = null; let restart = false;
      const nextRounds = (lists) => { pending.unshift(...(lists || []).map((x) => lanesOf(x)).filter((x) => x.length)); };
      for (let n = 0; n < 4 * set.length + 12; n += 1) {
        const first = results[0];
        const stage0 = first?.status === 'red' ? firstRedStage(first.r) : null;
        const namesOn = !nameCut && probeHonoured(root, engine, s.cfg);
        // The input of nextStep is built in one place (harness/engine-steps.mjs stepInput): the proofs' order lives there.
        const stIn = stepInput({ cfg: s.cfg, lanes: round.map((l) => l.task), results, ties, owners, hold: decided, state: { targetChecked, ownCap },
          live: { flaky: isFlaky, flakyRetries: fRetries, stageRetry: !stageRetried && Boolean(stage0 && again.includes(String(stage0).toLowerCase())) && !retrySkip({ cfg: s.cfg, names: first?.failures || [], check: byNameCheck({ names: first?.failures || [], probeOn: namesOn, cut: nameCut, stage: stage0 }), flaky: isFlaky }), targetRed: targetRedAt(root, engine, headOf(repo, target)), knownRed: krOn, bisectMax, byNameOk: namesOn, pair: par.ok && namesOn, timeoutRetry: (F) => s.cfg.timeoutRetry !== false && F.every((n) => !timeoutRetried.has(n)), guilty: guiltyOn } });
        let st = nextStep(stIn);
        if (!dryRun) engineShadow(id, stIn, st, deps.shadowCore); // 3.40 (s): the queue core in shadow, after the step is decided
        if (!targetChecked && ['apart', 'bisect', 'confirm', 'handback'].includes(st.step) && !['conflict', 'compile', 'evidence'].includes(st.cause) && !results.some((x) => x.kind === 'probe')) { targetChecked = true; res.targetCheck = { say: `not run: the red names no test the land script can run by name (none, more than 50, or not safe on a command line); blame goes on as before 3.20` }; log(`[unity-train] ${id}: the check of ${target} alone ${res.targetCheck.say}`); }
        if (st.step === 'done') break;
        if (st.step === 'owners') { const o = redSeen(st.tests, lanesOf(round.map((l) => l.task).filter((t) => live.has(t))), firstRedStage(st.red.r) || 'land', st.red.r?.failurePaths); owners = o.owners; decided = o.decided ? o.hold : null; restart = Boolean(o.restart); continue; }
        if (st.step === 'own' && guiltyOn) {
          if (st.guilty) ev('blame', id, `${st.lanes.join(', ')} own the failing tests and leave on ownership as before: ${st.guilty === 'capped' ? `more owners than STUDIO_ENGINE_BISECT_MAX (${bisectMax}) to run alone` : 'the failing tests cannot run by name'} (STUDIO_GUILTY_LANE)`, { agent: by, meta: { rule: st.guilty, lanes: st.lanes, tests: st.tests.slice(0, 10) } });
          for (const t of st.proof ? st.lanes : []) ownWhy.set(t, `${ownWhy.get(t) || 'its own test is red with the batch'}, and red with it alone on ${target} (by name)`);
          blameN[st.proof ? 'proven' : 'suspected'] += st.lanes.length;
        }
        if (st.step === 'own') { holdOwn(lanesOf(st.lanes)); if (restart) { res.restart = true; stop = true; } else nextRounds(st.rounds); break; }
        if (st.step === 'ties') { ties = await tiesFor(lanesOf(round.map((l) => l.task).filter((t) => live.has(t))), st.red.r); continue; }
        if (st.step === 'next-round') {
          if (st.passedAlone) ev('bisect', id, `${bisectText(results)}; ${st.passedAlone} was the one left, and it passed by itself: ${results.some((x) => x.byName) ? 'by name; it lands on a complete run of its own' : 'landed'}, nobody is handed back`, { agent: by, meta: { steps: bisectSteps(results), confirmed: st.passedAlone, passedAlone: true } });
          if (st.rule === 'flaky') ev('flaky', id, `red together once, no single lane red alone, ${st.passedAlone ? 'green together on the complete run that landed them' : 'green together on the repeat by name'} on ${st.tests.slice(0, 3).join(', ')}: flaky (STUDIO_GUILTY_LANE); nobody is handed back${st.passedAlone ? '' : ', and the lanes land only on a complete green run'}`, { agent: by, to: 'producer', status: 'warn', meta: { rule: 'flaky', tests: st.tests.slice(0, 10), lanes: round.map((l) => l.task) } });
          nextRounds(st.rounds); break;
        }
        if (st.step === 'wait-target') { playMapMiss(root, engine, { tests: st.tests, stage: firstRedStage(results.find((x) => x.status === 'red')?.r), train: id, env }); waitForTarget(st, lanesOf(st.group), st.proof, [...results].reverse().find((x) => x.kind === 'probe')?.r?.tipRan); stop = true; break; }
        if (st.step === 'handback' && guiltyOn) blameN[['red', 'evidence', 'conflict'].includes(st.cause) ? 'proven' : 'suspected'] += st.lanes.length; ranker?.rankProof(id, st);
        if (st.step === 'handback') { handBackStep(st, lanesOf(st.lanes), results, ties); nextRounds(st.rounds); break; }
        // A run.
        const group = lanesOf(st.group);
        const firstRun = results[0]?.r || null;
        const tests = st.tests ? retryNames(st.tests) : null;
        let what = partOf.has(st.group?.[0]) ? `land run, ${partOf.get(st.group[0])}` : 'land run';
        let o = {};
        if (st.step === 'retry' && st.timeout) {
          for (const t of tests) timeoutRetried.add(t);
          what = `the ${tests.length} timed-out test(s) again by name, quietly`;
          ev('timeout_retry', id, `red only by time limits (${tests.slice(0, 3).join(', ')}): those test(s) run once more by name on the same tree, nothing else heavy started meanwhile, before any slicing or blame (engines.${engine}.timeoutRetry)`, { agent: by, meta: { tests: tests.slice(0, 10), lanes: group.map((l) => l.task) } });
          o = { play: firstRun?.play || null, quiet: true, retry: { stage: firstRedStage(firstRun), stages: redStagesOf(firstRun), tests } };
        } else if (st.step === 'retry') {
          if (!st.known) stageRetried = true;
          const red = results[results.length - 1].r;
          const fails0 = Array.isArray(red.failures) ? red.failures : [];
          const sname = firstRedStage(firstRun) || 'unknown';
          what = `land run again (red in ${sname}${tests ? `, ${tests.length} test(s)` : ''}${st.known ? `, retry ${st.n} of ${fRetries}` : ''})`;
          ev('retry', id, `red in ${sname} (${fails0.slice(0, 3).join(', ') || 'no test named'})${st.known ? ` on test(s) engines.${engine}.flakyTests names` : ''}: one more run of ${group.map((l) => l.task).join(', ')} before anyone is blamed${tests ? retryNote(tests, { probeOn: !nameCut && probeHonoured(root, engine, s.cfg), cut: nameCut, stage: sname }, firstRun?.ms).say : ''}${st.known ? ` (retry ${st.n} of ${fRetries}, engines.${engine}.flakyRetries)` : ''}`, { agent: by, meta: { stage: firstRedStage(firstRun), failures: fails0.slice(0, 10), ...(tests ? { only: tests.slice(0, 10), ...(retryNote(tests, { probeOn: !nameCut && probeHonoured(root, engine, s.cfg), cut: nameCut, stage: sname }).full ? { full: true } : {}) } : {}), ...(st.known ? { known: true, n: st.n, of: fRetries } : {}) } });
          if (!tests && fails0.length) log(`[unity-train] ${id}: the failed test names are not safe on a command line (or more than 50): the whole land runs again`);
          o = { play: firstRun?.play || null, ...(tests ? { retry: { stage: firstRedStage(firstRun), tests } } : {}) };
        } else if (st.step === 'probe' && st.check) {
          targetChecked = true;
          what = `the target alone: a run of ${tests.length} failed test(s) with no branch`;
          ev('target_check', id, `red on ${tests.slice(0, 3).join(', ')}${tests.length > 3 ? ', ...' : ''}, and no single branch is tied to ${tests.length === 1 ? 'it' : 'them'}: the same test(s) run once by name on ${target} alone, with no branch, before any lane is handed back`, { agent: by, meta: { tests: tests.slice(0, 10), lanes: round.map((l) => l.task) } });
          o = { play: firstRun?.play || null, check: true, retry: { stage: firstRedStage(firstRun), stages: redStagesOf(firstRun), tests } };
        } else if (st.step === 'probe') {
          what = `the target alone: a run of ${tests.length} failed test(s) with no branch`;
          ev('probe', id, `red on listed flaky test(s) only (${tests.slice(0, 3).join(', ')}) after ${fRetries} retr${fRetries === 1 ? 'y' : 'ies'}: the same test(s) run on ${target} alone, with no branch, before anyone is blamed`, { agent: by, meta: { tests: tests.slice(0, 10), lanes: round.map((l) => l.task) } });
          o = { play: firstRun?.play || null, retry: { stage: firstRedStage(firstRun), tests } };
        } else if (st.step === 'known-red' && st.quarantine) {
          // Stored for at most 48 h with one fix task (harness/engine-quarantine.mjs quarantineTargetRed).
          try { const q = await quarantineTargetRed({ root, engine, tests: st.known, train: id, target }); log(`[unity-train] ${id}: ${q.ok ? `${st.known.length} test(s) red on ${target} alone are quarantined until ${q.until.slice(0, 16)}${q.task ? ` (fix task ${q.task})` : ''}` : `the quarantine was not stored: ${q.why}`}`); } catch (e) { log(`[unity-train] ${id}: the quarantine could not be stored: ${String(e?.message || e).split('\n')[0]}`); }
          // A land script that said it does not honour the quarantine would run the same tests again: no run past them. The
          // quarantine and its fix task stand, and the lanes wait as they do for a red target (the script's part is the game's).
          if (quarantineAck(root, engine) === false) { waitForTarget({ ...st, tests: st.known, others: st.tests.filter((n) => !st.known.includes(n)) }, lanesOf(st.group), 'check', [...results].reverse().find((x) => x.kind === 'probe')?.r?.tipRan); stop = true; break; }
          for (const t of st.known) trainQ.add(t);
          what = `land run again with ${st.known.length} test(s) red on the target quarantined for this train (${st.known.slice(0, 3).join(', ')})`;
          o = { play: firstRun?.play || null };
        } else if (st.step === 'known-red') {
          what = `land run again with the target's known-red test(s) named (${st.known.slice(0, 3).join(', ')})`;
          o = { play: firstRun?.play || null, knownRed: st.known, ...(tests ? { retry: { stage: firstRedStage(firstRun), tests } } : {}) };
        } else if (st.step === 'without') {
          const sp = ties?.sp;
          if (sp) ev('evidence', id, `${sp.lane.task} is the only branch that changes ${sp.what}${sp.stage ? ` (red in ${sp.stage})` : ''}: running ${st.group.join(', ')} without it`, { agent: by, meta: { suspect: sp.lane.task, tests: sp.tests.slice(0, 5), files: sp.files, stage: sp.stage, rule: sp.rule } });
          what = `without ${st.suspect}`;
        } else if (st.step === 'apart') what = `apart from ${st.tied.join(', ')}`;
        else if (st.step === 'bisect') what = `bisect ${st.prefix.join('+')}`;
        else if (st.step === 'confirm') what = `confirm ${st.group[0]}`;
        else if (st.step === 'owner-alone') what = `${st.group[0]} alone, an owner of the failing tests`;
        else if (st.step === 'repeat') what = `the red set again (${st.group.join(' + ')})`;
        // 2.86: a narrowing step by name runs only the red's tests on its merged tree and lands nothing (STUDIO_LAND_PROBE=1).
        // 2.99 (a): failing tests that only the suspect's own files declare cannot run without it: the land run without it goes now.
        if (st.byName && st.step === 'without' && ownNewTests(group, byTask.get(st.suspect), st.tests)) {
          // 3.41 (b) guilty: green without it would run none of them: no evidence; the search goes on by name.
          if (guiltyOn) { log(`[unity-train] ${id}: the failing tests are ${st.suspect}'s own new tests: a run without it proves nothing (STUDIO_GUILTY_LANE); the search goes on`); results.push({ kind: 'without', group: st.group.slice(), status: 'skipped', failures: [], byName: true, suspect: st.suspect }); continue; }
          const m = `the failing tests are the lane's own new tests (${st.tests.slice(0, 3).join(', ')}: only ${st.suspect} declares them): no by-name run without it; the land run without it goes now`;
          log(`[unity-train] ${id}: ${m}`);
          ev('blame', id, m, { agent: by, meta: { plan: 'without', suspect: st.suspect, ownTests: true, tests: st.tests.slice(0, 10), next: st.group } });
          st = { ...st, byName: false, run: 'complete', lands: true };
        }
        // 3.40 (j) STUDIO_RETRY_SAME_TREE: a step that would land by name lands only the tree the last complete run tested.
        let whole = false;
        // 3.41 (a): after a run ended at its first failure, nothing lands by name: the step is a complete run, switch or not.
        const cut = group.length > 0 && results.some((x) => x.r?.early);
        // 3.41 (b) STUDIO_GUILTY_LANE: once a lane left the batch, the lanes left land only on a complete run.
        const lane0 = guiltyOn && res.dropped.length + (res.held?.length || 0) > gone0;
        if ((sameTreeOn || cut || lane0) && st.lands !== false && !st.byName && o.retry?.tests?.length) {
          const c = [...results].reverse().find((x) => x.r?.tested)?.r.tested;
          const now = treeToLand(group, headOf(repo, target));
          // A lane's head must be the one tested; a target that moved only under rules.ignore is forgiven, as the rules check does.
          const diff = c && c.lanes === now.lanes && !sameTree(c.tree, now.tree) && sameTree(now.tree, now.tree) && rcfg?.ignore?.length ? git(repo, 'diff', '--name-only', '--no-renames', c.tree, now.tree) : null;
          const ignored = diff?.status === 0 && ignoredOnly(rcfg, out(diff).split('\n').map((x) => x.trim()).filter(Boolean));
          if (ignored && !cut && !lane0) log(`[unity-train] ${id}: ${what}: by name as planned: ${target} moved (${short(c.tip)} -> ${short(now.tip)}) only under rules.ignore (STUDIO_RETRY_SAME_TREE)`);
          const why = cut ? 'a run of this train was ended at its first failure, so no complete run tested it' : lane0 ? 'a lane left this batch (STUDIO_GUILTY_LANE)' : !c ? 'no complete run of this train recorded its tree' : sameTree(c.tree, now.tree) || ignored ? '' : [c.tip !== now.tip ? `${target} moved (${short(c.tip)} -> ${short(now.tip)})` : '', c.lanes !== now.lanes ? `the lanes changed (${c.lanes.slice(0, 160)} -> ${now.lanes.slice(0, 160)})` : '', c.tree && now.tree ? '' : 'a tree could not be read'].filter(Boolean).join('; ') || 'the tree differs';
          if (why) {
            whole = true;
            const m = `${what}: a complete land run, not by name (${cut ? 'STUDIO_EARLY_RED' : lane0 ? 'STUDIO_GUILTY_LANE' : 'STUDIO_RETRY_SAME_TREE'}): the tree it would land is not the one the last complete run tested: ${why}`;
            log(`[unity-train] ${id}: ${m}`);
            ev('retry_complete', id, m, { agent: by, meta: { step: st.step, tests: o.retry.tests.slice(0, 10), tested: c || null, now, lanes: group.map((l) => l.task) } });
            const { retry: _named, ...rest } = o;
            o = rest;
          }
        }
        if (st.byName) { const nt = retryNames(st.tests); what = `${what}, by name`; o = { play: firstRun?.play || null, noLand: true, retry: { stage: firstRedStage(firstRun), stages: redStagesOf(firstRun), tests: nt } }; }
        // 2.90: two steps by name at once, one per gate (nextStep's pair); a step with no answer runs again below on one gate.
        if (st.also && st.byName) {
          res.rounds += 1;
          const pr = await pairRun([{ ...st, lanes: lanesOf(st.group) }, { ...st, group: st.also.group, prefix: st.also.prefix, lanes: lanesOf(st.also.group) }], firstRun);
          if (pr.moved) { hold(lanesOf(round.map((l) => l.task).filter((t) => live.has(t) && !res.landed.includes(t))), { status: 'error', why: pr.why }); stop = true; break; }
          let got = 0;
          pr.results.forEach((x, k) => {
            if (!x) return;
            got += 1; if (!x.reused) { res.runs += 1; blameN.byNameRuns += 1; }
            const pre = k ? st.also.prefix : st.prefix;
            results.push({ kind: 'bisect', group: pre.slice(), status: x.status, failures: (Array.isArray(x.failures) ? x.failures : []).filter((n) => !baseNames.has(n)), byName: true, compileOnly: false, n: pre.length, r: { ...x, play: firstRun?.play || null, noLand: true } });
          });
          if (got) { res.parallel = (res.parallel || 0) + 1; ev('parallel', id, `two steps by name at once on two gates: ${target} + ${st.prefix.join(' + ')}: ${pr.results[0]?.status || 'no answer'}; ${target} + ${st.also.prefix.join(' + ')}: ${pr.results[1]?.status || 'no answer'}; nothing landed`, { agent: by, meta: { groups: [st.prefix, st.also.prefix], status: pr.results.map((x) => x?.status || null) } }); continue; }
          log(`[unity-train] ${id}: neither gate gave an answer: ${what} runs on one gate`);
        }
        // 2.96 (c3): a hold set since the pick counts until the land run starts: the lane is left out (not handed back, not blamed)
        // and the round starts again with the lanes left, as any changed set (its rules green no longer stands).
        if (!st.byName && st.step !== 'probe') {
          const now = heldLanes(root, group, (() => { try { return deps.board?.() || null; } catch { return null; } })(), holdMod);
          if (now.size) { leaveOutHeld(now); const rest = round.filter((l) => live.has(l.task) && !res.landed.includes(l.task)); if (rest.length) pending.unshift(rest); break; }
        }
        res.rounds += 1;
        const r = await landGroup(group, what, o);
        if (o.retry?.tests?.length && !r.reused) blameN.byNameRuns += 1;
        await aheadSettle(r);
        // 2.99 (a): the check of this group's own tree handed a lane back: the round starts again with the lanes left.
        if (r.status === 'rules-dropped') { const rest = round.filter((l) => live.has(l.task) && !res.landed.includes(l.task)); if (rest.length) pending.unshift(rest); break; }
        // 2.99 (a): a by-name run cut at its limit is no answer: never a halving search for it; the step runs again complete.
        if (r.cut) {
          nameCut = r.cut;
          const m = `the by-name run was cut after ${r.cut} min (engines.${engine}.byNameMin): the land script seems to run more than the named tests (see docs/NATIVE-ENGINE.md, by-name runs); ${st.step === 'without' ? `the land run without ${st.suspect} goes now` : 'the next steps are complete land runs'}`;
          log(`[unity-train] ${id}: ${m}`);
          ev('by_name_cut', id, m, { agent: by, to: 'producer', status: 'warn', meta: { minutes: r.cut, step: st.step, lanes: st.group } });
          continue;
        }
        // A run that should have landed nothing moved the target: stop, nobody is blamed (landGroup said why).
        if (r.moved) { hold(lanesOf(round.map((l) => l.task).filter((t) => live.has(t) && !res.landed.includes(t))), r); stop = true; break; }
        // The target's own full-run failures are never counted against a lane (2.85), nor narrowed on; 3.20: nor quarantined tests.
        const jq = judged((Array.isArray(r.failures) ? r.failures : []).filter((x) => !baseNames.has(x)), qNames());
        if (jq.only && r.status === 'red') {
          const m = `red only on quarantined test(s) (${(r.failures || []).slice(0, 3).join(', ')}): the land script did not leave them out, so nothing landed`;
          if (s.cfg.quarantineTrustNames === true) { log(`[unity-train] ${id}: ${m}; engines.${engine}.quarantineTrustNames: nobody is blamed, the lanes stay queued`); hold(lanesOf(round.map((l) => l.task).filter((t) => live.has(t) && !res.landed.includes(t))), { status: 'error', why: m }); stop = true; break; }
          log(`[unity-train] ${id}: ${m}; without engines.${engine}.quarantineTrustNames its red is judged by every name it gave`);
        }
        results.push({ kind: st.step, group: st.group.slice(), status: r.status, failures: jq.only ? (r.failures || []).filter((x) => !baseNames.has(x)) : jq.failures, byName: Boolean(st.byName), compileOnly: Boolean(r.compileOnly), ...(r.lane ? { lane: r.lane.task, laneObj: r.lane } : {}), ...(st.suspect ? { suspect: st.suspect } : {}), ...(st.tied ? { tied: st.tied } : {}), ...(st.prefix ? { n: st.prefix.length } : {}), ...(st.check ? { check: true } : {}), ...(st.timeout ? { timeout: true } : {}), ...(r.hung ? { hung: true } : {}), ...(r.status === 'red' && r.failures?.length && r.failures.every((n) => (r.timeouts || []).includes(n)) ? { timeoutOnly: true } : {}), r });
        if (st.step === 'probe') {
          if (!['pass', 'red'].includes(r.status)) log(`[unity-train] ${id}: the run of the target alone could not tell (${r.status}: ${String(r.why || '').split('\n')[0]}); blame goes on as before`);
          else { const k = runKind(r, { names: tests }); const m = `${targetSay(r.status, k, tests)}${r.status === 'pass' ? ': a branch makes it red; blame goes on' : ''}`; log(`[unity-train] ${id}: ${m}`); ev('target_alone', id, m, { agent: by, meta: { status: r.status, ...k, tests: tests.slice(0, 10) } }); noteTarget(root, engine, { status: r.status === 'pass' ? 'pass' : 'red', tests, kind: k }); }
          continue;
        }
        if (r.status === 'pass') {
          if (st.timeout) {
            res.flaky = [...(res.flaky || []), { timeout: true, tests: tests.slice(0, 10) }];
            log(`[unity-train] ${id}: ${noteTimeoutFlake(root, engine, { tests, train: id, by, lanes: group.map((l) => l.task), ...(whole ? { how: 'in a complete land run (STUDIO_RETRY_SAME_TREE)' } : {}) })}`);
          } else if (st.step === 'retry') {
            const red = results[results.length - 2].r;
            const fails0 = Array.isArray(red.failures) ? red.failures : [];
            const sname = firstRedStage(firstRun);
            res.flaky = [...(res.flaky || []), { stage: sname, failures: fails0.slice(0, 10), ...(tests ? { tests: tests.slice(0, 10) } : {}), ...(st.known ? { known: true, retry: st.n } : {}) }];
            ev('flaky', id, `the same batch passed on retry ${st.n}: ${sname || 'unknown'} failed before (${fails0.slice(0, 3).join(', ') || 'no test named'}); nobody is handed back. A test that fails under load is the game's to fix`, { agent: by, to: 'producer', status: 'warn', meta: { stage: sname, failures: fails0.slice(0, 10), tests: fails0.slice(0, 10), retriedOnly: Boolean(tests) && !whole, ...(st.known ? { known: true, retry: st.n } : {}), lanes: group.map((l) => l.task) } });
          }
          if (!st.byName && st.lands !== false) close(group, r);
          continue;
        }
        if (r.status !== 'red' && r.status !== 'conflict') { hold(lanesOf(round.map((l) => l.task).filter((t) => live.has(t) && !res.landed.includes(t))), r); stop = true; break; }
        if (st.step === 'without' || st.step === 'apart') log(`[unity-train] ${id}: the ${st.step === 'without' ? `batch without ${st.suspect}` : 'untied branches by themselves'} ${st.step === 'without' ? 'is' : 'are'} ${r.status} too: the evidence did not hold; searching by land runs`);
      }
    }
    // 2.91: the batch's rounds are over (landed or handed back): an overdue full run goes now, on the target as it is now.
    if (!fullCancelled && lanes.length && owed0.overdue) {
      if (held) log(`[unity-train] ${id}: the overdue full run(s) wait for the next train: this train stopped (${held})`);
      else if (await fullsOnTarget('end')) res.cancelled = res.cancelled || { at: new Date().toISOString(), why: 'the train was cancelled during the full run at its end' };
    }
  } finally {
    await aheadSettle(null, 'the train ended before its land run answered');
    for (const l of set) deps.clearRunning?.(l.task);
    await Promise.all(afterJobs);
  }
  if (res.ok) res.ok = res.landed.length > 0 || (!res.dropped.length && !res.deferred.length && !res.waitTarget);
  return finish();

  function bisectSteps(results) { return results.filter((x) => ['land', 'bisect', 'confirm'].includes(x.kind)).map((x) => ({ n: x.kind === 'bisect' ? x.n : x.group.length, kind: x.kind, status: x.status, ...(x.byName ? { byName: true } : {}), ...(x.failures?.length ? { failures: x.failures.length } : {}) })); }
  // The round's runs as 2.85's bisect event said them: "<target> + A + B: red, <target> + A: pass" (a bisect step by its prefix).
  function bisectText(results) { const all = results[0]?.group || []; return results.filter((x) => ['land', 'bisect', 'confirm'].includes(x.kind)).map((x) => `${target} + ${(x.kind === 'bisect' ? (x.byName ? x.group : all.slice(0, x.n)) : x.group).join(' + ')}: ${x.status}`).join(', '); }
  function bisectCap() { return Math.max(1, Math.floor(num(env.STUDIO_ENGINE_BISECT_MAX, 3))); }
  /** 2.86: a hand-back the plan decided, with 2.85's texts and events. */
  function handBackStep(st, ls, results, ties) {
    const red = st.red?.r || st.red || {};
    const redTests = Array.isArray(red.failures) ? red.failures.slice(0, 5) : [];
    const redSaid = redTests.length ? ` (red: ${redTests.join(', ')}${red.failures.length > 5 ? ', ...' : ''})` : '';
    if (st.cause === 'conflict') { for (const l of ls) drop(l, st.red?.laneObj?.why || blame(red), { as: 'conflict' }); return; }
    if (st.cause === 'compile') {
      const lines = red.errorLines?.length ? red.errorLines : compilerLines(red.tail || '');
      for (const l of ls) drop(l, `${blame(red)}\nThe batch was red on a compile error in ${(ties?.byLane?.[l.task] || []).join(', ')}, which ${ls.length === 1 ? `${l.branch} changes and no other branch in the batch` : `only ${ls.map((x) => x.task).join(', ')} change in the batch`}; the others run again without ${ls.length === 1 ? 'it' : 'them'}. Bring ${target} in (${targetMergeCommand(l.task)}) and fix the lines below, then task done ${l.task} --train again.\nThe compiler:\n${lines.map((x) => `  ${x}`).join('\n')}`, { cause: 'compile', evidence: { files: ties?.byLane?.[l.task] || [] } });
      return;
    }
    // 2.96: a red only on count ratchets (rules.ratchets) is handed back as what it is: still red, its own kind.
    const rat = rcfg && !red.compileOnly && allRatchets(rcfg, Array.isArray(red.failures) ? red.failures : []);
    const rw = (t) => (rat ? `a count ratchet tripped (${redTests.slice(0, 3).join(', ')}): this is not a behaviour regression; raise the count in this branch and queue again.\n${t}` : t);
    const rk = (o) => (rat ? { ...o, cause: 'ratchet' } : o);
    if (st.cause === 'evidence') {
      const sp = ties?.sp || { tests: [], files: [], what: 'the evidence' };
      const wr = results.find((x) => x.kind === 'without');
      const rest = wr?.group || [];
      for (const l of ls) drop(l, rw(`${blame(red)}\nBlame by evidence: the batch was red${sp.stage ? ` in its ${sp.stage} stage` : ''} on ${sp.tests.length ? sp.tests.slice(0, 5).join(', ') : 'a compile error'}, ${l.branch} (${l.task}) is the only branch that changes ${sp.what}, and the batch without it ${wr?.byName ? 'was green on those tests by name (it lands on one complete run next)' : 'landed green'} (${rest.join(', ')}). The files that tie them: ${sp.files.slice(0, 6).join(', ')}.${sp.say ? ` ${sp.say}` : ''} Fix it on ${l.branch} (bring ${target} in first: ${targetMergeCommand(l.task)}), then task done ${l.task} --train again.`), rk({ cause: 'evidence', evidence: { tests: sp.tests, files: sp.files } }));
      return;
    }
    if (st.cause === 'capped') {
      const sig = new Set(Array.isArray(results[0]?.failures) ? results[0].failures : []);
      const before = st.green || [];
      ev('bisect', id, `${bisectText(results)}; stopped after ${st.runs} bisect run(s) (STUDIO_ENGINE_BISECT_MAX): ${ls.map((l) => l.task).join(', ')} still fail${before.length ? `, ${before.join(' + ')} landed green` : ''}${redSaid}`, { agent: by, meta: { steps: bisectSteps(results), culprits: ls.map((l) => l.task), capped: true, tests: redTests } });
      for (const g of ls) drop(g, rw(`${blame(red)}\nThe ${L} train's bisect stopped after ${st.runs} run(s) (STUDIO_ENGINE_BISECT_MAX ${bisectCap()}): ${target} + ${[...before, ...ls.map((l) => l.task)].join(' + ')} still shows the batch's failures (${[...sig].slice(0, 5).join(', ')}${sig.size > 5 ? ', ...' : ''}), so one of ${ls.map((l) => l.branch).join(', ')} breaks it${before.length ? `; ${target} + ${before.join(' + ')} landed green` : ''}. Fix it on its branch (bring ${target} in first: ${targetMergeCommand(g.task)}), then task done ${g.task} --train again.`), rk({ evidence: redEvidenceOf(red) }));
      return;
    }
    const culprit = ls[0];
    if (!culprit) return;
    if (st.cause === 'combination') {
      const m = `${bisectText(results)}; no single lane is red alone, ${[...st.with, culprit.task].join(' + ')} are red together again: a combination (STUDIO_GUILTY_LANE): ${culprit.task}, queued last of them, goes back; the others land only on a complete green run${redSaid}`;
      ev('blame', id, m, { agent: by, to: 'producer', status: 'warn', meta: { rule: 'combination', culprit: culprit.task, lanes: [...st.with, culprit.task], tests: redTests, steps: bisectSteps(results) } });
      drop(culprit, rw(`${blame(red)}\nThe ${L} train found no lane red by itself: ${target} + ${[...st.with, culprit.task].join(' + ')} is red together, each lane alone is green (a combination). ${culprit.branch} is the last of them in the queue, so it goes back. Bring ${target} in (${targetMergeCommand(culprit.task)}), run the failing tests with the others' changes, then task done ${culprit.task} --train again.`), rk({ evidence: redEvidenceOf(red) }));
      return;
    }
    innocent(Array.isArray(red.failures) ? red.failures : [], [culprit.task]);
    if (results.some((x) => ['bisect', 'confirm'].includes(x.kind))) {
      const before = st.green || [];
      const nm = results.some((x) => x.byName);
      ev('bisect', id, `${bisectText(results)}; first not green with ${culprit.task}${nm ? ' (steps by name: none landed; the others land on one complete run next)' : ''}${redSaid}`, { agent: by, meta: { steps: bisectSteps(results), culprit: culprit.task, tests: redTests, byName: nm } });
      drop(culprit, rw(`${blame(red)}\nThe ${L} train's prefix bisection${nm ? ' (by name: only the failing tests, nothing landed)' : ''}: ${target} + ${[...before, culprit.task].join(' + ')} is ${red.status}${before.length ? `, ${target} + ${before.join(' + ')} ${nm ? 'was green' : 'landed green'}` : ''}, and ${culprit.task} was red by itself; so ${culprit.branch} breaks it. Fix it on ${culprit.branch} (bring ${target} in first: ${targetMergeCommand(culprit.task)}), then task done ${culprit.task} --train again.`), rk({ evidence: redEvidenceOf(red) }));
      return;
    }
    drop(culprit, rw(`${blame(red)}\nFix it on ${culprit.branch}, then task done ${culprit.task} --train again.`), rk({ evidence: redEvidenceOf(red) }));
  }

  function finish() {
    if (!dryRun) staleDecision(root, engine, id, 'the train ended without it');
    res.message = res.message || summary(res);
    const one = (x) => Math.round(x / 6000) / 10;
    const minutes = { total: one(Date.now() - t0), compile: one(spent.compile), rules: one(spent.rules), wait: one(spent.wait), land: one(spent.land), ...(spent.playthrough ? { playthrough: one(spent.playthrough) } : {}) };
    try { writeJson(lastFile(root, engine), { ...res, minutes, landRuns, by, at: new Date().toISOString() }); } catch {}
    ranker?.rankEnd(root, { id, ev: (t, i, m, x) => ev(t, i, m, { agent: by, ...x }) }); ev('done', id, res.message, { agent: by, status: res.landed.length ? 'ok' : 'warn', meta: { landed: res.landed, dropped: res.dropped.map((d) => d.task), deferred: res.deferred.map((d) => d.task), runs: res.runs, minutes, landRuns, refused: Boolean(res.refused), notRun: Boolean(res.notRun), ...(res.killed ? { killed: true } : {}), ...(res.cancelled ? { cancelled: true } : {}), ...(res.compileRuns ? { compileRuns: res.compileRuns } : {}), ...(res.fullLand ? { fullLand: res.fullLand } : {}), ...(res.fullRedOnTarget ? { fullRedOnTarget: res.fullRedOnTarget } : {}), ...(res.playUnmatched ? { playUnmatched: res.playUnmatched } : {}), ...(res.waitTarget ? { waitTarget: res.waitTarget.tests } : {}), ...(guiltyOn ? { blame: blameN } : {}) } });
    return res;
  }
}

function summary(res) {
  const parts = [];
  if (res.landed.length) parts.push(`landed ${res.landed.join(', ')} with ${res.runs} ${labelOf(res.engine || 'unity')} land run(s)`);
  // 3.00 (j): who boarded late and what it cost.
  for (const b of res.boarded || []) parts.push(`${b.tasks.join(', ')} boarded after ${b.after} (${b.said}, ${b.seconds} s)`);
  if (res.dropped.length) parts.push(`handed back ${res.dropped.map((d) => `${d.task} (${d.why.split('\n')[0]})`).join('; ')}`);
  if (res.deferred.length) parts.push(`waiting for the next ${labelOf(res.engine || 'unity')} train: ${res.deferred.map((d) => `${d.task} (${d.why.split('\n')[0]})`).join('; ')}`);
  // 2.96 (c1, c3, c4): lanes left out as held, and files merged as a union.
  if (res.held?.length) parts.push(`left out, held (still queued): ${res.held.map((h) => `${h.task} (${h.why})`).join('; ')}`);
  { const f = [...new Set((res.union || []).flatMap((u) => u.files))]; if (f.length) parts.push(`merged as a union: ${f.join(', ')}`); }
  { const n = (res.union || []).flatMap((u) => u.newer || []); if (n.length) parts.push(`taken whole from the newer side: ${n.map(newerSay).join('; ')}`); }
  return parts.join('. ') || 'nothing to land';
}

// ---- the Play Mode plan of a batch (2.85) ----

/**
 * What a batch's Play Mode stage would run (playSelection on the engine's play.focus), read-only: `paths` (a list, or a comma-separated
 * string) or `branch` (its changes since it left the target). { engine, source, changed, selection } or { error, message }.
 */
export function playPlan(root, { engine = 'unity', branch = null, paths = null } = {}) {
  const cfg = unityConfig(root, engine);
  if (!cfg) return { error: 'no-land', message: `No ${labelOf(engine)} land command is configured (studio/game.json engines.${engine}).` };
  let changed = null;
  let source = '';
  if (paths) { changed = (Array.isArray(paths) ? paths : String(paths).split(',')).map((x) => x.trim().replace(/\\/g, '/')).filter(Boolean); source = `${changed.length} path(s) given`; }
  else if (branch) {
    const s = unityTrainSettings(root, engine);
    if (s.error) return { error: s.error, message: s.message };
    const head = headOf(s.repo, branch);
    if (!head) return { error: 'no-branch', message: `The ${labelOf(engine)} repo has no branch ${branch}.` };
    const mb = out(git(s.repo, 'merge-base', `refs/heads/${s.target}`, head));
    changed = mb ? changedPaths(s.repo, mb, head) : null;
    source = `${branch} at ${short(head)} against ${s.target}`;
  } else return { error: 'usage', message: 'Which batch? Pass --branch <name> or --paths a,b.' };
  return { engine, source, changed, selection: playSelection({ changed, cfg, full: false }) };
}
export function playPlanText(r, extra = []) {
  const sel = r.selection;
  const lines = [`Play Mode plan for ${r.source}: ${sel.mode}${sel.mode === 'focus' ? ` with the filter ${sel.filter}` : ''}`, `  why: ${sel.why}`];
  if (sel.unmatched?.length) lines.push(`  paths no play.focus.map entry takes (${sel.unmatchedCount || sel.unmatched.length}): ${sel.unmatched.join(', ')}; add an entry for them (studio/game.json engines.${r.engine}.play.focus.map), or list them in play.focus.ignore`);
  if (sel.ignored?.length) lines.push(`  left out by play.focus.ignore: ${sel.ignored.slice(0, 5).join(', ')}${sel.ignored.length > 5 ? ', ...' : ''}`);
  if (sel.ignoreBad?.length) lines.push(`  not a valid regex (skipped): ${sel.ignoreBad.join(', ')}`);
  lines.push(...extra, '  (a daily full land run always runs the whole Play Mode stage)');
  return lines.join('\n');
}

// ---- status ----

/** 2.96: the last rules check's slices (then the whole batch) and its runs by name, for train status. */
const rulesMore = (r) => {
  const m = (ms) => Math.round((ms || 0) / 6000) / 10;
  const w = r.whole;
  return `${r.sliced ? `; ${r.sliced} slices (rules.maxLanes), then ${w ? (w.green ? 'once on the whole batch: green, so the land run was told the rules are green' : `once on the whole batch: ${String(w.why || '').slice(0, 160)}`) : 'no check of the whole batch (no lane left)'}` : ''}${r.filtered?.runs ? `; ${r.filtered.runs} run(s) of the failing tests by name (${m(r.filtered.ms)} min), ${r.wholeRuns?.runs || 0} whole run(s) (${m(r.wholeRuns?.ms)} min)` : ''}`;
};

/** { queue, running, last } for `npm run task -- train status`. */
export function unityTrainStatus(root = mainRoot(), engine = 'unity') {
  return { engine, queue: readUnityQueue(root, engine), running: runningUnityTrain(root, engine), last: readJson(lastFile(root, engine)) };
}

const minText = (sec) => (sec < 90 ? `${Math.round(sec)} s` : `${Math.round(sec / 60)} min`);

/**
 * update() for a train body: a patch with `stage` ends the stage running (kept in `stages` with its length and
 * `closeDetail`, if it ran 2 s or more) and starts the named one at the same moment.
 */
function stageUpdate(update) {
  const done = [];
  let cur = null;
  return (patch) => {
    if (!patch.stage) return update(patch);
    const { stage, closeDetail, ...rest } = patch;
    const at = Date.now();
    if (cur && at - cur.at >= 2000) done.push({ name: cur.name, ms: at - cur.at, ...(closeDetail ? { detail: closeDetail } : {}) });
    cur = { name: stage, at };
    return update({ ...rest, stage: cur, stages: done.slice(-30) });
  };
}

/** The slowest rules shard running now (sampled runs), with its usual seconds: { filter, seconds, usual } or null. */
function slowestShard(root, engine, now) {
  const usual = partStats(root, engine);
  const live = liveRuns(root, now).filter((r) => r.engine === engine && /^rules\b/.test(r.kind || '')).map((r) => {
    const filter = r.kind === 'rules' ? 'the full rules run' : r.kind.slice(6);
    return { filter, seconds: (now - r.at) / 1000, usual: usual[filter]?.seconds || null };
  });
  return live.sort((a, b) => (b.usual ?? b.seconds) - (a.usual ?? a.seconds))[0] || null;
}

/** Where the running train is: its finished stages, the stage now, when it should end, the shard a rules check waits for. */
function stageLines(root, engine, run, now = Date.now()) {
  const cur = run.stage?.name ? run.stage : null;
  const done = Array.isArray(run.stages) ? run.stages : [];
  if (!cur && !done.length) return [];
  let round = 0;
  const name = (x) => (x.name === 'land' ? `land round ${++round}` : x.name);
  const lines = [];
  if (done.length) lines.push(`Finished stages: ${done.map((x) => `${name(x)} ${minText(x.ms / 1000)}${x.detail ? ` (${x.detail})` : ''}`).join(', ')}.`);
  if (!cur) return lines;
  const sec = (now - cur.at) / 1000;
  lines.push(`Stage now: ${name(cur)}, ${minText(sec)} so far.`);
  const exp = expectedMinutes(engine, { root });
  const shard = cur.name === 'rules check' ? slowestShard(root, engine, now) : null;
  const rl = cur.name === 'rules check' ? runLine(root, engine) : ''; // 3.40 (v): display only
  if (rl) lines.push(rl);
  if (shard) lines.push(`Waiting for ${shard.filter}: ${Math.round(shard.seconds / 60)} of ${shard.usual ? `about ${Math.round(shard.usual / 60)}` : 'an unknown number of'} min.`);
  const ops = opsBasicsOn();
  if (ops && exp.n < 3) lines.push(`Expected finish: no estimate yet (${exp.n} of 3 runs recorded).`);
  else if (!exp.n) lines.push('Expected finish: no record yet of a land run of this engine.');
  else if (cur.name === 'land' || ['boarding', 'compile', 'rules check'].includes(cur.name)) {
    const left = (cur.name === 'land' ? Math.max(0, exp.minutes - sec / 60) : (shard?.usual ? Math.max(0, (shard.usual - shard.seconds) / 60) : 0) + exp.minutes);
    // STUDIO_OPS_BASICS: the slow case from the same runs (their 90th percentile), since one number misled.
    const ms = ops ? (readJson(path.join(root, '.studio', 'engine', 'durations.json'))?.[engine] || []).filter((d) => d.kind === 'land' && ['pass', 'red', 'conflict'].includes(d.status) && d.ms > 0).slice(-12).map((d) => d.ms).sort((a, b) => a - b) : [];
    const slow = ms.length ? ` (usually about ${Math.round(exp.minutes)} min, up to about ${Math.round(ms[Math.ceil(0.9 * ms.length) - 1] / 60000)} min when the machine is loaded)` : '';
    lines.push(`Expected finish: about ${new Date(now + left * 60000).toISOString().slice(11, 16)} UTC (about ${Math.round(left)} min)${slow}, from the median of the last ${exp.n} land run(s)${cur.name === 'land' && left === 0 ? '; this one is past that length' : ''}.`);
  }
  // 3.40 (b): a long land run names the test it is on (engines.<x>.play.watch keeps it in harness/land-watch.mjs's file).
  const lw = cur.name === 'land' && exp.n && sec / 60 > 1.5 * exp.minutes ? readJson(stateFileOf(root, engine)) : null;
  if (lw?.test && lw.at >= cur.at) lines.push(`Test now running: ${lw.test}, ${minText((now - lw.since) / 1000)} so far; this land run is past 1.5 times its usual ${exp.minutes} min.`);
  return lines;
}

/** Lines for people; '' when there is nothing to say and quiet is set. */
export function unityStatusText(root = mainRoot(), { quiet = false, engine = 'unity', held = null } = {}) {
  const st = unityTrainStatus(root, engine);
  const L = labelOf(engine);
  if (quiet && !st.queue.length && !st.running) return '';
  const lines = [];
  // The running train's batch and the waiting queue are two lists: a queue entry whose task rides the running train is on the first only.
  // 2.96 (c1): a held lane is a third, listed once (held: from the board now, else the last train's record).
  const inTrain = new Set(st.running?.lanes || []);
  const hd = held || new Map(Object.entries(readJson(heldFile(root, engine)) || {}).map(([t, h]) => [t, h?.why || 'held']));
  for (const e of st.queue) { const f = heldAt(root, e.task); if (f) hd.set(e.task, f); else if (/^(train hold|blocked until)/.test(hd.get(e.task) || '')) hd.delete(e.task); } // 3.20 (h): read now
  const heldQ = st.queue.filter((e) => hd.has(e.task) && !inTrain.has(e.task));
  const waiting = st.queue.filter((e) => !inTrain.has(e.task) && !hd.has(e.task));
  const row = (e) => `  ${e.task}  ${e.agent || '?'}  ${e.branch} at ${short(e.head)} (queued ${String(e.at).slice(0, 16)})${e.tag ? `  tag ${e.tag}` : ''}${e.alone ? '  alone' : ''}`;
  if (st.running?.lanes?.length) lines.push(`Running ${L} train batch (${st.running.lanes.length}): ${st.running.lanes.join(', ')}`);
  lines.push(waiting.length ? `${waiting.length} ${L} branch(es) wait in the queue for the next ${L} train (npm run task -- train --engine ${engine}):\n${waiting.map(row).join('\n')}` : `No ${L} branch waits for a ${L} train (task done <ID> --train on a ${L}-track task queues one).`);
  for (const e of heldQ) lines.push(`${e.task} held: ${hd.get(e.task)}; its branch stays queued and takes no seat in a batch`);
  // 3.00 (j): which train each waiting lane rides, and how long it has waited.
  { const tcf = unityConfig(root, engine) || {}; const rl = rideLine(waiting, { waits: waitingOnTarget(root, engine, st.queue), cap: batchLimits(tcf).batchMax }); if (rl) lines.push(rl); }
  if (st.running?.union?.length) lines.push(`Running ${L} train: merged as a union: ${st.running.union.join(', ')}`);
  if (st.running?.newer?.length) lines.push(`Running ${L} train: taken whole from the newer side: ${st.running.newer.join('; ')}`);
  if (st.running) lines.push(`${L} train running: ${st.running.id} by ${st.running.by || '?'} (pid ${st.running.pid}, since ${new Date(st.running.at).toISOString().slice(11, 16)} UTC)${st.running.lanes?.length ? `, ${st.running.lanes.join(', ')}` : ''}${st.running.now ? `; now: ${st.running.now}` : ''}`);
  if (st.running) { try { lines.push(...stageLines(root, engine, st.running)); } catch { /* the line above stands */ } }
  { const dl = decideLine(root, engine); if (dl) lines.push(dl); } // 3.30: the overseer's train decide
  // A land-alone mark past its expiry is said, with the command that takes it back (harness/train-hold.mjs aloneLine).
  try { for (const e of readUnityQueue(root, engine)) { const al = e.alone ? aloneLine({ ...e, task: e.task }) : ''; if (al) lines.push(`${e.task}: ${al}`); } } catch { /* the queue lines stand */ }
  // 2.85 (B-137): the daily full run is said plainly while it runs.
  if (st.running?.full) lines.push(`This ${L} land run is the daily full run${st.running.full.part ? `, part ${st.running.full.part}` : ''} (${st.running.full.why}): every test runs, expect about ${st.running.full.minutes ? `${st.running.full.minutes} min` : 'the longest land run of the day'}.${waiting.length && st.running.full.minutes && st.running.stage?.at ? ` It is not stopped for a hand-in: ${waiting.length} lane(s) wait behind it, and it is expected to end about ${new Date(st.running.stage.at + st.running.full.minutes * 60000).toISOString().slice(11, 16)} UTC.` : ''}`);
  // 2.85: the tests the target itself fails in the full run (not counted against any branch).
  { const fl = fullLandLine(root, engine); if (fl) lines.push(fl); }
  { const b = readFullBaseline(root, engine); if (b.failing.length) lines.push(`Known red on the target in the full run: ${b.failing.length} test(s): ${b.failing.slice(0, 3).join(', ')}${b.failing.length > 3 ? ', ...' : ''} (not counted against any branch; a fix task is wanted)`); }
  // 2.86: listed flaky tests that keep costing runs, and lanes that wait for the target (red on it alone).
  try { for (const l of flakeLines(root, engine)) lines.push(l); } catch { /* the queue lines stand */ }
  try { const w = waitingOnTarget(root, engine, st.queue); if (w.size) { const e0 = st.queue.find((e) => w.has(e.task)); lines.push(`${w.size} ${L} lane(s) wait for the target to move: it is red on ${(e0?.waitTarget?.tests || []).slice(0, 3).join(', ') || 'a test'} by itself (train ${e0?.waitTarget?.train || '?'}); nobody was handed back: ${[...w].join(', ')}`); } } catch { /* the queue lines stand */ }
  // Tags (how many wait per tag), why the running train's batch is what it is, and the automatic start.
  const tc = tagCounts(waiting);
  // 2.98 (b), 2.99 (e): which rule the automatic start follows for them, and a group past engines.<x>.tagMaxWaitHours (nextTag).
  const tcfg = unityConfig(root, engine) || {};
  const maxH = tagMaxWaitHours(tcfg);
  const idleRule = tagsWhenIdle(tcfg) ? `the automatic start takes the tag whose oldest lane waited longest once no untagged lane waits (engines.${engine}.tagsWhenIdle)${maxH ? `, or a group that has waited over ${maxH} h (engines.${engine}.tagMaxWaitHours)` : ''}` : `the automatic start never does (engines.${engine}.tagsWhenIdle is false)`;
  if (Object.keys(tc).length) lines.push(`Tagged ${L} lanes (train --engine ${engine} --tag <tag> takes them; ${idleRule}): ${Object.entries(tc).map(([k, v]) => `${k} ${v} waiting`).join(', ')}; untagged ${waiting.filter((e) => !e.tag).length} waiting`);
  try { const nt = st.queue.some((e) => e.tag) ? nextTag(st.queue.filter((e) => !inTrain.has(e.task)), { skip: waitingOnTarget(root, engine, st.queue), cfg: tcfg, lastTag: st.last?.tag || null, held: hd }) : null; if (nt?.why) lines.push(`${nt.why}.`); } catch { /* the queue lines stand */ }
  if (st.running?.batch) lines.push(`Running ${L} train's batch: ${st.running.batch}`);
  // 2.85: the last rules check: its mode and why (a full run names the unmapped paths), what it cost and how many parts ran at once.
  if (st.last?.rules?.ran && !st.running) lines.push(`Last ${L} rules check: ${st.last.rules.mode || 'full'}${st.last.rules.why ? `: ${st.last.rules.why}` : ''}; ${st.last.rules.runs ?? 0} run(s), ${Math.round((st.last.rules.ms || 0) / 1000)} s${st.last.rules.parts > 1 ? `, ${st.last.rules.parts} parts, ${st.last.rules.splitAtOnce || 1} at once` : ''}${rulesMore(st.last.rules)}`);
  // 2.93: where the last train's time went (parts of 0 are left out; "the rest" is what the named parts do not cover).
  if (st.last?.minutes && !st.running) {
    const m = st.last.minutes;
    const named = [['compile', m.compile], ['rules check', m.rules], ['waiting for the machine', m.wait], [`land runs`, m.land, st.last.landRuns]].filter((p) => Math.round(p[1] || 0) > 0);
    const rest = Math.round(m.total - named.reduce((n, p) => n + p[1], 0));
    lines.push(`Last train took ${Math.round(m.total)} min: ${named.map((p) => `${p[0]} ${Math.round(p[1])}${p[2] ? ` (${p[2]})` : ''}`).join(', ') || 'no named part'}${rest >= 1 ? `; the rest ${rest}` : ''}.`);
  }
  if (st.last && !st.running) lines.push(`Last ${L} train ${st.last.id} (${String(st.last.at || '').slice(0, 16)}): ${st.last.message}${st.last.batch ? ` [batch ${st.last.batch}]` : ''}`);
  { const g = cancelGap(root, engine, tcfg); if (g) lines.push(`${L}: ${cancelGapWhy(g)}.`); }
  if (!quiet) { try { lines.push(autoLine(root, engine)); } catch { /* the queue lines stand */ } }
  { const nj = rulesIdleLine(root, engine); if (nj) lines.push(nj); }
  { const ah = aheadLine(root, engine); if (ah) lines.push(ah); }
  try { lines.push(...writtenLines(root, engine)); } catch { /* the queue lines stand */ }
  try { const s0 = unityTrainSettings(root, engine); const qcl = queueCompileLine(root, engine, s0.error ? null : headOf(s0.repo, s0.target)); if (qcl) lines.push(qcl); } catch { /* the queue lines stand */ }
  try { const s0 = unityTrainSettings(root, engine); if (!s0.error) lines.push(...queueTestsLines(root, engine, { repo: s0.repo, tip: headOf(s0.repo, s0.target), lanes: readUnityQueue(root, engine).map((e) => ({ task: e.task, head: headOf(s0.repo, e.branch) || e.head })), union: unionOf(s0.cfg), ignore: (() => { try { return rulesConfig(engine, { root, repo: s0.repo, ref: s0.target }).ignore; } catch { return []; } })() })); } catch { /* the queue lines stand */ }
  { const po = probeOff(root, engine, { cfg: unityConfig(root, engine) || {} }); if (po) lines.push(po); }
  { const la = landAheadLine(root, engine); if (la) lines.push(la); }
  for (const l of slowLines(root, engine)) lines.push(`Rules check running slow: ${l}`);
  for (const l of hangLines(root, engine)) lines.push(`Hang watch: ${l}`);
  // 2.96 (a): each sampled run going on now, with its numbers and its reservation.
  try { lines.push(...runningLines(root)); } catch { /* the queue lines stand */ }
  { const tr = targetRedLine(root, engine, st.running ? null : st.last); if (tr) lines.push(tr); }
  try { lines.push(...quarantineLines(root, engine)); } catch { /* the queue lines stand */ }
  { const al = afterLandLine(root, engine); if (al) lines.push(al); }
  { const tl = twoPhaseLine(root, engine); if (tl) lines.push(tl); }
  if (!quiet) { try { const s = unityTrainSettings(root, engine); if (!s.error) lines.push(parallelLine(root, engine, parallelNow(root, engine, s.cfg))); } catch { /* the queue lines stand */ } }
  return lines.join('\n');
}

if (process.argv[1] && path.resolve(process.argv[1]) === path.resolve(fileURLToPath(import.meta.url))) {
  const argv = process.argv.slice(2);
  if (argv[0] === 'status' || !argv.length) {
    const root = mainRoot();
    const engine = argv.includes('--engine') ? argv[argv.indexOf('--engine') + 1] : 'unity';
    if (argv.includes('--json')) console.log(JSON.stringify(unityTrainStatus(root, engine), null, 2));
    else console.log(unityStatusText(root, { engine }));
    process.exit(0);
  }
  // `queue --task <ID> [--engine x] [--agent a] [--branch b] [--alone]`: queue a task's branch (what task done --train does after its checks).
  if (argv[0] === 'queue') {
    const fl = flagOf(argv);
    const r = queueUnityTask(mainRoot(), { engine: fl('engine') || 'unity', task: fl('task'), agent: fl('agent') || null, branch: fl('branch') || null, alone: argv.includes('--alone') ? true : null, again: argv.includes('--again') });
    console.log(JSON.stringify({ ok: r.ok, message: r.message, error: r.error || null }));
    process.exit(r.ok ? 0 : 1);
  }
  // 3.40 (p): `probe on --engine x --by <name> --why "…"` (npm run engine -- probe on, with STUDIO_DOOR_V2).
  if (argv[0] === 'speed') { const fl = flagOf(argv); const r = speedSet(mainRoot(), { engine: fl('engine') || 'unity', value: String(argv[1] || '').startsWith('--') ? '' : argv[1], cls: argv[1] === 'unpin' && !String(argv[2] || '').startsWith('--') ? argv[2] : '', slip: fl('slip'), by: fl('by'), why: fl('why') }); console[r.ok ? 'log' : 'error'](r.message); process.exit(r.ok ? 0 : 1); }
  if (argv[0] === 'probe' && argv[1] === 'on') { const fl = flagOf(argv); const r = probeOn(mainRoot(), { engine: fl('engine') || 'unity', by: fl('by'), why: fl('why') }); console[r.ok ? 'log' : 'error'](r.message); process.exit(r.ok ? 0 : 1); }
  // 3.10 (i): `play-map [--engine x] [--apply]`: the recorded gaps with their cost; --apply writes a studio proposal.
  // 3.41 (d): with STUDIO_PLAY_MAP_FILL both read the engine repo at the target for the evidence of each proposed filter.
  const mapSrc = (eng) => { if (!playMapFillOn()) return null; const s0 = unityTrainSettings(mainRoot(), eng); return s0.error ? null : { repo: s0.repo, ref: headOf(s0.repo, s0.target) }; };
  if (argv[0] === 'play-map') { const eng = flagOf(argv)('engine') || 'unity'; const r = playMap(mainRoot(), { engine: eng, apply: argv.includes('--apply'), src: mapSrc(eng) }); console.log(r.text); process.exit(r.code); }
  // 2.85: `play-plan [--engine x] [--branch b | --paths a,b] [--json]`: what a batch's Play Mode stage would run, and why (read-only).
  if (argv[0] === 'play-plan') {
    const fl = flagOf(argv);
    // 2.96 (d): --propose names the paths no play.focus.map entry takes and proposes an entry for each (harness/play-gaps.mjs).
    if (argv.includes('--propose')) {
      const eng = fl('engine') || 'unity';
      const pl = fl('branch') || fl('paths') ? playPlan(mainRoot(), { engine: eng, branch: fl('branch'), paths: fl('paths') }) : null;
      const pr = proposeGaps(mainRoot(), { engine: eng, plan: pl, json: argv.includes('--json'), src: mapSrc(eng) });
      console.log(pr.text);
      process.exit(pr.code);
    }
    const r = playPlan(mainRoot(), { engine: fl('engine') || 'unity', branch: fl('branch'), paths: fl('paths') });
    if (argv.includes('--json')) console.log(JSON.stringify(r));
    else console.log(r.error ? r.message : playPlanText(r, playCostLines(mainRoot(), { engine: r.engine, cfg: unityConfig(mainRoot(), r.engine) || {}, plan: r })));
    process.exit(r.error ? 1 : 0);
  }
  // 2.86: `bisect-plan --lanes A,B,C [--red B] [--flaky] [--target-red] [--pass-on-retry N] [--tied A,B] [--complete] [--no-names]
  // [--land-min 60] [--name-min 5] [--json]`: the steps a red train would take for made-up outcomes, with each step's kind of run and
  // its minutes (nextStep, read-only: nothing runs; only the engine's flakyRetries and knownRedHours are read).
  if (argv[0] === 'bisect-plan') {
    const fl = flagOf(argv);
    const list = (k) => String(fl(k) || '').split(',').map((x) => x.trim()).filter(Boolean);
    const cfg = unityConfig(mainRoot(), fl('engine') || 'unity') || {};
    const landMin = Number(fl('land-min')) > 0 ? Number(fl('land-min')) : 60;
    const nameMin = Number(fl('name-min')) > 0 ? Number(fl('name-min')) : 5;
    const steps = bisectPlan({ lanes: list('lanes'), red: list('red'), tied: list('tied'), flakyRed: argv.includes('--flaky'), targetRed: argv.includes('--target-red'), passOnRetry: Number(fl('pass-on-retry')) || 0, byName: !argv.includes('--complete'), noNames: argv.includes('--no-names'), flakyRetries: flakyRetriesOf(cfg), knownRed: Number(cfg.knownRedHours) > 0, landMin, nameMin, targetCheck: true, targetRedMode: cfg.targetRed === 'past' ? 'past' : 'stop' });
    const ran = steps.filter((x) => x.status);
    if (argv.includes('--json')) console.log(JSON.stringify(steps));
    else console.log(steps.length ? `${steps.map((x, i) => `${i + 1}. ${x.step}${x.group.length ? ` ${x.group.join(', ')}` : x.step === 'probe' ? ' (the target alone)' : ''}${x.status ? `: ${x.status} [${x.run === 'name' ? 'by name' : 'complete run'}, ~${x.minutes} min${x.lands ? '' : ', does not land'}]` : ''}${x.cause ? ` (${x.cause})` : ''}`).join('\n')}\n${ran.length} land run(s): ${ran.filter((x) => x.run !== 'name').length} complete, ${ran.filter((x) => x.run === 'name').length} by name; about ${ran.reduce((k, x) => k + x.minutes, 0)} min` : 'Pass --lanes A,B,C (and --red B for the lanes that break a run).');
    process.exit(list('lanes').length ? 0 : 1);
  }
  console.error('Usage: node harness/unity-train.mjs status [--json] | queue --task <ID> [--again] | play-plan [--branch b | --paths a,b] | bisect-plan --lanes A,B,C [--red B] [--flaky] [--target-red] [--pass-on-retry N] [--tied A] [--complete] [--no-names]   (npm run task -- train --unity runs a Unity train)');
  process.exit(1);
}
