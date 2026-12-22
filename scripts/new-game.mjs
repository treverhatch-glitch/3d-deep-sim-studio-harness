#!/usr/bin/env node
/**
 * scripts/new-game.mjs <name> — start a new game cartridge that passes every gate on day one.
 *
 *   npm run new-game my-airport
 *
 *   npm run new-game my-airport -- --engine unity     a Unity game: scripts/new-unity-game.mjs (also when the Bible says so)
 *
 * Copies cartridges/_template to cartridges/<name>, plays it, and writes two real golden files:
 *   qa/golden/<name>-start-to-win.json   (the vertical slice: scenario, outcome, tick, SHA-256 and display hash)
 *   qa/golden/<name>-seed-1.json         (a plain 100-tick replay with no actions)
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { loadCartridge, replay, runScenario } from '../harness/cartridge.mjs';
import { emitEvent } from '../harness/event.mjs';
import { readMode, scopeOf, setScope } from '../harness/mode.mjs';
import { engineOf, newGameConfig, scaffoldEngine } from './new-game-config.mjs';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const name = process.argv[2];
if (!name || !/^[a-z][a-z0-9-]{1,40}$/.test(name)) {
  console.error('Usage: npm run new-game <name>   (lowercase letters, digits and dashes, e.g. my-airport)');
  process.exit(1);
}
// A Unity game is C# from its first day: its own project, sim, gates and land script, and no cartridge.
if (engineOf({ root }) === 'unity') {
  const { newUnityGame } = await import('./new-unity-game.mjs');
  const r = await newUnityGame({ root, name, keepActive: process.argv.includes('--keep-active') });
  for (const line of r.lines) console[r.ok ? 'log' : 'error'](line);
  process.exit(r.ok ? 0 : 1);
}
const src = path.join(root, 'cartridges', '_template');
const dest = path.join(root, 'cartridges', name);
const goldenDir = path.join(root, 'qa', 'golden');
const goldenFiles = [`${name}-start-to-win.json`, `${name}-seed-1.json`].map((f) => path.join(goldenDir, f));
if (fs.existsSync(dest)) {
  console.error(`cartridges/${name} already exists`);
  process.exit(1);
}
if (goldenFiles.some((f) => fs.existsSync(f))) {
  console.error(`golden files for ${name} already exist in qa/golden/`);
  process.exit(1);
}

fs.cpSync(src, dest, { recursive: true });
const readme = path.join(dest, 'README.md');
fs.writeFileSync(readme, fs.readFileSync(readme, 'utf8').replaceAll('__GAME_NAME__', name));

// Its own game ID, made now (harness/game-id.mjs): goldens, results and builds carry it.
const { ensureGameId } = await import('../harness/game-id.mjs');
const ident = ensureGameId(name, { by: process.env.STUDIO_LOCK_OWNER || 'producer' });
// 2.58.2 (PU-22): a new game starts with deterministic math required (harness/det-math.mjs): the purity gate
// fails on Math.sin, atan2, hypot and the other engine-dependent functions in its sim, so a port replays the same.
{
  const metaPath = path.join(dest, 'cartridge.json');
  let meta = {};
  try { meta = JSON.parse(fs.readFileSync(metaPath, 'utf8')); } catch { /* none yet */ }
  if (meta.detMath === undefined) fs.writeFileSync(metaPath, `${JSON.stringify({ ...meta, detMath: 'required' }, null, 2)}\n`);
}
const cart = await loadCartridge(name);
const slice = runScenario(cart, 'start-to-win');
if (slice.outcome !== 'won' || slice.findings.length) {
  console.error(`[new-game] the template did not win (${slice.outcome}); fix cartridges/_template first`);
  fs.rmSync(dest, { recursive: true, force: true });
  process.exit(1);
}
const plain = replay(cart, { seed: 1, tick: 100 });
fs.mkdirSync(goldenDir, { recursive: true });
const write = (file, spec) => fs.writeFileSync(file, JSON.stringify(spec, null, 2) + '\n');
write(goldenFiles[0], {
  name: `${name} vertical slice: new game to win`,
  cartridge: name,
  ...(ident ? { gameId: ident.id } : {}),
  scenario: 'start-to-win',
  seed: slice.seed,
  expect: { outcome: slice.outcome, tick: slice.ticksRun },
  hash: slice.hash,
  sha256: slice.sha256,
  actionsSha256: slice.actionsSha256,
});
write(goldenFiles[1], { name: `${name} seed 1, 100 ticks, no actions`, cartridge: name, ...(ident ? { gameId: ident.id } : {}), seed: 1, tick: 100, actions: [], hash: plain.hash, sha256: plain.sha256 });

// This is the studio's game now: gates and playtests default to it (studio/game.json is never frozen).
// Keep the scope the studio had (a fresh clone is Lite until someone chooses); otherwise a real game would flip it to Full.
if (!readMode().scope) setScope(scopeOf(), 'new-game');
const newEngine = engineOf({ root });
const made = newGameConfig({ root, name, engine: newEngine });
if (made.error) { console.error(`[new-game] studio/game.json not written: ${made.error}`); process.exit(1); }
if (!process.argv.includes('--keep-active')) fs.writeFileSync(path.join(root, 'studio', 'game.json'), `${JSON.stringify(made.config, null, 2)}\n`);
emitEvent({ type: 'game.new', agent: 'producer', target: `cartridges/${name}`, msg: `New cartridge ${name}${ident ? ` (${ident.id})` : ''}: slice won at tick ${slice.ticksRun}` });
console.log(`[new-game] cartridges/${name}/ created
[new-game] qa/golden/${name}-start-to-win.json  won at tick ${slice.ticksRun}, sha256 ${slice.sha256.slice(0, 16)}…
[new-game] qa/golden/${name}-seed-1.json        sha256 ${plain.sha256.slice(0, 16)}…

Next:
  npm run verify                                  every gate, now including ${name}
  npm run playtest -- --cartridge ${name}         play it tick by tick
  ${process.argv.includes('--keep-active') ? `set it active in studio/game.json when ready` : `studio/game.json now names ${name}: gates and playtests test it by default`}`);

// The engine's project scaffold (scripts/new-game-config.mjs), when the game names an engine that has one.
scaffoldEngine({ root, name, engine: newEngine, keepActive: process.argv.includes('--keep-active') })
  .then((line) => { if (line) console.log(line); })
  .catch((err) => { console.error(`[new-game] the engine scaffold failed: ${err.message}`); process.exitCode = 1; });
