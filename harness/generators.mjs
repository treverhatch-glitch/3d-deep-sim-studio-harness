/**
 * harness/generators.mjs — one table of providers that turn a prompt into a raw file (mesh, sprite, sheet, texture,
 * sound, music). generate() -> { ok: true, bytes | files: [{ name, bytes }], ext, generated } | { ok: false, why }.
 * The free providers (blockout, swatch, synth) are the default and are deterministic from sha256(prompt + name), the
 * size asked for and the style DNA. The paid ones (harness/generators-paid.mjs) run only when named and configured.
 * Every prompt a provider is given carries the style DNA's brief for its kind when the studio has a DNA.
 */
import crypto from 'node:crypto';
import { blockoutMeshes, writeGlb, SHAPES } from './glb-write.mjs';
import { encodePng } from './png.mjs';
import { writeWav } from './audio-wav.mjs';
import { fixSound } from './audio-fix.mjs';
import { audioConfig } from './audio-gate.mjs';
import { briefFor, readStyleDna } from './style-dna.mjs';
import { PAID } from './generators-paid.mjs';

const OWN = 'own work (made in this studio)';
const BRIEF_OF = { mesh: 'mesh', sprite: 'sprite', sheet: 'sprite', texture: 'texture', sound: 'audio', music: 'audio' };
const FREE = { mesh: 'blockout', sprite: 'swatch', sheet: 'swatch', texture: 'swatch', sound: 'synth', music: 'synth' };
const GREYS = ['#8c8c8c', '#b4b4b4', '#5f5f5f', '#d6d6d6'];
const clamp = (v, lo, hi, or) => Math.max(lo, Math.min(hi, Number(v) > 0 ? Number(v) : or));
const rgbOf = (hex) => [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16));
const linear = (v) => { const c = v / 255; return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4; };

