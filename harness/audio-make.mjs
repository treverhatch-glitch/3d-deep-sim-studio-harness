/**
 * harness/audio-make.mjs — the maker: `npm run audio -- make <recipe>` from studio/audio/recipes/<name>.sfx.json
 *   { seed, sampleRate, seconds, category, out?, layers: [ { wave: sine|square|saw|triangle|noise,
 *     freq: { from, to, curve: exp|linear }, env: { attack, decay, sustain, release }, gain, start?,
 *     vibrato: { rate, depth }, filter: { type: low|high|band, from, to, q? } } ] }
 * Deterministic: noise from a seeded generator, no Math.random, no clock; the same recipe gives the same bytes.
 * Then the normaliser (harness/audio-fix.mjs), the gate, the sheet; the file goes in the asset ledger as the studio's
 * own work with the recipe's path and hash (the recipe is its provenance); --vault also keeps it in the vault.
 */
import fs from 'node:fs';
import path from 'node:path';
import { REPO_ROOT, emitEvent } from './event.mjs';
import { readJson } from './fsafe.mjs';
import { slashRel as slash, sha256File } from './helpers.mjs';
import { writeWav } from './audio-wav.mjs';
import { measureSound } from './audio-measure.mjs';
import { fixSound } from './audio-fix.mjs';
import { audioConfig, categoryOf, isLoop, judge } from './audio-gate.mjs';

const TAU = 2 * Math.PI;

