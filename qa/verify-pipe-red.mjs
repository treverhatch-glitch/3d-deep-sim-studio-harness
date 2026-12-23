#!/usr/bin/env node
/**
 * qa/verify-pipe-red.mjs — one judge of a red run's failing tests (harness/pipelines/train-verify): the name rule against
 * the three it replaces, the RedVerdict, the old names that delegate to it, its record, and the real rules gate.
 *   node qa/verify-pipe-red.mjs      Exit 0 when every check passes. DIFF lines: where the new name rule differs.
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const T = fs.mkdtempSync(path.join(os.tmpdir(), 'pipe-red-'));
process.env.AGENT_EVENTS_FILE = path.join(T, 'events.jsonl');
const imp = (rel) => import(pathToFileURL(path.join(REPO, rel)).href);
const { judgeRed, judgeRun, nameRule, wholeList } = await imp('harness/red-verdict.mjs');
const { judged } = await imp('harness/engine-quarantine.mjs');
const { flakyMatcher } = await imp('harness/engine-flakes.mjs');
const { classifyRedRulesPart } = await imp('harness/rules-red-verdict.mjs');
const { judgeFailures } = await imp('harness/engines/unity/graphics.mjs');
const { probe } = await imp('qa/pipeline-probes/train-verify.mjs');

let n = 0;
let failed = 0;
const ok = (id, what, pass, detail) => {
  n += 1;
  if (!pass) failed += 1;
  console.log(`${pass ? 'PASS' : 'FAIL'} ${id}: ${what}${pass ? '' : ` -> ${JSON.stringify(detail)?.slice(0, 900)}`}`);
};
const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);

/** The three rules as they were, each (failing test, listed name) -> boolean. */
const OLD = {
  judged: (t, l) => t === l,
  flaky: (t, l) => (l.endsWith('*') ? t.startsWith(l.slice(0, -1)) : t === l),
  classify: (t, l) => t === l || t.endsWith(`.${l}`) || l.endsWith(`.${t}`),
};
/** [failing test, listed name, the new rule, the old rules that answered otherwise] */
const TABLE = [
  ['Ns.Fees.Charge', 'Ns.Fees.Charge', 'exact', ''],
  ['Ns.Fees.Charge', 'Fees.Charge', 'suffix', 'judged,flaky'],
  ['Fees.Charge', 'Ns.Fees.Charge', 'suffix', 'judged,flaky'],
  ['Ns.Fees.Charge', 'Charge', null, 'classify'],
  ['Charge', 'Ns.Fees.Charge', null, 'classify'],
  ['Ns.Fees.Charge', 'Ns.Fees.*', 'prefix', 'judged,classify'],
  ['Ns.Fees.Charge', '*', null, 'flaky'],
  ['Ns.Fees.Charge', 'es.Charge', null, ''],
  ['Ns.Fees.Charge(1,"a.b")', 'Fees.Charge(1,"a.b")', 'suffix', 'judged,flaky'],
  ['Ns.Fees.Charge("x.Run.All")', 'Run.All")', null, 'classify'],
  ['Ns.Fees.Charge(1)', 'Ns.Fees.Charge', null, ''],
  ['Ns.Fees.ChargeTwice', 'Ns.Fees.Charge', null, ''],
  ['Ns.Fees.Charge', 'Ns.Fees', null, ''],
];

