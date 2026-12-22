#!/usr/bin/env node
/**
 * harness/unity-capture.mjs — standalone visual tour runner, PNG pixel/golden validator, and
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
import { withHeavy } from './heavy.mjs';
import { machineHeadroom, memoryCovers } from './machine-headroom.mjs';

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

/** Free RAM the player run needs before it may start (GB). */
export const PLAYER_RAM_GB = 4;
const newRunId = () => `run-${new Date().toISOString().replace(/[-:.]/g, '')}-${process.pid}`;

function tailOf(file, lines = 15) {
  try { return fs.readFileSync(file, 'utf8').trimEnd().split(/\r?\n/).slice(-lines).join('\n'); } catch (err) {
    return `(no player log: ${err.code || err.message})`;
  }
}

/** How a player run ended: null for a clean exit, else { kind: 'timeout'|'not-started'|'crash'|'exit', why }. */
export function playerEnd(r, logText = '', timeoutMs = 0) {
  if (r.error?.code === 'ETIMEDOUT') return { kind: 'timeout', why: `the player was stopped after ${Math.round(timeoutMs / 1000)} s` };
  if (r.error) return { kind: 'not-started', why: `the player did not start: ${r.error.message}` };
  if (r.status === 0) return null;
  // Windows gives a crash as an NTSTATUS exit code (0xC0000005 and its kin); elsewhere it is a signal.
  const native = Number(r.status) < 0 || Number(r.status) >= 0xC0000000;
  const code = native ? `0x${(Number(r.status) >>> 0).toString(16).toUpperCase()}` : r.status;
  const how = r.signal ? `signal ${r.signal}` : `exit code ${code}`;
  if (r.signal || native || /^Crash!!!|Obtained \d+ stack frames/m.test(logText)) return {
    kind: 'crash', why: `the player crashed (${how})`,
  };
  return { kind: 'exit', why: `the player ended with ${how}` };
}

/**
 * Start the player once measured free RAM covers PLAYER_RAM_GB (unknown is no) and the machine:heavy slot is taken, and
 * say how it ended. { ok: true } | { ok: false, kind, problems: [why, log tail], exitCode, logPath }.
 */
export function launchPlayer({ root, player, args, logPath, timeoutMs = 480000, deps = {} }) {
  const refuse = (why) => ({ ok: false, kind: 'refused', problems: [`the player was not started: ${why}`], logPath: null });
  const job = () => {
    const mem = memoryCovers({ headroom: (deps.headroom || machineHeadroom)({ fresh: true }), needGb: PLAYER_RAM_GB });
    if (!mem.ok) return refuse(mem.why);
    fs.mkdirSync(path.dirname(logPath), { recursive: true });
    const r = (deps.spawnSync || spawnSync)(player, args, { cwd: root, windowsHide: true, encoding: 'utf8', timeout: timeoutMs });
    const tail = tailOf(logPath);
    const end = playerEnd(r, tail, timeoutMs);
    if (!end) return { ok: true };
    return { ok: false, kind: end.kind, exitCode: r.status, logPath, problems: [
      `${end.why}; log ${slash(logPath)}`,
      `last lines of the log:\n${tail}`,
    ] };
  };
  const opts = { kind: 'heavy', ramGb: PLAYER_RAM_GB, log: (m) => console.error(m) };
  try { return (deps.withHeavy || withHeavy)(root, 'visual tour player', job, opts); } catch (err) {
    if (err.code === 'HEAVY_BUSY') return refuse(err.message);
    throw err;
  }
}

/** Launch the built Unity player for a rendered visual tour (NEVER -nographics) and emit the capture report JSON. */
export function runUnityCapture({ root, folder = '', outDir = '', shotList = null, exe = '', engine = 'unity',
  weather = 'clear', night = true, commit = '', tier = 'full', batchMode = true, width = 1280, height = 720,
  goldenDir = '', checkGoldens = false, validateOnly = false, nographics = false, seed = null, timeoutMs = 480000, deps = {} } = {}) {
  if (nographics) return { ok: false, problems: ['real visual captures must run without -nographics'], reportPath: null };
  const list = loadShotList(root, shotList);
  if (!list.ok) return { ok: false, problems: [list.why], reportPath: null };
  const outAbs = path.resolve(root, outDir || path.join(folder || '.', 'captures'));
  fs.mkdirSync(outAbs, { recursive: true });
  let logPath = null;
  if (!validateOnly) {
    const player = resolvePlayerExe({ root, folder, exe, engine });
    if (!player) {
      const msg = 'no built Unity player found (pass --exe <Game.exe> or run StudioBuild.Windows first)';
      return { ok: false, problems: [msg], reportPath: null };
    }
    logPath = path.join(outAbs, newRunId(), 'player.log');
    const args = [
      '-sliceShotTour', outAbs,
      '-studioShotList', list.path,
      '-sliceShotWeather', weather,
      ...(night ? ['-sliceShotNight'] : []),
      ...(seed === null ? [] : ['-studioSeed', String(seed)]),
      '-studioTourWidth', String(width),
      '-studioTourHeight', String(height),
      ...(batchMode ? ['-batchmode'] : ['-popupwindow', '-screen-width', String(width), '-screen-height', String(height)]),
      '-logFile', logPath,
    ];
    fs.rmSync(path.join(outAbs, 'shots.json'), { force: true });
    const run = launchPlayer({ root, player, args, logPath, timeoutMs, deps });
    if (!run.ok) return { ...run, reportPath: null };
  }
  const out = validateTourOutput({ outDir: outAbs, root, engine, commit, tier, expectedPresets: list.presets, goldenDir, checkGoldens });
  return logPath ? { ...out, logPath } : out;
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