/** A generator of numbers in [0, 1) from sha256(prompt + name). */
function seedOf(prompt, name) {
  const digest = crypto.createHash('sha256').update(`${prompt}${name}`).digest();
  const seed = digest.readUInt32LE(0);
  let a = seed;
  const next = () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = Math.imul(a ^ (a >>> 15), a | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
  return { seed, next };
}

/** The palette as hex colours, turned by the seed; greys without a DNA palette (or with one colour in it). */
function coloursOf(dna, rnd) {
  const own = (dna?.palette || []).map((p) => p.hex);
  const list = own.length ? [...own, ...GREYS].slice(0, Math.max(own.length, 3)) : GREYS;
  const from = Math.floor(rnd.next() * (own.length || list.length));
  return list.map((_, i) => list[(from + i) % list.length]);
}

function meshShape(prompt, rnd) {
  if (/\b(barrel|cylinder|pillar|column|pole|pipe|can|drum|trunk|post)s?\b/i.test(prompt)) return 'cylinder';
  if (/\b(tower|stack|tiers?|podium|chimney|monument)s?\b/i.test(prompt)) return 'stack';
  if (/\b(box|crate|cube|block|wall|chest|brick)(es|s)?\b/i.test(prompt)) return 'box';
  return SHAPES[Math.floor(rnd.next() * SHAPES.length)];
}

function blockout({ name, prompt, size, dna }) {
  const sides = ['width', 'height', 'length'];
  if (!sides.every((s) => Number(size?.[s]) >= 0.01 && Number(size[s]) <= 1000)) {
    return { ok: false, why: 'blockout needs size { width, height, length } in metres, each from 0.01 to 1000' };
  }
  const rnd = seedOf(prompt, name);
  const shape = meshShape(prompt, rnd);
  const token = dna?.palette?.length ? dna.palette[Math.floor(rnd.next() * dna.palette.length)] : null;
  const row = token ? (dna.materials || []).find((m) => m.palette === token.token) : null;
  const material = { name: row?.id || token?.token || 'neutral', color: (token ? rgbOf(token.hex) : [128, 128, 128]).map(linear),
    metallic: row?.metallic ?? 0, roughness: 1 - (row?.smoothness ?? 0.15) };
  const metres = Object.fromEntries(sides.map((s) => [s, Number(size[s])]));
  const bytes = writeGlb({ meshes: blockoutMeshes(name, shape, metres), material });
  return { ok: true, bytes, ext: '.glb', model: `blockout-${shape}`, terms: OWN, seed: rnd.seed };
}

/** A picture painted pixel by pixel: paint(x, y) -> [r, g, b] or null (see-through). */
function picture(width, height, paint) {
  const rgba = new Uint8Array(width * height * 4);
  for (let y = 0; y < height; y += 1) {
    for (let x = 0; x < width; x += 1) {
      const c = paint(x, y);
      if (c) rgba.set([c[0], c[1], c[2], 255], (y * width + x) * 4);
    }
  }
  return encodePng({ width, height, rgba });
}

const shade = (c, f) => c.map((v) => Math.max(0, Math.min(255, Math.round(v * f))));
const inEllipse = (x, y, cx, cy, rx, ry) => ((x - cx) / rx) ** 2 + ((y - cy) / ry) ** 2 <= 1;

/** A small figure: legs, a body and a head with eyes; phase (0..1 of a walk) moves the legs and lifts the body. */
function figure(width, height, look, phase = null) {
  const swing = phase === null ? 0 : Math.sin(phase * Math.PI * 2);
  const bob = phase === null ? 0 : Math.abs(Math.cos(phase * Math.PI * 2)) * 0.04;
  const [body, head, limb] = look.colours;
  return picture(width, height, (px, py) => {
    const x = (px + 0.5) / width;
    const y = (py + 0.5) / height + bob;
    const lit = x + (py + 0.5) / height < 0.95 ? 1.12 : 0.88;
    for (const side of [-1, 1]) if (inEllipse(x, y, 0.5 + side * (0.09 + look.wide * 0.3), 0.3, 0.03, 0.035)) return shade(limb, 0.45);
    if (inEllipse(x, y, 0.5, 0.31, look.head, look.head)) return shade(head, lit);
    if (inEllipse(x, y, 0.5, 0.6, look.wide, 0.19)) return shade(body, lit);
    for (const side of [-1, 1]) {
      if (inEllipse(x, y, 0.5 + side * (0.1 + 0.09 * swing), 0.82 - 0.04 * Math.max(0, side * swing), 0.06, 0.11)) {
        return shade(limb, side < 0 ? 0.8 : 1);
      }
    }
    return null;
  });
}

/** Flat tiles whose pattern repeats exactly over the picture: bricks, checks or blotches. */
function tiling(width, height, prompt, rnd, colours) {
  const cells = 4;
  const named = [/brick|wall|plank|roof/i, /check|tile|floor/i].findIndex((re) => re.test(prompt));
  const style = named >= 0 ? named : Math.floor(rnd.next() * 3);
  const tone = Array.from({ length: cells * cells }, () => 0.86 + rnd.next() * 0.24);
  const wrap = (v) => ((v % cells) + cells) % cells;
  const [base, second, gap] = colours;
  return picture(width, height, (px, py) => {
    const u = (px / width) * cells;
    const v = (py / height) * cells;
    if (style === 0) {
      const row = Math.floor(v);
      const along = u + (row % 2) * 0.5;
      if (v - row < 0.08 || along - Math.floor(along) < 0.06) return gap;
      return shade(base, tone[wrap(row) * cells + wrap(Math.floor(along))]);
    }
    const cell = wrap(Math.floor(v)) * cells + wrap(Math.floor(u));
    if (style === 1) return shade((Math.floor(u) + Math.floor(v)) % 2 ? second : base, tone[cell]);
    const smooth = (t) => t * t * (3 - 2 * t);
    const [ix, iy] = [Math.floor(u), Math.floor(v)];
    const [fx, fy] = [smooth(u - ix), smooth(v - iy)];
    const at = (x, y) => tone[wrap(y) * cells + wrap(x)];
    const top = at(ix, iy) + (at(ix + 1, iy) - at(ix, iy)) * fx;
    const low = at(ix, iy + 1) + (at(ix + 1, iy + 1) - at(ix, iy + 1)) * fx;
    const n = top + (low - top) * fy;
    return n > 1 ? second : shade(base, n > 0.94 ? 1 : 0.9);
  });
}

function swatch({ kind, name, prompt, size, frames, dna }) {
  const rnd = seedOf(prompt, name);
  // A size with a length is the metres of a thing, not a picture's pixels.
  const pixels = size?.length === undefined ? size : undefined;
  const side = (v) => Math.round(clamp(v, 16, 1024, 128));
  const width = side(pixels?.width ?? pixels);
  const height = side(pixels?.height ?? pixels);
  const colours = coloursOf(dna, rnd).map(rgbOf);
  const done = { ok: true, ext: '.png', model: 'swatch', terms: OWN, seed: rnd.seed };
  if (kind === 'texture') return { ...done, bytes: tiling(width, height, prompt, rnd, colours) };
  const look = { colours, wide: 0.15 + rnd.next() * 0.09, head: 0.13 + rnd.next() * 0.05 };
  if (kind === 'sprite') return { ...done, bytes: figure(width, height, look) };
  const count = Math.round(clamp(frames, 1, 32, 4));
  return { ...done, files: Array.from({ length: count }, (_, i) => (
    { name: `walk_${i + 1}.png`, bytes: figure(width, height, look, i / count) })) };
}

const RATE = 48000;
const TAU = Math.PI * 2;

/** One short effect: a swept tone with a second partial, a quick attack and a decay. */
function effect(seconds, rnd) {
  const n = Math.round(RATE * seconds);
  const from = 220 + rnd.next() * 660;
  const to = from * (0.5 + rnd.next() * 1.5);
  const colour = 0.15 + rnd.next() * 0.3;
  const x = new Float32Array(n);
  let phase = 0;
  for (let i = 0; i < n; i += 1) {
    const t = i / n;
    phase += (from * (to / from) ** t) / RATE;
    const env = Math.min(1, i / (RATE * 0.004), (n - 1 - i) / (RATE * 0.01)) * Math.exp(-3 * t);
    x[i] = 0.5 * env * (Math.sin(TAU * phase) + colour * Math.sin(TAU * 2 * phase));
  }
  return x;
}

/** A loop: a held chord with a whole number of cycles in the file, and notes that start and end at nothing. */
function tune(seconds, rnd, dna) {
  const n = Math.round(RATE * seconds);
  const bpm = dna?.music?.bpm ? (dna.music.bpm[0] + dna.music.bpm[1]) / 2 : 96;
  const root = 110 * 2 ** (Math.floor(rnd.next() * 12) / 12);
  const chord = [0, 7, 12].map((s) => Math.round(root * 2 ** (s / 12) * (n / RATE)) / (n / RATE));
  const scale = [0, 2, 4, 7, 9, 12];
  const count = Math.max(4, Math.round((seconds * bpm) / 60));
  const notes = Array.from({ length: count }, () => root * 2 * 2 ** (scale[Math.floor(rnd.next() * scale.length)] / 12));
  const x = new Float32Array(n);
  for (let k = 0; k < count; k += 1) {
    const [a, b] = [Math.floor((k * n) / count), Math.floor(((k + 1) * n) / count)];
    const edge = Math.min(RATE * 0.04, (b - a) / 2);
    for (let i = a; i < b; i += 1) {
      const env = 0.5 - 0.5 * Math.cos(Math.PI * Math.min(1, (i - a) / edge, (b - 1 - i) / edge));
      const pad = chord.reduce((s, f) => s + Math.sin((TAU * f * i) / RATE), 0);
      x[i] = 0.12 * pad + 0.25 * env * Math.sin((TAU * notes[k] * (i - a)) / RATE);
    }
  }
  return x;
}

function synth({ root, kind, name, prompt, seconds, dna }) {
  const rnd = seedOf(prompt, name);
  const loop = kind === 'music';
  const cat = audioConfig(root).categories[loop ? 'music' : 'sfx'];
  const x = loop ? tune(clamp(seconds, 5, 120, 8), rnd, dna) : effect(clamp(seconds, 0.1, 20, 0.6), rnd);
  const raw = { sampleRate: RATE, channels: 1, bits: 16, float: false, fullScale: 1, frames: x.length, data: [x] };
  const { sound } = fixSound(raw, { target: cat.lufs ?? null, ceiling: cat.truePeak, loop });
  return { ok: true, bytes: writeWav(sound, { bits: 16 }), ext: '.wav', model: 'synth', terms: OWN, seed: rnd.seed };
}

export const GENERATORS = {
  blockout: { kinds: ['mesh'], paid: false, about: 'a bevelled box, cylinder or stack of the size asked for, with LODs and a collider',
    make: blockout },
  swatch: { kinds: ['sprite', 'sheet', 'texture'], paid: false, about: 'flat shapes and tiling patterns in the palette',
    make: swatch },
  synth: { kinds: ['sound', 'music'], paid: false, about: 'a seeded synthesiser: a short effect or a looping tune', make: synth },
  ...PAID,
};

/** The request checked: a reason it can't be made, or null. */
function refusal({ root, kind, name, prompt }, id) {
  if (!Object.hasOwn(BRIEF_OF, String(kind))) return `unknown kind "${kind}": ${Object.keys(BRIEF_OF).join(', ')}`;
  if (!root) return 'say which studio: root';
  if (!/^[a-z0-9][a-z0-9_-]{0,60}$/i.test(String(name || ''))) return 'name it in letters, digits, - and _';
  if (typeof prompt !== 'string' || !prompt.trim()) return 'say what to make: prompt';
  if (!Object.hasOwn(GENERATORS, id)) return `unknown provider "${id}": ${Object.keys(GENERATORS).join(', ')}`;
  if (!GENERATORS[id].kinds.includes(kind)) return `${id} makes ${GENERATORS[id].kinds.join(', ')}, not ${kind}`;
  return null;
}

/** Make one raw file (see the header). frames: of a sheet; size: metres for a mesh, pixels for a picture. */
export async function generate({ root, kind, name, prompt, provider, size, seconds, frames, by,
  fetchImpl = globalThis.fetch, now, sleep } = {}) {
  const id = provider || FREE[kind] || '';
  const why = refusal({ root, kind, name, prompt }, id);
  if (why) return { ok: false, why };
  const style = readStyleDna(root);
  if (!style.ok) return { ok: false, why: style.problems.join('; ') };
  const brief = style.dna ? briefFor(style.dna, BRIEF_OF[kind]).prompt : '';
  const sent = brief ? `${prompt}\n${brief}` : prompt;
  let made;
  try {
    made = await GENERATORS[id].make({ root, kind, name, prompt, brief, sent, dna: style.dna, size, seconds, frames, by,
      fetchImpl, now, sleep });
  } catch (err) {
    return { ok: false, why: `${id} failed: ${String(err?.message || err).slice(0, 200)}` };
  }
  if (!made.ok) return { ok: false, why: made.why };
  const { model, terms, seed = null, prompt: used = sent, ...out } = made;
  return { ...out, generated: { tool: id, provider: id, model, prompt: used, terms, seed } };
}
