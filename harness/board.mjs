/**
 * harness/board.mjs — the task board: studio/NEXT.md (open work) and studio/DONE.md (finished). Reading and writing the two
 * files, and every way a task moves: added, claimed, handed back, dropped, reopened, closed. Each move is made under the board
 * lock and leaves one event. The commands are in harness/task.mjs; what "finished" means is in harness/task-done.mjs.
 */
import fs from 'node:fs';
import path from 'node:path';
import { actor, emitEvent, readRecentEvents, REPO_ROOT, STUDIO_STATE_DIR, boardRoot } from './event.mjs';
import { LAYERS, crossedLayersIn, readBible } from './bible.mjs';
import { TASK_LINE_RE } from './board-line.mjs';
import { taskType } from './done-check.mjs';
import { engineTask, setEngineTask } from './engine-tracks.mjs';
import { writeBrief } from './brief.mjs';
import { readJson, withFileLock, writeAtomic, writeJson } from './fsafe.mjs';
import { claim, listLocks, release, status as lockStatus } from './lock.mjs';
import { overBudget, stopIfOverBudget } from './task-budget.mjs';
import { holdReason, laneOf, lanesClash, readHolds, setHold, isDecider } from './task-hold.mjs';
import { pinRefusal } from './task-pin.mjs';
import { trackOf } from './train-queue.mjs';
import { inLaneCopy, mainRoot } from './main-root.mjs';
import { withLandLock, carryTaskBranch, catchUp } from './worktree.mjs';
import { recordAlive } from './proc-identity.mjs';
import { readTextOrNull as read, stdoutOf as out, git } from './helpers.mjs';

export const NEXT_FILE = path.join(boardRoot(), 'studio', 'NEXT.md');
// Finished tasks live in studio/DONE.md, so NEXT.md (read by every agent) holds only open work.
export const DONE_FILE = path.join(boardRoot(), 'studio', 'DONE.md');

// The harness's line plus hand drifts (ASCII "-" or "--" for the dash, a role without backticks, "[X]", a "*" bullet,
// a lower-case priority) read as the same task and are put back in shape on the next write. Anything else that isn't the
// harness's own heading or note is kept (see UNREADABLE below). The pattern lives in harness/board-line.mjs.
/** The section kept lines go under, at the end of NEXT.md or DONE.md. */
export const UNREADABLE_HEADING = '## UNREADABLE (kept by the harness: fix the format)';
const UNREADABLE_NOTE =
  '_The harness couldn\'t read these lines as tasks, so it keeps them here instead of dropping them. Rewrite each like a task line ("- [ ] **T-123** [P1] (`builder`) — Title"; it then counts as waiting work), or delete it._';
const MOVES_FILE = path.join(STUDIO_STATE_DIR, 'board-move.json');

/**
 * Both files read as one board: { inProgress, backlog, done }. Not enumerable: readIds, unreadable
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
  for (const t of doneFile.done) if (!seen.has(t.id)) (tasks.done.push(t), seen.add(t.id));
  const both = [...new Set([...tasks.inProgress, ...tasks.backlog].map((t) => t.id).filter((id) => seen.has(id)))];
  if (both.length) {
    const moves = readMoves();
    for (const id of both) {
      if (moves[id] === 'open') tasks.done = tasks.done.filter((t) => t.id !== id);
      else for (const sec of ['inProgress', 'backlog']) tasks[sec] = tasks[sec].filter((t) => t.id !== id);
    }
  }
  Object.defineProperty(tasks, 'readIds', {
    value: new Set([...tasks.inProgress, ...tasks.backlog, ...tasks.done].map((t) => t.id)),
    enumerable: false,
  });
  Object.defineProperty(tasks, 'unreadable', { value: { next: next.unreadable, done: doneFile.unreadable }, enumerable: false });
  Object.defineProperty(tasks, 'duplicates', { value: both, enumerable: false });
  return tasks;
}

/** One consistent snapshot of both files: NEXT.md is read again after DONE.md, and the pair once more if it changed meanwhile. */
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
  return withFileLock('board', fn, { dir: path.join(STUDIO_STATE_DIR, 'locks'), timeoutMs: 15000, what: 'The board (studio/NEXT.md)' });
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
        for (const t of disk[sec])
          if (!mine.has(t.id) && !tasks.readIds.has(t.id)) {
            tasks[sec].push(t);
            mine.add(t.id);
          }
      }
    }
    const moves = disk.duplicates.length ? readMoves() : {};
    const settled = disk.duplicates.filter((id) => !moves[id] && tasks.done.some((t) => t.id === id));
    writeNextQueueRaw(tasks, disk.unreadable);
    if (settled.length) {
      console.warn(
        `[board] ${settled.join(', ')} ${settled.length === 1 ? 'was' : 'were'} in both studio/NEXT.md and studio/DONE.md; kept as done (to reopen: npm run task -- reopen <ID> --reason "...")`,
      );
      try {
        emitEvent({
          type: 'board.settled',
          agent: actor(),
          status: 'warn',
          msg: `${settled.join(', ')}: in both studio/NEXT.md and studio/DONE.md with no record of a move; kept as done`,
        });
      } catch {
        /* the warning above stands */
      }
    }
  });
}

