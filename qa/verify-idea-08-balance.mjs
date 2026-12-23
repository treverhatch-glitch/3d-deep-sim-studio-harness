#!/usr/bin/env node
/**
 * qa/verify-idea-08-balance.mjs — scripts/balance-sweep.mjs shows the C# simulator's balance report and holds it to its
 * rules: a clean report passes, a broken one fails with its seeds, and a file that is no report is refused. The C# sweep
 * itself is played in scripts/check-unity-template.mjs.
 *   node qa/verify-idea-08-balance.mjs [--root <checkout>]
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const a = process.argv.slice(2);
const ROOT = a.includes('--root') ? path.resolve(a[a.indexOf('--root') + 1]) : path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const T = fs.mkdtempSync(path.join(os.tmpdir(), 'idea-08-'));
const file = path.join(T, 'report.json');
const results = [];
const check = (id, what, [ok, why]) => {
  results.push(Boolean(ok));
  console.log(`${ok ? 'PASS' : 'FAIL'} ${id}: ${what}${ok ? '' : `\n  ${JSON.stringify(why).slice(0, 1500)}`}`);
};
const read = (text) => {
  fs.writeFileSync(file, text);
  const r = spawnSync(process.execPath, [path.join(ROOT, 'scripts', 'balance-sweep.mjs'), '--from', file], { cwd: ROOT, encoding: 'utf8', windowsHide: true });
  return { status: r.status, out: r.stdout, err: r.stderr };
};
const row = (value, over = {}) => ({ value, runs: 3, won: 3, lost: 0, broken: 0, winRate: 1, medianTick: 300, minTick: 290, maxTick: 310, inBand: true, ...over });
const report = {
  schema: 1, sim: 'farm', scenario: 'start-to-win', knob: 'spawnCost', current: 400, seeds: [1, 2, 3],
  invariants: { maxTicks: 600 }, rows: [row(300), row(400)], failures: [], notJudged: [], ok: true,
};

const good = read(`\uFEFF${JSON.stringify(report)}`);
check('I08-pass', 'a clean report is shown with its current value and passes', [good.status === 0 && /\| 400 \(current\) \| 100% \|/.test(good.out) && /PASS/.test(good.out), good]);

const nan = { rule: 'nonfinite', value: 300, choice: null, what: 'credits is not a number', at: [{ seed: 1, tick: 12 }, { seed: 3, tick: 40 }], replay: null };
const bad = read(JSON.stringify({ ...report, failures: [nan], ok: false }));
check('I08-fail', 'a broken rule fails, naming the value, every seed and the first tick', [
  bad.status === 1 && /FAIL nonfinite \(spawnCost=300\): credits is not a number; seeds 1, 3; first: seed 1 at tick 12/.test(bad.err), bad]);

const lie = read(JSON.stringify({ ...report, failures: [nan] }));
check('I08-lie', 'a report that says ok beside a failure is refused', [lie.status === 1 && /ok does not agree with the failures/.test(lie.err), lie]);

const none = read('{"schema":1,"ok":true}');
const text = read('not json');
check('I08-not-a-report', 'a file that is no report is refused, never passed', [
  none.status === 1 && /is not a sweep report: seeds is not a list/.test(none.err) && text.status === 1 && /cannot be read as a report/.test(text.err), { none, text }]);

fs.rmSync(T, { recursive: true, force: true });
console.log(`IDEA-08 verify summary: ${results.filter(Boolean).length}/${results.length} PASS`);
process.exit(results.every(Boolean) ? 0 : 1);
