#!/usr/bin/env node
/**
 * harness/style-dna.mjs — the look of a game in one file, studio/style-dna.json (docs/STYLE-DNA.md): generators are given
 * it before they make something (briefFor) and checks hold the result to it (pipelines/asset/style.mjs).
 *   readStyleDna(root) -> { ok, dna, problems }     no file: { ok: true, dna: null }
 *   briefFor(dna, kind) -> { prompt, negative, palette, references, facts }      dnaHash(dna)
 *   distance(hexA, hexB) (OKLab)      paletteReport(pixels | colours, dna, { tolerance })
 *   node harness/style-dna.mjs show|check|init [--root dir]
 */
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { closestSetting } from './env-reload.mjs';
import { flagOf } from './helpers.mjs';
import { decodePng } from './png.mjs';

export const DNA_REL = 'studio/style-dna.json';
export const BRIEF_KINDS = Object.freeze(['mesh', 'sprite', 'texture', 'image', 'audio']);
export const DEFAULT_TOLERANCE = 0.12;
const LOCK_DIR = 'assets/approved/style-lock';
const TEMPLATE = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'studio', 'templates', 'style-dna.json');
const SAMPLES = 65536;

const isObj = (v) => Boolean(v) && typeof v === 'object' && !Array.isArray(v);
const said = (v) => String(JSON.stringify(v)).slice(0, 60);
const HEX = /^#[0-9a-f]{6}$/i;
const text = [(v) => typeof v === 'string' && v.trim() !== '', 'a text'];
const texts = [(v) => Array.isArray(v) && v.every((x) => text[0](x)), 'a list of texts'];
const hex = [(v) => HEX.test(String(v)), 'a colour like #7BAE5A'];
const bool = [(v) => typeof v === 'boolean', 'true or false'];
const between = (lo, hi) => [(v) => typeof v === 'number' && v >= lo && v <= hi, `a number from ${lo} to ${hi}`];
const range = (lo, hi) => [(v) => Array.isArray(v) && v.length === 2 && v.every(between(lo, hi)[0]) && v[0] <= v[1],
  `two numbers from ${lo} to ${hi}, the lower one first`];
const oneOf = (...list) => [(v) => list.includes(v), list.join(' or ')];
const list = [Array.isArray, 'a list'];
const object = [isObj, 'an object'];

const TOP = { schema: oneOf(1), words: texts, avoid: texts, palette: list, materials: list, references: texts, scale: object,
  light: object, camera: object, music: object };
const ROWS = {
  palette: { keys: { token: text, hex, use: [(v) => typeof v === 'string', 'a text'] }, need: ['token', 'hex'] },
  materials: { keys: { id: text, palette: text, metallic: between(0, 1), smoothness: between(0, 1) }, need: ['id'] },
};
const BLOCKS = {
  scale: { unit: oneOf('metre'), character: between(0.01, 1000), door: between(0.01, 1000), texelsPerMetre: between(1, 8192) },
  light: { keyKelvin: between(1000, 40000), keyIntensity: range(0, 20), ambient: hex, fog: bool },
  camera: { projection: oneOf('perspective', 'orthographic'), fov: between(1, 179), pitch: between(-90, 90) },
  music: { bpm: range(20, 400), mood: text },
};

/** The problems of one object against its keys. A key that starts with _ is a comment. */
function judge(at, o, keys, need = []) {
  const out = need.filter((k) => o[k] === undefined).map((k) => `${at}${k} is missing`);
  for (const [k, v] of Object.entries(o)) {
    if (k.startsWith('_')) continue;
    if (!Object.hasOwn(keys, k)) {
      const near = closestSetting(k, Object.keys(keys));
      out.push(`${at}${k} is not a known key${near ? `; did you mean ${near}?` : ` (${Object.keys(keys).join(', ')})`}`);
    } else if (!keys[k][0](v)) out.push(`${at}${k} ${said(v)} is not ${keys[k][1]}`);
  }
  return out;
}

