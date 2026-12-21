#!/usr/bin/env node
/**
 * harness/unity-capture.mjs — PR-10 standalone visual tour runner, PNG pixel/golden validator, and
 * .studio/gates/{engine}-visual-capture.json producer for harness/visual-post.mjs & harness/visual-budgets.mjs.
 * Launches the built Unity player WITHOUT -nographics (real rendered frames at Time.timeScale == 1.0).
 */
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { readJson, writeJson } from './fsafe.mjs';
import { slash } from './helpers.mjs';
import { decodePng } from './png.mjs';
import { presetDir } from './visual-golden.mjs';
import { latestBuild } from './after-land.mjs';
import { findExe } from './build-marks.mjs';

export const MANDATORY_PRESETS = Object.freeze([
  'hero-closeup-day',
  'hero-closeup-night',
  'vehicles-chars-grounding',
  'wide-overview-day',
  'wide-overview-night',
  'ui-hud-and-menus',
]);

export const DEFAULT_PRESETS_PATH = path.join('studio', 'world', 'visual-presets.json');
export const captureReportPath = (root, engine = 'unity') => path.join(root, '.studio', 'gates', `${engine}-visual-capture.json`);

/** Load and validate a visual shot-list JSON (explicit path, studio/game.json#visual.presets, or default 6 presets). */
export function loadShotList(root, shotListPath = null) {
  const gameCfg = readJson(path.join(root, 'studio', 'game.json'), null);
  const cfgPath = typeof gameCfg?.visual?.presets === 'string' ? gameCfg.visual.presets : null;
  const rel = shotListPath || cfgPath || DEFAULT_PRESETS_PATH;
  const abs = path.resolve(root, rel);
  if (!fs.existsSync(abs)) {
    return { ok: false, path: abs, shots: [], presets: [], why: `shot list not found: ${slash(rel)}` };
  }
  const data = readJson(abs, null);
  const raw = Array.isArray(data) ? data : Array.isArray(data?.presets) ? data.presets : Array.isArray(data?.shots) ? data.shots : null;
  if (!raw || !raw.length) {
    return { ok: false, path: abs, shots: [], presets: [], why: `shot list has no presets/shots array: ${slash(rel)}` };
  }
  const presets = [];
  for (let i = 0; i < raw.length; i++) {
    const p = raw[i]?.preset;
    if (typeof p !== 'string' || !p.trim()) {
      return { ok: false, path: abs, shots: [], presets: [], why: `shot #${i} is missing a preset name in ${slash(rel)}` };
    }
    presets.push(p.trim());
  }
  return { ok: true, path: abs, shots: raw, presets, why: '' };
}

/** Decode a PNG via harness/png.mjs and verify pixels are neither all-black nor flat/uniform. */
export function inspectPngBuffer(buf) {
  const { width, height, rgba } = decodePng(buf);
  const n = width * height;
  if (n <= 0) return { ok: false, width, height, nonBlackRatio: 0, meanLuma: 0, stdLuma: 0, uniqueBins: 0, black: true, uniform: true };
  let nonBlack = 0;
  let sum = 0;
  let sumSq = 0;
  const bins = new Set();
  const stride = n > 300000 ? 4 : 1;
  let sampled = 0;
  for (let i = 0; i < n; i += stride) {
    const o = i * 4;
    const r = rgba[o];
    const g = rgba[o + 1];
    const b = rgba[o + 2];
    if (r > 8 || g > 8 || b > 8) nonBlack += 1;
    const luma = 0.2126 * r + 0.7152 * g + 0.0722 * b;
    sum += luma;
    sumSq += luma * luma;
    if (bins.size < 64) bins.add(((r >> 4) << 8) | ((g >> 4) << 4) | (b >> 4));
    sampled += 1;
  }
  const nonBlackRatio = Math.round((nonBlack / sampled) * 10000) / 10000;
  const meanLuma = Math.round((sum / sampled) * 100) / 100;
  const variance = Math.max(0, sumSq / sampled - meanLuma * meanLuma);
  const stdLuma = Math.round(Math.sqrt(variance) * 100) / 100;
  const black = nonBlackRatio < 0.01;
  const uniform = stdLuma < 1.5 || bins.size < 2;
  return { ok: !black && !uniform, width, height, nonBlackRatio, meanLuma, stdLuma, uniqueBins: bins.size, black, uniform };
}

