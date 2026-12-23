#!/usr/bin/env node
/**
 * harness/train.mjs — the merge train. Finished lanes wait in a queue (harness/train-queue.mjs) and land together: the studio's
 * own lanes on its branch, a game's branches through the game's land command. One loop does both; harness/train-land.mjs knows
 * the difference. One train a track at a time.
 *   npm run task -- train [run|status|hold|release|dequeue|cancel|auto] [--track studio|unity]
 *   node harness/train.mjs run --track <track> --by <name>      what a detached start runs
 * A batch is merged and checked once. Red with several lanes: each half lands by itself, so the lanes that are fine land and
 * the one that is not is handed back with what failed. A lane is never blamed for a target that is red without it.
 * Nobody's word moves the target: only a green check of the very commit that lands does.
 */
import fs from 'node:fs';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { isMain } from './is-main.mjs';
import { emitEvent } from './event.mjs';
import { engineNames } from './engine-tracks.mjs';
import { engineWeakening } from './engine-weakening.mjs';
import { removeCopyOf } from './engine-lane.mjs';
import { takeLock } from './holder-lock.mjs';
import { jobDone } from './jobs.mjs';
import { safeTier, trainManifest } from './lane-tier.mjs';
import { holdForOwner, mainTip } from './lane-release.mjs';
import { matchAny } from './globs.mjs';
import { killHolderTree } from './heavy.mjs';
import { liveAs } from './proc-identity.mjs';
import { STUDIO, TRAIN_DIR, dequeue, editQueue, heldNow, readQueue, waitWhy } from './train-queue.mjs';
import { BOARD_PATHS, doorWhy, isAncestor, landerOf, removeScratch, tipOf } from './train-land.mjs';
import { mainRoot } from './main-root.mjs';
import { changedSince, LANES_DIR } from './worktree.mjs';
import { readJson, writeJson } from './fsafe.mjs';
import { cut, git, short8, sleep, stampId, stdoutOf as out, switchOf } from './helpers.mjs';

/** A train by itself, when a lane is queued (default on). A person's `train auto off` is a file, this is the machine's switch. */
export const trainAutoEnv = switchOf('STUDIO_TRAIN_AUTO');
const MOVED_TRIES = 3;

const at = (root, name) => path.join(root, TRAIN_DIR, name);
export const lockFile = (root, track) => path.join(root, '.studio', 'locks', `${track}-train.lock`);
export const lastFile = (root, track) => at(root, `${track}-last.json`);
const backsFile = (root) => at(root, 'handbacks.json');
const redFile = (root, track) => at(root, `${track}-red.json`);
const autoFile = (root) => at(root, 'auto.json');

/** The train that works on this track now ({ id, by, pid, lanes, step, at }), or null. */
export function runningTrain(root = mainRoot(), track = STUDIO) {
  const h = readJson(lockFile(root, track));
  return h?.pid && liveAs(h.pid, h.identity) ? h : null;
}
/** Every track that can have a train: the studio's and each engine's. */
export const trainTracks = (root = mainRoot()) => [STUDIO, ...engineNames(root)];

const say = (track, type, task, msg, more = {}) =>
  emitEvent({
    type: `task.train.${track === STUDIO ? '' : `${track}.`}${type}`,
    agent: more.agent || `${track}-train`,
    task,
    to: more.to,
    status: more.status,
    track: track === STUDIO ? undefined : `engine:${track}`,
    msg: cut(msg, 600),
    meta: { track, ...more.meta },
  });

// ---- the door -------------------------------------------------------------------------------------------------------

/**
 * Queue a finished lane. entry: { task, agent, branch, head, dir, note, alone }. It is turned away for what is certain already:
 * nothing to land, a conflict with the target, a recorded game that changed without a reason, or the same commit on the same
 * target as when it was handed back (again: queue it all the same). { ok, message, entry }.
 */
