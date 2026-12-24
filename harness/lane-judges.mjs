/**
 * harness/lane-judges.mjs — what judges a game is read-only to the session that builds it (docs/HOLDOUT.md): the recorded games, the
 * program that plays them, and the tests the target branch already has. A builder adds a test file, records a changed rule with the
 * command for it, or hands the task back; it does not edit its own exam. The land looks again (harness/land-kept.mjs), as a shell
 * can write where an edit tool may not.
 */
import path from 'node:path';
import { isBuilderSession } from './holdout-dir.mjs';
import { gitText, slash } from './helpers.mjs';

const RECORDED = /(^|\/)engine\/[^/]+\/golden\.json$|(^|\/)golden\.json$/;
const PLAYER = /(^|\/)tools\/(SimCli\/|Sim(Tests)?\/[^/]+\.csproj$)|(^|\/)src\/kit\/bridge\.ts$/;
const BUILD = /(^|\/)engine\/[^_][^/]*\/(?:.*\/)?(?:tsconfig\.json|vite\.config\.ts|package(?:-lock)?\.json)$/;
const TESTS = /(^|\/)(Assets\/Tests|tools\/(SimTests|EditorTests))\/.+\.(cs|asmdef)$|(^|\/)tests\/(sim|unit|play)\/.+\.test\.ts$/;

/** Does the branch lands go to have this file? */
const onTarget = (file, git) => ['main', 'port/main']
  .some((b) => git(path.dirname(file), 'cat-file', '-t', `refs/heads/${b}:./${path.basename(file)}`));

export function judgeEdit(tool, input = {}, { env = process.env, dir, git = gitText } = {}) {
  if (!/^(Edit|Write|MultiEdit|NotebookEdit)$/.test(String(tool || '')) || !isBuilderSession(dir, env)) return null;
  if (/^tester$/i.test(env.STUDIO_ROLE || '')) return null;
  const file = path.resolve(dir, String(input.file_path || input.notebook_path || input.path || ''));
  const rel = slash(file);
  const why = RECORDED.test(rel) ? 'the recorded games change only by playing them: node harness/sim-gates.mjs golden <project> --update,'
    + ' with a Golden-Reason: line in the commit'
    : PLAYER.test(rel) ? 'it plays the game for the rules checks'
      : BUILD.test(rel) && onTarget(file, git) ? 'it says how the game and its checks are built, and which packages it has'
      : TESTS.test(rel) && onTarget(file, git) ? 'the target branch has this test already: add a new test file beside it' : '';
  if (!why) return null;
  return { hookSpecificOutput: { hookEventName: 'PreToolUse', permissionDecision: 'deny', permissionDecisionReason:
    `${path.basename(file)} judges this work, so a builder does not edit it: ${why}. If it is wrong, hand the task back and say why `
    + '(npm run task -- pause).' } };
}
