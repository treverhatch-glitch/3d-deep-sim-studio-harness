/**
 * harness/world-presets.mjs — mood and camera presets kept as data (docs/WORLD.md "Presets"): studio/world/moods/<name>.json
 * and studio/world/cameras/<name>.json (studio/world.json presets.dir moves the folder). The check, code and no model:
 * every value in its range (RANGES, docs/WORLD.md lists them), colours parse, each level of studio/world.json names
 * presets that exist; an unused preset and a mood palette far from the game's approved style palette (the palette
 * distance of harness/asset-look.mjs, over studio/vault.json target.paletteMax) are warnings.
 * presetArgs() fills a `preset` wire request with the presets' data, so the game needs no copy of the files.
 */
import fs from 'node:fs';
import path from 'node:path';
import { REPO_ROOT } from './event.mjs';
import { readJson } from './fsafe.mjs';
import { isObj } from './helpers.mjs';
import { paletteDistance } from './asset-look.mjs';
import { styleOf, targetConfig } from './asset-target.mjs';
import { worldConfig } from './world-walk.mjs';

const KINDS = ['orbit', 'top', 'follow', 'fixed'];
/** The ranges, [min, max], by dotted key. */
export const RANGES = {
  mood: { 'sun.intensity': [0, 20], 'sun.pitch': [-90, 90], 'sun.yaw': [-360, 360], 'ambient.intensity': [0, 8],
    'fog.density': [0, 1], 'fog.start': [0, 100000], 'fog.end': [0, 100000], exposure: [-10, 10], 'post.bloom': [0, 10],
    'post.contrast': [-100, 100], 'post.saturation': [-100, 100], 'post.vignette': [0, 1] },
  camera: { fov: [10, 120], 'distance.min': [0, 10000], 'distance.max': [0, 10000], 'distance.start': [0, 10000],
    'pitch.min': [-90, 90], 'pitch.max': [-90, 90], 'pitch.start': [-90, 90], height: [-1000, 10000], damping: [0, 10] },
};
const COLOURS = { mood: ['sun.color', 'ambient.color', 'fog.color'], camera: [] };
const HEX = /^#[0-9a-f]{6}$/i;

const dirOf = (root) => path.resolve(root, worldConfig(root).presets.dir || 'studio/world');
const folder = (kind) => (kind === 'mood' ? 'moods' : 'cameras');
const get = (o, k) => k.split('.').reduce((v, p) => (isObj(v) ? v[p] : undefined), o);

/** The presets on disk: { moods: { name: data|null }, cameras: { ... } } (null: the file is not JSON). */
export function readPresets(root = REPO_ROOT) {
  const out = { moods: {}, cameras: {} };
  for (const kind of ['mood', 'camera']) {
    const d = path.join(dirOf(root), folder(kind));
    let files = [];
    try { files = fs.readdirSync(d).filter((f) => f.endsWith('.json')).sort(); } catch { /* none */ }
    for (const f of files) out[`${kind}s`][f.slice(0, -5)] = readJson(path.join(d, f), null);
  }
  return out;
}

const hexRgb = (h) => [1, 3, 5].map((i) => parseInt(h.slice(i, i + 2), 16));

/** One preset's problems: { errors, warnings }. */
export function presetProblems(kind, name, p, { style = [], paletteMax = 60 } = {}) {
  const errors = []; const warnings = [];
  const at = `${kind} ${name}`;
  if (!isObj(p)) return { errors: [`${at}: the file is not a JSON object`], warnings };
  for (const [k, [lo, hi]] of Object.entries(RANGES[kind])) {
    const v = get(p, k);
    if (v === undefined) continue;
    if (typeof v !== 'number' || !Number.isFinite(v) || v < lo || v > hi) {
      errors.push(`${at}: ${k} is ${JSON.stringify(v)}, not a number from ${lo} to ${hi}`);
    }
  }
  for (const k of COLOURS[kind]) {
    const v = get(p, k);
    const bad = v !== undefined && !(typeof v === 'string' && HEX.test(v));
    if (bad) errors.push(`${at}: ${k} is ${JSON.stringify(v)}, not a colour #rrggbb`);
  }
  if (kind === 'mood') moodRules(p, at, errors, warnings, { style, paletteMax });
  else cameraRules(p, at, errors);
  return { errors, warnings };
}

