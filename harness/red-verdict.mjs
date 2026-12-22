/**
 * harness/red-verdict.mjs — how every stage of a run reads the one judge of failing tests (harness/pipelines/train-verify/
 * core.mjs, where judgeRed and judgeRun are described). A quarantined test's failure never holds a train, starts a bisect
 * or reverts a lane, whatever the land script does with the list; any other failure in the same stage is still red.
 *   judgeStage(r, o)         one editor stage's parsed results: the quarantined failures taken out
 *   judgePost(a, r, report)  a post-land run's result, before the verify loop sees it
 *   postEnd(c, step, r)      how a post-land check ends when no lane can be told guilty: quarantinedEnd (nobody can tell
 *                            whether other tests are red too), flakyEnd (red twice on listed flaky tests alone)
 *   postQuarantine(...)      the variables that tell a post-land run which tests are quarantined
 *   flakyNames(list)         is a test on this flaky list?
 */
import { judgeRed, judgeRun, noteLooseMatches, wholeList } from './pipelines/train-verify/core.mjs';
import { nameRule, testMatcher } from './pipelines/train-verify/names.mjs';
import { noteTimes } from './pipelines/train-verify/post-land.mjs';
import { activeQuarantine, quarantineEnv } from './engine-quarantine.mjs';
import { alert, saveState } from './two-phase-state.mjs';
import { holdTrains } from './two-phase-revert.mjs';

export { judgeRed, judgeRun, noteLooseMatches, wholeList, nameRule, testMatcher };
export { redSaid } from './pipelines/train-verify/facts.mjs';
export { conflictEnd, inheritVerdict, postNames, rankedStep, stepLimit, stepMinutes } from './pipelines/train-verify/post-land.mjs';

export const flakyNames = (list) => { const match = testMatcher(list); return (test) => Boolean(match(test)); };

const quarantineNames = (root, engine, env) => [...new Set([...activeQuarantine(root, engine).map((e) => e.test),
  ...String(env?.STUDIO_QUARANTINE || '').split(';').map((x) => x.trim())])].filter(Boolean);

/**
 * One stage's judged results file ({ platform, ok, results: { failed, failures: [{ name }] }, problems, proof }) with the
 * quarantined failures taken out: r itself when there is none. Green only when nothing else is wrong with the stage and
 * the file names every failure it counts. `quarantined`: what was taken out, so that nobody keeps the run as a clean pass.
 */
export function judgeStage(r, { root, engine, train = '', env = process.env, emit } = {}) {
  const failures = r?.results?.failures || [];
  if (!r || r.ok || r.busy || r.notRun || !failures.length) return r;
  const whole = r.results.failed === failures.length;
  const v = judgeRun({ root, engine, train, stage: String(r.platform || 'stage'), failures, whole,
    names: quarantineNames(root, engine, env), ...(emit ? { emit } : {}) });
  if (!v.quarantined.length) return r;
  const out = new Set(v.quarantined.map((q) => q.test));
  process.stderr.write(`[red-verdict] ${r.platform}: left out as quarantined: ${[...out].slice(0, 5).join(', ')}\n`);
  const theirs = (line) => [...out].some((n) => String(line).startsWith(`${r.platform}: ${n} failed: `));
  const problems = r.problems.filter((x) => !theirs(x));
  const left = failures.filter((f) => !out.has(String(f.name).trim()));
  const results = { ...r.results, failures: left, failed: Math.max(0, r.results.failed - (failures.length - left.length)) };
  return { ...r, ok: problems.length === 0 && results.failed === 0, problems, results, quarantined: v.quarantined,
    proof: (r.proof || []).filter((x) => !(x.kind === 'test-failed' && theirs(x.text))) };
}

/** Stages of a post-land report that are tests; a red in any other one (the build) is no test's. */
const TEST_STAGE = /^(?:play|edit|test|rules|graphics|smoke)/;

/**
 * A red post-land result as the verify loop may see it. Only quarantined tests red: pass when they are known to be all its
 * failures, else no answer (`unproven`: quarantinedEnd). Others red too: red on those alone, listed flaky ones left out (a
 * bisect of a flaky test blames a lane at random). Red on flaky tests alone: flakyOnly. facts: what the run says of each
 * test. report: verdictOf's reading of the script's report, whose failures count as all of them; land: the land run's result.
 */
