#!/usr/bin/env node
/**
 * qa/verify-pipeline-run.mjs — the pipeline runner (harness/pipelines/run.mjs), in temp folders with a fake event log.
 * Run: node qa/verify-pipeline-run.mjs
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { definePipeline, readRecord, runPipeline, runPipelineSync, waivePipeline, waivePipelineSync } from '../harness/pipelines/run.mjs';

const results = [];
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'pipeline-run-'));
let n = 0;

/** A new studio folder with its event list, and options that point a run at both. */
function studio(more = {}) {
  const root = path.join(tmp, `s${n += 1}`);
  fs.mkdirSync(root);
  const events = [];
  return { root, events, o: { key: 'T-1', root, emit: (e) => events.push(e), ...more }, record: (d = 'asset', k = 'T-1') => readRecord(d, k, { root }) };
}
async function check(id, fn) {
  try {
    const bad = (await fn()).filter(([ok]) => !ok).map(([, what]) => what);
    results.push({ id, ok: !bad.length, detail: bad.join('; ') });
  } catch (err) {
    results.push({ id, ok: false, detail: `THREW: ${err.stack || err.message}` });
  }
}
const threw = (fn) => { try { fn(); return ''; } catch (err) { return `${err.name}: ${err.message}`; } };
const ok = (id, more = {}) => ({ id, run: () => ({ ok: true }), ...more });
const red = (id, more = {}) => ({ id, run: () => ({ ok: false, why: `${id} is bad` }), ...more });
const line = (stages, more = {}) => definePipeline({ domain: 'asset', stages, ...more });
const states = (r) => r.stages.map((s) => `${s.id}:${s.status}`).join(' ');

await check('define-refuses-a-bad-chain', () => [
  [/unknown domain/.test(threw(() => definePipeline({ domain: 'x', stages: [ok('a')] }))), 'an unknown domain'],
  [/no stages/.test(threw(() => line([]))), 'no stages'],
  [/listed twice/.test(threw(() => line([ok('a'), ok('a')]))), 'a repeated stage'],
  [/needs an id and a run/.test(threw(() => line([{ id: 'a' }]))), 'a stage without run'],
  [/not an earlier stage/.test(threw(() => line([ok('a', { needs: ['b'] }), ok('b')]))), 'a need that comes later'],
]);

await check('sync-returns-a-result-not-a-promise', () => {
  const s = studio();
  const r = runPipelineSync(line([ok('a')]), {}, s.o);
  return [[typeof r.then === 'undefined', 'it is a thenable'], [r.ok === true && r.verdict === 'pass', r.verdict]];
});

await check('sync-throws-on-a-promise-stage', () => {
  const s = studio();
  const run = threw(() => runPipelineSync(line([{ id: 'a', run: async () => ({ ok: true }) }]), {}, s.o));
  const applies = threw(() => runPipelineSync(line([ok('b', { applies: async () => { throw new Error('late'); } })]), {}, s.o));
  return [[/TypeError.*stage "a" returned a Promise/.test(run), run || 'no throw'], [/stage "b"/.test(applies), applies || 'no throw'],
    [!s.events.length && !s.record(), 'something was recorded']];
});

await check('async-and-sync-agree', async () => {
  const stages = [ok('a'), ok('b', { applies: () => 'nothing changed' }), red('c'), ok('d')];
  const a = runPipelineSync(line(stages), {}, studio().o);
  const b = await runPipeline(line(stages.map((s) => ({ ...s, run: async (c) => s.run(c) }))), {}, studio().o);
  return [[states(a) === states(b), `${states(a)} / ${states(b)}`], [states(a) === 'a:pass b:skip c:fail d:not-run', states(a)],
    [a.stages[1].why === 'nothing changed', 'the skip has no reason'], [a.stages[3].why.includes('stopped at c'), a.stages[3].why]];
});

