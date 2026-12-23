#!/usr/bin/env node
/**
 * harness/visual-proof.mjs — a render task proves itself with before/after pictures from fixed, named cameras.
 * .studio/proof/<TASK>/visual/before/<camera>.png and .../after/<camera>.png. Fails when a capture is missing, a frame
 * is blank, or a pair is near-identical (mean luminance change below STUDIO_VISUAL_DIFF_MIN, 0.01; or
 * STUDIO_VISUAL_NOISE_K times the camera's noise).
 *   node harness/visual-proof.mjs capture <TASK> before|after [--cams a,b]
 *   node harness/visual-proof.mjs check <TASK> [--json]           exit 1 when the visual proof fails
 *   node harness/visual-proof.mjs stats <file.png> | diff <a.png> <b.png>   numbers | change
 * A game names its command in <game root>/studio.gates.json "visual": { "capture": "<command with {out}
 * {cams} {task} {phase}>" }.
 */
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { isMain } from './is-main.mjs';
const fileURLToPathOf = (rel) => fileURLToPath(new URL(rel, import.meta.url));
import { decodePng } from './png.mjs';
import { readJson } from './fsafe.mjs';
import { num, onPath as has, isOff } from './helpers.mjs';
import { REPO_ROOT, emitEvent } from './event.mjs';
import { gameCapture, proofDir } from './visual-capture.mjs';

/**
 * The noise baseline. "before" is captured twice per camera (before/ and before-noise/), and a camera's change must
 * reach max(diffMin, noiseK x its measured noise) (STUDIO_VISUAL_NOISE_K, 2). The bar is capped
 * (STUDIO_VISUAL_NOISE_CAP, 0.05): a camera whose bar would pass the cap is too noisy to judge, an error, never a pass.
 */
export const visualLimits = (env = process.env) => ({
  diffMin: num(env.STUDIO_VISUAL_DIFF_MIN, 0.01),
  blankStd: 0.02,
  minOpaque: 0.5,
  noiseK: Math.max(1, num(env.STUDIO_VISUAL_NOISE_K, 2)),
  noiseCap: Math.min(0.5, Math.max(0.001, num(env.STUDIO_VISUAL_NOISE_CAP, 0.05))),
});
/** The second "before" capture, for the noise baseline. */
export const NOISE_SIDE = 'before-noise';
/** The change a camera must show: { need, noise, tooNoisy }. noise null: not measured. */
export function noiseBar(noise, limits = visualLimits()) {
  if (noise === null || noise === undefined || !Number.isFinite(noise)) return { need: limits.diffMin, noise: null, tooNoisy: false };
  const need = Math.max(limits.diffMin, limits.noiseK * noise);
  return { need: +need.toFixed(5), noise, tooNoisy: need > limits.noiseCap };
}

export { proofDir };

/**
 * Which renderer drew a capture side: <side>.renderer.json (written through qa/chromium.mjs rendererReport,
 * STUDIO_RENDERER_FILE), else captureWithCommand's record of the GPU setting. Two "before" captures on different
 * renderers: the noise baseline is dropped. Before and after on different renderers: a problem asking for a new before
 * (`capture after` pins STUDIO_BROWSER_GPU). The tolerance is never loosened.
 */
export const RENDERER_SUFFIX = '.renderer.json';
const rendererFile = (sideDir) => `${path.resolve(sideDir)}${RENDERER_SUFFIX}`;
export function rendererOf(sideDir) {
  const r = readJson(rendererFile(sideDir));
  if (!r || typeof r !== 'object') return null;
  const key = r.renderer ? String(r.renderer) : r.gpu ? `browser GPU flags ${r.gpu}` : null;
  return key ? { key, gpu: r.gpu || null, renderer: r.renderer || null } : null;
}
/** Two sides drew on different renderers: compared by renderer name when both have one, else by GPU setting. */
const rendererSplit = (a, b) => {
  if (!a || !b) return false;
  if (a.renderer && b.renderer) return a.renderer !== b.renderer;
  return Boolean(a.gpu && b.gpu && a.gpu !== b.gpu);
};

const lum = (r, g, b) => (0.2126 * r + 0.7152 * g + 0.0722 * b) / 255;

/** Luminance on a fixed grid (so different sizes compare), plus opacity. */
function grid(img, n = 64) {
  const out = new Float64Array(n * n);
  let opaque = 0;
  for (let gy = 0; gy < n; gy++) {
    for (let gx = 0; gx < n; gx++) {
      const x = Math.min(img.width - 1, Math.floor(((gx + 0.5) * img.width) / n));
      const y = Math.min(img.height - 1, Math.floor(((gy + 0.5) * img.height) / n));
      const i = (y * img.width + x) * 4;
      const a = img.rgba[i + 3] / 255;
      if (a > 0.5) opaque++;
      out[gy * n + gx] = lum(img.rgba[i], img.rgba[i + 1], img.rgba[i + 2]) * a;
    }
  }
  return { cells: out, opaque: opaque / (n * n) };
}