function renderNext(tasks, kept) {
  return [
    '# Studio Task Queue (`studio/NEXT.md`)',
    '',
    '> Managed by `node harness/task.mjs`. One line per task.',
    '',
    '## IN_PROGRESS',
    ...(tasks.inProgress.length
      ? tasks.inProgress.map((t) => formatTaskLine(t, '>'))
      : ['_No task currently in progress. Run `node harness/task.mjs next`._']),
    '',
    '## BACKLOG',
    ...(tasks.backlog.length ? tasks.backlog.map((t) => formatTaskLine(t, ' ')) : ['_Backlog is empty._']),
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
    "> Managed by `node harness/task.mjs`. Newest first. Open work is in `studio/NEXT.md`; agents don't need to read this file.",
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
  const put = (file, text) => writeAtomic(file, text);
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
  if (moving || fs.existsSync(MOVES_FILE))
    try {
      fs.rmSync(MOVES_FILE, { force: true });
    } catch {
      /* stale notes only matter for a task in both files */
    }
  const fresh = [
    ...kept.next.filter((u) => u.fresh).map((u) => ['studio/NEXT.md', u.line]),
    ...kept.done.filter((u) => u.fresh).map((u) => ['studio/DONE.md', u.line]),
  ];
  if (fresh.length) {
    const list = fresh.map(([f, l]) => `${f}: ${l.length > 120 ? `${l.slice(0, 117)}...` : l}`);
    console.warn(
      `[board] ${fresh.length} line${fresh.length === 1 ? '' : 's'} on the board ${fresh.length === 1 ? "isn't a task" : "aren't tasks"} the harness can read; kept under "${UNREADABLE_HEADING}" at the end of the file:\n${list.map((l) => `  ${l}`).join('\n')}`,
    );
    try {
      emitEvent({
        type: 'board.unreadable',
        agent: actor(),
        to: 'producer',
        status: 'warn',
        target: fresh[0][0],
        msg: `Kept ${fresh.length} board line(s) the harness can't read under "## UNREADABLE" (fix their format): ${list.join(' | ')}`.slice(
          0,
          600,
        ),
      });
    } catch {
      /* the warning above stands */
    }
  }
}

/**
 * studio/CURRENT_TASK.md is imported into every Claude Code session's context by CLAUDE.md, ahead of the launch prompt,
 * so rewriting it from launched sessions made each prompt differ (a prompt-cache miss). It is one agent's checkpoint,
 * so a launched session (STUDIO_ROLE set by the launcher) leaves it alone.
 */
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
  } catch {
    /* torn or empty */
  }
  return {
    by: 'unknown',
    reason: 'the stop file .studio/STOP.json is there but unreadable (half-written?), so the studio counts as stopped',
    at: null,
    unreadable: true,
  };
}
export function setStop(by = 'owner', reason = '') {
  const s = { by, reason: String(reason || '').slice(0, 300), at: new Date().toISOString() };
  writeJson(STOP_FILE, s);
  emitEvent({
    type: 'studio.stopped',
    agent: by,
    to: 'producer',
    status: 'blocked',
    msg: `Studio stopped by ${by}${s.reason ? `: ${s.reason}` : ''}. No new tasks start until it resumes.`,
  });
  return s;
}
export function clearStop(by = 'owner') {
  const was = readStop();
  fs.rmSync(STOP_FILE, { force: true });
  if (was) emitEvent({ type: 'studio.resumed', agent: by, to: 'producer', msg: `Studio resumed by ${by}` });
  return was;
}