export async function enqueueLane(root, track, entry, { again = false } = {}) {
  const lander = landerOf(root, track);
  if (lander.error) return { ok: false, message: `${entry.task} was not queued. ${lander.error}` };
  const head = entry.head || tipOf(lander.repo, entry.branch);
  const lane = { ...entry, head };
  const no = (why) => ({ ok: false, message: `${entry.task} was not queued: ${why}. Then run task done ${entry.task} again.` });
  if (entry.branch === lander.target) return no(`${entry.branch} is the target itself; name the branch the work is on (--branch <name>)`);
  const door = doorWhy(lander, lane);
  if (door) return no(door);
  const back = readJson(backsFile(root), {})[entry.task];
  if (back && back.head === head && back.target === tipOf(lander.repo, lander.target) && !again) {
    return no(
      `nothing changed since train ${back.train} handed it back (${back.why}); fix that first, or --again when the cause was elsewhere`,
    );
  }
  const notes = [];
  let held = null;
  if (track === STUDIO) {
    const c = await safeTier(root, { head });
    if (c.needs.goldenReason.length)
      return no(
        `it changes recorded results (${c.needs.goldenReason.slice(0, 3).join(', ')}) and no commit says why: add a Golden-Reason: line to a commit`,
      );
    if (c.needs.pinMoves.length)
      return no(
        `it changes pinned expectations (${c.needs.pinMoves.slice(0, 3).join(', ')}) and no commit declares it: add a Pin-Moves: line to a commit`,
      );
    if (c.tier === 'C') held = c.why.join('; ');
  } else {
    const w = engineWeakening(lander, lane, { root, engine: track });
    if (w?.say) notes.push(w.say.trim());
  }
  const rec = editQueue(root, track, (q) => {
    const i = q.findIndex((e) => e.task === entry.task);
    const was = i >= 0 ? q[i] : null;
    const e = {
      task: lane.task,
      agent: lane.agent,
      branch: lane.branch,
      head,
      note: lane.note || '',
      at: was?.at || new Date().toISOString(),
      ...(lane.dir ? { dir: lane.dir } : {}),
      ...(lane.alone ? { alone: true } : {}),
    };
    if (i >= 0) q.splice(i, 1, e);
    else q.push(e);
    return e;
  });
  if (held) {
    const h = holdForOwner(root, rec, { tier: 'C', why: held });
    if (heldNow(h.entry)) {
      say(track, 'held', entry.task, `${entry.task} needs the owner (tier C): ${held}`, {
        agent: entry.agent,
        to: 'producer',
        status: 'blocked',
        meta: { tier: 'C', why: held },
      });
      notes.push(
        `It needs the owner (tier C: ${held}): it waits in the queue until a person runs npm run task -- train release ${entry.task} --by <name>.`,
      );
    }
  }
  say(track, 'queued', entry.task, `${entry.task}: ${entry.branch} at ${short8(head)} waits for the ${lander.label} train`, {
    agent: entry.agent,
    to: 'producer',
    meta: { branch: entry.branch, head },
  });
  return {
    ok: true,
    entry: rec,
    held: Boolean(held),
    message: [`${entry.task} is checked and queued for the ${lander.label} train (${entry.branch} at ${short8(head)}).`, ...notes].join(
      '\n',
    ),
  };
}

// ---- the train ------------------------------------------------------------------------------------------------------

/** Copies a train that was killed left behind. */
function sweep(root) {
  const dir = path.join(root, LANES_DIR);
  const names = fs.existsSync(dir) ? fs.readdirSync(dir).filter((n) => n.startsWith('_train-')) : [];
  for (const name of names) removeScratch({ root, name, dir: path.join(dir, name), branch: `train/${name.slice('_train-'.length)}` });
}

/** Is the target known to be green: did the last train land exactly this, but for commits that only move the board? */
function knownGreen(ctx, tip) {
  const last = readJson(lastFile(ctx.root, ctx.track), {}).green;
  if (!last || !tip) return false;
  return (
    last === tip ||
    (ctx.track === STUDIO && isAncestor(ctx.root, last, tip) && changedSince(ctx.root, last, tip).every((f) => matchAny(f, BOARD_PATHS)))
  );
}

