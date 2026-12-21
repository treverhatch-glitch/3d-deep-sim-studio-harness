#!/usr/bin/env node
/**
 * qa/verify-ngs12-ai-playtest.mjs — PR-13 (NGS-12) regression suite.
 * Verifies:
 *   PR13-01: Capture manifest rejects desktop-source or timeScale != 1.0 frames; StudioBridge.Screen.cs enforces in-engine 1x capture only
 *   PR13-02: Duration-mismatch guard flags truncated or overrun runs (> 15% deviation)
 *   PR13-03: Report generator produces valid timestamped <date>-<commit>-playtest-report.md + .json + keyframes and invokes local mock upload hook
 *   PR13-04: engine.mjs ai-playtest CLI route & playtest.mjs daily AI-playtest integration on promoted standalone builds
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const UNITY_TPL = path.join(ROOT, 'engine', '_unity');
const results = [];

function assert(cond, msg) {
  if (!cond) throw new Error(msg);
}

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

await check('PR13-01', 'Capture manifest rejects desktop-source or timeScale != 1.0; StudioBridge.Screen.cs is in-engine 1x only', async () => {
  const aiPath = path.join(ROOT, 'harness', 'ai-playtest.mjs');
  assert(fs.existsSync(aiPath), 'harness/ai-playtest.mjs missing');
  const ai = await import(pathToFileURL(aiPath).href);

  const good = ai.validateCaptureManifest([
    { file: 'keyframe-001.png', captureSource: 'in-engine-render-texture', timeScale: 1.0, tick: 60 },
    { file: 'keyframe-002.png', captureSource: 'in-engine-camera', timeScale: 1.0, tick: 120 },
  ]);
  assert(good.ok, `valid in-engine 1x manifest rejected: ${JSON.stringify(good)}`);

  const desktop = ai.validateCaptureManifest([
    { file: 'keyframe-001.png', captureSource: 'os-desktop', timeScale: 1.0, tick: 60 },
  ]);
  assert(!desktop.ok && desktop.errors.some((e) => /desktop/i.test(e)),
    `desktop-source frame must be rejected: ${JSON.stringify(desktop)}`);

  const fast = ai.validateCaptureManifest([
    { file: 'keyframe-001.png', captureSource: 'in-engine-render-texture', timeScale: 4.0, tick: 60 },
  ]);
  assert(!fast.ok && fast.errors.some((e) => /timeScale/i.test(e)),
    `timeScale != 1.0 frame must be rejected: ${JSON.stringify(fast)}`);

  const screenCs = fs.readFileSync(path.join(UNITY_TPL, 'Assets', 'Game', 'StudioBridge.Screen.cs'), 'utf8');
  assert(screenCs.includes('CaptureSourceInEngine') && screenCs.includes('CaptureInEngineKeyframe') && screenCs.includes('IsTimeScaleLocked1x'),
    'StudioBridge.Screen.cs must expose CaptureSourceInEngine, IsTimeScaleLocked1x, and CaptureInEngineKeyframe');
  assert(!/\b(CopyFromScreen|BitBlt|GetDesktopWindow)\b/.test(screenCs),
    'StudioBridge.Screen.cs must never reference OS desktop capture APIs');
});

await check('PR13-02', 'Duration-mismatch guard flags truncated or overrun runs (> 15% deviation)', async () => {
  const ai = await import(pathToFileURL(path.join(ROOT, 'harness', 'ai-playtest.mjs')).href);

  const okRun = ai.validateDurationGuard({ requestedMin: 20, actualMin: 19.2 });
  assert(okRun.ok && okRun.deviation <= 0.15, `expected 19.2/20 min to pass: ${JSON.stringify(okRun)}`);

  const truncated = ai.validateDurationGuard({ requestedMin: 70, actualMin: 16 });
  assert(!truncated.ok && truncated.reason === 'duration_mismatch' && truncated.deviation > 0.15,
    `expected 16/70 min truncated run to fail: ${JSON.stringify(truncated)}`);

  const overrun = ai.validateDurationGuard({ requestedMin: 20, actualMin: 25 });
  assert(!overrun.ok && overrun.reason === 'duration_mismatch',
    `expected 25/20 min overrun run to fail: ${JSON.stringify(overrun)}`);
});

await check('PR13-03', 'Timestamped Markdown + JSON report, StudioBridge.State.cs metrics, and local mock upload hook', async () => {
  const ai = await import(pathToFileURL(path.join(ROOT, 'harness', 'ai-playtest.mjs')).href);
  const stateCs = fs.readFileSync(path.join(UNITY_TPL, 'Assets', 'Game', 'StudioBridge.State.cs'), 'utf8');
  for (const tok of ['PlaytestMetricsJson', 'frameTimeP95Ms', 'exceptionCount', 'holdsOrStalls', 'throughput']) {
    assert(stateCs.includes(tok), `StudioBridge.State.cs missing structured metric token: ${tok}`);
  }

  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'pr13-report-'));
  try {
    const uploaded = [];
    const mockRunner = async ({ outDir, seed, durationMin }) => {
      const kf1 = path.join(outDir, 'keyframe-001.png');
      const kf2 = path.join(outDir, 'keyframe-002.png');
      fs.writeFileSync(kf1, Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]));
      fs.writeFileSync(kf2, Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]));
      return {
        ok: true,
        seed,
        actualMin: durationMin * 0.98,
        frames: [
          { file: kf1, captureSource: 'in-engine-render-texture', timeScale: 1.0, tick: 120 },
          { file: kf2, captureSource: 'in-engine-render-texture', timeScale: 1.0, tick: 240 },
        ],
        samples: [
          { minute: 1, tick: 120, throughput: 4, holdsOrStalls: 0, money: 1650, energy: 540, units: 2, frameTimeP95Ms: 14.2, exceptionCount: 0 },
          { minute: 2, tick: 240, throughput: 9, holdsOrStalls: 1, money: 2240, energy: 480, units: 3, frameTimeP95Ms: 15.8, exceptionCount: 0 },
        ],
      };
    };
    const mockUpload = async (bundle) => {
      uploaded.push(bundle);
      return { ok: true, destination: 'mock://drive/daily-playtest', files: bundle.files.length };
    };

    const res = await ai.runAiPlaytest({
      root: tmp,
      exe: path.join(tmp, 'Game.exe'),
      commit: 'abc1234',
      seed: 1,
      durationMin: 20,
      outDir: path.join(tmp, 'out'),
      upload: true,
      uploadHook: mockUpload,
      runner: mockRunner,
      now: new Date('2026-12-20T12:00:00.000Z'),
    });

    assert(res.ok, `runAiPlaytest failed: ${JSON.stringify(res)}`);
    assert(path.basename(res.reportMd) === '2026-12-20-abc1234-playtest-report.md', `unexpected MD filename: ${res.reportMd}`);
    assert(path.basename(res.reportJson) === '2026-12-20-abc1234-playtest-report.json', `unexpected JSON filename: ${res.reportJson}`);
    assert(fs.existsSync(res.reportMd) && fs.existsSync(res.reportJson), 'report files not written');

    const md = fs.readFileSync(res.reportMd, 'utf8');
    const json = JSON.parse(fs.readFileSync(res.reportJson, 'utf8'));
    assert(md.includes('abc1234') && md.includes('19.6') && md.includes('frameTimeP95Ms') || md.includes('Frame-time p95'),
      'Markdown report missing required commit/duration/metrics fields');
    assert(json.commit === 'abc1234' && json.seed === 1 && json.metrics.frameTimeP95Ms === 15.8 && json.metrics.exceptionCount === 0,
      `JSON report metrics mismatch: ${JSON.stringify(json)}`);
    assert(uploaded.length === 1 && uploaded[0].files.length >= 4,
      `mock upload hook should receive MD + JSON + 2 keyframes: ${JSON.stringify(uploaded)}`);
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

await check('PR13-04', 'engine.mjs ai-playtest CLI wiring & playtest.mjs daily AI-playtest integration', async () => {
  const engineSrc = fs.readFileSync(path.join(ROOT, 'harness', 'engine.mjs'), 'utf8');
  assert(engineSrc.includes('ai-playtest'), 'harness/engine.mjs must dispatch ai-playtest');

  const pt = await import(pathToFileURL(path.join(ROOT, 'harness', 'playtest.mjs')).href);
  assert(typeof pt.scheduleDailyAiPlaytest === 'function', 'harness/playtest.mjs must export scheduleDailyAiPlaytest');

  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'pr13-pt-'));
  try {
    fs.mkdirSync(path.join(tmp, 'studio'), { recursive: true });
    fs.writeFileSync(path.join(tmp, 'studio', 'game.json'), JSON.stringify({
      engines: {
        unity: {
          playtest: {
            dir: 'playtest-out',
            nightly: true,
            aiPlaytest: { enabled: true, durationMin: 20, seed: 2, upload: false },
          },
        },
      },
    }, null, 2));
    const cfg = pt.playtestConfig('unity', { root: tmp });
    assert(cfg && cfg.aiPlaytest && cfg.aiPlaytest.enabled === true && cfg.aiPlaytest.durationMin === 20 && cfg.aiPlaytest.seed === 2,
      `playtestConfig must parse aiPlaytest settings: ${JSON.stringify(cfg)}`);
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

const failed = results.filter((r) => !r.ok);
console.log(`\nPR-13 verify summary: ${results.length - failed.length}/${results.length} passed`);
process.exit(failed.length ? 1 : 0);
