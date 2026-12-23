#!/usr/bin/env node
/**
 * harness/land-contract.mjs — the versioned contract between the harness and a land script.
 * The harness puts STUDIO_* hints into the environment of a land command (harness/unity-train.mjs, harness/unity-gate.mjs,
 * harness/two-phase.mjs, harness/engines/unity/editor-service.mjs). A land script that does not read a hint leaves its feature dormant,
 * and nothing says so. CONTRACT lists every hint the harness sends, what the script should do when it is set, and the
 * speed or quality feature (harness/features-doctor.mjs, 1..14) it serves. A land script that reads a hint prints
 *   [land-contract] honours v1: NAME_A, NAME_B
 * in its run's output; parseEcho takes the last such line, hintsIgnored lists the hints no line honours.
 * Engine-specific hints (names that carry an engine's name) are rows with engine: 'unity';
 * contractHints({ engine }) gives the rows of one engine.
 *   node harness/features-doctor.mjs doctor [--engine <x>] [--json]   (the audit that uses this table)
 */

import fs from 'node:fs';
import path from 'node:path';

export const CONTRACT_VERSION = 1;

const row = (name, feature, what, engine = null) => Object.freeze({
  name,
  feature,
  since: 1,
  what,
  ...(engine ? { engine } : {}),
});

