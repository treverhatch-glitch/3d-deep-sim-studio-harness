/**
 * harness/task-done.mjs — what "finished" means. A task closes in one of two ways:
 *   its work is on a branch: readyToLand asks every check that needs no full run, the branch is queued, and the merge train
 *     closes the task (closeTrainTask) once the merged commit passed and landed;
 *   its work is in the main checkout (a planner's or person's docs, a review): the same checks, then it closes here.
 * A record of a check is a file anyone can write, so the ones that protect the studio run again here, from the main checkout's
 * copy of them. Forcing past a check needs the owner's approval on file (harness/approve.mjs).
 */
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { emitEvent, readRecentEvents, REPO_ROOT } from './event.mjs';
import { forceApproved, readApprovals, verifyApproval } from './approve.mjs';
import { assetGateText, fileAssetHandoff } from './asset-gate.mjs';
import { reviewsAtDone } from './asset-review.mjs';
import { safetyChecks } from './base-judge.mjs';
import { addTask, moveToDone, parseNextQueue, pauseTask, readStop, reopenTask } from './board.mjs';
import { drainLine, clearLanding, markLanding } from './busy.mjs';
import { checkDone, FULL_VERIFY } from './done-check.mjs';
import { gatesAtDone } from './done-gates.mjs';
import { eolNote, phantomNote } from './eol-only.mjs';
import { engineTask } from './engine-tracks.mjs';
import { release, status as lockStatus } from './lock.mjs';
import { openPending } from './pending-review.mjs';
import { misplacedTrailers, misplacedTrailerText, ownCommitOf } from './trailers.mjs';
import { taskBase } from './task-changes.mjs';
import { visualWhy } from './visual-proof.mjs';
import { inLaneCopy, mainBranch, mainRoot } from './main-root.mjs';
import { withLandLock, laneDiff, laneDirty } from './worktree.mjs';
import { git, stdoutOf as out } from './helpers.mjs';

/** The asset pipeline over this task's files, in a process of its own: its round trip takes the machine's heavy lock. */
function assetGate(target, { agent = null, checkOnly = false } = {}) {
  const files = inLaneCopy() ? laneDiff()?.changed : null;
  const base = files ? null : taskBase(target.id);
  const r = spawnSync(
    process.execPath,
    [
      path.join(REPO_ROOT, 'harness', 'pipelines', 'asset', 'core.mjs'),
      '--json',
      '--task',
      target.id,
      ...(files ? ['--files', files.join(',')] : []),
      ...(base ? ['--base', base] : []),
      ...(checkOnly ? ['--no-round-trip'] : []),
    ],
    {
      cwd: REPO_ROOT,
      encoding: 'utf8',
      windowsHide: true,
      env: { ...process.env, STUDIO_GATE_PRIORITY: 'landing' },
      maxBuffer: 32 * 1024 * 1024,
    },
  );
  let res;
  try {
    res = JSON.parse(String(r.stdout).trim().split('\n').pop());
  } catch {
    return { error: 'asset-gate', message: `the asset gate gave no answer: ${`${r.stderr || ''}${r.stdout || ''}`.trim().slice(-300)}` };
  }
  if (res.status === 'skipped') return null;
  if (!checkOnly)
    emitEvent({
      type: 'asset.gate',
      agent: agent || target.role,
      task: target.id,
      status: res.ok ? 'ok' : 'blocked',
      msg: `${target.id} asset gate: ${res.status}`,
      meta: { status: res.status, files: res.files || [] },
    });
  if (res.status === 'busy')
    return {
      error: 'asset-busy',
      asset: res,
      message: `the asset gate waits for the machine: ${res.why}. Run task done again later; nothing is wrong with the work.`,
    };
  if (!res.ok) return { error: 'asset-gate', asset: res, message: `the asset gate fails:\n${assetGateText(res)}` };
  console.log(assetGateText(res));
  const rv = reviewsAtDone({ task: target.id, res, agent, checkOnly, addTask, root: REPO_ROOT });
  return rv?.note ? null : rv || null;
}

/** The owner's approval to close this task past its checks, or a beta-mode stand-in's (harness/beta-mode.mjs). null: none. */
function forceOnFile(id) {
  const f = forceApproved(id);
  if (f) return f;
  const rec = readApprovals().find(
    (x) => x.approval?.kind === 'force' && x.approval.task === id && !x.signature && x.beta && verifyApproval(x, null),
  );
  return rec ? { ok: true, by: rec.approval.by, reason: rec.approval.reason } : null;
}

