/**
 * harness/owed-tests.mjs — a lane handed back for its own red owes the tests that were red: it gets no seat in a train
 * until they are green by name with it on the target (.studio/train/<x>-owes.json, { <task>: { tests, head, train, ... } }).
 *   ownCodeBack   writes what the lane owes and returns the brief for its builder: names, messages, log
 *   owedDoor      the queue door's step: green clears the debt, red refuses. A by-name run that gives no answer refuses
 *                 once with the reason, then the lane lands alone, on a complete run that holds the tests; so does, at
 *                 once, a studio with no by-name run and a hand-in with --again. One alert says so
 *   owedLines     the lines of `train status`
 */
import path from 'node:path';
import { readJson, writeJson } from './fsafe.mjs';
import { emitEvent } from './event.mjs';
import { activeQuarantine } from './engine-quarantine.mjs';
import { nameFilter, outsideTrain, runRulesAt } from './engine-rules.mjs';
import { redOf } from './eject-evidence.mjs';
import { flakyNames } from './red-verdict.mjs';

const KEEP_DAYS = 14;
const TESTS_MAX = 40;
const UNJUDGED_MAX = 2;
const file = (root, engine) => path.join(root, '.studio', 'train', `${engine}-owes.json`);
export const owesOf = (root, engine) => readJson(file(root, engine), {}) || {};

function save(root, engine, edit) {
  const all = owesOf(root, engine);
  edit(all);
  const live = Object.entries(all).filter(([, r]) => Date.now() - Date.parse(r.at) <= KEEP_DAYS * 86400000);
  writeJson(file(root, engine), Object.fromEntries(live));
}

const listed = (tests) => `${tests.slice(0, 5).join(', ')}${tests.length > 5 ? `, ... (${tests.length})` : ''}`;

/**
 * lane: { task, head }; tests: the red tests it owns (null: the red of that train). The brief starts on a new line; '' when
 * nothing is owed: no test named, or a playthrough's red (its steps are no tests a runner takes by name).
 */
export function ownCodeBack(root, engine, { train, lane, tests = null, cause = null }) {
  const red = redOf(root, engine);
  const mine = red?.train === train ? red : null;
  const owed = (tests || mine?.tests || []).slice(0, TESTS_MAX);
  if (!owed.length || cause === 'playthrough') return '';
  const at = new Date().toISOString();
  const rec = { tests: owed, head: lane.head || null, train, stage: mine?.stage || '', log: mine?.log || null, at };
  try { save(root, engine, (all) => { all[lane.task] = rec; }); } catch (e) {
    process.stderr.write(`[owed-tests] ${lane.task}'s owed tests were not kept: ${e.message}\n`);
  }
  return `\nRed: ${listed(owed)}.${mine?.messages?.length ? `\nThey say: ${mine.messages.join('; ')}.` : ''}`
    + `${mine?.log ? `\nIts log: ${mine.log}.` : ''}`
    + `\nIt owes these test(s): task done ${lane.task} --train queues it only once they are green by name.`;
}

/** A lane landed: it owes nothing. */
export function clearOwes(root, engine, task) {
  if (owesOf(root, engine)[task]) save(root, engine, (all) => { delete all[task]; });
}

/** The runs that can judge owed tests by name, the red's own stage first: [(sha, tests) -> { status, failures, why }]. */
function runnersOf({ root, engine, s, task, rules, from, probe, run = runRulesAt }, rec) {
  const min = Math.max(10, Number(s.cfg.queueCompileMaxMin) || 10);
  const sel = rules ? nameFilter(rules, rec.tests) : null;
  const byRules = sel && ((sha) => outsideTrain(root, engine, () => run({ engine, repo: s.repo, sha, sel, from, root, id: `owed-${task}`,
    cfg: { ...rules, timeoutMin: min, timeoutSet: true, timeoutFrom: `engines.${engine}.queueCompileMaxMin` } }), { label: 'owed tests' }));
  const byProbe = probe && ((sha) => probe(sha, rec.tests, min));
  return (/^rules/.test(rec.stage) ? [byRules, byProbe] : [byProbe, byRules]).filter(Boolean);
}

