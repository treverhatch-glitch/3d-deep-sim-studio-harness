/**
 * qa/selftest-w5-infra.mjs: one classifier for a red that is the machine's (harness/infra-red.mjs), used by the rules
 * shards (rules-parts.mjs), the land run (engine-proof.mjs infraAbort, land-hang.mjs hangStep) and the post-land run
 * (two-phase-post.mjs runPost): one retry alone, then "infrastructure", and no hand-back counted by the breaker.
 * Pure checks and in-process stand-ins; the post-land check uses a scratch git repo under tmpRoot.
 */
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { pathToFileURL } from 'node:url';

const J = (x) => JSON.stringify(x);
const TRUNCATED = 'Build succeeded.\nTest run for /w/Game.Tests.dll (.NETCoreApp,Version=v8.0)\nStarting test execution, please wait...\n';

async function classifierChecks(ir, proof, report) {
  const c = (o) => ir.classifyRed({ exit: 1, ...o });
  const rows = [
    ['infra_vram', 'Failed to evict enough memory for allocation\n', 'GPU memory in use: 2.1 GB (budget 6 GB)\n'],
    ['infra_testhost', 'The active test run was aborted. Reason: Test host process crashed\n', 'testhost started; 12 tests discovered\n'],
    ['infra_native', '=================================================================\nNative Crash Reporting\n', 'Passed Native.HandlesAccessViolationCase [3 ms]\n'],
    ['infra_host', 'the system was resumed from sleep at 03:12\n', 'Tests.SystemResumedEvent fires once\n'],
  ];
  const got = rows.map(([cat, pos, neg]) => ({ cat, pos: c({ tail: pos }).cat, neg: c({ tail: `${neg}Total tests: 12\nFailed!  - Failed: 0` }).cat }));
  report('W5-4: each category has a sign that classifies to it and a near-miss line that does not',
    got.every((g) => g.pos === g.cat && !g.neg.startsWith('infra_')), J(got));

  const withSummary = c({ tail: 'Native Crash Reporting\nFailed Game.Tests.Shop.Refund [4 ms]\nFailed!  - Failed: 1, Passed: 9', failures: ['Game.Tests.Shop.Refund'] });
  const cut = c({ tail: 'Failed Game.Tests.Shop.Refund [4 ms]\nReceived signal SIGSEGV\n', failures: ['Game.Tests.Shop.Refund'] });
  const plainOom = c({ tail: 'System.OutOfMemoryException in Refund\n', failures: ['Game.Tests.Shop.Refund'] });
  report('W5-4: real failing tests win (lane_or_main), unless a crash sign cut the run short before its summary',
    withSummary.cat === 'lane_or_main' && !withSummary.infra && cut.cat === 'infra_native' && cut.infra && plainOom.cat === 'lane_or_main',
    J({ withSummary, cut, plainOom }));

  const trunc = c({ tail: TRUNCATED, failures: [] });
  const empty = c({ tail: '', failures: [] });
  const finished = c({ tail: `${TRUNCATED}Passed!  - Failed: 0, Passed: 3`, failures: [] });
  report('W5-4: exit 1 with 0 failed tests and a truncated "Test run for" log is infra_testhost; with a summary, or an empty log, it is not',
    trunc.cat === 'infra_testhost' && empty.cat === 'unknown' && finished.cat === 'unknown', J({ trunc, empty, finished }));

  const plans = [ir.retryPlan({ cat: 'infra_native' }), ir.retryPlan({ cat: 'infra_native', retried: true }), ir.retryPlan({ cat: 'lane_or_main' }),
    ir.retryPlan({ cat: 'infra_host', enabled: false })];
  const fc = [ir.finalCategory({ harnessError: true }), ir.finalCategory({ cat: 'infra_vram' }), ir.finalCategory({ flaky: true }),
    ir.finalCategory({ targetRed: true }), ir.finalCategory({ ownerProof: true })];
  report('W5-4: retryPlan retries an infra red once at concurrency 1, then labels it; finalCategory maps the train\'s knowledge',
    J(plans) === J([{ retry: true, concurrency: 1 }, { retry: false, label: 'infrastructure' }, { retry: false }, { retry: false, label: 'infrastructure' }])
      && J(fc) === J(['program_bug', 'infra_vram', 'flaky', 'main_red', 'lane_own']), J({ plans, fc }));

  // The logs engine-proof's own tests use (selftest-c3-hang) give the same kinds as before.
  const ab = (log, results = null) => proof.infraAbort({ log, status: 1, results })?.kind ?? null;
  const kinds = [ab('x\nFailed to evict enough memory for allocation\n'), ab('d3d12: DXGI_ERROR_DEVICE_REMOVED\n'), ab('Crash!!!\nSymInit: Symbol-SearchPath\n'),
    ab('Crash!!!\n', { failed: 0, total: 4 }), ab('Failed to evict enough memory for allocation\n', { failed: 2 }),
    ab('FAILED Game.Tests.Economy.Refund: expected 3 got 4\n', { failed: 1 }), ab('Out of memory\n'), ab('Aborting batchmode due to failure\n')];
  report('W5-4: engine-proof infraAbort gives its existing kinds for its own tests\' logs, and each maps onto one category',
    J(kinds) === J(['gpu', 'gpu', 'crash', null, null, null, 'out-of-memory', 'aborted'])
      && ['gpu', 'crash', 'out-of-memory', 'aborted', 'hung'].every((k) => ir.KIND_CAT[k]?.startsWith('infra_')), J(kinds));
}

