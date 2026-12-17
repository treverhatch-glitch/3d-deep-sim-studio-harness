/**
 * harness/rules-red-verdict.mjs — the verdict on a red rules part, with the failing test names. Pure.
 *   stop       (default) the train stops on this red. Also when the red names no test (reason red_without_test_names);
 *   known-red  every failing test is already red on the target branch (the target-red record);
 *   flaky      every failing test is on the studio's flaky list (the active quarantine entries).
 * A test on both lists counts for known-red first. The result also says which list each test matched, so a reader
 * sees why the train went on. redListsOf reads the two lists from a studio root; verdictLine and noteRedVerdict
 * print the one log line and write the signal rules_red_verdict.
 */
import path from 'node:path';
import { readJson } from './fsafe.mjs';
import { signal as defaultSignal } from './signals.mjs';

/** At most this many failing test names go into the line and the signal. */
export const MAX_NAMES = 20;

const norm = (t) => String(t || '').trim();
/** Same test: equal, or one is the other with a dotted prefix (Namespace.Class.Method against Class.Method). */
const sameTest = (a, b) => a === b || a.endsWith(`.${b}`) || b.endsWith(`.${a}`);
const listed = (name, list) => list.some((x) => sameTest(name, x));

/**
 * failingTests: names of the failed tests; knownRed, flaky: lists (arrays or sets) of names. Returns
 * { verdict, reason, why, failingTests (at most 20), total, matched: { 'known-red': [], flaky: [] }, lists: { name: list } }.
 */
export function classifyRedRulesPart({ failingTests = [], knownRedSet = [], flakySet = [] } = {}) {
  const names = [...new Set((Array.isArray(failingTests) ? failingTests : []).map(norm).filter(Boolean))];
  const known = [...knownRedSet].map(norm).filter(Boolean);
  const flaky = [...flakySet].map(norm).filter(Boolean);
  const out = { total: names.length, failingTests: names.slice(0, MAX_NAMES), matched: { 'known-red': [], flaky: [] }, lists: {} };
  if (!names.length) return { ...out, verdict: 'stop', reason: 'red_without_test_names', why: 'the red names no failing test' };
  for (const n of names) {
    if (listed(n, known)) { out.matched['known-red'].push(n); out.lists[n] = 'known-red'; }
    else if (listed(n, flaky)) { out.matched.flaky.push(n); out.lists[n] = 'flaky'; }
  }
  const [k, f] = [out.matched['known-red'].length, out.matched.flaky.length];
  if (k === names.length) {
    return { ...out, verdict: 'known-red', reason: 'all_known_red', why: `all ${k} failing test(s) are already red on the target` };
  }
  if (f === names.length) {
    return { ...out, verdict: 'flaky', reason: 'all_flaky', why: `all ${f} failing test(s) are on the flaky list` };
  }
  const open = names.length - k - f;
  return { ...out, verdict: 'stop', reason: 'unlisted_failures', why: `${open} of ${names.length} failing test(s) are on neither list` };
}

/** The two lists of a studio root: { knownRed, flaky } (arrays of names; an unreadable file is an empty list). */
export function redListsOf(root, engine = 'unity') {
  const tr = readJson(path.join(root, '.studio', 'engine', `${engine}-target-red.json`), {});
  const knownRed = (Array.isArray(tr?.reds) ? tr.reds : []).flatMap((r) => (Array.isArray(r?.tests) ? r.tests : []));
  const q = readJson(path.join(root, 'studio', 'quarantine.json'), []);
  const entries = Array.isArray(q) ? q : Array.isArray(q?.tests) ? q.tests : [];
  const flaky = entries.filter((e) => e && typeof e.test === 'string' && (!e.status || e.status === 'active')).map((e) => e.test);
  return { knownRed: knownRed.map(String), flaky };
}

/** The one log line of a verdict. part: the part's filter. */
export function verdictLine({ engine = 'engine', part = '', result: r }) {
  const names = r.failingTests.slice(0, 3).join(', ');
  const more = r.total > 3 ? ` and ${r.total - 3} more` : '';
  const shown = r.total ? `${names}${more}` : 'no test names';
  return `[${engine}] rules part ${part} red: verdict ${r.verdict} (${r.reason}): ${shown}; ${r.why}`;
}

/** Prints the line (deps.log, default stderr) and writes signal rules_red_verdict. Returns the verdict result. */
export function noteRedVerdict({ engine, train = '', part = '', result }, deps = {}) {
  (deps.log || ((m) => console.error(m)))(verdictLine({ engine, part, result }));
  const meta = { engine, train, part, verdict: result.verdict, why: result.reason, failingTests: result.failingTests, total: result.total };
  (deps.signal || defaultSignal)('rules_red_verdict', meta, { msg: `rules part ${part} red: ${result.verdict}`, emit: deps.emit });
  return result;
}