// ---- picking ----------------------------------------------------------------------------------------------------------

const PRI = { P0: 0, P1: 1, P2: 2, P3: 3 };
const HANDBACKS_MAX = 3; // failed hand-backs of one task before it waits for the Producer
const HANDBACK_CHARS = 2400;
export const PRODUCER_NAME = () => process.env.STUDIO_LOCK_OWNER || 'producer';

/** Why this task can't be started now, or '': a hold, a task it waits for, its budget. */
export const startRefusal = (id, { q = parseNextQueue(), role = null, now = Date.now() } = {}) => {
  const held = holdReason(id, q, now, undefined, role);
  if (held && !q.inProgress.some((t) => t.id === id)) return held;
  const b = overBudget(id);
  return b.over ? b.why : laneBusy(id, q);
};
/** Another task at work in the same folders (on the same track): the two would conflict when they land. '' when there is none. */
function laneBusy(id, q) {
  const lane = laneOf(id);
  const track = engineTask(id)?.engine || '';
  if (!lane) return '';
  const other = q.inProgress.find(
    (t) =>
      t.id !== id && laneOf(t.id) && (engineTask(t.id)?.engine || '') === track && !waitsForTrain(t.id) && lanesClash(lane, laneOf(t.id)),
  );
  return other ? `${other.id} is at work in ${laneOf(other.id)}: this one waits until it is finished or handed back` : '';
}

/** What this agent holds, else the most urgent waiting task for its role that it could start. */
export function nextFor({ role = null, agent = null } = {}, q = parseNextQueue()) {
  const held = agent ? q.inProgress.find((t) => lockStatus(`task:${t.id}`).lock?.owner === agent) : null;
  if (held) return { task: held, held: true };
  const open = q.backlog.filter((t) => (!role || !t.role || t.role === role) && !lockStatus(`task:${t.id}`).locked);
  const sorted = open.map((t, i) => [t, i]).sort((a, b) => (PRI[a[0].priority] ?? 9) - (PRI[b[0].priority] ?? 9) || a[1] - b[1]);
  return { task: sorted.find(([t]) => !startRefusal(t.id, { q, role }))?.[0] || null, held: false };
}
/** A task in progress whose lane waits for, or rides in, a train: nobody holds it and nobody should take it. */
export const waitsForTrain = (id) => Boolean(trackOf(mainRoot(), id));

export const addedMeta = (id, events = readRecentEvents(50000)) =>
  events.findLast((e) => e.type === 'task.added' && e.task === id)?.meta || {};

/** Who is acting: --agent, else the lane copy's own name, else STUDIO_LOCK_OWNER. */
export function whoAmI(flags = {}, root = REPO_ROOT, env = process.env) {
  const lane = String(root)
    .replace(/\\/g, '/')
    .match(/\/\.lanes\/([^/]+)$/)?.[1];
  return (typeof flags.agent === 'string' && flags.agent) || lane || env.STUDIO_LOCK_OWNER || null;
}

// ---- moving -----------------------------------------------------------------------------------------------------------

const refuse = (error, message, more = {}) => ({ error, message, ...more });

