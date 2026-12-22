/**
 * harness/core-review.mjs: which tasks need a reviewer from another model family, and which approving review notes count
 * as cross-family. A `system` task always needs one; a `change` or `bug` needs one when it touches an engine project's
 * core folders (harness/engine-facts.mjs corePaths). A change to harness/ is tier C (tiers.mjs): it lands only after the
 * owner releases it, so it is not asked for a second approval here. Pure: no I/O.
 */
import { enginesCorePaths } from './engine-facts.mjs';
import { modelFamily } from './families.mjs';
import { sameFamilyAccepted } from './review-family.mjs';

/** True when a task of `type` touching `files` (repo-relative, any slash) needs a cross-family approval. */
export function needsCrossFamilyReview(type, files = []) {
  if (type === 'system') return true;
  if (type !== 'change' && type !== 'bug') return false;
  const core = enginesCorePaths();
  return files.some((f) => { const p = `/${String(f).replace(/\\/g, '/')}`; return core.some((c) => p.includes(`/${c}`)); });
}

/** The approving notes that count: the reviewer's family differs from the implementer's (or the same-family rule). */
export function crossFamilyApprovals(approving, implementer) {
  return approving.filter((t) => {
    const rev = (t.match(/model-family\s*:\s*(\S+)/i) || [])[1];
    const impl = (implementer ? modelFamily(implementer) : null) || (t.match(/implementer-family\s*:\s*(\S+)/i) || [])[1];
    // The same-family line counts only while no other family is configured (harness/review-family.mjs).
    if (rev && impl && modelFamily(rev) === modelFamily(impl) && sameFamilyAccepted(t, impl)) return true;
    return Boolean(rev && impl && modelFamily(rev) !== modelFamily(impl) && modelFamily(rev) !== 'unknown');
  });
}
