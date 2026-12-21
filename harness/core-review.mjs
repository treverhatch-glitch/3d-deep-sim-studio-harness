/**
 * harness/core-review.mjs — NGS-7 (PR-01, INV-7.2): which tasks need a reviewer from another model family, and which
 * approving review notes count as cross-family. A `system` task always needs one; a `change` or `bug` needs one when
 * it touches Assets/Core/, Assets/Sim/ or harness/ (the code everything else stands on). Pure: no I/O.
 */
import { modelFamily } from './families.mjs';
import { sameFamilyAccepted } from './review-family.mjs';

/** Paths whose change needs an independent reviewer from a different model family. */
export const CORE_PATH_RE = /(^|\/)Assets\/(Core|Sim)\/|^harness\//;

/** True when a task of `type` touching `files` (repo-relative, any slash) needs a cross-family approval. */
export function needsCrossFamilyReview(type, files = []) {
  if (type === 'system') return true;
  if (type !== 'change' && type !== 'bug') return false;
  return files.some((f) => CORE_PATH_RE.test(String(f).replace(/\\/g, '/')));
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
