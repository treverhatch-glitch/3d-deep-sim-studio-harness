#!/usr/bin/env node
/**
 * qa/protected-check.mjs — protected files (studio/protected.json) change only with the owner's
 * signed approval (harness/approve.mjs). Compares the branch with its base (the PR's base in CI, the
 * studio's branch in a lane copy, else origin/main). Not enforced until the base has an owner key.
 *
 * CI runs the BASE branch's copy of this file against the PR's checkout (STUDIO_PROTECT_ROOT), so a branch
 * can't weaken the check that judges it; locally it runs from the working copy, as a fast warning.
 *
 *   node qa/protected-check.mjs [--json]
 */
import { isMain } from '../harness/is-main.mjs';
import { checkProtected } from '../harness/approve.mjs';

if (isMain(import.meta.url)) {
  const r = checkProtected();
  if (process.argv.includes('--json')) console.log(JSON.stringify(r));
  if (r.note) console.error(`[protected] note: ${r.note}`);
  if (!r.ok) {
    console.error(`[protected] FAIL ${r.why}:`);
    for (const c of r.changes) console.error(`  ${c.path}`);
    // Replace refs or grafts in the git folder (harness/gate-env.mjs gitRedirects): git can't be trusted here.
    if (r.redirect) {
      console.error(
        '[protected] Fix: list them with git replace -l (and .git/info/grafts); remove each with git replace -d <sha> and delete the grafts file. Nothing in a studio needs them.',
      );
      process.exit(1);
    }
    console.error(
      '[protected] Only the owner can approve these: on the owner\'s machine, npm run approve -- protected --note "why", then commit the approval file. An agent should hand the task back instead of working around it.',
    );
    process.exit(1);
  }
  console.log(`[protected] ${r.enforced ? 'PASS' : 'note'}: ${r.why}`);
}
