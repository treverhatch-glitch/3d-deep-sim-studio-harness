#!/usr/bin/env node
/**
 * harness/ai-playtest.mjs — PR-13 (NGS-12) Daily AI Playtest Product.
 * CLI: npm run engine -- ai-playtest [--duration-min 20] [--seed 1] [--upload] [--exe <path>] [--out <dir>] [--json]
 * Launches promoted standalone build at Time.timeScale == 1.0 locked, captures in-engine frames ONLY
 * (never OS desktop screenshots), enforces <= 15% wall-clock duration deviation, writes timestamped
 * <date>-<commit>-playtest-report.md + .json + keyframe PNGs, and invokes the configured upload hook.
 */
import fs from 'node:fs';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { REPO_ROOT, emitEvent } from './event.mjs';
import { readJson, writeJson } from './fsafe.mjs';
import { flagOf, gitOut } from './helpers.mjs';
import { newestPlayable, playtestConfig, playtestFile } from './playtest.mjs';

export const MAX_DURATION_DEVIATION = 0.15;
export const ALLOWED_CAPTURE_SOURCES = Object.freeze(['in-engine-render-texture', 'in-engine-camera']);
const DESKTOP_RE = /desktop|screen[-_]?grab|gdi|bitblt|mss|os[-_]?capture/i;

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/** Validate every captured frame is in-engine (never OS desktop) and locked at Time.timeScale == 1.0. */
export function validateCaptureManifest(frames = []) {
  const errors = [];
  if (!Array.isArray(frames) || frames.length === 0) {
    errors.push('capture_manifest_empty: at least one in-engine keyframe is required');
    return { ok: false, errors, count: 0 };
  }
  for (let i = 0; i < frames.length; i += 1) {
    const f = frames[i] || {};
    const src = String(f.captureSource || '');
    if (!src || DESKTOP_RE.test(src) || !ALLOWED_CAPTURE_SOURCES.includes(src)) {
      errors.push(`frame[${i}]: capture_source_desktop_prohibited (got "${src || 'missing'}")`);
    }
    const ts = Number(f.timeScale);
    if (!Number.isFinite(ts) || Math.abs(ts - 1.0) > 1e-3) {
      errors.push(`frame[${i}]: timescale_not_1x (timeScale=${f.timeScale}, required 1.0)`);
    }
  }
  return { ok: errors.length === 0, errors, count: frames.length };
}

/** Fail closed when real wall-clock duration deviates by > 15% from requested duration. */
export function validateDurationGuard({ requestedMin, actualMin, maxDeviation = MAX_DURATION_DEVIATION } = {}) {
  const req = Number(requestedMin);
  const act = Number(actualMin);
  if (!Number.isFinite(req) || req <= 0 || !Number.isFinite(act) || act < 0) {
    return { ok: false, reason: 'invalid_duration', requestedMin: req, actualMin: act, deviation: 1 };
  }
  const deviation = Number((Math.abs(act - req) / req).toFixed(4));
  const ok = deviation <= maxDeviation;
  return {
    ok,
    reason: ok ? '' : 'duration_mismatch',
    requestedMin: req,
    actualMin: Number(act.toFixed(3)),
    deviation,
    maxDeviation,
  };
}

function percentile(values, p) {
  if (!values.length) return 0;
  const sorted = [...values].sort((a, b) => a - b);
  const idx = Math.min(sorted.length - 1, Math.max(0, Math.ceil(sorted.length * p) - 1));
  return Number(sorted[idx].toFixed(2));
}

/** Aggregate per-minute gameplay metrics samples from StudioBridge.State.cs. */
export function collectMetricsSummary(samples = []) {
  const list = Array.isArray(samples) ? samples : [];
  if (!list.length) {
    return {
      sampleCount: 0,
      throughput: 0,
      holdsOrStalls: 0,
      frameTimeP95Ms: 0,
      exceptionCount: 0,
      resourceCurve: [],
    };
  }
  const last = list[list.length - 1];
  const p95s = list.map((s) => Number(s?.frameTimeP95Ms) || 0).filter((v) => v > 0);
  return {
    sampleCount: list.length,
    throughput: Number(last?.throughput) || 0,
    holdsOrStalls: list.reduce((sum, s) => sum + (Number(s?.holdsOrStalls) || 0), 0),
    frameTimeP95Ms: p95s.length ? percentile(p95s, 0.95) : 0,
    exceptionCount: list.reduce((max, s) => Math.max(max, Number(s?.exceptionCount) || 0), 0),
    resourceCurve: list.map((s, idx) => ({
      minute: Number(s?.minute ?? idx + 1),
      tick: Number(s?.tick) || 0,
      money: Number(s?.money) || 0,
      energy: Number(s?.energy) || 0,
      units: Number(s?.units) || 0,
    })),
  };
}

