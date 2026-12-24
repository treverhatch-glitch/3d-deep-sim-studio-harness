#!/usr/bin/env node
/**
 * harness/engines/unity/kit.mjs — genre kits: engine/_unity is what every game shares, engine/_unity/Kits/<id>/ is one
 * kind of game (its rules, its view, its tests, its recorded games and kit.json). A project is the first with the second laid over it.
 *   node harness/engines/unity/kit.mjs                      the kits, one line each
 *   node harness/engines/unity/kit.mjs make <id> <folder>   a project of that kit in an empty folder (tests and CI open it)
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { isMain } from '../../is-main.mjs';
import { readJson, writeJson } from '../../fsafe.mjs';
import { DIMENSIONS, FLAT_PACKAGES, checkDimension } from './dimension.mjs';
import { DIMENSION_FILE, writeDimension } from './checks/2d.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..', '..');
const SKIP = /^(Library|Temp|Logs|obj|bin|TestResults|UserSettings|Build)$/;
export const templateOf = (root = ROOT) => path.join(root, 'engine', '_unity');
/** EditorSettings m_SpritePackerMode: sprite atlas V2, packed in the editor and in a build. */
const ATLAS_V2 = 5;
const kitsDir = (root) => path.join(templateOf(root), 'Kits');
/** The kit a new game of a dimension gets when nobody chose one. */
export const DEFAULT_KIT = Object.freeze({ '2d': 'platformer', '2.5d': 'arena', '3d': 'collector' });

/** Every kit there is: its kit.json with its folder. */
export function kits(root = ROOT) {
  const dir = kitsDir(root);
  return (fs.existsSync(dir) ? fs.readdirSync(dir).sort() : [])
    .map((id) => ({
      ...readJson(path.join(dir, id, 'kit.json'), {}),
      id,
      engine: 'unity',
      dir: path.join(dir, id),
      picture: path.join(dir, id, 'preview.jpg'),
    }))
    .filter((k) => k.title);
}
/** A kit by its id, or a folder that is one (a test's own). Throws, naming the ones there are. */
export function kitOf(id, root = ROOT) {
  const found = kits(root).find((k) => k.id === id);
  if (found) return found;
  const own = path.resolve(String(id || ''));
  if (id && fs.existsSync(path.join(own, 'kit.json')))
    return { ...readJson(path.join(own, 'kit.json'), {}), id: path.basename(own), dir: own };
  throw new Error(
    `there is no kit "${id}": ${kits(root)
      .map((k) => k.id)
      .join(', ')}`,
  );
}

const copy = (from, to, not = []) =>
  fs.cpSync(from, to, { recursive: true, filter: (f) => !SKIP.test(path.basename(f)) && !not.includes(path.relative(from, f)) });

/** The kit of a dimension, when nobody named one. */
export const defaultKit = (dimension) => DEFAULT_KIT[dimension] || DEFAULT_KIT['3d'];

/** Files a 2d or 2.5d project has and a 3d one has not, as Assets/...; a folder that ends in ~ is not imported by Unity. */
const OVERLAYS = fileURLToPath(new URL('../../../engine/_unity/Assets/Game/LookDev/Dimensions~/', import.meta.url));

/** Writes `key: value` into a project settings file; a file or a key that is not there is left to the check to name. */
function setKeys(file, pairs) {
  if (!fs.existsSync(file)) return;
  let text = fs.readFileSync(file, 'utf8');
  for (const [k, v] of Object.entries(pairs)) text = text.replace(new RegExp(`^([ \\t]*${k}:)[^\\r\\n]*`, 'm'), `$1 ${v}`);
  fs.writeFileSync(file, text);
}

/** Puts the renderer of a dimension first in the URP asset's list: the 2D one, or the 3D one the template ships. */
function useRenderer(unityDir, name) {
  const [urp, meta] = ['StudioURPAsset.asset', `${name}.asset.meta`].map((f) => path.join(unityDir, 'Assets', 'Rendering', f));
  if (!fs.existsSync(urp) || !fs.existsSync(meta)) return;
  const guid = (/^guid:\s*(\w+)/m.exec(fs.readFileSync(meta, 'utf8')) || [])[1];
  const first = /(m_RendererDataList:\s*\r?\n\s*-\s*)\{[^}]*\}/;
  fs.writeFileSync(urp, fs.readFileSync(urp, 'utf8').replace(first, `$1{fileID: 11400000, guid: ${guid}, type: 2}`));
}