/** Claim a task and start on it. dryRun asks everything and changes nothing. The task, null (not on the board) or { error, message }. */
export function startTask(id, agent = null, { model = null, force = false, dryRun = false } = {}) {
  if (!agent) return refuse('owner-required', 'Pass --agent <unique-name> so the claim has an owner.');
  const pin = pinRefusal(id, { action: 'start' });
  if (pin) return refuse('pinned', pin);
  const stop = readStop();
  if (stop)
    return refuse(
      'stopped',
      `The studio is stopped (by ${stop.by}${stop.reason ? `: ${stop.reason}` : ''}). Finish or hand back what you hold and end.`,
    );
  const q0 = parseNextQueue();
  const t0 = [...q0.inProgress, ...q0.backlog].find((t) => t.id === id);
  if (!t0) return null;
  const cur = lockStatus(`task:${id}`).lock;
  if (cur && cur.owner !== agent)
    return refuse('locked', `${id} is claimed by ${cur.owner}. Pick another: npm run task -- next`, { lock: cur });
  if (!force) {
    if (!cur && waitsForTrain(id))
      return refuse('queued', `${id} can't start: its lane waits for the merge train (npm run task -- train status).`);
    const why = startRefusal(id, { q: q0, role: process.env.STUDIO_ROLE || null });
    if (why) {
      if (!dryRun) stopIfOverBudget(id);
      return refuse('held', `${id} can't start: ${why}`);
    }
  }
  if (dryRun) return { ...t0, dryRun: true, owner: agent };
  const c = claim(`task:${id}`, agent);
  if (!c.ok) return refuse('locked', c.message || `${id} is claimed by ${c.lock?.owner || 'another agent'}.`, { lock: c.lock || null });
  let target = null;
  try {
    withBoard(() => {
      const q = parseNextQueue();
      target = q.inProgress.find((t) => t.id === id) || null;
      if (target) return;
      const i = q.backlog.findIndex((t) => t.id === id);
      if (i < 0) return;
      [target] = q.backlog.splice(i, 1);
      target.status = 'in_progress';
      q.inProgress.unshift(target);
      writeNextQueue(q);
    });
  } catch (e) {
    if (!c.reused) release(`task:${id}`, agent);
    return refuse('board', `${id} wasn't started: the board could not be written (${e.message}). Try again.`);
  }
  if (!target) {
    release(`task:${id}`, agent);
    return null;
  }
  let carried = null;
  if (inLaneCopy()) {
    catchUp();
    carried = carryTaskBranch(id);
  }
  const handoff = readTaskHandoff(id);
  const head = out(git(REPO_ROOT, 'rev-parse', 'HEAD')) || null;
  emitEvent({
    type: 'task.start',
    agent,
    model,
    task: id,
    status: 'editing',
    msg: `${handoff ? 'Picked up' : 'Started'} ${id}: ${target.title}`,
    meta: { head },
  });
  const brief = writeBrief(target, agent).file || null;
  return { ...target, owner: agent, ...(brief ? { brief } : {}), ...(handoff ? { handoff } : {}), ...(carried ? { carried } : {}) };
}

/** Is this claim's owner a launched session that still runs? An owner with no session record (an agent run by hand) counts as running. */
function holderRunning(owner) {
  const s = readJson(path.join(STUDIO_STATE_DIR, 'agents', `${owner}.json`), null);
  return !s || (s.status === 'running' && recordAlive(s));
}

function writeNote(target, who, note) {
  fs.mkdirSync(HANDOFF_DIR, { recursive: true });
  const file = handoffFile(target.id);
  const head = fs.existsSync(file)
    ? ''
    : `# Handoff notes for ${target.id}: ${target.title}\n\nNewest last. Read these before you pick the task up.\n`;
  const text = String(note || 'No note left.').trim();
  const short = text.length > HANDBACK_CHARS ? `${text.slice(0, HANDBACK_CHARS)}\n(cut)` : text;
  fs.appendFileSync(file, `${head}\n## ${new Date().toISOString()} · ${who}\n${short}\n`);
  return path.relative(REPO_ROOT, file);
}
export const addNote = (id, who, note) => {
  const q = parseNextQueue();
  const t = [...q.inProgress, ...q.backlog, ...q.done].find((x) => x.id === id);
  return t ? writeNote(t, who, note) : null;
};

/**
 * Hand a task back: its claim is freed and the note tells the next agent where things stand. failed: the work was judged and
 * refused; the third time it waits for the Producer. A "blocked by T-012" in the note becomes a hold on it.
 */
