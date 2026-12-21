#!/usr/bin/env node
/**
 * qa/verify-ngs8-sim-cache-checkpoints.mjs — PR-09 (NGS-8) regression suite.
 * Verifies:
 *   PR09-01: Pure-C# sim core Step(seed, startState, ticks) -> (state, stateHash) + dual-run determinism & first-diverging-tick
 *   PR09-02: Zero silent fallbacks — unknown action throws & increments unknownActionCount
 *   PR09-03: Content-addressed result cache — read-set isolation (outside=hit + minutesSaved, inside=miss), default full-tree glob, JSONL log
 *   PR09-04: Versioned day 0/7/14/30/60 checkpoints (seeds 1..3), nearest valid resolution, stale schemaVersion/rulesHash rejection, tick-0 + midgame
 *   PR09-05: Schema-drift guard — migrator round-trip passes v1->v2 and missing migration fails
 *   PR09-06: Hidden non-determinism static guards in check-sim-purity.mjs & check-sim-isolation.mjs (Dictionary iteration, DateTime.Now, Random, Thread, Jint)
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const UNITY_TPL = path.join(ROOT, 'engine', '_unity');
const SIM_CLI_PROJ = path.join(UNITY_TPL, 'tools', 'SimCli', 'SimCli.csproj');
const DOTNET = process.env.STUDIO_DOTNET || 'dotnet';

const results = [];
async function check(id, name, fn) {
  try {
    await fn();
    results.push({ id, name, ok: true });
    console.log(`PASS ${id}: ${name}`);
  } catch (err) {
    results.push({ id, name, ok: false, error: err?.message || String(err) });
    console.error(`FAIL ${id}: ${name} -> ${err?.message || err}`);
  }
}

function assert(cond, msg) {
  if (!cond) throw new Error(msg);
}

function runSimCli(args) {
  return spawnSync(DOTNET, ['run', '--no-build', '--project', SIM_CLI_PROJ, '--', ...args], {
    cwd: ROOT, encoding: 'utf8', windowsHide: true, timeout: 120000,
    env: { ...process.env, DOTNET_CLI_TELEMETRY_OPTOUT: '1', DOTNET_NOLOGO: '1' },
  });
}

// Build SimCli once so subsequent CLI invocations are fast.
const buildRes = spawnSync(DOTNET, ['build', SIM_CLI_PROJ, '-v', 'q'], {
  cwd: ROOT, encoding: 'utf8', windowsHide: true, timeout: 180000,
  env: { ...process.env, DOTNET_CLI_TELEMETRY_OPTOUT: '1', DOTNET_NOLOGO: '1' },
});

await check('PR09-01', 'Pure-C# sim Step(seed,startState,ticks)->(state,stateHash) & dual-run first-diverging-tick', async () => {
  assert(buildRes.status === 0, `SimCli build failed: ${buildRes.stderr || buildRes.stdout}`);
  const asm = JSON.parse(fs.readFileSync(path.join(UNITY_TPL, 'Assets', 'Sim', 'Sim.asmdef'), 'utf8'));
  assert(asm.noEngineReferences === true, 'Sim.asmdef must set noEngineReferences: true');
  assert(asm.autoReferenced === false, 'Sim.asmdef must set autoReferenced: false');
  assert((asm.references || []).length === 0, 'Sim.asmdef must have 0 references');
  const simCs = fs.readFileSync(path.join(UNITY_TPL, 'Assets', 'Sim', 'Sim.cs'), 'utf8');
  assert(!/\busing\s+(UnityEngine|UnityEditor|Jint)\b/.test(simCs), 'Sim.cs must not reference UnityEngine or Jint');

  const r1 = runSimCli(['step', '--seed', '1', '--ticks', '25']);
  const r2 = runSimCli(['step', '--seed', '1', '--ticks', '25']);
  assert(r1.status === 0 && r2.status === 0, `SimCli step failed (${r1.status}/${r2.status}): ${r1.stderr || r1.stdout}`);
  const j1 = JSON.parse(r1.stdout.trim().split(/\r?\n/).pop());
  const j2 = JSON.parse(r2.stdout.trim().split(/\r?\n/).pop());
  assert(typeof j1.stateHash === 'string' && j1.stateHash.length === 64, 'step must return 64-char SHA-256 stateHash');
  assert(j1.stateHash === j2.stateHash, `stateHash mismatch across back-to-back runs: ${j1.stateHash} vs ${j2.stateHash}`);
  assert(j1.unknownActionCount === 0, `expected unknownActionCount === 0, got ${j1.unknownActionCount}`);

  const okDual = runSimCli(['dual-check', '--seed', '1', '--ticks', '30']);
  assert(okDual.status === 0, `dual-check clean run failed: ${okDual.stderr || okDual.stdout}`);
  const okDualJson = JSON.parse(okDual.stdout.trim().split(/\r?\n/).pop());
  assert(okDualJson.ok === true && okDualJson.firstDivergingTick === -1, `unexpected clean dual-check: ${okDual.stdout}`);

  const badDual = runSimCli(['dual-check', '--seed', '1', '--ticks', '30', '--inject-drift-tick', '12']);
  assert(badDual.status !== 0, 'dual-check with injected drift at tick 12 must exit non-zero');
  const badDualJson = JSON.parse(badDual.stdout.trim().split(/\r?\n/).pop());
  assert(badDualJson.ok === false, 'drifted dual-check must report ok=false');
  assert(badDualJson.firstDivergingTick === 12, `expected firstDivergingTick=12, got ${badDualJson.firstDivergingTick}`);
  assert(badDualJson.hashA && badDualJson.hashB && badDualJson.hashA !== badDualJson.hashB, 'drifted hashes must differ');
});

await check('PR09-02', 'Zero silent fallbacks — unknown action throws & increments unknownActionCount', async () => {
  assert(buildRes.status === 0, 'SimCli build must succeed');
  const r = runSimCli(['unknown-action', '--seed', '1', '--action', 'TELEPORT_CHEAT']);
  assert(r.status !== 0, 'unknown-action must fail the gate (non-zero exit)');
  const j = JSON.parse(r.stdout.trim().split(/\r?\n/).pop());
  assert(j.threw === true, `expected unknown action to throw, got ${JSON.stringify(j)}`);
  assert(j.unknownActionCount >= 1, `expected unknownActionCount >= 1, got ${j.unknownActionCount}`);
});

await check('PR09-03', 'Content-addressed result cache: read-set isolation, default ["**/*"], JSONL telemetry', async () => {
  const rcPath = path.join(ROOT, 'harness', 'result-cache.mjs');
  assert(fs.existsSync(rcPath), 'harness/result-cache.mjs missing');
  const rc = await import(`file://${rcPath.replace(/\\/g, '/')}`);
  const rk = await import(`file://${path.join(ROOT, 'harness', 'rules-kept.mjs').replace(/\\/g, '/')}`);

  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'pr09-cache-'));
  try {
    // Default read set when missing/empty must be ["**/*"]
    const defRs = rc.resolveReadSet({ explicitGlobs: [] });
    assert(Array.isArray(defRs.reads) && defRs.reads.length === 1 && defRs.reads[0] === '**/*', `expected ["**/*"], got ${JSON.stringify(defRs)}`);

    // Build mini Unity asmdef tree with Alpha & Beta systems
    const mk = (rel, text) => {
      const f = path.join(tmp, rel);
      fs.mkdirSync(path.dirname(f), { recursive: true });
      fs.writeFileSync(f, text);
    };
    mk('Assets/Core/Game.Core.asmdef', JSON.stringify({ name: 'Game.Core', references: [], autoReferenced: false, noEngineReferences: true }));
    mk('Assets/Core/Core.cs', 'namespace Game.Core { public static class Core { public const int V = 1; } }\n');
    mk('Assets/Systems/Alpha/Game.Alpha.asmdef', JSON.stringify({ name: 'Game.Alpha', references: ['Game.Core'], autoReferenced: false, noEngineReferences: true }));
    mk('Assets/Systems/Alpha/Alpha.cs', 'namespace Game.Alpha { public static class A { public static int X() => 1; } }\n');
    mk('Assets/Systems/Alpha/Tests/Game.Alpha.Tests.asmdef', JSON.stringify({ name: 'Game.Alpha.Tests', references: ['Game.Alpha'], includePlatforms: ['Editor'], defineConstraints: ['UNITY_INCLUDE_TESTS'], autoReferenced: false }));
    mk('Assets/Systems/Alpha/Tests/AlphaTests.cs', '// alpha test\n');
    mk('Assets/Systems/Beta/Game.Beta.asmdef', JSON.stringify({ name: 'Game.Beta', references: ['Game.Core'], autoReferenced: false, noEngineReferences: true }));
    mk('Assets/Systems/Beta/Beta.cs', 'namespace Game.Beta { public static class B { public static int Y() => 2; } }\n');

    const alphaRs = rc.resolveReadSet({ unityDir: tmp, testId: 'Game.Alpha.Tests', explicitGlobs: ['Data/alpha.json'] });
    assert(!alphaRs.fallbackAll, `expected scoped read set for Game.Alpha.Tests, got ${JSON.stringify(alphaRs)}`);

    const k1 = rc.computeCacheKey({
      root: tmp, readSet: alphaRs.reads, excludes: alphaRs.excludes,
      engineVersion: '6000.6.7f1', scriptingDefines: ['UNITY_TEST', 'SIM_PURE'], testId: 'Game.Alpha.Tests', seed: 1,
    });
    assert(/^[0-9a-f]{64}$/.test(k1.key), `cache key must be 64-char SHA-256, got ${k1.key}`);

    // Store green verdict (90_000 ms = 1.5 min)
    rc.storeResult(tmp, k1.key, { verdict: 'pass', durationMs: 90000, commit: 'abc1234', at: '2026-12-20T00:00:00.000Z' });

    // Edit file OUTSIDE Alpha's declared read set (Beta.cs) -> exact key match -> CACHE HIT!
    mk('Assets/Systems/Beta/Beta.cs', 'namespace Game.Beta { public static class B { public static int Y() => 999; } }\n');
    const k2 = rc.computeCacheKey({
      root: tmp, readSet: alphaRs.reads, excludes: alphaRs.excludes,
      engineVersion: '6000.6.7f1', scriptingDefines: ['SIM_PURE', 'UNITY_TEST'], testId: 'Game.Alpha.Tests', seed: 1,
    });
    assert(k2.key === k1.key, 'modifying a file outside declared read set must preserve the cache key');
    const hit = rc.lookupResult(tmp, k2.key);
    assert(hit && hit.verdict === 'pass' && hit.at === '2026-12-20T00:00:00.000Z', 'expected exact cache hit preserving original at');

    // Edit file INSIDE Alpha's declared read set (Alpha.cs) -> key MUST invalidate -> CACHE MISS!
    mk('Assets/Systems/Alpha/Alpha.cs', 'namespace Game.Alpha { public static class A { public static int X() => 2; } }\n');
    const k3 = rc.computeCacheKey({
      root: tmp, readSet: alphaRs.reads, excludes: alphaRs.excludes,
      engineVersion: '6000.6.7f1', scriptingDefines: ['SIM_PURE', 'UNITY_TEST'], testId: 'Game.Alpha.Tests', seed: 1,
    });
    assert(k3.key !== k1.key, 'modifying a file inside declared read set must invalidate the cache key');
    assert(rc.lookupResult(tmp, k3.key) === null, 'invalidated key must miss');

    // Failed verdict must NEVER be reused as green
    rc.storeResult(tmp, k3.key, { verdict: 'fail', durationMs: 12000, commit: 'abc1234' });
    assert(rc.lookupResult(tmp, k3.key) === null, 'a cached fail verdict must never be returned as a green hit');

    // Record stage JSONL telemetry
    const rec = rc.recordCacheStage(tmp, { stage: 'rules', engine: 'unity', train: 'tr-1', commit: 'abc1234', hits: 1, misses: 1, durationSavedMs: 90000 });
    assert(rec.hits === 1 && rec.misses === 1 && rec.hitRate === 0.5 && rec.minutesSaved === 1.5, `bad telemetry record: ${JSON.stringify(rec)}`);
    const jsonlPath = path.join(tmp, '.studio', 'result-cache.jsonl');
    assert(fs.existsSync(jsonlPath), '.studio/result-cache.jsonl not written');
    const parsedLine = JSON.parse(fs.readFileSync(jsonlPath, 'utf8').trim().split(/\r?\n/).pop());
    assert(parsedLine.minutesSaved === 1.5 && parsedLine.hitRate === 0.5, 'JSONL record missing hitRate/minutesSaved');
    const summaryLine = rk.keptCacheLine(rec);
    assert(summaryLine.includes('1.5') && summaryLine.includes('50%'), `unexpected summary line: ${summaryLine}`);
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

await check('PR09-04', 'Checkpoints day 0/7/14/30/60 (seeds 1-3), stale schema/rulesHash rejection, tick-0 & midgame', async () => {
  const cpPath = path.join(ROOT, 'harness', 'checkpoints.mjs');
  assert(fs.existsSync(cpPath), 'harness/checkpoints.mjs missing');
  const cp = await import(`file://${cpPath.replace(/\\/g, '/')}`);

  assert(JSON.stringify(cp.CHECKPOINT_DAYS) === JSON.stringify([0, 7, 14, 30, 60]), `wrong days: ${cp.CHECKPOINT_DAYS}`);
  assert(JSON.stringify(cp.CHECKPOINT_SEEDS) === JSON.stringify([1, 2, 3]), `wrong seeds: ${cp.CHECKPOINT_SEEDS}`);

  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'pr09-cp-'));
  try {
    const rulesHash = cp.computeRulesHash(path.join(UNITY_TPL, 'Assets', 'Sim'));
    assert(/^[0-9a-f]{64}$/.test(rulesHash), 'computeRulesHash must return 64-char SHA-256');

    // Generate live day 0, 7, 14 checkpoints for seed 1 via SimCli
    const gen = cp.generateCheckpoints({
      root: tmp, unityDir: UNITY_TPL, schemaVersion: 2, rulesHash, seeds: [1], days: [0, 7, 14],
    });
    assert(gen.ok && gen.written.length === 3, `generateCheckpoints failed: ${JSON.stringify(gen)}`);

    // Nearest valid checkpoint for targetDay 20 must be day 14
    const near = cp.resolveNearestCheckpoint(tmp, { schemaVersion: 2, rulesHash, seed: 1, targetDay: 20 });
    assert(near.ok && near.checkpoint.day === 14, `expected day 14 checkpoint, got ${JSON.stringify(near)}`);

    // Stale schemaVersion must reject reuse
    const badVer = cp.resolveNearestCheckpoint(tmp, { schemaVersion: 3, rulesHash, seed: 1, targetDay: 20 });
    assert(!badVer.ok, 'stale schemaVersion must reject checkpoint reuse');

    // Stale rulesHash must reject reuse
    const badHash = cp.resolveNearestCheckpoint(tmp, { schemaVersion: 2, rulesHash: '0'.repeat(64), seed: 1, targetDay: 20 });
    assert(!badHash.ok, 'stale rulesHash must reject checkpoint reuse');

    // Tampered internal schemaVersion inside current folder must also be rejected by validator
    const badInternal = cp.validateCheckpoint({ ...near.checkpoint, schemaVersion: 1 }, { expectedSchemaVersion: 2, expectedRulesHash: rulesHash });
    assert(!badInternal.ok, 'mismatched internal schemaVersion must be rejected');

    // Dedicated midgame entry point matches tick-0 cold run
    const mid = runSimCli(['midgame', '--checkpoint', near.file, '--ticks', '20']);
    assert(mid.status === 0, `SimCli midgame failed: ${mid.stderr || mid.stdout}`);
    const midJson = JSON.parse(mid.stdout.trim().split(/\r?\n/).pop());
    const cold = runSimCli(['step', '--seed', '1', '--ticks', String(midJson.endTick)]);
    assert(cold.status === 0, `SimCli cold step failed: ${cold.stderr || cold.stdout}`);
    const coldJson = JSON.parse(cold.stdout.trim().split(/\r?\n/).pop());
    assert(midJson.stateHash === coldJson.stateHash, `midgame hash ${midJson.stateHash} != tick-0 cold hash ${coldJson.stateHash}`);
    assert(midJson.unknownActionCount === 0, 'midgame must have 0 unknown actions');

    // Nightly plan requires tick-0 cold run per seed (1..3) + dedicated midgame test
    const plan = cp.buildNightlyPlan({ schemaVersion: 2, rulesHash });
    assert(plan.tick0Runs.length === 3 && plan.tick0Runs.every((r) => r.startTick === 0), 'nightly plan must run tick-0 for seeds 1..3');
    assert(plan.midgameTest && plan.midgameTest.entryPoint === 'start-midgame', 'nightly plan must include dedicated start-midgame entry test');
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

await check('PR09-05', 'Schema-drift guard: v1->v2 migration round-trip passes, missing migration fails', async () => {
  assert(buildRes.status === 0, 'SimCli build must succeed');
  const okMig = runSimCli(['roundtrip-migration', '--from', '1', '--to', '2']);
  assert(okMig.status === 0, `v1->v2 round-trip migration failed: ${okMig.stderr || okMig.stdout}`);
  const okJson = JSON.parse(okMig.stdout.trim().split(/\r?\n/).pop());
  assert(okJson.ok === true && okJson.fromVersion === 1 && okJson.toVersion === 2 && okJson.hashAfterReload === okJson.hashAfterSave,
    `unexpected round-trip output: ${okMig.stdout}`);

  const badMig = runSimCli(['roundtrip-migration', '--from', '1', '--to', '3']);
  assert(badMig.status !== 0, 'missing migration v2->v3 must fail with non-zero exit');
  const badJson = JSON.parse(badMig.stdout.trim().split(/\r?\n/).pop());
  assert(badJson.ok === false && /missing migration/i.test(badJson.error || ''), `expected missing migration error, got ${badMig.stdout}`);
});

await check('PR09-06', 'Hidden non-determinism static guards in check-sim-purity.mjs & check-sim-isolation.mjs', async () => {
  // Clean Unity template must pass both scripts in --csharp mode
  const cleanPurity = spawnSync(process.execPath, [path.join(ROOT, 'scripts', 'check-sim-purity.mjs'), '--csharp', UNITY_TPL], {
    cwd: ROOT, encoding: 'utf8', windowsHide: true,
  });
  assert(cleanPurity.status === 0, `clean --csharp purity failed: ${cleanPurity.stderr || cleanPurity.stdout}`);

  const cleanIso = spawnSync(process.execPath, [path.join(ROOT, 'scripts', 'check-sim-isolation.mjs'), '--csharp', UNITY_TPL], {
    cwd: ROOT, encoding: 'utf8', windowsHide: true,
  });
  assert(cleanIso.status === 0, `clean --csharp isolation failed: ${cleanIso.stderr || cleanIso.stdout}`);

  // Planted Dictionary iteration, DateTime.Now, unseeded Random, Thread, and Jint must all be caught
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'pr09-purity-'));
  try {
    const simDir = path.join(tmp, 'Assets', 'Sim');
    fs.mkdirSync(simDir, { recursive: true });
    fs.copyFileSync(path.join(UNITY_TPL, 'Assets', 'Sim', 'Sim.asmdef'), path.join(simDir, 'Sim.asmdef'));
    fs.writeFileSync(path.join(simDir, 'BadSim.cs'), [
      'using System;',
      'using System.Collections.Generic;',
      'using System.Threading;',
      'using Jint;',
      'namespace Studio.Sim {',
      '  public static class BadSim {',
      '    public static int Run() {',
      '      var map = new Dictionary<string, int>();',
      '      int sum = 0;',
      '      foreach (var kv in map) sum += kv.Value;',
      '      var now = DateTime.Now;',
      '      var rng = new Random();',
      '      var th = new Thread(() => {});',
      '      return sum + now.Second + rng.Next() + th.ManagedThreadId;',
      '    }',
      '  }',
      '}',
    ].join('\n'));

    const dirtyPurity = spawnSync(process.execPath, [path.join(ROOT, 'scripts', 'check-sim-purity.mjs'), '--csharp', tmp], {
      cwd: ROOT, encoding: 'utf8', windowsHide: true,
    });
    assert(dirtyPurity.status !== 0, 'check-sim-purity.mjs --csharp must fail on planted non-determinism');
    const outP = `${dirtyPurity.stdout}\n${dirtyPurity.stderr}`;
    for (const token of ['Dictionary', 'wall clock', 'Random', 'thread', 'Jint']) {
      assert(new RegExp(token, 'i').test(outP), `check-sim-purity.mjs missed ${token} violation in output: ${outP}`);
    }

    const dirtyIso = spawnSync(process.execPath, [path.join(ROOT, 'scripts', 'check-sim-isolation.mjs'), '--csharp', tmp], {
      cwd: ROOT, encoding: 'utf8', windowsHide: true,
    });
    assert(dirtyIso.status !== 0, 'check-sim-isolation.mjs --csharp must fail on planted Jint shadow engine');
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

const failed = results.filter((r) => !r.ok);
console.log(`\nPR-09 verify summary: ${results.length - failed.length}/${results.length} passed`);
process.exit(failed.length ? 1 : 0);
