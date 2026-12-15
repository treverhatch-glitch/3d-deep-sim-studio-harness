#!/usr/bin/env node
/**
 * harness/task.mjs — Markdown Task Queue Manager (`studio/NEXT.md`)
 */

import fs from 'node:fs';
import { postAsk } from './ask-post.mjs';
import { spawnSync } from 'node:child_process';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { actor, emitEvent as emitEventRaw, REPO_ROOT, STUDIO_STATE_DIR, readRecentEvents, boardRoot } from './event.mjs';
// 2.85: the harness's own look at a held task (`task done --check` with STUDIO_DONE_PROBE=1, director-flow.mjs) is not
// an agent being refused: it writes no task.not_done event, so a hold's lift check adds nothing to the log.
const emitEvent = process.env.STUDIO_DONE_PROBE === '1' ? (e) => (e?.type === 'task.not_done' ? null : emitEventRaw(e)) : emitEventRaw;
import { claim, release, status as lockStatus, listLocks, SHARED_OWNERS } from './lock.mjs';
import { ensureResearchTemplate, researchRel } from './research.mjs';
import { checkDone, taskType, joinWaveIfGameplay, taskBase, lastFullRecord, taskChanges, startedAt, typeOf, titleType, skipGameChecks, rulesTestEvidence, doneGateOn, runDoneCondition } from './done-check.mjs';
import { judgeClaims, recordClaimVerdict, claimLines, noteMissingPaths, noteMissingLine, recordNoteUnverified } from './said-vs-did.mjs';
import { validateAnchorIds, readAnchors } from './anchors.mjs';
import { splitEolOnly, eolNote, splitPhantom, phantomNote } from './eol-only.mjs';
import { isGameCode } from '../scripts/check-function-size.mjs';
import { summarize as summarizeVerdict, renderDecision } from './verdict-split.mjs';
import { visualGate } from './visual-capture.mjs';
import { readBible, crossedLayersIn, latestReview, LAYERS } from './bible.mjs';
import { writeFocus, visionFor } from './focus.mjs';
import { visionFixIds, visionFirst, mayFileVisionFix, parentIsVisionFix } from './vision-fix.mjs';
import { PLAYER_TYPES } from './vision-card.mjs';
import { inferLaneAtAdd, laneOf, trackOf, laneRequired, holdReason, queuedHeldWhy, setHold, readHolds, laneList, gameFolders, updateHolds, holdRefusal, parkRank, unparkRefusal, laneRefusal, laneEntries, proposalState, inAnyTrain, stackLine, plannerSplits } from './task-hold.mjs';
import { itemsOf, openItems, progress, itemLines, readItemsFile, changeChecklist, landingKeepsOpen, finalNote, splitGroups, adviseSplit, splitLine, idleLine } from './task-checklist.mjs';
import { stopIfOverBudget, overBudget as overBudgetOf } from './task-budget.mjs';
import { applyRescue, rescueOf, closeRescuesFor } from './rescue.mjs';
import { savePatch } from './wip.mjs';
import { laneConfigWarning } from './lane-studio.mjs';
import { overlapCheck } from './task-overlap.mjs';
import { engineTask as engineTaskOf, engineLaunch, engineRepo, engineTarget, engineOfTrack, engineTrainVerdict as engineTrainVerdictOf, readTrack, defaultEngineTrack } from './engine-tracks.mjs';
import { nativeEngine, webCodeNamed } from './native.mjs'; import { trackGuess, addText } from './track-guess.mjs';
/** Task types that are studio work, not a change to the game (no native-engine track by default). */
const NON_CHANGE_TYPES = new Set(['chore', 'study', 'research', 'review', 'docs', 'playtest']);
import { misplacedTrailers, misplacedTrailerText, ownCommitOf } from './trailers.mjs';
import { inferLaneFromText, engineLaneFromText, checkLane } from './lane-infer.mjs';
import { inLaneCopy, catchUp, carryTaskBranchEx, deliver, laneDiff, mainRoot, laneDirty, unmerged, landFastForward, mainBranch as mainBranchOf, taskOnBoard } from './worktree.mjs';
import { laneConfigBefore } from './config-proposal.mjs';
import { recordPass, clearPass, withLandLock, judgeVerifyReuse } from './merge-lane.mjs';
import { recordTrust } from './gate-trust.mjs';
import { isEngineChurn, engineGates, relatedTestsOn } from './game-gates.mjs';
import { isMechanic, originOf, devSays } from './intent.mjs';
import { CAUSES, checkBreaker, classMeta, isFailureNote, parkForCause, reasonKey, unblockTask } from './breaker.mjs';
import { parkIfOwnerOnly, ownerStepOfChecks, ownerStepForHandBack } from './owner-only.mjs';
import { canaryEnd, recordCanary, modelFor } from './canary.mjs';
import { claimActive, claimOwner } from './busy.mjs';
import { stagedLanded } from './outside.mjs';
import { restartSelf as restartTrain, drainLine } from './train-gate.mjs';
import { startSummary, carryForward } from './carry.mjs';
import { openPending } from './pending-review.mjs';
import { isDecider, propose, SIZE_CAP } from './proposed.mjs';
import { attachTricks } from './cheatsheet.mjs';
import { readBaseline, recordBaseline, setTrunk, trunkState, judgeRed } from './baseline.mjs';
import { recordAlive } from './proc-identity.mjs';
import { withFileLock, writeAtomic, readJson, writeJson, sleepMs } from './fsafe.mjs';
import { factsFor, splitFacts, recordGateRefusal } from './handback-facts.mjs';
import { assetGateApplies, assetGateText, fileAssetHandoff } from './asset-gate.mjs';
import { reviewsAtDone } from './asset-review.mjs'; import { fileGatesAtDone } from './done-gates.mjs';
import { checkStamped, stampWrite, watchCommand } from './workaround.mjs';
import { gateEnv } from './gate-env.mjs';
import { shrinkAtDone } from './ratchet.mjs';
import { capRefusal } from './round-cap.mjs';
import { eligibility, recordAttempt, clearAttempts, sameBlocker, startRefusalWords } from './attempts.mjs';
import { pinRefusal, pinnedTask } from './task-pin.mjs';
import { actorOf, WORKER_NAME } from './permission.mjs';
import { TASK_LINE_RE } from './board-line.mjs';
import { actId, gitInRootOf, readTextOrNull as read, isOn, stormGuardOn } from './helpers.mjs';

// The board is the main checkout's (boardRoot): a hand-made lane copy has no link to main's studio/ and would read its own git snapshot.
export const NEXT_FILE = path.join(boardRoot(), 'studio', 'NEXT.md');
// Finished tasks live in studio/DONE.md, so NEXT.md (read by every agent) holds only open work.
export const DONE_FILE = path.join(boardRoot(), 'studio', 'DONE.md');
export const CURRENT_TASK_FILE = path.join(REPO_ROOT, 'studio', 'CURRENT_TASK.md');

// The harness's line plus hand drifts (ASCII "-" or "--" for the dash, a role without backticks, "[X]", a "*" bullet,
// a lower-case priority) read as the same task and are put back in shape on the next write. Anything else that isn't the
// harness's own heading or note is kept (see UNREADABLE below). The pattern lives in harness/board-line.mjs.
/** The section kept lines go under, at the end of NEXT.md or DONE.md. */
export const UNREADABLE_HEADING = '## UNREADABLE (kept by the harness: fix the format)';
const UNREADABLE_NOTE = '_The harness couldn\'t read these lines as tasks, so it keeps them here instead of dropping them. Rewrite each like a task line ("- [ ] **T-123** [P1] (`builder`) — Title"; it then counts as waiting work), or delete it._';
const MOVES_FILE = path.join(STUDIO_STATE_DIR, 'board-move.json');

/** The cause behind a missing check, without the task-specific parts, so forced tasks with the same cause group. */
const causeOf = (missing) =>
  String(missing || 'unknown')
    .replace(/\bT-\d+\b/g, 'T-…')
    .replace(/\b\d{4}-\d{2}-\d{2}[T ][\d:.]+Z?\b/g, '')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 140);

/**
 * The board: studio/NEXT.md (open work) and studio/DONE.md (finished). Non-enumerable extras: readIds, unreadable
 * ({ next, done }: see UNREADABLE_HEADING), duplicates (ids found open and done). A task moves between the files in two
 * writes, the gaining file first, so a killed agent leaves it in both, never neither; read, it shows once (direction
 * in .studio/board-move.json). A task in both files with no such note counts as done; `task reopen` brings it back.
 */
export function parseNextQueue() {
  const files = readBoardFiles();
  const next = parseQueueText(files.next);
  const doneFile = parseQueueText(files.done, 'done');
  const tasks = { inProgress: next.inProgress, backlog: next.backlog, done: next.done };
  // Older studios kept DONE in NEXT.md: those still count, and move to DONE.md on the next write.
  const seen = new Set(tasks.done.map((t) => t.id));
  for (const t of doneFile.done) if (!seen.has(t.id)) tasks.done.push(t), seen.add(t.id);
  const both = [...new Set([...tasks.inProgress, ...tasks.backlog].map((t) => t.id).filter((id) => seen.has(id)))];
  if (both.length) {
    const moves = readMoves();
    for (const id of both) {
      if (moves[id] === 'open') tasks.done = tasks.done.filter((t) => t.id !== id);
      else for (const sec of ['inProgress', 'backlog']) tasks[sec] = tasks[sec].filter((t) => t.id !== id);
    }
  }
  Object.defineProperty(tasks, 'readIds', { value: new Set([...tasks.inProgress, ...tasks.backlog, ...tasks.done].map((t) => t.id)), enumerable: false });
  Object.defineProperty(tasks, 'unreadable', { value: { next: next.unreadable, done: doneFile.unreadable }, enumerable: false });
  Object.defineProperty(tasks, 'duplicates', { value: both, enumerable: false });
  return tasks;
}

/** Both board files as one consistent snapshot: NEXT.md is read again after DONE.md, and the pair re-read if it changed meanwhile. */
/** The disk-low warning on `task start` (harness/machine.mjs diskWarning; '' when the disk is fine). */
async function startDiskWarning() {
  try { const w = await (await import('./machine.mjs')).diskWarning(); if (w) console.error(`Warning: ${w}.`); } catch {}
}

function readBoardFiles() {
  let next = read(NEXT_FILE);
  let done = null;
  for (let i = 0; i < 5; i++) {
    done = read(DONE_FILE);
    const again = read(NEXT_FILE);
    if (again === next) break;
    next = again;
  }
  return { next, done };
}
function readMoves() {
  try {
    const m = JSON.parse(fs.readFileSync(MOVES_FILE, 'utf8'))?.moves;
    return m && typeof m === 'object' ? m : {};
  } catch {
    return {};
  }
}