/** Pixel-level golden PNG comparison built on harness/png.mjs#decodePng. */
export function diffPngAgainstGolden(actualPath, goldenPath, { maxMeanDiff = 6, maxChangedPct = 2 } = {}) {
  if (!fs.existsSync(goldenPath)) return { ok: true, compared: false, why: 'no golden frame yet', goldenPath };
  const a = decodePng(fs.readFileSync(actualPath));
  const g = decodePng(fs.readFileSync(goldenPath));
  if (a.width !== g.width || a.height !== g.height) {
    return { ok: false, compared: true, goldenPath, why: `size mismatch ${a.width}x${a.height} vs golden ${g.width}x${g.height}` };
  }
  const n = a.width * a.height;
  let diffSum = 0;
  let changed = 0;
  let maxDiff = 0;
  for (let i = 0; i < n; i++) {
    const o = i * 4;
    const dr = Math.abs(a.rgba[o] - g.rgba[o]);
    const dg = Math.abs(a.rgba[o + 1] - g.rgba[o + 1]);
    const db = Math.abs(a.rgba[o + 2] - g.rgba[o + 2]);
    const dm = Math.max(dr, dg, db);
    diffSum += (dr + dg + db) / 3;
    if (dm > 4) changed += 1;
    if (dm > maxDiff) maxDiff = dm;
  }
  const meanDiff = Math.round((diffSum / n) * 100) / 100;
  const changedPct = Math.round((changed / n) * 10000) / 100;
  const ok = meanDiff <= maxMeanDiff && changedPct <= maxChangedPct;
  const why = ok ? '' : `golden diff mean=${meanDiff} (max ${maxMeanDiff}), changed=${changedPct}% (max ${maxChangedPct}%)`;
  return { ok, compared: true, meanDiff, changedPct, maxDiff, goldenPath, why };
}

function validateShotEntry(s, { outDir, root, reportDir, goldenDir, checkGoldens, problems }) {
  const preset = String(s?.preset || '');
  if (!preset) { problems.push('shots.json entry missing preset name'); return null; }
  const ts = Number(s.timeScale);
  if (!Number.isFinite(ts) || Math.abs(ts - 1.0) > 1e-3) {
    problems.push(`preset ${preset}: timeScale must be 1.0 (got ${s.timeScale})`);
  }
  const adv = Number(s.framesAdvanced);
  if (!Number.isFinite(adv) || adv <= 0) {
    problems.push(`preset ${preset}: framesAdvanced must be > 0 (got ${s.framesAdvanced})`);
  }
  const fileName = String(s.file || `${preset}.png`);
  const pngAbs = path.resolve(outDir, fileName);
  if (!fs.existsSync(pngAbs)) { problems.push(`preset ${preset}: missing PNG ${fileName}`); return null; }
  let stats;
  try { stats = inspectPngBuffer(fs.readFileSync(pngAbs)); } catch (e) {
    problems.push(`preset ${preset}: unreadable PNG (${e.message})`);
    return null;
  }
  if (stats.black) problems.push(`preset ${preset}: PNG is black (nonBlackRatio=${stats.nonBlackRatio})`);
  if (stats.uniform) problems.push(`preset ${preset}: PNG is uniform (stdLuma=${stats.stdLuma}, bins=${stats.uniqueBins})`);
  let goldenDiff = null;
  if (checkGoldens) {
    const gPath = path.join(presetDir(root, preset, goldenDir), path.basename(pngAbs));
    goldenDiff = diffPngAgainstGolden(pngAbs, gPath);
    if (!goldenDiff.ok) problems.push(`preset ${preset}: ${goldenDiff.why}`);
  }
  const relFrame = slash(path.relative(reportDir, pngAbs));
  const frames = Array.isArray(s.frameMs) ? s.frameMs.filter((x) => typeof x === 'number' && Number.isFinite(x)).map((ms) => ({ ms })) : [];
  const entry = {
    preset,
    frameFiles: [relFrame],
    w: stats.width,
    h: stats.height,
    timeScale: ts,
    framesAdvanced: adv,
    stats,
    ...(frames.length ? { frames } : {}),
    ...(typeof s.p95FrameMs === 'number' && Number.isFinite(s.p95FrameMs) ? { p95FrameMs: s.p95FrameMs } : {}),
    ...(typeof s.drawCalls === 'number' && Number.isFinite(s.drawCalls) ? { drawCalls: s.drawCalls } : {}),
    ...(typeof s.textureVramMB === 'number' && Number.isFinite(s.textureVramMB) ? { textureVramMB: s.textureVramMB } : {}),
    ...(goldenDiff?.compared ? { goldenDiff } : {}),
  };
  return entry;
}

