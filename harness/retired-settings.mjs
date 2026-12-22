/**
 * harness/retired-settings.mjs — settings the studio no longer reads, and what to do instead. npm run preflight warns
 * for each one still set in the environment or .env. Keys leave out the STUDIO_ prefix, so that
 * scripts/settings-map.mjs does not count them as settings.
 */
import fs from 'node:fs';
import path from 'node:path';
import { parseEnvText } from './dotenv.mjs';

const PREFIX = 'STUDIO_';

export const RETIRED = Object.freeze({
  BACKUP_MEDIA: 'a backup keeps the newest 20 screenshots.',
  CARRY_SKIP_APPLIED: 'a carry always skips commits already on the target.',
  CHECK_TOKENS: 'past the context limit, a check is owed every 40000 tokens.',
  CHECK_TURNS: 'past the turn limit, a check is owed every 20 turns.',
  CLAIMS: 'task done always re-runs the claims it is given.',
  DEV_CYCLE: 'the development cycle always runs with the loop.',
  ENGINE_RULES_TIMEOUT_MIN: 'set engines.<name>.rules.timeoutMin in studio/game.json.',
  ENGINE_TRACK_NORMALIZE: 'a configured engine name is always read as its track.',
  FSYNC: 'files are synced on every system but Windows.',
  GATE_CACHE: 'pass --no-cache to the gate run.',
  GATE_REUSE: 'a recorded pass is reused whenever it still applies.',
  HARNESS_REF_TIMEOUT_MS: 'the harness sets this time limit itself.',
  LANE_START_FROM_PREV: 'a task\'s new lane always starts from its earlier unlanded branch.',
  LAYOUT_GATE: 'a game with studio.layout.json always gets the layout check.',
  LINE_TWINS: 'list twin paths in engines.<name>.twins in studio/game.json to get twin tasks.',
  PREPARE: 'pass --model to npm run brief.',
  SESSION_START_QUIET: 'a launched session always gets the short start message.',
  TRAIN_CLOSE_MAIN_MERGES: 'a lane that gained only merges of main always closes as landed.',
  TRAIN_QUARANTINE_MOVE: 'a quarantine list that only grows never verifies again.',
  WATCHDOG_CHECK_MIN: 'an unanswered refresh check is handed off after 15 minutes.',
  WATCHDOG_HANDBACKS: 'a task handed back 3 times in 2 hours is parked.',
});

/** The retired names (in full) that hold a value in the environment or in a .env text. Values are never returned. */
export function retiredIn(env = process.env, envFileText = '') {
  const file = parseEnvText(envFileText);
  const set = (v) => String(v ?? '').trim() !== '';
  return Object.keys(RETIRED).map((k) => PREFIX + k).filter((n) => set(env[n]) || set(file[n]));
}

/** A preflight warning row for each retired name set in the environment or in <root>/.env. */
export function retiredRows(root, env = process.env) {
  let text = '';
  try { text = fs.readFileSync(path.join(root, '.env'), 'utf8'); } catch { /* no .env */ }
  const label = (n) => `${n} is no longer read: ${RETIRED[n.slice(PREFIX.length)]}`;
  return retiredIn(env, text).map((n) => ({ level: 'warn', label: label(n), detail: '' }));
}
