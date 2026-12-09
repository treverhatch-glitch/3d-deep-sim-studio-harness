/**
 * harness/playthrough-film.mjs — what people watch again: a finding's bundle (bundle.json, the states before and after
 * with their difference, the shots of the steps around it, filmstrip-2x2.png, som-debug.png, the newest save before it),
 * `watch` (a 2x2 sheet from a burst, or from the step shots), `mark` (numbered boxes from the entities' screenRect on a
 * copy of the shot, drawn here with harness/png.mjs: no second render in the game) and `judge` (a clip from the step
 * shots with ffmpeg when present; the frames go to the harness's own model route, review-ask.mjs askTool).
 */
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { decodePng, encodePng } from './png.mjs';
import { writeJson } from './fsafe.mjs';
import { onPath } from './helpers.mjs';
import * as R from './playthrough-record.mjs';

const loadPng = (f) => { try { return decodePng(fs.readFileSync(f)); } catch { return null; } };

/** Every leaf path that differs between two JSON values: [{ path, before, after }]. */
export function flatDiff(a, b, at = '', out = []) {
  const obj = (v) => v !== null && typeof v === 'object';
  if (obj(a) && obj(b)) {
    for (const k of [...new Set([...Object.keys(a), ...Object.keys(b)])]) flatDiff(a[k], b[k], at ? `${at}.${k}` : k, out);
  } else if (JSON.stringify(a) !== JSON.stringify(b)) out.push({ path: at, before: a ?? null, after: b ?? null });
  return out;
}

const DIGITS = ['111101101101111', '010110010010111', '111001111100111', '111001111001111', '101101111001001', '111100111001111',
  '111100111101111', '111001001001001', '111101111101111', '111101111001111'];
/** The digits of a whole number as 3x5 pixels from (x, y), each lit pixel given to put(x, y). */
function digits(n, x, y, put) {
  String(n).split('').forEach((d, j) => { const g = DIGITS[Number(d)] || ''; for (let i = 0; i < 15;
    i++) if (g[i] === '1') put(x + j * 4 + (i % 3), y + Math.floor(i / 3)); });
}

/** Four pictures on one 2x2 sheet (each scaled to the first one's size, a missing one left dark); labels[k]: a number in its corner. */
export function sheet2x2(files, outFile, labels = []) {
  const imgs = files.map(loadPng);
  const first = imgs.find(Boolean);
  if (!first) return null;
  const w = first.width; const h = first.height; const gap = 2;
  const W = w * 2 + gap; const H = h * 2 + gap;
  const rgba = new Uint8Array(W * H * 4).fill(0);
  for (let i = 3; i < rgba.length; i += 4) rgba[i] = 255;
  imgs.slice(0, 4).forEach((img, k) => {
    if (!img) return;
    const ox = (k % 2) * (w + gap); const oy = Math.floor(k / 2) * (h + gap);
    for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
      const sx = Math.floor((x * img.width) / w); const sy = Math.floor((y * img.height) / h);
      const s = (sy * img.width + sx) * 4; const d = ((oy + y) * W + ox + x) * 4;
      for (let c = 0; c < 4; c++) rgba[d + c] = img.rgba[s + c];
    }
    if (!Number.isFinite(labels[k])) return;
    const put = (x, y, v) => { const i = (y * W + x) * 4; if (x >= 0 && y >= 0 && x < W && y < H) rgba.fill(v, i, i + 3); };
    for (let y = 0; y < 7; y++) for (let x = 0; x < String(labels[k]).length * 4 + 3; x++) put(ox + 1 + x, oy + 1 + y, 0);
    digits(labels[k], ox + 3, oy + 2, (x, y) => put(x, y, 255));
  });
  fs.mkdirSync(path.dirname(outFile), { recursive: true });
  fs.writeFileSync(outFile, encodePng({ width: W, height: H, rgba }));
  return outFile;
}

/** Numbered boxes from screenRect on a copy of a shot: som-debug.png. [{ n, id }] or null. */
export function markShot(shot, dump, outFile) {
  const img = loadPng(shot);
  if (!img || !Array.isArray(dump?.entities)) return null;
  const { width: w, height: h } = img; const px = Uint8Array.from(img.rgba);
  const put = (x, y) => { if (x < 0 || y < 0 || x >= w
    || y >= h) return; const i = (y * w + x) * 4; px[i] = 0; px[i + 1] = 255; px[i + 2] = 0; px[i + 3] = 255; };
  const legend = [];
  dump.entities.filter((e) => Array.isArray(e.screenRect)).forEach((e, k) => {
    const [x0, y0, bw, bh] = e.screenRect.map(Math.round);
    for (let x = x0 - 1; x <= x0 + bw; x++) { put(x, y0 - 1); put(x, y0 + bh); }
    for (let y = y0 - 1; y <= y0 + bh; y++) { put(x0 - 1, y); put(x0 + bw, y); }
    digits(k + 1, x0, y0 - 7, put);
    legend.push({ n: k + 1, id: e.id });
  });
  fs.mkdirSync(path.dirname(outFile), { recursive: true });
  fs.writeFileSync(outFile, encodePng({ width: w, height: h, rgba: px }));
  return legend;
}