/** Every problem of a parsed DNA, in plain words. root: where the reference files are looked for. */
export function dnaProblems(dna, root) {
  if (!isObj(dna)) return ['it is not an object'];
  const out = judge('', dna, TOP, ['schema']);
  for (const [name, { keys, need }] of Object.entries(ROWS)) {
    (Array.isArray(dna[name]) ? dna[name] : []).forEach((row, i) => {
      out.push(...(isObj(row) ? judge(`${name}[${i}].`, row, keys, need) : [`${name}[${i}] is not an object`]));
    });
  }
  for (const [name, keys] of Object.entries(BLOCKS)) if (isObj(dna[name])) out.push(...judge(`${name}.`, dna[name], keys));
  const rows = (v) => (Array.isArray(v) ? v.filter(isObj) : []);
  const tokens = rows(dna.palette).map((p) => p.token);
  for (const [name, key] of [['palette', 'token'], ['materials', 'id']]) {
    const seen = rows(dna[name]).map((r) => r[key]);
    out.push(...[...new Set(seen.filter((v, i) => v !== undefined && seen.indexOf(v) !== i))].map((v) => `${name} names ${v} twice`));
  }
  for (const m of rows(dna.materials)) {
    if (typeof m.palette === 'string' && !tokens.includes(m.palette)) {
      const near = closestSetting(m.palette, tokens.filter((t) => typeof t === 'string'));
      out.push(`material ${m.id} names the palette token ${m.palette}, which is not in the palette`
        + `${near ? `; did you mean ${near}?` : ''}`);
    }
  }
  for (const ref of texts[0](dna.references) ? dna.references : []) {
    const abs = path.resolve(root, ref);
    if (path.isAbsolute(ref) || path.relative(root, abs).startsWith('..')) out.push(`reference ${ref} is not a path inside the studio`);
    else if (!fs.existsSync(abs)) out.push(`reference file ${ref} is missing`);
  }
  return out;
}

/** The studio's DNA: { ok, dna, problems }. dna is null when there is no file or it is wrong. */
export function readStyleDna(root) {
  const file = path.join(root, DNA_REL);
  if (!fs.existsSync(file)) return { ok: true, dna: null, problems: [] };
  let dna;
  try { dna = JSON.parse(fs.readFileSync(file, 'utf8').replace(/^\uFEFF/, '')); } catch (err) {
    return { ok: false, dna: null, problems: [`${DNA_REL} is not valid JSON: ${err.message}`] };
  }
  const problems = dnaProblems(dna, root).map((p) => `${DNA_REL}: ${p}`);
  return problems.length ? { ok: false, dna: null, problems } : { ok: true, dna, problems };
}

const canonical = (v) => {
  if (Array.isArray(v)) return v.map(canonical);
  return isObj(v) ? Object.fromEntries(Object.keys(v).sort().map((k) => [k, canonical(v[k])])) : v;
};
/** sha256 of the canonical JSON: key order and line ends do not change it. */
export const dnaHash = (dna) => crypto.createHash('sha256').update(JSON.stringify(canonical(dna))).digest('hex');

const colourLine = (p) => `${p.token} ${p.hex}${p.use ? ` (${p.use})` : ''}`;
const materialLine = (m) => [m.id, m.palette && `colour ${m.palette}`, m.metallic !== undefined && `metallic ${m.metallic}`,
  m.smoothness !== undefined && `smoothness ${m.smoothness}`].filter(Boolean).join(', ');
