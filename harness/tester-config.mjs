/**
 * harness/tester-config.mjs — what the studio's own game declares, read synchronously.
 * studio/game.json "tester" (the web build to snapshot after a landing): { "build", "dist", "page"?, "url"? }.
 * stage1Replaced(): a studio whose game has its own build (game.json "tester".build, .dist or .url) or its own checks
 * (its studio.gates.json, or <sim>/qa.mjs|playtest.mjs|golden.mjs) no longer runs the template cartridge's stage-1
 * playtest per task: the done-check's playtest rows and the "playtest" gate say "replaced by the game's own checks".
 * A template studio (no game, or the game is a cartridge) keeps it.
 */
import fs from 'node:fs';
import path from 'node:path';
import { REPO_ROOT } from './event.mjs';
import { activeGame } from './cartridge.mjs';
import { readJson } from './fsafe.mjs';

export const REPLACED_WORDS = 'replaced by the game\'s own checks';

/** studio/game.json, or {}. */
export const readGameJson = (root = REPO_ROOT) => readJson(path.join(root, 'studio', 'game.json')) || {};

/** game.json's "tester" object, normalized, or null when there is none. */
export function gameTesterConfig(root = REPO_ROOT) {
  const t = readGameJson(root).tester;
  if (!t || typeof t !== 'object' || Array.isArray(t)) return null;
  const str = (v) => (typeof v === 'string' && v.trim() ? v.trim() : null);
  return {
    source: 'studio/game.json "tester"',
    build: str(t.build), dist: str(t.dist), url: str(t.url), page: str(t.page) || 'index.html',
  };
}

/** The studio's game when it is not a cartridge: { name, root } (root null when its folder isn't there), or null. */
export function studioGameSync(root = REPO_ROOT) {
  let g;
  try { g = activeGame(); } catch { return null; }
  if (!g?.name || !['STUDIO_GAME', 'studio/game.json game'].includes(g.from)) return null;
  if (fs.existsSync(path.join(root, 'cartridges', g.name, 'index.mjs'))) return null;
  const dir = [`game/${g.name}`, `web/${g.name}`].find((d) => fs.existsSync(path.join(root, d))) || null;
  return { name: g.name, root: dir };
}

/**
 * Does the template cartridge's stage-1 playtest give way to the game's own checks here? { replaced, why }.
 */
export function stage1Replaced(root = REPO_ROOT, env = process.env) {
  const t = gameTesterConfig(root);
  const sg = studioGameSync(root);
  if (t && (t.build || t.url || t.dist)) return { replaced: true, why: `the game declares its own build (${t.source})`, words: REPLACED_WORDS };
  if (sg?.root) {
    if (fs.existsSync(path.join(root, sg.root, 'studio.gates.json'))) return { replaced: true, why: `${sg.name} runs its own checks (${sg.root}/studio.gates.json)`, words: REPLACED_WORDS };
    const sim = path.join(root, sg.root, 'sim');
    if (['qa.mjs', 'playtest.mjs', 'golden.mjs'].some((f) => fs.existsSync(path.join(sim, f)))) return { replaced: true, why: `${sg.name} runs its own checks (${sg.root}/sim)`, words: REPLACED_WORDS };
  }
  return { replaced: false, why: sg ? `${sg.name} has no build or checks of its own yet` : 'a template studio (no game of its own)', words: REPLACED_WORDS };
}
