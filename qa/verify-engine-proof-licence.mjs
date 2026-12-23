#!/usr/bin/env node
/**
 * qa/verify-engine-proof-licence.mjs — a licensing line is not a failed run (harness/engine-proof.mjs): a green run that
 * exited 0 is never "NOT RUN licence", a granted entitlement is no failure, and a real licence failure is still caught.
 *   node qa/verify-engine-proof-licence.mjs [--root <studio>]    --root: read the modules of another copy
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const at = process.argv.indexOf('--root');
const ROOT = at >= 0 ? path.resolve(process.argv[at + 1]) : path.resolve(HERE, '..');
const load = (rel) => import(pathToFileURL(path.join(ROOT, rel)).href);
const BENIGN = fs.readFileSync(path.join(HERE, 'fixtures', 'nunit', 'unity-licensing-benign.log.txt'), 'utf8').replace(/\r\n?/g, '\n');

const results = [];
async function check(id, fn) {
  try { await fn(); results.push(true); console.log(`PASS ${id}`); } catch (err) { results.push(false); console.log(`FAIL ${id}: ${err.message}`); }
}
const must = (ok, why) => { if (!ok) throw new Error(why); };

const { infraAbort, logSignatures } = await load('harness/engine-proof.mjs');
const { judgeRun } = await load('harness/engines/unity/unity.mjs');
const GREEN = { total: 3, passed: 3, failed: 0, skipped: 0, result: 'Passed' };
const GRANTED = '[Licensing::Client] Successfully resolved entitlement: com.unity.editor.headless';
const NAMED = '  Entitlements: com.unity.editor.headless';
const ERRORS = [
  'No valid Unity Editor license found. Please activate your license.',
  '[Licensing::Module] Error: com.unity.editor.headless was not found',
  '[Licensing::Client] No entitlement for com.unity.editor.headless',
  '[Licensing::Client] com.unity.editor.headless could not be resolved',
  'License activation failed',
  'Failed to activate/update license.',
];
const kindOf = (o) => infraAbort(o)?.kind || null;
const signed = (log) => logSignatures(log).some((s) => s.kind === 'licence');

await check('benign-real-log-is-no-failure', () => {
  must(kindOf({ log: BENIGN, status: 0, results: GREEN }) === null && !signed(BENIGN), 'the real log excerpt was read as a licence problem');
  must(kindOf({ log: BENIGN, status: 2, results: null }) !== 'licence', 'a run with no results was blamed on a benign licence line');
});
await check('granted-entitlement-is-no-failure', () => {
  const log = `${BENIGN}${GRANTED}\n`;
  must(!signed(log), 'logSignatures flags a resolved entitlement');
  must(kindOf({ log, status: 0, results: GREEN }) === null, 'green run called NOT RUN licence');
  must(kindOf({ log: log.replace(/\n/g, '\r\n'), status: 2, results: null }) !== 'licence', 'no results: a resolved entitlement is still not why');
});
await check('green-run-is-never-a-licence-abort', () => {
  for (const line of [NAMED, ...ERRORS]) {
    must(kindOf({ log: line, status: 0, results: GREEN }) === null, `green, exit 0, but NOT RUN licence: ${line}`);
    must(!logSignatures(line, 'unity', { results: GREEN, status: 0 }).some((s) => s.kind === 'licence'), `signature on a green run: ${line}`);
  }
});
await check('true-failures-still-caught', () => {
  for (const line of ERRORS) {
    must(kindOf({ log: line, status: 1, results: null }) === 'licence', `no results, not caught: ${line}`);
    must(signed(line), `no signature: ${line}`);
    must(kindOf({ log: line, status: 1, results: GREEN }) === 'licence', `exit 1 does not agree with green results: ${line}`);
    must(kindOf({ log: line, status: 0, results: { total: 0, passed: 0, failed: 0 } }) === 'licence', `0 tests is not green: ${line}`);
  }
  must(kindOf({ log: NAMED, status: 1, results: null }) === 'licence', 'no results and only the entitlement named: still a licence abort');
});
await check('judgeRun-green-run-with-an-entitlement-line-passes', () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'w1-lic-'));
  try {
    const file = path.join(tmp, 'results.xml');
    fs.writeFileSync(file, '<test-run total="1" passed="1" failed="0" result="Passed"><test-case fullname="A.b" result="Passed"/></test-run>\n');
    for (const line of [GRANTED, NAMED]) {
      const r = judgeRun('EditMode', file, `${BENIGN}${line}\n`, 0);
      must(r.ok && !r.notRun, `${line}: ${JSON.stringify(r.problems)}`);
    }
  } finally { fs.rmSync(tmp, { recursive: true, force: true }); }
});

console.log(`ENGINE-PROOF-LICENCE verify summary: ${results.filter(Boolean).length}/${results.length} PASS`);
process.exitCode = results.every(Boolean) ? 0 : 1;