async function landChecks(proof, hang, report) {
  const th = proof.infraAbort({ log: TRUNCATED, status: 1, results: null, runner: true });
  const editor = proof.infraAbort({ log: TRUNCATED, status: 1, results: null });
  const s1 = hang.hangStep({ kind: th?.kind, retried: false });
  const s2 = hang.hangStep({ kind: th?.kind, retried: true });
  const off = hang.hangStep({ kind: 'testhost', retried: false, enabled: false });
  const offGpu = hang.hangStep({ kind: 'gpu', retried: false, enabled: false });
  report('W5-3: a land red with exit 1, 0 failed tests and a truncated log is testhost: one retry at concurrency 1, then infrastructure',
    th?.kind === 'testhost' && editor === null && s1.step === 'retry' && s1.concurrency === 1 && s1.cat === 'infra_testhost'
      && s2.step === 'stop' && s2.label === 'infrastructure' && off.step === 'stop' && offGpu.step === 'retry', J({ th, editor, s1, s2, off, offGpu }));
}

async function rulesChecks(dir, rp, report) {
  // Two shards at once; shard A's first run is a cut-short test host. It must run again alone and count green.
  const runShards = async (aFails) => {
    let running = 0; const seen = []; let aRuns = 0;
    const start = async (part) => {
      running += 1;
      const at = running;
      await new Promise((r) => setTimeout(r, 20));
      let out;
      if (part.filter === 'A') { aRuns += 1; out = aRuns <= aFails ? rp.judged(1, TRUNCATED, []) : rp.judged(0, 'Passed!  - Failed: 0, Passed: 3'); } else out = rp.judged(0, 'ok');
      seen.push({ filter: part.filter, at, status: out.status, cat: out.cat });
      running -= 1;
      return out;
    };
    const r = await rp.runParts({ parts: [{ filter: 'A' }, { filter: 'B' }], start, max: 2, gb: 1, floorGb: 0, freeGb: () => 64, pollMs: 5 });
    return { r, seen, aRuns };
  };
  const once = await runShards(1);
  const second = once.seen.filter((x) => x.filter === 'A')[1];
  report('W5-3: a rules shard that exits 1 with 0 failed tests and a truncated log is infra_testhost and runs once more alone',
    once.seen[0]?.cat === 'infra_testhost' && once.aRuns === 2 && second?.at === 1 && once.r.results.every((x) => x?.status === 'pass')
      && once.r.decisions.some((d) => /infrastructure red \(infra_testhost\).*once more, alone/.test(d)), J(once));
  const twice = await runShards(2);
  const a = twice.r.results[0];
  report('W5-3: a crash that repeats when the shard runs alone is a red again, its category kept (the narrowing that asks for proof decides)',
    twice.aRuns === 2 && a?.status === 'red' && a.repeated === true && !a.notJudged && a.cat === 'infra_testhost', J(twice));
  const off = rp.judged(1, TRUNCATED, [rp.NO_INFRA_RETRY]);
  const fault = rp.judged(1, 'error MSB3027: could not copy', ['MSB3027', rp.NO_INFRA_RETRY]);
  report('W5-3: engines.<x>.infraRetry false: a crash red is not retried (classification stays); a build fault still is',
    off.status === 'red' && off.cat === 'infra_testhost' && fault.status === 'infra', J({ off, fault }));

  // The hand-backs such reds cause carry meta.infra and fail_category: the breaker counts none of them.
  const ev = await import(pathToFileURL(path.join(dir, 'harness', 'event.mjs')).href);
  const br = await import(pathToFileURL(path.join(dir, 'harness', 'breaker.mjs')).href);
  const hits = [];
  for (const task of ['T-W5A', 'T-W5B']) {
    for (let k = 0; k < 3; k += 1) {
      const note = 'Not landed: rules shard A failed (infrastructure: infra_testhost)';
      ev.emitEvent({ type: 'task.paused', agent: 'w5-train', task, msg: note, meta: { reasonKey: br.reasonKey(note), infra: true, fail_category: 'infra_testhost' } });
      hits.push(br.checkBreaker(task, note, 'w5-train'));
    }
  }
  const tripped = ev.readRecentEvents(500).filter((e) => e.type === 'task.breaker');
  report('W5-3: infra reds handed back three times per lane trip no breaker (0 hits), and failureClass calls them machine',
    hits.every((h) => h === null) && tripped.length === 0 && br.failureClass({ type: 'task.paused', meta: { fail_category: 'infra_native' } }) === 'machine',
    J({ hits, tripped: tripped.length }));
}