await check('collect-runs-all-but-what-needs-a-red', () => {
  const r = runPipelineSync(line([red('a'), red('b'), ok('c', { needs: ['a'] }), ok('d', { needs: ['c'] }), ok('e')], { collect: true }), {}, studio().o);
  return [[states(r) === 'a:fail b:fail c:not-run d:not-run e:pass', states(r)], [r.failures.map((f) => f.stage).join() === 'a,b', 'not every red is reported'],
    [r.stages[2].why.includes('needs a'), r.stages[2].why]];
});

await check('a-skipped-need-does-not-hold-a-stage', () => {
  const r = runPipelineSync(line([ok('a', { applies: () => false }), ok('b', { needs: ['a'] })]), {}, studio().o);
  return [[states(r) === 'a:skip b:pass', states(r)]];
});

await check('a-throw-or-no-answer-is-a-red', () => {
  const boom = () => { throw new Error('boom'); };
  const r = runPipelineSync(line([{ id: 'a', run: boom }, { id: 'b', run: () => undefined }, ok('c', { applies: boom }), { id: 'd', run: () => ({ ok: 1 }) }],
    { collect: true }), {}, studio().o);
  return [[states(r) === 'a:error b:error c:error d:fail', states(r)], [r.stages[0].why.includes('boom'), r.stages[0].why],
    [r.stages[2].why.includes('applies() threw: boom'), r.stages[2].why], [r.ok === false, 'ok']];
});

await check('data-goes-to-the-next-stage', () => {
  const r = runPipelineSync(line([{ id: 'a', run: () => ({ ok: true, data: 7 }) }, { id: 'b', run: (c) => ({ ok: c.results.a === 7, why: 'no data' }) }]), {}, studio().o);
  return [[r.ok, r.failures[0]?.why]];
});

await check('record-and-event-of-a-red', () => {
  const s = studio({ by: 'tester' });
  const r = runPipelineSync(line([red('a')]), { task: 'T-1' }, s.o);
  const rec = s.record();
  const [e] = s.events;
  return [[rec?.verdict === 'fail' && rec.failures[0].why === 'a is bad', JSON.stringify(rec)], [r.file && fs.existsSync(r.file), 'no file'],
    [s.events.length === 1 && e.type === 'pipeline.asset' && e.status === 'blocked' && e.task === 'T-1' && e.agent === 'tester', JSON.stringify(e)]];
});

await check('the-record-write-leaves-no-temp-file', () => {
  const s = studio();
  for (let i = 0; i < 3; i += 1) runPipelineSync(line([ok('a')]), {}, s.o);
  const names = fs.readdirSync(path.join(s.root, '.studio', 'records', 'asset'));
  return [[names.join() === 'T-1.json', names.join()]];
});

await check('a-record-that-cannot-be-written-is-told', () => {
  const s = studio();
  fs.writeFileSync(path.join(s.root, '.studio'), 'a file where the folder should be');
  const r = runPipelineSync(line([ok('a')]), {}, s.o);
  return [[r.ok && r.file === null && Boolean(r.recordError), JSON.stringify([r.ok, r.file, r.recordError])],
    [Boolean(s.events[0]?.meta.recordError), 'the event does not say it']];
});

await check('check-only-leaves-nothing-behind', () => {
  const s = studio();
  runPipelineSync(line([red('a')]), {}, s.o);
  const r = runPipelineSync(line([ok('a')]), {}, { ...s.o, checkOnly: true });
  return [[r.verdict === 'pass', r.verdict], [s.record().verdict === 'fail', 'the real verdict was replaced'], [s.events.length === 1, 'an event']];
});

await check('a-skip-is-recorded-only-when-expected', () => {
  const skip = line([ok('a', { applies: () => ({ applies: false, why: 'no asset file' }) })]);
  const s = studio();
  const r = runPipelineSync(skip, {}, s.o);
  const before = [s.record(), s.events.length];
  runPipelineSync(skip, {}, { ...s.o, expected: true });
  return [[r.verdict === 'skipped' && r.ok && r.stages[0].why === 'no asset file', JSON.stringify(r)], [!before[0] && !before[1], 'recorded unasked'],
    [s.record()?.verdict === 'skipped' && s.events[0]?.status === 'warn', JSON.stringify(s.events)]];
});