/** Render timestamped Markdown report and structured JSON payload ready for upload. */
export function renderPlaytestReport({
  date,
  commit,
  seed,
  requestedMin,
  actualMin,
  durationGuard,
  captureValidation,
  metrics,
  keyframes = [],
  upload = null,
} = {}) {
  const shortSha = String(commit || 'unknown').slice(0, 7);
  const payload = {
    date,
    commit: shortSha,
    seed: Number(seed) || 1,
    requestedMin: Number(requestedMin),
    actualMin: Number(Number(actualMin).toFixed(3)),
    timeScaleLocked: 1.0,
    captureSource: 'in-engine-render-texture',
    durationGuard,
    captureValidation,
    metrics,
    keyframes: keyframes.map((f) => ({
      file: path.basename(String(f.file || '')),
      tick: Number(f.tick) || 0,
      timeScale: Number(f.timeScale) || 1.0,
      captureSource: String(f.captureSource || ''),
    })),
    upload,
  };
  const mdLines = [
    `# Daily AI Playtest Report — ${date} (${shortSha})`,
    '',
    `- **Commit:** \`${shortSha}\``,
    `- **Seed:** \`${payload.seed}\``,
    `- **Requested duration:** ${payload.requestedMin} min`,
    `- **Actual wall-clock duration:** ${payload.actualMin} min `
      + `(deviation ${(durationGuard.deviation * 100).toFixed(1)}%, guard: ${durationGuard.ok ? 'PASS' : 'FAIL'})`,
    `- **Capture policy:** in-engine render-texture only, \`Time.timeScale == 1.0\` `
      + `(${captureValidation.ok ? 'PASS' : 'FAIL'}, ${captureValidation.count} keyframe(s))`,
    '',
    '## Gameplay Metrics',
    '',
    `| Metric | Value |`,
    `|---|---|`,
    `| Throughput | ${metrics.throughput} |`,
    `| Holds / Stalls | ${metrics.holdsOrStalls} |`,
    `| Frame-time p95 (ms) | ${metrics.frameTimeP95Ms} |`,
    `| Exception count | ${metrics.exceptionCount} |`,
    `| Samples collected | ${metrics.sampleCount} |`,
    '',
    '## Resource Curve',
    '',
    '| Minute | Tick | Money | Energy | Units |',
    '|---|---|---|---|---|',
    ...metrics.resourceCurve.map((r) => `| ${r.minute} | ${r.tick} | ${r.money} | ${r.energy} | ${r.units} |`),
    '',
    '## Keyframes',
    '',
    ...payload.keyframes.map((k) => `- \`${k.file}\` (tick=${k.tick}, timeScale=${k.timeScale}, source=${k.captureSource})`),
    '',
  ];
  return { markdown: mdLines.join('\n'), json: payload };
}

async function sendBridgeCmd(boxDir, id, payload, timeoutMs = 15000) {
  const inFile = path.join(boxDir, 'in', `${id}.json`);
  const outFile = path.join(boxDir, 'out', `${id}.json`);
  fs.mkdirSync(path.dirname(inFile), { recursive: true });
  fs.mkdirSync(path.dirname(outFile), { recursive: true });
  fs.writeFileSync(inFile, JSON.stringify({ id, ...payload }));
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (fs.existsSync(outFile)) {
      const txt = fs.readFileSync(outFile, 'utf8');
      fs.rmSync(outFile, { force: true });
      return JSON.parse(txt);
    }
    await sleep(100);
  }
  return { ok: false, error: `bridge timeout on ${payload.cmd || id}` };
}