const has = (o) => isObj(o) && Object.keys(o).length > 0;
const LINES = {
  words: (d) => d.words?.length && `Style: ${d.words.join(', ')}.`,
  palette: (d) => d.palette?.length && `Use these colours: ${d.palette.map(colourLine).join('; ')}.`,
  materials: (d) => d.materials?.length && `Materials: ${d.materials.map(materialLine).join('; ')}.`,
  scale: (d) => {
    const { character, door } = d.scale || {};
    const tall = [character && `a character is ${character} m tall`, door && `a door is ${door} m tall`].filter(Boolean);
    return tall.length && `Scale in metres: ${tall.join(', ')}.`;
  },
  texels: (d) => d.scale?.texelsPerMetre && `Texel density: ${d.scale.texelsPerMetre} pixels per metre.`,
  camera: (d) => has(d.camera) && `Camera: ${[d.camera.projection, d.camera.fov && `field of view ${d.camera.fov} degrees`,
    d.camera.pitch !== undefined && `pitch ${d.camera.pitch} degrees`].filter(Boolean).join(', ')}.`,
  light: (d) => has(d.light) && `Light: ${[d.light.keyKelvin && `key light ${d.light.keyKelvin} K`,
    d.light.ambient && `ambient ${d.light.ambient}`, d.light.fog === false && 'no fog'].filter(Boolean).join(', ')}.`,
  music: (d) => has(d.music) && `Music: ${[d.music.bpm && `${d.music.bpm[0]} to ${d.music.bpm[1]} beats per minute`,
    d.music.mood && `mood ${d.music.mood}`].filter(Boolean).join(', ')}.`,
};
const NEEDS = {
  mesh: ['words', 'palette', 'materials', 'scale'],
  sprite: ['words', 'palette', 'camera', 'texels'],
  texture: ['words', 'palette', 'materials', 'texels'],
  image: ['words', 'palette', 'materials', 'scale', 'light', 'camera'],
  audio: ['music'],
};
const FACTS = { scale: 'scale', texels: 'scale', materials: 'materials', camera: 'camera', light: 'light', music: 'music' };

/** What a generator of this kind is given, only what it needs. The same DNA gives the same text. */
export function briefFor(dna, kind) {
  if (!NEEDS[kind]) throw new Error(`no brief for "${kind}": the kinds are ${BRIEF_KINDS.join(', ')}`);
  const needs = NEEDS[kind];
  const seen = needs.includes('palette');
  const facts = {};
  for (const n of needs) if (FACTS[n] && dna[FACTS[n]] !== undefined) facts[FACTS[n]] = dna[FACTS[n]];
  return {
    prompt: needs.map((n) => LINES[n](dna)).filter(Boolean).join('\n'),
    negative: kind === 'audio' ? '' : (dna.avoid || []).join(', '),
    palette: seen ? (dna.palette || []).map(({ token, hex: h, use }) => ({ token, hex: h, use: use || '' })) : [],
    references: kind === 'audio' ? [] : [...(dna.references || [])],
    facts,
  };
}

/** A brief as prompt lines: the text, what to avoid (with more words to avoid) and the reference pictures. */
export function briefLines(brief, avoid = []) {
  const no = [...new Set([...avoid, ...brief.negative.split(', ')].filter(Boolean))];
  return [brief.prompt, no.length && `Avoid: ${no.join(', ')}.`,
    brief.references.length && `Match the look of these reference pictures: ${brief.references.join(', ')}.`].filter(Boolean);
}

const linear = (c) => (c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4);
const gamma = (c) => (c <= 0.0031308 ? c * 12.92 : 1.055 * c ** (1 / 2.4) - 0.055);
const rgbOf = (h) => [1, 3, 5].map((i) => parseInt(String(h).slice(i, i + 2), 16));
export const hexOf = (rgb) => `#${rgb.map((v) => Math.round(Math.max(0, Math.min(255, v))).toString(16).padStart(2, '0')).join('')}`;

/** [L, a, b] of an sRGB colour given as 0..255 figures. */
function oklab(rgb) {
  const [r, g, b] = rgb.map((v) => linear(v / 255));
  const l = Math.cbrt(0.4122214708 * r + 0.5363325363 * g + 0.0514459929 * b);
  const m = Math.cbrt(0.2119034982 * r + 0.6806995451 * g + 0.1073969566 * b);
  const s = Math.cbrt(0.0883024619 * r + 0.2817188376 * g + 0.6299787005 * b);
  return [0.2104542553 * l + 0.793617785 * m - 0.0040720468 * s, 1.9779984951 * l - 2.428592205 * m + 0.4505937099 * s,
    0.0259040371 * l + 0.7827717662 * m - 0.808675766 * s];
}

