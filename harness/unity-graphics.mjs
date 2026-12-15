/**
 * harness/unity-graphics.mjs — the graphics split of the Unity gate (harness/unity.mjs re-exports it): the test
 * categories that need a real graphics device, the headless and device -testCategory values, the run hints, the
 * judging of failures against the flaky list, and the merge of a split platform's two halves.
 */
import { flakyMatcher } from './engine-flakes.mjs';
import { readTextOrNull as read } from './helpers.mjs';

/** The test categories that need a real graphics device. FullVisual is the new tag; Graphics stays valid during the move. */
export const GRAPHICS_CATEGORIES = ['FullVisual', 'Graphics'];
/**
 * The -testCategory of the headless start: the graphics categories the project uses, each excluded ("!Graphics" for a
 * project tagged only Graphics, as before; "!FullVisual;!Graphics" once both tags are in it).
 */
export const headlessCategory = (cats = GRAPHICS_CATEGORIES) => cats.map((c) => `!${c}`).join(';');
/** The -testCategory of the graphics start: the graphics categories the project uses ("Graphics", "FullVisual;Graphics"). */
export const graphicsCategory = (cats = GRAPHICS_CATEGORIES) => cats.join(';');

/** The graphics categories some test of the given sources ({ EditMode, PlayMode } files) is tagged with, in
 * GRAPHICS_CATEGORIES order (none: the legacy one). */
export function graphicsCategoriesOf(sources) {
  const text = [...sources.EditMode, ...sources.PlayMode]
    .map((f) => (read(f) || '').replace(/\/\*[\s\S]*?\*\//g, ' ').replace(/(^|[^:"])\/\/[^\n]*/g, '$1'))
    .join('\n');
  const found = GRAPHICS_CATEGORIES.filter((c) => new RegExp(`\\bCategory\\s*\\(\\s*"${c}"\\s*\\)`).test(text));
  return found.length ? found : ['Graphics'];
}

/** For a land script, as keys of the run hints: the split's on|off and the categories of the graphics start (not wired here). */
export function graphicsSplitHint(split) {
  return { graphicsSplit: split?.on ? 'on' : 'off', graphicsCategories: (split?.categories || GRAPHICS_CATEGORIES).slice() };
}

/**
 * A run's failing tests judged against engines.<x>.flakyTests (a full name, or a prefix ending in *). Pure: { red, real, flaky }.
 * A failure on a listed test is flaky; red only on a real failure. Failures are names or { name } objects.
 */
export function judgeFailures({ failures = [], flakyTests = [] } = {}) {
  const isFlaky = flakyMatcher(flakyTests);
  const list = Array.isArray(failures) ? failures : [];
  const names = [...new Set(list.map((f) => (typeof f === 'string' ? f : f?.name)).filter(Boolean))];
  const flaky = names.filter((n) => isFlaky(n));
  const real = names.filter((n) => !isFlaky(n));
  return { red: real.length > 0, real, flaky };
}

const sumResults = (rs) => {
  const ok = rs.filter(Boolean);
  if (!ok.length) return null;
  const sum = (k) => ok.reduce((n, r) => n + r[k], 0);
  return {
    total: sum('total'),
    passed: sum('passed'),
    failed: sum('failed'),
    skipped: sum('skipped'),
    result: ok.some((r) => r.failed) ? 'Failed' : 'Passed',
    failures: ok.flatMap((r) => r.failures),
  };
};

/**
 * Two halves of a split platform as one run: the failures of both halves are kept (`results.failures`, one `problems` line each,
 * the same lines judgeRun writes for a non-split run), so every caller judges both halves by the same names.
 */
export function mergeSplitHalves(platform, a, b, { allowEmpty = false } = {}) {
  const results = sumResults([a.results, b.results]);
  const problems = [...a.problems, ...b.problems].filter((x) => !/: no test ran: /.test(x));
  const proof = [...(a.proof || []), ...(b.proof || [])].filter((x) => x.kind !== 'empty-run');
  if (results && !results.total && !allowEmpty) {
    problems.push(`${platform}: no test ran: an empty run is not a check`);
    proof.push({ kind: 'empty-run', text: `${platform}: no test ran in either start: an empty run is not a check` });
  }
  if (!a.results && !b.results) problems.push(`${platform}: no test results written`);
  return {
    ok: problems.length === 0,
    platform,
    results,
    problems: [...new Set(problems)],
    proof,
    log: `${a.log}\n${b.log}`,
    graphics: { headless: a.results, device: b.results },
  };
}
