#!/usr/bin/env node
/**
 * qa/verify-nunit-reader.mjs — every harness reader of NUnit <test-case> results agrees (harness/nunit.mjs): a
 * self-closing passed case never swallows the failure after it; both quote styles, entities, plain or CDATA messages,
 * parameterised names, CRLF and a cut-off file.
 *   node qa/verify-nunit-reader.mjs [--root <studio>]    --root: read the modules of another copy (to show a fail-before)
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const at = process.argv.indexOf('--root');
const ROOT = at >= 0 ? path.resolve(process.argv[at + 1]) : path.resolve(HERE, '..');
const load = (rel) => import(pathToFileURL(path.join(ROOT, rel)).href);
const fixture = (name) => fs.readFileSync(path.join(HERE, 'fixtures', 'nunit', name), 'utf8').replace(/\r\n?/g, '\n');

const results = [];
async function check(id, fn) {
  try { await fn(); results.push(true); console.log(`PASS ${id}`); } catch (err) { results.push(false); console.log(`FAIL ${id}: ${err.message}`); }
}
const same = (got, want, what) => {
  if (JSON.stringify(got) !== JSON.stringify(want)) throw new Error(`${what}: got ${JSON.stringify(got)}, want ${JSON.stringify(want)}`);
};

const ABCD = fixture('abcd.xml');
const REAL = fixture('unity-6000.3-red-trimmed.xml');
const REAL_RED = 'Studio.RealExtra.Tests.ExtraTests.FailsOnPurpose';
const PARAM = 'N.T.Parses("a \\"b\\" {c} <d> & e",\'f\')';
const ODD = `<test-run result='Failed' total='2' passed='1' failed='1'>
<test-case name='ok' fullname='N.T.Ok' result='Passed'/>
<test-case fullname='N.T.Parses(&quot;a \\&quot;b\\&quot; {c} &lt;d&gt; &amp; e&quot;,&#x27;f&#39;)' result='Failed' duration='1.5'>
  <output><![CDATA[printed: <test-case fullname="N.Fake" result="Failed"></test-case>]]></output>
  <failure><message>Expected &lt;1&gt; &amp;amp; got &#x32;</message></failure>
</test-case>
</test-run>`;

const { parseNUnit } = await load('harness/engines/unity/unity.mjs');
const gate = await load('harness/unity-gate.mjs');
const { failingTests } = await load('harness/test-names.mjs');
const { engineTimeouts } = await load('harness/timeout-rerun.mjs');
const { parseTimes } = await load('harness/rules-times.mjs');
const { redFacts } = await load('harness/pipelines/train-verify/facts.mjs');
const real = await load('scripts/unity-real.mjs');
const names = (r) => r.failures.map((f) => f.name);

await check('abcd-parseNUnit', () => {
  const r = parseNUnit(ABCD);
  same(names(r), ['N.T.B', 'N.T.C'], 'failures');
  same(r.failures.map((f) => f.message), ['B broke', 'C broke'], 'messages');
});
await check('abcd-every-reader', () => {
  const want = ['N.T.B', 'N.T.C'];
  same(failingTests(ABCD), want, 'failingTests');
  same(gate.nunitFailures(ABCD), want, 'nunitFailures');
  same(Object.keys(gate.failurePaths(ABCD)), want, 'failurePaths');
  same(parseTimes(ABCD).map((t) => t.name).sort(), ['N.T.A', 'N.T.B', 'N.T.C', 'N.T.D'], 'parseTimes');
  same(engineTimeouts(ABCD.replace('C broke', 'Test exceeded Timeout value of 5ms'), want), ['N.T.C'], 'engineTimeouts');
  same(redFacts(ABCD, want)['N.T.C'].file, '/project/Assets/Tests/C.cs', 'redFacts file');
});
await check('real-unity-file', () => {
  const r = parseNUnit(REAL);
  same([r.total, r.passed, r.failed], [3, 2, 1], 'counts');
  same(names(r), [REAL_RED], 'failures');
  same(r.failures[0].message, 'red on purpose: the harness must name this test', 'message');
  same(gate.failurePaths(REAL)[REAL_RED], ['/project/Assets/Tests/RealExtra/ExtraTests.cs'], 'failurePaths');
  same(parseTimes(REAL).length, 3, 'parseTimes');
  same(real.judgeCase('red', { xml: REAL, log: '' }).detail.ran, 3, 'unity-real case names');
});
await check('quotes-entities-braces-plain-message', () => {
  const r = parseNUnit(ODD);
  same(names(r), [PARAM], 'name');
  same(r.failures[0].message, 'Expected <1> &amp; got 2', 'plain message, decoded once');
  same(failingTests(ODD), [PARAM], 'failingTests');
  same(gate.nunitFailures(ODD), [PARAM], 'nunitFailures');
  same(parseTimes(ODD).find((t) => t.name === PARAM)?.seconds, 1.5, 'parseTimes');
});
await check('crlf', () => {
  const crlf = ABCD.replace(/\n/g, '\r\n');
  same(parseNUnit(crlf).failures, parseNUnit(ABCD).failures, 'parseNUnit');
  same(failingTests(crlf), failingTests(ABCD), 'failingTests');
});
await check('truncated-file', () => {
  const cut = ABCD.slice(0, ABCD.indexOf('C broke'));
  same(names(parseNUnit(cut)), ['N.T.B', 'N.T.C'], 'whole start tags are reported');
  same(names(parseNUnit(ABCD.slice(0, ABCD.indexOf('fullname="N.T.C"')))), ['N.T.B'], 'a cut start tag is not');
  for (let i = 0; i < ABCD.length; i += 7) parseNUnit(ABCD.slice(0, i));
});
await check('fragments-in-a-log', () => {
  const log = '[12:00] <test-case name="x" fullname="N.L.x" result="Failed">\nsome line\n'
    + '<test-case fullname="cut\n<test-case name="y" result="Failed" />\nrefused: <test-case\nFailed : N.L.z\n';
  same(failingTests(log), ['N.L.x', 'N.L.z', 'y'], 'failingTests');
});
await check('one-reader', () => {
  const hits = ['harness', 'scripts'].flatMap((d) => fs.readdirSync(path.join(ROOT, d), { recursive: true }).map((f) => path.join(d, String(f))))
    .filter((f) => f.endsWith('.mjs') && !f.endsWith('nunit.mjs'))
    .filter((f) => /\/<test-case(\\b|\[)/.test(fs.readFileSync(path.join(ROOT, f), 'utf8')));
  same(hits, [], 'files with their own <test-case> pattern');
});

console.log(`NUNIT-READER verify summary: ${results.filter(Boolean).length}/${results.length} PASS`);
process.exitCode = results.every(Boolean) ? 0 : 1;
