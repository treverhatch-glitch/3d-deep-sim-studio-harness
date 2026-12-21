/**
 * harness/audio-fix.mjs — the normaliser: `npm run audio -- fix <file> [--in-place] [--loop]`.
 * In order: trim the leading and trailing silence (under silenceDb), remove DC, 5 ms fades, then one gain that sets
 * the category's loudness target without going over its true-peak ceiling. A loop keeps its ends (no trim, no fade):
 * only --loop cross-fades the last 50 ms into the start so the seam joins. Writes <name>.fixed.wav beside the file;
 * --in-place replaces a WAV. Before and after numbers come back; nothing else is changed.
 */
import fs from 'node:fs';
import path from 'node:path';
import { REPO_ROOT } from './event.mjs';
import { slashRel as slash } from './helpers.mjs';
import { readSound, writeWav } from './audio-wav.mjs';
import { integratedLoudness, truePeakOf, measureSound } from './audio-measure.mjs';
import { audioConfig, categoryOf, isLoop, judge } from './audio-gate.mjs';

const FADE_S = 0.005;
const XFADE_S = 0.05;
const r2 = (x) => Math.round(x * 100) / 100;

function trim(data, thr) {
  const n = data[0].length;
  const loud = (i) => data.some((x) => Math.abs(x[i]) > thr);
  let a = 0; while (a < n && !loud(a)) a++;
  let b = n - 1; while (b > a && !loud(b)) b--;
  return a >= n ? data : data.map((x) => x.slice(a, b + 1));
}

function fade(x, len) {
  const k = Math.min(len, Math.floor(x.length / 2));
  for (let i = 0; i < k; i++) { const g = 0.5 - 0.5 * Math.cos((Math.PI * i) / k); x[i] *= g; x[x.length - 1 - i] *= g; }
}

/** Smooth a loop's wrap seam over `len` samples while preserving exact frame length (no 50 ms truncation). */
function crossfade(x, len) {
  const n = x.length; const k = Math.min(len, Math.floor(n / 4));
  if (k < 2) return x;
  const y = Float64Array.from(x);
  const jump = x[n - 1] - x[0];
  if (Math.abs(jump) < 1e-9) return y;
  for (let i = 0; i < k; i++) {
    const w = 0.5 * (0.5 + 0.5 * Math.cos((Math.PI * i) / k));
    y[i] = x[i] + jump * w;
    y[n - 1 - i] = x[n - 1 - i] - jump * w;
  }
  return y;
}

/**
 * Normalise a sound for a target. { sound, steps, gainDb, heldByCeiling }. target: LUFS or null (no gain);
 * ceiling: dBTP; loop: keep the ends; crossfade: join a loop's ends (only with loop).
 */
export function fixSound(sound, { target = null, ceiling = -1, loop = false, crossfade: join = false, silenceDb = -60 } = {}) {
  const steps = [];
  let data = sound.data.map((x) => Float64Array.from(x));
  if (!loop) {
    const n0 = data[0].length;
    data = trim(data, 10 ** (silenceDb / 20));
    if (data[0].length !== n0) steps.push(`trimmed ${r2(((n0 - data[0].length) / sound.sampleRate) * 1000)} ms of silence`);
  }
  data = data.map((x) => {
    let s = 0;
    for (let i = 0; i < x.length; i++) s += x[i];
    const m = s / (x.length || 1);
    return m ? x.map((v) => v - m) : x;
  });
  steps.push('removed DC');
  if (!loop) { for (const x of data) fade(x, Math.round(sound.sampleRate * FADE_S)); steps.push('5 ms fades'); }
  if (loop && join) {
    data = data.map((x) => crossfade(x, Math.round(sound.sampleRate * XFADE_S)));
    steps.push('smoothed the loop seam (length preserved)');
  }
  const out = { ...sound, data, frames: data[0].length, float: false, bits: Math.max(16, Math.min(24, sound.bits || 16)), fullScale: 1 };
  const lufs = integratedLoudness(out);
  const tp = Math.max(...data.map((x) => truePeakOf(x)));
  let gainDb = 0; let heldByCeiling = false;
  if (target !== null && lufs !== null) gainDb = target - lufs;
  if (tp > 0 && 20 * Math.log10(tp) + gainDb > ceiling) { gainDb = ceiling - 20 * Math.log10(tp); heldByCeiling = true; }
  if (gainDb) {
    const g = 10 ** (gainDb / 20);
    for (const x of data) for (let i = 0; i < x.length; i++) x[i] *= g;
    steps.push(`gain ${gainDb > 0 ? '+' : ''}${r2(gainDb)} dB${heldByCeiling ? ` (held by the ${ceiling} dBTP ceiling)` : ''}`);
  }
  out.data = data.map((x) => Float32Array.from(x));
  return { sound: out, steps, gainDb: r2(gainDb), heldByCeiling };
}