/** Every STUDIO_* hint a land command is given (the train's and gate's environment), one row each. */
export const CONTRACT = Object.freeze([
  row('STUDIO_LAND_ONLY', null,
    'runs one stage of the land: pre-land (commit the merge once the pre-land stages are ' +
    'green, print "[post-land] deferred build"), post-land (the deferred stages on the tip, ' +
    'print "[post-land] green" or "red"), compile or playthrough; unset: the whole land.'),
  row('STUDIO_LAND_PROBE', 2,
    'probes only: lands nothing and runs the stages on the target tip, so the result says ' +
    'what the target alone does.'),
  row('STUDIO_LAND_FULL', 4, 'runs every stage in full, with no selection of parts, shards, Play Mode tests or known reds.'),
  row('STUDIO_LAND_PART', 4, 'runs only the named part of a full land; the other parts are left to other runs.'),
  row('STUDIO_LAND_RETRY', null,
    'marks this run as a retry of a red land: only the stages named by the retry variables ' +
    'run again.'),
  row('STUDIO_LAND_RETRY_STAGE', null, 'names the stage that went red, which is the only stage to run again.'),
  row('STUDIO_LAND_RETRY_TESTS', null, 'lists the tests to run again in the retry stage, separated by semicolons.'),
  row('STUDIO_LAND_RETRY_TESTS_EDIT', null, 'lists the tests to run again in the edit-mode stage, separated by semicolons.'),
  row('STUDIO_LAND_RETRY_TESTS_PLAY', null, 'lists the tests to run again in the play-mode stage, separated by semicolons.'),
  row('STUDIO_LAND_KNOWN_RED', 11,
    'lists tests a probe found red on the target alone: count them as known reds, not as this ' +
    'lane\'s failures.'),
  row('STUDIO_LAND_VERIFIED', null,
    'names the tree a kept green land already verified: land that tree, skip the repeat ' +
    'tests, print "[land-verified] honoured".'),
  row('STUDIO_LAND_RESULT', null,
    'writes the stage results as JSON to the file named here ("stages" or "gates", each with ' +
    'its failures).'),
  row('STUDIO_RULES_GREEN', null, 'says the rules checks are green for this tree, so the script may skip its own rules stage.'),
  row('STUDIO_RULES_MODE', null,
    'says which rules mode the green check ran in ("full" or a shard mode), so the skip is ' +
    'judged on the same scope.'),
  row('STUDIO_PLAY_MODE', null,
    'sets the Play Mode stage: "full" runs all of it, "focus" runs only STUDIO_PLAY_FILTER, ' +
    '"skip" runs none.'),
  row('STUDIO_PLAY_FILTER', null, 'lists the Play Mode tests to run in focus mode, separated by semicolons.'),
  row('STUDIO_QUARANTINE', null, 'lists tests to leave out of this run, separated by semicolons (quarantined by the owner).'),
  row('STUDIO_QUARANTINE_FILE', null, 'names a file with the same quarantine list, one test name per line.'),
  row('STUDIO_EDITOR_SERVICE', 7,
    'is the folder of a warm editor: run the land in that running editor instead of starting ' +
    'a cold one.'),
  row('STUDIO_EDITOR_SERVICE_CLI', null, 'is the command line that asks the warm editor for a land run.'),
  row('STUDIO_DEV_SPEED', 5,
    'says the owner\'s dev-speed switch is on: scale the test time limits by the speed in ' +
    'STUDIO_GAME_SPEED.'),
  row('STUDIO_GAME_SPEED', 5,
    'is the speed of this batch run (2 to 100): scale the time limits by it and print ' +
    '"[game-speed] honoured <n>".'),
  row('STUDIO_GAME_SPEED_SLIP', 5, 'is the slip allowance (1 to 3) on the scaled time limits.'),
  row('STUDIO_GAME_SPEED_1X', 5, 'lists the tests that keep normal speed, separated by semicolons.'),
  row('STUDIO_GATE_PRIORITY', null, 'is "landing": the land run goes before checks that wait for the same machine.'),
  row('STUDIO_TEST_LINES', null, 'names the file the test log listener writes the failing test lines to (early red).'),
  row('STUDIO_ENGINE', null, 'names the engine of this run.'),
  row('STUDIO_ENGINE_TUNE', null, 'holds this lane\'s tuned settings as JSON, for this run only.'),
  row('STUDIO_ENGINE_TUNE_FILE', null, 'names the file the tuned settings are kept in.'),
  row('STUDIO_ENGINE_FLAGS', null, 'lists the engine flags of this run, separated by spaces.'),
  row('STUDIO_HEAVY_HELD', null, 'names the heavy-machine slot this run holds, so it is not taken twice.'),
  row('STUDIO_UNITY_GRAPHICS_SPLIT', 8,
    'on or off: runs the Graphics tests in a second start with a device and the rest headless ' +
    '(off: one headless run).', 'unity'),
  row('STUDIO_UNITY_PLAYMODE_ARGS', null, 'is the test filter for Play Mode, passed to the test run as its argument.', 'unity'),
  row('STUDIO_UNITY_EDITMODE_ARGS', null,
    'is the argument list for the Edit Mode assemblies still to run ("SKIP": none).', 'unity'),
  row('STUDIO_UNITY_QUARANTINE_FILTER', 12,
    'is the test filter ("!A;!B") that leaves the quarantined tests out of every Edit and Play start; the script prints ' +
    '"[quarantine] honoured" when it used it.', 'unity'),
  // The run hints: keys of the "run" object in the STUDIO_ENGINE_TUNE JSON (no variable of their own). A script that uses
  // one echoes its name as written here.
  row('run.lanes', null, 'lists the task ids of the lanes in this run.'),
  row('run.recycle', null,
    'says when to restart the test process: after `after` test groups, or when its memory passes `rssGb` GB; every group ' +
    'result is kept and the run resumes at the next group.'),
  row('run.playParallel', 8,
    'is true when the machine has the room for the two halves of Play (headless and with a graphics device) at once.'),
  row('run.playParts', 8,
    'lists the parts of a Play Mode run that is longer than outputs.playPartMin (20 minutes): start the test process once a ' +
    'part, in order. { run: [class] } runs those classes; the last, { without: [class] }, runs the rest of the selection.'),
  row('run.lockstep', 5,
    'gives the fixed tick (tickHz), the seed and the dev speed of a lockstep run: tests wait in game time, never real time.'),
  row('run.playTier', null,
    'gives the graphics tier of this playthrough (headless, dev or full), its reason and the studio\'s engines.<x>.playTiers ' +
    'profile for it.'),
  row('run.skipCompile', null,
    'is true when this exact tree, engine version and defines compiled green within 6 hours: skip the compile stage and ' +
    'go straight to the tests (sent only once the script echoes run.skipCompile).'),
]);

/** The rows a land script of one engine is sent: every row with no engine, and the rows of that engine. */
export function contractHints({ engine = null } = {}) {
  return CONTRACT.filter((r) => !r.engine || r.engine === engine);
}

/** The line a land script prints: "[land-contract] honours v1: NAME_A, NAME_B" (names sorted). */
export function contractLine(names = []) {
  const list = [...new Set((names || []).map(String).filter(Boolean))].sort();
  return `[land-contract] honours v${CONTRACT_VERSION}: ${list.join(', ')}`;
}

