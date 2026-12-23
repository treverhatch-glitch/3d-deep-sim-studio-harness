/**
 * harness/clean.mjs — what the studio leaves behind and nobody needs: worktrees of work that landed, old logs and records.
 * Nothing with work of its own goes: a copy with uncommitted files or commits the target lacks stays and is named.
 */
import fs from 'node:fs';
import path from 'node:path';
import { parseNextQueue } from './board.mjs';
import { engineLaneDir, removeEngineLane } from './engine-lane.mjs';
import { mainRoot } from './main-root.mjs';
import { laneCopies, laneLive, removeLaneCopy } from './worktree.mjs';
import { runningTrain } from './train.mjs';

const DAY = 86400000;
const KEEP_DAYS = 14;
const LOGS = ['.studio/train', '.studio/gates/out', '.studio/gates/runs', '.studio/agents/logs', '.studio/session-ends'];

function oldFiles(dir, before) {
  if (!fs.existsSync(dir)) return [];
  return fs
    .readdirSync(dir, { withFileTypes: true })
    .filter((e) => e.isFile() && !/queue\.json$|-last\.json$|handbacks\.json$|auto\.json$/.test(e.name))
    .map((e) => path.join(dir, e.name))
    .filter((f) => fs.statSync(f).mtimeMs < before);
}

/** { removed: [names], stay: [{ name, why }] }. apply: false only looks. */
export function clean({ root = mainRoot(), apply = false, now = Date.now() } = {}) {
  const removed = [];
  const stay = [];
  const done = new Set(parseNextQueue().done.map((t) => t.id));
  const engineDir = path.dirname(engineLaneDir('x', root));
  for (const id of fs.existsSync(engineDir) ? fs.readdirSync(engineDir) : []) {
    if (!done.has(id)) continue;
    const why = apply ? removeEngineLane(id, { root }) : '';
    if (why) stay.push({ name: `.lanes/engine/${id}`, why });
    else removed.push(`.lanes/engine/${id}`);
  }
  for (const c of laneCopies(root)) {
    if (c.agent.startsWith('_train-') || laneLive(c.agent, root).live) continue;
    if (c.dirty || c.unmerged) {
      stay.push({ name: `.lanes/${c.agent}`, why: c.dirty ? 'it has uncommitted work' : `${c.unmerged} commit(s) have not landed` });
      continue;
    }
    if (apply) removeLaneCopy(c.agent, { ifIdle: true });
    removed.push(`.lanes/${c.agent}`);
  }
  const old = runningTrain(root) ? [] : LOGS.flatMap((d) => oldFiles(path.join(root, d), now - KEEP_DAYS * DAY));
  if (apply) for (const f of old) fs.rmSync(f, { force: true });
  if (old.length) removed.push(`${old.length} log(s) and record(s) older than ${KEEP_DAYS} days`);
  return { removed, stay };
}
