/**
 * harness/lane-precheck.mjs — `task done` for work on the game: what the train would refuse anyway and a few seconds can
 * tell: work that is not committed, a rules test that is red on this very commit, old recorded games, a Golden-Reason that is
 * not enough. The train judges all of it again; this only saves the agent a round. '' or why the work is not ready.
 */
import fs from 'node:fs';
import path from 'node:path';
import { engineLaneDir } from './engine-lane.mjs';
import { engineRepo, engineTarget } from './engine-tracks.mjs';
import { goldenProblems } from './engine-weakening.mjs';
import { editorOf } from './engines/editor.mjs';
import { projectOf } from './engines/project.mjs';
import { cut, git, slash, stdoutOf } from './helpers.mjs';
import { mainRoot } from './main-root.mjs';
import { simGate } from './sim-gates.mjs';

export function lanePrecheck(id, engine, { root = mainRoot() } = {}) {
  const dir = engineLaneDir(id, root);
  const repo = engineRepo(engine, { root });
  const { cfg } = engineTarget(engine, { root });
  if (!repo || !cfg?.target || !fs.existsSync(path.join(dir, '.git'))) return '';
  const where = slash(path.relative(root, dir));
  const open = stdoutOf(git(dir, 'status', '--porcelain'))
    .split('\n')
    .filter(Boolean);
  if (open.length) return `${open.length} file(s) in ${where} are not committed (${cut(open[0].slice(3), 80)}): commit or remove them`;
  const reasons = goldenProblems(repo, cfg.target, 'HEAD', dir);
  if (reasons.length) return `${reasons[0]}. Amend that commit's message`;
  const bare = projectOf(engine).writeIds(dir, { check: true });
  if (bare.length)
    return `${bare.length} file(s) have no .meta (${bare[0]}): node harness/engines/unity/meta.mjs ${where}, and commit them`;
  if (!fs.existsSync(path.join(dir, 'tools', 'SimTests'))) return '';
  const sim = editorOf(engine).sim(dir, { log: () => {} });
  // No .NET here is the machine's want, not the work's: the train says it.
  if (!sim.ok && !/\.NET isn't installed/.test(sim.problems[0]))
    return `the rules tests are red on this commit: ${cut(sim.problems.join('; '), 400)}`;
  if (!sim.ok || !fs.existsSync(path.join(dir, 'golden.json'))) return '';
  const golden = simGate('golden', dir);
  return golden.ok ? '' : cut(golden.problems[0], 400);
}