export function pauseTask(
  id,
  agent = null,
  note = '',
  { force = false, fixedCause = null, handBackCause = null, failed = Boolean(handBackCause) } = {},
) {
  const lock = lockStatus(`task:${id}`).lock;
  if (lock && lock.owner !== agent && !force && holderRunning(lock.owner)) {
    return refuse(
      'locked',
      `${id} is claimed by ${lock.owner}, which is still running. Only that owner hands it back (or: npm run agent -- stop ${lock.owner}).`,
    );
  }
  let q = null;
  let target = null;
  withBoard(() => {
    q = parseNextQueue();
    const i = q.inProgress.findIndex((t) => t.id === id);
    if (i < 0) return;
    [target] = q.inProgress.splice(i, 1);
    target.status = 'backlog';
    q.backlog.unshift(target);
    writeNextQueue(q);
    if (lock) release(`task:${id}`, lock.owner);
  });
  if (!target) return null;
  const who = agent || lock?.owner || 'unknown';
  const mine = listLocks().filter((l) => l.owner === who);
  if (!mine.some((l) => l.key.startsWith('task:'))) for (const l of mine) release(l.key, who);
  const handoffFile1 = writeNote(target, who, note);
  emitEvent({
    type: 'task.paused',
    agent: who,
    task: id,
    status: 'paused',
    msg: `Handed back ${id}: ${note || 'no note'}`.slice(0, 1200),
    meta: { failed, ...(fixedCause ? { cause: fixedCause } : {}), ...(handBackCause ? { handBackCause } : {}) },
  });
  const named = [...String(note).matchAll(/\b(?:blocked (?:by|on)|waits? (?:for|on))\s+((?:T-\d+(?:\s*(?:,|and)\s*)?)+)/gi)].flatMap((m) =>
    m[1].match(/T-\d+/g),
  );
  const waitsFor = [...new Set(named)].filter((d) => d !== id && [...q.inProgress, ...q.backlog].some((t) => t.id === d));
  if (waitsFor.length)
    setHold(
      id,
      { after: [...new Set([...(readHolds()[id]?.after || []), ...waitsFor])] },
      { by: who, msg: `${id} waits for ${waitsFor.join(', ')}` },
    );
  const evs = failed ? readRecentEvents(20000) : [];
  const since = Math.max(
    0,
    ...evs.filter((e) => e.task === id && ['task.reopened', 'task.unparked'].includes(e.type)).map((e) => Date.parse(e.ts)),
  );
  const fails = evs.filter((e) => e.type === 'task.paused' && e.task === id && e.meta?.failed && Date.parse(e.ts) > since).length;
  const parked = fails >= HANDBACKS_MAX ? `handed back ${fails} times for work that did not pass` : '';
  if (parked)
    setHold(
      id,
      { parked: { by: 'harness', why: parked, at: new Date().toISOString() } },
      { by: 'harness', msg: `${id} waits for the Producer: ${parked}. Split it, change it or npm run task -- unpark ${id} --by <name>` },
    );
  return { ...target, handoffFile: handoffFile1, waitsFor, ...(parked ? { parked } : {}) };
}

/** A finished task that wasn't: back on top of the queue. */
export function reopenTask(id, reason = '', agent = PRODUCER_NAME()) {
  let target = null;
  withBoard(() => {
    const q = parseNextQueue();
    const i = q.done.findIndex((t) => t.id === id);
    if (i < 0) return;
    [target] = q.done.splice(i, 1);
    target.title = target.title.replace(/\s*_\(✓ .*\)_$/, '');
    target.status = 'backlog';
    q.backlog.unshift(target);
    writeNextQueue(q);
  });
  if (!target) return null;
  const left = lockStatus(`task:${id}`).lock;
  if (left) release(`task:${id}`, left.owner);
  writeNote(target, `${agent} (reopened)`, reason);
  emitEvent({ type: 'task.reopened', agent, task: id, status: 'reopened', msg: `Reopened ${id}: ${reason || 'no reason given'}` });
  return target;
}