/** Blank-frame numbers: luminance mean and standard deviation, the opaque share, and the verdict. */
export function imageStats(img, limits = visualLimits()) {
  const { cells, opaque } = grid(img);
  let m = 0;
  for (const v of cells) m += v;
  m /= cells.length;
  let s = 0;
  for (const v of cells) s += (v - m) ** 2;
  const std = Math.sqrt(s / cells.length);
  const blank = std < limits.blankStd || opaque < limits.minOpaque;
  return { width: img.width, height: img.height, mean: +m.toFixed(4), std: +std.toFixed(4), opaque: +opaque.toFixed(3), blank, why: blank ? (opaque < limits.minOpaque ? `mostly transparent (${Math.round(opaque * 100)}% opaque)` : `blank: luminance barely varies (std ${std.toFixed(4)} < ${limits.blankStd})`) : '' };
}

/** Mean absolute luminance change between two images on the same grid (0..1). */
export function imageDiff(a, b) {
  const ga = grid(a).cells; const gb = grid(b).cells;
  let d = 0;
  for (let i = 0; i < ga.length; i++) d += Math.abs(ga[i] - gb[i]);
  return +(d / ga.length).toFixed(5);
}

const load = (f) => decodePng(fs.readFileSync(f));
const pngs = (d) => (fs.existsSync(d) ? fs.readdirSync(d).filter((f) => f.toLowerCase().endsWith('.png')).sort() : []);

/** Check a task's visual proof: { ok, cameras: [...], why } */
export function checkVisualProof(task, { dir = proofDir(task), limits = visualLimits() } = {}) {
  const before = pngs(path.join(dir, 'before'));
  const after = pngs(path.join(dir, 'after'));
  const problems = [];
  const cameras = [];
  const rB = rendererOf(path.join(dir, 'before'));
  const rN = rendererOf(path.join(dir, NOISE_SIDE));
  const rA = rendererOf(path.join(dir, 'after'));
  if (!after.length) problems.push(`no after captures in ${path.relative(REPO_ROOT, path.join(dir, 'after')) || dir}`);
  if (!before.length) problems.push(`no before captures in ${path.relative(REPO_ROOT, path.join(dir, 'before')) || dir}`);
  for (const f of after) {
    const cam = f.replace(/\.png$/i, '');
    const row = { camera: cam };
    try {
      const A = load(path.join(dir, 'after', f));
      row.after = imageStats(A, limits);
      if (row.after.blank) problems.push(`${cam}: after frame is ${row.after.why}`);
      if (!before.includes(f)) problems.push(`${cam}: no before capture from the same camera`);
      else {
        const B = load(path.join(dir, 'before', f));
        row.before = imageStats(B, limits);
        row.diff = imageDiff(B, A);
        // The camera's own noise (two captures of the same code), when a second before capture exists.
        const nf = path.join(dir, NOISE_SIDE, f);
        // A second before drawn by another renderer measures the renderer, not the scene: re-baselined.
        const noiseSplit = fs.existsSync(nf) && rendererSplit(rB, rN);
        const bar = noiseBar(fs.existsSync(nf) && !noiseSplit ? imageDiff(B, load(nf)) : null, limits);
        if (noiseSplit) row.rebaselined = `the two before captures ran on different renderers (${rB.key} / ${rN.key}): noise baseline dropped, judged against the minimum; capture before again to measure it`;
        row.noise = bar.noise;
        row.need = bar.need;
        const pct = (x) => `${(x * 100).toFixed(2)}%`;
        const barWords = bar.noise === null ? `${pct(bar.need)}; no noise measured: ${noiseSplit ? 'renderer changed between the before captures' : `no ${NOISE_SIDE} capture`}` : `${pct(bar.need)}: ${bar.need > limits.diffMin ? `${limits.noiseK} x its noise ${pct(bar.noise)}` : `the minimum; its noise is ${pct(bar.noise)}`}`;
        row.bar = barWords;
        if (rendererSplit(rB, rA)) { row.rendererChanged = true; problems.push(`${cam}: before was drawn by ${rB.key} and after by ${rA.key}: a renderer change shifts pixels, so this pair can't be compared (it would pass or fail on the renderer, not the change); capture before again on ${rA.key} (the commit before the change, npm run visual -- capture <task> before) and after again`); }
        else if (bar.tooNoisy) { row.tooNoisy = true; problems.push(`${cam}: the scene is too noisy to judge: two captures of the same code differ by ${pct(bar.noise)}, so a change would have to reach ${pct(bar.need)}, over the cap ${pct(limits.noiseCap)} (STUDIO_VISUAL_NOISE_CAP); make the capture steady (fixed seed, time and animation) and capture before again`); }
        else if (row.diff < bar.need) problems.push(`${cam}: before and after are near-identical (change ${pct(row.diff)} < ${barWords})`);
      }
    } catch (e) {
      problems.push(`${cam}: unreadable capture (${e.message})`);
    }
    cameras.push(row);
  }
  const noise = cameras.filter((c) => c.noise !== undefined).map((c) => `${c.camera}: change ${c.diff === undefined ? 'n/a' : `${(c.diff * 100).toFixed(2)}%`}, needs ${c.bar}`);
  const notes = cameras.filter((c) => c.rebaselined).map((c) => `${c.camera}: ${c.rebaselined}`);
  return { ok: problems.length === 0, cameras, problems, why: problems.join('; '), noise, notes, renderers: { before: rB?.key || null, beforeNoise: rN?.key || null, after: rA?.key || null } };
}