/** This task's own commits in a checkout that others commit to as well. */
const ownCommits = (id, agent) =>
  ownCommitOf(id, [
    ...new Set(
      [
        agent,
        ...readRecentEvents(20000)
          .filter((e) => e.type === 'task.start' && e.task === id)
          .map((e) => e.agent),
      ].filter(Boolean),
    ),
  ]);

/** Checks nobody may be talked past, from the main checkout's own copy: protected files, secrets, hooks, weakened tests. */
function safety(target) {
  const failed = safetyChecks(REPO_ROOT, {
    main: mainRoot(),
    branch: inLaneCopy() ? mainBranch(mainRoot()) : '',
    start: taskBase(target.id),
  });
  return failed.length ? `${failed.map((f) => `the ${f.id} check fails (node ${f.rel}):\n${f.why}`).join('\n')}` : '';
}

/**
 * Everything short of a full run. { ok, target, branch, head, dir, type, check } or { error, message }; null: not on the board.
 * checkOnly: say what is missing and record nothing. land: its work goes through a train, whose run stands for the full verify.
 */
export function readyToLand(id, agent, { checkOnly = false, force = false, reason = '', noop = '', land = inLaneCopy() } = {}) {
  const q = parseNextQueue();
  const target = [...q.inProgress, ...q.backlog].find((t) => t.id === id);
  if (!target) return null;
  const no = (error, why, more = {}) => {
    if (!checkOnly)
      emitEvent({
        type: 'task.not_done',
        agent: agent || target.role,
        task: id,
        status: 'blocked',
        msg: `${id} not done yet: ${why}`.slice(0, 600),
      });
    return { error, message: `${id} is not done: ${why}`, ...more };
  };
  const lock = lockStatus(`task:${id}`).lock;
  if (lock && lock.owner !== agent && !force)
    return { error: 'locked', message: `${id} is claimed by ${lock.owner}: finish it as that owner.` };
  if (/[\\/]\.lanes[\\/][^\\/]+$/.test(REPO_ROOT) && !inLaneCopy())
    return no('no-main-root', 'this is a lane copy, but STUDIO_MAIN_ROOT is not set, so its work could never land');
  if (force) {
    const f = forceOnFile(id);
    if (!f?.ok) return no('force', `forcing it needs the owner's approval: npm run approve -- force ${id} --reason "…"`);
    reason ||= f.reason;
  }
  const engine = engineTask(id)?.engine || null;
  const inHere = land && inLaneCopy();
  if (inHere) {
    const { dirty, eol, phantom } = laneDirty(REPO_ROOT);
    if (phantom?.length) console.warn(`[task done] note: ${phantomNote(phantom)}`);
    if (eol.length) console.warn(`[task done] note: ${eolNote(eol)}`);
    if (dirty.length)
      return no(
        'uncommitted',
        `commit your work first; not committed: ${dirty
          .slice(0, 5)
          .map((l) => l.slice(3))
          .join(', ')}`,
        { dirty },
      );
  }
  const start = inLaneCopy() ? mainBranch(mainRoot()) : taskBase(id);
  const misplaced =
    start && !engine && !force
      ? misplacedTrailers(REPO_ROOT, start, 'HEAD', 'Golden-Reason', { only: inLaneCopy() ? null : ownCommits(id, agent) })
      : [];
  if (misplaced.length) return no('trailer-misplaced', misplacedTrailerText(misplaced, 'Golden-Reason'));
  const check = checkDone(target, undefined, { noop: noop.trim().length >= 10 });
  for (const w of check.warnings || []) console.warn(`[done] WARN ${w}`);
  const covered = (c) => c.label === FULL_VERIFY && (land || checkOnly);
  const open = (check.checks || []).filter((c) => !c.ok && !covered(c));
  if (!check.ok && !force && (open.length || !check.checks?.length)) {
    const list = (check.checks || []).map(
      (c) =>
        `  [${c.ok ? 'x' : covered(c) ? '-' : ' '}] ${c.label}${c.ok ? '' : `: ${covered(c) ? "the train's run covers this" : c.why}`}`,
    );
    return no(
      'not-done',
      [
        `${open[0]?.why || check.missing[0]}`,
        `It is a "${check.type}" task (${check.typeSource}). Done means: ${check.means}.`,
        ...list,
        check.skill ? `How: ${check.skill}` : '',
      ]
        .filter(Boolean)
        .join('\n'),
      { check },
    );
  }
  const look = force ? '' : visualWhy(target);
  if (look) return no('visual', look);
  const gates = gatesAtDone(target, { agent, checkOnly, force, reason, asset: assetGate });
  if (gates) return { ...gates, message: gates.message.startsWith(id) ? gates.message : `${id} is not done: ${gates.message}` };
  // With --check too: "ready" must mean that the real one goes through.
  const unsafe = safety(target);
  if (unsafe) return no('safety', unsafe);
  const verifyNeeded = Boolean(check.checks?.some((c) => !c.ok && c.label === FULL_VERIFY)) && !land;
  if (checkOnly)
    return {
      ok: true,
      checkOnly: true,
      target,
      verifyNeeded,
      type: check.type,
      message: `${id} (a "${check.type}" task) is ready${verifyNeeded ? ', once npm run verify is green' : ''}. Run: npm run task -- done ${id}${agent ? ` --agent ${agent}` : ''}`,
    };
  const here = (...a) => out(git(REPO_ROOT, ...a));
  return {
    ok: true,
    target,
    engine,
    type: check.type,
    check,
    reason,
    forced: force && !check.ok,
    ...(inHere ? { branch: here('symbolic-ref', '--short', 'HEAD'), head: here('rev-parse', 'HEAD'), dir: REPO_ROOT } : {}),
  };
}