/** The last "[land-contract] honours" line of a run's output: { version, honoured: [names] }, or null. */
export function parseEcho(text) {
  const re = /^\[land-contract\] honours v(\d+):[ \t]*(.*?)[ \t]*\r?$/gm;
  let last = null;
  for (const m of String(text || '').matchAll(re)) last = m;
  if (!last) return null;
  const honoured = last[2].split(',').map((x) => x.trim()).filter(Boolean).sort();
  return { version: Number(last[1]), honoured };
}

/** The sent names no echo honours, sorted. With no echo (null), every sent name is ignored. */
export function hintsIgnored({ sent = [], echo = null } = {}) {
  const honoured = new Set(echo && Array.isArray(echo.honoured) ? echo.honoured : []);
  const names = (sent || []).map((h) => (typeof h === 'string' ? h : h?.name)).filter(Boolean);
  return [...new Set(names)].filter((n) => !honoured.has(n)).sort();
}

/** The STUDIO_* names runner code sets that the table does not hold, sorted (a structural check). */
export function contractGaps({ sets = [] } = {}) {
  const known = new Set(CONTRACT.map((r) => r.name));
  return [...new Set((sets || []).filter((n) => typeof n === 'string' && n.startsWith('STUDIO_') && !known.has(n)))].sort();
}

// ---- what the land script said it honours, kept per engine ----

const ECHO_DAYS = 14;
const SEEN_HOURS = 24;
export const echoFile = (root, engine) => path.join(root, '.studio', 'train', `${engine}-land-contract.json`);

/** The stored record as it is on disk, or null (none or unreadable). */
function storedEcho(root, engine) {
  try {
    return JSON.parse(fs.readFileSync(echoFile(root, engine), 'utf8'));
  } catch (err) {
    if (err.code !== 'ENOENT') console.error(`[land-contract] ${echoFile(root, engine)} could not be read: ${err.message}`);
    return null;
  }
}

/**
 * Keep a land run's echo: { version, honoured, at, seen }. `seen` holds when each name was last echoed, for 24 hours:
 * a run that is cut short prints only its first, shorter echo, and that must not unlearn what a whole run said an
 * hour before. A run that printed no "[land-contract]" line changes nothing; the record ages out after 14 days
 * without a new echo. A record that cannot be written is said on stderr.
 */
export function recordEcho(root, engine, text, { now = Date.now() } = {}) {
  const echo = parseEcho(text);
  if (!echo) return null;
  const at = new Date(now).toISOString();
  const old = storedEcho(root, engine);
  const seen = {};
  for (const [name, when] of Object.entries(old?.version === echo.version && old.seen ? old.seen : {})) {
    if (now - Date.parse(when) < SEEN_HOURS * 3600000) seen[name] = when;
  }
  for (const name of echo.honoured) seen[name] = at;
  const rec = { version: echo.version, honoured: echo.honoured, at, seen };
  try {
    fs.mkdirSync(path.dirname(echoFile(root, engine)), { recursive: true });
    fs.writeFileSync(echoFile(root, engine), `${JSON.stringify(rec)}\n`);
  } catch (err) {
    console.error(`[land-contract] the echo of ${engine}'s land script could not be kept: ${err.message}`);
  }
  return rec;
}

/**
 * The last echo of the engine's land script, or null (none, unreadable, or older than 14 days). `honoured` is that
 * echo's names plus every name another echo of the same version gave in the last 24 hours.
 */
export function lastEcho(root, engine, { now = Date.now() } = {}) {
  const rec = storedEcho(root, engine);
  if (!Array.isArray(rec?.honoured) || !(now - Date.parse(rec.at) < ECHO_DAYS * 86400000)) return null;
  const fresh = Object.entries(rec.seen || {}).filter(([, when]) => now - Date.parse(when) < SEEN_HOURS * 3600000).map(([name]) => name);
  return { ...rec, honoured: [...new Set([...rec.honoured, ...fresh])].sort() };
}

/** Did the land script's last echo say it honours this hint? A feature that needs the script's part turns on by this, not by a switch. */
export const contractHonours = (root, engine, name, o = {}) => Boolean(lastEcho(root, engine, o)?.honoured.includes(name));