/** mulberry32: a small seeded generator, uniform in [0, 1). */
function seeded(seed) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = Math.imul(a ^ (a >>> 15), a | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const sweep = (sp, t) => {
  const from = Number(sp?.from ?? sp ?? 440); const to = Number(sp?.to ?? from);
  if (from === to) return from;
  return sp?.curve === 'linear' || from <= 0 || to <= 0 ? from + (to - from) * t : from * (to / from) ** t;
};

/** ADSR in seconds (sustain is a level), over a layer of `len` samples. */
function envelope(env, i, len, sr) {
  const a = Number(env?.attack ?? 0.005) * sr; const d = Number(env?.decay ?? 0.05) * sr;
  const s = Number(env?.sustain ?? 0.6); const r = Number(env?.release ?? 0.05) * sr;
  const relAt = len - r;
  let v = i < a ? i / a : i < a + d ? 1 - (1 - s) * ((i - a) / d) : s;
  if (i >= relAt) v *= Math.max(0, (len - i) / r);
  return v;
}

const WAVES = {
  sine: (p) => Math.sin(TAU * p),
  square: (p) => (p % 1 < 0.5 ? 1 : -1),
  saw: (p) => 2 * (p % 1) - 1,
  triangle: (p) => 1 - 4 * Math.abs((p % 1) - 0.5),
};

/** A two-pole filter (RBJ cookbook) whose cutoff sweeps from -> to; coefficients renewed every 32 samples. */
function filterLayer(x, f, sr) {
  const q = Number(f.q ?? 0.707); let c = null;
  let x1 = 0; let x2 = 0; let y1 = 0; let y2 = 0;
  for (let i = 0; i < x.length; i++) {
    if (i % 32 === 0) {
      const fc = Math.min(sr * 0.45, Math.max(10, sweep(f, i / x.length)));
      const w = (TAU * fc) / sr; const al = Math.sin(w) / (2 * q); const cw = Math.cos(w); const a0 = 1 + al;
      const hi = [(1 + cw) / 2, -(1 + cw), (1 + cw) / 2]; const lo = [(1 - cw) / 2, 1 - cw, (1 - cw) / 2];
      const b = f.type === 'high' ? hi : f.type === 'band' ? [al, 0, -al] : lo;
      c = { b0: b[0] / a0, b1: b[1] / a0, b2: b[2] / a0, a1: (-2 * cw) / a0, a2: (1 - al) / a0 };
    }
    const v = x[i];
    const o = c.b0 * v + c.b1 * x1 + c.b2 * x2 - c.a1 * y1 - c.a2 * y2;
    x2 = x1; x1 = v; y2 = y1; y1 = o; x[i] = o;
  }
}

/** One layer's samples, placed from `start` seconds. */
function layerOf(L, k, { sr, n, seed }) {
  const start = Math.round(Number(L.start || 0) * sr);
  const len = Math.max(1, Math.min(n - start, Math.round(Number(L.seconds || n / sr) * sr)));
  const x = new Float64Array(n);
  const rnd = seeded((Number(seed) || 0) * 7919 + k * 104729 + 1);
  const wave = WAVES[L.wave] || null;
  let phase = 0;
  for (let i = 0; i < len; i++) {
    const t = i / len;
    let f = sweep(L.freq, t);
    if (L.vibrato) f *= 1 + Number(L.vibrato.depth || 0) * Math.sin((TAU * Number(L.vibrato.rate || 0) * i) / sr);
    const v = wave ? wave(phase) : rnd() * 2 - 1;
    phase = (phase + f / sr) % 1;
    x[start + i] = v * envelope(L.env, i, len, sr) * Number(L.gain ?? 1);
  }
  if (L.filter) filterLayer(x, L.filter, sr);
  return x;
}

/** A recipe to a mono sound (before the normaliser). Throws with the recipe's fault in words. */
function renderRecipe(recipe) {
  const sr = Number(recipe.sampleRate || 48000);
  const n = Math.round(sr * Number(recipe.seconds || 0));
  if (!n || n > sr * 600) throw new Error('"seconds" must be over 0 and at most 600');
  if (!Array.isArray(recipe.layers) || !recipe.layers.length) throw new Error('a recipe needs "layers": [ { "wave": … } ]');
  const bad = recipe.layers.find((L) => L.wave !== 'noise' && !WAVES[L.wave]);
  if (bad) throw new Error(`unknown wave "${bad.wave}" (sine, square, saw, triangle or noise)`);
  const mix = new Float64Array(n);
  recipe.layers.forEach((L, k) => { const x = layerOf(L, k, { sr, n, seed: recipe.seed }); for (let i = 0; i < n; i++) mix[i] += x[i]; });
  return { sampleRate: sr, channels: 1, bits: 16, float: false, fullScale: 1, frames: n, data: [Float32Array.from(mix)] };
}

/** Record the made file in the asset ledger: the studio's own work, the recipe its source (path and sha256). */
async function ledgerRow(root, rel, recipeRel, by) {
  const { readManifest, writeManifest, entryFor } = await import('./assets.mjs');
  const m = readManifest();
  const existing = m.assets.find((a) => a.file === rel);
  const id = existing?.id || `A-${String(m.assets.reduce((x, a) => Math.max(x, Number(a.id.slice(2)) || 0), 0) + 1).padStart(3, '0')}`;
  const recipe = { file: recipeRel, sha256: sha256File(path.join(root, recipeRel)) };
  const licence = 'own work (made in this studio from a written recipe)';
  const how = 'npm run audio -- make';
  const row = entryFor(rel, { id, owner: 'this studio', licence, origin: recipeRel, by, madeBy: how, kind: 'sound', pack: 'audio' });
  const entry = { ...row, recipe };
  entry.statement = `Made in this studio by ${how} from ${recipeRel} (sha256 ${recipe.sha256.slice(0, 12)}); recorded by ${by}.`;
  m.assets = existing ? m.assets.map((a) => (a.file === rel ? entry : a)) : [...m.assets, entry];
  writeManifest(m);
  emitEvent({ type: 'asset.added', agent: by, msg: `${id} ${rel} made from ${recipeRel} (own work)` });
  return entry;
}

/** `audio -- make <recipe>`: render, normalise, write, gate, sheet, ledger (and --vault). { ok, out, gate, sheet, ledger } */
export async function makeSound(recipeArg, { root = REPO_ROOT, out = null, by = 'audio-maker', vault = false } = {}) {
  const abs = path.resolve(root, String(recipeArg || ''));
  const recipe = readJson(abs);
  if (!recipe) return { ok: false, message: `No recipe at ${recipeArg} (studio/audio/recipes/<name>.sfx.json).` };
  const recipeRel = slash(path.relative(root, abs));
  const name = path.basename(abs).replace(/\.sfx\.json$|\.json$/i, '');
  const cfg = audioConfig(root);
  const rel = slash(path.relative(root, path.resolve(root, out || recipe.out || `assets/audio/${recipe.category || 'sfx'}/${name}.wav`)));
  if (rel.startsWith('../') || path.isAbsolute(rel)) {
    return { ok: false, message: `--out ${out || recipe.out} is outside the repo: the ledger records repo files.` };
  }
  const cat = categoryOf(rel, cfg, recipe.category || null);
  let raw;
  try { raw = renderRecipe(recipe); } catch (err) { return { ok: false, message: `${recipeRel}: ${err.message}` }; }
  const loop = isLoop(rel, cfg);
  const fx = fixSound(raw, { target: cat.lufs ?? null, ceiling: cat.truePeak, loop, crossfade: loop, silenceDb: cfg.silenceDb });
  const outAbs = path.join(root, rel);
  fs.mkdirSync(path.dirname(outAbs), { recursive: true });
  fs.writeFileSync(outAbs, writeWav(fx.sound, { bits: 16 }));
  const { readWav } = await import('./audio-wav.mjs');
  const numbers = measureSound(readWav(fs.readFileSync(outAbs)), { loop, silenceDb: cfg.silenceDb });
  const gate = { ...judge(rel, numbers, cfg, cat), numbers };
  const { sheetFor } = await import('./audio-sheet.mjs');
  const sh = sheetFor(root, [rel], { makers: [by] });
  const ledger = await ledgerRow(root, rel, recipeRel, by);
  let kept = null;
  if (vault) {
    const { addToVault } = await import('./vault.mjs');
    kept = await addToVault({ file: rel, name, tags: ['sound', cat.name], by, root });
  }
  return { ok: gate.verdict !== 'fail', out: rel, recipe: recipeRel, category: cat.name, steps: fx.steps, gate, sheet: sh.sheet,
    review: sh.review, ledger: ledger.id, vault: kept ? (kept.ok ? kept.entry.id : kept.message) : null };
}
