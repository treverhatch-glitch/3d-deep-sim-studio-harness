#!/usr/bin/env node
/**
 * qa/verify-pr10-tour.mjs — PR-10 verification (fail-before on bb0a07f, pass-after on PR-10):
 * StudioBuild development/scenes/speed flags, StudioShotTour 6-preset 1x runner, the task-done visual gate's scope &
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
    console.log(`${ok ? 'PASS' : 'FAIL'} PR10-${name.replace('. ', ': ')}${ok ? '' : ` -> ${detail}`}`);
  } catch (e) {
    results.push({ name, ok: false, detail: e?.stack || String(e) });
    console.log(`FAIL PR10-${name.replace('. ', ': ')} -> ${e?.message || e}`);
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

await check('3a. the player launch: measured RAM first, its own log folder, hidden, and a crash is told from an exit', async () => {
  const uc = await imp('harness/unity-capture.mjs');
  const { spawnSync: real } = await import('node:child_process');
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'pr10-run-'));
  try {
    const exe = path.join(tmp, 'player.mjs');
    fs.writeFileSync(exe, [
      "import fs from 'node:fs';", "const a = process.argv; const log = a[a.indexOf('-logFile') + 1];",
      "fs.writeFileSync(log, 'first line\\nlast words\\n');", "const how = process.env.PLAYER_END;",
      "if (how === 'crash') process.kill(process.pid, 'SIGKILL');", "if (how === 'hang') setTimeout(() => {}, 60000); else process.exit(Number(how) || 0);",
    ].join('\n'));
    let hide = null; let started = 0;
    const plenty = () => ({ availRamGb: 64, commitHeadroomGb: 64 });
    const go = (how, { headroom = plenty, timeoutMs = 20000, batchMode = false } = {}) => uc.runUnityCapture({
      root: tmp, outDir: path.join(tmp, 'out'), exe, batchMode, timeoutMs, shotList: path.join(ROOT, 'studio/world/visual-presets.json'),
      deps: { headroom, withHeavy: (_r, _l, fn) => fn(), spawnSync: (player, args, o) => {
        started += 1; hide = o.windowsHide;
        return real(process.execPath, [player, ...args], { ...o, windowsHide: true, env: { ...process.env, PLAYER_END: how } });
      } },
    });
    const noRoom = go('0', { headroom: () => ({ availRamGb: 1, commitHeadroomGb: 1 }) });
    const unknown = go('0', { headroom: () => ({ availRamGb: null, commitHeadroomGb: null }) });
    const before = started;
    const crash = go('crash'); const exit = go('7'); const hang = go('hang', { timeoutMs: 1500 });
    await new Promise((res) => setTimeout(res, 5));
    const clean = go('0');
    const win = uc.playerEnd({ status: 3221225477, signal: null });
    const ok = noRoom.kind === 'refused' && unknown.kind === 'refused' && /unknown/.test(unknown.problems[0]) && before === 0 && hide === true
      && (process.platform === 'win32' || crash.kind === 'crash') && /last words/.test(crash.problems.join())
      && exit.kind === 'exit' && exit.exitCode === 7 && hang.kind === 'timeout' && win.kind === 'crash' && /0xC0000005/.test(win.why)
      && path.basename(crash.logPath) === 'player.log' && path.dirname(crash.logPath) !== path.dirname(exit.logPath)
      && path.dirname(path.dirname(exit.logPath)) === path.join(tmp, 'out') && !clean.ok && /shots\.json/.test(clean.problems[0]);
    return [ok, JSON.stringify({ noRoom, unknown, before, hide, crash, exit, hang, clean, win })];
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

await check('3b. the visual gate at task done is on only for a declared capture; a track\'s engine.json command does not turn it on', async () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'pr10-gate-'));
  try {
    const skipped = /(^|[\\/])(\.git|\.lanes|\.studio|node_modules|hub|qa|docs|engine)([\\/]|$)/;
    fs.cpSync(ROOT, tmp, { recursive: true, filter: (f) => !skipped.test(path.relative(ROOT, f)) });
    const put = (rel, o) => { fs.mkdirSync(path.dirname(path.join(tmp, rel)), { recursive: true }); fs.writeFileSync(path.join(tmp, rel), JSON.stringify(o)); };
    put('studio/game.json', { game: 'sample-game', engines: { unity: { capture: 'never read' } } });
    put('web/sample-game/studio.gates.json', {});
    put('engine/sample-game/engine.json', { engine: 'any', folder: 'engine/sample-game', capture: 'node cap.mjs' });
    const env = { ...process.env, STUDIO_GAME: '', STUDIO_VISUAL_GATE: '', STUDIO_MAIN_ROOT: '' };
    const code = "const m = await import('./harness/visual-capture.mjs'); console.log(JSON.stringify({ g: m.gameCapture(), on: m.visualGate({ track: 'engine:any' }).on }));";
    const ask = () => {
      const r = spawnSync(process.execPath, ['--input-type=module', '-e', code], { cwd: tmp, env, encoding: 'utf8', windowsHide: true, timeout: 60000 });
      try { return JSON.parse(r.stdout.trim().split('\n').pop()); } catch (e) { return { error: `${e.message} ${r.stderr.slice(-300)}` }; }
    };
    const track = ask();
    put('web/sample-game/studio.gates.json', { visual: { capture: 'node own.mjs {out}' } });
    const own = ask();
    fs.rmSync(path.join(tmp, 'engine'), { recursive: true });
    put('web/sample-game/studio.gates.json', {});
    const none = ask();
    const ok = track.on === false && track.g?.capture === 'node cap.mjs' && own.on === true && own.g?.capture === 'node own.mjs {out}'
      && none.on === false && none.g?.capture === null && !/unity/i.test(read('harness/visual-capture.mjs'));
    return [ok, JSON.stringify({ track, own, none })];
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

await check('3. the Unity track has a capture command, unity-capture validates 1x/PNGs/goldens & emits visual-capture.json', async () => {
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

await check('5. two-phase-post.mjs gives the visual step the landed snapshot and does not hold the train for it', async () => {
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
        await new Promise((r) => setTimeout(r, 400));
        visCompleted = true;
        return { ok: true, problems: [] };
      },
    };
    const out = await TP.twoPhaseTick({
      root: tmp, engine: 'unity', cfg: { twoPhase: { on: true, maxUnverified: 1 } },
      repo, target: 'main', queued: 0, id: 'tr-check', deps, refPrefix: 'unity-train/',
    });
    const heldTrain = visCompleted;
    for (let i = 0; i < 40 && !visCompleted; i += 1) await new Promise((r) => setTimeout(r, 50));
    const ok = out.go === true && seenEntries === 1 && !heldTrain && visCompleted;
    return [ok, JSON.stringify({ go: out.go, seenEntries, heldTrain, visCompleted })];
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
console.log(`PR-10 verify summary: ${passed}/${results.length} PASS`);
process.exit(passed === results.length ? 0 : 1);