/** The lanes that may go now, in queue order. One that lands alone goes alone; the rest wait with a reason. */
async function pick(ctx, only) {
  const { root, track, lander, res } = ctx;
  const q = ctx.deps.board ? ctx.deps.board() : { done: [], inProgress: [], backlog: [] };
  const done = new Set(q.done.map((t) => t.id));
  const queue = readQueue(root, track).filter((e) => (!only.length || only.includes(e.task)) && !ctx.seen.has(e.task));
  const riding = new Set();
  const batch = [];
  for (const e of queue) {
    let lane = e;
    if (track === STUDIO) {
      // The queue file is no authority: what the lane changes is read again from its commit.
      const c = await safeTier(root, { head: e.head }, { settings: trainManifest(root, mainTip(root)) });
      if (c.tier === 'C') lane = holdForOwner(root, e, { tier: 'C', why: c.why.join('; ') }).entry;
    }
    const why = waitWhy(root, lane, { done, riding });
    if (why) {
      res.deferred.push({ task: e.task, why });
      continue;
    }
    if (lane.alone && batch.length) break;
    batch.push(lane);
    riding.add(lane.task);
    if (lane.alone || (lander.max && batch.length >= lander.max)) break;
  }
  return batch;
}

function defer(ctx, lanes, why) {
  for (const l of lanes) ctx.res.deferred.push({ task: l.task, why });
  say(ctx.track, 'deferred', lanes[0]?.task, `train ${ctx.id}: ${lanes.map((l) => l.task).join(', ')} stay queued: ${why}`, {
    status: 'warn',
    meta: { train: ctx.id, lanes: lanes.map((l) => l.task) },
  });
}

/** One lane goes back to its agent with what failed. It leaves the queue; its branch and commits stay as they are. */
function handBack(ctx, lane, why, cause) {
  const { root, track, id, deps, res, lander } = ctx;
  dequeue(root, track, lane.task);
  const all = readJson(backsFile(root), {});
  writeJson(backsFile(root), {
    ...all,
    [lane.task]: {
      train: id,
      head: lane.head,
      target: tipOf(lander.repo, lander.target),
      why: cut(why.split('\n')[0], 200),
      at: new Date().toISOString(),
    },
  });
  res.dropped.push({ task: lane.task, why, cause });
  deps.handBack?.(lane, `Not landed by merge train ${id}: ${why}`, { cause });
  say(track, 'dropped', lane.task, `${lane.task} was handed back by train ${id}: ${why}`, {
    to: lane.agent,
    status: 'blocked',
    meta: { train: id, cause, head: lane.head },
  });
}

function landed(ctx, lanes, r) {
  const { root, track, id, deps, res, lander } = ctx;
  writeJson(lastFile(root, track), { ...readJson(lastFile(root, track), {}), green: r.head });
  say(track, 'landed', undefined, `train ${id}: ${lander.target} is ${short8(r.head)} with ${lanes.map((l) => l.task).join(', ')}`, {
    status: 'ok',
    meta: { train: id, lanes: lanes.map((l) => l.task), from: r.from, to: r.head },
  });
  const backs = readJson(backsFile(root), {});
  for (const l of lanes) delete backs[l.task];
  writeJson(backsFile(root), backs);
  for (const lane of lanes) {
    dequeue(root, track, lane.task);
    res.landed.push(lane.task);
    // The agent went on working after the check: what was checked landed, the task stays open for the rest.
    const now = tipOf(lander.repo, lane.branch);
    if (now && !isAncestor(lander.repo, now, r.head) && !mergesOnly(lander.repo, lane.head, now, r.head)) {
      say(
        track,
        'partial',
        lane.task,
        `${lane.task} landed as it was checked (${short8(lane.head)}); ${lane.branch} has commits since, so the task stays open: run task done ${lane.task} again`,
        { to: lane.agent, status: 'warn' },
      );
      res.unclosed.push({ task: lane.task, why: `it landed, but ${lane.branch} has commits made after the check` });
      continue;
    }
    const where = track === STUDIO ? {} : { repo: lander.repo, target: lander.target };
    const c = deps.close ? deps.close(lane, { train: id, head: r.head, record: r.record || null, ...where }) : { ok: true };
    if (c?.ok === false) {
      res.unclosed.push({ task: lane.task, why: c.message });
      say(track, 'close_failed', lane.task, `${lane.task} landed but could not be closed: ${c.message}`, {
        to: 'producer',
        status: 'warn',
      });
    } else removeCopyOf(root, lane, track === STUDIO);
  }
}
/** Only merges of the target that bring nothing new came after the check. */
const mergesOnly = (repo, checked, now, head) =>
  !out(git(repo, 'rev-list', '--no-merges', `^${head}`, `^${checked}`, now)) &&
  out(git(repo, 'merge-tree', '--write-tree', head, now)).split('\n')[0] === out(git(repo, 'rev-parse', `${head}^{tree}`));