/** What every close does after the board moved. */
function afterClose(target, agent, { msg, meta = {} }) {
  const lock = lockStatus(`task:${target.id}`).lock;
  if (lock) release(`task:${target.id}`, lock.owner);
  emitEvent({ type: 'task.done', agent: agent || target.role, task: target.id, status: 'done', to: 'producer', msg, meta });
  const r = fileAssetHandoff({ task: target.id, addTask, root: REPO_ROOT });
  if (r?.id && !r.already) console.log(`[task done] ${target.id} landed asset files: ${r.id} wires them in`);
}

/** Close a task whose work is in the main checkout already. pre: readyToLand's answer. */
export function closeHere(pre, agent, note = '') {
  const target = withLandLock(mainRoot(), () => moveToDone(pre.target.id, note));
  if (!target) return null;
  if (pre.forced) {
    openPending({
      task: target.id,
      title: target.title,
      by: agent || target.role,
      model: null,
      reason: pre.reason || 'no reason given',
      missing: pre.check.missing[0],
      type: pre.type,
    });
    emitEvent({
      type: 'task.forced',
      agent: agent || target.role,
      task: target.id,
      status: 'forced',
      to: 'producer',
      msg: `Forced ${target.id} done without: ${pre.check.missing[0]} (${pre.reason})`,
      meta: { missing: pre.check.missing, reason: pre.reason },
    });
  }
  afterClose(target, agent, { msg: `Completed ${target.id}: ${target.title}` });
  return { ...target, ...(pre.forced ? { forced: true } : {}) };
}

/** Close a task the merge train landed: its checked commit is in the commit that passed, which the target contains. */
export function closeTrainTask(id, agent, { train, head, laneHead, note = '', repo = mainRoot(), target: branch = null }) {
  const lock = lockStatus(`task:${id}`).lock;
  if (lock && agent && lock.owner !== agent) return { error: 'locked', message: `${id} is claimed by ${lock.owner} now, not ${agent}` };
  const has = (a, b) => git(repo, 'merge-base', '--is-ancestor', a, b).status === 0;
  const tip = out(git(repo, 'rev-parse', `refs/heads/${branch || mainBranch(repo)}`));
  if (!head || !laneHead || !has(laneHead, head) || !has(head, tip))
    return { error: 'not-landed', message: `${id}'s commit (${String(laneHead).slice(0, 8)}) is not on the target through train ${train}` };
  const target = withLandLock(mainRoot(), () => moveToDone(id, note));
  if (!target) return null;
  afterClose(target, agent, { msg: `Completed ${id}: ${target.title} (merge train ${train})`, meta: { train } });
  return target;
}

/** What the train asks of the board (harness/train.mjs). */
export const trainDeps = () => ({
  board: parseNextQueue,
  stopped: () => {
    const s = readStop();
    return s ? `the studio is stopped by ${s.by} (npm run studio -- resume --by <name>)` : '';
  },
  drained: () => drainLine(),
  markRunning: (id, agent) => {
    markLanding(id, agent);
  },
  clearRunning: (id) => {
    clearLanding(id);
  },
  close: (lane, c) => {
    const t = closeTrainTask(lane.task, lane.agent, { ...c, laneHead: lane.head, note: lane.note || '' });
    return t?.error
      ? { ok: false, message: t.message }
      : t
        ? { ok: true, target: t }
        : { ok: false, message: `${lane.task} is not on the board` };
  },
  handBack: (lane, note, { cause } = {}) => pauseTask(lane.task, lane.agent, note, { force: true, handBackCause: cause || 'red' }),
  reopen: (id, note) => reopenTask(id, note, 'train'),
});