/**
 * Makes a copied project match the game's dimension. All: the
 * constants of StudioDimension.cs. 2d and 2.5d: the sprite packages and that dimension's overlay files. 2d: the 2D
 * Renderer Data asset first, sprites sorted by Y, atlases on, sprites as the default import. Safe to repeat; a file of
 * the overlay that the game already has is kept.
 */
export function applyDimension(unityDir, dimension, game = {}) {
  if (!DIMENSIONS.includes(dimension)) throw new Error(`dimension "${dimension}" is not one of ${DIMENSIONS.join(', ')}`);
  const constants = path.join(unityDir, DIMENSION_FILE);
  if (fs.existsSync(constants)) fs.writeFileSync(constants, writeDimension(fs.readFileSync(constants, 'utf8'), game, dimension));
  if (dimension === '3d') return checkDimension(unityDir, dimension);
  const mf = path.join(unityDir, 'Packages', 'manifest.json');
  const manifest = readJson(mf, {});
  const all = { ...manifest, dependencies: { ...FLAT_PACKAGES, ...(manifest.dependencies || {}) } };
  fs.writeFileSync(mf, `${JSON.stringify(all, null, 2)}\n`);
  fs.cpSync(path.join(OVERLAYS, dimension), unityDir, { recursive: true, force: false });
  const flat = dimension === '2d';
  useRenderer(unityDir, flat ? 'StudioURP2DRenderer' : 'StudioURPRenderer');
  const settings = (f) => path.join(unityDir, 'ProjectSettings', f);
  setKeys(settings('GraphicsSettings.asset'), {
    m_TransparencySortMode: flat ? 3 : 0,
    m_TransparencySortAxis: flat ? '{x: 0, y: 1, z: 0}' : '{x: 0, y: 0, z: 1}',
  });
  setKeys(settings('EditorSettings.asset'), { m_SpritePackerMode: ATLAS_V2, m_DefaultBehaviorMode: flat ? 1 : 0 });
  return checkDimension(unityDir, dimension);
}

const RES = 'Assets/Game/Resources';
/** What a direction says, in the files the game reads: its look, its title and seed, its numbers. */
export function identity(dir, { title, seed, tuning, style }) {
  const at = (f) => path.join(dir, RES, f);
  if (style) writeJson(at('StudioStyle.json'), style(readJson(at('StudioStyle.json'), {})));
  if (title) writeJson(at('StudioDirection.json'), { title, seed });
  if (tuning) writeJson(at('StudioTuning.json'), tuning);
}

/** The shared project and one kit over it, in `dir`, in the kit's dimension. The kit it was made with is kit.json in the project. */
export function makeProject({ root = ROOT, template = templateOf(root), kit, dir }) {
  const k = kitOf(kit, root);
  copy(template, dir, ['Kits']);
  copy(k.dir, dir, ['preview.jpg']);
  const flat = applyDimension(dir, k.dimension, k.game || {});
  if (!flat.ok) throw new Error(`the kit ${k.id} is not a whole ${k.dimension} project: ${flat.problems.slice(0, 5).join('; ')}`);
  return k;
}

if (isMain(import.meta.url)) {
  const [cmd, id, to] = process.argv.slice(2);
  try {
    if (cmd !== 'make') for (const k of kits()) console.log(`${k.id.padEnd(12)} ${k.title} (${k.dimension}): ${k.about}`);
    else if (!id || !to) throw new Error('usage: kit.mjs make <id> <folder>');
    else if (fs.existsSync(to) && fs.readdirSync(to).length) throw new Error(`${to} is not empty`);
    else console.log(`[kit] ${makeProject({ kit: id, dir: path.resolve(to) }).title} in ${to}`);
  } catch (e) {
    console.error(`[kit] ${e.message}`);
    process.exitCode = 1;
  }
}