/** Validate a tour output directory (shots.json + PNG pixels + 1x timeScale) and write .studio/gates/<engine>-visual-capture.json. */
export function validateTourOutput({ outDir, root, engine = 'unity', commit = '', tier = 'full', expectedPresets = null,
  goldenDir = '', checkGoldens = false } = {}) {
  const problems = [];
  const shotsJson = path.join(outDir, 'shots.json');
  const meta = readJson(shotsJson, null);
  if (!meta || !Array.isArray(meta.shots)) {
    return { ok: false, problems: [`missing or invalid shots.json in ${slash(outDir)}`], reportPath: null, report: null };
  }
  if (meta.rendered !== true) problems.push('shots.json reports rendered != true (captured without a graphics device?)');
  const topTs = Number(meta.timeScale);
  if (!Number.isFinite(topTs) || Math.abs(topTs - 1.0) > 1e-3) {
    problems.push(`shots.json timeScale must be 1.0 (got ${meta.timeScale})`);
  }
  const reportPath = captureReportPath(root, engine);
  const reportDir = path.dirname(reportPath);
  const presets = [];
  const seen = new Set();
  for (const s of meta.shots) {
    const e = validateShotEntry(s, { outDir, root, reportDir, goldenDir, checkGoldens, problems });
    if (e) { presets.push(e); seen.add(e.preset); }
  }
  if (Array.isArray(expectedPresets)) {
    for (const p of expectedPresets) if (!seen.has(p)) problems.push(`missing expected preset: ${p}`);
  }
  const report = {
    schemaVersion: 1,
    engine,
    commit: commit || '',
    tier,
    at: new Date().toISOString(),
    rendered: meta.rendered === true,
    timeScale: topTs,
    graphicsDevice: meta.graphicsDevice || null,
    weather: meta.weather || 'clear',
    outDir: slash(path.relative(root, outDir)),
    ok: problems.length === 0,
    problems,
    presets,
  };
  writeJson(reportPath, report);
  return { ok: problems.length === 0, problems, reportPath, report, shotsCount: presets.length };
}

/** Locate the standalone player executable: explicit path, newest passing gate build, or <folder>/Build. */
export function resolvePlayerExe({ root, folder = '', exe = '', engine = 'unity' } = {}) {
  if (exe) {
    const abs = path.resolve(root, exe);
    if (fs.existsSync(abs)) return abs;
  }
  const buildDir = latestBuild(root, engine);
  if (buildDir) {
    const found = findExe(buildDir);
    if (found) return found;
  }
  if (folder) {
    const fAbs = path.resolve(root, folder);
    const winDefault = path.join(fAbs, 'Build', 'Windows', 'Game.exe');
    if (fs.existsSync(winDefault)) return winDefault;
    const anyBuilt = findExe(path.join(fAbs, 'Build'));
    if (anyBuilt) return anyBuilt;
  }
  return null;
}

/** Launch the built Unity player for a rendered visual tour (NEVER -nographics) and emit the capture report JSON. */
export function runUnityCapture({ root, folder = '', outDir = '', shotList = null, exe = '', engine = 'unity',
  weather = 'clear', night = true, commit = '', tier = 'full', batchMode = true, width = 1280, height = 720,
  goldenDir = '', checkGoldens = false, validateOnly = false, nographics = false, timeoutMs = 480000, deps = {} } = {}) {
  if (nographics) return { ok: false, problems: ['real visual captures must run without -nographics'], reportPath: null };
  const list = loadShotList(root, shotList);
  if (!list.ok) return { ok: false, problems: [list.why], reportPath: null };
  const outAbs = path.resolve(root, outDir || path.join(folder || '.', 'captures'));
  fs.mkdirSync(outAbs, { recursive: true });
  if (!validateOnly) {
    const player = resolvePlayerExe({ root, folder, exe, engine });
    if (!player) {
      const msg = 'no built Unity player found (pass --exe <Game.exe> or run StudioBuild.Windows first)';
      return { ok: false, problems: [msg], reportPath: null };
    }
    const logPath = path.join(outAbs, 'run.log');
    const args = [
      '-sliceShotTour', outAbs,
      '-studioShotList', list.path,
      '-sliceShotWeather', weather,
      ...(night ? ['-sliceShotNight'] : []),
      '-studioTourWidth', String(width),
      '-studioTourHeight', String(height),
      ...(batchMode ? ['-batchmode'] : ['-popupwindow', '-screen-width', String(width), '-screen-height', String(height)]),
      '-logFile', logPath,
    ];
    const run = deps.spawnSync || spawnSync;
    const r = run(player, args, { cwd: root, windowsHide: batchMode, encoding: 'utf8', timeout: timeoutMs });
    if (r.error || r.status !== 0) {
      const why = r.error ? r.error.message : `player exited ${r.status} (see ${slash(logPath)})`;
      return { ok: false, problems: [why], exitCode: r.status, logPath, reportPath: null };
    }
  }
  return validateTourOutput({ outDir: outAbs, root, engine, commit, tier, expectedPresets: list.presets, goldenDir, checkGoldens });
}

