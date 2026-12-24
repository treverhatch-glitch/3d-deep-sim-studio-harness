#!/usr/bin/env node
/**
 * scripts/new-game.mjs <name> [--engine unity|threejs] [--kit <id>] [--without a,b --why "…"] [--keep-active] — start a new game:
 * its project, rules, tests, recorded games and land script (scripts/make-game.mjs). It becomes the studio's game unless --keep-active.
 *   npm run new-game my-airport -- --kit neighbourhood      a kit names its engine; npm run new-game -- --kits lists them
 *     --without physics,nav --why "a card game"             ready-made Three.js modules this game does not want
 *   npm run new-game -- --directed [--by <you>]   the game of studio/direction.json (harness/direction.mjs), after its Concept has a yes
 */
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { engineOf } from './new-game-config.mjs';
import { makeGame, RECIPES } from './make-game.mjs';
import { applyDirection, DIRECTION_REL, directedRefusal, kitFor, kitsHere, markMade } from '../harness/direction.mjs';
import { readJson } from '../harness/fsafe.mjs';
import { flagOf } from '../harness/helpers.mjs';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const flag = flagOf(process.argv);
if (process.argv.includes('--kits')) {
  for (const k of kitsHere()) console.log(`${k.id.padEnd(14)} ${k.engine.padEnd(8)} ${k.title}: ${k.about}`);
  process.exit(0);
}
const directed = process.argv.includes('--directed');
const direction = directed ? readJson(path.join(root, DIRECTION_REL)) : null;
const wait = directed ? directedRefusal(root, direction) : '';
if (wait) {
  console.error(`[new-game] ${wait}`);
  process.exit(1);
}
const name = direction?.name || process.argv[2];
if (!name || !/^[a-z][a-z0-9-]{1,40}$/.test(name)) {
  console.error('Usage: npm run new-game <name>   (lowercase letters, digits and dashes, e.g. my-airport)');
  process.exit(1);
}
const kit = direction?.genre || flag('kit') || '';
// A kit is a kind of game in one engine, so naming it is enough.
const engine = flag('engine') || kitFor({ genre: kit })?.engine || engineOf({ root }) || 'unity';
if (!Object.hasOwn(RECIPES, engine)) {
  const made = Object.keys(RECIPES).join(' and ');
  console.error(`[new-game] this harness makes ${made} games, and "${engine}" was asked for (--engine, or the Game Bible's techProfile)`);
  process.exit(1);
}
const without = String(flag('without') || '').split(',').map((m) => m.trim()).filter(Boolean);
if (without.length && (engine !== 'threejs' || !flag('why'))) {
  console.error('[new-game] --without names ready-made modules of a Three.js game, and needs --why "…"');
  process.exit(1);
}
function directIt(dir, play) {
  console.log('[progress] 2/3 The policy plays eight levels with these numbers');
  const { notes } = applyDirection(dir, direction, { play });
  console.log('[progress] 3/3 The first games are recorded');
  return `directed: ${[direction.feel, direction.art, direction.setting].join(', ')}${notes.map((n) => `; ${n}`).join('')}`;
}
if (direction) console.log('[progress] 1/3 The project is laid out');
const r = await makeGame({
  root,
  name,
  engine,
  kit,
  without: without.map((m) => [m, flag('why')]),
  direct: direction ? directIt : null,
  keepActive: process.argv.includes('--keep-active'),
});
for (const line of r.lines) console[r.ok ? 'log' : 'error'](line);
if (r.ok && direction) markMade(root);
process.exitCode = r.ok ? 0 : 1;