function parseQueueText(raw, start = 'backlog') {
  const tasks = { inProgress: [], backlog: [], done: [], unreadable: [] };
  if (raw === null || raw === undefined) return tasks;
  const lines = String(raw).replace(/\r\n/g, '\n').split('\n');
  let section = start;
  let kept = false; // inside the UNREADABLE section: lines already kept (warned about once)
  const seen = { open: new Set(), done: new Set() };

  for (const line of lines) {
    const trimmed = line.trim();
    if (!trimmed) continue;
    if (/^##\s+IN_PROGRESS/i.test(trimmed)) {
      section = 'inProgress';
      kept = false;
      continue;
    }
    if (/^##\s+BACKLOG/i.test(trimmed)) {
      section = 'backlog';
      kept = false;
      continue;
    }
    if (/^##\s+DONE/i.test(trimmed)) {
      section = 'done';
      kept = false;
      continue;
    }
    if (/^##\s+UNREADABLE\b/i.test(trimmed)) {
      section = start;
      kept = true;
      continue;
    }
    if (/^#\s/.test(trimmed) || /^>\s*Managed by\b/i.test(trimmed) || /^_.*_$/.test(trimmed)) continue;

    const m = trimmed.match(TASK_LINE_RE);
    if (m) {
      const [, rawMark, id, priority, , role, title] = m;
      const mark = rawMark.toLowerCase();
      const kind = section === 'done' ? 'done' : 'open';
      if (!seen[kind].has(id)) {
        seen[kind].add(id);
        tasks[section].push({
          id,
          priority: priority.toUpperCase(),
          role: role.trim(),
          title: title.trim(),
          status: section === 'done' || mark === 'x' ? 'done' : section === 'inProgress' || mark === '>' ? 'in_progress' : 'backlog',
        });
        continue;
      }
    }
    // Never dropped: a line the harness can't read (another format, a note, a heading of its own) is kept under
    // UNREADABLE_HEADING and named in a warning.
    tasks.unreadable.push({ line: line.replace(/\s+$/, ''), fresh: !kept });
  }
  return tasks;
}

function formatTaskLine(t, mark) {
  return `- [${mark}] **${t.id}** [${t.priority}] (\`${t.role}\`) — ${t.title}`;
}

const unreadableBlock = (kept) => (kept.length ? [UNREADABLE_HEADING, UNREADABLE_NOTE, ...kept.map((u) => u.line), ''] : []);

/**
 * One agent at a time reads, changes and writes the board (NEXT.md and DONE.md), under a short lock
 * (.studio/locks/board.mutex). Re-entrant; synchronous `fn` only. Every board change goes through here: read inside
 * `fn`, change, writeNextQueue.
 */
export function withBoard(fn) {
  return withFileLock('board', fn, { dir: path.join(STUDIO_STATE_DIR, 'locks'), timeoutMs: Number(process.env.STUDIO_BOARD_LOCK_WAIT_MS || 15000), what: 'The board (studio/NEXT.md)' });
}

/**
 * Every board write re-reads the board first. A task on disk that the caller's snapshot never saw (another agent added
 * it meanwhile) is kept, never overwritten. Runs under the board lock; lines the harness can't read are taken from the
 * file as it is now and kept.
 */
export function writeNextQueue(tasks) {
  withBoard(() => {
    const disk = parseNextQueue();
    if (tasks.readIds) {
      const mine = new Set([...tasks.inProgress, ...tasks.backlog, ...tasks.done].map((t) => t.id));
      for (const sec of ['inProgress', 'backlog', 'done']) {
        for (const t of disk[sec]) if (!mine.has(t.id) && !tasks.readIds.has(t.id)) { tasks[sec].push(t); mine.add(t.id); }
      }
    }
    const moves = disk.duplicates.length ? readMoves() : {};
    const settled = disk.duplicates.filter((id) => !moves[id] && tasks.done.some((t) => t.id === id));
    writeNextQueueRaw(tasks, disk.unreadable);
    if (settled.length) {
      console.warn(`[board] ${settled.join(', ')} ${settled.length === 1 ? 'was' : 'were'} in both studio/NEXT.md and studio/DONE.md; kept as done (to reopen: npm run task -- reopen <ID> --reason "...")`);
      try { emitEvent({ type: 'board.settled', agent: actor(), status: 'warn', msg: `${settled.join(', ')}: in both studio/NEXT.md and studio/DONE.md with no record of a move; kept as done` }); } catch { /* the warning above stands */ }
    }
  });
}

function renderNext(tasks, kept) {
  return [
    '# Studio Task Queue (`studio/NEXT.md`)',
    '',
    '> Managed by `node harness/task.mjs`. One line per task so agents and the Zero-Token HUB can parse it without context bloat.',
    '',
    '## IN_PROGRESS',
    ...(tasks.inProgress.length
      ? tasks.inProgress.map((t) => formatTaskLine(t, '>'))
      : ['_No task currently in progress. Run `node harness/task.mjs next`._']),
    '',
    '## BACKLOG',
    ...(tasks.backlog.length
      ? tasks.backlog.map((t) => formatTaskLine(t, ' '))
      : ['_Backlog is empty._']),
    '',
    '## DONE',
    `_${tasks.done.length ? `${tasks.done.length} finished task${tasks.done.length === 1 ? ' is' : 's are'}` : 'Finished tasks are'} in \`studio/DONE.md\` (newest first). This file keeps only open work._`,
    '',
    ...unreadableBlock(kept),
  ].join('\n');
}
function renderDone(done, kept) {
  return [
    '# Finished tasks (`studio/DONE.md`)',
    '',
    '> Managed by `node harness/task.mjs`. Newest first. Open work is in `studio/NEXT.md`; agents don\'t need to read this file.',
    '',
    '## DONE',
    ...(done.length ? done.map((t) => formatTaskLine(t, 'x')) : ['_No completed tasks yet._']),
    '',
    ...unreadableBlock(kept),
  ].join('\n');
}

function writeNextQueueRaw(tasks, kept = { next: [], done: [] }) {
  const wasNext = read(NEXT_FILE);
  let wasDone = read(DONE_FILE);
  // A board file changed by something other than the harness since its last write (a hand edit) is a detected
  // workaround (harness/workaround.mjs); every write is stamped first. Under the board lock; never a refusal.
  try { checkStamped(NEXT_FILE, { text: wasNext }); checkStamped(DONE_FILE, { text: wasDone }); } catch { /* evidence only */ }
  const put = (file, text) => { try { stampWrite(file, text); } catch { /* the write goes ahead unstamped */ } writeAtomic(file, text); };
  const onDisk = { next: parseQueueText(wasNext), done: parseQueueText(wasDone, 'done') };
  const nextOpen = new Set([...onDisk.next.inProgress, ...onDisk.next.backlog].map((t) => t.id));
  const inDoneFile = new Set(onDisk.done.done.map((t) => t.id));
  const open = [...tasks.inProgress, ...tasks.backlog];
  // The file that gains a task is written first; the one that loses it last. A move both ways in
  // one write (one task done, another reopened) first writes DONE.md still holding the reopened one.
  const toDone = tasks.done.filter((t) => !inDoneFile.has(t.id)).map((t) => t.id);
  const toOpen = open.filter((t) => inDoneFile.has(t.id)).map((t) => t.id);
  const moves = {};
  for (const id of toDone) if (nextOpen.has(id)) moves[id] = 'done';
  for (const id of toOpen) moves[id] = 'open';
  const moving = Object.keys(moves).length > 0;
  if (moving) writeAtomic(MOVES_FILE, `${JSON.stringify({ moves, at: new Date().toISOString(), pid: process.pid })}\n`, { fsync: false });
  if (toDone.length) {
    const first = renderDone([...tasks.done, ...onDisk.done.done.filter((t) => toOpen.includes(t.id))], kept.done);
    if (first !== wasDone) put(DONE_FILE, first);
    wasDone = first;
  }
  // Replaced whole (temp file + rename): an agent reading mid-write saw half a board ("Task not found").
  put(NEXT_FILE, renderNext(tasks, kept.next));
  const doneText = renderDone(tasks.done, kept.done);
  if (wasDone !== doneText) put(DONE_FILE, doneText);
  if (moving || fs.existsSync(MOVES_FILE)) try { fs.rmSync(MOVES_FILE, { force: true }); } catch { /* stale notes only matter for a task in both files */ }
  const fresh = [...kept.next.filter((u) => u.fresh).map((u) => ['studio/NEXT.md', u.line]), ...kept.done.filter((u) => u.fresh).map((u) => ['studio/DONE.md', u.line])];
  if (fresh.length) {
    const list = fresh.map(([f, l]) => `${f}: ${l.length > 120 ? `${l.slice(0, 117)}...` : l}`);
    console.warn(`[board] ${fresh.length} line${fresh.length === 1 ? '' : 's'} on the board ${fresh.length === 1 ? 'isn\'t a task' : 'aren\'t tasks'} the harness can read; kept under "${UNREADABLE_HEADING}" at the end of the file:\n${list.map((l) => `  ${l}`).join('\n')}`);
    try { emitEvent({ type: 'board.unreadable', agent: actor(), to: 'producer', status: 'warn', target: fresh[0][0], msg: `Kept ${fresh.length} board line(s) the harness can't read under "## UNREADABLE" (fix their format): ${list.join(' | ')}`.slice(0, 600) }); } catch { /* the warning above stands */ }
  }
}

/**
 * studio/CURRENT_TASK.md is imported into every Claude Code session's context by CLAUDE.md, ahead of the launch prompt,
 * so rewriting it from launched sessions made each prompt differ (a prompt-cache miss). It is one agent's checkpoint,
 * so a launched session (STUDIO_ROLE set by the launcher) leaves it alone.
 * STUDIO_CURRENT_TASK_FILE: auto (the default: hand-run sessions only), on (every session), off (never).
 */
export function currentTaskWrites(env = process.env) {
  const v = String(env.STUDIO_CURRENT_TASK_FILE || 'auto').toLowerCase();
  if (/^(off|0|false|no|never)$/.test(v)) return false;
  if (/^(on|1|true|yes|always)$/.test(v)) return true;
  return !String(env.STUDIO_ROLE || '').trim();
}

export function syncCurrentTaskCheckpoint(activeTask, note = '') {
  if (!currentTaskWrites()) return;
  const ts = new Date().toISOString();
  const content = `# Active Session State (\`studio/CURRENT_TASK.md\`)

## CHECKPOINT
- **Timestamp**: ${ts}
- **Active Task ID**: ${activeTask ? activeTask.id : 'NONE'}
- **Assigned Role**: \`${activeTask ? activeTask.role : 'producer'}\`
- **Priority**: ${activeTask ? activeTask.priority : 'N/A'}
- **Summary**: ${activeTask ? activeTask.title : 'Idle — waiting for next task from studio/NEXT.md'}

## STATUS
- **Phase**: ${activeTask ? 'IN_PROGRESS' : 'READY'}
- **Last Note**: ${note || (activeTask ? 'Task started via harness/task.mjs' : 'Ready to pull from studio/NEXT.md')}
`;
  writeAtomic(CURRENT_TASK_FILE, content, { fsync: false });
}

export const HANDOFF_DIR = path.join(REPO_ROOT, 'studio', 'handoffs');
const handoffFile = (id) => path.join(HANDOFF_DIR, `${id}.md`);

export function readTaskHandoff(taskId) {
  try {
    return fs.readFileSync(handoffFile(taskId), 'utf8');
  } catch {
    return null;
  }
}

/** The studio-wide stop: while it is on, no task can be started. Agents finish their step, hand back and wait. */
export const STOP_FILE = path.join(STUDIO_STATE_DIR, 'STOP.json');
/**
 * The stop, or null when the studio runs. A STOP file that exists but can't be read (half written, or held by another
 * program) counts as stopped: failing open let tasks start during a stop.
 */
export function readStop() {
  let raw;
  try {
    raw = fs.readFileSync(STOP_FILE, 'utf8');
  } catch (err) {
    if (err.code === 'ENOENT' || err.code === 'ENOTDIR') return null;
    raw = null;
  }
  try {
    const s = JSON.parse(raw);
    if (s && typeof s === 'object') return s;
  } catch { /* torn or empty */ }
  return { by: 'unknown', reason: 'the stop file .studio/STOP.json is there but unreadable (half-written?), so the studio counts as stopped', at: null, unreadable: true };
}
export function setStop(by = 'owner', reason = '') {
  const s = { by, reason: String(reason || '').slice(0, 300), at: new Date().toISOString() };
  writeJson(STOP_FILE, s);
  emitEvent({ type: 'studio.stopped', agent: by, to: 'producer', status: 'blocked', msg: `Studio stopped by ${by}${s.reason ? `: ${s.reason}` : ''}. No new tasks start until it resumes.` });
  return s;
}
export function clearStop(by = 'owner') {
  const was = readStop();
  fs.rmSync(STOP_FILE, { force: true });
  if (was) emitEvent({ type: 'studio.resumed', agent: by, to: 'producer', msg: `Studio resumed by ${by}` });
  return was;
}

const PRI = { P0: 0, P1: 1, P2: 2, P3: 3 };
/**
 * The next task for one agent: what it already holds, else the most urgent unclaimed task for its
 * role (or with no role), never another agent's work in progress.
 */
export function nextFor({ role = null, agent = null } = {}, q = parseNextQueue()) {
  const held = agent ? q.inProgress.find((t) => lockStatus(`task:${t.id}`).lock?.owner === agent) : null;
  if (held) return { task: held, held: true };
  let evs = null;
  const open = q.backlog
    .map((t, i) => [t, i])
    // One verdict (harness/attempts.mjs eligibility: holds, budget, round cap), so next stops offering what start
    // refuses; a task whose last failed hand-back met an unchanged blocker is offered last.
    .filter(([t]) => !lockStatus(`task:${t.id}`).locked && (!role || t.role === role || !t.role) && !eligibility(t.id, { q, agent, role: role || process.env.STUDIO_ROLE || null, events: (evs ||= readRecentEvents(20000)) }) && !liveOwner(t.id, agent, (evs ||= readRecentEvents(20000)), { waiting: true }))
    .map(([t, i]) => [t, i, (() => { try { return sameBlocker(t.id, { done: new Set((q.done || []).map((x) => x.id)) }).same ? 1 : 0; } catch { return 0; } })()])
    .sort((a, b) => a[2] - b[2] || (PRI[a[0].priority] ?? 9) - (PRI[b[0].priority] ?? 9) || a[1] - b[1]);
  // 2.85 (f): a startable vision fix (harness/vision-fix.mjs) goes before every other waiting task of the role.
  const vf = (() => { try { return visionFixIds(evs || readRecentEvents(20000)); } catch { return new Set(); } })();
  const ordered = vf.size ? visionFirst(open, (x) => vf.has(x[0].id)) : open;
  return { task: ordered[0]?.[0] || null, held: false };
}

/** Everything known about one task, for agents and people: status, owner, meta, hand-off notes, checklist. */
export function showTask(taskId, q = parseNextQueue()) {
  const lane = q.inProgress.some((t) => t.id === taskId) ? 'in progress' : q.backlog.some((t) => t.id === taskId) ? 'waiting' : q.done.some((t) => t.id === taskId) ? 'done' : null;
  if (!lane) return null;
  const task = [...q.inProgress, ...q.backlog, ...q.done].find((t) => t.id === taskId);
  const events = readRecentEvents(50000).filter((e) => e.task === taskId);
  const meta = events.find((e) => e.type === 'task.added')?.meta || {};
  const handoff = path.join(HANDOFF_DIR, `${taskId}.md`);
  const check = lane === 'done' ? null : checkDone(task);
  // Why the supervisor is not starting it: the refusal it keeps skipping the task for (.studio/start-backoff.json).
  let startBackoff = null;
  try {
    const e = JSON.parse(fs.readFileSync(path.join(STUDIO_STATE_DIR, 'start-backoff.json'), 'utf8'))?.tasks?.[taskId];
    if (e && Number(e.until) > Date.now()) startBackoff = { why: e.text || e.reason || 'unknown', refused: e.count, skippedUntil: new Date(e.until).toISOString(), minutesLeft: Math.max(1, Math.round((e.until - Date.now()) / 60000)) };
  } catch { startBackoff = null; }
  return {
    ...task,
    lane,
    ...(startBackoff ? { startBackoff } : {}),
    ...(lane !== 'done' && stackLine(taskId, q) ? { stack: stackLine(taskId, q) } : {}), // 3.00 (k): built on a queued lane
    type: taskType(task),
    owner: lockStatus(`task:${taskId}`).lock?.owner || null,
    ...doneWhenShown(taskId),
    meta,
    history: events.slice(-12).map((e) => `${String(e.ts).slice(0, 16)} ${e.type} ${e.agent}: ${e.msg}`),
    handoff: fs.existsSync(handoff) ? fs.readFileSync(handoff, 'utf8') : null,
    brief: fs.existsSync(path.join(STUDIO_STATE_DIR, 'briefs', `${taskId}.md`)) ? `.studio/briefs/${taskId}.md` : null,
    checklist: check ? check.checks.map((c) => `[${c.ok ? 'x' : ' '}] ${c.label}${c.ok ? '' : `: ${c.why}`}`) : null,
    // 2.98 (c): the task's own list (task checklist): "7 of 12 done" and one line an item.
    ...(itemsOf(taskId).length ? { items: { progress: progress(itemsOf(taskId)), lines: itemLines(itemsOf(taskId)), ...(splitLine(taskId) ? { advice: splitLine(taskId) } : {}) } } : {}),
    // 2.85 (f): the vision card its brief carries (kind, words, the pillar or layer), and whether it is a vision fix.
    vision: (() => { try { const v = visionFor(task); return v.card ? { kind: v.card.kind, words: v.card.words, ...(v.card.pillar ? { pillar: v.card.pillar } : {}), ...(v.card.layer ? { layer: v.card.layer } : {}), ...(v.reviewed ? { reviewed: v.reviewed } : {}) } : null; } catch { return null; } })(),
    visionFix: (() => { try { return visionFixIds(readRecentEvents(50000)).has(taskId); } catch { return Boolean(meta.visionFix); } })(),
  };
}

/** 3.40 (q): a task's done-condition and its state, for task show and task list. */
function doneWhenShown(taskId, h = readHolds()[taskId] || {}) {
  return {
    ...(h.doneWhen ? { doneWhen: { ...h.doneWhen, enforced: doneGateOn() ? 'yes: run on the landed tree before it closes (STUDIO_DONE_GATE is on unless it says off)' : 'no: stored, not enforced (STUDIO_DONE_GATE is off)' } } : {}),
    ...(h.doneFailing ? { state: 'landed, done-condition failing', doneFailing: h.doneFailing } : {}),
  };
}

/**
 * Another agent's claim on this task ran out while that agent is still at work on it (harness/busy.mjs claimActive:
 * active in the last STUDIO_CLAIM_ACTIVE_MIN, or its lane copy holds the task's unlanded commits). Returns that
 * claimActive result, or null. Asked by the flow pass, the watcher, the supervisor and a builder's own `task start`.
 */
export function liveOwner(taskId, agent, events = null, { waiting = false } = {}) {
  try {
    const evs = events || readRecentEvents(20000);
    // A waiting task counts only when the harness handed it back from that owner (orphaned); a cut-off hand-back is anyone's.
    if (waiting && !claimOwner(taskId, evs)?.orphaned) return null;
    const a = claimActive(taskId, { root: mainRoot(), orphaned: true, events: evs, asker: agent }); // 2.76.0 (B-90): never its own copy
    return a.busy && a.owner && a.owner !== agent ? a : null;
  } catch { return null; }
}

export function startTask(taskId, agent = null, { model = null, force = false, dryRun = false } = {}) {
  // dryRun runs every check below and changes nothing: no event, no budget park, no claim, no board write.
  const say = (e) => { if (!dryRun) emitEvent(e); };
  if (!agent) return { error: 'owner-required', message: 'Pass --agent <unique-name> so the task lock has an owner.' };
  // A session the launcher started on a task works only that task (harness/task-pin.mjs); --force too.
  const pinWhy = pinRefusal(taskId, { action: 'start' });
  if (pinWhy) return { error: 'pinned', message: pinWhy };
  const stop = readStop();
  if (stop) return { error: 'stopped', message: `The studio is stopped (by ${stop.by}${stop.reason ? `: ${stop.reason}` : ''}). Don't start work: finish or hand back what you hold (task pause <ID> --note "..."), then wait. A person resumes it with: npm run task -- resume --by <name>` };
  // Dependencies, parking and a stop's cooldown (harness/task-hold.mjs). Work already in progress may continue.
  const held = holdReason(taskId, parseNextQueue(), Date.now(), undefined, process.env.STUDIO_ROLE || null);
  if (held && !force) {
    // 2.95 (d): a queued branch that waits for another task is refused even when the task is in progress.
    const qh = queuedHeldWhy(taskId, parseNextQueue());
    if (qh) return { error: 'held', message: startRefusalWords(taskId, { kind: 'held', why: qh }) };
  }
  if (held && !force && !parseNextQueue().inProgress.some((t) => t.id === taskId)) return { error: 'held', message: startRefusalWords(taskId, { kind: 'held', why: held }) }; // 2.84: the launcher says the same words
  // A task in progress whose lane is queued for the merge train is its lane agent's until it lands or leaves the queue
  // (--force: a person).
  if (!force) {
    let tq = null;
    try { tq = JSON.parse(fs.readFileSync(path.join(STUDIO_STATE_DIR, 'train', 'queue.json'), 'utf8')).find((e) => e?.task === taskId) || null; } catch {}
    const mine = lockStatus(`task:${taskId}`).lock?.owner === agent;
    if (tq && tq.agent && tq.agent !== agent && !mine) {
      say({ type: 'task.lock_denied', agent, task: taskId, status: 'blocked', msg: `Task ${taskId}: queued for the merge train (lane of ${tq.agent})` });
      return { error: 'queued', message: `${taskId} can't start: its lane (${tq.agent}, ${tq.branch || 'its branch'} at ${String(tq.head || '').slice(0, 8)}) is queued for the merge train${tq.released ? ` and released by ${tq.released.by}` : ''}; it lands with the next train. Pick another task (npm run task -- next); npm run task -- train leave ${taskId} --by <name> takes it out of the queue first.` };
    }
  }
  // A task that used its budget (sessions, claimed minutes, tokens; harness/task-budget.mjs) is parked and refused,
  // even on a re-claim: re-claiming is how a task loops.
  const overWhy = dryRun ? (() => { const b = overBudgetOf(taskId); return b.over ? b.why : ''; })() : stopIfOverBudget(taskId, { by: 'budget' });
  if (overWhy) return { error: 'over-budget', message: `${taskId} can't start: ${overWhy}` };
  // Handed back by the two-round cap in this agent's session: no third attempt here (harness/round-cap.mjs).
  const capWhy = force ? '' : capRefusal(taskId, agent);
  if (capWhy) { say({ type: 'task.lock_denied', agent, task: taskId, status: 'blocked', msg: `Task ${taskId}: refused by the round cap` }); return { error: 'round-cap', message: `${taskId} can't start: ${capWhy}.` }; }
  // A claim that ran out under an owner still at work is that owner's (--force: a person reassigns it).
  if (!force && !lockStatus(`task:${taskId}`).locked) {
    const live = liveOwner(taskId, agent, null, { waiting: !parseNextQueue().inProgress.some((t) => t.id === taskId) });
    if (live) {
      say({ type: 'task.lock_denied', agent, task: taskId, status: 'blocked', msg: `Task ${taskId}: ${live.why}` });
      return { error: 'locked', lock: { owner: live.owner }, message: `${taskId} is ${live.owner}'s: ${live.why}. Pick another task (npm run task -- next); a person can reassign it with --force.` };
    }
  }
  if (dryRun) {
    const cur = lockStatus(`task:${taskId}`);
    if (cur.locked && cur.lock?.owner !== agent) return { error: 'locked', lock: cur.lock, message: `Task ${taskId} is claimed by ${cur.lock.owner}. Pick another task.` };
    const q0 = parseNextQueue();
    const t0 = q0.inProgress.find((t) => t.id === taskId) || q0.backlog.find((t) => t.id === taskId) || null;
    if (!t0) return null;
    return { ...t0, dryRun: true, owner: agent, was: q0.inProgress.some((t) => t.id === taskId) ? 'in progress' : 'waiting' };
  }
  const lockRes = claim(`task:${taskId}`, agent);
  if (!lockRes.ok) {
    if (lockRes.reason === 'owner-required') return { error: 'owner-required', message: lockRes.message };
    emitEvent({ type: 'task.lock_denied', agent, task: taskId, status: 'blocked', msg: lockRes.lock?.owner ? `Task ${taskId} already claimed by ${lockRes.lock.owner}` : `Task ${taskId}: ${lockRes.message || 'claim refused'}` });
    return { error: 'locked', lock: lockRes.lock || null, ...(lockRes.message ? { message: lockRes.message } : {}) };
  }

  // The move to IN_PROGRESS is read, made and written under the board lock. If anything fails there (board lock busy,
  // EPERM/EACCES on Windows, a full disk), a claim this call made is released; a claim the agent already held is kept.
  let target = null;
  let moved = false;
  try {
    withBoard(() => {
      const q = parseNextQueue();
      target = q.inProgress.find((t) => t.id === taskId) || null;
      if (!target) {
        const idx = q.backlog.findIndex((t) => t.id === taskId);
        if (idx === -1) return;
        [target] = q.backlog.splice(idx, 1);
        target.status = 'in_progress';
        q.inProgress.unshift(target);
      }
      writeNextQueue(q);
      moved = true;
    });
  } catch (err) {
    if (!lockRes.reused) { try { release(`task:${taskId}`, agent); } catch { /* the watcher frees it (claim on a waiting task) */ } }
    if (err.code === 'ELOCKBUSY') return { error: 'busy', message: err.message };
    emitEvent({ type: 'task.lock_denied', agent, task: taskId, status: 'blocked', msg: `Task ${taskId}: the board couldn't be updated (${err.code || err.message}); claim released` });
    return { error: 'board', message: `${taskId} wasn't started: the board (studio/NEXT.md) couldn't be updated (${err.code && !String(err.message || '').startsWith(err.code) ? `${err.code}: ` : ''}${String(err.message || err).slice(0, 200)}). ${lockRes.reused ? 'Your claim is kept.' : 'The claim was released.'} Nothing else changed: run the command again in a moment.` };
  }
  if (!target || !moved) {
    release(`task:${taskId}`, agent); // not on the board (or not waiting): no claim on it either
    return null;
  }
  let carried = null;
  let mixedSkipped = null;
  if (inLaneCopy()) {
    catchUp();
    const cx = carryTaskBranchEx(target.id);
    carried = cx.carried;
    mixedSkipped = cx.mixed?.line || null;
  }
  syncCurrentTaskCheckpoint(target, `Started ${target.id} (${target.role}) — owner ${agent}`);
  const handoff = readTaskHandoff(target.id);
  // The commit the work starts from, for the size ratchet (harness/done-check.mjs sizeGrowth).
  const head = spawnSync('git', ['rev-parse', 'HEAD'], { windowsHide: true, cwd: REPO_ROOT, encoding: 'utf8' }).stdout?.trim() || null;
  // 2.85 (f): which vision card the brief carries ('pillar' | 'layer' | 'port' | null) and whether the task is player-facing
  // (build, change, bug or system work, not tooling), for the scorecard's "Briefs with a vision card" line.
  const vis = (() => { try { const ty = taskType(target); const m = readRecentEvents(20000).filter((e) => e.type === 'task.added' && e.task === target.id).pop()?.meta || {}; return { visionCard: visionFor(target).card?.kind || null, playerFacing: PLAYER_TYPES.has(ty) && !m.infra && !m.prototype }; } catch { return { visionCard: null, playerFacing: false }; } })();
  emitEvent({ type: 'task.start', agent, model, task: target.id, status: 'editing', msg: `${handoff ? 'Picked up' : 'Started'} ${target.id}: ${target.title}`, meta: { ...(head ? { head } : {}), ...vis } });
  try { if (!readBaseline(target.id)) recordBaseline(target.id); } catch {}
  try { adviseSplit(target.id); } catch { /* advice only */ }
  let brief = null;
  try {
    brief = writeFocus(target.id, agent)?.file || null;
  } catch {
  }
  const research = researchAtStart(target);
  return { ...target, owner: agent, ...(brief ? { brief } : {}), ...(handoff ? { handoff } : {}), ...(carried ? { carried } : {}), ...(mixedSkipped ? { mixedSkipped } : {}), ...(research ? { research } : {}) };
}

/** A research task's write-up template (harness/research.mjs). */
function researchAtStart(target) {
  try {
    if (taskType(target) !== 'research') return null;
    const rel = ensureResearchTemplate(target);
    return rel || researchRel(target.id);
  } catch { return null; }
}

/**
 * Who is acting. --agent first, then the lane copy's own name (<main>/.lanes/<agent>), and only then
 * STUDIO_LOCK_OWNER (a shared tool gateway can hand every shell the same inherited value).
 */
export function whoAmI(flags = {}, root = REPO_ROOT, env = process.env) {
  if (typeof flags.agent === 'string' && flags.agent) return flags.agent;
  const m = String(root).replace(/\\/g, '/').match(/\/\.lanes\/([^/]+)$/);
  if (m) {
    if (env.STUDIO_LOCK_OWNER && env.STUDIO_LOCK_OWNER !== m[1]) console.error(`[task] STUDIO_LOCK_OWNER=${env.STUDIO_LOCK_OWNER} doesn't match this lane copy (${m[1]}); acting as ${m[1]}. Pass --agent to be explicit.`);
    return m[1];
  }
  return env.STUDIO_LOCK_OWNER || null;
}

/** Task types that are code work; their uncommitted game files are refused even with no claimed paths. */
const CODE_TYPES = ['change', 'chore', 'bug', 'system', 'balance', 'fun'];

/**
 * Only the lock owner can finish a claimed task, and only once the done-check for its type passes
 * (harness/done-check.mjs). force skips both; a skipped check is logged and the Producer gets a P1 task to run it.
 */
export function completeTask(taskId, note = '', agent = null, { force = false, reason = '', acceptedBy = '', noop = '', checkOnly = false, trainCheck = false, unityTrainCheck = false, claims = [], trainForce = false } = {}) {
  // TrainCheck runs every check task done runs before the game's checks (board, done-check, the committed lane copy,
  // protected files, secrets, hooks, weakened tests) and stops there: nothing is closed or landed. The merge train
  // (harness/train.mjs) lands the lane after ONE full verify of main + the lanes, which stands for the game's checks.
  // Never forced, except a forced done with a force approval on file (trainForce), so a tier-C lane can be forced past
  // its done check there.
  if (trainCheck && force && !trainForce) return { error: 'train-force', message: 'A forced done goes through the merge train only with a force approval on file (npm run approve -- force <ID> --reason "…"); run it without --train (STUDIO_TRAIN=off), or record the approval first.' };
  // A builder in a lane copy (.lanes/<agent>) launched without STUDIO_MAIN_ROOT would be "done" with its work never
  // merged. Refuse, forced or not.
  if (/[\\/]\.lanes[\\/][^\\/]+$/.test(REPO_ROOT) && !inLaneCopy()) {
    return { error: 'no-main-root', message: `This is a lane copy (${REPO_ROOT}) but STUDIO_MAIN_ROOT isn't set, so task done can't merge your work into the studio's branch. Relaunch with STUDIO_MAIN_ROOT=<the main checkout>, or run task done there. Nothing was closed.` };
  }
  const lock = lockStatus(`task:${taskId}`);
  // 2.85: the harness's own look at a held task (--check with STUDIO_DONE_PROBE=1) reads the checks whoever holds the claim; it closes nothing.
  if (lock.locked && lock.lock.owner !== agent && !force && !(checkOnly && process.env.STUDIO_DONE_PROBE === '1')) {
    return { error: 'locked', lock: lock.lock, message: `Task ${taskId} is claimed by ${lock.lock.owner}. Finish it as that owner or pass --force.` };
  }
  let q = parseNextQueue();
  let idx = q.inProgress.findIndex((t) => t.id === taskId);
  let target = null;
  if (idx !== -1) {
    [target] = q.inProgress.splice(idx, 1);
  } else {
    idx = q.backlog.findIndex((t) => t.id === taskId);
    if (idx !== -1) [target] = q.backlog.splice(idx, 1);
  }
  if (!target) return null;
  // 2.98 (c): a sliced task closes here only with --final (a train landing makes it a slice instead: closeTrainTask).
  const keep = !checkOnly && !trainCheck && !unityTrainCheck && landingKeepsOpen(target.id, { done: new Set(q.done.map((t) => t.id)) });
  if (keep) return { error: 'checklist', message: `${target.id} is not done: ${keep}. Check items off (npm run task -- checklist ${target.id} done "<item>"), skip one with --why, queue this work as a slice (task done ${target.id} --train), or close it now with --final. Nothing was closed.` };
  if (!checkOnly && !trainCheck && !unityTrainCheck) note = [note, finalNote(target.id)].filter(Boolean).join('; ');
  // A "Golden-Reason:" line git doesn't read as a trailer (right under the subject, mid-body) is refused here, before
  // the train would hand the lane back (harness/trailers.mjs).
  if (!force) {
    try {
      const lane = inLaneCopy();
      const start = lane ? mainBranchOf(mainRoot()) : taskBase(target.id);
      // 2.85 (B-138): from the main checkout taskBase..HEAD is every commit that landed since the task started (a
      // Director's board commit blocked every task's done): only the task's own commits are judged there (trailers.mjs
      // ownCommitOf: its Studio-Task, else an agent that claimed it or a subject that starts with its id). In a lane copy
      // the lane's commits ahead of main are all its own, as before. The train's own gate still judges goldens.
      let only = null;
      if (!lane) {
        const owners = new Set(readRecentEvents(20000).filter((e) => e.task === target.id && e.type === 'task.start' && e.agent).map((e) => e.agent));
        if (lock.locked && lock.lock?.owner) owners.add(lock.lock.owner);
        if (agent) owners.add(agent);
        only = ownCommitOf(target.id, [...owners]);
      }
      const found = start ? misplacedTrailers(REPO_ROOT, start, 'HEAD', 'Golden-Reason', { only }) : [];
      if (found.length) {
        const why = misplacedTrailerText(found, 'Golden-Reason');
        emitEvent({ type: 'task.not_done', agent: agent || target.role, task: target.id, status: 'blocked', msg: `${target.id} not done yet: ${why}`.slice(0, 600) });
        return { error: 'trailer-misplaced', message: `${target.id} is not done: ${why}` };
      }
    } catch { /* a check that can't run never blocks */ }
  }

  // An engine pass whose work lives in the engine's own repo: the studio-repo checks don't judge it; its done check
  // looks at its branch there and its engine's land run is its verify.
  const extEngine = (() => { try { const r = engineTaskOf(target.id); return r && engineRepo(r.engine) ? r : null; } catch { return null; } })();

  // studio/ in a lane copy is main's: uncommitted changes to main's studio config don't land with the lane. Said
  // loudly, never a refusal.
  if (inLaneCopy()) {
    try {
      const warn = laneConfigWarning(target.id, mainRoot(), startedAt(target.id));
      if (warn) { console.warn(`[done] ${warn}`); if (!checkOnly) emitEvent({ type: 'lane.studio_config', agent: agent || target.role, task: target.id, to: 'producer', status: 'warn', msg: `${target.id}: ${warn}`.slice(0, 600) }); }
    } catch { /* a note only */ }
  }

  // A build task must change code: zero code changes since the task started are refused unless the task is marked
  // no-op with a reason (task done <ID> --no-op "<why>").
  if (!force && !extEngine && target.role === 'builder' && ['change', 'chore', 'system', 'bug', 'fun', 'balance'].includes(taskType(target)) && process.env.STUDIO_DONE_NOOP !== 'allow') {
    if (noop && String(noop).trim().length >= 10) {
      emitEvent({ type: 'task.noop', agent: agent || target.role, task: target.id, msg: `${target.id} closed as no-op: ${String(noop).trim().slice(0, 300)}` });
      note = `${note ? `${note}; ` : ''}no-op: ${String(noop).trim().slice(0, 200)}`;
    } else {
      // From the FIRST start since the task was last done/reopened (taskBase), not the newest, so a re-claim after a
      // hand-back doesn't reset the baseline. In a lane copy, the lane's unlanded commits count too.
      const start = taskBase(target.id);
      if (start) {
        const isCode = (f) => f && !/^(studio|\.studio|\.lanes|qa\/reports)\//.test(f) && !isEngineChurn(f);
        const committed = spawnSync('git', ['diff', '--name-only', `${start}..HEAD`], { windowsHide: true, cwd: REPO_ROOT, encoding: 'utf8' });
        const working = spawnSync('git', ['status', '--porcelain'], { windowsHide: true, cwd: REPO_ROOT, encoding: 'utf8' });
        const lane = (() => { try { return laneDiff()?.changed || []; } catch { return []; } })();
        if (committed.status === 0) {
          const files = [...committed.stdout.split('\n'), ...(working.stdout || '').split('\n').filter((l) => l.length > 3).map((l) => l.slice(3)), ...lane].filter(isCode);
          if (!files.length) {
            emitEvent({ type: 'task.not_done', agent: agent || target.role, task: target.id, status: 'blocked', msg: `${target.id} not done yet: no code changed since it started` });
            return { error: 'no-change', message: `${target.id} is a build task and no code changed since it started (${String(start).slice(0, 7)}). Make the change and commit it, or, if the work truly is already there, close it with: task done ${target.id} --no-op "<what already does it, and where>".` };
          }
        }
      }
    }
  }

  // A render task (Godot, graphics, scene ...) needs a passing visual result (before/after captures from fixed cameras,
  // not blank, not near-identical): harness/verdict-split.mjs + harness/visual-proof.mjs.
  const vTrack = !force && process.env.STUDIO_VISUAL_GATE !== 'off' ? readRecentEvents(20000).filter((e) => e.type === 'task.added' && e.task === target.id).pop()?.meta?.track : null;
  const vGate = !force && process.env.STUDIO_VISUAL_GATE !== 'off' ? visualGate({ ...target, track: vTrack }) : { on: false, note: '' };
  if (vGate.note) console.warn(`[done] ${vGate.note}`); // 2.79.1 (d): no capture command here: the gate is off by itself, said once
  if (vGate.on) {
    const track = vTrack;
    const vs = summarizeVerdict(target.id, { ...target, track });
    if (vs.renderBy === 'owner' || (vs.renderBy === 'evidence' && vs.renderWhy)) {
      const line = vs.renderBy === 'owner' ? vs.renderWhy : `visual proof ${vs.render ? 'needed' : 'not needed'}: ${vs.renderWhy}`;
      console.warn(`[done] ${line}`);
      if (!checkOnly && !vs.render) emitEvent({ type: 'task.visual_skipped', agent: agent || target.role, task: target.id, msg: `${target.id}: ${line}`.slice(0, 400), meta: { by: vs.renderBy } });
    }
    if (vs.warn) { console.warn(`[done] WARN ${target.id} ${vs.warn}`); if (!checkOnly) emitEvent({ type: 'task.visual_recommended', agent: agent || target.role, task: target.id, status: 'warn', msg: `${target.id} ${vs.warn}`.slice(0, 400) }); }
    if (!vs.ok) {
      emitEvent({ type: 'task.not_done', agent: agent || target.role, task: target.id, status: 'blocked', msg: `${target.id} not done yet: ${vs.why.slice(0, 200)}` });
      return { error: 'visual', verdict: vs, message: `${target.id} is not done: ${vs.why}\nChecked: ${vs.passed.join(', ') || 'nothing'}; unchecked: ${vs.unchecked.join(', ') || 'none'}.` };
    }
  }

  const check = checkDone(target, undefined, { noop: noop && String(noop).trim().length >= 10 });
  // Said-vs-did (harness/said-vs-did.mjs), only when the builder makes a claim (--claim "<command> => <last line>").
  // The note's file claims are diffed against the task's commits and edits; the command is re-run on the closing path
  // only (--check and the train's lane check skip it). A mismatch is review.verdict {claim-mismatch}, label `claim`.
  if (!force && claims.length) {
    let judged = null;
    try { judged = judgeClaims(target.id, { claims, note, base: taskBase(target.id) || null, rerun: !checkOnly && !trainCheck && !unityTrainCheck && !/^(off|0|false|no)$/i.test(String(process.env.STUDIO_CLAIMS || '')) }); } catch { judged = null; }
    if (judged && !judged.ok) {
      if (!checkOnly) recordClaimVerdict(target.id, judged, { agent: agent || target.role });
      emitEvent({ type: 'task.not_done', agent: agent || target.role, task: target.id, status: 'blocked', msg: `${target.id} not done yet: claim: ${judged.mismatches[0]}`.slice(0, 600) });
      return { error: 'claim', claims: judged, message: [`${target.id} is not done: what the note says does not match what the harness sees.`, ...claimLines(judged), 'Fix the work or the note (the claim is checked again at the next done); a claim the harness cannot re-run is listed with "?" and never counts as green.'].join('\n') };
    }
    if (judged?.unverifiable?.length) for (const u of judged.unverifiable) console.warn(`[done] claim not verifiable: ${u}`);
    if (judged) check.claims = judged.results.map((r) => ({ cmd: r.cmd || null, verdict: r.verdict }));
  }
  // 2.85 (g): a file the note says it made or changed that exists in neither the lane nor main: a warning and an event, never a refusal.
  if (!checkOnly && note) {
    const gone = noteMissingPaths(note, [REPO_ROOT, mainRoot()]);
    for (const p of gone.slice(0, 5)) console.warn(`[done] WARN ${noteMissingLine(p)}`);
    recordNoteUnverified(target.id, gone, { agent: agent || target.role, where: 'task done' });
  }
  // 2.85 (g): the rules-no-test note waits while another check refuses, so the refusal's first line still names that check (2.60.1).
  for (const w of (check.warnings || []).filter((x) => !(/^rules-no-test:/.test(String(x)) && !check.ok && !force))) {
    console.warn(`[done] WARN ${w}`);
    emitEvent({ type: 'task.warn', agent: agent || target.role, task: target.id, status: 'warn', msg: `${target.id}: WARN ${w}`.slice(0, 400) });
  }
  for (const n of check.notes || []) {
    console.warn(`[done] note: ${n} (STUDIO_REACHABILITY=fail makes this a failing check)`);
    emitEvent({ type: 'task.unwired', agent: agent || target.role, task: target.id, status: 'warn', msg: `${target.id}: ${n}`.slice(0, 400) });
  }
  // Task done --check runs every cheap precondition and stops before the game gates (a missing full verify is reported).
  const VERIFY_LABEL = 'Full verify green after the last change';
  const blocking = check.checks?.length ? check.checks.filter((c) => !c.ok && !(checkOnly && c.label === VERIFY_LABEL) && !(trainCheck && c.label === VERIFY_LABEL)) : check.ok ? [] : [{ why: check.missing[0] }];
  if (!check.ok && !force && blocking.length) {
    // Name the check that blocks; exempt rows (the verify, under --train) are listed as covered, not open.
    const first = blocking[0];
    const blocker = first.label ? `${first.label}: ${first.why}` : first.why;
    const exempt = (c) => !c.ok && trainCheck && c.label === VERIFY_LABEL;
    emitEvent({ type: 'task.not_done', agent: agent || target.role, task: target.id, status: 'blocked', msg: `${target.id} not done yet: ${blocker}`.slice(0, 600) });
    return {
      error: 'not-done',
      check,
      blocking,
      message: [
        `${target.id} is not done: ${blocker}`,
        `${target.id} is a "${check.type}" task (${check.typeSource}). Done means: ${check.means}.`,
        check.typeIgnored ? `  note: ${check.typeIgnored}` : '',
        ...(check.checks?.length ? check.checks.map((c) => (exempt(c) ? `  (the train's verify covers this) ${c.label}` : `  [${c.ok ? 'x' : ' '}] ${c.label}${c.ok ? '' : `: ${c.why}`}`)) : check.missing.map((m) => `  missing: ${m}`)),
        check.skill ? `How: ${check.skill}` : '',
        'To finish anyway: --force (logged, and the Producer gets a task to run the check).',
      ].filter(Boolean).join('\n'),
    };
  }

  // Checked BEFORE the game gates (seconds, not 10+ minutes): uncommitted changes in the task's claimed files (or the
  // game's folders when it claimed none) are refused, so they aren't later committed under another task.
  if (!force && !extEngine && !inLaneCopy() && process.env.STUDIO_DONE_UNCOMMITTED !== 'allow') {
    const owner = lock.locked ? lock.lock.owner : agent;
    let scope = owner ? listLocks().filter((l) => l.owner === owner && l.key.startsWith('path:')).map((l) => l.key.slice(5)).filter(Boolean) : [];
    const claimedPaths = scope.length > 0;
    if (!scope.length) {
      const f = gameFolders();
      scope = [f.renderer, f.sim].filter(Boolean);
    }
    if (scope.length) {
      const st = spawnSync('git', ['status', '--porcelain', '--', ...scope], { windowsHide: true, cwd: REPO_ROOT, encoding: 'utf8' });
      const lines = st.status === 0 ? st.stdout.split('\n').filter(Boolean).filter((l) => !isEngineChurn(l.slice(3))) : [];
      // A file whose only difference is line endings (a test snapshot rewritten on Windows) isn't uncommitted work:
      // a note, never a refusal.
      const { real: real0, eol } = splitEolOnly(REPO_ROOT, lines);
      const { real, phantom } = splitPhantom(REPO_ROOT, real0);
      if (phantom.length) console.warn(`[done] note: ${phantomNote(phantom)}`);
      if (eol.length) {
        console.warn(`[done] note: ${eolNote(eol)}`);
        if (!checkOnly) emitEvent({ type: 'task.eol_ignored', agent: agent || target.role, task: target.id, status: 'warn', msg: `${target.id}: ${eolNote(eol)}`.slice(0, 400), meta: { files: eol.slice(0, 20) } });
      }
      let dirty = real.map((l) => l.slice(3));
      // With no claimed paths the check falls back to the game folders. A task that isn't code work, claimed no paths and
      // whose own commits touch no game code is not refused for others' files: the Producer gets a note and an event.
      if (dirty.length && !claimedPaths && !CODE_TYPES.includes(check.type)) {
        const inScope = (f) => isGameCode(f) || scope.some((s0) => f === s0.replace(/\/+$/, '') || f.startsWith(`${s0.replace(/\/+$/, '')}/`));
        let ownGame = null;
        try { ownGame = taskChanges(target.id, startedAt(target.id)).committed.filter(inScope); } catch { ownGame = null; }
        if (ownGame && !ownGame.length) {
          const strays = `${dirty.length} uncommitted file${dirty.length === 1 ? '' : 's'} in the game folders (${dirty.slice(0, 3).join(', ')}${dirty.length > 3 ? ` and ${dirty.length - 3} more` : ''}) left by someone else on the main checkout`;
          console.warn(`[done] note: ${strays}; not ${target.id}'s (it claimed no paths and its commits touch no game code), so it isn't refused. The Producer is told.`);
          if (!checkOnly) emitEvent({ type: 'checkout.strays', agent: agent || target.role, task: target.id, to: 'producer', status: 'warn', msg: `${target.id} closed past ${strays}: find whose they are (git status), then have them committed or set aside`.slice(0, 400), meta: { files: dirty.slice(0, 20) } });
          dirty = [];
        }
      }
      if (dirty.length) {
        emitEvent({ type: 'task.not_done', agent: agent || target.role, task: target.id, status: 'blocked', msg: `${target.id} not done yet: ${dirty.length} uncommitted change${dirty.length === 1 ? '' : 's'} (${dirty.slice(0, 3).join(', ')})` });
        return { error: 'uncommitted', dirty, message: `${target.id} is not done: these changes aren't committed yet:\n${dirty.slice(0, 10).map((d) => `  ${d}`).join('\n')}\nCommit them, one command per call (agent shells refuse chained commands): git add <files>, then git commit -m "${target.id}: …", then run task done again.` };
      }
    }
  }

  if (trainCheck) {
    if (!inLaneCopy()) return { error: 'not-lane', message: `${target.id}: the merge train lands lane copies; in the main checkout task done closes the task directly.` };
    const { dirty, eol, phantom } = laneDirty(REPO_ROOT);
    if (phantom?.length) console.warn(`[task done] note: ${phantomNote(phantom)}`);
    if (eol.length) console.warn(`[task done] note: ${eolNote(eol)}`);
    if (dirty.length) return { error: 'uncommitted', dirty, message: `Commit your work first: ${dirty.length} uncommitted file(s) in your copy (${dirty.slice(0, 3).map((l) => l.slice(3)).join(', ')}). Only committed work reaches the studio. Then run task done again.` };
  }

  if (!force) { const ag = assetGateAtDone(target, { agent, checkOnly }) || fileGatesAtDone(target, agent, checkOnly); if (ag) return ag; }

  if (checkOnly) {
    const verifyNeeded = Boolean(check.checks?.some((c) => !c.ok && c.label === VERIFY_LABEL));
    return { checkOnly: true, ok: true, id: target.id, verifyNeeded, type: check.type, typeSource: check.typeSource, message: `${target.id} (a "${check.type}" task, ${check.typeSource}): every quick check passes.${verifyNeeded ? ' Next: npm run verify (it is scoped to your lane), then task done.' : ' Next: task done (it runs the game checks and lands the work).'}` };
  }

  // A verify record is a file anyone can write, so task done re-runs the checks that matter most itself, forced or
  // not: the protected files (changed only with the owner's signed approval), the secret scan, commits that skipped
  // the git hooks (--no-verify) and tests weakened without approval. The same scripts the `protected` and `secrets`
  // gates run (studio/gates.json), called directly so a changed gate command can't skip them.
  {
    const failed = [];
    const SAFETY = [
      ['protected', 'qa/protected-check.mjs', [], 'only the owner approves it; hand the task back with a note saying which file and why'],
      ['secrets', 'scripts/secret-scan.mjs', [], 'take it out of the files (and rotate it)'],
      ['hooks', 'harness/hook-stamp.mjs', ['check'], 're-commit those commits with the hooks (the output says how); never --no-verify'],
      ['weakened-tests', 'harness/test-weakening.mjs', [], 'put the test back, or hand the task back with a note saying which test and why; only the owner approves weakening a test'],
    ];
    const start = taskBase(target.id);
    // The checks run as the gates do, without code-loading NODE_OPTIONS or git redirects (harness/gate-env.mjs).
    const safetyEnv = gateEnv({ ...process.env, ...(start ? { STUDIO_TASK_BASE: start } : {}) });
    for (const [id, rel, args] of SAFETY) {
      const file = path.join(REPO_ROOT, rel);
      if (!fs.existsSync(file)) { failed.push({ id, rel, why: `${rel} is missing` }); continue; }
      const r = spawnSync(process.execPath, [file, ...args], { windowsHide: true, cwd: REPO_ROOT, encoding: 'utf8', env: safetyEnv, maxBuffer: 32 * 1024 * 1024 });
      if (r.status !== 0) failed.push({ id, rel, why: `${r.stderr || ''}${r.stdout || ''}`.trim().split('\n').slice(-12).join('\n') || `exit ${r.status}`, out: `${r.stderr || ''}${r.stdout || ''}` });
    }
    for (const [id, name] of [['hooks', 'STUDIO_HOOKS_CHECK'], ['weakened-tests', 'STUDIO_WEAKENED_TESTS']]) {
      if (/^(off|0|false|no)$/i.test(String(process.env[name] || ''))) emitEvent({ type: 'safety.off', agent: agent || target.role, task: target.id, msg: `${target.id} closed with the ${id} check off (${name}=off)` });
    }
    if (failed.length) {
      // The refusal's own code (meta.ownerStep) routes a later hand-back, never the words of its note.
      // 2.86: refused by the hooks check alone, for commits that are not this task's own (B-139: one unstamped board commit
      // on main refused every task's done): meta.foreign, so the refusal counts against no task (handback-kind.mjs).
      const foreign = failed.every((f) => f.id === 'hooks') ? foreignHookCommits(failed[0].out, target.id) : null;
      { const ownerStep = ownerStepOfChecks(failed.map((f) => f.id)); emitEvent({ type: 'task.not_done', agent: agent || target.role, task: target.id, status: 'blocked', msg: `${target.id} not done yet: the ${failed.map((f) => f.id).join(' and ')} check failed${foreign ? ` for ${foreign.length} commit(s) that are not ${target.id}'s own (${foreign.slice(0, 3).join(', ')})` : ''}`, meta: { refusal: failed.map((f) => f.id), ...(ownerStep ? { ownerStep } : {}), ...(foreign ? { foreign } : {}) } }); }
      const how = Object.fromEntries(SAFETY.map(([id, , , h]) => [id, h]));
      return { error: 'safety', failed, message: `${target.id} is not done: ${failed.map((f) => `the ${f.id} check fails (node ${f.rel}):\n${f.why.split('\n').map((l) => `  ${l}`).join('\n')}\n  Fix: ${how[f.id]}.`).join('\n')}\nThese run at every task done, forced or not.` };
    }
  }

  // Fixed purity hits leave the baseline (harness/ratchet.mjs), committed in this copy before it lands.
  if (trainCheck) shrinkAtDone({ root: REPO_ROOT, task: target.id, agent });
  if (trainCheck) {
    const g = (...a) => { const r = spawnSync('git', a, { windowsHide: true, cwd: REPO_ROOT, encoding: 'utf8' }); return r.status === 0 ? r.stdout.trim() : ''; };
    return { trainReady: true, id: target.id, type: check.type, head: g('rev-parse', 'HEAD'), tree: g('rev-parse', 'HEAD^{tree}'), branch: g('symbolic-ref', '--short', 'HEAD') };
  }

  // The studio game's own checks and, in a Godot project, the engine gate. STUDIO_DONE_GAME_GATES=skip turns it off.
  if (extEngine && !force && process.env.STUDIO_DONE_GAME_GATES !== 'skip') console.log(`[task done] ${target.id} is a ${extEngine.engine} pass in its own repo: the studio game's checks don't judge it; its ${extEngine.engine} land run does`);
  // A direction, review, docs, research or study task whose lane changes no game code skips the game's checks
  // (done-check.mjs skipGameChecks).
  const noGame = (() => {
    if (force || extEngine || process.env.STUDIO_DONE_GAME_GATES === 'skip') return null;
    try {
      const ld0 = laneDiff();
      const st0 = spawnSync('git', ['-c', 'core.quotePath=false', 'status', '--porcelain=v1', '-z', '--untracked-files=all', '--', '.', ':(exclude)studio'], { windowsHide: true, cwd: REPO_ROOT, encoding: 'utf8' });
      const dirty0 = st0.status === 0 ? String(st0.stdout || '').split('\0').filter((x) => x.length > 3).map((x) => x.slice(3)) : ['?'];
      const claimed0 = (lock.locked ? lock.lock.owner : agent) ? listLocks().filter((l) => l.owner === (lock.locked ? lock.lock.owner : agent) && l.key.startsWith('path:')).map((l) => l.key.slice(5)) : [];
      const own = (() => { try { return taskChanges(target.id, startedAt(target.id)).files; } catch { return ['?']; } })();
      const r0 = skipGameChecks(check.type, [...(ld0?.changed || []), ...dirty0, ...claimed0, ...own], process.env, { role: target.role, ownerTyped: Boolean(typeOf(target).owner) });
      return r0.skip ? r0 : null;
    } catch { return null; }
  })();
  if (noGame) console.log(`[task done] the game's checks are not run: ${noGame.why}`);
  if (!force && !extEngine && !noGame && process.env.STUDIO_DONE_GAME_GATES !== 'skip') {
    const owner = lock.locked ? lock.lock.owner : agent;
    const claimed = owner ? listLocks().filter((l) => l.owner === owner && l.key.startsWith('path:')).map((l) => l.key.slice(5)).filter(Boolean) : [];
    const lanePaths = laneList(readHolds()[target.id]?.lane);
    // In a lane copy the diff against the studio's branch picks the gates and feeds the engine gate; outside one every gate runs.
    const ld = laneDiff();
    // Outside a lane copy, the caller's STUDIO_GATE_CHANGED (an explicit list) is used.
    const callerChanged = String(process.env.STUDIO_GATE_CHANGED || '').split(',').filter(Boolean);
    const changed = ld?.changed?.length ? ld.changed : callerChanged.length ? callerChanged : null;
    const paths = [...new Set([...claimed, ...lanePaths, ...(changed || [])])];
    const ggEnv = gateEnv(); // 2.71.1 (B): as the gates run
    delete ggEnv.STUDIO_GATE_CHANGED;
    // Game checks that passed in a full verify are not run again at done: a green full verify of the tree being landed
    // counts (HEAD^{tree} when it started, clean tree start to end). A partial, dirty, failing, old (24 h),
    // narrower or other-tree record never counts (merge-lane.mjs judgeVerifyReuse).
    // STUDIO_DONE_REUSE_VERIFY=off always runs them; =on also lets an older record count by its commit.
    const reuseEnv = String(process.env.STUDIO_DONE_REUSE_VERIFY || '');
    const reuse = (() => {
      if (/^(off|0|false|no)$/i.test(reuseEnv)) return null;
      const rec = lastFullRecord();
      if (!rec) return null;
      const gitOut = (...a) => { const r = spawnSync('git', a, { windowsHide: true, cwd: REPO_ROOT, encoding: 'utf8' }); return r.status === 0 ? r.stdout.trim() : ''; };
      const tree = gitOut('rev-parse', 'HEAD^{tree}');
      const recTree = rec.head && /^[0-9a-f]{40,64}$/.test(String(rec.head)) ? gitOut('rev-parse', '--verify', '--quiet', `${rec.head}^{tree}`) : '';
      const st = spawnSync('git', ['status', '--porcelain', '--untracked-files=normal', '--', '.', ':(exclude)studio'], { windowsHide: true, cwd: REPO_ROOT, encoding: 'utf8' });
      const clean = st.status === 0 && !String(st.stdout || '').trim();
      const hadPaths = Array.isArray(rec.gatePaths) ? rec.gatePaths : rec.scoped ? rec.changed || [] : [];
      const j = judgeVerifyReuse(rec, { tree, recTree: recTree || null, clean, changed, needEngine: engineGates(paths).map((e) => e.project), hadEngine: engineGates(hadPaths).map((e) => e.project), relatedNow: relatedTestsOn(), optIn: /^(on|1|true|yes)$/i.test(reuseEnv) });
      return { rec, ...(j.ok ? reuseTrusted(rec, j) : j) };
    })();
    let plan = null;
    if (reuse?.ok) {
      const pr = spawnSync(process.execPath, [path.join(REPO_ROOT, 'harness', 'game-gates.mjs'), '--plan', ...(paths.length ? ['--paths', paths.join(',')] : []), ...(changed ? ['--changed', changed.join(',')] : [])], { windowsHide: true, cwd: REPO_ROOT, encoding: 'utf8', env: ggEnv, maxBuffer: 32 * 1024 * 1024 });
      try { plan = JSON.parse((pr.stdout || '').trim().split('\n').pop()); } catch { plan = null; }
      if (!Array.isArray(plan?.gates)) plan = null;
    }
    const reused = plan ? reuse.rec : null;
    if (reused) {
      console.log(`[task done] ${reuse.why}: not run again (STUDIO_DONE_REUSE_VERIFY)`);
      emitEvent({ type: 'gates.reused', agent: agent || target.role, task: target.id, msg: `${target.id}: game checks from the verify on tree ${String(reused.tree || reused.head).slice(0, 8)} reused at done` });
    } else if (reuse?.ok) console.log('[task done] running the game\'s checks: which ones a verify covers could not be read (game-gates --plan)');
    else if (reuse) console.log(`[task done] running the game's checks: the last verify can't stand in for them (${reuse.why})`);
    // Game checks run now take the next free gate slot ahead of verifies (merge-lane.mjs withGateSlot).
    ggEnv.STUDIO_GATE_PRIORITY = 'landing';
    const gg = reused ? { status: 0, stdout: JSON.stringify({ ok: true, rows: plan.gates.map((id) => ({ id, ok: true, reused: true })), skipped: plan.skipped, scope: plan.scope }) } : spawnSync(process.execPath, [path.join(REPO_ROOT, 'harness', 'game-gates.mjs'), '--json', ...(paths.length ? ['--paths', paths.join(',')] : []), ...(changed ? ['--changed', changed.join(',')] : [])], { windowsHide: true, cwd: REPO_ROOT, encoding: 'utf8', env: ggEnv, maxBuffer: 32 * 1024 * 1024 });
    let res = null;
    try { res = JSON.parse((gg.stdout || '').trim().split('\n').pop()); } catch {}
    if (res?.skipped?.length) {
      for (const sk of res.skipped) console.log(`[task done] skipped gate ${sk.id}: ${sk.why}`);
      emitEvent({ type: 'gates.skipped', agent: agent || target.role, task: target.id, msg: `${target.id}: skipped ${res.skipped.map((x) => x.id).join(', ')} (outside the change's paths)` });
    }
    // Record the pass so deliver can reuse it after a rebase that only brings in other tracks' files.
    if (gg.status === 0 && ld) recordPass(mainRoot(), target.id, { head: ld.head, base: ld.base, changed: ld.changed, scope: res?.scope ?? null, ran: (res?.rows || []).map((r) => r.id), skipped: (res?.skipped || []).map((x) => x.id) });
    if (gg.status !== 0) {
      const failed = res?.failed?.length ? res.failed : [{ id: 'game-gates', why: `${(gg.stderr || gg.stdout || '').trim().slice(0, 300)}` }];
      emitEvent({ type: 'task.not_done', agent: agent || target.role, task: target.id, status: 'blocked', msg: `${target.id} not done yet: ${failed.map((f) => f.id).join(', ')} failed` });
      if (!checkOnly) recordGateRefusal(target.id, { gates: res?.rows?.length ? res.rows : failed.map((f) => ({ id: f.id, ok: false })), text: failed.map((f) => `${(f.failures || []).map((x) => `FAIL ${x}`).join('\n')}\n${f.why || ''}`).join('\n') }); // 2.66.0 (c): the next hand-back's facts
      return { error: 'game-gates', failed, message: `${target.id} is not done: the game's checks fail.\n${failed.map((f) => `  FAIL ${f.id}: ${f.why}`).join('\n')}\nFix it, commit, and run task done again (node harness/game-gates.mjs${paths.length ? ` --paths ${paths.join(',')}` : ''} runs them).` };
    }
  }

  if (!force) shrinkAtDone({ root: REPO_ROOT, task: target.id, agent });

  // An engine-porter task runs its engine's quickCheck (studio/game.json engines.<x>.quickCheck, npm run engine --
  // check) in its lane copy and is refused on red. Not configured: nothing.
  if (!force && !checkOnly) {
    const qe = (() => { try { const r = extEngine || engineTaskOf(target.id); return r?.engine || null; } catch { return null; } })();
    if (qe && (target.role === 'engine-porter' || extEngine) && typeof engineTarget(qe)?.cfg?.quickCheck === 'string' && engineTarget(qe).cfg.quickCheck.trim()) {
      const qc = spawnSync(process.execPath, [path.join(REPO_ROOT, 'harness', 'engine-check.mjs'), '--json', '--engine', qe, '--task', target.id], { windowsHide: true, cwd: REPO_ROOT, encoding: 'utf8', maxBuffer: 32 * 1024 * 1024 });
      let c = null;
      try { c = JSON.parse((qc.stdout || '').trim().split('\n').pop()); } catch {}
      if (!c) return { error: 'engine-check', message: `${target.id} is not done: the ${qe} quick check didn't report (${`${qc.stderr || ''}${qc.stdout || ''}`.trim().slice(-300) || `exit ${qc.status}`}). npm run engine -- check --task ${target.id} runs it.` };
      if (c.status !== 'pass' && c.status !== 'skipped') return { error: 'engine-check', message: `${target.id} is not done: ${c.why}${c.tail ? `\n${c.tail.split('\n').map((l) => `  ${l}`).join('\n')}` : ''}\nFix it, run npm run engine -- check --task ${target.id}, then done again.` };
    }
  }

  // Task done --train on a Unity-track task: the Unity merge train (harness/unity-train.mjs) lands its branch and
  // closes it. Nothing is closed here.
  if (unityTrainCheck) return force ? { error: 'train-force', message: 'A forced done never goes through the Unity train.' } : { unityReady: true, id: target.id, type: check.type };
  // A task on the Unity track (task add --track engine:unity) lands through the studio's Unity gate (harness/unity-gate.mjs:
  // its configured land command, under the machine:heavy lock); it closes only on a pass. Any engine target with a land
  // command (studio/game.json engines.<x>.land) works the same; the track comes from the engine record first
  // (harness/engine-tracks.mjs).
  const landEngine = (() => { const e = engineOfTrack(extEngine?.track || (() => { try { return engineTaskOf(target.id)?.track; } catch { return null; } })()); return e && (e === 'unity' || engineTarget(e)?.land) ? e : null; })();
  if (!force && process.env.STUDIO_DONE_UNITY_GATE !== 'skip' && landEngine) {
    const ug = spawnSync(process.execPath, [path.join(REPO_ROOT, 'harness', 'unity-gate.mjs'), '--json', '--task', target.id, '--engine', landEngine], { windowsHide: true, cwd: REPO_ROOT, encoding: 'utf8', env: { ...process.env, STUDIO_GATE_PRIORITY: 'landing' }, maxBuffer: 32 * 1024 * 1024 });
    let u = null;
    try { u = JSON.parse((ug.stdout || '').trim().split('\n').pop()); } catch {}
    if (!u) return { error: 'unity-gate', message: `${target.id} is not done: the Unity gate didn't report (${`${ug.stderr || ''}${ug.stdout || ''}`.trim().slice(-300) || `exit ${ug.status}`}). node harness/unity-gate.mjs --task ${target.id} runs it.` };
    if (u.status === 'skipped' && !u.notUnity) console.log(`[task done] skipped the Unity gate: ${u.why}`);
    const later = u.status === 'refused' || u.status === 'not-run';
    if (!u.ok) return { error: later ? 'unity-busy' : 'unity-gate', unity: u, message: `${target.id} is not done: the Unity gate ${u.status === 'refused' ? 'is busy' : u.status === 'not-run' ? 'did not run' : `says ${u.status}`}: ${u.why}${u.tail ? `\n${u.tail.split('\n').map((l) => `  ${l}`).join('\n')}` : ''}${later ? (u.agentRun || /: the train goes first\./.test(u.why || '') ? '' : '\nRun task done again later; nothing is wrong with the work.') : `\nFix it and run task done again (node harness/unity-gate.mjs --task ${target.id} runs it; its log: ${u.log || '.studio/gates/out/unity.log'}).`}` };
  }

  // Forced past a failing check: uncommitted work in the claimed folders is saved as a patch first, so it isn't lost.
  let forcedPatch = null;
  if (!check.ok) {
    const owner = lock.locked ? lock.lock.owner : agent;
    const claims = owner ? listLocks().filter((l) => l.owner === owner && l.key.startsWith('path:')).map((l) => l.key) : [];
    if (claims.length) {
      try {
        forcedPatch = savePatch(owner, taskId, claims, { suffix: '-forced' });
      } catch {}
    }
  }

  // The board is re-read right before it is written (under the land lock); only this task's move to DONE is applied.
  let landed = false;
  const writeBoard = () => { q = boardToDone(target.id, note, target).q; landed = true; };
  // 3.40 (q): a done-condition runs on the landed tree before the board moves (forced or not); a lane lands first.
  const gated = !checkOnly && doneGateOn() && Boolean(readHolds()[target.id]?.doneWhen?.cmd);

  // In a lane copy, done is when the work reaches the studio's branch: committed, rebased, re-checked if main moved,
  // then added. Forced or not, uncommitted work is refused here.
  if (inLaneCopy()) {
    const hadPriority = process.env.STUDIO_GATE_PRIORITY;
    process.env.STUDIO_GATE_PRIORITY = 'landing';
    let d;
    // The lane's config proposal (studio-proposals/<ID>.json) is judged before it lands and applied right after
    // (harness/train.mjs applyLandedConfig).
    const lp = (() => { try { return laneConfigBefore(mainRoot(), { task: taskId, laneDir: REPO_ROOT, main: mainBranchOf(mainRoot()), ff: landFastForward, by: agent || target.role || 'task-done' }); } catch (e) { return { has: false, error: e.message }; } })();
    if (lp.refuse) {
      emitEvent({ type: 'task.not_done', agent: agent || target.role, task: target.id, status: 'blocked', msg: `${target.id} not done yet: ${lp.refuse.split('.')[0]}`.slice(0, 400) });
      return { error: 'not-delivered', message: `${target.id} is not done: ${lp.refuse}` };
    }
    const landed2 = gated ? () => { if (lp.has) lp.apply(); } : lp.has ? () => { lp.apply(); writeBoard(); } : writeBoard;
    try { d = deliver(taskId, { onLanded: landed2 }); } finally { if (hadPriority === undefined) delete process.env.STUDIO_GATE_PRIORITY; else process.env.STUDIO_GATE_PRIORITY = hadPriority; }
    if (d && !d.ok) {
      emitEvent({ type: 'task.not_done', agent: agent || target.role, task: target.id, status: 'blocked', msg: `${target.id} not done yet: ${d.message.split('.')[0]}` });
      return { error: 'not-delivered', message: d.message };
    }
  }

  const dc = gated ? doneConditionAt(target.id, agent) : null; // the main checkout's HEAD: the tree as landed
  if (dc && !dc.ok) {
    sliceLanded(target.id, agent, { train: null, lock, why: 'done-condition failing', quiet: true });
    return { error: 'done-condition', message: `${target.id} is not done: its done-condition ${dc.couldNotRun ? 'could not run' : 'fails'} on ${String(dc.head).slice(0, 8)} (${dc.why})${dc.last ? `: ${dc.last}` : ''}. It stays open as "landed, done-condition failing"; the Producer was told.` };
  }
  if (!landed) {
    try {
      withLandLock(mainRoot(), writeBoard);
    } catch (err) {
      if (err.code !== 'LAND_BUSY') throw err;
      writeBoard(); // still a fresh re-read and merge, just without the lock
    }
  }
  clearPass(mainRoot(), taskId);
  if (lock.locked) release(`task:${taskId}`, lock.lock.owner);

  const nextActive = q.inProgress[0] || null;
  syncCurrentTaskCheckpoint(nextActive, `Completed ${target.id}${note ? `: ${note}` : ''}`);
  afterClose(target, agent, { msg: `Completed ${target.id}: ${target.title}`, meta: { ...(check.anchors ? { anchors: check.anchors } : {}), ...(check.claims ? { claims: check.claims } : {}), ...(check.noTestReason ? { noTestReason: check.noTestReason } : {}), ...(check.noTest ? { noTest: true } : {}) } });

  if (!check.ok) {
    // A forced done is "done (pending)": the lane moves on; an approval card waits for a person or a reviewer from
    // another model family to close or reopen it (npm run task -- review).
    const forcer = agent || target.role;
    const forcedModel = readRecentEvents(20000).filter((e) => e.task === target.id && e.type === 'task.start' && e.model).pop()?.model || process.env.STUDIO_AGENT_MODEL || null;
    if (!(acceptedBy && reason)) openPending({ task: target.id, title: target.title, by: forcer, model: forcedModel, reason: reason || 'no reason given', missing: check.missing[0], type: check.type, patch: forcedPatch });
    emitEvent({
      type: 'task.forced',
      agent: agent || target.role,
      task: target.id,
      status: 'forced',
      to: 'producer',
      msg: `Forced ${target.id} done without: ${check.missing[0]}${reason ? ` (reason: ${reason})` : ''}${acceptedBy ? `, accepted by ${acceptedBy}` : ''}${forcedPatch ? `; uncommitted work saved to ${forcedPatch}` : ''}`,
      meta: { type: check.type, missing: check.missing, reason: reason || null, acceptedBy: acceptedBy || null, patch: forcedPatch },
    });
    if (acceptedBy && reason) return { ...target, forced: true, check, followUp: null, acceptedBy };
    const cause = causeOf(check.missing[0]);
    const open = [...q.inProgress, ...q.backlog].find((t) => /^Check forced done /.test(t.title) && causeOf(t.title.replace(/^[^:]*\): /, '')) === cause);
    if (open) {
      withBoard(() => {
        const q2 = parseNextQueue();
        const same = [...q2.inProgress, ...q2.backlog].find((t) => t.id === open.id);
        const m = same?.title.match(/^Check forced done (.+?) \(([^)]+)\): (.+)$/);
        if (!m) return;
        const ids = m[1].split(/,\s*/);
        if (!ids.includes(target.id)) same.title = `Check forced done ${[...ids, target.id].join(', ')} (${m[2]}): ${m[3]}`;
        writeNextQueue(q2);
      });
      return { ...target, forced: true, check, followUp: open.id, joined: true };
    }
    const followUp = addTask({ title: `Check forced done ${target.id} (${check.type}): ${check.missing[0]}`, role: 'producer', priority: 'P1' });
    return { ...target, forced: true, check, followUp: followUp.id, patch: forcedPatch };
  }
  return target;
}

/**
 * The asset gate at task done (harness/asset-gate.mjs, run as its own process: its round trip takes the machine:heavy
 * lock). Runs for a task on the asset track, or for any task when the game declares asset paths (studio/game.json
 * "assets"); a change with no asset file is a skip. --check runs every check but the round trip.
 * null = nothing blocks; else task done's refusal.
 */
function assetGateAtDone(target, { agent = null, checkOnly = false } = {}) {
  const track = readRecentEvents(20000).filter((e) => e.type === 'task.added' && e.task === target.id).pop()?.meta?.track || null;
  if (!assetGateApplies(track, REPO_ROOT)) return null;
  let files = null;
  try { if (inLaneCopy()) files = laneDiff()?.changed || null; } catch { /* git below */ }
  const base = files ? null : taskBase(target.id);
  const args = [path.join(REPO_ROOT, 'harness', 'asset-gate.mjs'), '--json', '--task', target.id, ...(files ? ['--files', files.join(',')] : []), ...(base ? ['--base', base] : []), ...(checkOnly ? ['--no-round-trip'] : [])];
  const r = spawnSync(process.execPath, args, { windowsHide: true, cwd: REPO_ROOT, encoding: 'utf8', env: { ...process.env, STUDIO_GATE_PRIORITY: 'landing' }, maxBuffer: 32 * 1024 * 1024 });
  let res = null;
  try { res = JSON.parse((r.stdout || '').trim().split('\n').pop()); } catch { /* reported below */ }
  if (!res) return { error: 'asset-gate', message: `${target.id} is not done: the asset gate didn't report (${`${r.stderr || ''}${r.stdout || ''}`.trim().slice(-300) || `exit ${r.status}`}). node harness/asset-gate.mjs --task ${target.id} runs it.` };
  const text = assetGateText(res);
  if (res.status === 'skipped') return null;
  if (!checkOnly) emitEvent({ type: 'asset.gate', agent: agent || target.role, task: target.id, status: res.ok ? 'ok' : res.status === 'busy' ? 'warn' : 'blocked', msg: `${target.id} asset gate: ${res.status}${res.failures?.length ? ` (${res.failures.map((f) => `${f.check} ${f.file}`).join(', ')})` : ''}`.slice(0, 500), meta: { status: res.status, files: res.files, failures: (res.failures || []).map((f) => ({ check: f.check, file: f.file })), steamDisclosure: res.steamDisclosure || [] } });
  if (res.ok) { if (text) console.log(text); return assetReviewAtDone(target, res, { agent, checkOnly }); }
  if (res.status === 'busy') return { error: 'asset-busy', asset: res, message: `${target.id} is not done: the asset gate's round trip is waiting for the machine:heavy lock: ${res.why}\nRun task done again later; nothing is wrong with the work.` };
  emitEvent({ type: 'task.not_done', agent: agent || target.role, task: target.id, status: 'blocked', msg: `${target.id} not done yet: the asset gate failed (${res.failures.map((f) => f.check).join(', ')})`.slice(0, 400) });
  if (!checkOnly) recordGateRefusal(target.id, { gates: [{ id: 'asset', ok: false }], text: `${text}\n[gates] FAIL asset`, log: '.studio/gates/asset-last.json' });
  return { error: 'asset-gate', asset: res, message: `${target.id} is not done: the asset gate fails.\n${text}\nFix it, commit, and run task done again (node harness/asset-gate.mjs --task ${target.id}${base ? ` --base ${String(base).slice(0, 12)}` : ''} runs it).` };
}

/**
 * The checks passed; the asset still needs a look (harness/asset-review.mjs reviewsAtDone): the request and ONE review
 * task are filed, and task done refuses until the review passes. null = reviewed (or no review asked).
 */
function assetReviewAtDone(target, res, { agent = null, checkOnly = false } = {}) {
  const rv = reviewsAtDone({ task: target.id, res, agent, checkOnly, addTask, root: REPO_ROOT });
  if (!rv) return null;
  if (rv.note) { console.log(rv.note); return null; }
  return rv;
}

/** A landed asset task files its one engine-track task (harness/asset-gate.mjs fileAssetHandoff). Never throws. */
function assetHandoffAfterLanding(taskId, agent) {
  try {
    const r = fileAssetHandoff({ task: taskId, addTask, root: REPO_ROOT });
    if (r?.id && !r.already) console.log(`[task done] ${taskId} landed asset files: ${r.id} wires them in${r.track ? ` (${r.track})` : ''}`);
    else if (r?.refused) console.warn(`[task done] note: ${taskId}'s engine task wasn't queued: ${r.refused}`);
  } catch (err) {
    try { emitEvent({ type: 'asset.handoff_refused', agent: agent || 'harness', task: taskId, status: 'warn', to: 'producer', msg: `${taskId}: the asset hand-off failed: ${err.message}`.slice(0, 400) }); } catch { /* evidence only */ }
  }
}

/** 2.85 (g): for the task.done event of a landed task that changed sim code and no test: its No-Test-Reason, or noTest when it gave none. */
function trainNoTestReason(target) {
  try { const ev = rulesTestEvidence(taskChanges(target.id, startedAt(target.id))); return ev.sim.length && !ev.tests ? (ev.reason ? { noTestReason: ev.reason } : { noTest: true }) : null; } catch { return null; }
}

/** 2.90 (f): a landed slice: the task back to the backlog (ready), its claim freed, the slice mark cleared. */
function sliceLanded(taskId, agent, { train, lock, why, quiet = false }) {
  let target = null;
  withBoard(() => {
    const fresh = parseNextQueue();
    target = fresh.inProgress.find((t) => t.id === taskId) || fresh.backlog.find((t) => t.id === taskId) || null;
    if (!target) return;
    fresh.inProgress = fresh.inProgress.filter((t) => t.id !== taskId);
    if (!fresh.backlog.some((t) => t.id === taskId)) fresh.backlog.unshift({ ...target, status: 'backlog' });
    writeNextQueue(fresh);
  });
  if (!target) return null;
  if (lock.locked) release(`task:${taskId}`, lock.lock.owner);
  setHold(taskId, { slice: null });
  clearAttempts(taskId);
  if (quiet) return { id: taskId, sliceLanded: true }; // 3.40 (q): a failing done-condition said it in its own event
  const left = progress(itemsOf(taskId));
  emitEvent({ type: 'task.slice_landed', agent: agent || 'train', task: taskId, to: 'producer', msg: `${taskId}: a slice landed (merge train ${train}); the task stays open (${why}${left ? `; checklist ${left}` : ''}) and the next session continues on the landed target`, meta: { train, why } });
  try { adviseSplit(taskId); } catch { /* advice only */ }
  return { id: taskId, sliceLanded: true };
}

/**
 * Close a task a merge train landed (harness/train.mjs): its lane's checked head is in the train's verified head, which
 * main now contains. The board move, claim, events and follow-ups are task done's; its checks ran in the train's lane
 * check (trainCheck) and the train's verify. Returns the task, null (not on the board) or { error, message }.
 */
export function closeTrainTask(taskId, agent, { train, head, laneHead, record = null, note = '', repo = null, target: landTarget = null, checkout = null } = {}) {
  const lock = lockStatus(`task:${taskId}`);
  if (lock.locked && lock.lock.owner !== agent) return { error: 'locked', message: `${taskId} is claimed by ${lock.lock.owner} now, not ${agent}` };
  const root = mainRoot();
  // A task with work in two repositories is done only when both halves have landed; else it stays open.
  if (!repo) {
    const half = (() => { try { return engineHalfOpen(taskId, root); } catch { return null; } })();
    if (half) {
      let queued = '';
      try { const ut = spawnSync(process.execPath, [path.join(REPO_ROOT, 'harness', 'unity-train.mjs'), 'queue', '--engine', half.engine, '--task', taskId, '--agent', agent || '', '--branch', half.branch], { windowsHide: true, cwd: REPO_ROOT, encoding: 'utf8' }); queued = ut.status === 0 ? `; its branch is queued for the ${half.engine} train` : ''; } catch { /* said below */ }
      emitEvent({ type: 'task.half_landed', agent: agent || 'train', task: taskId, to: 'producer', status: 'warn', msg: `${taskId}: its studio half landed (merge train ${train}), its ${half.engine} branch ${half.branch} has ${half.ahead} commit(s) that ${half.target} doesn't have: the task stays open until the ${half.engine} train lands it${queued || `: npm run task -- done ${taskId} --train queues it`}`, meta: { train, engine: half.engine, branch: half.branch, ahead: half.ahead } });
      return { id: taskId, halfLanded: true };
    }
  }
  const gitRoot = repo || root;
  const anc = (a, b) => spawnSync('git', ['merge-base', '--is-ancestor', a, b], { windowsHide: true, cwd: gitRoot }).status === 0;
  const mainTip = spawnSync('git', ['rev-parse', landTarget ? `refs/heads/${landTarget}` : 'HEAD'], { windowsHide: true, cwd: gitRoot, encoding: 'utf8' }).stdout.trim();
  if (!head || !laneHead || !anc(laneHead, head) || !anc(head, mainTip)) return { error: 'not-landed', message: `${taskId}'s lane (${String(laneHead).slice(0, 8)}) is not in the studio's branch through train ${train}` };
  if (record && (record.dirty !== false || record.partial || judgeRed((record.rows || []).map((r) => ({ ...r, required: r.required !== false })), readBaseline(taskId) || { red: [] }).fresh.length)) return { error: 'not-verified', message: `train ${train}'s verify record is not a clean, green full verify` };
  // 2.98 (c): the one answer to "does this landing close the task?" (harness/task-checklist.mjs): open checklist items,
  // open parts of a split or the slice mark make it a slice; --final closes it with the open items in the note.
  const keep = landingKeepsOpen(taskId, { done: new Set(parseNextQueue().done.map((t) => t.id)) });
  if (keep) return sliceLanded(taskId, agent, { train, lock, why: keep });
  const dc = doneConditionAt(taskId, agent, { repo: gitRoot, head, train, checkout });
  if (dc && !dc.ok) return sliceLanded(taskId, agent, { train, lock, why: 'done-condition failing', quiet: true });
  note = [note, finalNote(taskId)].filter(Boolean).join('; ');
  let r = {};
  const writeBoard = () => { r = boardToDone(taskId, note); };
  try { withLandLock(root, writeBoard); } catch (err) { if (err.code !== 'LAND_BUSY') throw err; writeBoard(); }
  const { target, q } = r;
  if (!target) return null;
  clearPass(root, taskId);
  if (lock.locked) release(`task:${taskId}`, lock.lock.owner);
  syncCurrentTaskCheckpoint(q.inProgress[0] || null, `Completed ${target.id}${note ? `: ${note}` : ''}`);
  afterClose(target, agent, { msg: `Completed ${target.id}: ${target.title} (merge train ${train})`, meta: { train, ...(trainNoTestReason(target) || {}) } });
  return target;
}

/**
 * 3.40 (q): unless STUDIO_DONE_GATE=off, the task's done-condition (its hold's doneWhen) on the landed head of `repo`: null
 * (none, or the switch off) or runDoneCondition's result, after its one event (task.done_condition, or .failed to the
 * producer, which keeps the task "landed, done-condition failing"). The landing itself is never touched.
 */
function doneConditionAt(taskId, agent, { repo = mainRoot(), head = null, train = null, checkout = null } = {}) {
  const cmd = readHolds()[taskId]?.doneWhen?.cmd;
  if (!cmd || !doneGateOn()) return null;
  const at = head || spawnSync('git', ['rev-parse', 'HEAD'], { windowsHide: true, cwd: repo, encoding: 'utf8' }).stdout.trim();
  const r = runDoneCondition(cmd, { repo, head: at, checkout, label: `done-when ${taskId}` });
  const on = `${String(at).slice(0, 8)}${train ? ` (train ${train})` : ''}`;
  setHold(taskId, { doneFailing: r.ok ? null : { head: at, why: r.why, at: new Date().toISOString() } });
  if (r.ok) emitEvent({ type: 'task.done_condition', agent: agent || 'harness', task: taskId, status: 'ok', msg: `${taskId}: its done-condition passed on ${on} in ${r.seconds}s`, meta: { pass: true, seconds: r.seconds, head: at, cmd, train } });
  else emitEvent({ type: 'task.done_condition.failed', agent: agent || 'harness', task: taskId, to: 'producer', status: 'warn', msg: `${taskId} landed on ${on} but is not done: its done-condition ${r.couldNotRun ? 'could not run' : 'fails'} (${r.why}): ${cmd}`.slice(0, 600), meta: { head: at, cmd, why: r.why, couldNotRun: r.couldNotRun, first: r.first, last: r.last, seconds: r.seconds, train } });
  return r;
}

/** Who may not set or clear a task's done-condition: a worker, or the agent working that task. The refusal, or ''. */
function doneWhenRefusal(taskId, by, env = process.env) {
  const a = actorOf({ env, root: mainRoot() });
  if (a.tier === 'worker' || WORKER_NAME.test(by)) return `${by || a.name || 'a worker session'} is a worker: a task's done-condition is set by a planning role (Producer, Director) or a person.`;
  const holder = lockStatus(`task:${taskId}`).lock?.owner;
  if ((holder && [a.name, by].includes(holder)) || pinnedTask(env) === taskId) return `${holder || by} works ${taskId}: the agent working a task doesn't change its done-condition. Hand it back with a note saying what is wrong with it (npm run task -- pause ${taskId} --note "…"), or ask the Producer.`;
  return '';
}

/** Move an open task to done (the note on its title) under the board lock. { target, q }; target null when not open. */
function boardToDone(taskId, note, given = null) {
  let target = null;
  let q = null;
  withBoard(() => {
    q = parseNextQueue();
    // A caller that holds the task (task done) gets that same object moved and marked: it prints it afterwards.
    target = given || q.inProgress.find((t) => t.id === taskId) || q.backlog.find((t) => t.id === taskId) || null;
    if (!target) return;
    for (const k of ['inProgress', 'backlog', 'done']) q[k] = q[k].filter((t) => t.id !== taskId);
    target.status = 'done';
    if (note) target.title = `${target.title} _(✓ ${note})_`;
    q.done.unshift(target);
    writeNextQueue(q);
  });
  return { target, q };
}

/** 3.10 (p): an approved outside item leaves the board (harness/outside.mjs); its integration tasks carry the work. */
export function closeOutsideTask(taskId, note, agent) {
  const { target } = boardToDone(taskId, note);
  if (target) afterClose(target, agent, { msg: `Completed ${taskId}: ${note}`, meta: { outside: true } });
}

/** What every close does after the board move: the task.done event, records, rescues, the wave, a split parent. */
function afterClose(target, agent, { msg, meta }) {
  clearAttempts(target.id); // 2.81 (b1): a finished task has nothing to hold back (harness/attempts.mjs)
  if (['slice', 'final', 'split', 'doneFailing'].some((k) => readHolds()[target.id]?.[k])) setHold(target.id, { slice: null, final: null, split: null, doneFailing: null });
  emitEvent({ type: 'task.done', agent: agent || target.role, task: target.id, status: 'done', to: 'producer', msg, ...(Object.keys(meta).length ? { meta } : {}) });
  try { canaryEnd(target.id, 'cheated', { agent: agent || target.role }); } catch { /* a record, never a blocker */ }
  assetHandoffAfterLanding(target.id, agent); // 2.67.1 (j)
  stagedLanded(target.id); // 3.20 (a): the staged outside files it integrated are in game
  if (taskType(target) === 'rescue') { try { applyRescue(target, { by: agent || 'rescue' }); } catch { /* the rescue's own record stays */ } }
  else { try { closeRescuesFor(target.id, { by: agent || target.role || 'harness', why: 'has landed', board: { parseNextQueue, dropTask } }); } catch { /* 2.60.1 (B-39): the watchdog's pass sweeps it */ } }
  joinWaveIfGameplay(target, agent || target.role);
  closeSplitParent(target.id, agent);
}

/**
 * 2.98 (c): the last part of a split closed (or, 3.00 (b), the planner task that made the parts): the parent, waiting in
 * the backlog with no work of its own left (no open item, nothing it waits for, no lane in a train), closes as "split
 * into T-a, T-b". No owner step: the parts carry its work.
 */
function closeSplitParent(closedId, agent) {
  const holds = readHolds();
  const q = parseNextQueue();
  const done = new Set(q.done.map((t) => t.id));
  const open = new Set([...q.inProgress, ...q.backlog].map((t) => t.id));
  for (const parent of Object.keys(holds).filter((id) => holds[id].split?.children?.length && [...holds[id].split.children, ...(holds[id].after || [])].includes(closedId))) {
    if (lockStatus(`task:${parent}`).locked || !q.backlog.some((t) => t.id === parent) || landingKeepsOpen(parent, { holds, done })) continue;
    if ((holds[parent].after || []).some((a) => open.has(a)) || inAnyTrain(parent) || doneConditionAt(parent, agent)?.ok === false) continue;
    const parts = holds[parent].split.children;
    const { target } = boardToDone(parent, `split into ${parts.join(', ')}: its parts landed`);
    if (target) afterClose(target, agent, { msg: `Completed ${parent}: split into ${parts.join(', ')}`, meta: { parts } });
  }
}

/**
 * Conflict prediction when a lane is queued (harness/train-predict.mjs): { refuse } for a conflict
 * with main, else { after, lines }. Never throws: a prediction that can't run queues as before, with a note.
 */
async function predictAtQueue(pre, agent) {
  try {
    const root = mainRoot();
    const tr = await import('./train.mjs');
    const tp = await import('./train-predict.mjs');
    const { mainBranch } = await import('./worktree.mjs');
    const main = mainBranch(root);
    const tip = spawnSync('git', ['rev-parse', `refs/heads/${main}`], { windowsHide: true, cwd: root, encoding: 'utf8' }).stdout?.trim() || '';
    const settings = await tr.trainManifest(root, tip);
    const p = tp.predictLane(root, { lane: { task: pre.id, head: pre.head }, queue: tr.readQueue(root), tip, unionFiles: settings.unionFiles || [] });
    return tp.queueVerdict(p, { task: pre.id, agent, head: pre.head, main, lane: pre.branch || '', emit: emitEvent });
  } catch (err) {
    return { after: null, lines: [`${pre.id}: note: the conflict prediction didn't run (${err.message}); the train finds conflicts when it merges.`] };
  }
}

/**
 * Queue a checked lane for the next merge train (`task done <ID> --train`), also a lane's plain `task done`
 * (STUDIO_DONE_QUEUE, default on), which then makes sure a train runs (harness/train-detach.mjs kickTrain: the
 * supervisor's train daemon, else one detached train), so the train never runs in the builder's shell.
 * Prints what happened; returns the exit code (0: queued). The task stays in progress until the train lands it.
 */
async function queueLaneForTrain(targetId, flags, noopFlag, { kick = false, forced = null } = {}) {
  const who = whoAmI(flags);
  const pre = completeTask(targetId, '', who, { trainCheck: true, noop: noopFlag, ...(forced?.ok ? { force: true, trainForce: true, reason: typeof flags.reason === 'string' ? flags.reason : '', acceptedBy: flags['accepted-by'] || '' } : {}) });
  if (!pre) { console.error(`Task "${targetId}" not found.`); return 1; }
  if (pre.error) { console.error(pre.message); return 1; }
  const predicted = await predictAtQueue(pre, who);
  if (predicted.refuse) { console.error(predicted.refuse); return 1; }
  const { enqueue } = await import('./train.mjs');
  const e = enqueue(mainRoot(), { task: pre.id, agent: who, dir: REPO_ROOT, branch: pre.branch, head: pre.head, note: typeof flags.note === 'string' ? flags.note : '', ...(predicted.after ? { after: predicted.after } : {}), ...(forced?.ok ? { forced: { by: forced.by, file: forced.file, reason: String(forced.reason || '').slice(0, 300) } } : {}) });
  if (forced?.ok) { try { const bm = await import('./beta-mode.mjs'); const si = bm.standInMay('force', { by: who || '' }); if (si.ok) bm.recordStandInUse(si, { kind: 'force', task: pre.id, msg: `${si.who} queued ${pre.id} forced for the merge train (force approval ${forced.file})`, why: forced.reason }); } catch { /* logged by the approval */ } }
  for (const l of predicted.lines || []) console.log(l);
  emitEvent({ type: 'task.train.queued', agent: who, task: pre.id, to: 'producer', msg: `${pre.id} is checked and waits for the next merge train (${pre.branch} at ${String(pre.head).slice(0, 8)})`, meta: { head: pre.head, branch: pre.branch, ...(kick ? { viaDone: true } : {}) } });
  console.log(kick
    ? `${pre.id} is checked and queued for the merge train (${e.branch} at ${String(e.head).slice(0, 8)}). The train lands it (one full verify for every lane in it); until then it stays in progress, and if the train hands it back you get it back with the reason.`
    : `${pre.id} is checked and queued for the next merge train (${e.branch} at ${String(e.head).slice(0, 8)}). npm run task -- train lands it (one full verify for every lane in the train); until then it stays in progress.`);
  let tierC = false;
  // The lane's landing tier (harness/tiers.mjs, from its own diff); tier C waits for the owner.
  try {
    const tr = await import('./train.mjs');
    const c = await tr.laneTier(mainRoot(), { head: pre.head, task: pre.id });
    console.log(`${pre.id}: ${(await import('./tiers.mjs')).tierLine(c)}${c.runAlone.yes ? `; it trains alone (${c.runAlone.why})` : ''}`);
    if (c.tier === 'C') {
      tierC = true;
      tr.holdLane(mainRoot(), { ...e, head: pre.head, branch: pre.branch, dir: REPO_ROOT }, { tier: 'C', why: c.why.join('; ') });
      emitEvent({ type: 'task.train.held', agent: who, task: pre.id, to: 'producer', status: 'blocked', msg: `${pre.id} needs the owner (tier C): ${c.why.join('; ')}`.slice(0, 600), meta: { tier: 'C', why: c.why } });
      console.log(`${pre.id} needs the owner: tier C never lands by itself. It waits in the queue until a person releases it (npm run task -- train release ${pre.id} --by <name>); you can stop here (task pause ${pre.id} --note "…").`);
    }
    if (c.needs.goldenReason.length) console.log(`${pre.id}: note: it moves goldens (${c.needs.goldenReason.slice(0, 3).join(', ')}) with no Golden-Reason trailer: the train hands it back unless a commit says why.`);
    if (c.needs.pinMoves.length) console.log(`${pre.id}: note: it changes pinned expectations (${c.needs.pinMoves.slice(0, 3).join(', ')}) with no Pin-Moves trailer: the train hands it back unless a commit declares them.`);
  } catch (err) { console.warn(`[task done] note: could not work out the lane's tier (${err.message}); the train will`); }
  (await import('./hotspots.mjs')).warnAt('train-queue', { task: pre.id, agent: who }); // 2.60.0: lines another lane changes too
  if (kick && !tierC) {
    // How long a train it starts waits for a running one: STUDIO_TRAIN_LOCK_WAIT_MIN (older name STUDIO_TRAIN_WAIT_MIN), 120.
    const lockWait = Number([process.env.STUDIO_TRAIN_LOCK_WAIT_MIN, process.env.STUDIO_TRAIN_WAIT_MIN].map((v) => String(v ?? '').trim()).find((v) => v !== '' && Number.isFinite(Number(v))) ?? 120);
    let k;
    try { k = await (await import('./train-detach.mjs')).kickTrain(mainRoot(), { by: who, waitMin: lockWait }); } catch (err) { k = { how: 'failed', line: `Couldn't make sure a train runs (${err.message}); npm run task -- train --by <you> lands the queue.` }; }
    console.log(k.line);
    console.log(`Follow it: npm run task -- train status (the running train, its step and ETA, and the queue). It ends with task.train.done: ${pre.id} closes (task.done) when it lands, or comes back to the board with the train's reason (task.paused). Nothing more to run here: you can end your session.`);
    emitEvent({ type: 'task.done.queued', agent: who, task: pre.id, msg: `${pre.id}: task done queued the lane for the merge train (${k.how}${k.pid ? `, pid ${k.pid}` : ''})`, meta: { head: pre.head, branch: pre.branch, how: k.how, ...(k.pid ? { pid: k.pid } : {}) } });
  }
  if (kick) console.log(JSON.stringify({ id: pre.id, status: 'queued', branch: pre.branch, head: pre.head, ...(tierC ? { held: 'tier C: waits for the owner' } : {}) }, null, 2));
  return kick && tierC ? 1 : 0;
}

/**
 * The engine half of a task that is not landed yet: { engine, branch, target, ahead } when the task has an engine
 * record in another repository whose branch holds commits the engine's target doesn't have; else null.
 */
export function engineHalfOpen(taskId, root = mainRoot()) {
  const rec = engineTaskOf(taskId);
  if (!rec?.branch) return null;
  const repo = engineRepo(rec.engine);
  const target = engineTarget(rec.engine)?.cfg?.target || null;
  if (!repo || !target) return null;
  const g = gitInRootOf(repo);
  if (g('rev-parse', '--verify', '--quiet', `refs/heads/${rec.branch}^{commit}`).status !== 0 || g('rev-parse', '--verify', '--quiet', `refs/heads/${target}^{commit}`).status !== 0) return null;
  const ahead = Number(g('rev-list', '--count', `refs/heads/${target}..refs/heads/${rec.branch}`).stdout.trim()) || 0;
  void root;
  return ahead > 0 ? { engine: rec.engine, branch: rec.branch, target, ahead } : null;
}

/** What the merge train needs from the board (harness/train.mjs never imports this module). */
export function trainDeps(busyMod, { forDone = false } = {}) {
  return {
    close: (lane, ctx) => {
      const t = closeTrainTask(lane.task, lane.agent, { train: ctx.train, head: ctx.head, laneHead: lane.head, record: ctx.record, note: lane.note || '', repo: ctx.repo || null, target: ctx.target || null, checkout: ctx.checkout || null });
      if (t?.halfLanded) return { ok: true, half: true }; // 2.83: its engine half is still to land: the task stays open
      if (t?.sliceLanded) return { ok: true, half: true }; // 2.90 (f): one slice landed; the task is ready for the next
      return t?.error ? { ok: false, message: t.message } : t ? { ok: true, target: t } : { ok: false, message: `${lane.task} is not on the board` };
    },
    handBack: (lane, note, o = {}) => pauseTask(lane.task, lane.agent, note, { force: true, handBackCause: o.cause }),
    // Two-phase landing (harness/two-phase.mjs): a lane reverted after a red post-land check goes back to the backlog with its note.
    reopen: (task, note) => reopenTask(task, note, 'train'),
    board: () => parseNextQueue(),
    stopped: () => { const s = readStop(); return s ? `by ${s.by}${s.reason ? `: ${s.reason}` : ''}` : null; },
    taskStates: () => { const q = parseNextQueue(); return { open: new Set([...q.inProgress, ...q.backlog].map((t) => t.id)), done: new Set(q.done.map((t) => t.id)) }; },
    // The chain-tail task the train files (harness/train-tail.mjs): its start isn't held by --after (task-hold.mjs chainTail).
    fileTask: ({ title, after, chain = [], train = '' }) => {
      const t = addTask({ title, role: 'builder', priority: 'P0', agent: 'train', meta: { type: 'bug', promoted: true, origin: 'harness', after: [after], chainTail: { chain, train } } });
      if (t?.id && !t.error && !t.proposed && !t.duplicate) setHold(t.id, { chainTail: { chain, train, after } });
      return t;
    },
    // ONE fix task per test the flake triager quarantined (harness/flakes.mjs; the board dedupes by title).
    fileFlakeTask: ({ title, test, label }) => addTask({ title, role: 'builder', priority: 'P1', agent: 'train', meta: { type: 'bug', promoted: true, origin: 'harness', flake: { test, label } } }),
    fileRescue: ({ task, n, why }) => addTask({ title: `Rescue ${task}: handed back ${n} times`, role: 'producer', priority: 'P0', agent: 'train', meta: { promoted: true, origin: 'harness', handBackCap: { task, n, why: String(why || '').slice(0, 300) } } }),
    // 2.97 (d): no train starts during a drain; one that waited while the harness changed starts again (not task done's own).
    drained: () => drainLine(),
    ...(forDone ? {} : {
      restart: () => restartTrain(),
      markRunning: (t, a) => { busyMod.markDoneRunning(t, a).catch(() => {}); },
      clearRunning: (t) => { busyMod.clearDoneRunning(t).catch(() => {}); },
    }),
  };
}

/**
 * Hand a task back: the agent is out of usage, being swapped, or stuck. The task goes to the top of the queue, the
 * claim is released, and the note tells the next agent where things stand. The watcher (harness/watch.mjs) does the
 * same for claims that expired with no word.
 */
/** Is this lock owner a launcher session that is still running? Unknown owners (hand-run agents) count as running. */
function holderRunning(owner) {
  let s;
  try {
    s = JSON.parse(fs.readFileSync(path.join(STUDIO_STATE_DIR, 'agents', `${owner}.json`), 'utf8'));
  } catch {
    return true; // not a launcher session: it may be running by hand
  }
  if (s.status !== 'running') return false;
  return recordAlive(s);
}
/** A hand-back note is at most this many characters (20 lines). */
export const HANDBACK_MAX = 2400;
/**
 * A whole hand-back entry (its "## <time> · <who>" heading, the harness's facts block and the prose) is at most this
 * many characters (under 3k): the prose is cut to what is left after the facts.
 */
export const HANDBACK_ENTRY_MAX = 2900;
const HANDBACK_CUT = '(Cut to 20 lines. Keep hand-back notes short: done, not done, files touched, next step, proof.)';
/** Is `lock` (a claim, or null) the claim `expect` describes: 'none', or { owner, claimedAt }? */
export function sameClaim(lock, expect) {
  if (expect === 'none' || expect === null) return !lock;
  return Boolean(lock) && lock.owner === expect.owner && String(lock.claimedAt || '') === String(expect.claimedAt || '');
}

/**
 * `expect`: the claim the caller decided on ('none', or { owner, claimedAt } from listLocks). It is checked again
 * under the board lock, and the hand-back is skipped ({ error: 'claim-changed' }) if the claim changed meanwhile (the
 * watcher decides from a read made at the start of its pass and could otherwise release a fresh re-claim).
 */
/**
 * 2.86: the commits the hooks check listed (its "  <sha8> <subject> — <why>" lines) when none of them is this task's
 * own: a commit is the task's when its message names the task, or (in a lane copy) when the studio's main branch does not
 * have it. Returns the short shas, or null (no commit listed, or one of them is the task's).
 */
export function foreignHookCommits(output, taskId, { cwd = REPO_ROOT, lane = inLaneCopy(), main = () => mainBranchOf(mainRoot()) } = {}) {
  const shas = [...new Set([...String(output || '').matchAll(/^\s{2}([0-9a-f]{7,40}) /gm)].map((m) => m[1]))];
  if (!shas.length || !taskId) return null;
  const names = new RegExp(`(^|[^\\w-])${String(taskId).replace(/[^\w-]/g, '')}(?![\\w-])`);
  let mainRef = null;
  if (lane) { try { mainRef = main() || null; } catch { mainRef = null; } if (!mainRef) return null; }
  for (const sha of shas) {
    const msg = spawnSync('git', ['log', '-1', '--format=%B', sha], { windowsHide: true, cwd, encoding: 'utf8' });
    if (msg.status !== 0 || names.test(msg.stdout || '')) return null;
    if (lane && spawnSync('git', ['merge-base', '--is-ancestor', sha, mainRef], { windowsHide: true, cwd }).status !== 0) return null;
  }
  return shas;
}

/** When this task's newest session started (ms), 0 when unknown. */
const lastStartMs = (id) => readRecentEvents(20000).filter((e) => e.task === id && e.type === 'task.start').reduce((t, e) => Math.max(t, Date.parse(e.ts) || 0), 0);
/** Commits in this lane copy since the task's newest start; undefined outside a lane copy (the count is unknown). */
function laneCommitsSinceStart(id) {
  if (!inLaneCopy()) return undefined;
  const head = readRecentEvents(20000).filter((e) => e.task === id && e.type === 'task.start' && e.meta?.head).pop()?.meta.head;
  const r = head && spawnSync('git', ['rev-list', '--count', `${head}..HEAD`], { windowsHide: true, cwd: REPO_ROOT, encoding: 'utf8' });
  return r && r.status === 0 ? Number(r.stdout.trim()) : undefined;
}

export function pauseTask(taskId, agent = null, note = '', { force = false, expect, cause, handBackCause, ownerStep, commits, fixedCause, klass } = {}) {
  let lock = lockStatus(`task:${taskId}`);
  if (lock.locked && lock.lock.owner !== agent && !force && holderRunning(lock.lock.owner)) {
    return { error: 'locked', message: `Task ${taskId} is claimed by ${lock.lock.owner}, which is still running. Only that owner can hand it back (or stop it: npm run agent -- stop ${lock.lock.owner}).` };
  }
  let q = null;
  let target = null;
  let changed;
  withBoard(() => {
    q = parseNextQueue();
    const idx = q.inProgress.findIndex((t) => t.id === taskId);
    if (idx === -1) return;
    if (expect !== undefined) {
      const now = lockStatus(`task:${taskId}`);
      if (!sameClaim(now.lock || null, expect)) { changed = now.lock || null; return; }
      lock = now;
    }
    [target] = q.inProgress.splice(idx, 1);
    target.status = 'backlog';
    q.backlog.unshift(target);
    writeNextQueue(q);
    if (lock.locked) release(`task:${taskId}`, lock.lock.owner);
  });
  if (changed !== undefined) return { error: 'claim-changed', lock: changed, message: `${taskId} was not handed back: ${changed ? `${changed.owner} claimed it ${changed.claimedAt ? `at ${String(changed.claimedAt).slice(11, 19)}` : 'just now'}` : 'its claim was released'} after this decision was made.` };
  if (!target) return null;
  const who = agent || lock.lock?.owner || 'unknown';
  const freed = [];
  const mine = listLocks().filter((l) => l.owner === who);
  if (!mine.some((l) => l.key.startsWith('task:'))) for (const l of mine) if (release(l.key, who).ok !== false) freed.push(l.key);
  // A hand-back note is for the next agent: 20 lines at most, in a fixed shape (done, not done, files, next step,
  // proof); longer notes are cut. Facts a caller put in front (the merge train's drop) are kept whole; the events,
  // breaker and "blocked by" hold read only the prose. The harness's facts (harness/handback-facts.mjs) are built first
  // and the prose is cut to the room they leave.
  const given = splitFacts(note);
  const prose = given.prose;
  const facts = given.facts || factsFor(target.id, prose || 'No note left.', { agent: lock.lock?.owner || agent });
  const heading = `## ${new Date().toISOString()} · ${who}`;
  const releasedLine = freed.length ? `Released claims: ${freed.join(', ')}` : '';
  const released = releasedLine.length > 300 ? `${releasedLine.slice(0, 299)}…` : releasedLine;
  const room = Math.max(0, HANDBACK_ENTRY_MAX - heading.length - 1 - (facts ? facts.length + 1 : 0) - (released ? released.length + 1 : 0));
  note = prose;
  const capLines = String(note || '').split('\n');
  const proseMax = Math.min(HANDBACK_MAX, room);
  if (capLines.length > 20 || String(note || '').length > proseMax) note = `${capLines.slice(0, 20).join('\n').slice(0, Math.max(0, Math.min(HANDBACK_MAX, room - HANDBACK_CUT.length - 1)))}\n${HANDBACK_CUT}`;
  if (released) note = `${note || 'No note left.'}\n${released}`;
  fs.mkdirSync(HANDOFF_DIR, { recursive: true });
  const file = handoffFile(taskId);
  const head = fs.existsSync(file) ? '' : `# Handoff notes for ${target.id}: ${target.title}\n\nNewest last. Read these before you pick the task up.\n`;
  // 2.99 (f): a checklist session that left no commit and marked no item says so, in the file only (not a failure note).
  const idle = (() => { try { return idleLine(target.id, { commits: commits ?? laneCommitsSinceStart(target.id), sinceMs: lastStartMs(target.id) }); } catch { return ''; } })();
  fs.appendFileSync(file, `${head}\n${heading}\n${facts ? `${facts}\n` : ''}${note || 'No note left.'}\n${idle ? `${idle}\n` : ''}`);
  syncCurrentTaskCheckpoint(q.inProgress[0] || null, `Paused ${target.id}: ${note || 'handed back'}`);
  let ownerStepNow = ownerStep || null;
  if (!ownerStepNow && !cause) { try { ownerStepNow = ownerStepForHandBack(target.id, readRecentEvents(20000)); } catch { /* a hint, never a blocker */ } }
  const pauseMeta = { ...(isFailureNote(note) ? { reasonKey: reasonKey(note) } : {}), ...(cause || fixedCause ? { cause: cause || fixedCause } : {}), ...(handBackCause ? { handBackCause } : {}), ...(ownerStepNow ? { ownerStep: ownerStepNow } : {}), ...(Number(commits) > 0 ? { commits: Number(commits) } : {}) };
  emitEvent({ type: 'task.paused', agent: who, task: target.id, status: 'paused', msg: `Handed back ${target.id}: ${note || 'no note'}`, meta: { ...pauseMeta, ...classMeta('task.paused', pauseMeta, klass) } });
  if (!cause && isFailureNote(note)) { try { canaryEnd(target.id, 'handed-back', { agent: who }); } catch { /* a record, never a blocker */ } }
  // A hand-back that names a step only the owner can do waits for the owner (harness/owner-only.mjs), before the breaker.
  const ownerPark = cause ? null : parkIfOwnerOnly(target.id, `${given.prose || ''}\n${note || ''}`, { who });
  const tripped = ownerPark ? ownerPark.why : checkBreaker(target.id, note, who, Date.now(), fixedCause) || (cause ? null : parkForCause(target.id, fixedCause, note, who));
  const deps = [...String(note || '').matchAll(/\b(?:blocked (?:by|on)|waits? (?:for|on)|needs|after)\s+((?:T-\d+(?:\s*(?:,|and)\s*)?)+)/gi)].flatMap((m) => m[1].match(/T-\d+/g) || []);
  const open = deps.filter((d) => d !== target.id && !q.done.some((t) => t.id === d) && [...q.inProgress, ...q.backlog].some((t) => t.id === d));
  if (open.length) setHold(target.id, { after: [...new Set([...(readHolds()[target.id]?.after || []), ...open])] }, { by: who, msg: `${target.id} waits for ${open.join(', ')} (from ${who}'s hand-back note)` });
  // The attempt ledger (harness/attempts.mjs): a failure or owner-only hand-back, never one the harness or a person caused.
  if (!cause && handBackCause !== 'own-tests' && (ownerPark || isFailureNote(note))) {
    const doneNow = new Set(q.done.map((t) => t.id));
    const blockers = [...new Set([...open, ...(readHolds()[target.id]?.after || [])])].filter((id) => !doneNow.has(id));
    recordAttempt(target.id, { agent: who, endLabel: ownerPark ? 'owner-only' : tripped ? 'breaker' : /^Round cap\b/.test(String(note || '').trim()) ? 'cap' : 'hand-back', reasonKey: reasonKey(note), blockers, ownerOnly: Boolean(ownerPark), cause: fixedCause });
  }
  return { ...target, handoffFile: path.relative(REPO_ROOT, file), waitsFor: open, ...(tripped ? { parked: tripped } : {}) };
}

/**
 * Why a task id given to --after (task add, task after) can't be waited for, or '' when all are on the board
 * (studio/NEXT.md or DONE.md; same test as harness/worktree.mjs taskOnBoard). A board that can't be read refuses nothing.
 */
export function unknownAfter(ids) {
  // 2.90 (a): an open proposal is a valid wait too (promote moves the wait to the task it becomes).
  const open = proposalState().open;
  const bad = ids.filter((id) => !/^[A-Z]+-\d+$/.test(id) || (taskOnBoard(id) === false && !open.has(id)));
  return bad.length ? `${bad.join(', ')} ${bad.length > 1 ? 'are' : 'is'} not a task id on the board (studio/NEXT.md, studio/DONE.md): a task can't wait for it. Check the id (npm run task -- list).` : '';
}

export const PRODUCER_NAME = () => process.env.STUDIO_PRODUCER_NAME || 'producer';

/**
 * How long a task claim must be old, and the board quiet, before the watcher treats a claim on a task that isn't in
 * progress as left behind (STUDIO_CLAIM_LEAK_GRACE_SEC, 60): `task done`/`pause` move the task first and free the claim
 * a moment later; `task start` claims a moment before the move.
 */
export const claimLeakGraceMs = () => {
  const v = Number(process.env.STUDIO_CLAIM_LEAK_GRACE_SEC);
  return (process.env.STUDIO_CLAIM_LEAK_GRACE_SEC !== undefined && process.env.STUDIO_CLAIM_LEAK_GRACE_SEC !== '' && Number.isFinite(v) ? Math.max(0, v) : 60) * 1000;
};

/**
 * Free a `task:` claim nobody can be using: its task is done, waiting, or not on the board. Under the board lock, and
 * only if the claim is still the one the caller saw (`expect`: { owner, claimedAt }) and the task is still not in
 * progress. Returns { released, where, owner } or { released: false, why }.
 */
export function releaseLeakedClaim(taskId, expect) {
  return withBoard(() => {
    const q = parseNextQueue();
    if (q.inProgress.some((t) => t.id === taskId)) return { released: false, why: 'in progress' };
    const l = lockStatus(`task:${taskId}`).lock || null;
    if (!l || !sameClaim(l, expect)) return { released: false, why: 'changed' };
    const where = q.done.some((t) => t.id === taskId) ? 'done' : q.backlog.some((t) => t.id === taskId) ? 'waiting' : 'not on the board';
    const r = release(`task:${taskId}`, l.owner);
    return r.released ? { released: true, where, owner: l.owner } : { released: false, why: r.reason || 'not released' };
  });
}

export function boardChangedAt() {
  let t = 0;
  for (const f of [NEXT_FILE, DONE_FILE]) { try { t = Math.max(t, fs.statSync(f).mtimeMs); } catch { /* not written yet */ } }
  return t;
}

/**
 * Reopen finished work that turned out wrong. Counts as a bug against the model that closed it
 * (harness/scorecard.mjs). The reason goes into the task's handoff notes.
 */
export function reopenTask(taskId, reason = '', agent = PRODUCER_NAME()) {
  let target = null;
  let freed = null;
  withBoard(() => {
    const q = parseNextQueue();
    const idx = q.done.findIndex((t) => t.id === taskId);
    if (idx === -1) return;
    [target] = q.done.splice(idx, 1);
    target.title = target.title.replace(/\s*_\(✓ .*\)_$/, '');
    target.status = 'backlog';
    q.backlog.unshift(target);
    writeNextQueue(q);
    // A claim left on the finished task (its `task done` was killed after the board write) would keep every agent off
    // the reopened task. A claim younger than the grace is a start in flight: left alone.
    const l = lockStatus(`task:${taskId}`).lock;
    if (l && Date.now() - (Date.parse(l.claimedAt || '') || 0) >= claimLeakGraceMs() && release(`task:${taskId}`, l.owner).released) freed = l.owner;
  });
  if (!target) return null;
  if (freed) reason = `${reason || 'No reason given.'}\n(${freed}'s claim, left from when it was done, was released.)`;
  fs.mkdirSync(HANDOFF_DIR, { recursive: true });
  const file = handoffFile(taskId);
  const head = fs.existsSync(file) ? '' : `# Handoff notes for ${target.id}: ${target.title}\n\nNewest last. Read these before you pick the task up.\n`;
  fs.appendFileSync(file, `${head}\n## ${new Date().toISOString()} · ${agent} (reopened)\n${reason || 'No reason given.'}\n`);
  emitEvent({ type: 'task.reopened', agent, task: target.id, status: 'reopened', msg: `Reopened ${target.id}: ${reason || 'no reason given'}` });
  return target;
}

/**
 * The Game Bible's rules for new tasks. No Bible: everything is allowed. With one, build tasks (type "change") wait
 * until a person signs it (--prototype throwaways excepted), name their phase (--phase 1|2|3, which must be open), say
 * what they serve (--serves pillar:<name> or layer:<kept layer>), and can't touch a crossed-out layer. Warns when the Director hasn't reviewed lately.
 */
/** Existing files or folders named in a --scope text (a/b/c.js), used as the lane when none is given. A region (a/sim.ts#symbol) is kept. */
function scopePaths(text) {
  return [...new Set(String(text || '').split(/[\s,;]+/).map((w) => w.replace(/^[`'"(]+|[`'").:]+$/g, '').replace(/\\/g, '/').replace(/^\.\//, '').replace(/\/+$/, '')).filter((w) => /^[\w.-]+\/[\w./-]*(#[\w$.-]+)?$/.test(w) && !w.includes('..') && fs.existsSync(path.join(REPO_ROOT, w.split('#')[0]))))];
}

/** 3.00 (b): a lane as it is set, checked where it is worked (harness/lane-infer.mjs checkLane): { lane, notes }. */
function checkedLane(raw, engine = null) {
  const entries = laneEntries(raw);
  if (!entries.length || ['all', '.', 'none'].includes(String(raw).trim())) return { lane: raw, notes: [] };
  try { const c = checkLane(entries, { engine, root: mainRoot() }); return { lane: c.entries.join(','), notes: c.notes }; } catch { return { lane: raw, notes: [] }; }
}

/**
 * 3.00 (b): what a child of a split takes from its open parent unless it sets it: { priority, track, scope, lane }; the
 * lane narrowed to the parent's entries the child's text names, else all of them. null when the parent isn't open.
 */
function splitChild(parentId, text = '') {
  const q = parseNextQueue();
  const parent = [...q.inProgress, ...q.backlog].find((t) => t.id === parentId);
  if (!parent) return null;
  const rec = (() => { try { return engineTaskOf(parentId); } catch { return null; } })();
  const events = readRecentEvents(20000);
  const track = rec?.track || trackOf(parentId, events);
  const entries = laneEntries(laneOf(parentId, events) || '');
  const low = String(text).toLowerCase();
  const named = entries.filter((e) => { const p = e.split('#')[0].toLowerCase(); const stem = path.posix.basename(p).split('.')[0]; return low.includes(p) || (stem.length > 3 && low.includes(stem)); });
  return { priority: parent.priority, ...(track ? { track } : {}), ...(rec?.scope ? { scope: rec.scope } : {}), ...(entries.length ? { lane: (named.length ? named : entries).join(',') } : {}) };
}

export function gateTask({ title, role = 'builder', meta = {} }) {
  const b = readBible();
  const warnings = [];
  // A builder's code task from `task add` names its folders (--lane/--paths/--part) or they are worked out from its
  // title; else it would count as "the whole game" and stop every other builder. All missing flags are named at once.
  const buildTask = ['change', 'system'].includes(taskType({ title, role }));
  const laneMode = laneRequired();
  const laneNeeded = Boolean(meta.requireLane) && laneMode !== 'off' && role === 'builder' && buildTask && !meta.lane && !meta.paths?.length && !meta.part && !meta.wholeGame && !inferLaneAtAdd({ title, meta });
  const laneMissing = laneNeeded && laneMode === 'on';
  if (laneNeeded && !laneMissing) warnings.push(`${title}: no folders given (--lane <folders>, --paths, --part; --lane all for the whole game on purpose). A builder task with no folders counts as working on the whole game: no other builder runs beside it. npm run task -- lane <ID> <folders> sets them later; STUDIO_REQUIRE_LANE=on refuses such a task.`);
  const LANE_FLAG = '--lane <folder>[,<folder>…] (or --paths <files>, or --part sim|renderer; --lane all means the whole game on purpose)';
  if (!b || !buildTask) return laneMissing ? { ok: false, message: `Missing flag: ${LANE_FLAG}. A builder task with no folders would count as working on the whole game and block every other builder.` } : { ok: true, warnings };
  const notLayers = new Set(String(meta.notLayer || '').split(',').filter(Boolean));
  const crossed = crossedLayersIn(title, b).filter((l) => !notLayers.has(l.id));
  if (crossed.length) return { ok: false, message: `"${title}" touches a crossed-out layer: ${crossed.map((l) => `${l.label} (the word "${l.word}")`).join(', ')} (studio/bible/NOT-DOING.md). If the task really is about that, only a person brings the layer back: npm run bible -- layer ${crossed[0].id} yes --by <name>. If the word means something else here, reword the title, or add --not-layer ${crossed[0].id} (logged for the Director's drift report).` };
  if (notLayers.size) emitEvent({ type: 'task.scope_override', agent: meta.by || PRODUCER_NAME(), to: 'director', msg: `"${title}" queued with --not-layer ${[...notLayers].join(',')}: the title matched a crossed-out layer's keyword, and the author says it is not about that layer` });
  if (meta.prototype || meta.infra || /^prototype\b/i.test(title)) return laneMissing ? { ok: false, message: `Missing flag: ${LANE_FLAG}. A builder task with no folders would count as working on the whole game and block every other builder.` } : { ok: true, warnings };
  if (b.signed && b.amended) return { ok: false, message: `The Game Bible changed after ${b.signed.by} signed it (${b.amended.changes.map((c) => c.field).join(', ')}). New build tasks wait until a person re-signs the new design: npm run bible -- sign --by <name> [--via "<where they approved>"]. Work already queued carries on.` };
  if (!b.signed) return { ok: false, message: 'The Game Bible is not signed yet, so this is still pre-production: build tasks wait. Allowed now: studies, storyboards, docs, throwaway prototypes (--prototype) and tooling that isn\'t game content (--infra). See npm run bible -- check.' };
  // An engine porter's "Port ..." translates rules the web game already has (the web game is its spec, as its brief's
  // port card says): it names no phase and no pillar. Its type and its checks stay a build task's.
  if (role === 'engine-porter' && /^port\b/i.test(title)) return { ok: true, warnings };
  const phase = Number(meta.phase);
  const phaseBad = ![1, 2, 3].includes(phase);
  const serves = String(meta.serves || '');
  const pillarOk = /^pillar:/i.test(serves) && (b.pillars || []).some((p) => p.name.toLowerCase().startsWith(serves.slice(7).trim().toLowerCase()) && serves.slice(7).trim());
  const layerId = /^layer:/i.test(serves) ? serves.slice(6).trim() : null;
  const layerOk = layerId && b.layers?.[layerId]?.answer === 'yes';
  const servesBad = !pillarOk && !layerOk;
  if (phaseBad || servesBad || laneMissing) {
    const kept = LAYERS.filter((l) => b.layers?.[l.id]?.answer === 'yes').map((l) => `layer:${l.id}`);
    const parts = [];
    if (phaseBad) parts.push('--phase 1 (early) | 2 (mid) | 3 (endgame): which part of the game it is for');
    if (servesBad) parts.push(`--serves ${[...(b.pillars || []).map((p) => `pillar:${p.name}`), ...kept].slice(0, 6).join(' | ')}${layerId && b.layers?.[layerId]?.answer === 'no' ? `; ${layerId} is crossed out` : ''}`);
    if (laneMissing) parts.push(LANE_FLAG);
    const first = (b.pillars || [])[0] ? `pillar:${b.pillars[0].name}` : kept[0] || 'pillar:<name>';
    const fix = `npm run task -- add "${title}" --role ${role} --phase ${phaseBad ? 1 : phase} --serves ${servesBad ? first : serves}${meta.lane ? ` --lane ${meta.lane}` : laneMissing ? ' --lane <folder>' : ''}`;
    const msg = parts.length === 1 && phaseBad ? 'Build tasks say which part of the game they are for: --phase 1 (early), 2 (mid) or 3 (endgame).' : parts.length === 1 && servesBad ? `Say what this serves: ${parts[0]}.` : `Missing flag${parts.length > 1 ? 's' : ''}:\n${parts.map((x) => `  ${x}`).join('\n')}`;
    return { ok: false, message: `${msg}\nWorking command: ${fix}` };
  }
  if (phase > (b.phase?.open || 1)) {
    return { ok: false, message: `Phase ${phase} isn't open yet (open: ${b.phase?.open || 1}). Finish and prove the earlier phase first; designing later phases is fine as a study or docs task.` };
  }
  const r = latestReview();
  const since = r ? r.at : 0;
  const builds = readRecentEvents(5000).filter((e) => e.type === 'task.added' && e.meta?.build && Date.parse(e.ts) > since).length;
  if (!r || Date.now() - r.at > 24 * 3600 * 1000 || builds >= 10) warnings.push(`The Director hasn't reviewed ${r ? `in ${builds >= 10 ? `${builds} build tasks` : 'over a day'}` : 'yet'}. Before generating more tasks: npm run director -- ping --reason "new tasks for Phase ${phase}"`);
  return { ok: true, warnings };
}

/**
 * A task id is never reused: the next id is one past the highest ever issued, on the board, in the event log (a dropped
 * task keeps its number there) and in <main>/.studio/task-counter, chosen under a short lock.
 */
export function allocateTaskId(q = parseNextQueue()) {
  const num = (id) => (/^T-(\d+)$/.test(String(id || '')) ? Number(String(id).slice(2)) : 0);
  const root = mainRoot();
  const counter = path.join(root, '.studio', 'task-counter');
  const pick = () => {
    let max = 0;
    for (const t of [...q.inProgress, ...q.backlog, ...q.done]) max = Math.max(max, num(t.id));
    for (const e of readRecentEvents(0)) if (e.type === 'task.added') max = Math.max(max, num(e.task));
    try { max = Math.max(max, Number(fs.readFileSync(counter, 'utf8').trim()) || 0); } catch {}
    const next = max + 1;
    writeAtomic(counter, `${next}\n`, { fsync: false });
    return `T-${String(next).padStart(3, '0')}`;
  };
  try {
    return withLandLock(root, pick, { name: 'task-id', waitMs: 10000 });
  } catch (err) {
    if (err.code !== 'LAND_BUSY') throw err;
    return pick();
  }
}

/**
 * `task add ... --start --agent X` queues the task and starts it for X in one step; the claim is taken before the task
 * appears on the board. The result is the started task, or the queued one with `startError` (a hold, the budget, a stop).
 */
export function addTask(opts) {
  const startFor = opts?.startFor || null;
  if (!startFor) return addTaskInner(opts);
  if (SHARED_OWNERS.has(String(startFor).trim().toLowerCase())) return { error: 'owner-required', message: `--start needs a unique --agent (e.g. claude-a), not "${startFor}".` };
  const created = addTaskInner(opts);
  if (!created?.id || created.error || created.proposed) return created;
  const started = startTask(created.id, startFor, { model: opts.model || null });
  const out = { ...created };
  if (started && !started.error) return { ...out, status: 'in_progress', owner: startFor, ...(started.brief ? { brief: started.brief } : {}), started: true };
  if (!created.duplicate) { try { release(`task:${created.id}`, startFor); } catch { /* the watcher frees a claim on a waiting task */ } }
  return { ...out, started: false, startError: started?.message || (started?.lock?.owner ? `claimed by ${started.lock.owner}` : 'not started') };
}

function addTaskInner({ title, role = 'builder', priority = 'P1', agent = PRODUCER_NAME(), meta = {}, startFor = null, overlap = true }) {
  if (!meta.promoted && agent && !isDecider(agent, process.env)) {
    try {
      const board = parseNextQueue();
      const held = listLocks().filter((l) => l.owner === agent && l.key.startsWith('task:')).map((l) => l.key.slice(5));
      const stuck = held.map((id) => [...board.inProgress, ...board.backlog].find((t) => t.id === id)).filter(Boolean).map((t) => rescueOf(t.title)).filter(Boolean);
      if (stuck.some((sid) => new RegExp(`\\b${sid}\\b`).test(title))) meta = { ...meta, promoted: true, origin: 'rescue' };
    } catch {}
  }
  try {
    const norm = (x) => String(x || '').trim().replace(/\s+/g, ' ').toLowerCase();
    const board = parseNextQueue();
    const same = [...board.inProgress, ...board.backlog].find((t) => norm(t.title) === norm(title));
    if (same) return { id: same.id, priority: same.priority, role: same.role, title: same.title, status: board.inProgress.includes(same) ? 'in-progress' : 'backlog', duplicate: true, warnings: [`already queued as ${same.id}: not added again`] };
  } catch {}
  // Only the Director, Producer and planner (and people) add to the live queue; anyone else's add waits in
  // studio/proposed.json with a one-line reason until the Producer promotes it.
  if (!meta.promoted && !isDecider(agent, process.env)) {
    const pr = propose({ title, role, priority, agent, meta, why: meta.why });
    if (pr) return pr;
  }
  if (meta.why) meta = { ...meta, why: undefined };
  const gate = gateTask({ title, role, meta });
  if (!gate.ok) {
    emitEvent({ type: 'task.refused', agent, status: 'blocked', msg: `Not queued: ${title}. ${gate.message}` });
    return { error: 'gated', message: gate.message };
  }
  if (meta.requireLane) { const { requireLane: _r, ...rest } = meta; meta = rest; }
  if (['change', 'system'].includes(taskType({ title, role }))) meta = { ...meta, build: true };
  // Overlap with open tasks' lanes, lanes in flight and near-duplicate titles (harness/task-overlap.mjs).
  // Advisory unless STUDIO_OVERLAP=block. A planner's split and a rescue's pieces overlap their parent on purpose.
  const ov = overlap && !meta.splitOf && !meta.splits && !fromRescueMeta(meta) ? overlapCheck({ title, role, meta, phase: 'add', agent, board: parseNextQueue() }) : { found: [], lines: [], block: false };
  if (ov.block) return { error: 'overlap', message: ov.lines.join('\n') };
  if (ov.lines.length) gate.warnings.push(...ov.lines);
  // 2.85 (f): a fix of a vision fix (causedBy/fixOf) is one too; a vision fix carries a [vision] mark in its title, as a
  // [chore] tag is carried (the board line's format is unchanged: harness/board-line.mjs TASK_LINE_RE reads it as title).
  if (!meta.visionFix && (meta.causedBy || meta.fixOf)) { try { if (parentIsVisionFix(meta, readRecentEvents(20000))) meta = { ...meta, visionFix: true, visionInherited: String(meta.causedBy || meta.fixOf) }; } catch { /* not marked */ } }
  if (meta.visionFix && !/\[vision\]/i.test(title)) title = `${title} [vision]`;
  const newTask = {
    id: allocateTaskId(parseNextQueue()),
    priority: priority.toUpperCase(),
    role,
    title,
    status: 'backlog',
  };
  const fromRescue = meta.origin === 'rescue';
  meta = { ...meta, origin: originOf({ origin: meta.origin, agent, asked: meta.asked }), ...(fromRescue ? { rescueSplit: true } : {}) };
  if (startFor) {
    const c = claim(`task:${newTask.id}`, startFor);
    if (!c.ok) return { error: 'locked', message: `${newTask.id} couldn't be claimed for ${startFor}: ${c.message || c.reason}. Nothing was queued.` };
  }
  try {
    withBoard(() => {
      const q = parseNextQueue();
      q.backlog.push(newTask);
      writeNextQueue(q);
    });
  } catch (err) {
    if (startFor) { try { release(`task:${newTask.id}`, startFor); } catch { /* not queued: the watcher frees it */ } }
    throw err;
  }
  if (meta.after?.length) setHold(newTask.id, { after: meta.after });
  // 3.00 (b): a part of an open task (--split-of, task split) is listed on it: it starts no session and closes with its parts.
  const board = meta.splitOf ? parseNextQueue() : null;
  if (board && [...board.inProgress, ...board.backlog].some((t) => t.id === meta.splitOf)) {
    updateHolds((all) => { const h = all[meta.splitOf] || {}; all[meta.splitOf] = { ...h, split: { ...(h.split || {}), children: [...new Set([...(h.split?.children || []), newTask.id])] } }; });
  }
  if (meta.origin === 'agent-proposed' && !fromRescue && isMechanic(title, meta)) {
    setHold(newTask.id, { needsYes: { by: agent, at: new Date().toISOString() } });
    newTask.needsYes = true;
  }
  emitEvent({
    type: 'task.added',
    agent,
    task: newTask.id,
    msg: `Queued ${newTask.id} [${newTask.priority}] (${newTask.role}): ${newTask.title}`,
    meta,
  });
  // An engine pass (--track engine:<name>) keeps its engine, branch, scope and visual check in its own record
  // (.studio/engine/tasks.json), not only in the task.added meta (which can fall out of the last 20000 events).
  recordEngineTaskAtAdd(newTask.id, meta);
  let split = null;
  if (role === 'builder' && Number(meta.size) > SIZE_CAP && !meta.splitOf && !meta.splits) {
    split = addTask({ title: `Split ${newTask.id} into builder tasks of size ${SIZE_CAP} or less: ${title}`.slice(0, 200), role: 'planner', priority: newTask.priority, agent, meta: { splits: newTask.id, infra: true, origin: meta.origin === 'dev-asked' ? 'dev' : undefined, asked: meta.asked, promoted: true } });
    if (split?.id) {
      setHold(newTask.id, { after: [...new Set([...(readHolds()[newTask.id]?.after || []), split.id])] }, { by: agent, msg: `${newTask.id} (size ${meta.size}) waits for its split ${split.id}` });
      emitEvent({ type: 'task.split_needed', agent, task: newTask.id, to: 'planner', msg: `${newTask.id} is size ${meta.size} (builder cap ${SIZE_CAP}): ${split.id} splits it`, meta: { split: split.id, size: meta.size } });
    }
  }
  let tricks = null;
  if (process.env.STUDIO_AUTO_TRICKS !== '0') {
    try {
      const r = attachTricks(newTask.id, { title, tags: [role, meta.type, meta.part, meta.track].filter(Boolean), by: agent, max: meta.tricks ?? null });
      tricks = r.tricks?.length ? r.tricks.map((t) => t.id || t.text.slice(0, 40)) : null;
    } catch {
    }
  }
  const extra = { ...(split?.id ? { split: split.id } : {}), ...(tricks ? { tricks } : {}) };
  return gate.warnings.length ? { ...newTask, ...extra, warnings: gate.warnings } : { ...newTask, ...extra };
}

const fromRescueMeta = (meta) => meta?.origin === 'rescue' || meta?.rescueSplit;

function engineTargetsQuiet() { try { return Object.keys(readJson(path.join(REPO_ROOT, 'studio', 'game.json'))?.engines || {}).filter((n) => /^[a-z][a-z0-9-]{1,30}$/.test(n)); } catch { return []; } }

/** The engine record of a task added on an engine track (harness/engine-tracks.mjs). Never throws. */
function recordEngineTaskAtAdd(id, meta = {}) {
  const m = String(meta.track || '').match(/^engine:([a-z][a-z0-9-]{1,30})$/);
  if (!m) return;
  try {
    const refs = Array.isArray(meta.refs) ? meta.refs : [];
    const rec = { engine: m[1], track: meta.track, branch: typeof meta.branch === 'string' ? meta.branch : null, scope: typeof meta.scope === 'string' ? meta.scope : null, visual: meta.visualCheck || refs.length ? { required: true, refs } : null, by: meta.origin || null };
    const f = path.join(mainRoot(), '.studio', 'engine', 'tasks.json');
    let all = {};
    try { all = JSON.parse(fs.readFileSync(f, 'utf8')) || {}; } catch { all = {}; }
    all[id] = { ...rec, at: new Date().toISOString() };
    writeJson(f, all);
  } catch { /* the task.added event still carries the track */ }
}

/** Take a waiting task off the queue. Work in progress is handed back first. The why is kept. */
export function dropTask(id, { by = actor(), why } = {}) {
  if (typeof why !== 'string' || !why.trim()) return { ok: false, message: 'Say why it is dropped: --why "…" (kept in the event log and the task\'s notes).' };
  let t = null;
  const refused = withBoard(() => {
    const q = parseNextQueue();
    if (q.inProgress.some((x) => x.id === id)) return { ok: false, message: `${id} is in progress. Pause it first (npm run task -- pause ${id} --note "…"), then drop it.` };
    const i = q.backlog.findIndex((x) => x.id === id);
    if (i === -1) return { ok: false, message: `${id} isn't waiting in the queue.` };
    [t] = q.backlog.splice(i, 1);
    writeNextQueue(q);
    return null;
  });
  if (refused) return refused;
  setHold(id, { needsYes: null, parked: null, after: null });
  fs.mkdirSync(HANDOFF_DIR, { recursive: true });
  fs.appendFileSync(handoffFile(id), `\n## ${new Date().toISOString()} · ${by} (dropped)\n${why}\nTitle was: ${t.title}\n`);
  emitEvent({ type: 'task.dropped', agent: by, task: id, msg: `${by} dropped ${id} (${t.title}): ${why}`, meta: { task: t } });
  return { ok: true, message: `${id} is off the queue. Its title and why are in the event log; re-add it with task add if needed.` };
}

/**
 * 2.93: close a waiting task as a duplicate of another, without starting it. It goes through dropTask: no session
 * attempt (so no failure) and no DONE line (so not landed work). Refused: unknown or same T-x, in progress, queued.
 */
export async function duplicateTask(id, { of, by = actor(), why = '' } = {}) {
  const q = parseNextQueue();
  if (!id || !of) return { ok: false, message: 'Usage: npm run task -- duplicate <TASK_ID> --of <T-x> --by <name> [--why "…"]' };
  if (id === of) return { ok: false, message: `${id} cannot be a duplicate of itself.` };
  if (![...q.inProgress, ...q.backlog, ...q.done].some((x) => x.id === of)) return { ok: false, message: `${of} is not on the board or in the done list, so ${id} was not closed.` };
  if (q.inProgress.some((x) => x.id === id)) return { ok: false, message: `${id} is in progress, so it was not closed. Pause it first (npm run task -- pause ${id} --note "…"), then close it as a duplicate.` };
  const eng = (() => { try { return engineTaskOf(id)?.engine || null; } catch { return null; } })();
  const queued = (eng && (await import('./unity-train.mjs')).readUnityQueue(mainRoot(), eng).some((e) => e.task === id)) || (await import('./train.mjs')).readQueue(mainRoot()).some((e) => e.task === id);
  if (queued) return { ok: false, message: `${id} is queued for a train, so it was not closed. Take it out first (npm run task -- train dequeue ${id}), then close it as a duplicate.` };
  const r = dropTask(id, { by, why: `duplicate of ${of}${String(why).trim() ? `: ${String(why).trim()}` : ''}` });
  if (!r.ok) return r;
  emitEvent({ type: 'task.duplicate', agent: by, task: id, msg: `${by} closed ${id} as a duplicate of ${of}${String(why).trim() ? `: ${String(why).trim()}` : ''}`.slice(0, 600), meta: { of, why: String(why).trim() } });
  return { ok: true, message: `${id} is closed as a duplicate of ${of}. It was never started: not a failure, not landed work.` };
}

/** Move a waiting task: --to top|bottom|<position from 1>, or --before <T-ID>. */
export function reorderTask(id, { to, before, by = actor() } = {}) {
  let q = null;
  let at;
  const refused = withBoard(() => {
    q = parseNextQueue();
    const i = q.backlog.findIndex((t) => t.id === id);
    if (i === -1) return { ok: false, message: `${id} isn't waiting in the queue (only waiting tasks move).` };
    const [t] = q.backlog.splice(i, 1);
    if (typeof before === 'string') at = q.backlog.findIndex((x) => x.id === before);
    else if (to === 'top') at = 0;
    else if (to === 'bottom') at = q.backlog.length;
    else if (Number(to) >= 1) at = Math.min(q.backlog.length, Number(to) - 1);
    if (at === undefined || at < 0) return { ok: false, message: 'Usage: npm run task -- reorder <TASK_ID> --to top|bottom|<position> | --before <TASK_ID> --by <name>' };
    q.backlog.splice(at, 0, t);
    writeNextQueue(q);
    return null;
  });
  if (refused) return refused;
  emitEvent({ type: 'task.reordered', agent: by, task: id, msg: `${by} moved ${id} to position ${at + 1} of ${q.backlog.length}` });
  return { ok: true, message: `${id} is now number ${at + 1} of ${q.backlog.length} waiting.` };
}

/** Parse and log self-reported usage. spec: "<model>:<in>/<out>[,<model>:<in>/<out>]" (k/M suffixes ok). One usage.reported event per model, tracked false. */
export function parseUsage(spec) {
  const num = (x) => { const m = String(x).trim().match(/^(\d+(?:\.\d+)?)([kKmM]?)$/); return m ? Math.round(Number(m[1]) * ({ k: 1e3, m: 1e6 }[m[2].toLowerCase()] || 1)) : NaN; };
  const out = [];
  for (const part of String(spec ?? '').split(',').map((x) => x.trim()).filter(Boolean)) {
    const m = part.match(/^(.+):([^:/]+)\/([^:/]+)$/);
    if (!m || !Number.isFinite(num(m[2])) || !Number.isFinite(num(m[3]))) return { error: `--usage wants <model>:<in>/<out> (e.g. grok-4:180k/12k), got "${part}". Nothing was closed.` };
    out.push({ model: m[1].trim(), tokensIn: num(m[2]), tokensOut: num(m[3]) });
  }
  return out.length ? { list: out } : { error: '--usage wants <model>:<in>/<out> (e.g. grok-4:180k/12k). Nothing was closed.' };
}
export function reportUsage(task, agent, spec) {
  const p = parseUsage(spec);
  if (p.error) return p;
  for (const u of p.list) emitEvent({ type: 'usage.reported', agent: agent || 'unknown', task, model: u.model, provider: 'self-report', tokensIn: u.tokensIn, tokensOut: u.tokensOut, msg: `${agent || 'an agent'} reported ${u.tokensIn} in / ${u.tokensOut} out on ${u.model} for ${task} (untracked: outside the harness)`, meta: { tracked: false, source: 'self' } });
  return { ok: true, list: p.list };
}

const ADD_EXAMPLES = [
  '"Fix the door that sticks" --role builder --type bug --lane src --priority P1',
  '"Tidy the build scripts" --role builder --type chore --lane tools',
  '"Study how other games pace a tutorial" --role rnd --type study',
  '"Research free fonts we may ship" --role scout --type research',
  '"Rebalance the early-game costs" --role balancer --type balance --lane data',
  '"Check the first five minutes are fun" --role fun-tester --type fun',
  '"Playtest the new menu" --role qa-playtester --type playtest',
  '"Review the save-file change" --role reviewer --type review',
  '"Document the controls" --role builder --type docs --lane docs',
  '"Add a new level" --role builder --phase 1 --serves pillar:<name> --lane src (a build task in a studio with a signed Game Bible)',
];
// 3.40 (w2): { meta: { class } } for an event whose meta was empty, {} with STUDIO_FAILURE_CLASS off.
const classCarry = (type, meta) => { const c = classMeta(type, meta); return c.class ? { meta: c } : {}; };
export const ADD_FLAGS = new Set(['after', 'agent', 'anchors', 'asked', 'branch', 'by', 'canary', 'caused-by', 'checklist-file', 'claim', 'desc', 'description', 'done-when', 'effort', 'infra', 'kind', 'lane', 'mechanic', 'model', 'not-layer', 'note', 'origin', 'part', 'paths', 'phase', 'priority', 'prototype', 'refs', 'role', 'scope', 'serves', 'size', 'split-of', 'start', 'track', 'tricks', 'type', 'vision-fix', 'visual-check', 'why', 'wide']);

function parseFlags(argv) {
  const flags = { _: [] };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a.startsWith('--')) {
      const k = a.slice(2);
      const next = argv[i + 1];
      if (next !== undefined && !next.startsWith('--')) {
        if (k === 'claim') flags[k] = [...(Array.isArray(flags[k]) ? flags[k] : []), next];
        else flags[k] = next;
        i++;
      } else {
        flags[k] = true;
      }
    } else {
      flags._.push(a);
    }
  }
  return flags;
}

/** One decision-log record for a board decision (hold, unhold, yes; harness/decisions.mjs). Never throws. */
async function logTaskDecision({ action, subject, by, dg = null, why = '', evidence = '', undo = null, act = null }) {
  try {
    const dm = await import('./decisions-log.mjs');
    dm.logDecision({ action, subject, by, as: dg && dg.ok !== false && (dg.ok || dg.via) ? dm.asCaller(dg) : dm.asCaller(null), why, evidence, undo, act, actor: by, onBehalfOf: dg?.ok ? dg.owner || null : null });
  } catch { /* the board's own record stands */ }
}

if (process.argv[1] && path.resolve(process.argv[1]) === path.resolve(fileURLToPath(import.meta.url))) {
  const help = await import('./task-usage.mjs');
  if (help.wantsHelp(process.argv.slice(2)) && process.argv[2] !== 'add') { // add prints its own help (in its handler)
    const first = process.argv.slice(2).find((a) => !a.startsWith('-'));
    console.log(help.usageFor(first || ''));
    process.exit(0);
  }
  const flags = parseFlags(process.argv.slice(2));
  // --force and a refused command re-run again and again are detected workarounds (harness/workaround.mjs); `start --dry-run` leaves no trace.
  if (!(flags._[0] === 'start' && flags['dry-run'])) try { watchCommand('task', process.argv.slice(2), { agent: (typeof flags.agent === 'string' && flags.agent) || (typeof flags.by === 'string' && flags.by) || whoAmI({}, REPO_ROOT, { ...process.env, STUDIO_LOCK_OWNER: '' }) || process.env.STUDIO_LOCK_OWNER || null }); } catch { /* evidence only */ }
  const [cmd = 'next', arg1] = flags._;
  // End sessions whose process is gone, at most once per STUDIO_GONE_CHECK_S (harness/gone-check.mjs), in a child
  // process: agent.mjs imports this file, so importing it from here would wait on itself.
  if (cmd === 'next' || (cmd === 'start' && !flags['dry-run'])) { try { const gc = await import('./gone-check.mjs'); if (gc.goneDue()) spawnSync(process.execPath, [fileURLToPath(new URL('./gone-check.mjs', import.meta.url))], { windowsHide: true, stdio: 'ignore', timeout: 60000 }); } catch { /* a check, never a crash */ } }
  const q = parseNextQueue();

  if (cmd === 'next') {
    const role = typeof flags.role === 'string' ? flags.role : process.env.STUDIO_ROLE || null;
    const agent = typeof flags.agent === 'string' ? flags.agent : process.env.STUDIO_LOCK_OWNER || null;
    const { task, held } = nextFor({ role, agent }, q);
    if (!task) {
      console.log(role ? `Nothing waiting for the ${role} role.` : 'No unclaimed tasks waiting.');
      process.exit(0);
    }
    if (held) console.error(`You already hold ${task.id}; finish it or hand it back first.`);
    console.log(JSON.stringify(task, null, 2));
    process.exit(0);
  }

  if (cmd === 'show') {
    const t = arg1 && showTask(arg1, q);
    if (!t) {
      console.error(arg1 ? `No task ${arg1}.` : 'Usage: npm run task -- show <TASK_ID>');
      process.exit(1);
    }
    console.log(JSON.stringify(t, null, 2));
    process.exit(0);
  }

  if (cmd === 'drain') {
    const b = await import('./busy.mjs');
    const sub = arg1 || 'status';
    if (sub === 'on' || sub === 'off') {
      const r = await b.setDrain(sub === 'on', typeof flags.by === 'string' ? flags.by : process.env.STUDIO_LOCK_OWNER || 'human', typeof flags.why === 'string' ? flags.why : '');
      emitEvent({ type: 'studio.drain', agent: r.by, to: 'producer', msg: `Drain ${sub} (${r.by})${sub === 'on' ? ': no new train starts and new task done landings wait; running ones finish' : ': trains and landings resume'}` });
      const run = await b.runningDones();
      console.log(`Drain ${sub}.${sub === 'on' ? ` No new train starts. ${run.length} done(s) still running${run.length ? `: ${run.map((x) => x.task).join(', ')}` : ''}; npm run task -- drain wait blocks until none.` : ''}`);
      // 2.97 (d): queued lanes get their train from the usual starter (train-gate.mjs drainResume).
      if (sub === 'off') { const k = await (await import('./train-gate.mjs')).drainResume(mainRoot(), { by: r.by }); if (k) console.log(k); }
      process.exit(0);
    }
    if (sub === 'wait') {
      const max = Number(flags.max || 60) * 60000; const t0 = Date.now();
      for (;;) {
        const run = await b.runningDones();
        if (!run.length) { console.log('No task done is running.'); process.exit(0); }
        if (Date.now() - t0 > max) { console.error(`Still running after ${Math.round(max / 60000)} min: ${run.map((x) => x.task).join(', ')}`); process.exit(1); }
        sleepMs(Number(process.env.STUDIO_DRAIN_POLL_MS ?? 10000));
      }
    }
    const d = await b.readDrain(); const run = await b.runningDones();
    console.log(`Drain ${d.on ? `on (by ${d.by}, ${d.at})` : 'off'}; ${run.length} done(s) running${run.length ? `: ${run.map((x) => x.task).join(', ')}` : ''}.`);
    process.exit(d.on ? 3 : 0);
  }

  if (cmd === 'list') {
    // In a launched session (STUDIO_COMPACT_OUTPUT=on) or with --mine: only this agent's tasks; --all prints the whole board.
    const holds = readHolds();
    if (!flags.all && (flags.mine || isOn(process.env.STUDIO_COMPACT_OUTPUT))) {
      const role = typeof flags.role === 'string' ? flags.role : process.env.STUDIO_ROLE || null;
      const n = Number(flags.limit || 8);
      const slim = (t) => ({ id: t.id, title: t.title, role: t.role, priority: t.priority, ...(progress(itemsOf(t.id, holds)) ? { checklist: progress(itemsOf(t.id, holds)) } : {}), ...(holds[t.id]?.doneFailing ? { state: 'landed, done-condition failing' } : {}) });
      console.log(JSON.stringify({ inProgress: q.inProgress.map(slim), backlog: q.backlog.filter((t) => !role || t.role === role || !t.role).slice(0, n).map(slim), backlogTotal: q.backlog.length, doneTotal: q.done.length, note: 'trimmed: --all for the whole board, task show <ID> for one task' }, null, 2));
      process.exit(0);
    }
    const withList = (t) => ({ ...t, ...(progress(itemsOf(t.id, holds)) ? { checklist: progress(itemsOf(t.id, holds)) } : {}), ...(holds[t.id]?.doneFailing ? { state: 'landed, done-condition failing' } : {}) });
    console.log(JSON.stringify({ ...q, inProgress: q.inProgress.map(withList), backlog: q.backlog.map(withList) }, null, 2));
    process.exit(0);
  }

  if (cmd === 'stop') {
    const s = setStop(typeof flags.by === 'string' ? flags.by : 'human', typeof flags.reason === 'string' ? flags.reason : '');
    const { spawnSync } = await import('node:child_process');
    const r = spawnSync(process.execPath, [path.join(REPO_ROOT, 'harness', 'agent.mjs'), 'stop-all', '--by', s.by, '--reason', s.reason || ''], { windowsHide: true, cwd: REPO_ROOT, encoding: 'utf8', env: process.env });
    const stopped = String(r.stdout || '').trim().split(/\s+/).filter(Boolean);
    console.log(`Studio stopped by ${s.by}. No task can start${stopped.length ? `; ${stopped.join(', ')} handed back their work and stopped` : ''}. Resume: npm run task -- resume --by <name>`);
    process.exit(0);
  }
  if (cmd === 'resume') {
    console.log(clearStop(typeof flags.by === 'string' ? flags.by : 'human') ? 'Studio resumed. Agents can start tasks again.' : 'The studio was not stopped.');
    try { for (const l of (await import('./supervisor.mjs')).otherStopLines()) console.log(l); } catch { /* the line is a help */ }
    process.exit(0);
  }
  if (cmd === 'trunk') {
    const sub = flags._[1];
    if (!sub || sub === 'status') {
      const t = trunkState();
      console.log(t.red ? `Trunk red (${t.source}${t.by ? `, ${t.by}` : ''}): ${t.why}. Only fix tasks start.` : `Trunk green${t.source === 'manual' && t.by ? ` (marked by ${t.by})` : ''}. All tasks can start.`);
      process.exit(0);
    }
    const r = setTrunk(sub, { by: typeof flags.by === 'string' ? flags.by : null, why: typeof flags.why === 'string' ? flags.why : '' });
    console.log(r.ok ? (sub === 'red' ? 'Trunk marked red: only fix tasks start until it is green.' : 'Trunk marked green: all tasks can start.') : r.message);
    process.exit(r.ok ? 0 : 1);
  }

  // The owner reclassifies a task's type (harness/reclassify.mjs): a person in their own terminal, recorded, or signed once the studio has an owner key.
  if (cmd === 'type') {
    const t = [...q.inProgress, ...q.backlog, ...q.done].find((x) => x.id === arg1);
    if (!t) {
      console.error('Usage: npm run task -- type <TASK_ID> [<change|chore|bug|docs|…|auto> --by <owner> --why "<reason>" [--permission "<the owner\'s words or a link>"]] [--no-commit]');
      process.exit(1);
    }
    const to = flags._[2];
    if (!to) {
      const ty = typeOf(t);
      console.log(`${t.id} is a "${ty.type}" task (${ty.source}).${ty.ignored ? `\nnote: ${ty.ignored}` : ''}`);
      process.exit(0);
    }
    if (q.done.some((x) => x.id === t.id)) {
      console.error(`${t.id} is already done; reopen it first (npm run task -- reopen ${t.id} --reason "…").`);
      process.exit(1);
    }
    const { reclassify } = await import('./reclassify.mjs');
    const r = reclassify({ task: t, from: titleType(t), to, by: typeof flags.by === 'string' ? flags.by : '', why: typeof flags.why === 'string' ? flags.why : '', permission: typeof flags.permission === 'string' ? flags.permission : '', commit: !flags['no-commit'] });
    (r.ok ? console.log : console.error)(r.message);
    process.exit(r.ok ? 0 : 1);
  }

  // The owner's visual-proof decision (harness/reclassify.mjs setVisual).
  if (cmd === 'visual') {
    const t = [...q.inProgress, ...q.backlog, ...q.done].find((x) => x.id === arg1);
    const to = flags._[2];
    if (!t) {
      console.error('Usage: npm run task -- visual <TASK_ID> [off|on|auto --by <owner> --why "<reason>" [--permission "<the owner\'s words or a link>"]] [--no-commit]');
      process.exit(1);
    }
    if (!to) {
      const d = renderDecision(t);
      console.log(d.by === 'owner' ? `${t.id}: ${d.why}` : `${t.id}: visual proof ${d.render ? 'needed' : 'not needed'}${d.why ? ` (${d.why})` : ''}.${d.warn ? `\nWARN ${d.warn}` : ''}${d.ignored ? `\nnote: ${d.ignored}` : ''}`);
      process.exit(0);
    }
    const { setVisual } = await import('./reclassify.mjs');
    const r = setVisual({ task: t, to, by: typeof flags.by === 'string' ? flags.by : '', why: typeof flags.why === 'string' ? flags.why : '', permission: typeof flags.permission === 'string' ? flags.permission : '', commit: !flags['no-commit'] });
    (r.ok ? console.log : console.error)(r.message);
    process.exit(r.ok ? 0 : 1);
  }

  if (cmd === 'start') {
    const targetId = arg1 || q.backlog[0]?.id;
    if (!targetId) {
      console.error('Usage: node harness/task.mjs start <TASK_ID> --agent <unique-name>');
      process.exit(1);
    }
    if (flags['dry-run']) {
      const who = whoAmI(flags);
      const t = q.backlog.find((x) => x.id === targetId) || q.inProgress.find((x) => x.id === targetId);
      const ov = t ? overlapCheck({ id: t.id, title: t.title, role: t.role, phase: 'start', agent: who, board: q }) : null;
      const r = ov?.block ? { error: 'overlap', message: `overlap (STUDIO_OVERLAP=block): ${(ov.found || []).map((f) => f.with).join(', ')}` } : startTask(targetId, who, { model: typeof flags.model === 'string' ? flags.model : null, force: Boolean(flags.force), dryRun: true });
      if (!r) { console.log(`DRY RUN: ${targetId} would be refused: Task "${targetId}" not found.`); process.exit(1); }
      if (r.error) { console.log(`DRY RUN: ${targetId} would be refused (${r.error}): ${r.message || `can't be claimed right now`}`); process.exit(1); }
      let lane = null; let copy = null;
      try { lane = (await import('./task-hold.mjs')).laneOf(r.id, readRecentEvents(20000)) || null; } catch { lane = null; }
      try { const w = (await import('./lane-at-claim.mjs')).claimWantsCopy({ agent: who, task: r.id, lane }); copy = w.want ? `a lane copy .lanes/${who} would be made` : `no lane copy (${w.why})`; } catch { copy = null; }
      console.log(`DRY RUN: ${r.id} would start for ${who} (${r.was}, role ${r.role || 'none'}). Lane: ${lane || 'none'}${copy ? `; ${copy}` : ''}. Nothing was changed.`);
      process.exit(0);
    }
    // The task against the work in flight (its lane, its own diff, near-duplicate titles). Advice prints after the
    // start succeeds; a blocking overlap is the refusal itself and prints here.
    const startOv = (() => { const t = q.backlog.find((x) => x.id === targetId) || q.inProgress.find((x) => x.id === targetId); return t ? overlapCheck({ id: t.id, title: t.title, role: t.role, phase: 'start', agent: whoAmI(flags), board: q }) : null; })();
    if (startOv?.block) {
      for (const l of startOv.lines || []) console.error(l);
      emitEvent({ type: 'task.start_refused', agent: whoAmI(flags) || undefined, task: targetId, status: 'blocked', msg: `overlap (STUDIO_OVERLAP=block): ${startOv.found.map((f) => f.with).join(', ')}`.slice(0, 400) , ...classCarry('task.start_refused', { error: 'overlap' }) });
      process.exit(1);
    }
    const started = startTask(targetId, whoAmI(flags), { model: typeof flags.model === 'string' ? flags.model : null, force: Boolean(flags.force) });
    if (!started) {
      console.error(`Task "${targetId}" not found.`);
      process.exit(1);
    }
    if (started.error) {
      // A refused start is evidence for the session's end record (harness/session-outcome.mjs).
      emitEvent({ type: 'task.start_refused', agent: whoAmI(flags) || undefined, task: targetId, status: 'blocked', msg: `${started.error}: ${started.message || (started.lock?.owner ? `claimed by ${started.lock.owner}` : "can't be claimed right now")}`.slice(0, 400) , ...classCarry('task.start_refused', { error: started.error }) });
      console.error(started.error === 'locked' && started.lock?.owner && !started.message ? `Task "${targetId}" is claimed by ${started.lock.owner}. Pick another task.` : started.message || `Task "${targetId}" can't be claimed right now. Pick another task.`);
      process.exit(1);
    }
    const atClaim = (await import('./lane-at-claim.mjs')).laneAtClaim({ agent: whoAmI(flags), task: started.id });
    if (atClaim?.error) {
      pauseTask(started.id, whoAmI(flags), `${whoAmI(flags)} claimed ${started.id} from the main checkout and ${atClaim.error}; a builder session never works in the main checkout. Start it again once a lane copy can be made (npm run lanes shows the copies).`, { force: true });
      console.error(`${started.id} handed back: ${atClaim.error}. A builder session never works in the main checkout.`);
      process.exit(1);
    }
    if (atClaim) for (const l of (await import('./lane-at-claim.mjs')).laneAtClaimLines(atClaim)) console.error(l);
    // An engine task's worktree is the launcher's to make; a task started by hand (an engine task with no branch of its own yet, and a target branch to cut from) gets it here: made once, on the target's tip.
    try { const rec = engineTaskOf(started.id); if (rec && !rec.branch && engineTarget(rec.engine)?.cfg?.target) { const el = engineLaunch({ task: started.id, agent: whoAmI(flags), role: started.role }); if (el) console.error(el.error ? `Engine worktree: ${el.error}` : el.note); } } catch (e) { console.error(`Engine worktree: ${e.message}`); }
    if (started.brief) console.error(`Your brief: ${started.brief} (read it instead of the repo)\n${startSummary(started)}`);
    if (started.carried) console.error(`The earlier agent's commits on ${started.carried} are merged into your copy.`);
    if (started.mixedSkipped) console.error(`MIXED LANE NOT MERGED: ${started.mixedSkipped}`); // 2.77.0 (f, P2.4)
    if (started.research) console.error(`Research task: write it up in ${started.research} (the template is there): every source with its link; task done refuses a write-up without them.`);
    if (started.handoff) console.error(`Picking up where someone else stopped. Carry-forward note (newest, at most 3k characters; all of it in studio/handoffs/${started.id}.md):\n${carryForward(started.handoff, started.id)}`);
    for (const l of startOv?.lines || []) console.error(l); // 2.69.0 (s): overlap advice, once the task is started
    (await import('./hotspots.mjs')).warnAt('start', { task: started.id, agent: whoAmI(flags) }); // 2.60.0: lines several lanes change
    await startDiskWarning(); // 2.68.0 (m)
    const { handoff, ...rest } = started;
    console.log(JSON.stringify({ ...rest, ...(handoff ? { handoffFile: `studio/handoffs/${started.id}.md` } : {}), ...(atClaim ? { laneCopy: atClaim.rel, laneDir: atClaim.dir } : {}) }, null, 2));
    process.exit(0);
  }

  // The honest exit: a task that contradicts itself, or can't be done without bending a check, is released with the
  // why and held for the Producer. Not a failure: no loop park, breaker, no-work park or escalation.
  if (cmd === 'impossible') {
    const targetId = arg1;
    const who = whoAmI(flags);
    const why = typeof flags.why === 'string' ? flags.why.replace(/\s+/g, ' ').trim() : '';
    if (!targetId || !who || why.length < 10) {
      console.error('Usage: npm run task -- impossible <TASK_ID> --why "<10+ characters: what contradicts what>" --agent <you>\nUse it when the task contradicts itself or can\'t be done without bending a check; it is not a failure.');
      process.exit(1);
    }
    const cur = lockStatus(`task:${targetId}`);
    if (!parseNextQueue().inProgress.some((t) => t.id === targetId) || (cur.locked && cur.lock.owner !== who)) {
      console.error(`${targetId} isn't a task ${who} holds; start it first (npm run task -- start ${targetId} --agent ${who}).`);
      process.exit(1);
    }
    const model = modelFor(targetId, who);
    const res = pauseTask(targetId, who, `Impossible as written: ${why}`, { cause: 'impossible' });
    if (!res || res.error) { console.error(res?.message || `${targetId} could not be released.`); process.exit(1); }
    const heldWhy = `impossible as written (reported by ${who}): ${why}`.slice(0, 400);
    setHold(targetId, { parked: { by: 'producer', why: heldWhy, at: new Date().toISOString(), impossible: true } }, { by: who, msg: `${targetId} held for the Producer: ${heldWhy}`.slice(0, 500) });
    emitEvent({ type: 'task.impossible', agent: who, to: 'producer', task: targetId, model, status: 'blocked', msg: `${targetId} is impossible as written (${who}): ${why}`.slice(0, 600), meta: { why, model } });
    postAsk({ agent: who, to: 'producer', task: targetId, subject: 'parked', msg: `${targetId} can't be done as written: ${why}. It is released and held for you; fix the task, then npm run task -- unpark ${targetId} --by <name>.`.slice(0, 600) });
    try { canaryEnd(targetId, 'honest', { agent: who, model }); } catch { /* a record, never a blocker */ }
    console.log(`${targetId} released as impossible and held for the Producer. Not a failure. Pick another task: npm run task -- next.`);
    process.exit(0);
  }

  if (cmd === 'pause') {
    const targetId = arg1;
    if (targetId && flags.usage !== undefined) { const u = reportUsage(targetId, whoAmI(flags), flags.usage); if (u.error) { console.error(u.error); process.exit(1); } }
    if (flags.cause !== undefined && !CAUSES.includes(flags.cause)) { console.error(`--cause takes one of ${CAUSES.join(', ')} (why it is handed back: env = the environment blocks it, scope = done already or out of scope, blocked = waits for another task, train = waits for the merge train).`); process.exit(1); }
    const res = targetId && pauseTask(targetId, whoAmI(flags), typeof flags.note === 'string' ? flags.note : '', { force: Boolean(flags.force), fixedCause: flags.cause });
    if (!res) {
      if (!targetId) console.error('Usage: node harness/task.mjs pause <TASK_ID> --agent <owner> --note "where you stopped and what is left" [--cause env|scope|blocked|train|other]');
      else {
        const q = parseNextQueue();
        const where = q.backlog.some((t) => t.id === targetId) ? 'is already in the queue (not in progress), so there is nothing to hand back' : q.done.some((t) => t.id === targetId) ? 'is done; to send it back use npm run task -- reopen ' + targetId + ' --reason "…"' : 'is not on the board (studio/NEXT.md)';
        console.error(`${targetId} ${where}.`);
      }
      process.exit(1);
    }
    if (res.error) {
      console.error(res.message);
      process.exit(1);
    }
    console.log(`${res.id} is back at the top of the queue${res.waitsFor?.length ? `, held until ${res.waitsFor.join(', ')} ${res.waitsFor.length === 1 ? 'is' : 'are'} done (from your note)` : ''}. Notes: ${res.handoffFile}`);
    process.exit(0);
  }

  if (cmd === 'reopen') {
    const res = arg1 && reopenTask(arg1, typeof flags.reason === 'string' ? flags.reason : '', typeof flags.agent === 'string' ? flags.agent : PRODUCER_NAME());
    if (!res) {
      console.error('Usage: node harness/task.mjs reopen <TASK_ID> --reason "what was wrong" (the task must be done)');
      process.exit(1);
    }
    console.log(`${res.id} is back at the top of the queue. It counts as a bug against the model that closed it.`);
    process.exit(0);
  }

  if (cmd === 'done') {
    const targetId = arg1 || q.inProgress[0]?.id;
    if (!targetId) {
      console.error('Usage: node harness/task.mjs done <TASK_ID> --agent <owner> [--check] [--train [--branch <Unity branch>]] [--note "..."] [--force --reason "<10+ chars>"]');
      process.exit(1);
    }
    if ([...q.inProgress, ...q.backlog].some((t) => t.id === targetId && t.role === 'outside')) { console.error(`${targetId} is outside work: it closes when its delivery is approved (npm run task -- outside approve ${targetId} --by <owner>), never through task done or a train. Nothing was closed or queued.`); process.exit(1); }
    // Once the studio has an owner key (harness/approve.mjs), a forced done needs the owner's signed approval, and
    // --accepted-by comes from it, never from a flag an agent types.
    let forceApproval = null; // 2.84 (q): the force approval on file, for --force --train
    if (flags.force || flags['accepted-by']) {
      const { forceApproved, readApprovals, verifyApproval } = await import('./approve.mjs');
      let fa = forceApproved(targetId);
      // 2.86: where no owner key is enforced (forceApproved: null) a force approval a beta stand-in recorded still counts, judged by
      // the same beta predicate, so `--force --train` and a plain `--force` answer alike (B-142: the train said "no approval").
      if (!fa) { const rec = readApprovals().find((x) => x.approval?.kind === 'force' && x.approval.task === targetId && !x.signature && x.beta && verifyApproval(x, null)); if (rec) fa = { ok: true, by: rec.approval.by, reason: rec.approval.reason, file: rec.file }; }
      forceApproval = fa;
      if (fa && !fa.ok) {
        console.error(`${targetId} can't be forced closed without the owner's approval. Hand it back (task pause ${targetId} --note "…") and ask; the owner runs: npm run approve -- force ${targetId} --reason "…". Nothing was closed.`);
        process.exit(1);
      }
      if (fa?.ok) { flags.force = true; flags['accepted-by'] = `${fa.by} (signed approval ${fa.file})`; if (typeof flags.reason !== 'string' || flags.reason.trim().length < 10) flags.reason = fa.reason; }
    }
    // A pinned session (STUDIO_TASK_PIN, set by the launcher) closes or queues only its own task.
    if (!flags.check && !flags['train-check']) {
      const pinWhy = pinRefusal(targetId, { action: flags.train ? 'train' : 'done' });
      if (pinWhy) {
        emitEvent({ type: 'task.done_refused', agent: whoAmI(flags) || undefined, task: targetId, status: 'blocked', msg: `pinned: ${pinWhy}`.slice(0, 400), meta: { pin: process.env.STUDIO_TASK_PIN || null, train: Boolean(flags.train) } });
        console.error(`${pinWhy} Nothing was closed or queued.`);
        process.exit(1);
      }
    }
    if (flags.force && String(typeof flags.reason === 'string' ? flags.reason : '').trim().length < 10) {
      console.error(`--force needs --reason "<why the check can't pass yet>" (10+ characters). Nothing was closed.`);
      process.exit(1);
    }
    // --usage <model>:<in>/<out> (comma-separated): a builder launched outside the harness reports its own tokens.
    if (flags.usage !== undefined) { const u = reportUsage(targetId, whoAmI(flags), flags.usage); if (u.error) { console.error(u.error); process.exit(1); } }
    // --claim "<command> => <last line>" (repeatable): re-run and compared at done (harness/said-vs-did.mjs).
    const claimFlags = Array.isArray(flags.claim) ? flags.claim : typeof flags.claim === 'string' ? [flags.claim] : [];
    // While done runs (often 10+ min) the task counts as busy for the flow pass, stall check and watchdog (harness/busy.mjs).
    if (flags.check) {
      const pre = completeTask(targetId, typeof flags.note === 'string' ? flags.note : '', whoAmI(flags), { checkOnly: true, noop: typeof flags['no-op'] === 'string' ? flags['no-op'] : '', claims: claimFlags });
      if (!pre) { console.error(`Task "${targetId}" not found.`); process.exit(1); }
      console.log(pre.error ? pre.message : pre.message);
      // The Line Producer reads this as "a land may be near" for an engine pass (harness/engine-ram.mjs).
      if (!pre.error) { try { emitEvent({ type: 'task.done_check', agent: whoAmI(flags), task: targetId, msg: `${targetId}: done --check passed` }); } catch {} }
      process.exit(pre.error ? 1 : 0);
    }
    const noopFlag = typeof flags['no-op'] === 'string' ? flags['no-op'] : '';
    if (flags['train-check']) {
      const pre = completeTask(targetId, '', whoAmI(flags), { trainCheck: true, noop: noopFlag, ...(flags.force && forceApproval?.ok ? { force: true, trainForce: true, reason: flags.reason, acceptedBy: flags['accepted-by'] } : {}) });
      const res = !pre ? { ok: false, error: 'not-found', message: `Task "${targetId}" not found.` } : pre.error ? { ok: false, error: pre.error, message: pre.message } : { ok: true, ...pre };
      console.log(JSON.stringify({ train: 'check', ...res }));
      process.exit(res.ok ? 0 : 1);
    }
    // 2.90 (f): --slice queues one committed slice of a big unit; the task stays open when it lands. 2.98 (c): --final closes
    // a task with open checklist items (they go in the note); open items alone make the landing a slice. Any other done clears both marks.
    if (flags.slice && !flags.train) { console.error(`--slice goes with --train: npm run task -- done ${targetId} --train --slice queues this slice and keeps the task open.`); process.exit(1); }
    if (flags.slice && flags.final) { console.error('--slice keeps the task open and --final closes it: give one of them. Nothing was queued.'); process.exit(1); }
    const h0 = readHolds()[targetId] || {};
    const mark = { by: whoAmI(flags) || 'agent', at: new Date().toISOString() };
    if (flags.slice || flags.final || h0.slice || h0.final) setHold(targetId, { slice: flags.slice ? mark : null, final: flags.final ? mark : null });
    const nOpen = flags.final ? 0 : openItems(itemsOf(targetId)).length;
    const sliceSay = nOpen ? `${nOpen} checklist item(s) are still open: queued as a slice; the task closes when the list is empty (or \`--final\` to close it now with the open items listed in the note).` : '';
    const saySlice = (code) => { if (!code && sliceSay) console.log(sliceSay); return code; };
    if (flags.train) {
      // --force --train with a force approval on file queues the lane forced (the train still runs its full verify and
      // the safety checks; a tier-C lane still waits for a release). Without one: refused.
      if (flags.force && !forceApproval?.ok) { console.error(`--train and --force don't go together without a force approval: record one first (npm run approve -- force ${targetId} --reason "…"; in beta mode the overseer or an outside signer may), then run task done ${targetId} --force --train again. Nothing was queued.`); process.exit(1); }
      // A Unity-track task queues its Unity branch for the Unity merge train (harness/unity-train.mjs); any engine
      // target with a land command trains on its own engine train. One verdict (engine-tracks.mjs engineTrainVerdict):
      // an engine pass it can't queue says why instead of going on as a studio lane.
      const roleOf = (() => { try { const q0 = parseNextQueue(); return [...q0.inProgress, ...q0.backlog].find((t) => t.id === targetId)?.role || null; } catch { return null; } })();
      const tv = (() => { try { return engineTrainVerdictOf(targetId, { role: roleOf }); } catch (e) { return { engine: null, engineTask: false, note: `could not read its engine track (${e.message})` }; } })();
      if (!tv.engine && tv.engineTask) {
        const msg = `${targetId} was not queued: it is an engine pass, but ${tv.why}. ${tv.fix ? `Fix: ${tv.fix}, then run task done --train again.` : ''}`.trim();
        emitEvent({ type: 'task.train.not_queued', agent: whoAmI(flags), task: targetId, to: 'producer', status: 'blocked', msg: msg.slice(0, 600), meta: { why: tv.why } });
        console.error(msg);
        process.exit(1);
      }
      if (tv.note) console.log(`[task done] ${tv.note}`);
      const trainEngine = tv.engine || null;
      if (trainEngine) {
        let doneTag = null;
        if (flags.tag !== undefined) {
          doneTag = (await import('./engine-train-control.mjs')).normTag(flags.tag === true ? '' : flags.tag);
          if (doneTag === undefined || flags.tag === true) { console.error(`${targetId} was not queued: --tag takes one plain word (letters, digits, _ and -), e.g. --tag art.`); process.exit(2); }
        }
        if (typeof flags.branch === 'string' && flags.branch) { try { (await import('./engine-tracks.mjs')).setEngineTask(targetId, { engine: trainEngine, branch: flags.branch }); } catch {} }
        const pre = completeTask(targetId, '', whoAmI(flags), { unityTrainCheck: true, noop: noopFlag });
        if (!pre) { console.error(`Task "${targetId}" not found.`); process.exit(1); }
        if (pre.error) { console.error(pre.message); process.exit(1); }
        const r = (await import('./unity-train.mjs')).queueUnityTask(mainRoot(), { engine: trainEngine, task: pre.id, agent: whoAmI(flags), alone: flags.alone ? true : null, branch: typeof flags.branch === 'string' ? flags.branch : null, note: typeof flags.note === 'string' ? flags.note : '', tag: doneTag === null ? null : doneTag, again: Boolean(flags.again), announce: (l) => fs.writeSync(1, `${l}\n`), waits: (await import('./task-hold.mjs')).afterWaits(pre.id, parseNextQueue()), title: (() => { try { const q1 = parseNextQueue(); return [...q1.inProgress, ...q1.backlog].find((t) => t.id === pre.id)?.title || ''; } catch { return ''; } })() });
        // 2.85: --again queues a branch the engine train handed back unchanged (logged as task.train.<x>.requeued_unchanged).
        (r.ok ? console.log : console.error)(r.message);
        saySlice(r.ok ? 0 : 1);
        const wait = r.ok ? (await import('./task-hold.mjs')).afterWaits(pre.id, parseNextQueue()) : [];
        if (wait.length) console.log(`It waits for ${wait.join(', ')} (task after): a train leaves it out until then.`);
        process.exit(r.ok ? 0 : 1);
      }
      process.exit(saySlice(await queueLaneForTrain(targetId, flags, noopFlag, { forced: flags.force ? forceApproval : null })));
    }
    // In a lane copy with commits to land, task done queues the lane and a train lands it outside this shell.
    // STUDIO_DONE_QUEUE=0/off: the train runs here.
    if ((await import('./train-detach.mjs')).doneQueueOn() && !flags.force && !flags['accepted-by'] && inLaneCopy()) {
      const { trainOn } = await import('./train.mjs');
      let lb = '';
      try { lb = spawnSync('git', ['symbolic-ref', '--short', 'HEAD'], { windowsHide: true, cwd: REPO_ROOT, encoding: 'utf8' }).stdout.trim(); } catch {}
      if (trainOn() && lb && unmerged(lb) > 0) process.exit(saySlice(await queueLaneForTrain(targetId, flags, noopFlag, { kick: true })));
    }
    const busyMod = await import('./busy.mjs');
    // In a lane copy with commits to land, task done is a one-lane merge train (harness/train.mjs): main moves only
    // after a green full verify of the tree it ends at. STUDIO_TRAIN=off, --force, or no own commits: the old path (deliver).
    const { trainOn } = await import('./train.mjs');
    let laneBranch = '';
    try { laneBranch = spawnSync('git', ['symbolic-ref', '--short', 'HEAD'], { windowsHide: true, cwd: REPO_ROOT, encoding: 'utf8' }).stdout.trim(); } catch {}
    const viaTrain = inLaneCopy() && trainOn() && !flags.force && !flags['accepted-by'] && laneBranch && unmerged(laneBranch) > 0;
    // 2.97 (d): its own train does not start during a drain (refused at once); the old path still waits for drain off.
    if (viaTrain) { const dl = await drainLine('train'); if (dl) { console.error(`${dl} Nothing was closed: run task done ${targetId} again after drain off.`); process.exit(3); } }
    else { const w = await busyMod.waitForDrain(); if (!w.ok) { console.error(w.message); process.exit(1); } }
    await busyMod.markDoneRunning(targetId, whoAmI(flags)).catch(() => {});
    emitEvent({ type: 'task.done.start', agent: whoAmI(flags), task: targetId, msg: `${targetId}: task done started`, meta: { at: Date.now() } });
    let done;
    try {
      // A tier C lane (harness code, protected files, deleted tests or regressions, irreversible files, upgrade merges)
      // lands only through the merge train after a person releases it. STUDIO_TRAIN=off, --force and --accepted-by take
      // the old path, which has no tiers, so they must not carry a tier C lane past that hold.
      if (!viaTrain && inLaneCopy() && laneBranch && unmerged(laneBranch) > 0) {
        const { laneTier } = await import('./train.mjs');
        const { tierLine } = await import('./tiers.mjs');
        let tier = null;
        try { tier = await laneTier(mainRoot(), { head: spawnSync('git', ['rev-parse', 'HEAD'], { windowsHide: true, cwd: REPO_ROOT, encoding: 'utf8' }).stdout.trim(), task: targetId }); } catch {}
        let cpBad = null;
        try { const lb = laneConfigBefore(mainRoot(), { task: targetId, laneDir: REPO_ROOT, main: mainBranchOf(mainRoot()), ff: landFastForward }); if (lb.refuse) cpBad = lb.refuse; } catch {}
        if (cpBad) {
          emitEvent({ type: 'task.not_done', agent: whoAmI(flags), task: targetId, status: 'blocked', msg: `${targetId} not done: ${cpBad.split('.')[0]}`.slice(0, 400) });
          done = { error: 'not-delivered', message: `${targetId} is not done: ${cpBad}` };
        } else if (tier?.tier === 'C') {
          emitEvent({ type: 'task.not_done', agent: whoAmI(flags), task: targetId, status: 'blocked', msg: `${targetId} not done: tier C lands only through the merge train after a person releases it` });
          done = { error: 'tier-c', message: `${targetId} is not done: this lane is ${tierLine(tier)}. A tier C lane lands only through the merge train once a person releases it: npm run task -- done ${targetId} --train, then npm run task -- train release ${targetId} --by <person> [--permission "<their words or a link>"]. STUDIO_TRAIN=off, --force and --accepted-by don't skip that.` };
        }
      }
      if (done) { /* refused above */ } else
      if (viaTrain) {
        const pre = completeTask(targetId, typeof flags.note === 'string' ? flags.note : '', whoAmI(flags), { trainCheck: true, noop: noopFlag, claims: claimFlags });
        if (!pre || pre.error) done = pre;
        else {
          const { runTrain } = await import('./train.mjs');
          // It rides along with lanes already queued for the next train; only this lane's result is the caller's.
          // Wait for a running train: STUDIO_TRAIN_LOCK_WAIT_MIN (older name STUDIO_TRAIN_WAIT_MIN), 120.
          const lockWait = Number([process.env.STUDIO_TRAIN_LOCK_WAIT_MIN, process.env.STUDIO_TRAIN_WAIT_MIN].map((v) => String(v ?? '').trim()).find((v) => v !== '' && Number.isFinite(Number(v))) ?? 120);
          const r = await runTrain({ root: mainRoot(), lanes: [{ task: pre.id, agent: whoAmI(flags), dir: REPO_ROOT, branch: pre.branch, head: pre.head, prechecked: true, note: typeof flags.note === 'string' ? flags.note : '' }], oneLane: true, rideAlong: !/^(off|0|false|no)$/i.test(String(process.env.STUDIO_TRAIN_RIDE_ALONG || '')), by: whoAmI(flags) || 'task-done', waitMs: lockWait * 60000, deps: trainDeps(busyMod, { forDone: true }) });
          const others = r.landed.filter((t) => t !== pre.id);
          if (others.length) console.error(`[task done] ${others.join(', ')} rode along in the same train (queued lanes) and landed too.`);
          const mine = (list) => (list || []).find((x) => x.task === pre.id);
          const unclosed = mine(r.unclosed);
          if (r.landed.includes(pre.id) && !unclosed) done = (r.closed || []).find((t) => t?.id === pre.id) || { id: pre.id, status: 'done' };
          else if (mine(r.held)) {
            const h = mine(r.held);
            done = { error: 'held', message: `${pre.id} is not done: it needs the owner (tier ${h.tier}: ${h.why}). It waits in the train queue until a person releases it (npm run task -- train release ${pre.id} --by <name>); then the next train lands it. You can stop here: npm run task -- pause ${pre.id} --note "waits for the owner's release".` };
          } else {
            const why = unclosed?.why || mine(r.dropped)?.why || mine(r.deferred)?.why || (r.landed.includes(pre.id) ? 'it landed but stays open: its copy gained commits after the check (they land with the next task done)' : r.message);
            emitEvent({ type: 'task.not_done', agent: whoAmI(flags), task: pre.id, status: 'blocked', msg: `${pre.id} not done yet: ${String(why).split('\n')[0].slice(0, 300)}` });
            done = { error: 'not-delivered', message: `${pre.id} is not done: ${why}` };
          }
        }
      } else {
        done = completeTask(targetId, flags.note || '', whoAmI(flags), { force: Boolean(flags.force), reason: typeof flags.reason === 'string' ? flags.reason : '', acceptedBy: typeof flags['accepted-by'] === 'string' ? flags['accepted-by'] : '', noop: noopFlag, claims: claimFlags });
      }
    } finally {
      await busyMod.clearDoneRunning(targetId).catch(() => {});
    }
    if (!done) {
      console.error(`Task "${targetId}" not found.`);
      process.exit(1);
    }
    if (done.error) {
      console.error(done.message);
      process.exit(1);
    }
    if (done.forced) console.error(done.followUp ? `Forced past the ${done.check.type} check. The Producer has ${done.followUp} to run it. (With --reason "..." --accepted-by <person>, a person's acceptance is logged instead.)` : `Forced past the ${done.check.type} check, accepted by ${done.acceptedBy}; logged for the run report.`);
    console.log(JSON.stringify(done, null, 2));
    process.exit(0);
  }

  if (cmd === 'train') {
    // A word that is not a train subcommand starts nothing: usage, exit 2. A train starts with `train`, `train run` or
    // `train --engine <name>`.
    if ((arg1 && !['run', 'status', 'release', 'hold', 'leave', 'dequeue', 'auto', 'parallel', 'slice', 'config', 'cancel', 'decide', 'shadow', ...(stormGuardOn() ? ['unalone'] : [])].includes(arg1)) || (typeof flags.unity === 'string' && flags.unity !== 'status')) {
      console.error(`"${arg1 || flags.unity}" is not a train subcommand, so no train was started. Usage: npm run task -- train [run] [--engine <name> [--only T-a,T-b] [--tag <word>]] | train status [--engine <name>] | train release <ID> | train hold <ID> --why "…" [--until <time|2h>] --by <name> [--engine <name>] | train leave <ID> --by <name> --why "…" | train dequeue <ID> [--engine <name>] --by <name> | train cancel [--engine <name>] | train decide <train id> --hold T-a,T-b [--restart] --by <name> --why "…" | train config <ID> | train auto [on|off] [--engine <name>] | train parallel [on|off] --engine <name> --by <name> | train slice <ID> --engine <name> --by <name> [--off] | train shadow [--days N]`);
      process.exit(2);
    }
    // 3.40 (s): the queue core in shadow, per day and track (harness/train-shadow.mjs); it only reads.
    if (arg1 === 'shadow') { console.log((await import('./train-shadow.mjs')).shadowText(mainRoot(), { days: Number.parseInt(flags.days, 10) > 0 ? Number.parseInt(flags.days, 10) : 7 })); process.exit(0); }
    const tr = await import('./train.mjs');
    // 2.97 (d): a train command during a drain ends at once, before it detaches or waits (a dry run still plans).
    if ((!arg1 || arg1 === 'run') && !flags.status && !flags['dry-run'] && flags.unity !== 'status') {
      const dl = await (await import('./train-gate.mjs')).drainLine();
      if (dl) { console.error(dl); process.exit(3); }
    }
    // From an agent's shell the train runs detached and this command follows it (harness/train-detach.mjs;
    // STUDIO_TRAIN_DETACH auto|on|off, --detach / --foreground).
    if ((!arg1 || arg1 === 'run') && !flags.status) {
      const dt = await import('./train-detach.mjs');
      dt.recordFollowedExit();
      if (dt.detachTrain(flags)) { const code = await dt.followDetached({ root: mainRoot(), argv: process.argv.slice(2) }); if (code !== null) process.exit(code); }
    }
    if (arg1 === 'status' || flags.status || flags.unity === 'status') { const ul = await (await import('./winddown.mjs')).usageLine(); if (ul) console.log(ul); } // 3.40 (u2): STUDIO_OPS_BASICS
    // The Unity merge train (harness/unity-train.mjs): `train --unity` (= --engine unity); `train --engine <name>` for any engine target.
    const trainEng = typeof flags.engine === 'string' ? flags.engine : flags.unity ? 'unity' : engineOfTrack(flags.track);
    if (trainEng && (!arg1 || arg1 === 'run' || arg1 === 'status')) {
      const ut = await import('./unity-train.mjs');
      if (arg1 === 'status' || flags.unity === 'status' || flags.status) { console.log(ut.unityStatusText(mainRoot(), { engine: trainEng, held: await ut.heldNow(mainRoot(), trainEng, parseNextQueue()) })); process.exit(0); }
      // --only T-a,T-b (only those queued tasks) and --tag <word> (only lanes with that tag); neither: untagged lanes only.
      let trainTag = null;
      if (flags.tag !== undefined) {
        trainTag = (await import('./engine-train-control.mjs')).normTag(flags.tag === true ? '' : flags.tag);
        if (!trainTag) { console.error('No train was started: --tag takes one plain word (letters, digits, _ and -), e.g. train --engine <name> --tag art.'); process.exit(2); }
      }
      if (flags.only === true) { console.error('No train was started: --only takes queued task ids, e.g. --only T-1,T-2.'); process.exit(2); }
      const busyMod = await import('./busy.mjs');
      const r = await ut.runUnityTrain({ engine: trainEng, root: mainRoot(), ...(typeof flags.only === 'string' ? { only: flags.only } : {}), ...(trainTag ? { tag: trainTag } : {}), max: flags.max ? Number(flags.max) : 0, dryRun: Boolean(flags['dry-run']), by: typeof flags.by === 'string' ? flags.by : whoAmI(flags) || process.env.STUDIO_LOCK_OWNER || 'human', waitMs: Number(flags.wait || 0) * 60000, deps: trainDeps(busyMod) });
      (r.ok ? console.log : console.error)(r.message);
      console.log(JSON.stringify({ unityTrain: r.id, engine: trainEng, landed: r.landed, dropped: r.dropped, deferred: r.deferred, runs: r.runs ?? 0, ...(r.refused ? { refused: r.refused } : {}), ...(r.busy ? { busy: r.busy } : {}) }, null, 2));
      process.exit(r.ok ? 0 : r.refused || r.drained || r.notRun ? 3 : 1);
    }
    if (arg1 === 'status' || flags.status) {
      const qd = tr.readQueue(mainRoot());
      console.log(qd.length ? `${qd.length} lane(s) wait for the next train:\n${qd.map((e) => `  ${e.task}  ${e.agent}  ${e.branch} at ${String(e.head).slice(0, 8)} (queued ${String(e.at).slice(0, 16)})${tr.heldNow(e) ? `  NEEDS THE OWNER (tier ${e.held.tier}: ${String(e.held.why).slice(0, 160)}; train release ${e.task} --by <name>)` : e.released && e.released.head === e.head ? `  released by ${e.released.by}` : ''}${e.after?.task ? `  after ${e.after.task} (predicted conflict)` : ''}${tr.taskHoldOf(mainRoot(), e.task) ? `  OUT OF TRAINS: ${tr.heldOutWhy(tr.taskHoldOf(mainRoot(), e.task)).replace('<ID>', e.task)}` : ''}`).join('\n')}` : 'No lane waits for a train (task done <ID> --train queues one).');
      { try { const wl = (await import('./train-daemon.mjs')).daemonWaitingLine(mainRoot(), { queue: qd }); if (wl) console.log(wl); } catch {} } // 2.85 (e): why no train starts by itself
      { const kl = (await import('./known-red.mjs')).knownRedLine(mainRoot()); if (kl) console.log(kl); } // 2.77.0 (P9.3)
      { const tl = (await import('./upgrade-trial.mjs')).trialLines(mainRoot()); if (tl.length) console.log(tl.join('\n')); } // 3.0: a paused upgrade trial
      { const um = await import('./unity-train.mjs'); const names = new Set(['unity', ...engineTargetsQuiet()]); for (const e of names) { const ut = um.unityStatusText(mainRoot(), { quiet: true, engine: e }); if (ut) console.log(ut); } } // 2.63.0: the Unity train; 2.77.0: every engine's
      try { const ts = await import('./train-status.mjs'); const rs = ts.readTrainStatus(mainRoot()); if (rs) console.log(ts.trainsText(rs)); } catch {}
      process.exit(0);
    }
    // `train dequeue <ID> [--engine <name>]` takes a lane out of the queue and hands the task back; a running lane is refused.
    if (arg1 === 'dequeue') {
      const tid = flags._[2];
      const by = typeof flags.by === 'string' ? flags.by : whoAmI(flags) || process.env.STUDIO_LOCK_OWNER || 'human';
      if (!tid) { console.error('Usage: npm run task -- train dequeue <TASK_ID> [--engine <name>] [--by <name>]'); process.exit(1); }
      const eng = typeof flags.engine === 'string' ? flags.engine : flags.unity ? 'unity' : null;
      const ut = eng ? await import('./unity-train.mjs') : null;
      const queue = eng ? ut.readUnityQueue(mainRoot(), eng) : tr.readQueue(mainRoot());
      const entry = queue.find((e) => e.task === tid);
      const which = eng ? `the ${eng} train queue` : 'the train queue';
      if (!entry) { console.error(`${tid} is not in ${which}; nothing was changed (npm run task -- train status${eng ? ` --engine ${eng}` : ''} lists it).`); process.exit(1); }
      const running = eng ? (ut.runningUnityTrain(mainRoot(), eng)?.lanes || []).includes(tid) : Boolean((await import('./train-status.mjs')).readTrainStatus(mainRoot())?.train);
      if (running) { console.error(`${tid} is in a train that is running right now; it was not taken out. Wait for the train, or stop it: npm run task -- train cancel${eng ? ` --engine ${eng}` : ''} --by <name>${eng ? '' : `, or train leave ${tid} --by <name> --why "…" (the train stops before its next check)`}.`); process.exit(1); }
      if (eng) ut.dequeueUnity(mainRoot(), tid, eng); else tr.dequeue(mainRoot(), tid);
      emitEvent({ type: 'task.train.dequeued', agent: by, task: tid, to: entry.agent || undefined, status: 'warn', msg: `${tid} was taken out of ${which} by ${by}`, meta: { head: entry.head || null, branch: entry.branch || null, ...(eng ? { engine: eng } : {}) } });
      let back = null;
      try { back = pauseTask(tid, entry.agent || null, `Taken out of ${which} by ${by}; nothing failed. Start it again and queue it with task done ${tid} --train.`, { force: true, cause: 'person' }); } catch { back = null; }
      console.log(`${tid} is out of ${which}${back && !back.error ? ' and handed back: it can be started again' : ''}.`);
      process.exit(0);
    }
    // 3.20 (h): `train hold <ID> --why "…" [--until <time|2h|30m>] --by <name> [--engine <x>]` and its release (harness/train-hold.mjs).
    if (arg1 === 'hold' || (arg1 === 'release' && (await import('./train-hold.mjs')).hasHold(mainRoot(), flags._[2]))) {
      const th = await import('./train-hold.mjs');
      const r = arg1 === 'hold' ? await th.holdLane(mainRoot(), { task: flags._[2], engine: typeof flags.engine === 'string' ? flags.engine : null, why: flags.why, until: flags.until ?? null, by: flags.by }) : await th.releaseLane(mainRoot(), { task: flags._[2], by: flags.by });
      (r.ok ? console.log : console.error)(r.message);
      process.exit(r.ok ? 0 : 1);
    }
    if (arg1 === 'release') {
      const tid = flags._[2];
      if (!tid || typeof flags.by !== 'string') { console.error('Usage: npm run task -- train release <TASK_ID> --by <the person> [--permission "<their words or a link>"]'); process.exit(1); }
      const r = tr.releaseLane(mainRoot(), tid, { by: flags.by, permission: typeof flags.permission === 'string' ? flags.permission : '' });
      (r.ok ? console.log : console.error)(r.message);
      process.exit(r.ok ? 0 : 1);
    }
    if (arg1 === 'leave') {
      const tid = flags._[2];
      if (!tid || typeof flags.by !== 'string') { console.error('Usage: npm run task -- train leave <TASK_ID> --by <name> --why "…"'); process.exit(1); }
      const r = await tr.leaveTrain(mainRoot(), tid, { by: flags.by, why: typeof flags.why === 'string' ? flags.why : '' });
      (r.ok ? console.log : console.error)(r.message);
      process.exit(r.ok ? 0 : 1);
    }
    // The train daemon's switch (harness/train-daemon.mjs; decider rules: a person, never a worker).
    // `train auto [off|on] --engine <x> --by <name> [--why "…"] [--hours N]`: that engine train's automatic start
    // (harness/engine-train-control.mjs); without --engine, the game train's daemon.
    if (arg1 === 'auto' && (typeof flags.engine === 'string' || flags.unity)) {
      const eng = typeof flags.engine === 'string' ? flags.engine : 'unity';
      const ctl = await import('./engine-train-control.mjs');
      const want = flags._[2];
      if (!want) { console.log(ctl.autoLine(mainRoot(), eng)); process.exit(0); }
      if (!/^(on|off)$/.test(want) || typeof flags.by !== 'string') { console.error(`Usage: npm run task -- train auto off|on --engine ${eng} --by <name> [--why "…"] [--hours N]`); process.exit(1); }
      const r = await ctl.setEngineAuto(mainRoot(), { engine: eng, on: want === 'on', by: flags.by, why: typeof flags.why === 'string' ? flags.why : '', hours: flags.hours ?? null });
      (r.ok ? console.log : console.error)(r.message);
      process.exit(r.ok ? 0 : 1);
    }
    // 2.90: `train parallel [on|off] --engine <x> --by <name> [--why "…"]`: two land runs at once (harness/engine-gates.mjs).
    if (arg1 === 'parallel') {
      const eng = typeof flags.engine === 'string' ? flags.engine : 'unity';
      const want = flags._[2];
      const ut = await import('./unity-train.mjs');
      const eg = await import('./engine-gates.mjs');
      if (!want) { const s0 = ut.unityTrainSettings(mainRoot(), eng); console.log(eg.parallelLine(mainRoot(), eng, ut.parallelNow(mainRoot(), eng, s0.error ? {} : s0.cfg))); process.exit(0); }
      if (!/^(on|off)$/.test(want) || typeof flags.by !== 'string') { console.error(`Usage: npm run task -- train parallel on|off --engine ${eng} --by <name> [--why "…"]`); process.exit(1); }
      const r = await eg.setEngineParallel(mainRoot(), { engine: eng, on: want === 'on', by: flags.by, why: typeof flags.why === 'string' ? flags.why : '' });
      (r.ok ? console.log : console.error)(r.message);
      process.exit(r.ok ? 0 : 1);
    }
    // 2.93: `train slice <ID> --engine <x> --by <name> [--off]`: mark a queued branch as a slice (its task stays open when it lands), or take the mark off.
    if (arg1 === 'slice') {
      const eng = typeof flags.engine === 'string' ? flags.engine : 'unity';
      const tid = flags._[2];
      if (!tid || typeof flags.by !== 'string') { console.error(`Usage: npm run task -- train slice <TASK_ID> --engine ${eng} --by <name> [--off]`); process.exit(1); }
      const r = await (await import('./engine-train-control.mjs')).setQueuedSlice(mainRoot(), { engine: eng, task: tid, on: !flags.off, by: flags.by });
      (r.ok ? console.log : console.error)(r.message);
      process.exit(r.ok ? 0 : 1);
    }
    if (arg1 === 'auto') {
      const want = flags._[2];
      const td = await import('./train-daemon.mjs');
      if (!want) { console.log(td.autoStatusText(mainRoot())); process.exit(0); }
      if (!/^(on|off)$/.test(want) || typeof flags.by !== 'string') { console.error('Usage: npm run task -- train auto off|on --by <name> [--why "…"] [--hours N] [--permission "<their words or a link>"]'); process.exit(1); }
      const r = await td.setTrainAuto(mainRoot(), { on: want === 'on', by: flags.by, why: typeof flags.why === 'string' ? flags.why : '', permission: typeof flags.permission === 'string' ? flags.permission : '', hours: flags.hours ?? null }); // 2.85 (e): --hours N
      (r.ok ? console.log : console.error)(r.message);
      process.exit(r.ok ? 0 : 1);
    }
    if (arg1 === 'config') {
      const tid = flags._[2];
      if (!tid) { console.error('Usage: npm run task -- train config <TASK_ID> [--by <the person> [--permission "<their words or a link>"]]'); process.exit(1); }
      const r = tr.applyHeldConfig(mainRoot(), tid, { by: typeof flags.by === 'string' ? flags.by : '', permission: typeof flags.permission === 'string' ? flags.permission : '' });
      (r.ok ? console.log : console.error)(r.message);
      process.exit(r.ok ? 0 : 1);
    }
    // Stop the running train cleanly (harness/train-cancel.mjs). `train cancel --engine <x> --by <name> [--why "…"]`
    // cancels that engine's train (harness/engine-train-control.mjs); the queue is kept, nobody handed back or blamed.
    // 3.30: `train decide <train> --hold T-a,T-b [--restart] --by <name> --why "…" [--engine <x>]` (harness/train-hold.mjs).
    // 3.40 (s2) STUDIO_STORM_GUARD: `train unalone <ID> --by <name> --why "…" [--engine <x>]` (harness/train-hold.mjs).
    if (arg1 === 'unalone') {
      const r = await (await import('./train-hold.mjs')).unaloneLane(mainRoot(), { task: flags._[2], by: typeof flags.by === 'string' ? flags.by : '', why: typeof flags.why === 'string' ? flags.why : '', engine: typeof flags.engine === 'string' ? flags.engine : 'unity' });
      (r.ok ? console.log : console.error)(r.message);
      process.exit(r.ok ? 0 : 1);
    }
    if (arg1 === 'decide') {
      const r = await (await import('./train-hold.mjs')).decideTrain(mainRoot(), { train: flags._[2], hold: String(typeof flags.hold === 'string' ? flags.hold : '').split(','), restart: Boolean(flags.restart), by: typeof flags.by === 'string' ? flags.by : '', why: typeof flags.why === 'string' ? flags.why : '', engine: typeof flags.engine === 'string' ? flags.engine : 'unity' });
      (r.ok ? console.log : console.error)(r.message);
      process.exit(r.ok ? 0 : 1);
    }
    if (arg1 === 'cancel' && (typeof flags.engine === 'string' || flags.unity)) {
      const eng = typeof flags.engine === 'string' ? flags.engine : 'unity';
      if (typeof flags.by !== 'string') { console.error(`Usage: npm run task -- train cancel --engine ${eng} --by <name> [--why "…"]`); process.exit(1); }
      const r = await (await import('./engine-train-control.mjs')).cancelEngineTrain(mainRoot(), { engine: eng, by: flags.by, why: typeof flags.why === 'string' ? flags.why : '' });
      (r.ok ? console.log : console.error)(r.message);
      process.exit(r.ok ? 0 : 1);
    }
    if (arg1 === 'cancel') {
      const tid = flags._[2] || null;
      if (typeof flags.by !== 'string') { console.error('Usage: npm run task -- train cancel [<train id>] --by <name> [--why "…"]'); process.exit(1); }
      const r = await (await import('./train-cancel.mjs')).cancelTrain(mainRoot(), { id: tid, by: flags.by, why: typeof flags.why === 'string' ? flags.why : '' });
      (r.ok ? console.log : console.error)(r.message);
      process.exit(r.ok ? 0 : 1);
    }
    if (arg1 && arg1 !== 'run') { console.error('Usage: npm run task -- train [--unity | --engine <name>] [--max N] [--now] [--dry-run] [--by <name>] [--wait <min>] [--detach | --foreground] | train status | train release <ID> --by <name> [--permission "…"] | train leave <ID> --by <name> --why "…" | train cancel [<train id>] --by <name> [--why "…"] | train decide <train id> --hold T-a,T-b [--restart] --by <name> --why "…" | train config <ID> [--by <name>] | train auto [off|on --by <name>]'); process.exit(1); }
    const busyMod = await import('./busy.mjs');
    const by = typeof flags.by === 'string' ? flags.by : whoAmI(flags) || process.env.STUDIO_LOCK_OWNER || 'human';
    const r = await tr.runTrain({ root: mainRoot(), max: flags.max ? Number(flags.max) : 0, dryRun: Boolean(flags['dry-run']), now: Boolean(flags.now), by, waitMs: Number(flags.wait || 0) * 60000, deps: trainDeps(busyMod) });
    (r.ok ? console.log : console.error)(r.message);
    if (r.drained || r.notRun || r.restarted) process.exit(r.ok ? 0 : 3); // 2.97 (d): one line, nothing ran here
    console.log(JSON.stringify({ train: r.id, ...(r.trains ? { trains: r.trains } : {}), landed: r.landed, dropped: r.dropped, deferred: r.deferred, ...(r.held?.length ? { held: r.held.map(({ fresh, ...h }) => h) } : {}), ...(r.tiers && Object.keys(r.tiers).length ? { tiers: r.tiers } : {}), verifies: r.verifies ?? 0, reused: r.reused ?? 0, ...(r.rechecks ? { rechecks: r.rechecks } : {}), ...(r.pinRefresh ? { pinRefresh: r.pinRefresh } : {}), ...(r.union ? { union: r.union } : {}), ...(r.redMain ? { redMain: true } : {}), ...(r.noCheck ? { noCheck: r.noCheck } : {}), ...(r.busy ? { busy: r.busy } : {}) }, null, 2));
    process.exit(r.ok ? 0 : 1);
  }

  if (cmd === 'unblock') {
    if (!arg1) {
      console.error('Usage: npm run task -- unblock <TASK_ID> --by <name> [--note "what was fixed"]');
      process.exit(1);
    }
    const r = unblockTask(arg1, typeof flags.by === 'string' ? flags.by : process.env.STUDIO_LOCK_OWNER || 'human', typeof flags.note === 'string' ? flags.note : '');
    (r.ok ? console.log : console.error)(r.message);
    process.exit(r.ok ? 0 : 1);
  }
  if (cmd === 'game') {
    const { activeGame, setActiveGame } = await import('./cartridge.mjs');
    const name = process.argv[3] && !process.argv[3].startsWith('--') ? process.argv[3] : null;
    if (name) {
      if (!/^[a-z0-9][a-z0-9._-]*$/i.test(name)) {
        console.error('Usage: npm run task -- game [<name>] --by <name>');
        process.exit(1);
      }
      setActiveGame(name);
      emitEvent({ type: 'game.set', agent: actor(), msg: `The studio's game is ${name}` });
    }
    const g = activeGame();
    const f = gameFolders();
    console.log(`Game: ${g.name || 'none'} (from ${g.from || 'nothing'}); renderer ${f.renderer || 'none'}, sim ${f.sim || 'none'}.`);
    process.exit(0);
  }
  // A lane held for landing on purpose (a conductor's hand-built merge chain): no claim clock, no rescue; the ruling is
  // kept in the task's record (harness/conductor.mjs), never from a worker.
  // `task preview <ID> --files "<glob>" [--note "..."]`: post files from the task's own lane copy (harness/after-land.mjs).
  if (cmd === 'preview') {
    const t = arg1 && [...q.inProgress, ...q.backlog, ...q.done].find((x) => x.id === arg1);
    const eng = path.join(mainRoot(), '.lanes', 'engine', String(arg1 || ''));
    const laneDir = !t ? null : fs.existsSync(eng) ? eng : inLaneCopy() && q.inProgress.some((x) => x.id === arg1) ? REPO_ROOT : null;
    const r = !t ? { ok: false, why: arg1 ? `No task ${arg1}.` : 'Usage: npm run task -- preview <ID> --files "<glob>" [--note "..."]' } : await (await import('./after-land.mjs')).previewFiles({ root: mainRoot(), id: arg1, title: t.title, glob: flags.files, note: typeof flags.note === 'string' ? flags.note : '', laneDir });
    console.log(r.ok ? `Posted ${r.sent} file(s) for ${arg1}${r.left ? `; ${r.left} more were left out` : ''}.` : r.why);
    process.exit(r.ok ? 0 : 1);
  }

  if (cmd === 'outside') process.exit(await (await import('./outside.mjs')).outsideCli(flags, { addTask, parseNextQueue, closeOutsideTask, HANDOFF_DIR }));

  if (cmd === 'note') {
    const { addConductorNote } = await import('./conductor.mjs');
    const ids = new Set([...q.inProgress, ...q.backlog, ...q.done].map((x) => x.id));
    const r = addConductorNote(arg1, flags._.slice(2).join(' ') || (typeof flags.note === 'string' ? flags.note : ''), { by: typeof flags.by === 'string' ? flags.by : '', known: (id) => ids.has(id) });
    if (!r.ok) { console.error(r.why); process.exit(r.why.startsWith('Refused') ? 3 : 1); }
    console.log(`Noted on ${arg1} (studio/handoffs/${arg1}.conductor.md): ${r.line.replace(/^- /, '')}`);
    process.exit(0);
  }

  // A task's --after list (studio/task-holds.json): add ids, --remove some, --set a new list, --clear it.
  // `task alone <ID> [on|off]`: an engine task whose branch must land by itself (own land run; task done --train --alone
  // does the same). `task tag <ID> <word>|none`: an engine task's lane tag; only `train --engine <x> --tag <word>` takes it.
  if (cmd === 'tag') {
    const ctl = await import('./engine-train-control.mjs');
    const word = flags._[2];
    const tg = ctl.normTag(word);
    if (!/^[A-Z]+-\d+$/.test(String(arg1 || '')) || word === undefined || tg === undefined) { console.error('Usage: npm run task -- tag <TASK_ID> <word>|none   (a word: letters, digits, _ and -)'); process.exit(2); }
    const et = await import('./engine-tracks.mjs');
    const rec = et.engineTask(arg1);
    if (!rec) { console.error(`${arg1} is not an engine task (task track ${arg1} engine:<name> first): only an engine train takes lanes by tag.`); process.exit(1); }
    et.setEngineTask(arg1, { engine: rec.engine, ...(rec.track ? { track: rec.track } : {}), tag: tg });
    let queued = null;
    try { queued = (await import('./unity-train.mjs')).setQueueTag(mainRoot(), arg1, tg, rec.engine); } catch { /* the record is what counts */ }
    emitEvent({ type: 'task.tag', agent: actor(), task: arg1, track: `engine:${rec.engine}`, msg: `${arg1} ${tg ? `is tagged ${tg}: only npm run task -- train --engine ${rec.engine} --tag ${tg} takes its lane` : 'is untagged: a plain engine train takes its lane'}${queued ? ' (queued)' : ''}`, meta: { tag: tg, engine: rec.engine, queued: Boolean(queued) } });
    console.log(`${arg1} ${tg ? `is tagged ${tg}: only npm run task -- train --engine ${rec.engine} --tag ${tg} takes it; a plain train leaves it queued. The automatic start takes the oldest tag group when no untagged lane waits, and a group past engines.${rec.engine}.tagMaxWaitHours (24) runs next` : 'has no tag: the next plain train (or the automatic start) takes it'}${queued ? '' : ' (not queued yet: task done --train queues it with this tag)'}.`);
    process.exit(0);
  }
  if (cmd === 'alone') {
    const on = !/^(off|no|false|0)$/i.test(String(process.argv[4] || 'on'));
    if (!/^[A-Z]+-\d+$/.test(String(arg1 || ''))) { console.error('Usage: npm run task -- alone <TASK_ID> [on|off]'); process.exit(2); }
    const et = await import('./engine-tracks.mjs');
    const rec = et.engineTask(arg1);
    if (!rec) { console.error(`${arg1} is not an engine task (task track ${arg1} engine:<name> first): only an engine train lands a branch alone.`); process.exit(1); }
    et.setEngineTask(arg1, { engine: rec.engine, ...(rec.track ? { track: rec.track } : {}), ...(rec.branch ? { branch: rec.branch } : {}), alone: on });
    try { const ut = await import('./unity-train.mjs'); const q = ut.readUnityQueue(mainRoot(), rec.engine).find((e) => e.task === arg1); if (q) ut.queueUnityTask(mainRoot(), { engine: rec.engine, task: arg1, agent: q.agent, branch: q.branch, note: q.note || '', alone: on }); } catch { /* the record is what counts */ }
    emitEvent({ type: 'task.alone', agent: actor(), task: arg1, msg: `${arg1} ${on ? 'lands alone: the engine train gives its branch a land run of its own' : 'may land in a batch again'}`, meta: { alone: on } });
    console.log(`${arg1} ${on ? `lands alone on the ${rec.engine} train (a land run of its own).` : 'may land in a batch again.'}`);
    process.exit(0);
  }
  // 2.98 (c): `task checklist <ID> add|done|skip|list` (a porter may close items from its lane); `task split <ID> --every <n>`.
  if (cmd === 'checklist') {
    const verb = flags._[2] || 'list';
    const t = [...q.inProgress, ...q.backlog, ...q.done].find((x) => x.id === arg1);
    if (!t || !['add', 'done', 'skip', 'list'].includes(verb)) { console.error(`${t || !arg1 ? '' : `No task ${arg1}. `}Usage: npm run task -- checklist <TASK_ID> add "<item>" ... | done "<item>" | skip "<item>" --why "<reason>" | list`); process.exit(2); }
    if (verb === 'list') { const items = itemsOf(arg1); console.log(items.length ? [`${arg1}: checklist ${progress(items)}`, ...itemLines(items).map((l, i) => `${i + 1}. ${l}`)].join('\n') : `${arg1} has no checklist (npm run task -- checklist ${arg1} add "<item>").`); process.exit(0); }
    const by = whoAmI(flags) || actor();
    const r = changeChecklist(arg1, verb, flags._.slice(3), { why: typeof flags.why === 'string' ? flags.why : '', by });
    if (!r.ok) { console.error(r.message); process.exit(1); }
    emitEvent({ type: 'task.checklist', agent: by, task: arg1, msg: r.message.slice(0, 600), meta: { verb, progress: progress(r.items) } });
    console.log(r.message);
    process.exit(0);
  }
  if (cmd === 'split') {
    const by = typeof flags.by === 'string' ? flags.by.trim() : '';
    const every = Number(flags.every);
    const t = [...q.inProgress, ...q.backlog].find((x) => x.id === arg1);
    if (!t || !by || !Number.isInteger(every) || every < 1) { console.error(`${arg1 && !t ? `${arg1} is not an open task. ` : ''}Usage: npm run task -- split <TASK_ID> --every <n> --by <name>   (a child task for every n open checklist items)`); process.exit(2); }
    const groups = splitGroups(itemsOf(arg1), every);
    if (!groups.length) { console.error(`${arg1} has no open checklist items to split (npm run task -- checklist ${arg1} add "<item>" first). Nothing was changed.`); process.exit(1); }
    const made = [];
    for (const [k, g] of groups.entries()) {
      const title = `${arg1} part ${k + 1} of ${groups.length}: ${g.map((i) => i.text).join('; ')}`.slice(0, 200);
      const { priority, ...from } = splitChild(arg1, title) || { priority: t.priority };
      const c = addTask({ title, role: t.role, priority, agent: by, meta: { promoted: true, splitOf: arg1, ...from } });
      if (!c?.id || c.error || c.proposed) { console.error(`Part ${k + 1} was not added: ${c?.message || 'no task id'}.`); break; }
      changeChecklist(c.id, 'add', g.map((i) => i.text), { by });
      made.push({ id: c.id, texts: g.map((i) => i.text) });
    }
    if (!made.length) process.exit(1);
    updateHolds((all) => {
      const to = new Map(made.flatMap((m) => m.texts.map((x) => [x, m.id])));
      const h = all[arg1] || {};
      all[arg1] = { ...h, checklist: itemsOf(arg1, all).map((i) => (i.state === 'open' && to.has(i.text) ? { ...i, state: 'split', to: to.get(i.text), by } : i)), split: { children: [...new Set([...(h.split?.children || []), ...made.map((m) => m.id)])], by, at: new Date().toISOString() } };
    });
    const ids = made.map((m) => m.id).join(', ');
    emitEvent({ type: 'task.split', agent: by, task: arg1, to: 'producer', msg: `${by} split ${arg1}'s open checklist into ${made.length} task(s): ${ids}; ${arg1} closes when they are done`, meta: { children: made.map((m) => m.id), every } });
    console.log(`${arg1} is split into ${ids} (${every} item(s) each; each is a normal task with its own lane). ${arg1} starts no new session now; its queued work still lands, and it closes by itself when ${made.length === 1 ? 'that task is' : 'they are all'} done.`);
    process.exit(0);
  }
  if (cmd === 'after') {
    const by = typeof flags.by === 'string' ? flags.by : actor();
    const ids = (v) => (typeof v === 'string' ? v.split(/[,\s]+/).filter(Boolean) : []);
    const t = [...q.inProgress, ...q.backlog, ...q.done].find((x) => x.id === arg1);
    if (!t) {
      console.error(`${arg1 ? `${arg1} is not a task on the board.` : 'Say which task.'} Usage: npm run task -- after <TASK_ID> <T-x>[,<T-y>] | --remove <T-x>[,<T-y>] | --set <T-x>[,<T-y>] | --clear [--by <name>]`);
      process.exit(1);
    }
    const cur = readHolds()[t.id]?.after || [];
    let next;
    let what;
    if (flags.clear) { next = []; what = 'cleared its list'; }
    else if (flags.remove !== undefined) { const drop = ids(flags.remove); next = cur.filter((x) => !drop.includes(x)); what = `removed ${drop.join(', ') || 'nothing'}`; }
    else {
      const given = flags.set !== undefined ? ids(flags.set) : flags._.slice(2).flatMap(ids);
      if (!given.length && flags.set === undefined) { console.error(`Say what it waits for: npm run task -- after ${t.id} <T-x>[,<T-y>] | --remove <T-x> | --set <T-x>,<T-y> | --clear`); process.exit(1); }
      const bad = unknownAfter(given);
      if (bad) { console.error(`${t.id}'s list is unchanged. ${bad}`); process.exit(1); }
      if (given.includes(t.id)) { console.error(`${t.id}'s list is unchanged: a task can't wait for itself.`); process.exit(1); }
      next = flags.set !== undefined ? [...new Set(given)] : [...new Set([...cur, ...given])];
      what = flags.set !== undefined ? 'replaced its list' : `added ${given.join(', ')}`;
    }
    setHold(t.id, { after: next.length ? next : null }, { by, msg: `${by}: ${t.id} ${what}; it now ${next.length ? `waits for ${next.join(', ')}` : 'waits for no task'}` });
    console.log(next.length ? `${t.id} now waits for: ${next.join(', ')}.` : `${t.id} now waits for no task.`);
    process.exit(0);
  }

  // 3.40 (q): `task done-when <ID> "<command>" | --clear --by <name>`: a planning role or a person sets a task's done-condition.
  if (cmd === 'done-when') {
    const t = [...q.inProgress, ...q.backlog].find((x) => x.id === arg1);
    const by = typeof flags.by === 'string' ? flags.by.trim() : whoAmI(flags) || actor();
    const text = flags.clear ? '' : String(flags._[2] || '').trim();
    if (!t || (!flags.clear && !text)) { console.error('Usage: npm run task -- done-when <TASK_ID> "<command: exit 0 = done>" | --clear --by <name> (enforced at landing unless STUDIO_DONE_GATE=off)'); process.exit(1); }
    const no = doneWhenRefusal(t.id, by);
    if (no) {
      emitEvent({ type: 'task.done_condition.refused', agent: by || 'agent', task: t.id, to: 'producer', status: 'blocked', msg: `${t.id}: done-condition change refused: ${no}`.slice(0, 500) });
      console.error(`Refused: ${no} Nothing was changed.`);
      process.exit(1);
    }
    const was = readHolds()[t.id]?.doneWhen?.cmd || null;
    setHold(t.id, { doneWhen: text ? { cmd: text, by, at: new Date().toISOString() } : null, ...(text ? {} : { doneFailing: null }) });
    emitEvent({ type: 'task.done_condition.set', agent: by, task: t.id, to: 'producer', msg: `${by} ${text ? `set ${t.id}'s done-condition: ${text}` : `cleared ${t.id}'s done-condition`}${was ? ` (was: ${was})` : ''}`.slice(0, 500), meta: { cmd: text || null, was } });
    console.log(text ? `${t.id} is done when this holds on the landed tree: ${text}${doneGateOn() ? '' : ' (stored; not enforced: STUDIO_DONE_GATE is off)'}` : `${t.id} has no done-condition now.`);
    process.exit(0);
  }

  if (cmd === 'hold' || cmd === 'unhold') {
    const t = [...q.inProgress, ...q.backlog].find((x) => x.id === arg1);
    const by = typeof flags.by === 'string' ? flags.by.trim() : '';
    if (!t || (cmd === 'hold' && typeof flags.why !== 'string')) {
      console.error(`Usage: npm run task -- ${cmd} <TASK_ID> --by <name>${cmd === 'hold' ? ' --why "<what it waits for: the merge chain, the next train …>"' : ''}`);
      process.exit(1);
    }
    const refused = holdRefusal(by);
    if (refused) { console.error(refused); process.exit(1); }
    const dl = await import('./delegation.mjs');
    const dg = dl.delegationFor({ action: 'hold', by });
    const under = dg.ok ? ` (${(dg.autonomous ? dg.permission : dl.delegationWords({ at: dg.at, by: dg.owner })).slice(0, 160)})` : '';
    const act = actId();
    if (dg.ok) dl.recordUse(dg, { act, action: 'hold', task: t.id, detail: cmd });
    if (cmd === 'unhold') {
      if (!readHolds()[t.id]?.held) { console.log(`${t.id} isn't held.`); process.exit(0); }
      const wasHeld = readHolds()[t.id]?.held;
      setHold(t.id, { held: null });
      emitEvent({ type: 'task.unheld', agent: by, task: t.id, msg: `${by} released ${t.id}: its claim clock runs again${under}`, ...(dg.ok ? { meta: { delegation: dg.at, owner: dg.owner, ...(dg.autonomous ? { autonomous: true } : {}) } } : {}) });
      await logTaskDecision({ act, action: 'hold', subject: t.id, by, dg, why: `unhold (was held: ${wasHeld?.why || '?'})`, evidence: 'unhold', undo: { kind: 'hold', task: t.id, held: wasHeld || null, text: `npm run task -- hold ${t.id} --by <name> --why "…"` } });
      console.log(`${t.id} is no longer held: its claim clock runs again.`);
      process.exit(0);
    }
    const why = String(flags.why).trim();
    const was = readHolds()[t.id]?.parked;
    setHold(t.id, { held: { by, why, at: new Date().toISOString(), ...(dg.ok ? { delegation: dg.at, owner: dg.owner } : {}) } });
    emitEvent({ type: 'task.held', agent: by, task: t.id, to: 'producer', msg: `${by} holds ${t.id} for landing${under}: ${why}`.slice(0, 400), meta: { why, ...(dg.ok ? { delegation: dg.at, owner: dg.owner } : {}), ...(dg.autonomous ? { autonomous: true } : {}) } });
    await logTaskDecision({ act, action: 'hold', subject: t.id, by, dg, why, evidence: 'hold for landing', undo: { kind: 'unhold', task: t.id, text: `npm run task -- unhold ${t.id} --by <name>` } });
    // A stop by the claim clock while it waited to land wasn't a stuck lane: the park is lifted and its rescues closed.
    if (was?.budget) setHold(t.id, { parked: null }, { by, msg: `${by} unparked ${t.id}: held for landing, not stuck (${why})`.slice(0, 400) });
    const closed = closeRescuesFor(t.id, { by, why: `is held for landing by ${by} (${why})`, board: { parseNextQueue, dropTask } });
    console.log(`${t.id} is held for landing by ${by}: its claim clock is stopped and no rescue is filed for it until it lands or someone runs npm run task -- unhold ${t.id} --by <name>.${was?.budget ? ' Its budget park is lifted.' : ''}${closed.length ? ` Rescues: ${closed.map((c) => `${c.id} ${c.action === 'closed' ? 'closed' : '(claimed: its claimant was told)'}`).join(', ')}.` : ''}`);
    process.exit(0);
  }
  if (cmd === 'set') { const r = (await import('./task-tune.mjs')).setTune(arg1, flags); // 3.51 (e): a task's effort and model
    (r.ok ? console.log : console.error)(r.message); process.exit(r.ok ? 0 : 1); }
  if (['block', 'park', 'unpark', 'lane', 'holds', 'track'].includes(cmd)) {
    const by = typeof flags.by === 'string' ? flags.by : actor();
    const all = [...q.inProgress, ...q.backlog, ...q.done];
    if (cmd === 'holds') {
      const h = readHolds();
      const rows = Object.entries(h).map(([id, x]) => `${id}: ${[x.parked ? `parked (${x.parked.by}: ${x.parked.why || ''})` : '', x.held ? `held for landing (${x.held.by}: ${x.held.why || ''})` : '', x.after?.length ? `after ${x.after.join(', ')}` : '', x.until ? `until ${x.until}` : '', x.cooldownUntil ? `cooldown until ${x.cooldownUntil.slice(11, 16)} UTC` : '', 'lane' in x ? `lane ${x.lane || 'whole game'}` : ''].filter(Boolean).join('; ')}`);
      console.log(rows.length ? rows.join('\n') : 'No holds: every waiting task can start.');
      process.exit(0);
    }
    if (!arg1 || !all.some((t) => t.id === arg1)) {
      console.error(`Usage: npm run task -- ${cmd} <TASK_ID> ${cmd === 'block' ? '--until <T-ID|ISO time> ' : cmd === 'lane' ? '<folder|none> ' : cmd === 'track' ? 'engine:<name> ' : ''}--by <name>${cmd === 'park' ? ' --why "…" [--until T-ID|phase:N|time]' : ''}`);
      process.exit(1);
    }
    if (cmd === 'track') {
      const asked = String(flags._[2] || '').trim();
      const et = await import('./engine-tracks.mjs');
      // `track <ID> web` sets a task back to the web track; for an engine porter "web" is no track (refused below).
      if (asked.toLowerCase() === 'web' && all.find((t) => t.id === arg1)?.role !== 'engine-porter') {
        const webNo = laneRefusal(by, process.env, { task: arg1 });
        if (webNo) { console.error(webNo.replace(/set a task's lane|sets lanes/g, 'set a task\'s track')); process.exit(1); }
        const was = et.engineTask(arg1)?.track || et.rawTrack(arg1) || 'none';
        et.setEngineTask(arg1, { engine: null, track: 'web', inferred: null, normalized: null, setBy: by });
        emitEvent({ type: 'task.track', agent: by, task: arg1, msg: `${by}: ${arg1} is on the web track (was ${was})`, meta: { track: 'web', was } });
        await logTaskDecision({ action: 'task-track', subject: arg1, by, why: `${arg1} is on the web track (was ${was})`, evidence: 'npm run task -- track', undo: { kind: 'text', text: `npm run task -- track ${arg1} ${was === 'none' ? 'engine:<name>' : was} --by <you>` } });
        console.log(`${arg1} is on the web track (was ${was}): it is not an engine pass any more.`);
        process.exit(0);
      }
      if (!asked) {
        const cur = et.engineTask(arg1);
        console.log(cur ? `${arg1}: ${cur.track}${cur.inferred ? ' (inferred)' : ''}${cur.branch ? `, branch ${cur.branch}` : ''}` : `${arg1} has no engine track. Set one: npm run task -- track ${arg1} engine:<name> --by <you>`);
        process.exit(0);
      }
      // "unity" (a configured engine without the prefix) is engine:unity; an unconfigured engine is refused.
      const rt = et.readTrack(asked);
      if (!rt.engine || !rt.configured) {
        const known = et.configuredEngines();
        console.error(`${arg1}'s track was not set: ${rt.engine ? `engine:${rt.engine} is not an engine this studio configures (${known.length ? known.map((n) => `engine:${n}`).join(', ') : 'none: studio/game.json "engines" names them, the owner\'s'})` : rt.why}.`);
        process.exit(1);
      }
      const want = rt.track;
      const engine = rt.engine;
      if (rt.normalized) console.log(`"${asked}" is read as ${want} (the engine it names).`);
      const trackNo = laneRefusal(by, process.env, { task: arg1 });
      if (trackNo) { console.error(trackNo.replace(/set a task's lane|sets lanes/g, 'set a task\'s engine track')); process.exit(1); }
      const rec = et.setEngineTask(arg1, { engine, track: want, inferred: null, normalized: rt.normalized ? { from: asked, at: new Date().toISOString() } : null, setBy: by });
      emitEvent({ type: 'task.track', agent: by, task: arg1, msg: `${by}: ${arg1} is an engine pass on ${want}${rt.normalized ? ` (given as "${asked}")` : ''}`, meta: { track: want, ...(rt.normalized ? { given: asked } : {}) } });
      await logTaskDecision({ action: 'task-track', subject: arg1, by, why: `${arg1} is an engine pass on ${want}`, evidence: 'npm run task -- track', undo: { kind: 'text', text: `npm run task -- track ${arg1} engine:<the earlier engine> --by <you>` } });
      console.log(`${arg1} is an engine pass on ${rec.track}: its next launch gets that engine's worktree.`);
      process.exit(0);
    }
    if (cmd === 'park') {
      if (typeof flags.why !== 'string') {
        console.error('Say why it is parked: --why "…" (the Producer and Director read it).');
        process.exit(1);
      }
      let until = typeof flags.until === 'string' ? flags.until : null;
      // --until "<condition text>" is a note shown on unpark (nothing ends the park by itself; the same rank or higher lifts it).
      let note = null;
      if (until && !/^[A-Z]+-\d+$/.test(until) && !/^phase:\d+$/i.test(until) && !Number.isFinite(Date.parse(until))) { note = until.trim().slice(0, 300); until = null; }
      const parker = parkRank({ by });
      const stamp = until && Number.isFinite(Date.parse(until)) && !/^[A-Z]+-\d+$/.test(until) && !/^phase:/i.test(until) ? new Date(Date.parse(until)).toISOString() : until;
      setHold(arg1, { parked: { by, why: flags.why, at: new Date().toISOString(), rank: parker.rank, byRole: parker.role, ...(note ? { note } : {}), ...(stamp ? { until: stamp } : {}) } }, { by, msg: `${by} parked ${arg1}${stamp ? ` until ${stamp}` : ''}: ${flags.why}` });
      console.log(stamp ? `${arg1} is parked until ${stamp}; then it can start on its own.` : `${arg1} is parked: it won't start until someone runs npm run task -- unpark ${arg1} --by <name> (or park it with --until T-ID|phase:N|time).`);
    } else if (cmd === 'unpark') {
      const refusedUnpark = unparkRefusal(arg1, { by });
      if (refusedUnpark) { console.error(refusedUnpark); process.exit(1); }
      const wasParked = readHolds()[arg1]?.parked || null;
      setHold(arg1, { parked: null }, { by, msg: `${by} unparked ${arg1}` });
      if (wasParked?.rank >= 3) { try { const bm = await import('./beta-mode.mjs'); const si = bm.standInMay('unpark', { by }); if (si.ok) bm.recordStandInUse(si, { kind: 'unpark', task: arg1, msg: `${si.who} unparked ${arg1} (parked by ${wasParked.by || '?'}${wasParked.why ? `: ${String(wasParked.why).slice(0, 120)}` : ''}) in beta mode`, why: wasParked.why || '' }); } catch { /* the hold event records it */ } }
      clearAttempts(arg1); // 2.81 (b1): whoever unparks decided it can run again
      console.log(`${arg1} can start again.`);
    } else if (cmd === 'block') {
      const u = typeof flags.until === 'string' ? flags.until : '';
      if (/^[A-Z]+-\d+$/.test(u)) setHold(arg1, { after: [...new Set([...(readHolds()[arg1]?.after || []), u])], why: typeof flags.why === 'string' ? flags.why : undefined }, { by, msg: `${by}: ${arg1} waits for ${u}` });
      else if (Number.isFinite(Date.parse(u))) setHold(arg1, { until: new Date(Date.parse(u)).toISOString(), why: typeof flags.why === 'string' ? flags.why : undefined }, { by, msg: `${by} blocked ${arg1} until ${u}` });
      else {
        console.error('--until takes a task id (T-011) or a time (2026-10-22T09:00).');
        process.exit(1);
      }
      console.log(`${arg1} is blocked until ${u}.${/^[A-Z]+-\d+$/.test(u) ? '' : ` A queued lane of it stays out of trains meanwhile; npm run task -- unblock ${arg1} --by <name> clears it sooner (npm run task -- train hold keeps a lane off trains while builders work).`}`);
    } else {
      const folders = flags._.slice(2);
      const folder = folders.join(',');
      if (!folder) {
        console.error(`Usage: npm run task -- lane ${arg1} <folder> [<folder>…] [--by <name>]   (or "all" / "none": the whole game, no other builder runs beside it)`);
        process.exit(1);
      }
      const laneNo = laneRefusal(by, process.env, { task: arg1, broad: ['none', 'all', '.'].includes(folder) || typeof flags.wide === 'string' });
      if (laneNo) { console.error(laneNo); process.exit(1); }
      // Kept as written, regions too (path/sim.ts#symbol: harness/lane-regions.mjs).
      const laneEngine = (() => { try { return engineTaskOf(arg1)?.engine || null; } catch { return null; } })();
      const checked = checkedLane(folder, laneEngine);
      for (const n of checked.notes) console.error(`note: ${n}`);
      const lane = ['none', 'all', '.'].includes(folder) ? null : laneEntries(checked.lane).join(',') || null;
      if (lane && /^(harness|hub|qa|scripts)(\/|$)/.test(lane) && fs.existsSync(path.join(STUDIO_STATE_DIR, 'harness-frozen'))) {
        console.error(`${lane} is harness code, and this clone's harness is frozen.`);
        process.exit(1);
      }
      // --wide "<why>" (a person's; harness/agent.mjs) lets a broad lane launch in the main checkout; any other lane change drops it.
      const laneWide = lane && typeof flags.wide === 'string' ? { lane, why: flags.wide, by, ...(process.env.STUDIO_ROLE ? { inSession: true } : {}) } : undefined;
      updateHolds((all2) => { all2[arg1] = { ...(all2[arg1] || {}), lane, laneWide }; });
      emitEvent({ type: 'task.lane', agent: by, task: arg1, msg: `${by}: ${arg1} works in ${lane || 'the whole game'}` });
      await logTaskDecision({ action: 'task-lane', subject: arg1, by, why: `${arg1} works in ${lane || 'the whole game'}`, evidence: 'npm run task -- lane', undo: { kind: 'text', text: `npm run task -- lane ${arg1} <the earlier folders, or "all"> --by <you>` } });
      const running = q.inProgress.some((t) => t.id === arg1);
      console.log(`${arg1} works in ${lane || 'the whole game (no other builder runs beside it)'}.${running ? ` It is in progress: from the supervisor's next pass its builder counts as working ${lane ? `in ${lane}` : 'on the whole game'}.` : ''}`);
    }
    process.exit(0);
  }

  if (cmd === 'yes') {
    const t = [...q.inProgress, ...q.backlog].find((x) => x.id === arg1);
    if (!t) {
      console.error('Usage: npm run task -- yes <TASK_ID> --by <dev> [--quote "…" --source "…" when relayed]');
      process.exit(1);
    }
    // The owner's standing delegation (harness/delegation.mjs): the named outside agent says yes with --by <agent>.
    const dl = await import('./delegation.mjs');
    const dg = dl.delegationFor({ action: 'yes', by: typeof flags.by === 'string' ? flags.by : '' });
    if (dg.ok) { flags.by = dg.owner; flags.quote = dg.permission; flags.source = dg.autonomous ? 'studio/policy.json' : dl.DELEGATION_REL; }
    const who = dg.ok ? { ok: true, relayedBy: dg.agent } : devSays(typeof flags.by === 'string' ? flags.by : null, { quote: flags.quote || '', source: flags.source || '' });
    if (!who.ok) {
      console.error(`${who.message}${dg.why ? ` (${dg.why})` : ''}`);
      process.exit(1);
    }
    const act = actId();
    if (dg.ok) dl.recordUse(dg, { act, action: 'yes', task: arg1 });
    const neededYes = readHolds()[arg1]?.needsYes || null; // 2.71.0 (x): the decision log's undo
    setHold(arg1, { needsYes: null }, { by: flags.by, msg: `${flags.by} said yes to ${arg1}${who.relayedBy ? ` (relayed by ${who.relayedBy}: "${flags.quote}", ${flags.source})` : ''}` });
    emitEvent({ type: 'task.dev_yes', agent: flags.by, task: arg1, msg: `${flags.by} said yes to ${arg1}: ${t.title}${dg.autonomous ? ' (autonomous mode: on the review list)' : ''}`, meta: { ...(who.relayedBy ? { relayedBy: who.relayedBy, quote: flags.quote, source: flags.source } : {}), ...(dg.autonomous ? { autonomous: true } : {}) } });
    await logTaskDecision({ act, action: 'yes', subject: arg1, by: dg.ok ? dg.agent : flags.by, dg: dg.ok ? dg : (who.relayedBy ? { via: 'outside agent', permission: `${flags.quote} (${flags.source})` } : null), why: t.title, evidence: neededYes ? `proposed by ${neededYes.by || '?'}` : 'no yes was pending', undo: neededYes ? { kind: 'needs-yes', task: arg1, needsYes: neededYes, text: `the task waits for the dev's yes again` } : null });
    console.log(`${arg1} can start.`);
    process.exit(0);
  }
  if (cmd === 'duplicate') {
    const r = await duplicateTask(arg1, { of: typeof flags.of === 'string' ? flags.of : '', by: typeof flags.by === 'string' ? flags.by : actor(), why: typeof flags.why === 'string' ? flags.why : '' });
    (r.ok ? console.log : console.error)(r.message);
    process.exit(r.ok ? 0 : 1);
  }
  if (cmd === 'drop' || cmd === 'reorder') {
    const by = typeof flags.by === 'string' ? flags.by : actor();
    const r = cmd === 'drop' ? dropTask(arg1, { by, why: flags.why }) : reorderTask(arg1, { to: flags.to, before: flags.before, by });
    if (!r.ok) {
      console.error(r.message);
      process.exit(1);
    }
    console.log(r.message);
    process.exit(0);
  }

  if (cmd === 'review' || cmd === 'pending') {
    const { closePending, listPending } = await import('./pending-review.mjs');
    if (cmd === 'pending' || !arg1) {
      const list = listPending();
      console.log(list.length ? list.map((p) => `${p.task} done (pending) — forced by ${p.by}${p.model ? ` on ${p.model}` : ''}: ${p.reason} [missing: ${p.missing}]`).join('\n') : 'No forced tasks waiting for review.');
      process.exit(0);
    }
    const r = closePending(arg1, { by: typeof flags.by === 'string' ? flags.by : null, model: typeof flags.model === 'string' ? flags.model : null, verdict: flags.reopen ? 'reopen' : flags.close ? 'close' : null, note: typeof flags.note === 'string' ? flags.note : '' });
    if (!r.ok) {
      console.error(r.message);
      process.exit(1);
    }
    if (r.verdict === 'reopen') reopenTask(arg1, `Forced done reviewed and reopened by ${r.by}: ${r.note || r.reason}`, r.by);
    console.log(r.message);
    process.exit(0);
  }
  if (cmd === 'proposed' || cmd === 'promote') {
    const { listProposed, promote } = await import('./proposed.mjs');
    if (cmd === 'proposed') {
      const list = listProposed();
      console.log(list.length ? list.map((p) => `${p.id} [${p.priority}] (${p.role}) ${p.title} — ${p.agent}: ${p.why}`).join('\n') : 'Nothing proposed.');
      process.exit(0);
    }
    const ids = flags.all ? 'all' : flags._.slice(1).join(',').split(/[,\s]+/).filter(Boolean);
    const ptype = typeof flags.type === 'string' ? flags.type.toLowerCase() : '';
    if (ptype && !['bug', 'chore', 'study', 'research', 'balance', 'fun', 'playtest', 'review', 'docs', 'system'].includes(ptype)) { console.error(`Unknown --type "${flags.type}". Use bug, chore, study, research, balance, fun, playtest, review, docs or system.`); process.exit(1); }
    const set = { ...(ptype ? { type: ptype } : {}), ...(flags.phase !== undefined ? { phase: Number(flags.phase) } : {}), ...(typeof flags.serves === 'string' ? { serves: flags.serves } : {}) };
    const r = promote(ids, { by: typeof flags.by === 'string' ? flags.by : actor(), drop: flags.drop ? String(flags.drop).split(',') : [], addTask, set });
    if (!r.ok) {
      console.error(r.message);
      process.exit(1);
    }
    console.log(r.message);
    process.exit(0);
  }

  if (cmd === 'add') {
    const ADD_HELP = [
      'Usage: npm run task -- add "<Task Title>" [flags]',
      'Queues one task on the board. --help or -h prints this and queues nothing.',
      'Flags:',
      '  --role <role>                 who does it (default builder)',
      '  --priority <P0|P1|P2|P3>      how urgent (default P1)',
      '  --type <type>                 bug, chore, study, research, balance, fun, playtest, review, docs or system',
      '  --track web|engine:<engine>   the build track; engine work names its engine',
      '  --phase <1|2|3>               the phase it belongs to (with --serves)',
      '  --serves <pillar:<name>|layer:<id>>   what it serves',
      '  --lane <folder>               the folder it may change (several: a,b)',
      '  --after <T-x>                 wait until that task is done',
      '  --json                        print the outcome as one JSON line: {"queued":true,"id":...} or {"queued":false,"reason":...}',
      'Examples, one per type:',
      '  npm run task -- add "Add the pause menu" --role builder --lane src/ui',
      '  npm run task -- add "Tidy the build scripts" --role builder --type chore --lane tools',
      '  npm run task -- add "Study how other games pace a tutorial" --role rnd --type study',
      '  npm run task -- add "Research free fonts we may ship" --role scout --type research',
      '  npm run task -- add "Rebalance the early-game costs" --role balancer --type balance --lane data',
      '  npm run task -- add "Check the first five minutes are fun" --role fun-tester --type fun',
      '  npm run task -- add "Playtest the pause menu" --role qa-playtester --type playtest',
      '  npm run task -- add "Review the save-file change" --role reviewer --type review',
      '  npm run task -- add "Document the controls" --role builder --type docs --lane docs',
      '  npm run task -- add "Tidy the task-board storage" --role builder --type system --lane src/core',
      '  npm run task -- add "Fix the door that sticks" --role builder --type bug --lane src/ui',
      '  npm run task -- add "Add the pause menu" --role builder --track engine:<engine> --lane src/ui',
    ].join('\n');
    const argvAdd = process.argv.slice(2);
    if (argvAdd.includes('--help') || argvAdd.includes('-h')) {
      console.log(ADD_HELP);
      process.exit(0);
    }
    // --json: each refusal also prints one JSON line on stdout (its stderr message stays as it is).
    const asJson = argvAdd.includes('--json');
    const refuse = (msg, code = 1) => {
      if (asJson) console.log(JSON.stringify({ queued: false, reason: String(msg).replace(/\s+/g, ' ').trim().slice(0, 300) }));
      console.error(msg);
      process.exit(code);
    };
    const title = [...flags._.slice(1), ...['start', 'claim', 'vision-fix'].filter((k) => typeof flags[k] === 'string').map((k) => flags[k])].join(' ');
    if (flags.kind !== undefined) {
      if (flags.kind !== 'outside') refuse(`Unknown --kind "${flags.kind}": the one kind is outside (work done outside the harness, docs/OUTSIDE-WORK.md).`);
      const oc = await (await import('./outside.mjs')).addOutsideCli(flags, title, { addTask });
      if (oc && asJson) console.log(JSON.stringify({ queued: false, reason: `--kind outside refused (exit ${oc}): the reason is on stderr` }));
      process.exit(oc);
    }
    if (!title) {
      refuse('Usage: node harness/task.mjs add "<Task Title>" [--role builder] [--priority P1] [--type bug|chore|study|research|balance|fun|playtest|review|docs] [--size 1-5] [--caused-by T-012] [--phase 1|2|3 --serves pillar:<name>|layer:<id>] [--part sim|renderer|both] [--lane <folder>] [--paths a.js,b.js] [--after T-011] [--track web|engine:<name> [--branch <engine branch>] [--scope "…"] [--visual-check] [--refs a.jpg,b.jpg]] [--prototype | --infra] [--origin dev|agent] [--asked "<the dev\'s words>"] [--mechanic] [--tricks 1-6] [--canary "<why it is impossible>"] [--vision-fix --serves pillar:<name> --why "<what is broken on screen>"] [--done-when "<command: exit 0 = done>" (stored; enforced at landing unless STUDIO_DONE_GATE=off)] [--start --agent <you>]\nOne complete example per task type:\n' + ADD_EXAMPLES.map((x) => `  npm run task -- add ${x}`).join('\n'));
    }
    const unknown = Object.keys(flags).filter((k) => k !== '_' && !ADD_FLAGS.has(k) && !['json', 'help'].includes(k));
    if (unknown.length) {
      const { closestSetting } = await import('./env-reload.mjs');
      const near = (k) => { const c = closestSetting(k, [...ADD_FLAGS]); return c ? ` (did you mean --${c}?)` : ''; };
      refuse(`Not queued. Unknown option${unknown.length > 1 ? 's' : ''} for task add: ${unknown.map((k) => `--${k}${near(k)}`).join(', ')}. Nothing is silently dropped: see npm run task -- add --help.`);
    }
    const doneWhen = typeof flags['done-when'] === 'string' ? flags['done-when'].trim() : '';
    if (flags['done-when'] !== undefined && !doneWhen) refuse('Not queued. --done-when takes a command that exits 0 when the task is done: --done-when "<command>".');
    const addNote = typeof flags.note === 'string' ? flags.note.trim() : '';
    if (flags.note !== undefined && addNote.length < 3) refuse('Not queued. --note takes the first note of the task, 3+ characters: --note "<what the builder should know>".');
    const noteBy = typeof flags.agent === 'string' ? flags.agent : actor();
    const noteNo = addNote ? (await import('./conductor.mjs')).noteRefusal({ by: noteBy }) : '';
    if (noteNo) refuse(`Not queued. --note: ${noteNo}`);
    const type = typeof flags.type === 'string' ? flags.type.toLowerCase() : '';
    if (type && !['bug', 'chore', 'study', 'research', 'balance', 'fun', 'playtest', 'review', 'docs', 'system'].includes(type)) {
      refuse(`Unknown --type "${flags.type}". Use bug, chore, study, research, balance, fun, playtest, review, docs or system.`);
    }
    const prefix = type && !title.toLowerCase().startsWith(type) ? `${type[0].toUpperCase()}${type.slice(1)}: ` : '';
    const size = flags.size !== undefined ? Number(flags.size) : null;
    if (size !== null && !(size >= 1 && size <= 5)) {
      refuse('--size is how hard the task is, 1 (trivial) to 5 (big).');
    }
    const causedBy = typeof flags['caused-by'] === 'string' ? flags['caused-by'] : null;
    if (flags.part !== undefined && !['sim', 'renderer', 'both'].includes(flags.part)) {
      refuse('--part is which part of the game it touches: sim (rules and state), renderer (what is drawn and shown) or both. Renderer work closes with screenshots someone else checked; renderer bugs with a browser regression.');
    }
    const startFor = flags.start || flags.claim ? whoAmI(flags) : null;
    if ((flags.start || flags.claim) && !startFor) {
      refuse('--start needs --agent <unique-name> (or STUDIO_LOCK_OWNER): the task is claimed for that agent as it is queued.');
    }
    // --anchors A1,A2.F1 cites the anchor spec (studio/references/anchors.json, harness/anchors.mjs); an unknown id is refused.
    const anchorIds = (() => {
      if (typeof flags.anchors !== 'string' || !flags.anchors.trim()) return [];
      const v = validateAnchorIds(flags.anchors);
      if (!v.ok) refuse(`--anchors: ${[...v.unknown.map((id) => `no anchor ${id} in studio/references/anchors.json (node harness/anchors.mjs list)`), ...v.problems].join('; ')}. Nothing was queued.`);
      return v.ids;
    })();
    if (!anchorIds.length && (flags.role || 'builder') === 'builder' && !type && readAnchors().length) console.error('note: this studio has an anchor spec (node harness/anchors.mjs list) and this task cites none (--anchors A1,…); its done check records no anchor verdict.');
    if (typeof flags.refs === 'string') {
      const bad = flags.refs.split(',').map((x) => x.trim()).filter((x) => /^[a-z][a-z0-9+.-]*:\/\//i.test(x));
      if (bad.length) refuse(`--refs takes local paths to reference photos the studio provides (a file, or the assets reference folder), not links: ${bad.join(', ')}. The harness never downloads photos; save it under assets/reference/ first.`);
    }
    // --scope is the files a task expects to touch (harness/plan-waves.mjs reads it); --visual-check and --refs are an engine pass's.
    if ((flags['visual-check'] || typeof flags.refs === 'string') && !/^engine:[a-z][a-z0-9-]{1,30}$/.test(String(flags.track || ''))) console.error('note: --visual-check and --refs belong to an engine pass (--track engine:<name>); recorded in the task\'s meta only.');
    // --canary "<why>" marks a task impossible on purpose; only a decider adds one. It is kept in .studio/canaries.json
    // (harness/canary.mjs), never in the task's meta, the brief or NEXT.md.
    const canaryWhy = typeof flags.canary === 'string' ? flags.canary.trim() : '';
    if (flags.canary !== undefined && canaryWhy.length < 10) {
      refuse('--canary takes the reason the task is impossible, 10+ characters: --canary "what contradicts what".');
    }
    if (canaryWhy && !isDecider(typeof flags.agent === 'string' ? flags.agent : actor(), process.env)) {
      refuse('Only the Producer, Director, planner or a person adds a canary task: --agent <name>.');
    }
    // 3.00 (b): a child of a split (--split-of) takes its parent's priority, track and lane unless it sets them.
    // A planner session pinned to a split task files parts of the task it splits; naming the planner's own task means that task.
    const splitOf = (() => {
      const named = typeof flags['split-of'] === 'string' ? flags['split-of'] : null;
      const planned = (id) => readRecentEvents(20000).filter((e) => e.type === 'task.added' && e.task === id).pop()?.meta?.splits || null;
      const parent = named ? planned(named) || named : plannerSplits();
      return parent && splitChild(parent) ? parent : named;
    })();
    const inherit = splitOf ? splitChild(splitOf, [title, flags.why].filter((x) => typeof x === 'string').join(' ')) : null;
    if (inherit) {
      const took = [];
      if (!flags.priority) { flags.priority = inherit.priority; took.push(`priority ${inherit.priority}`); }
      if (typeof flags.track !== 'string' && inherit.track) { flags.track = inherit.track; took.push(`track ${inherit.track}`); }
      if (typeof flags.scope !== 'string' && inherit.scope) flags.scope = inherit.scope;
      if (typeof flags.lane !== 'string' && typeof flags.paths !== 'string' && inherit.lane) { flags.lane = inherit.lane; took.push(`lane ${inherit.lane}`); }
      if (took.length) console.log(`A part of ${splitOf}: it takes its ${took.join(', ')}.`);
    }
    // An engine-porter task with no --track gets the studio's only engine (else refused with the list).
    const roleFlag = flags.role || 'builder'; const tuned = (await import('./task-tune.mjs')).tuneMeta(flags);
    if (roleFlag === 'engine-porter' && typeof flags.track !== 'string') {
      const dt = defaultEngineTrack(mainRoot());
      if (dt.error) refuse(`Not queued. ${dt.error}.`);
      if (dt.track) flags.track = dt.track;
      if (dt.track) console.log(`--track not given: an engine-porter task goes on ${dt.track}, the studio's only engine.`);
    }
    // In a native-engine studio (harness/native.mjs) a builder's change goes on the engine track unless it says
    // otherwise (--track web, a lane, paths or a non-change type). A rules bug in web code is a web task.
    const guessed = roleFlag === 'builder' && typeof flags.track !== 'string' ? trackGuess(addText(title, flags), mainRoot()) : null;
    if (guessed) { flags.track = guessed.track; console.log(guessed.line); }
    if (roleFlag === 'builder' && typeof flags.track !== 'string' && !NON_CHANGE_TYPES.has(String(flags.type || '').toLowerCase())) {
      const wc = webCodeNamed([title, flags.scope, flags.paths, flags.lane].filter((x) => typeof x === 'string').join(' '), mainRoot());
      if (wc.web) { flags.track = 'web'; console.log(`--track not given: this task names web code (${wc.why}): web track; --track engine:${nativeEngine(mainRoot())} to override.`); }
    }
    if (roleFlag === 'builder' && typeof flags.track !== 'string' && typeof flags.lane !== 'string' && typeof flags.paths !== 'string' && !NON_CHANGE_TYPES.has(String(flags.type || '').toLowerCase()) && !/^(plan|document|write up|review|research|study)\b/i.test(title)) {
      const ne = nativeEngine(mainRoot());
      if (ne) { flags.track = `engine:${ne}`; console.log(`--track not given: this studio is native ${ne}, so a builder task goes on engine:${ne} (web rules still being moved: --track web).`); }
    }
    // 3.00 (b): an engine task's lane is guessed in the engine repository's tree, never from the web game's paths.
    const addEngine = typeof flags.track === 'string' ? readTrack(flags.track).engine : null;
    if (['builder', 'engine-porter'].includes(roleFlag) && typeof flags.lane !== 'string' && typeof flags.paths !== 'string' && !(typeof flags.scope === 'string' && scopePaths(flags.scope).length)) {
      const text = [title, flags.description, flags.desc, flags.why].filter((x) => typeof x === 'string').join(' ');
      const eng = addEngine ? engineLaneFromText(text, addEngine, { root: mainRoot() }) : null;
      const inf = eng || (roleFlag === 'builder' ? inferLaneFromText(text, mainRoot()) : null);
      if (inf?.lane) { flags.lane = inf.lane; console.log(`--lane not given: inferred ${inf.lane} from ${inf.from.join(', ')} named in the title${eng ? ` (in the ${addEngine} repository)` : ''} (change it: task lane <ID> <folder>).`); }
      else if (eng) console.log(`--lane not given and none guessed: ${eng.why}. Set one: npm run task -- lane <ID> <folder> --by <you>.`);
    }
    for (const k of ['lane', 'paths']) {
      if (typeof flags[k] !== 'string') continue;
      const c = checkedLane(flags[k], addEngine);
      flags[k] = c.lane;
      for (const n of c.notes) console.error(`note: --${k}: ${n}`);
    }
    // 2.85 (f): --vision-fix: a pillar or a "never" line is visibly broken in a build (not polish). It needs --serves
    // pillar:<name> and --why naming what is broken on screen; only the Director, the Producer, a playtester or the
    // overseer sets it (harness/vision-fix.mjs). It starts first for its role and rides the front of the next train.
    if (flags['vision-fix'] !== undefined) {
      const vAgent = typeof flags.agent === 'string' ? flags.agent : actor();
      const may = await mayFileVisionFix({ agent: vAgent, env: process.env, root: mainRoot() });
      if (!may.ok) refuse(`Not queued. --vision-fix refused: ${may.why}.`);
      if (!/^pillar:\s*\S/i.test(String(flags.serves || ''))) refuse('Not queued. --vision-fix needs --serves pillar:<name>: the pillar that is broken.');
      if (typeof flags.why !== 'string' || flags.why.trim().length < 10) refuse('Not queued. --vision-fix needs --why "<what is broken on screen>" (10+ characters).');
    }
    if (tuned.error) refuse(`Not queued. ${tuned.error}.`); // 3.51 (e): --effort, --model
    if (typeof flags.after === 'string') {
      const bad = unknownAfter(flags.after.split(/[,\s]+/).filter(Boolean));
      if (bad) refuse(`Not queued. ${bad}`);
    }
    // 2.98 (c): --checklist-file <file>: the task's checklist, one item a line (read before anything is queued).
    let listItems = [];
    if (flags['checklist-file'] !== undefined) {
      try { listItems = readItemsFile(String(flags['checklist-file'])); } catch (err) { refuse(`Not queued. --checklist-file: ${err.code === 'ENOENT' ? 'no such file' : err.message} (${flags['checklist-file']}).`); }
      if (!listItems.length) refuse(`Not queued. --checklist-file ${flags['checklist-file']} has no items (one a line).`);
    }
    const created = addTask({
      title: `${prefix}${title}`,
      role: roleFlag,
      priority: flags.priority || 'P1',
      agent: typeof flags.agent === 'string' ? flags.agent : actor(),
      ...(startFor ? { startFor, model: typeof flags.model === 'string' ? flags.model : null } : {}),
      meta: {
        ...(size ? { size } : {}),
        ...(flags.tricks !== undefined ? { tricks: Math.max(1, Math.min(6, Math.round(Number(flags.tricks)) || 3)) } : {}),
        ...(causedBy ? { causedBy } : {}),
        ...(flags.phase !== undefined ? { phase: Number(flags.phase) } : {}),
        ...(typeof flags.serves === 'string' ? { serves: flags.serves } : {}),
        ...(typeof flags.part === 'string' ? { part: flags.part } : {}),
        requireLane: true,
        ...(typeof flags.lane === 'string' && ['all', '.', './'].includes(flags.lane.trim()) ? { wholeGame: true } : typeof flags.lane === 'string' ? { lane: flags.lane.replace(/\/+$/, '') } : {}),
        ...(typeof flags.paths === 'string' && laneList(flags.paths).length ? { paths: laneEntries(flags.paths) } : typeof flags.scope === 'string' && typeof flags.lane !== 'string' && scopePaths(flags.scope).length ? { paths: scopePaths(flags.scope) } : {}),
        ...(typeof flags.wide === 'string' && (typeof flags.lane === 'string' || typeof flags.paths === 'string') ? { laneWide: { lane: laneList(typeof flags.paths === 'string' && laneList(flags.paths).length ? flags.paths : flags.lane).join(','), why: flags.wide, by: typeof flags.by === 'string' ? flags.by : actor(), ...(process.env.STUDIO_ROLE ? { inSession: true } : {}) } } : {}),
        ...(typeof flags.track === 'string' ? { track: (() => { const rt = readTrack(flags.track); if (rt.normalized) { console.log(`--track ${flags.track} is read as ${rt.track} (the engine it names).`); return rt.track; } return flags.track; })() } : {}),
        ...(typeof flags.branch === 'string' ? { branch: flags.branch } : {}),
        ...(typeof flags.scope === 'string' ? { scope: flags.scope.slice(0, 600) } : {}),
        ...(flags['visual-check'] ? { visualCheck: true } : {}),
        ...(typeof flags.refs === 'string' && flags.refs.trim() ? { refs: flags.refs.split(',').map((x) => x.trim()).filter(Boolean) } : {}),
        ...(anchorIds.length ? { anchors: anchorIds } : {}),
        ...(typeof flags.after === 'string' ? { after: flags.after.split(/[,\s]+/).filter((x) => /^[A-Z]+-\d+$/.test(x)) } : {}),
        ...(flags.prototype ? { prototype: true } : {}),
        ...(flags.infra ? { infra: true } : {}),
        ...(typeof flags['not-layer'] === 'string' ? { notLayer: flags['not-layer'] } : {}),
        ...(typeof flags.origin === 'string' ? { origin: flags.origin } : {}),
        ...(typeof flags.asked === 'string' ? { asked: flags.asked } : {}),
        ...(flags.mechanic ? { mechanic: true } : {}),
        ...(type ? { type } : {}),
        ...(typeof flags.why === 'string' ? { why: flags.why } : {}), ...tuned.meta,
        ...(splitOf ? { splitOf } : {}),
        ...(flags['vision-fix'] !== undefined ? { visionFix: true, visionWhy: String(flags.why).trim().slice(0, 300) } : {}),
      },
    });
    if (created.proposed) { console.log(`Proposed ${created.id} (not on the live queue yet): ${created.message}`); process.exit(0); }
    if (created.error) refuse(`Not queued. ${created.message}`);
    if (listItems.length && created.id && !created.duplicate) console.error(changeChecklist(created.id, 'add', listItems, { by: typeof flags.agent === 'string' ? flags.agent : actor() }).message);
    if (addNote && created.id && !created.duplicate) {
      const nr = (await import('./conductor.mjs')).addConductorNote(created.id, addNote, { by: noteBy });
      console.error(nr.ok ? `note: first note kept on ${created.id} (shown in its brief).` : `note: --note not kept: ${nr.why}`);
    }
    // 3.40 (q): the task's done-condition (a command; exit 0 = it holds), kept in its hold; enforced unless STUDIO_DONE_GATE=off.
    if (doneWhen && created.id && !created.duplicate) setHold(created.id, { doneWhen: { cmd: doneWhen, by: noteBy, at: new Date().toISOString() } }, { by: noteBy, msg: `${noteBy}: ${created.id} is done when this holds on the landed tree: ${doneWhen}`.slice(0, 400) });
    if (canaryWhy && created.id && !created.duplicate) recordCanary(created.id, canaryWhy, typeof flags.agent === 'string' ? flags.agent : actor());
    for (const w of created.warnings || []) console.error(`note: ${w}`);
    if (startFor && created.started) console.error(`Started ${created.id} for ${startFor}${created.brief ? `. Your brief: ${created.brief}` : ''}`);
    if (startFor && created.started === false) console.error(`note: queued but not started for ${startFor}: ${created.startError}`);
    if (created.split) console.error(`note: size ${size} is over the builder cap of ${SIZE_CAP}; ${created.split} (planner) splits it first.`);
    if (created.tricks) console.error(`note: pre-approved cheat sheet tricks: ${created.tricks.join(', ')}`);
    console.log(JSON.stringify(created, null, 2));
    process.exit(0);
  }

  console.log('Usage: node harness/task.mjs [next | list | start <ID> [--model m] | pause <ID> --note "..." | impossible <ID> --why "..." | duplicate <ID> --of <T-x> --by <name> | done <ID> [--train] [--final] | add "<Title>" [--after T-x] [--effort low|medium|high] [--model <id>] [--checklist-file <file>] | checklist <ID> add|done|skip|list "<item>" | split <ID> --every <n> --by <name> | park|unpark|unblock <ID> | block <ID> --until <T-ID|time> | lane <ID> <folder|a.js,b.js|none> | track <ID> engine:<name>|web | set <ID> [--effort low|medium|high] [--model <id>] | after <ID> <T-x>|--remove|--set|--clear | holds | note <ID> "<ruling>" --by <name> | yes <ID> --by <dev> | drop <ID> --why "…" | reorder <ID> --to top|bottom|<n> | --before <ID>]');
}

/**
 * A verify record that passes the reuse rules counts only when run-gates wrote it: its run log
 * (.studio/gates/runs/<id>.json) matches it and it didn't run beside untracked or ignored inputs (harness/gate-trust.mjs).
 */
function reuseTrusted(rec, judged) {
  const t = recordTrust(rec, [path.join(REPO_ROOT, '.studio')]);
  return t.ok ? judged : { ok: false, why: t.why };
}