const shotOf = (id, n) => { const f = R.shotFile(id, n); return fs.existsSync(f) ? f : null; };

/** Write (or refresh) one finding's bundle. Returns the bundle folder. */
export function bundle(m, f, { control = null } = {}) {
  const dir = R.findingDir(m.id, f.fid);
  const steps = R.readSteps(m.id);
  const n = Number(f.step) || steps.length;
  const before = R.readDump(m.id, n - 1); const after = R.readDump(m.id, n);
  if (before || after) {
    writeJson(path.join(dir, 'state-before.json'), before);
    writeJson(path.join(dir, 'state-after.json'), { state: after, diff: before && after ? flatDiff(before, after) : [] });
  }
  const shots = [];
  for (let k = n - 2; k <= n + 2; k++) { const s = shotOf(m.id, k); if (s) { fs.mkdirSync(path.join(dir, 'shots'), { recursive: true });
    fs.copyFileSync(s, path.join(dir, 'shots', `${k}.png`)); shots.push(`shots/${k}.png`); } }
  const strip = [n - 1, n, n + 1, n + 2].map((k) => shotOf(m.id, k) || shotOf(m.id, n));
  const film = sheet2x2(strip, path.join(dir, 'filmstrip-2x2.png')) ? 'filmstrip-2x2.png' : null;
  const marked = f.kind === 'physics' && shotOf(m.id, n)
    && after ? markShot(shotOf(m.id, n), after, path.join(dir, 'som-debug.png')) : null;
  if (shots.length) makeClip(shots.map((s) => path.join(dir, s)), path.join(dir, 'clip.mp4'));
  const save = [...(m.saves || [])].filter((s) => s.step < n).pop();
  if (save) fs.copyFileSync(path.join(R.runDir(m.id), save.file), path.join(dir, `repro-save${path.extname(save.file)}`));
  const doc = { finding: f, persona: m.persona, severity: f.sev, seed: m.seed, build: m.build, start: m.start, step: n, tick: f.tick,
    clock: f.clock,
    inputs: steps.filter((s) => s.n <= n).map((s) => ({ n: s.n, cmd: s.cmd, args: s.args, by: s.by })),
      control: control ?? f.control ?? null,
    files: { shots, filmstrip: film, somDebug: marked ? 'som-debug.png' : null,
      reproSave: save ? `repro-save${path.extname(save.file)}` : null, clip: fs.existsSync(path.join(dir,
        'clip.mp4')) ? 'clip.mp4' : null } };
  writeJson(path.join(dir, 'bundle.json'), doc);
  return dir;
}

/** `watch <id> [--finding f]`: the 2x2 sheet around a stamp (or the run's last steps). { file, paths } or { error }. */
export function watch(id, { finding = null, burst = null } = {}) {
  const m = R.readManifest(id);
  if (!m) return { error: `No playthrough ${id}.` };
  const f = finding ? R.readFindings(id).find((x) => x.fid === finding) : null;
  if (finding && !f) return { error: `No finding ${finding} in ${id}.` };
  const last = R.readSteps(id).length;
  const n = f ? Number(f.step) : last;
  const b = burst ? R.readSteps(id).filter((s) => s.burst?.length && s.n <= Math.max(n, 1) + 2).pop() : null;
  if (burst && !b) return { error: `No burst near step ${n}: do <id> burst first (the bridge must list it).` };
  const files = b ? b.burst.slice(0, 4).map((f) => path.join(R.runDir(id), f)) : [n - 1, n, n + 1, n + 2].map((k) => shotOf(id, k)
    || shotOf(id, Math.min(n, last)));
  const ticks = b?.burstTicks?.slice(0, 4) || [];
  const out = path.join(R.runDir(id), 'watch', `${f ? f.fid : `step-${n}`}-2x2.png`);
  if (!sheet2x2(files, out, ticks)) return { error: 'No shots to show.' };
  if (ticks.length) writeJson(out.replace(/\.png$/, '.json'), { step: b.n, ticks });
  return { file: out, paths: files.filter(Boolean), ticks };
}

/** The step a judge's remark at `sec` seconds of the clip points to (the clip shows each step's shot for 1/fps s). */
export const remarkStep = (sec, steps, fps = 2) => steps[Math.max(0, Math.min(steps.length - 1, Math.round(Number(sec) * fps)))] || null;

/** A clip of the step shots (ffmpeg, when installed): the path or null. */
export function makeClip(files, outFile, fps = 2) {
  if (!files.length || !onPath('ffmpeg')) return null;
  const list = `${outFile}.txt`;
  const esc = (f) => path.resolve(f).split(path.sep).join('/').replace(/'/g, "'\\''");
  fs.writeFileSync(list, [...files, files.at(-1)].map((f) => `file '${esc(f)}'\nduration ${1 / fps}`).join('\n'));
  const r = spawnSync('ffmpeg', ['-y', '-f', 'concat', '-safe', '0', '-i', list, '-vf', 'pad=ceil(iw/2)*2:ceil(ih/2)*2', '-pix_fmt',
    'yuv420p', outFile],
    { encoding: 'utf8', windowsHide: true });
  try { fs.rmSync(list, { force: true }); } catch { /* a leftover list */ }
  return r.status === 0 && fs.existsSync(outFile) ? outFile : null;
}