export function judgePost(a, r, report = null, land = null) {
  if (r.status !== 'red' || !r.failures?.length) return r;
  const { root, engine, id, label = 'tip', env, log = () => {} } = a;
  const v = judgeRun({ root, engine, train: id, stage: `post-land-${label}`, failures: r.failures, run: { ...land, text: r.text },
    whole: Boolean(report?.failures?.length), names: quarantineNames(root, engine, env) });
  const red = land?.failureFacts ? { ...r, facts: land.failureFacts } : r;
  const alsoRed = (r.redStages || []).filter((s) => !TEST_STAGE.test(s));
  const others = v.blocking.length + v.knownRed.length > 0 || alsoRed.length > 0;
  const flaky = v.flaky.map((x) => x.test);
  if (others && flaky.length) log(`post-land run of ${label}: flaky test(s) left out of the search: ${flaky.slice(0, 3).join(', ')}`);
  const out = new Set([...v.quarantined.map((q) => q.test), ...(others ? flaky : [])]);
  const only = !others && flaky.length ? { flakyOnly: true } : {};
  if (!out.size) return { ...red, ...only };
  const rest = { ...red, ...only, failures: r.failures.filter((n) => !out.has(String(n).trim())) };
  if (!v.quarantined.length) return rest;
  rest.quarantined = v.quarantined;
  const said = v.quarantined.map((q) => q.test).slice(0, 3).join(', ');
  if (!v.quarantinedOnly || alsoRed.length) {
    log(`post-land run of ${label}: quarantined test(s) left out of the red: ${said}`);
    return rest;
  }
  log(`post-land run of ${label}: red only on quarantined test(s) (${said}): ${v.why}`);
  return v.pass ? { ...rest, status: 'pass', redStages: [] } : { ...rest, status: 'infra', why: v.why, unproven: v.list || 'unknown' };
}

/** How often one tip may answer "only quarantined tests, but perhaps not all" before the trains hold with an alert. */
const UNPROVEN_MAX = 2;

/**
 * The end of a tick whose run (judgePost's, with `unproven`) was red only on quarantined tests that may not be all its
 * failures; null: no answer yet, the next train asks again. The tip, no sign of another failure, and an open fix task for
 * every test: the trains go on, the record stays red and the landings unverified. Else, the second time: a named hold.
 */
export function quarantinedEnd(c, step, r) {
  const { root, engine, st, tip, n, cfg, id, log } = c;
  const tests = r.quarantined.map((q) => q.test);
  const task = r.quarantined.every((q) => q.fixTask) ? r.quarantined[0].fixTask : null;
  const settle = step.k === n && r.unproven === 'unknown' && Boolean(task);
  st.verify.unproven = (st.verify.unproven || 0) + 1;
  if (!settle && st.verify.unproven < UNPROVEN_MAX) return null;
  if (step.k === n) {
    const at = new Date().toISOString();
    st.verify.results.push({ k: n, commit: tip, status: 'red', failures: tests, redStages: r.redStages || [], at });
  }
  Object.assign(st.verify, { terminated: true, open: false, verdict: 'red' });
  const why = `the post-land check of ${String(tip).slice(0, 8)}: ${r.why} (${tests.slice(0, 3).join(', ')})`;
  if (!settle) {
    const said = `${why}, ${st.verify.unproven} times: read the run's log for a failure it does not name`;
    const hold = { kind: 'quarantine-unproven', tip, why: said, tests: tests.slice(0, 10) };
    return { go: false, message: holdTrains(root, engine, st, hold, { cfg, check: id }) };
  }
  st.verify.quarantined = { task, tests };
  saveState(root, engine, st);
  const m = `${why}; fix task ${task} is open, so the trains go on and ${st.entries.length} landing(s) stay unverified`;
  log(m);
  alert(root, engine, 'quarantine-unproven', 'warn', m, { tip, tests: tests.slice(0, 10), task }, true);
  return { go: true, quarantined: true, task, tests };
}

/**
 * The end of a check whose tip was red twice on listed flaky tests and on nothing else; null before that. No bisect: the
 * record stays red and acknowledged, the landings stay unverified, the trains go on and one alert names the tests.
 */
function flakyEnd(c, step, r) {
  const { root, engine, st, tip, n, log } = c;
  if (step.k !== n || !r.flakyOnly || !st.verify.results.some((x) => x.k === n && x.status === 'red')) return null;
  const tests = r.failures.slice(0, 10);
  const at = new Date().toISOString();
  st.verify.results.push({ k: n, commit: tip, status: 'red', failures: r.failures.slice(0, 50), redStages: r.redStages || [], at });
  const why = `red twice on listed flaky test(s) alone (${tests.slice(0, 3).join(', ')})`;
  Object.assign(st.verify, { terminated: true, open: false, verdict: 'red', acknowledged: { by: `${engine}-train`, at, why, tests } });
  saveState(root, engine, st);
  const m = `the post-land check of ${String(tip).slice(0, 8)} is ${why}: no bisect, no lane is blamed; the trains go on and `
    + `${st.entries.length} landing(s) stay unverified. Fix the test(s) or quarantine them with a fix task`;
  log(m);
  alert(root, engine, 'flaky-red', 'warn', m, { tip, tests }, true);
  return { go: true, flaky: true, tests };
}

/** After each run of the check: what it measured is kept, a cut by-name step turns names off, and the end when there is one. */
export function postEnd(c, step, r) {
  noteTimes(c.st.verify, r);
  if (r.status === 'infra' && step.k !== c.n && !c.st.verify.nameCut && /timed out after/.test(String(r.why))) {
    c.st.verify.nameCut = true;
    c.log('a by-name bisect step ran past its limit: the land script runs more than the named tests, so the next steps run whole');
  }
  return r.unproven ? quarantinedEnd(c, step, r) : flakyEnd(c, step, r);
}

/** What a post-land run is told of the quarantine; {} when nothing is quarantined. named: the run has a filter of its own. */
export const postQuarantine = (root, engine, named = []) => quarantineEnv(root, engine,
  activeQuarantine(root, engine).map((e) => e.test), named.length > 0);
