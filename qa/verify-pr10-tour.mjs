#!/usr/bin/env node
/**
 * qa/verify-pr10-tour.mjs — PR-10 verification (fail-before on bb0a07f, pass-after on PR-10):
 * StudioBuild development/scenes/speed flags, StudioShotTour 6-preset 1x runner, ENGINES.unity.capture &
 * unity-capture.mjs (.studio/gates/unity-visual-capture.json + png.mjs decode/golden diff), StudioPresets
 * IBL preservation & Volume support, two-phase-post snapshot/await, after-land latestBuild & double-fire fix,
 * and StudioBridge.Screen Press() bounded-retry coroutine + UI Toolkit UIDocument fallback.
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath, pathToFileURL } from 'node:url';

const ROOT = fs.existsSync(path.join(process.cwd(), 'harness'))
  ? process.cwd()
  : path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const read = (rel) => fs.readFileSync(path.join(ROOT, rel), 'utf8').replace(/\r\n/g, '\n');
const exists = (rel) => fs.existsSync(path.join(ROOT, rel));
const imp = (rel) => import(pathToFileURL(path.join(ROOT, rel)).href);

const results = [];
async function check(name, fn) {
  try {
    const r = await fn();
    const ok = Array.isArray(r) ? Boolean(r[0]) : Boolean(r);
    const detail = Array.isArray(r) ? String(r[1] || '') : '';
    results.push({ name, ok, detail });
    console.log(`${ok ? 'PASS' : 'FAIL'} ${name}${ok ? '' : ` :: ${detail}`}`);
  } catch (e) {
    results.push({ name, ok: false, detail: e?.stack || String(e) });
    console.log(`FAIL ${name} :: ${e?.message || e}`);
  }
}

function makePatternPng(encodePng, width, height, mode = 'gradient') {
  const rgba = new Uint8Array(width * height * 4);
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const o = (y * width + x) * 4;
      if (mode === 'black') { rgba[o] = 0; rgba[o + 1] = 0; rgba[o + 2] = 0; rgba[o + 3] = 255; }
      else if (mode === 'uniform') { rgba[o] = 120; rgba[o + 1] = 120; rgba[o + 2] = 120; rgba[o + 3] = 255; }
      else if (mode === 'shifted') {
        rgba[o] = ((x * 5 + 90) & 255); rgba[o + 1] = ((y * 7 + 40) & 255); rgba[o + 2] = 210; rgba[o + 3] = 255;
      } else {
        rgba[o] = Math.min(255, Math.round((x / width) * 240));
        rgba[o + 1] = Math.min(255, Math.round((y / height) * 220));
        rgba[o + 2] = Math.min(255, Math.round(((x + y) / (width + height)) * 200) + 30);
        rgba[o + 3] = 255;
      }
    }
  }
  return encodePng({ width, height, rgba });
}

const PRESETS = [
  'hero-closeup-day', 'hero-closeup-night', 'vehicles-chars-grounding',
  'wide-overview-day', 'wide-overview-night', 'ui-hud-and-menus',
];

await check('1. StudioBuild.cs supports -studioDevelopment, EditorBuildSettings.scenes, speed & codeOpt', () => {
  const src = read('engine/_unity/Assets/Editor/StudioBuild.cs');
  const ok = src.includes('-studioDevelopment')
    && src.includes('BuildOptions.Development')
    && src.includes('enableFrameTimingStats')
    && src.includes('EditorBuildSettings.scenes')
    && src.includes('-studioBuildSpeed')
    && src.includes('-studioCodeOptimization')
    && src.includes('BuildOptions.None');
  return [ok, 'missing StudioBuild flags or EditorBuildSettings.scenes handling'];
});

await check('2. StudioShotTour.cs and studio/world/visual-presets.json define 6 mandatory presets at 1x speed', () => {
  if (!exists('engine/_unity/Assets/Game/StudioShotTour.cs')) return [false, 'StudioShotTour.cs missing'];
  if (!exists('studio/world/visual-presets.json')) return [false, 'studio/world/visual-presets.json missing'];
  const cs = read('engine/_unity/Assets/Game/StudioShotTour.cs');
  const vp = JSON.parse(read('studio/world/visual-presets.json'));
  const names = (vp.presets || []).map((p) => p.preset);
  const hasAll = PRESETS.every((p) => names.includes(p));
  const ok = hasAll
    && cs.includes('-sliceShotTour')
    && cs.includes('-sliceShotWeather')
    && cs.includes('-sliceShotNight')
    && cs.includes('Time.timeScale = 1.0f')
    && cs.includes('GraphicsDeviceType.Null')
    && cs.includes('shots.json');
  return [ok, JSON.stringify({ names, hasAll })];
});

await check('3. ENGINES.unity.capture wired, unity-capture validates 1x/PNGs/goldens & emits visual-capture.json', async () => {
  const { ENGINES } = await imp('harness/engine.mjs');
  if (!ENGINES.unity?.capture || ENGINES.unreal?.capture !== null) {
    return [false, `ENGINES.unity.capture=${ENGINES.unity?.capture}, unreal=${ENGINES.unreal?.capture}`];
  }
  if (!exists('harness/unity-capture.mjs')) return [false, 'harness/unity-capture.mjs missing'];
  const uc = await imp('harness/unity-capture.mjs');
  const { encodePng } = await imp('harness/png.mjs');
  const { checkVisualBudgets } = await imp('harness/visual-budgets.mjs');
  const { blessFrames } = await imp('harness/visual-golden.mjs');
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'pr10-cap-'));
  try {
    const outDir = path.join(tmp, 'captures');
    fs.mkdirSync(outDir, { recursive: true });
    const goodPng = makePatternPng(encodePng, 64, 64, 'gradient');
    const blackPng = makePatternPng(encodePng, 64, 64, 'black');
    const flatPng = makePatternPng(encodePng, 64, 64, 'uniform');
    const shiftedPng = makePatternPng(encodePng, 64, 64, 'shifted');

    // Reject black and uniform PNGs directly.
    const blackStats = uc.inspectPngBuffer(blackPng);
    const flatStats = uc.inspectPngBuffer(flatPng);
    const goodStats = uc.inspectPngBuffer(goodPng);
    if (blackStats.ok || !blackStats.black || flatStats.ok || !flatStats.uniform || !goodStats.ok) {
      return [false, JSON.stringify({ blackStats, flatStats, goodStats })];
    }

    // Reject nographics flag.
    const noGfx = uc.runUnityCapture({ root: tmp, nographics: true });
    if (noGfx.ok) return [false, 'runUnityCapture accepted nographics: true'];

    // Write 6 valid PNGs + shots.json at 1x -> passes & writes .studio/gates/unity-visual-capture.json.
    for (const p of PRESETS) fs.writeFileSync(path.join(outDir, `${p}.png`), goodPng);
    const shotsObj = (ts, adv) => ({
      schemaVersion: 1, rendered: true, timeScale: ts, weather: 'clear',
      shots: PRESETS.map((preset) => ({
        preset, file: `${preset}.png`, timeScale: ts, framesAdvanced: adv,
        frameMs: [12.1, 13.4, 11.8, 12.6], p95FrameMs: 13.4, drawCalls: 42, textureVramMB: 128,
      })),
    });
    fs.writeFileSync(path.join(outDir, 'shots.json'), JSON.stringify(shotsObj(2.0, 4)));
    const badSpeed = uc.validateTourOutput({ outDir, root: tmp, commit: 'abc1234', expectedPresets: PRESETS });
    fs.writeFileSync(path.join(outDir, 'shots.json'), JSON.stringify(shotsObj(1.0, 0)));
    const badFrames = uc.validateTourOutput({ outDir, root: tmp, commit: 'abc1234', expectedPresets: PRESETS });
    fs.writeFileSync(path.join(outDir, 'shots.json'), JSON.stringify(shotsObj(1.0, 4)));
    const good = uc.validateTourOutput({ outDir, root: tmp, commit: 'abc1234', expectedPresets: PRESETS });
    const repPath = path.join(tmp, '.studio', 'gates', 'unity-visual-capture.json');
    const rep = JSON.parse(fs.readFileSync(repPath, 'utf8'));
    const budgetCheck = checkVisualBudgets({ report: rep, budgets: { default: { p95FrameMs: 20, drawCalls: 2000, textureVramMB: 1024 } }, tier: 'full' });

    // Golden diff using harness/visual-golden.mjs + harness/png.mjs.
    const sample = path.join(outDir, 'hero-closeup-day.png');
    blessFrames({ root: tmp, preset: 'hero-closeup-day', files: [sample], lane: 'T-1', commit: 'abc1234' });
    const matchRun = uc.validateTourOutput({ outDir, root: tmp, commit: 'abc1234', expectedPresets: PRESETS, checkGoldens: true });
    fs.writeFileSync(sample, shiftedPng);
    const driftRun = uc.validateTourOutput({ outDir, root: tmp, commit: 'abc1234', expectedPresets: PRESETS, checkGoldens: true });

    const ok = !badSpeed.ok && !badFrames.ok && good.ok && fs.existsSync(repPath)
      && rep.presets?.length === 6 && budgetCheck.ok && matchRun.ok && !driftRun.ok;
    return [ok, JSON.stringify({ badSpeed: badSpeed.ok, badFrames: badFrames.ok, good: good.ok, budget: budgetCheck.ok, match: matchRun.ok, drift: driftRun.ok })];
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

await check('4. StudioPresets.cs removes AmbientMode.Flat clobber, drives Volume profiles, supports orbit/follow & 6 presets', () => {
  const cs = read('engine/_unity/Assets/Game/StudioPresets.cs');
  const noFlat = !/AmbientMode\.Flat/.test(cs);
  const hasVol = cs.includes('FindGlobalVolumeProfile') && cs.includes('postExposure') && cs.includes('Tonemapping');
  const hasRigs = cs.includes('kind == "orbit"') && cs.includes('kind == "follow"');
  const hasPresets = PRESETS.every((p) => cs.includes(`"${p}"`));
  return [noFlat && hasVol && hasRigs && hasPresets, JSON.stringify({ noFlat, hasVol, hasRigs, hasPresets })];
});

await check('5. two-phase-post.mjs passes landed snapshot before clearing st.entries and awaits visualAfter', async () => {
  const src = read('harness/two-phase-post.mjs');
  const hasAsync = /async function verifiedGreen/.test(src) && /await verifiedGreen/.test(src);
  const passesLanded = /visualAfter\(\{[^}]*st:\s*landed/.test(src);
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'pr10-tp-'));
  try {
    const repo = path.join(tmp, 'repo');
    fs.mkdirSync(repo, { recursive: true });
    const gitEnv = { ...process.env, GIT_AUTHOR_NAME: 't', GIT_AUTHOR_EMAIL: 't@x.invalid', GIT_COMMITTER_NAME: 't', GIT_COMMITTER_EMAIL: 't@x.invalid' };
    const g = (...a) => spawnSync('git', a, { cwd: repo, env: gitEnv, encoding: 'utf8', windowsHide: true });
    g('init', '-q', '-b', 'main');
    fs.writeFileSync(path.join(repo, 'a.txt'), '1\n'); g('add', 'a.txt'); g('commit', '--no-verify', '-qm', 'base');
    const base = g('rev-parse', 'main').stdout.trim();
    fs.writeFileSync(path.join(repo, 'a.txt'), '2\n'); g('add', 'a.txt'); g('commit', '--no-verify', '-qm', 'land');
    const tip = g('rev-parse', 'main').stdout.trim();

    const TP = await imp('harness/two-phase.mjs');
    const st = {
      entries: [{ train: 'tr-1', at: new Date().toISOString(), from: base, to: tip, deferred: ['build'],
        lanes: [{ task: 'T-10', head: tip }], bisect: false }],
      hold: null, verify: null, pending: null, playRestAck: true, history: [],
    };
    fs.mkdirSync(path.dirname(TP.stateFile(tmp, 'unity')), { recursive: true });
    fs.writeFileSync(TP.stateFile(tmp, 'unity'), JSON.stringify(st));
    let seenEntries = -1;
    let visCompleted = false;
    const deps = {
      land: async () => ({ status: 'pass', text: '[post-land] green\n', report: null, ms: 50 }),
      schedule: { queue: [], priorityOf: () => null, isHeld: () => false, signal: () => {}, loadLadder: async () => ({}) },
      afterLandStart: () => ({ started: true }),
      afterPostVerdict: async (arg) => {
        seenEntries = arg?.st?.entries?.length ?? -1;
        await new Promise((r) => setTimeout(r, 40));
        visCompleted = true;
        return { ok: true, problems: [] };
      },
    };
    const out = await TP.twoPhaseTick({
      root: tmp, engine: 'unity', cfg: { twoPhase: { on: true, maxUnverified: 1 } },
      repo, target: 'main', queued: 0, id: 'tr-check', deps, refPrefix: 'unity-train/',
    });
    const ok = hasAsync && passesLanded && out.go === true && seenEntries === 1 && visCompleted === true;
    return [ok, JSON.stringify({ hasAsync, passesLanded, go: out.go, seenEntries, visCompleted })];
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

await check('6. after-land.mjs latestBuild skips outcome !== pass and reports missing builds.dir reasons', async () => {
  const al = await imp('harness/after-land.mjs');
  const { markBuild } = await imp('harness/build-marks.mjs');
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'pr10-al-'));
  try {
    const builds = path.join(tmp, 'builds');
    fs.mkdirSync(path.join(tmp, 'studio'), { recursive: true });
    for (const n of ['gate-1', 'gate-2', 'gate-3']) fs.mkdirSync(path.join(builds, n), { recursive: true });
    markBuild(path.join(builds, 'gate-1'), { outcome: 'pass', commit: 'aaa' });
    markBuild(path.join(builds, 'gate-2'), { outcome: 'fail', commit: 'bbb' });
    markBuild(path.join(builds, 'gate-3'), { outcome: 'crash', commit: 'ccc' });
    const now = Date.now();
    fs.utimesSync(path.join(builds, 'gate-1'), new Date(now - 30000), new Date(now - 30000));
    fs.utimesSync(path.join(builds, 'gate-2'), new Date(now - 10000), new Date(now - 10000));
    fs.utimesSync(path.join(builds, 'gate-3'), new Date(now), new Date(now));
    fs.writeFileSync(path.join(tmp, 'studio', 'game.json'), JSON.stringify({ engines: { unity: { builds: { dir: builds } } } }));
    const picked = al.latestBuild(tmp, 'unity');

    // All failed/crashed -> null + explicit diagnostic reason.
    markBuild(path.join(builds, 'gate-1'), { outcome: 'fail', commit: 'aaa' });
    const none = al.latestBuild(tmp, 'unity');
    const skipFail = await al.runStep({ root: tmp, engine: 'unity', step: { name: 'tour', run: 'echo hi', files: ['*.png'], first: [], timeoutMin: 1 }, train: 't1' });

    // Unset builds.dir -> explicit builds_dir_unset reason.
    fs.writeFileSync(path.join(tmp, 'studio', 'game.json'), JSON.stringify({ engines: { unity: {} } }));
    const skipUnset = await al.runStep({ root: tmp, engine: 'unity', step: { name: 'tour', run: 'echo hi', files: ['*.png'], first: [], timeoutMin: 1 }, train: 't2' });

    const ok = picked === path.join(builds, 'gate-1') && none === null
      && skipFail.status === 'skipped' && skipFail.reason === 'no_passing_build'
      && skipUnset.status === 'skipped' && skipUnset.reason === 'builds_dir_unset';
    return [ok, JSON.stringify({ picked, none, skipFail, skipUnset })];
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

await check('7. unity-train.mjs suppresses double-fire afterLandStart when two-phase defers build', async () => {
  const trainSrc = read('harness/unity-train.mjs');
  const te = await imp('harness/train-extra.mjs');
  const tp = await imp('harness/two-phase.mjs');
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'pr10-df-'));
  try {
    const repo = path.join(tmp, 'repo');
    fs.mkdirSync(repo, { recursive: true });
    const gitEnv = { ...process.env, GIT_AUTHOR_NAME: 't', GIT_AUTHOR_EMAIL: 't@x.invalid', GIT_COMMITTER_NAME: 't', GIT_COMMITTER_EMAIL: 't@x.invalid' };
    const g = (...a) => spawnSync('git', a, { cwd: repo, env: gitEnv, encoding: 'utf8', windowsHide: true });
    g('init', '-q', '-b', 'main');
    fs.writeFileSync(path.join(repo, 'x.txt'), '1\n'); g('add', 'x.txt'); g('commit', '--no-verify', '-qm', 'base');
    const from = g('rev-parse', 'main').stdout.trim();
    fs.writeFileSync(path.join(repo, 'x.txt'), '2\n'); g('add', 'x.txt'); g('commit', '--no-verify', '-qm', 'land');
    const to = g('rev-parse', 'main').stdout.trim();
    const rec = tp.recordLanding({
      root: tmp, engine: 'unity', repo, train: 'tr-df', from, to,
      lanes: [{ task: 'T-1', head: to }], text: '[post-land] deferred build\n',
    });
    const hasGuard = /!tpRec\?\.deferred\?\.includes\('build'\)/.test(trainSrc);
    const ok = rec.recorded === true && Array.isArray(rec.deferred) && rec.deferred.includes('build')
      && typeof te.defersBuild === 'function' && te.defersBuild(rec) === true && hasGuard;
    return [ok, JSON.stringify({ rec, hasDefersBuild: typeof te.defersBuild, hasGuard })];
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

await check('8. StudioBridge Press() is bounded-retry coroutine with UIDocument fallback & bridge-check passes', async () => {
  const core = read('engine/_unity/Assets/Game/StudioBridge.cs');
  const screen = read('engine/_unity/Assets/Game/StudioBridge.Screen.cs');
  const { bridgeProblems } = await imp('scripts/unity-bridge-check.mjs');
  const probs = bridgeProblems(path.join(ROOT, 'engine', '_unity'));
  const ok = core.includes('case "press": return Press(req, r);')
    && /IEnumerator\s+Press\(/.test(screen)
    && screen.includes('DefaultPressRetryFrames')
    && screen.includes('TryPressUiToolkit')
    && screen.includes('UIDocument')
    && screen.includes('CaptureCameraToPng')
    && probs.length === 0;
  return [ok, JSON.stringify({ probs, hasCoro: /IEnumerator\s+Press\(/.test(screen) })];
});

const passed = results.filter((r) => r.ok).length;
console.log(`\nPR-10 summary: ${passed}/${results.length} passed`);
process.exit(passed === results.length ? 0 : 1);