await check('quiet-allow-tells-only-a-refusal', () => {
  const s = studio({ quietAllow: true });
  runPipelineSync(line([ok('a')]), {}, s.o);
  const quiet = !s.record() && !s.events.length;
  runPipelineSync(line([red('a')]), {}, s.o);
  return [[quiet, 'an allow was recorded'], [s.record()?.verdict === 'fail' && s.events.length === 1, 'the refusal was not']];
});

await check('outputs-are-kept-and-checked', () => {
  const s = studio();
  const out = { id: 'art.crate', contentHash: 'sha256:1', inputsHash: 'sha256:2' };
  const r = runPipelineSync(line([{ id: 'a', run: () => ({ ok: true, outputs: [out] }) }]), {}, s.o);
  const bad = runPipelineSync(line([{ id: 'a', run: () => ({ ok: true, outputs: [{ id: 'x' }] }) }]), {}, studio().o);
  return [[JSON.stringify(s.record().outputs) === JSON.stringify([out]) && r.ok, 'not on the record'], [bad.verdict === 'fail', 'a bad list passed']];
});

const APPROVAL = { ok: true, by: 'Dana', reason: 'ship it', file: 'approvals/1.json' };
await check('a-waiver-runs-first-and-keeps-the-failures', () => {
  const s = studio({ approval: APPROVAL });
  let ran = 0;
  const r = waivePipelineSync(line([{ id: 'a', run: () => { ran += 1; return { ok: false, why: 'a is bad' }; } }]), { task: 'T-1' }, s.o);
  const rec = s.record();
  return [[ran === 1, 'it did not run'], [r.ok && r.verdict === 'bypassed', r.verdict],
    [rec.verdict === 'bypassed' && rec.failures[0].why === 'a is bad' && rec.approval.by === 'Dana' && rec.reason === 'ship it', JSON.stringify(rec)],
    [s.events.length === 1 && s.events[0].type === 'pipeline.bypassed' && s.events[0].status === 'warn', JSON.stringify(s.events)]];
});

await check('a-waiver-without-an-approval-is-refused', () => {
  const tries = [undefined, null, true, { ok: false }, { ok: true }, { kind: 'unenforced', by: 'Dana', reason: 'r' }];
  return tries.map((approval) => {
    const s = studio({ approval });
    const r = waivePipelineSync(line([red('a')]), {}, s.o);
    return [!r.ok && r.verdict === 'fail' && Boolean(r.refused) && s.record().verdict === 'fail', `${JSON.stringify(approval)} waived it`];
  });
});

await check('an-unenforced-approval-needs-the-callers-word', () => {
  const run = (approval) => waivePipelineSync(line([red('a')]), {}, { ...studio().o, approval, ownerKeyEnforced: false });
  return [[run({ kind: 'unenforced', by: 'Dana', reason: 'no key here' }).verdict === 'bypassed', 'not waived'],
    [run({ kind: 'unenforced', by: 'Dana' }).verdict === 'fail', 'waived without a reason'], [run(null).verdict === 'fail', 'waived with nothing']];
});

await check('a-green-forced-close-is-a-pass', async () => {
  const s = studio({ approval: APPROVAL });
  const r = await waivePipeline(line([{ id: 'a', run: async () => ({ ok: true }) }]), {}, s.o);
  const b = await waivePipeline(line([{ id: 'a', run: async () => ({ ok: false, why: 'w' }) }]), {}, studio({ approval: APPROVAL }).o);
  return [[r.verdict === 'pass' && s.record().verdict === 'pass' && s.events[0].type === 'pipeline.asset', r.verdict], [b.verdict === 'bypassed', b.verdict]];
});

fs.rmSync(tmp, { recursive: true, force: true });
for (const r of results) console.log(`${r.ok ? 'PASS' : 'FAIL'} ${r.id}${r.ok ? ': ok' : ` -> ${r.detail}`}`);
const passed = results.filter((r) => r.ok).length;
console.log(`PIPELINE-RUN verify summary: ${passed}/${results.length} PASS`);
process.exitCode = passed === results.length ? 0 : 1;