/** Handler for `npm run engine -- capture [<shot-list>] [--exe ...] [--out ...] [--frames ...]`. Returns exit code. */
export function runEngineCapture({ argv = [], flag = () => null, readTrack, engineCommand, logEngine, root }) {
  const t = readTrack();
  const gameCfg = readJson(path.join(root, 'studio', 'game.json'), null);
  const cfgCapture = gameCfg?.engines?.unity?.capture || gameCfg?.visual?.capture || null;
  const positional = argv[1] && !argv[1].startsWith('--') ? argv[1] : null;
  const isUnity = t?.engine === 'unity' || (!t && Boolean(cfgCapture || flag('exe') || positional));
  if (isUnity) {
    const folder = flag('folder') || t?.folder || gameCfg?.engines?.unity?.folder || 'engine/_unity';
    const outDir = flag('out') || path.join(folder, 'captures');
    const r = runUnityCapture({
      root, folder, outDir,
      shotList: flag('shot-list') || positional || null,
      exe: flag('exe') || '',
      weather: flag('weather') || 'clear',
      commit: flag('commit') || '',
      tier: flag('tier') || 'full',
      batchMode: !argv.includes('--windowed'),
      checkGoldens: argv.includes('--check-goldens'),
      validateOnly: argv.includes('--validate-only'),
    });
    if (!r.ok) {
      console.error(`Unity capture failed: ${(r.problems || []).join('; ')}`);
      return 1;
    }
    logEngine(`capture: ${r.shotsCount} presets -> ${slash(path.relative(root, r.reportPath))}`);
    console.log(`${r.shotsCount} shot(s) captured in ${slash(outDir)} (report: ${slash(path.relative(root, r.reportPath))}).`);
    return 0;
  }
  if (!t?.capture) {
    console.error(t ? `${t.label} has no capture command in engine.json.` : 'No engine track.');
    return 1;
  }
  fs.mkdirSync(path.join(root, t.folder, 'captures'), { recursive: true });
  const cmd = engineCommand(t, 'capture', { frames: Number(flag('frames')) || 120 });
  const r = spawnSync(cmd, { cwd: root, shell: true, encoding: 'utf8', timeout: 10 * 60000 });
  const shots = fs.readdirSync(path.join(root, t.folder, 'captures')).filter((f) => /\.png$/.test(f)).sort();
  if (r.status !== 0 || !shots.length) {
    const tail = String(r.stderr || r.stdout).trim().split('\n').slice(-2).join(' ');
    console.error(`No frames (exit ${r.status}): ${tail}. Frames need a display: on a Linux server install xvfb (xvfb-run).`);
    return 1;
  }
  logEngine(`capture: ${shots.length} frames`);
  console.log(`${shots.length} frames in ${t.folder}/captures/ (last: ${shots[shots.length - 1]}).`);
  return 0;
}

function main(argv) {
  const get = (k) => { const i = argv.indexOf(`--${k}`); return i >= 0 ? argv[i + 1] : null; };
  const root = path.resolve(get('root') || process.cwd());
  const r = runUnityCapture({
    root,
    folder: get('folder') || 'engine/_unity',
    outDir: get('out') || '',
    shotList: get('shot-list') || (argv[0] && !argv[0].startsWith('--') ? argv[0] : null),
    exe: get('exe') || '',
    weather: get('weather') || 'clear',
    commit: get('commit') || '',
    tier: get('tier') || 'full',
    batchMode: !argv.includes('--windowed'),
    checkGoldens: argv.includes('--check-goldens'),
    validateOnly: argv.includes('--validate-only'),
  });
  if (argv.includes('--json')) console.log(JSON.stringify(r, null, 2));
  else if (r.ok) console.log(`PASS unity-capture: ${r.shotsCount} preset(s) -> ${slash(r.reportPath)}`);
  else console.error(`FAIL unity-capture: ${(r.problems || []).join('; ')}`);
  process.exit(r.ok ? 0 : 1);
}

if (process.argv[1] && path.resolve(process.argv[1]) === path.resolve(fileURLToPath(import.meta.url))) {
  main(process.argv.slice(2));
}
