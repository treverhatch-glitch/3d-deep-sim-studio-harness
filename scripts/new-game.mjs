#!/usr/bin/env node
/**
 * scripts/new-game.mjs <name> [--keep-active] — start a new game: its Unity project, C# rules, tests, recorded games and land
 * script (scripts/new-unity-game.mjs). It becomes the studio's game unless --keep-active is given.
 *   npm run new-game my-airport
 */
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { engineOf } from './new-game-config.mjs';
import { newUnityGame } from './new-unity-game.mjs';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const name = process.argv[2];
if (!name || !/^[a-z][a-z0-9-]{1,40}$/.test(name)) {
  console.error('Usage: npm run new-game <name>   (lowercase letters, digits and dashes, e.g. my-airport)');
  process.exit(1);
}
const engine = engineOf({ root }) || 'unity';
if (engine !== 'unity') {
  console.error(`[new-game] this harness makes Unity games, and "${engine}" was asked for (--engine, or the Game Bible's techProfile)`);
  process.exit(1);
}
const r = await newUnityGame({ root, name, keepActive: process.argv.includes('--keep-active') });
for (const line of r.lines) console[r.ok ? 'log' : 'error'](line);
process.exitCode = r.ok ? 0 : 1;