function rgbFromLab([L, a, b]) {
  const l = (L + 0.3963377774 * a + 0.2158037573 * b) ** 3;
  const m = (L - 0.1055613458 * a - 0.0638541728 * b) ** 3;
  const s = (L - 0.0894841775 * a - 1.291485548 * b) ** 3;
  return [4.0767416621 * l - 3.3077115913 * m + 0.2309699292 * s, -1.2684380046 * l + 2.6097574011 * m - 0.3413193965 * s,
    -0.0041960863 * l - 0.7034186147 * m + 1.707614701 * s].map((c) => gamma(Math.max(0, Math.min(1, c))) * 255);
}

const apart = (x, y) => Math.hypot(x[0] - y[0], x[1] - y[1], x[2] - y[2]);
/** How different two "#rrggbb" colours look: 0 the same, about 1 black against white. */
export const distance = (a, b) => apart(oklab(rgbOf(a)), oklab(rgbOf(b)));

/** The colours of a picture ({ rgba }) or a list of hex texts, counted in bins of 5 bits a channel; see-through is left out. */
function binsOf(source, bins = new Map(), samples = SAMPLES) {
  const add = (r, g, b) => {
    const key = ((r >> 3) << 10) | ((g >> 3) << 5) | (b >> 3);
    const bin = bins.get(key) || { n: 0, sum: [0, 0, 0] };
    bin.n += 1;
    bin.sum[0] += r; bin.sum[1] += g; bin.sum[2] += b;
    bins.set(key, bin);
  };
  if (Array.isArray(source)) { for (const c of source) add(...rgbOf(c)); return bins; }
  const { rgba } = source;
  const count = rgba.length / 4;
  const step = Math.max(1, Math.ceil(count / samples)) | 1;
  for (let i = 0; i < count; i += step) {
    if (rgba[i * 4 + 3] >= 128) add(rgba[i * 4], rgba[i * 4 + 1], rgba[i * 4 + 2]);
  }
  return bins;
}
const coloursOf = (bins) => [...bins].sort((a, b) => b[1].n - a[1].n || a[0] - b[0])
  .map(([, v]) => ({ n: v.n, rgb: v.sum.map((s) => s / v.n) }));

/** The palette token closest to a colour: { token, hex, distance }, or null without a palette. */
export function nearestToken(colour, dna) {
  let best = null;
  for (const p of dna.palette || []) {
    const d = distance(colour, p.hex);
    if (!best || d < best.distance) best = { token: p.token, hex: p.hex, distance: d };
  }
  return best;
}

/** { share (of the colours near a token, or null when nothing can be judged), counted, worst: the biggest offenders }. */
export function paletteReport(source, dna, { tolerance = DEFAULT_TOLERANCE } = {}) {
  const colours = coloursOf(binsOf(source));
  const counted = colours.reduce((s, c) => s + c.n, 0);
  if (!counted || !dna.palette?.length) return { share: null, counted, worst: [] };
  let near = 0;
  const off = [];
  for (const c of colours) {
    const colour = hexOf(c.rgb);
    const t = nearestToken(colour, dna);
    if (t.distance <= tolerance) near += c.n;
    else off.push({ hex: colour, share: c.n / counted, nearest: t.token, distance: Math.round(t.distance * 100) / 100 });
  }
  return { share: near / counted, counted, worst: off.slice(0, 3) };
}

