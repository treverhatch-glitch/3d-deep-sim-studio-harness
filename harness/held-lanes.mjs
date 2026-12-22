/**
 * harness/held-lanes.mjs — an engine lane held for its own red is its builder's again: one answer to "is this task in a
 * train?" for `agent start`, `task start`, `train dequeue` and the watchers. Light: harness/task.mjs and
 * harness/task-hold.mjs import it.
 *   holdIds          every id of every --hold flag (`--hold T-1 --hold T-2`, `--hold T-1,T-2`)
 *   backWithBuilder  the train held this lane for its own tests, or a `train decide` did: its queue entry only keeps its
 *                    place, so it does not count as queued
 *   startedAgain     a builder starts such a task: the lane leaves the queue (`task done <ID> --train` queues it again)
 *   queueOf          the engine whose queue holds a task, for a command that was given no --engine
 *   handBackHeld     the lanes a late `train decide` held go back to the board with the red as their brief
 */
import fs from 'node:fs';
import path from 'node:path';
import { emitEvent } from './event.mjs';
import { readJson, writeJson } from './fsafe.mjs';
import { withLandLock } from './merge-lane.mjs';

const QUEUE_FILE = /^([a-z][a-z0-9-]{1,30})-queue\.json$/;
const trainDir = (root) => path.join(root, '.studio', 'train');
const holdOf = (root, task) => readJson(path.join(root, 'studio', 'task-holds.json'), {})?.tasks?.[task] || null;

/** The task ids of every --hold in a command line, each once, in order. */
export function holdIds(argv = []) {
  const said = argv.flatMap((a, i) => (a === '--hold' ? [argv[i + 1]] : a.startsWith('--hold=') ? [a.slice(7)] : []));
  const ids = said.filter((v) => v && !v.startsWith('--')).flatMap((v) => v.split(','));
  return [...new Set(ids.map((x) => x.trim()).filter(Boolean))];
}

/** hold: the task's record in studio/task-holds.json. */
export const backWithBuilder = (hold, engine = null) => Boolean(hold?.trainHold?.ownRed)
  && (!engine || !hold.trainHold.engine || hold.trainHold.engine === engine);

/** The engines whose queue names the task. */
function queues(root, task) {
  let names = [];
  try { names = fs.readdirSync(trainDir(root)).sort(); } catch { return []; }
  return names.map((n) => QUEUE_FILE.exec(n)?.[1]).filter(Boolean).filter((e) => {
    const q = readJson(path.join(trainDir(root), `${e}-queue.json`));
    return Array.isArray(q) && q.some((x) => x?.task === task);
  });
}
export const queueOf = (root, task) => queues(root, task)[0] || null;

/**
 * A builder claimed `task`: a lane held for its own red leaves its engine's queue, with one event. The hold stays until the
 * lane is handed in at a new head. Returns the engines it left; a queue that cannot be written is said and kept.
 */
export function startedAgain(root, task, agent, { emit = emitEvent } = {}) {
  const hold = holdOf(root, task);
  if (!backWithBuilder(hold)) return [];
  const left = [];
  for (const engine of queues(root, task).filter((e) => backWithBuilder(hold, e))) {
    try {
      const entry = withLandLock(root, () => {
        const file = path.join(trainDir(root), `${engine}-queue.json`);
        const q = readJson(file, []);
        const i = q.findIndex((x) => x?.task === task);
        const [gone] = i >= 0 ? q.splice(i, 1) : [];
        if (gone) writeJson(file, q);
        return gone;
      }, { name: `${engine}-train-queue`, waitMs: 30000 });
      if (!entry) continue;
      left.push(engine);
      const msg = `${task} left the ${engine} queue: ${agent} works on it again (it was held for its own red); `
        + `task done ${task} --train queues it`;
      emit({ type: 'task.train.dequeued', agent, task, to: 'producer', status: 'ok', msg,
        meta: { engine, head: entry.head || null, branch: entry.branch || null, cause: 'own-red' } });
    } catch (e) { process.stderr.write(`[held-lanes] ${task} stays in the ${engine} queue: ${e.message}\n`); }
  }
  return left;
}

/**
 * `train decide` after the window: each held task goes back to the board through handBack(task, agent, note) (task.mjs
 * pauseTask, given by the command: this module cannot import the command it runs in). Returns the tasks handed back.
 */
export async function handBackHeld(root, engine, tasks, { train, by, why, handBack = null }) {
  if (!tasks.length || !handBack) return [];
  const { ownCodeBack } = await import('./owed-tests.mjs');
  const back = [];
  for (const task of tasks) {
    const e = (readJson(path.join(trainDir(root), `${engine}-queue.json`), []) || []).find((x) => x?.task === task);
    const brief = ownCodeBack(root, engine, { train, lane: { task, head: e?.head || null } });
    const note = `Held off the ${engine} trains by ${by}'s decision on train ${train}: ${why}. `
      + `Fix it, then task done ${task} --train.${brief}`;
    if (handBack(task, e?.agent || null, note)) back.push(task);
  }
  return back;
}