async function postLandChecks(dir, tmpRoot, report) {
  const post = await import(pathToFileURL(path.join(dir, 'harness', 'two-phase-post.mjs')).href);
  const repo = path.join(tmpRoot, 'w5-post-repo');
  fs.mkdirSync(repo, { recursive: true });
  const env = { ...process.env, GIT_AUTHOR_NAME: 't', GIT_AUTHOR_EMAIL: 't@example.invalid', GIT_COMMITTER_NAME: 't', GIT_COMMITTER_EMAIL: 't@example.invalid' };
  const g = (...a) => spawnSync('git', a, { cwd: repo, env, encoding: 'utf8', windowsHide: true });
  g('init', '-q', '-b', 'main'); fs.writeFileSync(path.join(repo, 'a.txt'), 'a\n'); g('add', '-A'); g('commit', '-q', '-m', 'a');
  const commit = g('rev-parse', 'HEAD').stdout.trim();
  const run = async (infraRetry) => {
    let running = 0; let most = 0; const calls = [];
    const land = async () => {
      running += 1; most = Math.max(most, running);
      await new Promise((r) => setTimeout(r, 10));
      running -= 1;
      calls.push(calls.length + 1);
      return calls.length === 1
        ? { status: 'red', code: 1, text: 'Building...\nNative Crash Reporting\nReceived signal SIGSEGV\n' }
        : { status: 'pass', code: 0, text: '[post-land] green\n' };
    };
    const r = await post.runPost({ root: tmpRoot, engine: 'unity', repo, target: 'main', commit, label: 'tip', deferred: ['build'], env: {},
      deps: { land }, refPrefix: 'w5/', id: 'w5-train', log: () => {}, infraRetry });
    return { r, calls: calls.length, most };
  };
  const on = await run(true);
  const off = await run(false);
  report('W5-2: a post-land run that crashes is retried exactly once at concurrency 1 and the verdict is the second run\'s',
    on.calls === 2 && on.most === 1 && on.r.status === 'pass', J(on));
  report('W5-2: with infraRetry false there is no retry, and the crash is no answer (infrastructure), never a red',
    off.calls === 1 && off.r.status === 'infra' && off.r.label === 'infrastructure' && off.r.fail_category === 'infra_native', J(off));
}

async function programBugChecks(dir, report) {
  const log = await import(pathToFileURL(path.join(dir, 'harness', 'infra-red-log.mjs')).href);
  const ir = await import(pathToFileURL(path.join(dir, 'harness', 'infra-red.mjs')).href);
  const note = { batch: 'T-1,T-2', tree: 'abc123', done: ['compile', 'rules'], last: 'rules' };
  const same = ir.resumePlan(note, { batch: 'T-1,T-2', tree: 'abc123' });
  const moved = ir.resumePlan(note, { batch: 'T-1,T-2', tree: 'def456' });
  const other = ir.resumePlan(note, { batch: 'T-1', tree: 'abc123' });
  const none = ir.resumePlan(null, { batch: 'T-1,T-2', tree: 'abc123' });
  const wrote = await log.spoolRed(dir, { train_id: 'tr-1', stage: 'rules A', fail_category: 'infra_testhost', why: 'cut short' });
  const spoolFile = path.join(dir, '.studio', 'stats', 'spool-reds.jsonl');
  const row = wrote ? JSON.parse(fs.readFileSync(spoolFile, 'utf8').trim().split('\n').at(-1)) : null;
  report('W5-4: after a harness error the next train of the same batch and tree skips the stages that finished green (pure decision)',
    same.resume && J(same.skip) === J(['compile', 'rules']) && !moved.resume && !other.resume && !none.resume, J({ same, moved, other }));
  report('W5-4: a classified red is spooled for the logbook with its fail_category (or skipped quietly without the stats module)',
    (wrote && row?.fail_category === 'infra_testhost' && row.stage === 'rules A') || (!wrote && !fs.existsSync(path.join(dir, 'harness', 'stats', 'spool.mjs'))), J(row));
}

export async function selftest({ dir, report, tmpRoot }) {
  const imp = (f) => import(pathToFileURL(path.join(dir, 'harness', f)).href);
  const ir = await imp('infra-red.mjs');
  const proof = await imp('engine-proof.mjs');
  const hang = await imp('land-hang.mjs');
  const rp = await imp('rules-parts.mjs');
  await classifierChecks(ir, proof, report);
  await landChecks(proof, hang, report);
  await rulesChecks(dir, rp, report);
  await postLandChecks(dir, tmpRoot, report);
  await programBugChecks(dir, report);
}
