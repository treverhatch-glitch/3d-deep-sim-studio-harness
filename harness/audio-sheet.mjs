/**
 * harness/audio-sheet.mjs — the second look: `npm run audio -- sheet <file|folder>` draws one contact sheet PNG
 * (harness/png.mjs) with a row per file: the waveform, a spectrogram, and the gate's numbers as bars (green within
 * the limit, amber a warning, red a failure); red marks at clipped samples and at a loop's seam when it clicks. It
 * writes a review request per file the way the asset review does (.studio/asset-reviews/audio-<name>.md and .json);
 * a person or a reviewer answers with npm run asset -- review audio-<name> --pass|--fail "why" --by <name>.
 * Nothing is approved by code.
 */
import fs from 'node:fs';
import path from 'node:path';
import { REPO_ROOT } from './event.mjs';
import { writeJson } from './fsafe.mjs';
import { slashRel as slash, sha256File } from './helpers.mjs';
import { encodePng } from './png.mjs';
import { audioConfig, categoryOf, checkFile } from './audio-gate.mjs';
import { REVIEWS_DIR_REL } from './asset-review.mjs';

const SHEETS_REL = '.studio/audio-sheets';
const W = 1000; const ROW = 140; const WAVE = { x: 10, w: 480 }; const SPEC = { x: 500, w: 300 }; const BARS = { x: 810, w: 180 };
const RED = [230, 30, 30]; const AMBER = [230, 160, 30]; const GREEN = [40, 170, 80];
const INK = [40, 60, 90]; const GRID = [215, 215, 215];

function canvas(h) {
  const rgba = Buffer.alloc(W * h * 4, 255);
  const put = (x, y, [r, g, b]) => {
    if (x < 0 || y < 0 || x >= W || y >= h) return;
    const p = (y * W + x) * 4;
    rgba[p] = r; rgba[p + 1] = g; rgba[p + 2] = b; rgba[p + 3] = 255;
  };
  const rect = (x, y, w, hh, c) => { for (let j = y; j < y + hh; j++) for (let i = x; i < x + w; i++) put(i, j, c); };
  return { rgba, put, rect, h };
}

/** Radix-2 FFT magnitude (dB) of one 256-sample Hann frame. */
function spectrum(x, at) {
  const N = 256; const re = new Float64Array(N); const im = new Float64Array(N);
  for (let i = 0; i < N; i++) re[i] = (x[at + i] || 0) * (0.5 - 0.5 * Math.cos((2 * Math.PI * i) / (N - 1)));
  for (let i = 1, j = 0; i < N; i++) {
    let b = N >> 1;
    for (; j & b; b >>= 1) j ^= b;
    j ^= b;
    if (i < j) { [re[i], re[j]] = [re[j], re[i]]; [im[i], im[j]] = [im[j], im[i]]; }
  }
  for (let len = 2; len <= N; len <<= 1) {
    const a = (-2 * Math.PI) / len;
    for (let i = 0; i < N; i += len) {
      for (let k = 0; k < len / 2; k++) {
        const wr = Math.cos(a * k); const wi = Math.sin(a * k); const u = i + k; const v = u + len / 2;
        const tr = re[v] * wr - im[v] * wi; const ti = re[v] * wi + im[v] * wr;
        re[v] = re[u] - tr; im[v] = im[u] - ti; re[u] += tr; im[u] += ti;
      }
    }
  }
  return Array.from({ length: N / 2 }, (_, k) => 20 * Math.log10(Math.hypot(re[k], im[k]) / 64 + 1e-9));
}

/** One file's row at y0; returns the red marks drawn: [{ kind, x }]. */
function drawRow(c, y0, f) {
  const marks = [];
  const x = f.sound.data[0]; const n = x.length; const mid = y0 + ROW / 2; const half = ROW / 2 - 8;
  c.rect(WAVE.x, mid, WAVE.w, 1, GRID);
  for (let i = 0; i < WAVE.w; i++) {
    let lo = 0; let hi = 0;
    const to = Math.floor(((i + 1) * n) / WAVE.w);
    for (let s = Math.floor((i * n) / WAVE.w); s < to; s++) { lo = Math.min(lo, x[s]); hi = Math.max(hi, x[s]); }
    c.rect(WAVE.x + i, Math.round(mid - hi * half), 1, Math.max(1, Math.round((hi - lo) * half)), INK);
  }
  for (const t of f.numbers.clipAt || []) {
    const px = WAVE.x + Math.min(WAVE.w - 1, Math.round((t * f.numbers.sampleRate * WAVE.w) / n));
    c.rect(px, y0 + 4, 2, ROW - 8, RED);
    marks.push({ kind: 'clip', x: px });
  }
  if (f.fails.some((e) => e.check === 'seam')) {
    c.rect(WAVE.x, y0 + 4, 3, ROW - 8, RED); c.rect(WAVE.x + WAVE.w - 3, y0 + 4, 3, ROW - 8, RED);
    marks.push({ kind: 'seam', x: WAVE.x + WAVE.w - 2 });
  }
  const hop = Math.max(1, Math.floor(Math.max(0, n - 256) / SPEC.w));
  for (let i = 0; i < SPEC.w; i++) {
    const mags = spectrum(x, Math.min(i * hop, Math.max(0, n - 256)));
    for (let j = 0; j < ROW - 8; j++) {
      const v = Math.max(0, Math.min(1, (mags[Math.floor(((ROW - 9 - j) * 128) / (ROW - 8))] + 100) / 100));
      c.put(SPEC.x + i, y0 + 4 + j, [Math.round(255 * v), Math.round(200 * v * v), Math.round(120 * (1 - v) + 40)]);
    }
  }
  const state = (check) => (f.fails.some((e) => e.check === check) ? RED : f.warnings.some((e) => e.check === check) ? AMBER : GREEN);
  const m = f.numbers;
  const bars = [
    ['loudness', m.lufs === null ? 0 : Math.max(0, Math.min(1, (m.lufs + 60) / 60))],
    ['peak', m.truePeakDb === null ? 0 : Math.max(0, Math.min(1, (m.truePeakDb + 60) / 60))],
    ['clipped', m.clipRuns ? 1 : 0.05], ['silence', Math.min(1, (m.leadMs + m.trailMs) / 2000)],
    ['dc', Math.min(1, Math.abs(m.dc) * 10)], ['mono', m.correlation === null ? 0.05 : (1 - m.correlation) / 2],
    ['seam', m.seam ? Math.min(1, m.seam.ratio / 20) : 0.05],
  ];
  bars.forEach(([check, v], k) => {
    const y = y0 + 8 + k * 18;
    c.rect(BARS.x, y, BARS.w, 12, GRID);
    c.rect(BARS.x, y, Math.max(2, Math.round(v * BARS.w)), 12, state(check));
  });
  c.rect(0, y0 + ROW - 1, W, 1, GRID);
  return marks;
}

