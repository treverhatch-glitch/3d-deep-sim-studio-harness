/**
 * harness/engines/threejs/layout.mjs — where things are in a Three.js game of the harness, and how its files are listed.
 *   src/sim      the rules: plain TypeScript, no page, no Three.js        src/kit   the ready-made modules (modules.json turns them on)
 *   src/view     what is drawn        tests/{sim,unit}   tests in Node     tests/play   tests in a browser, on the built game
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { readJson } from '../../fsafe.mjs';
import { git, slash } from '../../helpers.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..', '..');
export const templateOf = (root = ROOT) => path.join(root, 'engine', '_threejs');
export const MODULES_FILE = 'modules.json';
export const RULES = 'src/sim/index.ts';
export const TUNING = 'src/sim/tuning.json';
/** Every module of the kit, and the library only it may load. */
export const MODULES = Object.freeze({
  save: { does: 'saved games: versioned, checked, with the save before kept' },
  settings: { does: 'what the player chose, kept between visits' },
  quality: { does: 'three picture levels, and an automatic one that follows the speed' },
  text: { does: 'more than one language' },
  touch: { does: 'a stick and buttons on a phone' },
  gamepad: { does: 'a gamepad' },
  audio: { does: 'sound with three volumes' },
  post: { does: 'the glow round bright things' },
  bvh: { does: 'fast rays against big meshes (three-mesh-bvh)', library: 'three-mesh-bvh' },
  physics: { does: 'things that fall and push each other (Rapier)', library: '@dimforge/rapier3d-compat' },
  nav: { does: 'walking maps for people and foes (Recast)', library: 'recast-navigation' },
  stream: { does: 'a large world that loads round the player' },
});

const SKIP = /^(node_modules|dist|captures|\.git)$/;
/** Is this folder a Three.js game of the harness? */
export const isThree = (dir) => fs.existsSync(path.join(dir, MODULES_FILE)) && fs.existsSync(path.join(dir, 'package.json'));

/** Its files with one of these endings, relative to it, in name order. '' as an ending means every file. */
export function files(dir, extensions = ['']) {
  const out = [];
  const walk = (at) => {
    for (const e of fs.readdirSync(path.join(dir, at), { withFileTypes: true }).sort((a, b) => (a.name < b.name ? -1 : 1))) {
      if (SKIP.test(e.name)) continue;
      const rel = at ? `${at}/${e.name}` : e.name;
      if (e.isDirectory()) walk(rel);
      else if (e.isFile() && extensions.some((x) => e.name.endsWith(x))) out.push(rel);
    }
  };
  if (fs.existsSync(dir)) walk('');
  return out;
}
export const readText = (dir, rel) => {
  try {
    return fs.readFileSync(path.join(dir, rel), 'utf8').replace(/^\uFEFF/, '');
  } catch {
    return '';
  }
};
export const modulesOf = (dir) => readJson(path.join(dir, MODULES_FILE), null);
/** The Three.js it is pinned to. */
export const version = (dir) => readJson(path.join(dir, 'package.json'), {})?.dependencies?.three || '';
/** Files git keeps that are made and not written. */
export const madeButKept = (dir) =>
  String(git(dir, 'ls-files', '-z', '--', 'node_modules', 'dist', 'captures').stdout || '')
    .split('\0')
    .filter(Boolean)
    .slice(0, 3)
    .map(slash);