try {
  for (const [test, listed, want, differs] of TABLE) {
    const got = nameRule(test, listed);
    const diff = Object.keys(OLD).filter((k) => OLD[k](test, listed) !== Boolean(got));
    ok(`RED-NAME-${TABLE.findIndex((r) => r[0] === test && r[1] === listed) + 1}`, `${test} against ${listed}: ${want || 'not the same test'}`,
      got === want && diff.join() === differs, { got, diff });
    if (diff.length) console.log(`DIFF ${test} | listed as ${listed} | now ${got || 'no match'} | was the other answer for ${diff.join(', ')}`);
  }

  const v = judgeRed({ failures: ['Ns.A.Own', 'Ns.B.Q', { name: 'Ns.C.Flaky1' }, 'Ns.D.Known', 'Ns.E.New', 'Ns.E.New'],
    targetRed: ['Ns.A.Own'], quarantine: [{ test: 'B.Q', task: 'T-9' }, 'Ns.A.Own'], flaky: ['Ns.C.*'], knownRed: ['Ns.D.Known', 'Ns.C.Flaky1'] });
  ok('RED-01', 'a RedVerdict puts each test on the first list that names it, with the rule and the fix task', same(
    [v.total, v.blocking, v.quarantined, v.flaky, v.knownRed.map((x) => x.test)],
    [5, [{ test: 'Ns.E.New', rule: 'unlisted' }], [{ test: 'Ns.B.Q', rule: 'suffix', fixTask: 'T-9' }], [{ test: 'Ns.C.Flaky1', rule: 'prefix' }],
      ['Ns.A.Own', 'Ns.D.Known']]), v);
  ok('RED-02', 'matchedBy says list, listed name and rule for each listed test, and nothing for a blocking one',
    same(v.matchedBy['Ns.B.Q'], { list: 'quarantine', name: 'B.Q', rule: 'suffix' }) && !v.matchedBy['Ns.E.New'] && !v.quarantinedOnly, v.matchedBy);

  const q = ['Ns.B.Q'];
  ok('RED-03', 'judged: only quarantined reds, and a mixed red without the quarantined name', same([judged(['Ns.B.Q'], q).only, judged(['Ns.B.Q', 'Ns.E.New'], q)],
    [true, { failures: ['Ns.E.New'], only: false, whole: false }]) && !judged([], q).only && judged(null, q).failures.length === 0, judged(['Ns.B.Q', 'Ns.E.New'], q));
  const all = [judged(['Ns.B.Q'], ['B.Q']).only, flakyMatcher(['B.Q'])('Ns.B.Q'), classifyRedRulesPart({ failingTests: ['Ns.B.Q'], flakySet: ['B.Q'] }).verdict === 'flaky',
    judgeFailures({ failures: ['Ns.B.Q'], flakyTests: ['B.Q'] }).flaky.length === 1];
  ok('RED-04', 'one name is listed for every consumer or for none', all.every(Boolean), all);
  const both = classifyRedRulesPart({ failingTests: ['Ns.B.Q'], knownRedSet: ['Ns.B.Q'], flakySet: ['Ns.B.Q'] });
  ok('RED-05', 'classifyRedRulesPart still counts a test on both lists as known red', both.verdict === 'known-red' && both.lists['Ns.B.Q'] === 'known-red', both);

  const sum = (...k) => k.map((x) => `Failed!  - Failed:     ${x}, Passed:     9, Skipped:     0`).join('\n');
  ok('RED-06', 'a list of names is whole when the run counted as many failures', wholeList(sum(1), 1) && wholeList(sum(1, 1), 2)
    && wholeList('<test-run total="4" passed="3" failed="1">', 1) && wholeList('Total tests: 4\n     Passed: 3\n     Failed: 1\n', 1), null);
  ok('RED-07', 'it is not whole with no count, another count, or a run that was cut short', !wholeList('Failed : Ns.B.Q', 1) && !wholeList(sum(2), 1)
    && !wholeList(`${sum(1)}\nTest Run Aborted.`, 1) && !wholeList(`${sum(1)}\nerror CS0103: x`, 1) && !wholeList(sum(0), 0), null);

  const S = path.join(T, 'studio');
  fs.mkdirSync(path.join(S, 'studio'), { recursive: true });
  const entry = { test: 'Ns.B.Q', by: 'owner', why: 'x', task: null, at: new Date().toISOString(), until: '2099-01-01T00:00:00.000Z' };
  const game = (unity) => fs.writeFileSync(path.join(S, 'studio', 'game.json'), JSON.stringify({ engines: { unity } }));
  game({ quarantine: [entry] });
  const events = [];
  const at = { root: S, engine: 'unity', train: 'TR', emit: (e) => events.push(e) };
  const one = judgeRun({ ...at, stage: 'play', failures: q, text: sum(1) });
  const rec = JSON.parse(fs.readFileSync(one.record, 'utf8'));
  ok('RED-08', 'a stage red only on a quarantined test passes, with a record and the event quarantine.subtracted', one.pass && rec.verdict === 'pass'
    && events.some((e) => e.type === 'quarantine.subtracted' && /Ns\.B\.Q \(exact match/.test(e.msg)) && events.some((e) => e.type === 'pipeline.train-verify'), { one, events });
  const two = judgeRun({ ...at, stage: 'edit', failures: ['Ns.B.Q', 'Ns.E.New'], text: sum(2) });
  ok('RED-09', 'the same stage with one more failure is red and names only that test', !two.pass && two.blocking.map((b) => b.test).join() === 'Ns.E.New'
    && /Ns\.E\.New/.test(two.why) && !/Ns\.B\.Q/.test(two.why), two);
  const hidden = judgeRun({ ...at, stage: 'hidden', failures: q, text: sum(2) });
  const early = judgeRun({ ...at, stage: 'early', failures: q, run: { text: sum(1), early: { test: 'Ns.B.Q' } } });
  ok('RED-10', 'a failure the run counted and did not name, or a run ended early, never passes', !hidden.pass && !early.pass, { hidden: hidden.why, early: early.why });
  game({ quarantine: [entry], quarantineTrustNames: true });
  ok('RED-11', 'the owner\'s quarantineTrustNames still accepts the names without a count', judgeRun({ ...at, stage: 'trust', failures: q }).pass, null);
  game({ quarantine: [entry] });
  const none = judgeRun({ ...at, stage: 'none', failures: [] });
  ok('RED-12', 'a red that names no test never passes', !none.pass && /names no failing test/.test(none.why), none);
  const before = events.length;
  const quiet = judgeRun({ ...at, stage: 'quiet', failures: q, text: sum(1), quiet: true });
  ok('RED-13', 'the same stage judged again leaves no record and no event', quiet.pass && !quiet.record && events.length === before, quiet);
  const land = judged(['Ns.B.Q', 'Ns.A.Own'], q, { root: S, engine: 'unity', train: 'TR', stage: 'land', skip: new Set(['Ns.A.Own']), run: { tail: sum(2) } });
  ok('RED-14', 'a land run red on the target\'s own reds and quarantined tests counts against nobody, when that is all it counted',
    land.only && land.whole && !land.failures.length && fs.existsSync(path.join(S, '.studio', 'records', 'train-verify', 'TR-land.json')), land);

  const p = await probe({ root: REPO });
  ok('RED-15', 'the real rules gate hands a lane back on the test nobody listed, and records it', p.bad.ok, p.bad.detail);
  ok('RED-16', 'the real rules gate keeps a lane whose only red is quarantined, with no opt-in key', p.good.ok, p.good.detail);
} finally {
  fs.rmSync(T, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
}
console.log(`PIPE-RED verify summary: ${n - failed}/${n} PASS`);
process.exitCode = failed ? 1 : 0;