/** k-means in OKLab over weighted colours: centres as { lab, n }, biggest first. No randomness. */
function clusters(colours, k) {
  const points = colours.map((c) => ({ lab: oklab(c.rgb), n: c.n }));
  const centres = [points[0].lab];
  const far = (p) => Math.min(...centres.map((c) => apart(p.lab, c)));
  while (centres.length < k) {
    let best = null;
    let score = 0;
    for (const p of points) { const d = far(p); const s = d * d * p.n; if (d > 0.05 && s > score) { best = p; score = s; } }
    if (!best) break;
    centres.push(best.lab);
  }
  let groups = [];
  for (let round = 0; round < 12; round += 1) {
    groups = centres.map(() => ({ n: 0, sum: [0, 0, 0] }));
    for (const p of points) {
      let at = 0;
      for (let i = 1; i < centres.length; i += 1) if (apart(p.lab, centres[i]) < apart(p.lab, centres[at])) at = i;
      groups[at].n += p.n;
      for (let j = 0; j < 3; j += 1) groups[at].sum[j] += p.lab[j] * p.n;
    }
    groups.forEach((g, i) => { if (g.n) centres[i] = g.sum.map((s) => s / g.n); });
  }
  return centres.map((lab, i) => ({ lab, n: groups[i].n })).filter((c) => c.n).sort((a, b) => b.n - a.n);
}

/** The colours of the locked frames: { files, colours: [hex] } (the files that could be read). */
export function paletteFromFrames(root, k = 6) {
  const dir = path.join(root, LOCK_DIR);
  const names = fs.existsSync(dir) ? fs.readdirSync(dir).filter((f) => /\.png$/i.test(f)).sort() : [];
  const bins = new Map();
  const files = [];
  for (const name of names) {
    try {
      binsOf(decodePng(fs.readFileSync(path.join(dir, name))), bins, Math.ceil(SAMPLES / names.length));
      files.push(`${LOCK_DIR}/${name}`);
    } catch { /* a picture the decoder cannot read gives no colours */ }
  }
  return { files, colours: bins.size ? clusters(coloursOf(bins), k).map((c) => hexOf(rgbFromLab(c.lab))) : [] };
}

/** Writes the starter DNA, with the locked frames' colours when there are any. An existing file is left alone. */
export function initStyleDna(root) {
  const file = path.join(root, DNA_REL);
  if (fs.existsSync(file)) return { ok: false, message: `${DNA_REL} is there already: nothing was written.` };
  const dna = JSON.parse(fs.readFileSync(TEMPLATE, 'utf8'));
  const { files, colours } = paletteFromFrames(root);
  if (colours.length) {
    const starter = new Map(dna.palette.map((p) => [p.token, p.hex]));
    dna.palette = colours.map((h, i) => ({ token: `colour-${i + 1}`, hex: h, use: 'measured from the locked frames' }));
    for (const m of dna.materials) m.palette = nearestToken(starter.get(m.palette), dna).token;
    dna.references = files;
  }
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, `${JSON.stringify(dna, null, 2)}\n`);
  const from = colours.length ? `${colours.length} colours from ${files.length} locked frame(s)` : 'the starter colours';
  return { ok: true, message: `${DNA_REL} written with ${from}. Edit it to say what this game looks like.`, dna };
}

/** The command. Returns its exit code. */
export function main(argv = process.argv.slice(2)) {
  const root = path.resolve(flagOf(argv)('root') || process.cwd());
  const [cmd] = argv;
  if (cmd === 'init') {
    const r = initStyleDna(root);
    console.log(r.message);
    return r.ok ? 0 : 1;
  }
  if (cmd !== 'show' && cmd !== 'check') {
    console.log('Usage: node harness/style-dna.mjs show|check|init [--root dir]');
    return 2;
  }
  const r = readStyleDna(root);
  if (!r.ok) { console.log(r.problems.join('\n')); return 1; }
  if (!r.dna) { console.log(`No ${DNA_REL}: node harness/style-dna.mjs init writes one.`); return 0; }
  if (cmd === 'check') console.log(`${DNA_REL} is fine (${dnaHash(r.dna).slice(0, 12)}).`);
  else for (const kind of BRIEF_KINDS) console.log(`## ${kind}\n${briefLines(briefFor(r.dna, kind)).join('\n')}\n`);
  return 0;
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) process.exitCode = main();