/** The first answer on the owed tests with the lane alone on the target. */
function judgeOwed(o, rec) {
  const { s, task, br, head, tipAt, engine, chainOnTarget, unionOf } = o;
  const c = chainOnTarget(s.repo, tipAt, [{ task, branch: br, head }], 'queue', engine, { union: unionOf(s.cfg) });
  if (c.error || !c.head) return { status: 'error', why: c.error || `${br} does not merge on ${s.target}` };
  let last = { status: 'none', why: 'no by-name run is set up (a land script that honours STUDIO_LAND_PROBE, or rules.byName)' };
  for (const one of runnersOf(o, rec)) {
    last = one(c.head) || last;
    if (['pass', 'red'].includes(last.status)) return last;
  }
  return last;
}

/**
 * The door, for a lane that is about to be queued at `head` (unity-train.mjs queueUnityTask). { say } goes on, { say, alone }
 * goes on to land alone, { stop: { ok: false, error, message } } gives it no seat.
 */
export function owedDoor(o) {
  const { root, engine, task, br, head, agent, again = false, evTop = () => {}, emit = emitEvent } = o;
  const rec = owesOf(root, engine)[task];
  if (!rec?.tests?.length) return { say: '' };
  const out = flakyNames(activeQuarantine(root, engine).map((e) => e.test));
  const tests = rec.tests.filter((t) => !out(t));
  const clear = (say) => { save(root, engine, (all) => { delete all[task]; }); return { say: `\n${say}` }; };
  if (!tests.length) return clear(`${task}'s owed test(s) are quarantined: they judge no lane.`);
  const r = again ? { status: 'none', why: 'handed in with --again' } : judgeOwed(o, { ...rec, tests });
  const tell = (status, msg, meta) => evTop('owed_tests', 'queue', `${task}: ${msg}`, { engine, agent: agent || `${engine}-train`, task,
    to: agent || 'producer', status, meta: { branch: br, head, tests: tests.slice(0, 20), train: rec.train, ...meta } });
  if (r.status === 'pass') {
    tell('ok', `its owed test(s) are green by name (${listed(tests)})`, { verdict: 'pass' });
    return clear(`${task}'s owed test(s) are green by name: ${listed(tests)}.`);
  }
  const stop = (message) => ({ stop: { ok: false, error: 'owed-tests', message: `${task} was not queued: ${message}` } });
  if (r.status === 'red') {
    const still = (r.failures || []).length ? r.failures : tests;
    tell('blocked', `still red by name: ${listed(still)}`, { verdict: 'red' });
    return stop(`it owes ${tests.length} test(s) that were red with it in train ${rec.train}, and ${listed(still)} is still red by name on `
      + `${o.s.target} with ${br} alone. Fix it, then task done ${task} --train again.`);
  }
  const n = r.status === 'none' ? UNJUDGED_MAX : (rec.unjudged || 0) + 1;
  save(root, engine, (all) => { all[task] = { ...rec, unjudged: n }; });
  const why = String(r.why || r.status).split('\n')[0].slice(0, 200);
  if (n < UNJUDGED_MAX) {
    tell('blocked', `its owed test(s) could not be judged: ${why}`, { verdict: 'unknown' });
    return stop(`its owed test(s) (${listed(tests)}) could not run by name: ${why}. `
      + 'Hand it in once more: it then lands alone on a complete run.');
  }
  if (n === UNJUDGED_MAX && (rec.unjudged || 0) < n) {
    const msg = `${task} owes ${listed(tests)}, which nobody can run by name here (${why}): it is queued to land alone`;
    emit({ type: 'task.train.owed_unjudged', agent: `${engine}-train`, task, to: 'producer', status: 'warn',
      track: `engine:${engine}`, msg, meta: { engine, tests, why } });
  }
  const say = `\n${task}'s owed test(s) could not run by name (${why}): it lands alone, on a complete run that holds them.`;
  return { say, alone: true };
}

/** One line per lane that owes tests. */
export const owedLines = (root, engine) => Object.entries(owesOf(root, engine)).slice(0, 10)
  .map(([task, r]) => `${task} owes ${listed(r.tests)} (red in train ${r.train}): it is queued again once they are green by name`);