function moodRules(p, at, errors, warnings, { style, paletteMax }) {
  const f = isObj(p.fog) ? p.fog : null;
  const both = f && f.density !== undefined && (f.start !== undefined || f.end !== undefined);
  if (both) errors.push(`${at}: fog has density or start and end, not both`);
  if (isObj(p.fog) && Number(p.fog.end) <= Number(p.fog.start)) errors.push(`${at}: fog.end is not beyond fog.start`);
  if (p.palette === undefined) return;
  if (!Array.isArray(p.palette) || !p.palette.length || p.palette.length > 16 || p.palette.some((c) => !HEX.test(String(c)))) {
    errors.push(`${at}: palette is 1 to 16 colours #rrggbb`);
    return;
  }
  const ok = style.filter((c) => HEX.test(String(c)));
  if (!ok.length) return;
  const w = (list) => list.map((c) => ({ rgb: hexRgb(c), w: 1 / list.length }));
  const d = paletteDistance(w(p.palette), w(ok));
  if (d > paletteMax) warnings.push(`${at}: palette distance ${d} from the game's style palette is over target.paletteMax ${paletteMax}`);
}

function cameraRules(p, at, errors) {
  if (!KINDS.includes(p.kind)) errors.push(`${at}: kind is ${JSON.stringify(p.kind)}, not one of ${KINDS.join(', ')}`);
  if (p.fov === undefined) errors.push(`${at}: no fov`);
  for (const k of ['distance', 'pitch']) {
    const r = p[k];
    const ordered = isObj(r) && Number(r.min) <= Number(r.start ?? r.min) && Number(r.start ?? r.max) <= Number(r.max);
    if (isObj(r) && !ordered) errors.push(`${at}: ${k} needs min <= start <= max`);
  }
  const b = p.bounds;
  if (b !== undefined && !(isObj(b) && [b.min, b.max].every((v) => Array.isArray(v) && v.length === 3 && v.every(Number.isFinite))
    && b.min.every((v, i) => v < b.max[i]))) errors.push(`${at}: bounds is { min: [x, y, z], max: [x, y, z] } with min under max`);
}

/** `presets check`: { code, errors, warnings, moods, cameras }. */
export function checkPresets(root = REPO_ROOT) {
  const cfg = worldConfig(root);
  const all = readPresets(root);
  const opts = { style: styleOf(root).colours || [], paletteMax: Number(cfg.presets.paletteMax) || targetConfig(root).paletteMax || 60 };
  const errors = []; const warnings = [];
  for (const kind of ['mood', 'camera']) {
    for (const [name, p] of Object.entries(all[`${kind}s`])) {
      const r = presetProblems(kind, name, p, opts);
      errors.push(...r.errors); warnings.push(...r.warnings);
    }
  }
  const used = { mood: new Set(), camera: new Set() };
  for (const l of cfg.levels) {
    for (const kind of ['mood', 'camera']) {
      if (l[kind] === undefined) continue;
      used[kind].add(l[kind]);
      if (l[kind] in all[`${kind}s`]) continue;
      errors.push(`level ${l.name}: ${kind} ${JSON.stringify(l[kind])} has no preset (${folder(kind)}/${l[kind]}.json)`);
    }
  }
  if (cfg.exists && cfg.levels.length) {
    for (const kind of ['mood', 'camera']) {
      const unused = Object.keys(all[`${kind}s`]).filter((n) => !used[kind].has(n));
      if (unused.length) warnings.push(`unused ${kind} presets (no level names them): ${unused.join(', ')}`);
    }
  }
  return { code: errors.length ? 1 : 0, errors, warnings, moods: Object.keys(all.moods), cameras: Object.keys(all.cameras) };
}

/** A `preset` wire request filled with the presets' data: { args } or { error }. */
export function presetArgs(args, root = REPO_ROOT) {
  const all = readPresets(root);
  const out = { ...args };
  for (const kind of ['mood', 'camera']) {
    if (args?.[kind] === undefined) continue;
    const p = all[`${kind}s`][args[kind]];
    const known = Object.keys(all[`${kind}s`]).join(', ') || 'none';
    if (!isObj(p)) return { error: `no ${kind} preset ${JSON.stringify(args[kind])} (${known})` };
    out[`${kind}Data`] = p;
  }
  if (!out.moodData && !out.cameraData) return { error: 'preset needs --mood <name> or --camera <name>' };
  return { args: out };
}