/** Move an open task to done. The task, or null. */
export function moveToDone(id, note = '') {
  let target = null;
  withBoard(() => {
    const q = parseNextQueue();
    target = [...q.inProgress, ...q.backlog].find((t) => t.id === id) || null;
    if (!target) return;
    for (const k of ['inProgress', 'backlog', 'done']) q[k] = q[k].filter((t) => t.id !== id);
    target.status = 'done';
    if (note) target.title = `${target.title} _(✓ ${String(note).replace(/\s+/g, ' ').slice(0, 300)})_`;
    q.done.unshift(target);
    writeNextQueue(q);
  });
  return target;
}

/** Take a waiting task off the queue, or put it before another. */
export function dropTask(id, { by = PRODUCER_NAME(), why = '' } = {}) {
  if (!String(why).trim()) return { ok: false, message: 'Say why it is dropped: --why "…" (kept in its notes and the event log).' };
  let t = null;
  withBoard(() => {
    const q = parseNextQueue();
    const i = q.backlog.findIndex((x) => x.id === id);
    if (i < 0) return;
    [t] = q.backlog.splice(i, 1);
    writeNextQueue(q);
  });
  if (!t)
    return { ok: false, message: `${id} is not waiting in the queue (hand work in progress back first: npm run task -- pause ${id}).` };
  writeNote(t, by, `Dropped: ${why}`);
  emitEvent({ type: 'task.dropped', agent: by, task: id, status: 'dropped', msg: `Dropped ${id}: ${why}`, meta: { why } });
  return { ok: true, message: `${id} is off the queue.` };
}
export function reorderTask(id, { before = null, priority = null, by = PRODUCER_NAME() } = {}) {
  let ok = false;
  withBoard(() => {
    const q = parseNextQueue();
    const i = q.backlog.findIndex((t) => t.id === id);
    const j = before ? q.backlog.findIndex((t) => t.id === before) : 0;
    if (i < 0 || j < 0) return;
    const [t] = q.backlog.splice(i, 1);
    if (priority) t.priority = priority.toUpperCase();
    q.backlog.splice(before ? q.backlog.findIndex((x) => x.id === before) : 0, 0, t);
    writeNextQueue(q);
    ok = true;
  });
  if (ok)
    emitEvent({
      type: 'task.reordered',
      agent: by,
      task: id,
      msg: `${id} moved ${before ? `before ${before}` : 'to the top'}${priority ? ` as ${priority}` : ''}`,
    });
  return ok;
}

// ---- adding -----------------------------------------------------------------------------------------------------------

/**
 * The Game Bible's rules for a new build task: no Bible, everything goes. With one it waits for a person's signature (a
 * prototype excepted), names its phase and what it serves, and touches no crossed-out layer. '' or why it is refused.
 */
export function bibleRefusal({ title, role = 'builder', meta = {} }) {
  const b = readBible();
  if (!b || !['change', 'system'].includes(taskType({ title, role })) || meta.prototype || meta.infra || /^prototype\b/i.test(title))
    return '';
  const crossed = crossedLayersIn(title, b);
  if (crossed.length)
    return `"${title}" touches a crossed-out layer: ${crossed.map((l) => `${l.label} (the word "${l.word}")`).join(', ')} (studio/bible/NOT-DOING.md). Reword it, or ask the Director to bring the layer back.`;
  if (b.signed && b.amended)
    return `The Game Bible changed after ${b.signed.by} signed it (${b.amended.changes.map((c) => c.field).join(', ')}): build tasks wait until it is signed again (npm run bible -- sign --by <name>).`;
  if (!b.signed)
    return 'The Game Bible is not signed yet, so build tasks wait. Allowed now: studies, storyboards, docs and "Prototype: …" tasks. A person signs: npm run bible -- sign --by <name>.';
  const phase = Number(meta.phase);
  const open = b.phase?.open || 1;
  const [, kind, name = ''] = /^(pillar|layer):\s*(.+)$/i.exec(String(meta.serves || '')) || [];
  const serves = /^pillar$/i.test(kind)
    ? (b.pillars || []).some((p) => p.name.toLowerCase().startsWith(name.trim().toLowerCase()))
    : b.layers?.[name.trim()]?.answer === 'yes';
  const kept = [
    ...(b.pillars || []).map((p) => `pillar:${p.name}`),
    ...LAYERS.filter((l) => b.layers?.[l.id]?.answer === 'yes').map((l) => `layer:${l.id}`),
  ];
  const missing = [
    ...([1, 2, 3].includes(phase) ? [] : ['--phase 1 (early) | 2 (mid) | 3 (endgame)']),
    ...(serves ? [] : [`--serves ${kept.slice(0, 6).join(' | ') || 'pillar:<name>'}`]),
  ];
  if (missing.length) return `A build task says what it is for. Missing: ${missing.join('; ')}.`;
  return phase > open ? `Phase ${phase} isn't open yet (open: ${open}). Finish and prove the earlier phase first.` : '';
}

