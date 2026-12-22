#!/usr/bin/env node
/**
 * qa/verify-pr-0a-p0.mjs — Regression suite for PR-0A-p0 (v3.2 Section 4 Phase-0 PR-0A gaps).
 * Verifies: (a) H-1218c/U-1217o same-tip verdict reuse, verifyDue, clearHold with st.hold===null, HF-10 cancel;
 * (b) PR-02 disk floor authority beside an admitting RAM guard;
 * (c) U-1219a (D8) >90m bisect quarantine + P0 fix task + auto-lift + maxUnverifiedLandings;
 * (d) U-1219d-1/2 rules.guard queue gate + train.alone glob solo boarding;
 * (f) U-1219d-8 the stall.testMaxMin bound + game-config-check.
 * The gate, quarantine, clear, full-run, ladder, pause and live-process checks are in qa/verify-pr0a-p0-refine.mjs.
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath, pathToFileURL } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const imp = (rel) => import(pathToFileURL(path.join(ROOT, rel)).href);

const results = [];
function check(name, cond, detail = '') {
  results.push({ name, pass: Boolean(cond), detail });
  console.log(`${cond ? 'PASS' : 'FAIL'} ${name}${!cond && detail ? ` — ${detail}` : ''}`);
}

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'verify-pr-0a-p0-'));
const GIT_ENV = {
  ...process.env,
  GIT_AUTHOR_NAME: 'tester',
  GIT_AUTHOR_EMAIL: 'tester@example.invalid',
  GIT_COMMITTER_NAME: 'tester',
  GIT_COMMITTER_EMAIL: 'tester@example.invalid',
};
const git = (cwd, ...args) => spawnSync('git', args, { cwd, env: GIT_ENV, encoding: 'utf8', windowsHide: true });

function makeRepo(name) {
  const dir = path.join(tmp, name);
  fs.mkdirSync(dir, { recursive: true });
  git(dir, 'init', '-q', '-b', 'main');
  git(dir, 'config', 'core.autocrlf', 'false');
  fs.writeFileSync(path.join(dir, 'base.txt'), 'v1\n');
  git(dir, 'add', '-A');
  git(dir, 'commit', '-q', '-m', 'base');
  const tip = git(dir, 'rev-parse', 'main').stdout.trim();
  return { dir, tip };
}

// Every event of this run goes to a scratch log.
process.env.AGENT_EVENTS_FILE = path.join(tmp, 'events.jsonl');

try {
  // ---- (a) H-1218c / U-1217o: same-tip verdict reuse + clearHold with st.hold === null ----
  {
    const tp = await imp('harness/two-phase.mjs');
    const stMod = await imp('harness/two-phase-state.mjs');
    const studio = path.join(tmp, 'studio-a');
    fs.mkdirSync(path.join(studio, '.studio', 'engine'), { recursive: true });
    const { dir: repo, tip } = makeRepo('repo-a');
    const cfg = { twoPhase: { on: true, maxUnverified: 1, baseCheck: false, buildOnRed: false } };
    const at = new Date().toISOString();
    const stFile = tp.stateFile(studio, 'unity');
    const baseState = {
      entries: [{
        train: 'tr-1', at, from: tip, to: tip, merge: null, deferred: ['build'],
        lanes: [{ task: 'T-10', agent: null, branch: null, head: tip }], bisect: false, afterRevert: 'T-0',
      }],
      verify: null, hold: null, pending: null, playRestAck: false, history: [],
    };
    fs.writeFileSync(stFile, JSON.stringify(baseState, null, 2));

    let calls = 0;
    const redLand = async () => {
      calls += 1;
      return { status: 'red', text: '[post-land] red\nAssertion failed: expected 1 got 2\n', failures: ['FooTest.Bar'] };
    };
    const r1 = await tp.twoPhaseTick({
      root: studio, engine: 'unity', cfg, repo, target: 'main', queued: 0, id: 'chk-1',
      log: () => {}, env: process.env, deps: { land: redLand },
    });
    // Simulate st.hold === null while st.verify holds finished red verdict on tip (the H-1218c bug state)
    const st1 = tp.readState(studio, 'unity');
    st1.hold = null;
    fs.writeFileSync(stFile, JSON.stringify(st1, null, 2));

    const r2 = await tp.twoPhaseTick({
      root: studio, engine: 'unity', cfg, repo, target: 'main', queued: 0, id: 'chk-2',
      log: () => {}, env: process.env, deps: { land: redLand },
    });
    check('PR0A-P0-1a: same-tip finished red verdict reused with 0 extra Unity runs (INV-0A.1)',
      r1.go === false && calls === 1 && r2.reused === true && r2.status === 'red',
      `calls=${calls} r2=${JSON.stringify(r2)}`);

    const dueAfterTerm = stMod.verifyDue({ st: st1, tp: { maxUnverified: 1 }, queued: 0, tip });
    check('PR0A-P0-1b: verifyDue on finished red verdict is not "under way"',
      dueAfterTerm.due === false && dueAfterTerm.reused === true && dueAfterTerm.status === 'red',
      JSON.stringify(dueAfterTerm));

    // clearHold with st.hold === null must succeed, stamp st.verify.cleared, and print expected line
    const cli = spawnSync(process.execPath, [
      path.join(ROOT, 'harness', 'two-phase.mjs'), 'clear', '--engine', 'unity', '--by', 'fable', '--why', 'known red',
    ], { cwd: studio, env: { ...process.env, STUDIO_MAIN_ROOT: studio }, encoding: 'utf8', windowsHide: true });
    const stCleared = tp.readState(studio, 'unity');
    const shortTip = tip.slice(0, 8);
    const r3 = await tp.twoPhaseTick({
      root: studio, engine: 'unity', cfg, repo, target: 'main', queued: 1, id: 'chk-3',
      log: () => {}, env: process.env, deps: { land: redLand },
    });
    check('PR0A-P0-1c: clear with st.hold===null stamps cleared, prints message, and train proceeds with 0 re-runs',
      cli.status === 0
        && cli.stdout.includes(`cleared red verdict on ${shortTip} (no active hold)`)
        && Boolean(stCleared.verify?.cleared?.by === 'fable')
        && r3.go === true && calls === 1,
      `exit=${cli.status} out=${cli.stdout.trim()} calls=${calls} r3=${JSON.stringify(r3)}`);

    // Cancelled result (HF-10) is NEVER treated as a finished verdict
    const cancelStudio = path.join(tmp, 'studio-cancel');
    fs.mkdirSync(path.join(cancelStudio, '.studio', 'engine'), { recursive: true });
    fs.writeFileSync(tp.stateFile(cancelStudio, 'unity'), JSON.stringify(baseState, null, 2));
    let cancelCalls = 0;
    const cancelLand = async () => { cancelCalls += 1; return { status: 'cancelled', why: 'user cancel' }; };
    const rc1 = await tp.twoPhaseTick({
      root: cancelStudio, engine: 'unity', cfg, repo, target: 'main', queued: 0, id: 'can-1',
      log: () => {}, env: process.env, deps: { land: cancelLand },
    });
    const stCan = tp.readState(cancelStudio, 'unity');
    const fvCan = typeof stMod.finishedTipVerdict === 'function' ? stMod.finishedTipVerdict(stCan.verify, tip) : 'missing';
    check('PR0A-P0-1d: cancelled post-land (HF-10) is never treated as a finished verdict',
      rc1.cancelled === true && rc1.go === false && fvCan === null && stCan.verify?.open === true && cancelCalls === 1,
      `rc1=${JSON.stringify(rc1)} fv=${JSON.stringify(fvCan)} open=${stCan.verify?.open}`);
  }

  // ---- (b) the disk floor beside the RAM guard ----
  {
    const sg = await imp('harness/start-gate.mjs');
    const admit = { ok: true, reason: 'fits', why: 'fits' };
    // Disk floor (PR-02) stays authoritative even when the RAM guard admits
    const diskRefuse = sg.startGate({
      role: 'builder', tool: 'codex', byHand: true,
      deps: {
        autostartOn: () => true, readWinddown: () => null, budgetStatus: () => [], exhaustedUntil: () => null,
        spendBreaker: () => ({ deny: false, action: 'normal' }), bibleGuard: () => ({ ok: true }),
        styleLockGuard: () => ({ ok: true }),
        diskGuard: () => ({ ok: false, reason: 'disk_below_hard_floor', why: 'disk_below_hard_floor: 7 GB < 10 GB' }),
        launchGuard: () => admit,
      },
    });
    check('PR0A-P0-2b: PR-02 disk floor remains authoritative when the RAM guard admits',
      diskRefuse.allow === false && diskRefuse.reasons.some((r) => r.includes('disk_below_hard_floor')),
      JSON.stringify(diskRefuse));
  }

  // ---- (c) U-1219a (D8): > 90 min bisect auto-quarantine + P0 fix task + auto-lift + ladder ceiling ----
  {
    const tp = await imp('harness/two-phase.mjs');
    const eq = await imp('harness/engine-quarantine.mjs');
    const lad = await imp('harness/post-land-ladder.mjs');
    const bu = await imp('harness/bisect-units.mjs');
    const studio = path.join(tmp, 'studio-c');
    fs.mkdirSync(path.join(studio, 'studio'), { recursive: true });
    fs.mkdirSync(path.join(studio, '.studio', 'engine'), { recursive: true });
    fs.writeFileSync(path.join(studio, 'studio', 'game.json'), JSON.stringify({
      engines: { unity: { twoPhase: { on: true, maxUnverified: 1, maxBlockingBisectMin: 90, buildOnRed: false } } },
    }, null, 2));
    fs.writeFileSync(path.join(studio, 'studio', 'NEXT.md'), '# Next\n\n- [ ] **T-100** [P2] Existing task\n');

    const { dir: repo, tip: baseTip } = makeRepo('repo-c');
    // Build 28 separable lane commits so ceil(log2(28)) * 20 = 5 * 20 = 100 min > 90 min
    const lanes = [];
    let prev = baseTip;
    for (let i = 1; i <= 28; i += 1) {
      fs.writeFileSync(path.join(repo, `f${i}.txt`), `lane ${i}\n`);
      git(repo, 'add', '-A');
      git(repo, 'commit', '-q', '-m', `lane ${i}`);
      const sha = git(repo, 'rev-parse', 'HEAD').stdout.trim();
      lanes.push({ task: `T-${200 + i}`, before: prev, prefix: sha, head: sha });
      prev = sha;
    }
    const tip = prev;
    const at = new Date().toISOString();
    fs.writeFileSync(tp.stateFile(studio, 'unity'), JSON.stringify({
      entries: [{ train: 'tr-big', at, from: baseTip, to: tip, merge: tip, deferred: ['play-rest'], lanes, bisect: true }],
      verify: null, hold: null, pending: null, playRestAck: false, history: [],
    }, null, 2));

    const est = typeof bu.estimateBisectMin === 'function' ? bu.estimateBisectMin({ unitsCount: 28, medianStepMin: 20 }) : null;
    // This fixture is not the studio the harness runs in, so the board command is a stand-in that writes its board.
    const fileTask = ({ root, title }) => {
      fs.appendFileSync(path.join(root, 'studio', 'NEXT.md'), `- [ ] **T-101** [P0] ${title}\n`);
      return { id: 'T-101' };
    };
    let landCalls = 0;
    const redLand = async () => {
      landCalls += 1;
      return {
        status: 'red',
        text: '[post-land] red\nAssert.AreEqual failed: expected 42 actual 0\nStack: SliceTurnaroundTests.cs:88\n',
        failures: ['SliceTurnaroundTests.VehicleAtServicePoint'],
        failureMessages: ['Assert.AreEqual failed: expected 42 actual 0'],
      };
    };
    const out = await tp.twoPhaseTick({
      root: studio, engine: 'unity',
      cfg: { twoPhase: { on: true, maxUnverified: 1, maxBlockingBisectMin: 90, medianStepMin: 20, buildOnRed: false } },
      repo, target: 'main', queued: 0, id: 'chk-big', log: () => {}, env: process.env,
      deps: { land: redLand, createTask: fileTask },
    });
    const activeQ = eq.activeQuarantine(studio, 'unity');
    const qEntry = activeQ.find((e) => e.test === 'SliceTurnaroundTests.VehicleAtServicePoint');
    const handoffPath = out.task ? path.join(studio, 'studio', 'handoffs', `${out.task}.md`) : '';
    const handoffText = handoffPath && fs.existsSync(handoffPath) ? fs.readFileSync(handoffPath, 'utf8') : '';
    const nextText = fs.readFileSync(path.join(studio, 'studio', 'NEXT.md'), 'utf8');
    const ttlH = qEntry ? Math.round((Date.parse(qEntry.until) - Date.parse(qEntry.at)) / 3600000) : 0;

    check('PR0A-P0-3a: >90m bisect skips Gate-1 bisect, auto-quarantines red test (48h, rule=bisect_over_budget), opens P0 task',
      est?.estimatedBisectMin === 100
        && out.go === true && out.quarantined === true && landCalls === 1
        && Boolean(qEntry) && qEntry.rule === 'bisect_over_budget' && qEntry.autoLiftOnTaskDone === true && ttlH === 48
        && nextText.includes(`**${out.task}**`) && nextText.includes('[P0]')
        && handoffText.includes('SliceTurnaroundTests.VehicleAtServicePoint')
        && handoffText.includes('Assert.AreEqual failed: expected 42 actual 0')
        && handoffText.includes(`${baseTip}..${tip}`),
      JSON.stringify({ est, out, landCalls, qEntry, ttlH }));

    // Auto-lift when P0 task is marked done
    const doneNext = nextText.replace(`- [ ] **${out.task}**`, `- [x] **${out.task}**`);
    fs.writeFileSync(path.join(studio, 'studio', 'NEXT.md'), doneNext);
    const lifted = eq.liftDue(studio, 'unity');
    const afterLift = eq.activeQuarantine(studio, 'unity');
    check('PR0A-P0-3b: quarantine auto-lifts when P0 fix task is marked done',
      lifted.length === 1 && lifted[0].e.test === 'SliceTurnaroundTests.VehicleAtServicePoint' && afterLift.length === 0,
      JSON.stringify({ lifted: lifted.length, afterLift }));

    // The ceiling of 20 (D12) on top of the HF-09 floor rule: the size stays under it, and a red never raises size 1.
    const lCfg = lad.ladderOf({ twoPhase: { on: true, maxUnverifiedLandings: true } });
    const sUp = lad.nextSize(20, 'green', lCfg);
    const sDown = lad.nextSize(1, 'red_unpinned', lCfg);
    check('PR0A-P0-3d: maxUnverifiedLandings caps the ladder at 20 while preserving the HF-09 floor',
      lCfg.cap === 20 && sUp.next === 20 && sDown.next === 1,
      JSON.stringify({ lCfg, sUp, sDown }));
  }

  // ---- (d) U-1219d-1 & U-1219d-2: rules.guard queue gate + train.alone glob solo boarding ----
  {
    const qc = await imp('harness/queue-compile.mjs');
    const ctl = await imp('harness/engine-train-control.mjs');
    const studio = path.join(tmp, 'studio-d');
    fs.mkdirSync(path.join(studio, '.studio', 'engine'), { recursive: true });
    const cfg = {
      rules: { guard: { globs: ['Assets/Rules/**', 'Assets/Sim/**'], filter: 'Category=Determinism|Category=Parity' } },
      train: { alone: ['Assets/Rules/**', 'Assets/Sim/**'] },
    };
    const lane = { task: 'T-50', branch: 'unity/t-50', head: 'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa' };

    const redGuard = typeof qc.checkRulesGuard === 'function' ? qc.checkRulesGuard({
      root: studio, engine: 'unity', s: { cfg }, lane, tip: 'bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb',
      changed: ['Assets/Rules/Economy.cs'],
      runGuard: () => ({ status: 'red', passed: 14, failed: 2, failures: ['DetTest.A', 'ParTest.B'] }),
    }) : null;

    let runCount = 0;
    const greenGuard1 = typeof qc.checkRulesGuard === 'function' ? qc.checkRulesGuard({
      root: studio, engine: 'unity', s: { cfg },
      lane: { ...lane, head: 'cccccccccccccccccccccccccccccccccccccccc' },
      tip: 'bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb',
      changed: ['Assets/Sim/Clock.cs'],
      runGuard: () => { runCount += 1; return { status: 'pass', passed: 16, failed: 0 }; },
    }) : null;
    const greenGuard2 = typeof qc.checkRulesGuard === 'function' ? qc.checkRulesGuard({
      root: studio, engine: 'unity', s: { cfg },
      lane: { ...lane, head: 'cccccccccccccccccccccccccccccccccccccccc' },
      tip: 'bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb',
      changed: ['Assets/Sim/Clock.cs'],
      runGuard: () => { runCount += 1; return { status: 'pass', passed: 16, failed: 0 }; },
    }) : null;

    check('PR0A-P0-4a: rules.guard refuses red guard with error="rules-guard" & totals, passes + caches green by exact head SHA',
      redGuard?.refused === true && redGuard.error === 'rules-guard' && redGuard.passed === 14 && redGuard.failed === 2
        && greenGuard1?.ok === true && greenGuard2?.reused === true && runCount === 1,
      JSON.stringify({ redGuard, greenGuard1, greenGuard2, runCount }));

    const aloneHit = ctl.laneAloneWhy({ cfg, lane: { task: 'T-50', files: ['Assets/Rules/Economy.cs'] } });
    const batch = ctl.selectBatch([
      { task: 'T-50', files: ['Assets/Rules/Economy.cs'] },
      { task: 'T-51', files: ['Assets/Art/Prop.png'] },
    ], { cfg });
    check('PR0A-P0-4b: train.alone globs mark matching C# lane solo in selectBatch (INV-0A.3)',
      aloneHit === 'Assets/Rules/Economy.cs' && batch.alone === 'T-50' && batch.lanes.length === 1 && batch.lanes[0].task === 'T-50',
      JSON.stringify({ aloneHit, batch }));
  }

  // ---- (f) U-1219d-8: the bound of the test-child immunity (the clock and the process list are stand-ins) ----
  {
    const stall = await imp('harness/stall.mjs');
    const gcc = await imp('harness/game-config-check.mjs');
    const studio = path.join(tmp, 'studio-f');
    fs.mkdirSync(path.join(studio, 'studio'), { recursive: true });
    fs.writeFileSync(path.join(studio, 'studio', 'game.json'), JSON.stringify({ stall: { testMaxMin: 120 }, config: { strict: true } }));
    const cfgCheck = gcc.checkGameConfigFile(studio);

    const tStart = Date.parse('2026-12-20T08:00:00Z');
    const agent = `verify-pr0a-builder-${process.pid}`;
    const session = { agent, role: 'builder', pid: 42000, startedAt: new Date(tStart).toISOString() };
    const mkProcs = (cpuMs, name = 'dotnet.exe', cmd = 'dotnet test SimTests.csproj') => () => [
      { pid: 42000, ppid: 1, name: 'node.exe', cmd: 'node agent.mjs', cpuMs: 100 },
      { pid: 42001, ppid: 42000, name, cmd, cpuMs },
    ];
    stall.clearStall(agent);
    // Initial observation at t=0
    stall.observe(session, { cwd: studio, now: tStart, events: [], listProcs: mkProcs(1000) });
    // At t=100 min (past 15m stallMin AND past 90m maxMin, inside 120m testMaxMin): advancing dotnet child -> NOT stalled
    const vMid = stall.observe(session, { cwd: studio, now: tStart + 100 * 60000, events: [], listProcs: mkProcs(55000) });
    // At t=125 min (past 120m stall.testMaxMin): immunity ends -> STALLED
    const vOver = stall.observe(session, { cwd: studio, now: tStart + 125 * 60000, events: [], listProcs: mkProcs(90000) });
    stall.clearStall(agent);

    check('PR0A-P0-6: live child dotnet process prevents false stall inside stall.testMaxMin (120m), expires after 120m, and strict config accepts stall (INV-0A.5)',
      cfgCheck.errors.length === 0 && vMid.stalled === false && vOver.stalled === true,
      JSON.stringify({ cfgErrors: cfgCheck.errors, vMid, vOver }));
  }
} finally {
  fs.rmSync(tmp, { recursive: true, force: true });
}

const passed = results.filter((r) => r.pass).length;
console.log(`\nPR-0A-p0 summary: ${passed}/${results.length} PASS`);
process.exit(passed === results.length ? 0 : 1);