const slugOf = (rel) => `audio-${slash(rel).replace(/\.[^.]+$/, '').replace(/^assets\//, '').replace(/[^A-Za-z0-9._-]+/g, '-')}`;

/** The review request: the sheet, the numbers, the questions, the command that answers. */
function requestText(f, asset, sheetRel) {
  const m = f.numbers;
  return [`# Sound review: ${asset}`, '', `File: ${f.file} (${f.category}${f.loop ? ', loop' : ''})`,
    `Contact sheet: ${sheetRel} (open it and look)`, '', '## What the gate measured', '',
    `- ${m.lufs === null ? 'no loudness' : `${m.lufs} LUFS`}, true peak ${m.truePeakDb} dBTP, sample peak ${m.samplePeakDb} dBFS`,
    `- ${m.seconds} s, ${m.sampleRate} Hz, ${m.channels} channel(s); silence ${m.leadMs} ms before, ${m.trailMs} ms after`,
    `- DC ${m.dc}; stereo correlation ${m.correlation ?? 'n/a'}`,
    ...(m.seam ? [`- loop seam: step ${m.seam.ratio}x the usual, ends ${m.seam.levelDiffDb} dB apart`] : []),
    ...f.fails.map((x) => `- FAIL ${x.check}: ${x.why}`), ...f.warnings.map((x) => `- WARNING ${x.check}: ${x.why}`), '',
    '## Answer these (listen to it)', '', '1. Does it sound like what the brief asked for?',
    '2. Clicks, pops, hum or noise the numbers miss?', '3. Next to the game\'s other sounds, is it the right level and length?',
    ...(f.loop ? ['4. Played on repeat, is the seam inaudible?'] : []), '', '## Record the answer', '',
    `npm run asset -- review ${asset} --pass --by <you>`,
    `npm run asset -- review ${asset} --fail "<what is wrong>" --by <you>`, ''].join('\n');
}

/** The sheet for files (paths relative to root) and a review request each: { sheet, review, reviews, marks, files }. */
export function sheetFor(root, files, { out = null, makers = [], env = process.env } = {}) {
  const cfg = audioConfig(root);
  const rows = files.map((rel) => checkFile(root, rel, cfg, { env, category: null })).filter((f) => f.sound);
  if (!rows.length) return { sheet: null, review: null, reviews: [], marks: [], files: [] };
  const c = canvas(rows.length * ROW);
  const marks = rows.flatMap((f, k) => drawRow(c, k * ROW, f).map((mk) => ({ ...mk, file: f.file, y: k * ROW })));
  const name = files.length === 1 ? slugOf(files[0]) : `${slugOf(path.posix.dirname(files[0]))}-${files.length}`;
  const sheetRel = slash(out || `${SHEETS_REL}/${name}.png`);
  fs.mkdirSync(path.dirname(path.join(root, sheetRel)), { recursive: true });
  fs.writeFileSync(path.join(root, sheetRel), encodePng({ width: W, height: c.h, rgba: c.rgba }));
  const reviews = rows.map((f) => {
    const asset = slugOf(f.file);
    const dir = path.join(root, REVIEWS_DIR_REL);
    fs.mkdirSync(dir, { recursive: true });
    const hashes = { [f.file]: sha256File(path.join(root, f.file)), [sheetRel]: sha256File(path.join(root, sheetRel)) };
    writeJson(path.join(dir, `${asset}.json`), { asset, model: f.file, kind: 'sound', task: null, reviewTask: null, role: 'sound-designer',
      makers, hashes, requestedAt: new Date().toISOString(), verdict: null, history: [] });
    fs.writeFileSync(path.join(dir, `${asset}.md`), requestText(f, asset, sheetRel));
    return `${REVIEWS_DIR_REL}/${asset}.md`;
  });
  const list = rows.map((f) => ({ file: f.file, verdict: f.verdict, category: categoryOf(f.file, cfg).name }));
  return { sheet: sheetRel, review: reviews[0], reviews, marks, files: list };
}