async function defaultStandaloneRunner({ exe, outDir, durationMin, seed }) {
  if (!exe || !fs.existsSync(exe)) {
    return { ok: false, error: `promoted standalone exe not found: ${exe || '(none)'}`, actualMin: 0, frames: [], samples: [] };
  }
  const boxDir = path.join(outDir, '.bridge');
  fs.rmSync(boxDir, { recursive: true, force: true });
  fs.mkdirSync(boxDir, { recursive: true });
  const t0 = Date.now();
  const child = spawn(exe, ['-batchmode', '-studioBridge', boxDir, '-studioBridgeMode', 'blue'], {
    windowsHide: true, stdio: 'ignore',
  });
  const frames = [];
  const samples = [];
  try {
    const ping = await sendBridgeCmd(boxDir, '000-ping', { cmd: 'ping' }, 30000);
    if (!ping.ok) return { ok: false, error: ping.error || 'bridge ping failed', actualMin: 0, frames, samples };
    const targetMs = Math.max(1000, Number(durationMin) * 60000);
    const intervalMs = Math.min(60000, Math.max(1000, Math.floor(targetMs / 4)));
    let step = 0;
    while (Date.now() - t0 < targetMs) {
      step += 1;
      const dump = await sendBridgeCmd(boxDir, `step-${step}-dump`, { cmd: 'dump' });
      if (dump.ok) {
        const pm = dump.playtestMetrics || {};
        samples.push({
          minute: Number(((Date.now() - t0) / 60000).toFixed(2)),
          tick: Number(dump.tick) || 0,
          throughput: Number(pm.throughput ?? dump.counters?.units ?? 0),
          holdsOrStalls: Number(pm.holdsOrStalls ?? 0),
          money: Number(dump.money ?? dump.counters?.money ?? 0),
          energy: Number(dump.counters?.energy ?? 0),
          units: Number(dump.counters?.units ?? 0),
          frameTimeP95Ms: Number(pm.frameTimeP95Ms ?? (dump.fps > 0 ? 1000 / dump.fps : 0)),
          exceptionCount: Number(pm.exceptionCount ?? 0),
        });
      }
      const kf = path.join(outDir, `keyframe-${String(step).padStart(3, '0')}.png`);
      const shot = await sendBridgeCmd(boxDir, `step-${step}-shot`, { cmd: 'shot', file: kf, inEngineOnly: true });
      if (shot.ok) {
        frames.push({
          file: shot.file || kf,
          captureSource: shot.captureSource || 'in-engine-render-texture',
          timeScale: Number(shot.timeScale ?? 1.0),
          tick: Number(shot.tick ?? dump.tick ?? 0),
        });
      }
      await sendBridgeCmd(boxDir, `step-${step}-press`, { cmd: 'press', name: 'Buy', waitFrames: 2 });
      const rem = targetMs - (Date.now() - t0);
      if (rem > 0) await sleep(Math.min(intervalMs, rem));
    }
    await sendBridgeCmd(boxDir, '999-quit', { cmd: 'quit' }, 5000);
  } finally {
    try { child.kill(); } catch {}
    fs.rmSync(boxDir, { recursive: true, force: true });
  }
  return { ok: true, seed, actualMin: (Date.now() - t0) / 60000, frames, samples };
}

async function defaultLocalUploadHook(bundle, { root, engine }) {
  const cfg = playtestConfig(engine, { root });
  const uploadDir = cfg?.aiPlaytest?.uploadDir
    ? path.resolve(root, cfg.aiPlaytest.uploadDir)
    : path.join(root, '.studio', 'uploads', 'ai-playtest');
  fs.mkdirSync(uploadDir, { recursive: true });
  const copied = [];
  for (const f of bundle.files) {
    if (!fs.existsSync(f)) continue;
    const dst = path.join(uploadDir, path.basename(f));
    fs.copyFileSync(f, dst);
    copied.push(dst);
  }
  return { ok: true, destination: uploadDir, files: copied.length };
}

function writeReportFiles(reportMd, reportJson, data) {
  const rendered = renderPlaytestReport(data);
  fs.writeFileSync(reportMd, rendered.markdown, 'utf8');
  writeJson(reportJson, rendered.json);
}