/** One past the highest id ever issued, on the board, in the log and in the counter: an id is never used twice. */
function newId() {
  const num = (id) => Number(/^T-(\d+)$/.exec(String(id || ''))?.[1] || 0);
  const counter = path.join(mainRoot(), '.studio', 'task-counter');
  return withLandLock(
    mainRoot(),
    () => {
      const q = parseNextQueue();
      const seen = [...q.inProgress, ...q.backlog, ...q.done]
        .map((t) => t.id)
        .concat(
          readRecentEvents(0)
            .filter((e) => e.type === 'task.added')
            .map((e) => e.task),
        );
      const last = fs.existsSync(counter) ? Number(fs.readFileSync(counter, 'utf8')) || 0 : 0;
      const next = Math.max(last, ...seen.map(num)) + 1;
      writeAtomic(counter, `${next}\n`, { fsync: false });
      return `T-${String(next).padStart(3, '0')}`;
    },
    { name: 'task-id', waitMs: 10000 },
  );
}

/**
 * Queue a task. meta: { lane, track, branch, phase, serves, after: [ids], why, ... } kept on its task.added event. An agent that
 * is no planner proposes: its task waits for a planner's or person's yes. The task, or { error, message }.
 */
export function addTask({ title, role = 'builder', priority = 'P1', agent = PRODUCER_NAME(), meta = {} }) {
  const norm = (x) =>
    String(x || '')
      .trim()
      .replace(/\s+/g, ' ')
      .toLowerCase();
  const board = parseNextQueue();
  const same = [...board.inProgress, ...board.backlog].find((t) => norm(t.title) === norm(title));
  if (same) return { ...same, duplicate: true };
  const why = bibleRefusal({ title, role, meta });
  if (why) {
    emitEvent({ type: 'task.refused', agent, status: 'blocked', msg: `Not queued: ${title}. ${why}` });
    return refuse('gated', why);
  }
  const known = new Set([...board.inProgress, ...board.backlog, ...board.done].map((t) => t.id));
  const unknown = (meta.after || []).filter((id) => !known.has(id));
  if (unknown.length) return refuse('unknown-after', `--after names no task on the board: ${unknown.join(', ')}`);
  const proposed = !meta.promoted && !isDecider(agent, process.env);
  const t = { id: newId(), priority: String(priority).toUpperCase(), role, title: String(title).trim(), status: 'backlog' };
  const full = { ...meta, origin: meta.origin || (proposed ? 'agent-proposed' : 'planner') };
  withBoard(() => {
    const q = parseNextQueue();
    q.backlog.push(t);
    writeNextQueue(q);
  });
  if (meta.after?.length) setHold(t.id, { after: meta.after });
  if (proposed) setHold(t.id, { needsYes: { by: agent, at: new Date().toISOString() } });
  emitEvent({ type: 'task.added', agent, task: t.id, msg: `Queued ${t.id} [${t.priority}] (${role}): ${t.title}`, meta: full });
  const engine = /^engine:([a-z][a-z0-9-]{1,30})$/.exec(full.track || '')?.[1];
  if (engine)
    setEngineTask(t.id, {
      engine,
      track: full.track,
      ...(full.branch ? { branch: full.branch } : {}),
      ...(full.scope ? { scope: full.scope } : {}),
    });
  return { ...t, ...(proposed ? { proposed: true } : {}) };
}
