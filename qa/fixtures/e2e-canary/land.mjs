/**
 * qa/fixtures/e2e-canary/land.mjs — the land script of qa/verify-e2e-canary.mjs's game. No editor: it merges the lane in the
 * gate's worktree and answers as harness/land-contract.mjs asks. STUDIO_LAND_ONLY=pre-land: lands and defers the build.
 * post-land: lands nothing, and its one red is the test the game has in quarantine, so the run's judge has to say so.
 *   node land.mjs <gate worktree> <branch>
 */
import { spawnSync } from 'node:child_process';

const [gate, branch] = process.argv.slice(2);
const only = process.env.STUDIO_LAND_ONLY || '';
if (only === 'post-land') {
  console.log('  Failed Game.Tests.Wear.Rain [3 ms]\n  Error Message:\n   Expected: 1');
  console.log('Failed!  - Failed:     1, Passed:     9, Skipped:     0, Total:    10');
  console.log('[post-land] red');
  process.exitCode = 1;
} else {
  const r = spawnSync('git', ['merge', '--no-ff', '-m', 'land', `refs/heads/${branch}`], { cwd: gate, encoding: 'utf8', windowsHide: true });
  console.log(r.status === 0 ? `landed ${branch}` : `conflict: ${r.stdout}${r.stderr}`);
  if (r.status === 0 && only === 'pre-land') console.log('[post-land] deferred build');
  process.exitCode = r.status === 0 ? 0 : 1;
}