/** A single lane is red: is it the lane, or the target without it? Asked once a train, only when nobody knows the target is green. */
async function targetRed(ctx, r) {
  const tip = tipOf(ctx.lander.repo, ctx.lander.target);
  if (knownGreen(ctx, tip)) return '';
  if (ctx.probed?.tip !== tip) {
    ctx.log(`[train] ${ctx.id}: red with one lane, and nothing says ${ctx.lander.target} is green: checking it alone`);
    ctx.probed = { tip, r: await ctx.lander.land([], { id: `${ctx.id}-target`, probe: true }) };
    if (ctx.probed.r.status === 'pass')
      writeJson(lastFile(ctx.root, ctx.track), { ...readJson(lastFile(ctx.root, ctx.track), {}), green: tip });
  }
  const p = ctx.probed.r;
  const same = p.status === 'red' && (!r.failures?.length || !p.failures?.length || r.failures.some((f) => p.failures.includes(f)));
  return same ? p.why : '';
}

/** Land these lanes: all, or by halves until the ones that are fine have landed and the others are handed back. */
async function landSet(ctx, lanes) {
  if (!lanes.length || ctx.res.stop) return;
  const { log, id, lander, track } = ctx;
  ctx.lock.update({
    lanes: lanes.map((l) => l.task),
    step: `landing ${lanes.map((l) => l.task).join(', ')}`,
    stepAt: new Date().toISOString(),
  });
  let r;
  for (let i = 0; i < MOVED_TRIES; i += 1) {
    ctx.res.runs += 1;
    r = await lander.land(lanes, { id: ctx.res.runs > 1 ? `${id}-${ctx.res.runs}` : id });
    if (r.status !== 'moved') break;
    log(`[train] ${id}: ${r.why}; landing again`);
  }
  if (r.status === 'pass') {
    landed(ctx, lanes, r);
    return;
  }
  if (r.status === 'busy' || r.status === 'moved' || r.status === 'error') {
    ctx.res.stop = r.status;
    if (r.status === 'error') ctx.res.ok = false;
    defer(ctx, lanes, r.why);
    return;
  }
  say(
    track,
    'red',
    lanes.length === 1 ? lanes[0].task : undefined,
    `train ${id}: ${r.status} with ${lanes.map((l) => l.task).join(', ')}: ${r.why}`,
    { status: 'warn', meta: { train: id, lanes: lanes.map((l) => l.task), failures: (r.failures || []).slice(0, 40), cause: r.status } },
  );
  if (lanes.length === 1) {
    const target = r.status === 'red' ? await targetRed(ctx, r) : '';
    if (!target) {
      handBack(ctx, lanes[0], r.why, r.status);
      return;
    }
    ctx.res.stop = 'target red';
    ctx.res.ok = false;
    defer(ctx, lanes, `${lander.target} is red without it: ${target}`);
    writeJson(redFile(ctx.root, track), { tip: tipOf(lander.repo, lander.target), why: cut(target, 200), at: Date.now() });
    say(
      track,
      'red_main',
      undefined,
      `train ${id}: ${lander.target} is red by itself; no lane is blamed and nothing lands until it is fixed: ${target}`,
      { to: 'producer', status: 'blocked', meta: { train: id } },
    );
    return;
  }
  if (r.status === 'conflict') {
    // it goes by itself after the others: then it either merges or conflicts with the target
    await landSet(
      ctx,
      lanes.filter((l) => l.task !== r.lane.task),
    );
    await landSet(
      ctx,
      lanes.filter((l) => l.task === r.lane.task),
    );
    return;
  }
  const half = Math.ceil(lanes.length / 2);
  await landSet(ctx, lanes.slice(0, half));
  await landSet(ctx, lanes.slice(half));
}

