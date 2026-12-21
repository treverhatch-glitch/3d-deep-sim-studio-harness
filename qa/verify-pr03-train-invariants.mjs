#!/usr/bin/env node
/**
 * qa/verify-pr03-train-invariants.mjs — Wave 4 PR-03 (NGS-10 train invariants, culprit verdict, pre-flight brief,
 * overseer window + ack extension, porter Play access) regression suite.
 * Run: node qa/verify-pr03-train-invariants.mjs
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const TMP = fs.mkdtempSync(path.join(os.tmpdir(), 'verify-pr03-'));
const results = [];
const rec = (id, ok, detail = '') => results.push({ id, ok: Boolean(ok), detail: ok ? '' : String(detail).slice(0, 1400) });
async function check(id, fn) {
  try { const r = await fn(); rec(id, r?.ok, r?.detail); } catch (e) { rec(id, false, `THREW: ${e?.stack || e}`); }
}
const imp = (rel) => import(pathToFileURL(path.join(REPO, rel)).href);

await check('PR03-01 all 4 train state-machine invariants reject invalid transitions with typed codes', async () => {
  const { checkTrainInvariants, TRAIN_INVARIANT_CODES } = await imp('harness/train-invariants.mjs');
  const dupRun = checkTrainInvariants({
    stage: 'rules', targetTip: 'abc12345', runningStages: [{ stage: 'rules', targetTip: 'abc12345' }],
  });
  const dupGreen = checkTrainInvariants({
    stage: 'post-land', targetTip: 'abc12345', completedGreenStages: [{ stage: 'post-land', tip: 'abc12345' }],
  });
  const upg = checkTrainInvariants({ stage: 'land', targetTip: 'abc12345', upgradeLockActive: true });
  const solo = checkTrainInvariants({
    stage: 'land', targetTip: 'abc12345', batch: [{ task: 'T-1', rideAlone: true }, { task: 'T-2' }],
  });
  const soloOk = checkTrainInvariants({
    stage: 'land', targetTip: 'abc12345', batch: [{ task: 'T-1', rideAlone: true }],
  });
  const holdBad = checkTrainInvariants({
    stage: 'land', targetTip: 'abc12345', batch: [{ task: 'T-2', afterHold: 'T-1' }], landedTasks: [],
  });
  const holdOk = checkTrainInvariants({
    stage: 'land', targetTip: 'abc12345', batch: [{ task: 'T-2', afterHold: 'T-1' }], landedTasks: ['T-1'],
  });
  return {
    ok: !dupRun.ok && dupRun.code === TRAIN_INVARIANT_CODES.NO_DUPLICATE_STAGE_ON_TIP
      && !dupGreen.ok && dupGreen.code === TRAIN_INVARIANT_CODES.NO_DUPLICATE_STAGE_ON_TIP
      && !upg.ok && upg.code === TRAIN_INVARIANT_CODES.NO_TRAIN_DURING_UPGRADE
      && !solo.ok && solo.code === TRAIN_INVARIANT_CODES.RESPECT_RIDE_ALONE && soloOk.ok
      && !holdBad.ok && holdBad.code === TRAIN_INVARIANT_CODES.RESPECT_AFTER_HOLDS && holdOk.ok,
    detail: JSON.stringify({ dupRun, dupGreen, upg, solo, soloOk, holdBad, holdOk }),
  };
});

await check('PR03-02 upgrade.lock blocks trainAuto and runUnityTrain, and post-land-schedule enforces duplicate tip', async () => {
  const { withUpgradeLock, TRAIN_INVARIANT_CODES } = await imp('harness/train-invariants.mjs');
  const { trainAuto } = await imp('harness/train-auto.mjs');
  const { runUnityTrain } = await imp('harness/unity-train.mjs');
  const { decidePostLand } = await imp('harness/post-land-schedule.mjs');
  const root = path.join(TMP, 'upg-lock');
  fs.mkdirSync(path.join(root, '.studio', 'locks'), { recursive: true });
  let duringAuto = null;
  let duringTrain = null;
  await withUpgradeLock(root, { ref: 'origin/main' }, async () => {
    duringAuto = trainAuto(root, {});
    duringTrain = await runUnityTrain({ root, engine: 'unity' });
  });
  const afterAuto = trainAuto(root, {});
  const dup = decidePostLand({
    due: { due: true }, tip: 'deadbeef', completedGreenStages: [{ stage: 'post-land', targetTip: 'deadbeef' }],
  });
  return {
    ok: duringAuto.on === false && duringAuto.code === TRAIN_INVARIANT_CODES.NO_TRAIN_DURING_UPGRADE
      && duringTrain.ok === false && duringTrain.code === TRAIN_INVARIANT_CODES.NO_TRAIN_DURING_UPGRADE
      && afterAuto.on === true
      && dup.action === 'skip' && dup.code === TRAIN_INVARIANT_CODES.NO_DUPLICATE_STAGE_ON_TIP,
    detail: JSON.stringify({ duringAuto, duringTrain, afterAuto, dup }),
  };
});

await check('PR03-03 bisect-units read-set pre-ranking probes sole overlapping lane #1 and caps at maxProbes', async () => {
  const { unitStep, rankSuspectsByReadSet, bisectMaxProbes, DEFAULT_BISECT_MAX_PROBES } = await imp('harness/bisect-units.mjs');
  const lanes = Array.from({ length: 10 }, (_, i) => ({
    task: `T-${1600 + i}`,
    files: i === 7 ? ['Assets/Sim/Economy.cs', 'Assets/Sim/Market.cs'] : [`Assets/UI/Panel${i}.cs`],
  }));
  const readSets = { 'SimTests.EconomyTick': ['Assets/Sim/Economy.cs'] };
  const ranked = rankSuspectsByReadSet(lanes, ['SimTests.EconomyTick'], readSets);
  const probe1 = unitStep({
    n: 10, results: [{ k: 10, status: 'red', failures: ['SimTests.EconomyTick'] }],
    lanes, readSets, cfg: { bisect: { maxProbes: 6 } },
  });
  const capped = unitStep({
    n: 64,
    results: [
      { k: 64, status: 'red', failures: ['SimTests.EconomyTick'] },
      { k: 32, status: 'pass' }, { k: 48, status: 'pass' }, { k: 56, status: 'pass' },
    ],
    cfg: { bisect: { maxProbes: 3 } },
  });
  return {
    ok: DEFAULT_BISECT_MAX_PROBES === 6 && bisectMaxProbes({}) === 6 && bisectMaxProbes({ bisect: { maxProbes: 4 } }) === 4
      && ranked.uniqueTop?.task === 'T-1607' && ranked.uniqueTop?.index === 7
      && probe1.step === 'run' && probe1.k === 7 && probe1.preRanked === true && probe1.suspect === 'T-1607'
      && capped.step === 'capped' && capped.needsDecision === true && capped.maxProbes === 3,
    detail: JSON.stringify({ uniqueTop: ranked.uniqueTop, probe1, capped }),
  };
});

await check('PR03-04 status-truth and communicator render single top-level Culprit Verdict line', async () => {
  const { culpritVerdictLine, truthFacts } = await imp('harness/status-truth.mjs');
  const { statusText } = await imp('harness/communicator.mjs');
  const evs = [
    { type: 'task.train.unity.bisect', ts: new Date().toISOString(), meta: { culprit: 'T-1607', byName: true } },
  ];
  const line = culpritVerdictLine(evs);
  const none = culpritVerdictLine([]);
  const tf = truthFacts(null, { workers: [], events: evs, now: Date.now() });
  const text = statusText({
    now: Date.now(), t0: Date.now() - 600000, supRunning: true, workers: [], landed: [], perHour: 0,
    queue: [], held: [], blockers: [], ...tf,
  });
  const verdictLines = text.split('\n').filter((l) => l.startsWith('Culprit Verdict:'));
  return {
    ok: line === 'Culprit Verdict: T-1607 (bisect-by-name, high)'
      && /^Culprit Verdict: none /.test(none)
      && verdictLines.length === 1 && verdictLines[0] === line,
    detail: JSON.stringify({ line, none, verdictLines }),
  };
});

await check('PR03-05 prepare-brief and start-gate run main-tip pre-flight and print it at top of builder brief', async () => {
  const { preflightMainTip } = await imp('harness/train-invariants.mjs');
  const { templateBrief } = await imp('harness/prepare-brief.mjs');
  const { startGate } = await imp('harness/start-gate.mjs');
  const pfPass = preflightMainTip({ tests: ['Sim.A', 'Sim.B'], cache: { 'Sim.A': 'PASS', 'Sim.B': 'PASS' } });
  const pfRed = preflightMainTip({ tests: ['Sim.A', 'Sim.B'], runTest: () => ({ ok: false, failing: ['Sim.B'] }) });
  const brief = templateBrief({
    task: { id: 'T-888', title: 'Fix economy drift', priority: 'P1', role: 'builder', failingTests: ['Sim.B'] },
    history: [], handoff: '', lessons: [], qa: null, files: [], constraints: '', preflight: pfRed,
  });
  const firstLine = brief.split('\n')[0];
  const gate = startGate({
    role: 'builder', tool: 'claude', env: { STUDIO_MACHINE_SCAN: 'off' },
    task: { id: 'T-888', failingTests: ['Sim.A'], preflightCache: { 'Sim.A': 'PASS' } },
    deps: {
      autostartOn: () => true, readWinddown: () => null, budgetStatus: () => [], exhaustedUntil: () => null,
      spendBreaker: () => ({ action: 'normal', deny: false }), queuedRefusal: () => null, launchGuard: () => ({ ok: true }),
    },
  });
  return {
    ok: pfPass.status === 'PASS' && /^Main-Tip Pre-Flight: PASS/.test(pfPass.line)
      && pfRed.status === 'RED' && pfRed.line === 'Main-Tip Pre-Flight: RED (Sim.B)'
      && firstLine === 'Main-Tip Pre-Flight: RED (Sim.B)'
      && gate.preflight?.status === 'PASS',
    detail: JSON.stringify({ pfPass, pfRed, firstLine, gatePreflight: gate.preflight }),
  };
});

await check('PR03-06 overseer window honors engines.unity.overseer.windowMin (default 12) and ack extension', async () => {
  const { overseerWindowConfig, DEFAULT_OVERSEER_WINDOW_MIN } = await imp('harness/train-invariants.mjs');
  const { waitDecision, ackOverseerWindow } = await imp('harness/train-hold.mjs');
  const def = overseerWindowConfig({});
  const custom = overseerWindowConfig({ overseer: { windowMin: 18, ackExtendMin: 10 } });
  const root = path.join(TMP, 'ack-test');
  fs.mkdirSync(path.join(root, '.studio', 'train'), { recursive: true });
  fs.mkdirSync(path.join(root, '.studio', 'locks'), { recursive: true });
  // Pre-post an ack extending the tiny 0.002 min (120 ms) window by 0.008 min (~480 ms)
  ackOverseerWindow(root, { engine: 'unity', train: 'TR-9', by: 'overseer', extendMin: 0.008, now: Date.now() + 100 });
  const t0 = Date.now();
  const res = waitDecision(root, 'unity', 'TR-9', 0.002, ['TestA'], ['T-1'], { maxExtendMin: 1, pollMs: 40 });
  const elapsed = Date.now() - t0;
  return {
    ok: DEFAULT_OVERSEER_WINDOW_MIN === 12 && def.windowMin === 12 && custom.windowMin === 18 && custom.ackExtendMin === 10
      && res === null && elapsed >= 350,
    detail: JSON.stringify({ def, custom, res, elapsed }),
  };
});

await check('PR03-07 porterPlayAccess routes through shared editor-service check slot or pure-C# SimCli', async () => {
  const { porterPlayAccess } = await imp('harness/editor-service.mjs');
  const viaSvc = await porterPlayAccess({
    root: REPO, engine: 'unity', mode: 'auto', filter: 'SmokeTests',
    deps: {
      editorService: { serviceSettings: () => ({ off: false, check: true }) },
      requestEditor: async (req) => ({ ok: true, mode: req.mode, filter: req.filter }),
    },
  });
  const viaCli = await porterPlayAccess({
    root: REPO, engine: 'unity', mode: 'sim', args: ['--steps', '10'],
    deps: {
      editorService: { serviceSettings: () => ({ off: true, check: false }) },
      spawnSync: (cmd, args) => ({ status: 0, stdout: `${cmd} ${args.join(' ')}`, stderr: '' }),
    },
  });
  return {
    ok: viaSvc.ok === true && viaSvc.via === 'editor-service' && viaSvc.output?.mode === 'PlayMode'
      && viaCli.ok === true && viaCli.via === 'simcli' && /SimCli\.csproj/.test(viaCli.output?.stdout || ''),
    detail: JSON.stringify({ viaSvc, viaCli }),
  };
});

fs.rmSync(TMP, { recursive: true, force: true });
let fail = 0;
for (const r of results) { console.log(`[${r.ok ? 'PASS' : 'FAIL'}] ${r.id}${r.detail ? ` — ${r.detail}` : ''}`); if (!r.ok) fail += 1; }
console.log(`\nPR-03 verify summary: ${results.length - fail}/${results.length} PASS, ${fail} FAIL`);
process.exit(fail ? 1 : 0);
