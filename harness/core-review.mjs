/**
 * harness/core-review.mjs: which tasks need a reviewer from another model family, and which approving review notes count
 * as cross-family and as having seen the whole diff. A `system` task always needs one; a `change` or `bug` needs one when
 * it touches an engine project's core folders (harness/engine-facts.mjs corePaths). A change to harness/ is tier C
 * (tiers.mjs): it lands only after the owner releases it, so it is not asked for a second approval here. Pure: no I/O.
 */
import { enginesCorePaths } from './engine-facts.mjs';
import { modelFamily } from './families.mjs';
import { sameFamilyAccepted } from './review-family.mjs';
import { coverageOf, toReview } from './review-parts.mjs';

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

/** The arguments of the git command that lists the files of a task's commits, one name a line. */
export const taskFilesArgs = (id) => ['log', '-n3000', '--format=', '--name-only', '--extended-regexp',
  `--grep=^Studio-Task:(.*[ ,])?${id}([^0-9]|$)`];

/**
 * What a note's reviewer did not see, or '': its `Reviewed: <n> of <m> files` line, held against git's own list of the
 * task's files when that is given (text, a name a line). No such line: '' (a note written before the line existed).
 */
export function unseen(text, gitFiles = '') {
  const c = coverageOf(text);
  if (!c) return '';
  const rest = 'split the task, or review the rest';
  if (gitFiles === null) return `the review's coverage could not be compared with git's list of the task's files: ${rest}`;
  const files = Math.max(c.files, toReview(gitFiles.split(/\r?\n/)).length);
  if (c.seen < files) return `the review saw ${c.seen} of ${files} files: ${rest}`;
  return c.kbSent < c.kb ? `the review saw ${c.kbSent} of ${c.kb} KB: ${rest}` : '';
}
/** Did the reviewer see the whole diff? */
export const wholeDiff = (text, gitFiles = '') => !unseen(text, gitFiles);

/** The approving notes whose reviewer saw the whole diff, and why the first of the others does not count ('' when all do). */
export function wholeApprovals(approving, gitFiles = '') {
  return { whole: approving.filter((t) => wholeDiff(t, gitFiles)), partial: approving.map((t) => unseen(t, gitFiles)).find(Boolean) || '' };
}