/**
 * Run one train on a track. opts: { root, track, by, only: [ids], dryRun, waitMs, deps, log }; deps: harness/task.mjs trainDeps
 * (the board, closing, handing back). { ok, id, landed, dropped, deferred, unclosed, runs, message, busy? }.
 */
export async function runTrain({
  root = mainRoot(),
  track = STUDIO,
  by = 'human',
  only = [],
  dryRun = false,
  waitMs = 0,
  deps = {},
  log = (m) => console.error(m),
} = {}) {
  const id = `${stampId()}-${process.pid}`;
  const t0 = Date.now();
  const res = { ok: true, id, track, landed: [], dropped: [], deferred: [], unclosed: [], runs: 0, message: '' };
  const stop = (message, more = {}) => ({ ...res, ok: false, message, ...more });
  const lander = landerOf(root, track, { log });
  if (lander.error) return stop(lander.error);
  const missing = only.filter((t) => !readQueue(root, track).some((e) => e.task === t));
  if (missing.length)
    return stop(`No train was started: ${missing.join(', ')} ${missing.length === 1 ? 'is' : 'are'} not in the ${lander.label} queue.`);
  const halted = deps.stopped?.() || (await deps.drained?.());
  if (halted) return stop(`No train runs: ${halted}`, { drained: true });
  let lock = takeLock(lockFile(root, track), { id, by, track, lanes: [] });
  for (const until = Date.now() + waitMs; lock.busy && Date.now() < until;) {
    await sleep(2000);
    lock = takeLock(lockFile(root, track), { id, by, track, lanes: [] });
  }
  if (lock.busy)
    return stop(`Another ${lander.label} train is running (${lock.busy.id || '?'}, by ${lock.busy.by || '?'}); it takes what is queued.`, {
      busy: lock.busy,
    });
  if (lock.took?.id)
    say(track, 'died', undefined, `train ${lock.took.id} ended without a word; its lanes stay queued and this one takes them`, {
      status: 'warn',
      to: 'producer',
      meta: { train: lock.took.id },
    });
  const ctx = { root, track, id, by, lander, deps, log, res, lock, seen: new Set(), probed: null };
  try {
    if (track === STUDIO) sweep(root);
    for (;;) {
      res.deferred = res.deferred.filter((d) => !readQueue(root, track).some((e) => e.task === d.task && !ctx.seen.has(e.task)));
      const batch = await pick(ctx, only);
      if (!batch.length) break;
      if (dryRun) {
        res.message = `The ${lander.label} train would take ${batch.map((l) => l.task).join(', ')}.`;
        return res;
      }
      say(track, 'start', undefined, `train ${id} (by ${by}): ${batch.map((l) => l.task).join(', ')}`, {
        agent: by,
        meta: { train: id, lanes: batch.map((l) => l.task) },
      });
      for (const l of batch) {
        ctx.seen.add(l.task);
        deps.markRunning?.(l.task, l.agent);
      }
      const before = tipOf(lander.repo, lander.target);
      try {
        await landSet(ctx, batch);
      } finally {
        for (const l of batch) deps.clearRunning?.(l.task);
      }
      // New harness code landed: the lanes left are for a train that runs it.
      const now = tipOf(lander.repo, lander.target);
      if (track === STUDIO && now !== before && changedSince(root, before, now).some((f) => /^(harness|scripts)\//.test(f)))
        res.newCode = true;
      if (res.stop || res.newCode) break;
    }
  } finally {
    lock.release();
  }
  res.message = summary(res, lander);
  if (dryRun) return res;
  if (res.runs) {
    const { landed: l, dropped, deferred, unclosed, runs } = res;
    writeJson(lastFile(root, track), {
      ...readJson(lastFile(root, track), {}),
      id,
      by,
      at: new Date().toISOString(),
      ms: Date.now() - t0,
      landed: l,
      dropped,
      deferred,
      unclosed,
      runs,
    });
    const meta = {
      train: id,
      lanes: l,
      landed: l,
      dropped: dropped.map((d) => d.task),
      deferred: deferred.map((d) => d.task),
      runs,
      ms: Date.now() - t0,
    };
    say(track, 'done', undefined, `train ${id}: ${res.message}`, { agent: by, status: res.ok ? 'ok' : 'warn', to: 'producer', meta });
    jobDone({
      kind: 'train',
      id,
      code: res.ok ? 0 : 1,
      result: res.ok ? 'pass' : 'red',
      ms: Date.now() - t0,
      tail: res.message,
      extra: meta,
    });
  }
  if (res.newCode && !res.stop) startTrain(root, track, { by });
  return res;
}

function summary(res, lander) {
  if (!res.runs)
    return res.deferred.length
      ? `No lane may land now: ${res.deferred.map((d) => `${d.task} ${d.why}`).join('; ')}`
      : `No lane waits for the ${lander.label} train.`;
  return [
    res.landed.length ? `landed ${res.landed.join(', ')}` : 'nothing landed',
    ...res.dropped.map((d) => `${d.task} handed back: ${d.why.split('\n')[0]}`),
    ...res.deferred.map((d) => `${d.task} waits: ${d.why.split('\n')[0]}`),
    ...res.unclosed.map((d) => `${d.task} stays open: ${d.why}`),
  ].join('; ');
}

// ---- starting, stopping, saying -------------------------------------------------------------------------------------

/** Start a train that outlives this shell. The pid. */
export function startTrain(root, track, { by = 'studio', env = process.env } = {}) {
  const log = at(root, `${track}.log`);
  fs.mkdirSync(path.dirname(log), { recursive: true });
  const fd = fs.openSync(log, 'a');
  const child = spawn(process.execPath, [path.join(root, 'harness', 'train.mjs'), 'run', '--track', track, '--by', by], {
    cwd: root,
    detached: true,
    windowsHide: true,
    stdio: ['ignore', fd, fd],
    env: { ...env, STUDIO_LOCK_OWNER: `${track}-train`, STUDIO_MAIN_ROOT: root, STUDIO_TASK_PIN: '' },
  });
  child.on('error', (e) => console.error(`[train] could not start: ${e.message}`));
  child.unref();
  fs.closeSync(fd);
  return child.pid || null;
}

/** Why no train starts by itself, or ''. */
export function autoOffWhy(root, env = process.env) {
  if (!trainAutoEnv(env)) return 'STUDIO_TRAIN_AUTO is off';
  const a = readJson(autoFile(root), null);
  return a?.off
    ? `automatic trains are off (by ${a.off.by}${a.off.why ? `: ${a.off.why}` : ''}); npm run task -- train auto on --by <name>`
    : '';
}
export function setAuto(root, on, { by = '', why = '' } = {}) {
  writeJson(autoFile(root), on ? {} : { off: { by, why, at: new Date().toISOString() } });
  emitEvent({
    type: 'task.train.auto',
    agent: by,
    to: 'producer',
    msg: `automatic trains ${on ? 'on' : 'off'} (by ${by}${why ? `: ${why}` : ''})`,
  });
}

/** The target was red by itself and is still the same commit: another train would only say so again (a machine's fault gets another try). */
function sameRed(root, track) {
  const r = readJson(redFile(root, track), null);
  if (!r?.tip || Date.now() - r.at > 30 * 60000) return '';
  const l = landerOf(root, track);
  return !l.error && tipOf(l.repo, l.target) === r.tip ? `${l.target} is red by itself (${r.why}); a train starts when it changes` : '';
}

/**
 * The one look that starts trains (task done and the studio's loop call it): each track with a lane that may land, and no train
 * at work, gets one. [{ track, pid } or { track, why }] for each track with a queue.
 */
export function startDue(root, { by = 'studio', deps = {}, env = process.env, start = startTrain } = {}) {
  const off = autoOffWhy(root, env) || deps.stopped?.() || '';
  const done = new Set((deps.board?.().done || []).map((t) => t.id));
  return trainTracks(root).flatMap((track) => {
    const waiting = readQueue(root, track);
    if (!waiting.length) return [];
    const run = runningTrain(root, track);
    const whys = waiting.map((e) => waitWhy(root, e, { done, riding: new Set(waiting.map((x) => x.task)) }));
    const why = run ? `train ${run.id} runs and takes what is queued` : off || (whys.every(Boolean) ? whys[0] : sameRed(root, track));
    return [why ? { track, why } : { track, pid: start(root, track, { by, env }) }];
  });
}

/** End a running train and everything it started. Its lanes stay queued. */
export function cancelTrain(root, { track = STUDIO, by = '', why = '' } = {}) {
  const run = runningTrain(root, track);
  if (!run) return { ok: false, message: `No ${track} train is running.` };
  const r = killHolderTree(run);
  if (!r.killed.length) return { ok: false, message: `The train (pid ${run.pid}) could not be ended: ${r.why}` };
  say(
    track,
    'cancelled',
    undefined,
    `train ${run.id} was cancelled by ${by}${why ? `: ${why}` : ''}; ${(run.lanes || []).join(', ') || 'its lanes'} stay queued`,
    { agent: by, to: 'producer', status: 'warn', meta: { train: run.id } },
  );
  return { ok: true, message: `Train ${run.id} is ended; its lanes stay queued.` };
}

const ago = (iso) => {
  const m = Math.round((Date.now() - Date.parse(iso)) / 60000);
  return m < 90 ? `${m} min` : `${Math.round(m / 60)} h`;
};
/** What `train status` prints for one track, or for all that have something to say. */
export function statusText(root = mainRoot(), { tracks = trainTracks(root), done = new Set() } = {}) {
  const lines = tracks.flatMap((track) => {
    const run = runningTrain(root, track);
    const queue = readQueue(root, track);
    const last = readJson(lastFile(root, track), {});
    return [
      ...(run
        ? [`${track}: train ${run.id} runs (by ${run.by}): ${run.step || 'starting'}${run.stepAt ? `, ${ago(run.stepAt)}` : ''}`]
        : []),
      ...queue.map((e) => {
        const why = waitWhy(root, e, { done, riding: new Set(queue.map((x) => x.task)) });
        return `${track}: ${e.task} (${e.branch} at ${short8(e.head)}, ${e.agent || '?'}, ${ago(e.at)})${why ? ` ${why}` : ' waits'}`;
      }),
      ...(last.id ? [`${track}: last train ${last.id}, ${ago(last.at)} ago: ${summary(last, { label: track })}`] : []),
    ];
  });
  const off = autoOffWhy(root);
  return [...(off ? [off] : []), ...(lines.length ? lines : ['No lane waits and no train runs.'])].join('\n');
}

if (isMain(import.meta.url)) {
  const flag = (n, d) => {
    const i = process.argv.indexOf(`--${n}`);
    return i > 0 ? process.argv[i + 1] : d;
  };
  if (process.argv[2] !== 'run') {
    console.error('Usage: node harness/train.mjs run --track <track> --by <name>');
    process.exit(2);
  }
  const { trainDeps } = await import('./task-done.mjs');
  const r = await runTrain({ track: flag('track', STUDIO), by: flag('by', 'studio'), deps: trainDeps() });
  console.log(`[train] ${r.id}: ${r.message}`);
  process.exit(r.ok || r.busy ? 0 : 1);
}