const brief = (m) => ({ lufs: m.lufs, truePeakDb: m.truePeakDb, samplePeakDb: m.samplePeakDb, seconds: m.seconds, leadMs: m.leadMs,
  trailMs: m.trailMs, dc: m.dc, ...(m.seam ? { seam: m.seam } : {}) });

/** `audio -- fix <file>`: { ok, file, out, target, ceiling, before, after, steps, verdict } or { ok: false, message }. */
export function fixFile(fileArg, { inPlace = false, loop: join = false, root = REPO_ROOT, env = process.env, category = null } = {}) {
  const abs = path.resolve(root, String(fileArg || ''));
  if (!fileArg || !fs.existsSync(abs)) return { ok: false, message: `No file at ${fileArg}.` };
  const rel = slash(path.relative(root, abs));
  const cfg = audioConfig(root);
  const r = readSound(abs, cfg, env);
  if (!r.ok) return { ok: false, message: `${rel}: ${r.why}` };
  const cat = categoryOf(rel, cfg, category);
  const loop = isLoop(rel, cfg);
  const stem = path.basename(rel, path.extname(rel));
  if (join && !loop) {
    const globs = JSON.stringify(cfg.loops);
    return { ok: false, message: `${rel} is not a loop by name (studio/audio.json "loops": ${globs}): --loop cross-fades a loop only.` };
  }
  if (inPlace && path.extname(abs).toLowerCase() !== '.wav') {
    return { ok: false, message: `--in-place replaces a WAV only; without it ${rel} is written as ${stem}.fixed.wav.` };
  }
  const before = measureSound(r.sound, { loop, silenceDb: cfg.silenceDb });
  const fx = fixSound(r.sound, { target: cat.lufs ?? null, ceiling: cat.truePeak, loop, crossfade: join, silenceDb: cfg.silenceDb });
  const outAbs = inPlace ? abs : path.join(path.dirname(abs), `${path.basename(abs, path.extname(abs))}.fixed.wav`);
  fs.writeFileSync(outAbs, writeWav(fx.sound, { bits: fx.sound.bits }));
  const written = readSound(outAbs, cfg, env);
  const after = measureSound(written.ok ? written.sound : fx.sound, { loop, silenceDb: cfg.silenceDb });
  const v = judge(rel, after, cfg, cat);
  return { ok: true, file: rel, out: slash(path.relative(root, outAbs)), category: cat.name, target: cat.lufs ?? null,
    ceiling: cat.truePeak,
    before: brief(before), after: brief(after), steps: fx.steps, gainDb: fx.gainDb, heldByCeiling: fx.heldByCeiling,
    verdict: v.verdict, fails: v.fails, warnings: v.warnings };
}

/** The text: before and after side by side, then the steps. */
export function fixText(r) {
  if (!r.ok) return r.message;
  const cell = (v) => String(v ?? '-').padStart(8);
  const row = (k, unit) => `  ${k.padEnd(11)} ${cell(r.before[k])} -> ${cell(r.after[k])} ${unit}`;
  const found = [...r.fails, ...r.warnings].map((x) => `; ${x.check}: ${x.why}`).join('');
  return [`[audio] fixed ${r.file} -> ${r.out} (${r.category}, target ${r.target ?? 'none'} LUFS, ceiling ${r.ceiling} dBTP)`,
    row('lufs', 'LUFS'), row('truePeakDb', 'dBTP'), row('seconds', 's'), row('leadMs', 'ms'), row('trailMs', 'ms'), row('dc', ''),
    `  steps: ${r.steps.join('; ')}`, `  verdict after: ${r.verdict}${found}`].join('\n');
}
