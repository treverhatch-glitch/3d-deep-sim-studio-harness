/**
 * harness/game.mjs — which game the studio builds: STUDIO_GAME, else studio/game.json "game" (or "cartridge", its older
 * name), else none yet (the template studio). Set it: npm run task -- game <name>, or npm run new-game.
 */
import fs from 'node:fs';
import path from 'node:path';
import { REPO_ROOT } from './event.mjs';

export const GAME_FILE = path.join(REPO_ROOT, 'studio', 'game.json');

/**
 * studio/game.json as an object ({} when there is none). A UTF-8 byte-order mark (a Windows editor's save) is skipped; a
 * file that exists and still doesn't parse is said once, loudly: the studio would silently run as the template.
 */
let gameFileWarned = false;
export function readGameFile(file = GAME_FILE) {
  let text;
  try { text = fs.readFileSync(file, 'utf8'); } catch { return {}; }
  try { return JSON.parse(text.replace(/^\uFEFF/, '')) || {}; } catch (err) {
    if (!gameFileWarned) {
      gameFileWarned = true;
      console.error(`[game] studio/game.json can't be read as JSON (${err.message}): the studio's game, engines and checks in it are `
        + 'ignored until it is fixed.');
    }
    return {};
  }
}

/** { name, from }: the game, name null while the studio has none. */
export function activeGame() {
  if (process.env.STUDIO_GAME) return { name: process.env.STUDIO_GAME, from: 'STUDIO_GAME' };
  const g = readGameFile();
  if (g.game) return { name: g.game, from: 'studio/game.json game' };
  if (g.cartridge) return { name: g.cartridge, from: 'studio/game.json' };
  return { name: null, from: null };
}

/** Set the game, keeping whatever else studio/game.json holds. */
export function setActiveGame(name) {
  const g = { ...readGameFile(), game: name };
  fs.mkdirSync(path.dirname(GAME_FILE), { recursive: true });
  fs.writeFileSync(GAME_FILE, `${JSON.stringify(g, null, 2)}\n`);
  return g;
}

/** No game yet, or one of the template's own (a folder that starts with _ or .). */
export const isTemplateGame = (name) => !name || /^[_.]/.test(name);

/** The folder of the studio's own game with checks of its own (game/<name>/ or web/<name>/, with a studio.gates.json), or null. */
export function gameFolder(root = REPO_ROOT, env = process.env) {
  const name = String(env.STUDIO_GAME || readGameFile(path.join(root, 'studio', 'game.json')).game || '').trim();
  if (!name || !/^[\w.-]+$/.test(name)) return null;
  return [`game/${name}`, `web/${name}`].find((d) => fs.existsSync(path.join(root, d, 'studio.gates.json'))) || null;
}
