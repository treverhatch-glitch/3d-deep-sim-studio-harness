/**
 * harness/pipelines/train-verify/main-red.mjs — the fix of a red target rides first and alone. Engine-agnostic.
 *   mainFix       the queued lane whose task fixes a red the target has by itself, or null
 *   mainFixPick   a train's pick with that lane as the whole batch; the others wait one train
 * The red: an open task of .studio/engine/<x>-target-red.json, or of a quarantine the train itself set for a red of the
 * target (an order-dependent test is none: the target is green without its neighbour). At most RIDES trains per lane
 * head, so a fix that does not land cannot starve the queue (.studio/train/<x>-fix-first.json).
 */
import path from 'node:path';
import { readJson, writeJson } from '../../fsafe.mjs';
import { emitEvent } from '../../event.mjs';
import { activeQuarantine } from '../../engine-quarantine.mjs';
import { taskOpen } from '../../engine-target-red.mjs';
import { ORDER_RULE } from './own-quarantine.mjs';

const RIDES = 2;
/** One train picks more than once (a lane drops out, late boarding): picks this close count as one ride. */
const SAME_TRAIN_MS = 60000;
const ridesFile = (root, engine) => path.join(root, '.studio', 'train', `${engine}-fix-first.json`);

/** { <task>: [test] } for each open fix task of a red the target has by itself. */
function fixTasks(root, engine) {
  const out = {};
  const add = (task, tests) => { if (task) out[task] = [...new Set([...(out[task] || []), ...tests])]; };
  for (const r of readJson(path.join(root, '.studio', 'engine', `${engine}-target-red.json`), {})?.reds || []) {
    if (taskOpen(root, r.task)) add(r.task, r.tests || []);
  }
  for (const e of activeQuarantine(root, engine)) if (e.by === `${engine}-train` && e.rule !== ORDER_RULE) add(e.task, [e.test]);
  return out;
}

/** The queued lane that goes first: { task, head, tests }; null when none fixes the target, or it had its rides. */
export function mainFix(root, engine, queued = [], held = null) {
  const fixes = fixTasks(root, engine);
  const rides = readJson(ridesFile(root, engine), {}) || {};
  const e = queued.find((l) => fixes[l?.task] && !held?.has(l.task) && !(rides[l.task]?.head === l.head && rides[l.task].n >= RIDES));
  return e ? { task: e.task, head: e.head || null, tests: fixes[e.task] } : null;
}

function noteRide(root, engine, fix, now = Date.now()) {
  const rides = readJson(ridesFile(root, engine), {}) || {};
  const was = rides[fix.task]?.head === fix.head ? rides[fix.task] : { n: 0, at: 0 };
  if (now - was.at < SAME_TRAIN_MS) return false;
  writeJson(ridesFile(root, engine), { ...rides, [fix.task]: { head: fix.head, n: was.n + 1, at: now } });
  return true;
}

/**
 * args: those of the train's own pick, (root, engine, settings, queued, { only, tag, held, ... }). A person's --only or --tag
 * is never overruled. The result has mainFix when the fix rides.
 */
export function mainFixPick([root, engine, s, queued = [], o = {}], pick, emit = emitEvent) {
  const { only = [], tag = null, held = null } = o;
  const fix = only?.length || tag || queued.length < 2 ? null : mainFix(root, engine, queued, held);
  if (!fix) return pick(root, engine, s, queued, o);
  const r = pick(root, engine, s, queued, { ...o, only: [fix.task] });
  if (r.error || r.lanes?.length !== 1) return pick(root, engine, s, queued, o);
  const on = fix.tests.slice(0, 3).join(', ') || 'no test named';
  const why = `${fix.task} fixes what the target is red on by itself (${on}): it rides first and alone`;
  if (noteRide(root, engine, fix)) {
    const meta = { engine, task: fix.task, head: fix.head, tests: fix.tests.slice(0, 20) };
    emit({ type: `task.train.${engine}.fix_first`, agent: `${engine}-train`, task: fix.task, to: 'producer', status: 'ok',
      track: `engine:${engine}`, msg: `${why}; ${queued.length - 1} lane(s) wait one train`.slice(0, 600), meta });
  }
  return { ...r, alone: fix.task, mainFix: fix, why: `${r.why}; ${why}` };
}
