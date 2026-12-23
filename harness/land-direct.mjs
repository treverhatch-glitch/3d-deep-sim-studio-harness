/**
 * harness/land-direct.mjs — what a land that no train started is asked first (task done with no --train, unity-gate by hand).
 * The merge train judges its lanes at the queue door; without these checks the short way in would be the way round them.
 *   beforeLand   a studio/game.json nobody can read is an error, never "nothing to run"; --no-op needs a branch with no commits
 *   heldLane     a lane that weakens a test, or changes the recorded games without a reason, waits for the owner
 */
import fs from 'node:fs';
import path from 'node:path';
import { readJson } from './fsafe.mjs';
import { gitOut } from './helpers.mjs';

const plain = (s) => typeof s === 'string' && /^[A-Za-z0-9][A-Za-z0-9._/-]*$/.test(s) && !s.includes('..');
const no = (status, why) => ({ status, ok: false, code: null, why });

/** Why studio/game.json cannot be read; '' when it can, or when there is none. */
export function configProblem(root) {
  let text;
  try { text = fs.readFileSync(path.join(root, 'studio', 'game.json'), 'utf8'); } catch (e) {
    return e.code === 'ENOENT' ? '' : `studio/game.json cannot be read (${e.code || e.message})`;
  }
  try {
    const v = JSON.parse(text.replace(/^\uFEFF/, ''));
    return v && typeof v === 'object' && !Array.isArray(v) ? '' : 'studio/game.json is not a JSON object';
  } catch (e) { return `studio/game.json is not valid JSON (${e.message})`; }
}

/** How many commits the branch has that the target does not; null when nobody can tell (no branch, no target). */
function commitsToLand({ root, engine, branch }) {
  const cfg = readJson(path.join(root, 'studio', 'game.json'))?.engines?.[engine] || {}; // with or without a land command
  if (!plain(branch) || !plain(cfg.target)) return null;
  const at = [cfg.cwd, cfg.folder].filter((d) => typeof d === 'string' && d.trim()).map((d) => path.resolve(root, d))
    .find((d) => fs.existsSync(d)) || root;
  const n = gitOut(at, 'rev-list', '--count', `refs/heads/${cfg.target}..refs/heads/${branch}`);
  return /^\d+$/.test(n) ? Number(n) : null;
}

/** The gate's answer when it is known before anything runs, else null. */
export function beforeLand({ root, engine, task, noop, branch }) {
  const broken = configProblem(root);
  if (broken) return no('error', `${broken}: nobody can tell how ${engine} work lands until it is fixed`);
  if (!noop) return null;
  const n = commitsToLand({ root, engine, branch });
  if (!n) return { status: 'skipped', ok: true, noop: true, why: `${task} has nothing to land (--no-op)` };
  return no('held', `${task} is said to be a no-op, but ${branch} has ${n} commit(s) that the target does not have: land them, `
    + 'or delete the branch first');
}

/** '' when the land moved its target, else what task done says: the gate passed and nothing shows that the work is there. */
export const notLandedText = (id, engine, u) => (u.targetMoved ? '' : `${id} is not done: `
  + `nothing shows that it landed (${u.status === 'skipped' ? u.why
  : `engines.${engine}.target is not set in studio/game.json, or names no branch`}). Fix that and run task done again; a task with `
  + 'nothing to land closes with --no-op "<why>".');

/** The refusal for the first branch that is held for the owner, else null. */
export async function heldLane({ root, cfg, cwd, folder, task, branches }) {
  if (!plain(cfg.target)) return null;
  const { weakeningOf } = await import('./engine-weakening.mjs'); // it imports the engine modules, which import the gate
  const repo = gitOut(cwd, 'rev-parse', '--show-toplevel');
  for (const branch of branches.filter(plain)) {
    const head = gitOut(cwd, 'rev-parse', '--verify', '--quiet', `refs/heads/${branch}^{commit}`);
    const weak = head && weakeningOf({ cfg, repo, folder, target: cfg.target }, { task, branch, head }, { root });
    if (weak) {
      return no('held', `${branch} is held for the owner: ${weak}. Put it back as it was, or queue it (npm run task -- done <ID> `
        + '--train) and let the owner release it (npm run task -- train release <ID>)');
    }
  }
  return null;
}