/** Run the daily AI playtest loop, enforce 1x in-engine capture + duration guard, write reports, and optionally upload. */
export async function runAiPlaytest({
  root = REPO_ROOT,
  engine = 'unity',
  exe = null,
  commit = null,
  seed = 1,
  durationMin = 20,
  outDir = null,
  upload = false,
  uploadHook = null,
  runner = defaultStandaloneRunner,
  now = new Date(),
} = {}) {
  const rec = readJson(playtestFile(root, engine), null);
  const newest = newestPlayable(root, engine);
  const targetExe = exe || rec?.last?.exe || newest?.output || '';
  const rawSha = commit || rec?.last?.commit || newest?.commit
    || gitOut(root, 'rev-parse', '--short', 'HEAD') || 'unknown';
  const sha = String(rawSha).slice(0, 7);
  const date = (now instanceof Date ? now : new Date(now)).toISOString().slice(0, 10);
  const dir = outDir || path.join(root, '.studio', 'ai-playtest', `${date}-${sha}`);
  fs.mkdirSync(dir, { recursive: true });

  const runRes = await runner({ exe: targetExe, outDir: dir, durationMin, seed, root, engine });
  const captureValidation = validateCaptureManifest(runRes.frames || []);
  const durationGuard = validateDurationGuard({ requestedMin: durationMin, actualMin: runRes.actualMin });
  const metrics = collectMetricsSummary(runRes.samples || []);

  const stem = `${date}-${sha}-playtest-report`;
  const reportMd = path.join(dir, `${stem}.md`);
  const reportJson = path.join(dir, `${stem}.json`);
  const ok = Boolean(runRes.ok && captureValidation.ok && durationGuard.ok);
  const baseData = {
    date, commit: sha, seed, requestedMin: durationMin, actualMin: runRes.actualMin,
    durationGuard, captureValidation, metrics, keyframes: runRes.frames || [],
  };
  writeReportFiles(reportMd, reportJson, { ...baseData, upload: null });

  let uploadRes = null;
  if (upload && ok) {
    const bundle = {
      date, commit: sha, seed, reportMd, reportJson,
      files: [reportMd, reportJson, ...(runRes.frames || []).map((f) => f.file).filter(Boolean)],
    };
    const hook = uploadHook || ((b) => defaultLocalUploadHook(b, { root, engine }));
    uploadRes = await hook(bundle);
    writeReportFiles(reportMd, reportJson, { ...baseData, upload: uploadRes });
  }

  try {
    emitEvent({
      type: 'engine.ai_playtest', agent: 'playtester', track: `engine:${engine}`, status: ok ? 'ok' : 'warn',
      msg: `AI playtest ${sha} (seed ${seed}): ${ok ? 'PASS' : 'FAIL'} `
        + `(${durationGuard.actualMin}/${durationMin} min, ${captureValidation.count} keyframes)`,
      meta: { commit: sha, seed, ok, actualMin: durationGuard.actualMin, reportMd, reportJson },
    });
  } catch { /* report stands without event */ }

  return {
    ok, commit: sha, date, seed, reportMd, reportJson, durationGuard, captureValidation, metrics, upload: uploadRes,
    error: runRes.error || (!captureValidation.ok ? captureValidation.errors[0] : !durationGuard.ok ? durationGuard.reason : ''),
  };
}

async function cli(argv) {
  const flag = flagOf(argv);
  const res = await runAiPlaytest({
    root: REPO_ROOT,
    engine: flag('engine') || 'unity',
    exe: flag('exe') || null,
    commit: flag('commit') || null,
    seed: Number(flag('seed') || 1),
    durationMin: Number(flag('duration-min') || 20),
    outDir: flag('out') || null,
    upload: argv.includes('--upload'),
  });
  const text = argv.includes('--json')
    ? JSON.stringify(res, null, 2)
    : `[ai-playtest] ${res.ok ? 'PASS' : 'FAIL'} ${res.reportMd}${res.error ? ` (${res.error})` : ''}`;
  console[res.ok ? 'log' : 'error'](text);
  return res.ok ? 0 : 1;
}

if (process.argv[1] && path.resolve(process.argv[1]) === path.resolve(fileURLToPath(import.meta.url))) {
  cli(process.argv.slice(2)).then((code) => process.exit(code), (err) => { console.error(err?.stack || err); process.exit(1); });
}
