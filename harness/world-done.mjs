/**
 * harness/world-done.mjs — when the walkable gate runs by itself (docs/WORLD.md "When it runs"), besides by hand:
 *   at task done   for every level of studio/world.json whose paths the task changed and that names a nav file: a
 *                  failure refuses task done, warnings are printed (task.mjs calls walkableAtDone); done also needs
 *                  every walkable node reachable (harness/walkable-gate.mjs; world.walkableGate false: off);
 *   at a playthrough's start   when the bridge's caps has `nav`: the harness asks the game for its walk map and
 *                  records each failure as a playthrough finding (filed at the run's end like any other).
 * No studio/world.json: neither runs.
 */
import path from 'node:path';
import { emitEvent, REPO_ROOT } from './event.mjs';
import { worldConfig, walkOnce, walkLines } from './world-walk.mjs';
import { inLaneCopy } from './main-root.mjs';
import { laneDiff } from './worktree.mjs';
import { taskChanges, startedAt } from './task-changes.mjs';
import { reachGate } from './walkable-gate.mjs';

const under = (f, paths) => paths.some((p) => f === p || f.startsWith(`${p}/`));

/** The walk for the changed files (repo paths): null when no level applies, else { ok, message, runs }. */
export function walkForFiles(files, { root = REPO_ROOT, by = 'task-done' } = {}) {
  const cfg = worldConfig(root);
  if (!cfg.exists) return null;
  const changed = (files || []).map((f) => String(f).replace(/\\/g, '/'));
  const navOf = (l) => l.nav || cfg.nav.file;
  const levels = cfg.levels.filter((l) => navOf(l) && changed.some((f) => under(f, l.paths) || f === navOf(l)));
  if (!levels.length) return null;
  const runs = levels.map((l) => walkOnce({ navFile: path.resolve(root, navOf(l)), level: l.name, root, fileTask: false, by }));
  // Done also needs every walkable node reachable from a spawn (harness/walkable-gate.mjs).
  const reach = reachGate(root, levels.map((l, k) => ({ level: l.name, navFile: path.resolve(root, navOf(l)), radius: runs[k].radius })));
  const message = [...runs.flatMap(walkLines), ...reach.lines].join('\n');
  return { ok: runs.every((r) => r.code === 0) && reach.ok, message, runs, reach: reach.results };
}

/** task done's call: null = nothing blocks; else the refusal { error, message }. Never throws. */
export function walkableAtDone(target, { agent = null } = {}) {
  let r = null;
  try {
    const cfg = worldConfig(REPO_ROOT);
    if (!cfg.exists || !cfg.levels.some((l) => l.nav || cfg.nav.file)) return null;
    const files = inLaneCopy() ? laneDiff()?.changed : [...(taskChanges(target.id, startedAt(target.id))?.files || [])];
    r = walkForFiles(files || [], { by: agent || target.role || 'task-done' });
  } catch (e) { console.warn(`[task done] note: the walk check did not run: ${e.message}`); return null; }
  if (!r) return null;
  if (r.ok) { console.log(r.message); return null; }
  emitEvent({ type: 'task.not_done', agent: agent || target.role, task: target.id, status: 'blocked',
    msg: `${target.id} not done yet: the walk check fails (${r.runs.filter((x) => x.code).map((x) => x.level).join(', ')})`
      .slice(0, 400) });
  return { error: 'walkable', message: `${target.id} is not done: the walk check fails.\n${r.message}\nFix the level (or its nav file),`
    + ' commit, and run task done again (npm run engine -- world walk runs the check).' };
}

/** What failed, by object: off points (spawns, must goals) and must goals no spawn reaches; 'walk' for the rest. */
function failedObjects(r) {
  const out = new Set();
  for (const p of r.points) if (!p.on && (p.kind === 'spawn' || p.must)) out.add(p.name);
  for (const q of r.pairs) if (q.must && !q.reachable) out.add(q.goal);
  if (!out.size && r.failures.length) out.add('walk');
  return [...out];
}

/**
 * A playthrough's start (harness/playthrough-run.mjs): ask the bridge for `nav`, walk it, turn failures into findings.
 * `send` and `addFinding` are the playthrough's own. Returns lines for the start's output ([] when it does not run).
 */
export function walkAtStart(m, { send, addFinding, runDir, waitSec = 30, root = REPO_ROOT }) {
  const cfg = worldConfig(root);
  if (!cfg.exists || !(m.caps || []).includes('nav')) return [];
  const file = path.join(runDir, 'nav.json');
  const a = send(m.box, 'nav', { file }, { waitSec });
  if (!a.ok) return [`Walk check: the game did not give its walk map: ${a.error}`];
  const named = cfg.levels.find((l) => l.name === a.level);
  const level = named?.name || a.level || (cfg.levels.length === 1 ? cfg.levels[0].name : 'playthrough');
  const r = walkOnce({ navFile: a.file || file, level, root, fileTask: false, by: 'playthrough' });
  if (r.status === 'error') return [`Walk check: ${r.error}`];
  for (const object of failedObjects(r)) {
    const why = r.failures.find((f) => f.includes(` ${object} `)) || r.failures[0];
    addFinding(m, { kind: 'blocker', sev: 'P1', check: 'walkable', object, title: `walk ${level}: ${why}`.slice(0, 300),
      detail: `bundle ${r.bundle}`, next: 'fix', by: 'harness', walkBundle: r.bundle }, null);
  }
  return walkLines(r).map((l) => `Walk check: ${l}`);
}