/**
 * Capture "before" for the noise baseline: the capture into before/, then the same again into before-noise/.
 * capture(outDir) -> { ok, files, why, log }. The second run failing leaves no noise folder (the check then says no
 * noise was measured), never a failed before.
 */
export function captureBeforeTwice(capture, dir) {
  const first = capture(path.join(dir, 'before'));
  const nd = path.join(dir, NOISE_SIDE);
  try { fs.rmSync(nd, { recursive: true, force: true }); } catch {}
  if (!first.ok || isOff(process.env.STUDIO_VISUAL_NOISE)) return { ...first, noise: false };
  const second = capture(nd);
  if (!second.ok) { try { fs.rmSync(nd, { recursive: true, force: true }); } catch {} }
  return { ...first, noise: second.ok, noiseWhy: second.ok ? '' : second.why };
}

const quoteArg = (v) => (process.platform === 'win32' ? `"${String(v).replace(/"/g, '""')}"` : `'${String(v).replace(/'/g, `'\\''`)}'`);

/**
 * The capture's environment: STUDIO_RENDERER_FILE (<out>.renderer.json, which qa/chromium.mjs
 * rendererReport fills), and for an after capture the browser GPU setting its before was taken with. done() writes the
 * GPU setting alone when the capture recorded no renderer.
 */
function rendererEnv(outDir, phase, env = process.env) {
  const file = rendererFile(outDir);
  try { fs.rmSync(file, { force: true }); } catch {}
  const e = { ...env, STUDIO_RENDERER_FILE: file };
  let note = '';
  const mode = (v) => { const x = String(v || '').trim().toLowerCase(); return /^(on|1|true|yes)$/.test(x) ? 'on' : x === 'auto' ? 'auto' : 'off'; };
  if (phase === 'after') {
    const b = rendererOf(path.join(path.dirname(path.resolve(outDir)), 'before'));
    if (b?.gpu && b.gpu !== mode(env.STUDIO_BROWSER_GPU)) { e.STUDIO_BROWSER_GPU = b.gpu; note = `after is captured with STUDIO_BROWSER_GPU=${b.gpu}, the setting its before was taken with (now ${mode(env.STUDIO_BROWSER_GPU)}), so the pair compares on one renderer`; }
  }
  const done = () => { if (!fs.existsSync(file)) { try { fs.mkdirSync(path.dirname(file), { recursive: true }); fs.writeFileSync(file, `${JSON.stringify({ renderer: null, gpu: mode(e.STUDIO_BROWSER_GPU), at: new Date().toISOString() })}\n`); } catch {} } };
  return { env: e, note, done };
}

/** Run the game's own capture command into outDir. Returns { ok, files, why, log }. */
export function captureWithCommand(template, outDir, { cams = [], task = '', phase = '', timeoutMs = 300000 } = {}) {
  fs.mkdirSync(outDir, { recursive: true });
  for (const f of pngs(outDir)) fs.rmSync(path.join(outDir, f));
  const vals = { out: path.resolve(outDir), cams: cams.join(','), task, phase };
  const cmd = template.replace(/\{(out|cams|task|phase)\}/g, (_, k) => (vals[k] === '' ? '""' : quoteArg(vals[k])));
  const rv = rendererEnv(outDir, phase);
  const r = spawnSync(cmd, { cwd: REPO_ROOT, shell: true, encoding: 'utf8', timeout: timeoutMs, maxBuffer: 32 * 1024 * 1024, env: rv.env });
  rv.done();
  const log = `${rv.note ? `[visual] ${rv.note}\n` : ''}${r.stdout || ''}${r.stderr || ''}`;
  const files = pngs(outDir);
  if (r.error) return { ok: false, files, why: `capture command failed: ${r.error.code || r.error.message}`, log };
  if (r.status !== 0) return { ok: false, files, why: `capture command exited ${r.status}`, log };
  if (!files.length) return { ok: false, files, why: 'the capture command saved no .png in {out}', log };
  return { ok: true, files, why: '', log };
}

/** Record the visual result in the task's split verdict. */
export async function recordVisual(task, res) {
  const { setPart } = await import('./verdict-split.mjs');
  // Each camera's noise and the bar it had to clear go into the verdict (the proof JSON) too.
  return setPart(task, 'visual', { ok: res.ok, why: res.why || [res.noise?.length ? `noise baseline: ${res.noise.join('; ')}` : '', ...(res.notes || [])].filter(Boolean).join('; '), evidence: res.cameras?.map((c) => `${c.camera}: change ${c.diff ?? 'n/a'}${c.noise !== undefined ? `, noise ${c.noise ?? 'not measured'}, needs ${c.need}${c.tooNoisy ? ' (too noisy to judge)' : ''}` : ''}`) || [] });
}

if (isMain(import.meta.url)) {
  const a = process.argv.slice(2);
  const opt = (k, d = null) => (a.includes(k) ? a[a.indexOf(k) + 1] : d);
  const [cmd, x, y] = a;
  // The visual check's records (harness/visual-check.mjs): shots, asset, looked, review, send, status.
  if (['shots', 'asset', 'looked', 'review', 'send', 'status'].includes(cmd)) process.exit(spawnSync(process.execPath, [fileURLToPathOf('./visual-check.mjs'), ...a], { stdio: 'inherit', windowsHide: true }).status ?? 1); // a child: visual-check imports this module
  if (cmd === 'stats' && x) { console.log(JSON.stringify(imageStats(load(x)))); process.exit(0); }
  if (cmd === 'diff' && x && y) { console.log(JSON.stringify({ diff: imageDiff(load(x), load(y)) })); process.exit(0); }
  if (cmd === 'capture' && x && /^(before|after)$/.test(y || '')) {
    const g = gameCapture();
    if (!g.capture) {
      console.log(`[visual] FAIL ${y} for ${x}: no capture command. ${g.manifest ? `The owner adds "visual": { "capture": "..." } to ${g.manifest}.` : 'Set the game (studio/game.json) and its capture command.'}`);
      process.exit(1);
    }
    const cap = (d) => captureWithCommand(g.capture, d, { cams: String(opt('--cams', '')).split(',').filter(Boolean), task: x, phase: y });
    const res = y === 'before' ? captureBeforeTwice(cap, proofDir(x)) : cap(path.join(proofDir(x), y));
    if (y === 'before' && res.ok) console.log(`[visual] noise baseline: ${res.noise ? `captured before twice (${NOISE_SIDE}/)` : `no second capture${res.noiseWhy ? ` (${res.noiseWhy})` : ''}; the check uses the plain ${(visualLimits().diffMin * 100).toFixed(2)}%`}`);
    console.log(`[visual] ${res.ok ? 'captured' : 'FAIL'} ${y} for ${x}: ${res.files.join(', ') || 'nothing'}${res.why ? ` (${res.why})` : ''}`);
    if (!res.ok && res.log) console.log(res.log.split('\n').slice(-15).join('\n'));
    process.exit(res.ok ? 0 : 1);
  }
  if (cmd === 'check' && x) {
    const res = checkVisualProof(x);
    await recordVisual(x, res);
    emitEvent({ type: res.ok ? 'visual.pass' : 'visual.fail', agent: process.env.STUDIO_LOCK_OWNER || 'harness', task: x, msg: `${x} visual proof ${res.ok ? 'passed' : `failed: ${res.why}`}`.slice(0, 400) });
    if (a.includes('--json')) console.log(JSON.stringify(res));
    else console.log(`[visual] ${res.ok ? 'PASS' : 'FAIL'} ${x}${res.why ? `: ${res.why}` : ''}${res.ok && res.noise?.length ? ` (noise baseline: ${res.noise.join('; ')})` : ''}${res.notes?.length ? ` (re-baselined: ${res.notes.join('; ')})` : ''}`);
    process.exit(res.ok ? 0 : 1);
  }
  console.log('Usage: node harness/visual-proof.mjs capture <TASK> before|after [--cams a,b] | check <TASK> | stats <png> | diff <a> <b> | shots|asset|looked|review|send|status <TASK> … (the visual check, harness/visual-check.mjs)');
  process.exit(2);
}
