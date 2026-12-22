/**
 * scripts/new-game-config.mjs — what scripts/new-game.mjs writes and scaffolds after the cartridge exists.
 *   newGameConfig({ root, name, engine })  the new studio/game.json: every config fragment's defaults
 *     (harness/config-registry.mjs), then the engine's starter file (studio/templates/game.<engine>-starter.json)
 *     when the game names an engine, then the game's own name and start time. Same input, same bytes.
 *   engineOf({ root, argv })               the engine a new game asked for (--engine <id>, else the Bible's), or ''
 *   scaffoldEngine({ root, name, engine, keepActive })   the engine's project scaffold, when that engine has one
 */
import fs from 'node:fs';
import path from 'node:path';
import { deepMerge, registryReportSync } from '../harness/config-registry.mjs';

const readJson = (f) => JSON.parse(fs.readFileSync(f, 'utf8').replace(/^\uFEFF/, ''));
const dropComments = (o) => (o && typeof o === 'object' && !Array.isArray(o)
  ? Object.fromEntries(Object.entries(o).filter(([k]) => !k.startsWith('_')).map(([k, v]) => [k, dropComments(v)])) : o);

/** The engine id a new game asked for: --engine, else studio/bible/bible.json techProfile.engine; '' when neither. */
export function engineOf({ root, argv = process.argv } = {}) {
  const i = argv.indexOf('--engine');
  if (i >= 0) return String(argv[i + 1] || '').toLowerCase();
  const bible = path.join(root, 'studio', 'bible', 'bible.json');
  if (!fs.existsSync(bible)) return '';
  try {
    return String(readJson(bible)?.techProfile?.engine || '').toLowerCase();
  } catch (err) {
    console.error(`[new-game] studio/bible/bible.json is not valid JSON (${err.message}): no engine read from it`);
    return '';
  }
}

/** { config, error }: the game.json of a new game; error is set when the fragments cannot load. */
export function newGameConfig({ root, name, engine = '', now = () => new Date(), registry = registryReportSync() } = {}) {
  if (registry.error) return { config: null, error: registry.error };
  const starterFile = engine ? path.join(root, 'studio', 'templates', `game.${engine}-starter.json`) : null;
  const starter = starterFile && fs.existsSync(starterFile) ? dropComments(readJson(starterFile)) : {};
  const own = { cartridge: name, since: now().toISOString(), roles: { shadow: false } };
  return { config: deepMerge(deepMerge(registry.defaults || {}, starter), own), error: null };
}

/** Runs the engine's scaffold step for a new game; returns the line to print, or '' when the engine has none. */
export async function scaffoldEngine({ root, name, engine, keepActive = false } = {}) {
  if (engine !== 'unity') return '';
  const bibleFile = path.join(root, 'studio', 'bible', 'bible.json');
  let bible = null;
  if (fs.existsSync(bibleFile)) {
    try {
      bible = readJson(bibleFile);
    } catch (err) {
      console.error(`[new-game] bible.json unreadable (${err.message}): scaffolding without it`);
    }
  }
  const { scaffoldUnitySystems } = await import('./scaffold-unity-systems.mjs');
  const { copyDay1Plumbing } = await import('../harness/asset-intake.mjs');
  const sc = scaffoldUnitySystems({ root, name, bible, updateGameJson: !keepActive });
  if (sc.ok === false) throw new Error(`the Unity scaffold reported problems: ${(sc.problems || []).slice(0, 5).join('; ')}`);
  const dp = copyDay1Plumbing({ root, unityDir: path.join(root, 'engine', name) });
  const counts = `${sc.systems.length} system(s), ${sc.csprojs.length} .csproj, ${dp.files.length} Day-1 plumbing file(s)`;
  return `[new-game] engine/${name}/ scaffolded (${counts})`;
}
