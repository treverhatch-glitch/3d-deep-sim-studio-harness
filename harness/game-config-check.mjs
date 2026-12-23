#!/usr/bin/env node
/**
 * harness/game-config-check.mjs — checkGameConfig(json) -> { errors, warnings } for studio/game.json. A key whose name
 * starts with `_` (at any depth: `_patch_notes`, `_comment`) is a comment: never read, never a warning. An unknown
 * top-level key, or an unknown key inside a section with a known-keys list (SECTIONS), is a warning for this release
 * ("this will be an error in the next release"); `"config": { "strict": true }` makes it an error now. The known keys
 * are what the harness reads (KNOWN_TOP) plus what the fragments in harness/config-schemas/ own; a fragment's own
 * problem with a value is an error. An unknown key under engines.unity is always an error, with the nearest known name
 * (the list: config-schemas/engine-unity.mjs and the engines.* keys of the other fragments). Called by
 * `npm run preflight`, never on each read of the file.
 *   node harness/game-config-check.mjs [<game.json> | <studio root>] [--json]     exit 1 on an error
 * No studio/game.json: one line; exit 1 when a path was given or the studio has a game, else 0.
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { registryReportSync } from './config-registry.mjs';
import { ENGINE_UNITY_KEYS, ENGINE_UNITY_UNREAD } from './config-schemas/engine-unity.mjs';

/** The top-level keys the harness reads from studio/game.json (the Wave 2 sections included). */
export const KNOWN_TOP = Object.freeze([
  'game', 'cartridge', 'name', 'since', 'by', 'engines', 'native', 'assets', 'machine', 'disk', 'janitor', 'daemon', 'dispatcher', 'watch',
  'stats', 'worktreeCache', 'outside', 'report', 'task', 'perfTests', 'practices', 'tester', 'visualPaths', 'visualStrict',
  'pipeline', 'budget', 'routing', 'roles', 'config', 'play', 'visual', 'world', 'dispatch', 'jobs', 'statsTick',
  'gates', 'kickoff', // Wave 4 (PR-01 gates.strictStopGate, PR-05 kickoff.requireSignedV2)
]);

/** Sections with a known-keys list: an unknown key inside one warns like an unknown top-level key. */
export const SECTIONS = Object.freeze({
  roles: ['compact', 'shadow'],
  gates: ['strictStopGate'],
  config: ['strict'],
  dispatcher: ['name', 'cronPeriodMin', 'watchdog', 'authority', 'requeueAfterMin'],
});

const isObj = (v) => v && typeof v === 'object' && !Array.isArray(v);
export const isCommentKey = (k) => String(k).startsWith('_');
const later = 'this will be an error in the next release';

/** How many single-letter inserts, drops, changes or swaps turn a into b. */
function editDistance(a, b) {
  const d = Array.from({ length: a.length + 1 }, (_, i) => [i, ...Array(b.length).fill(0)]);
  for (let j = 0; j <= b.length; j++) d[0][j] = j;
  for (let i = 1; i <= a.length; i++) {
    for (let j = 1; j <= b.length; j++) {
      d[i][j] = Math.min(d[i - 1][j] + 1, d[i][j - 1] + 1, d[i - 1][j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1));
      if (i > 1 && j > 1 && a[i - 1] === b[j - 2] && a[i - 2] === b[j - 1]) d[i][j] = Math.min(d[i][j], d[i - 2][j - 2] + 1);
    }
  }
  return d[a.length][b.length];
}

/** The known name closest to a typo (letter case aside), or '' when none is near enough to be what was meant. */
function nearest(word, known) {
  const w = word.toLowerCase();
  const [best] = known.map((k) => [editDistance(w, k.toLowerCase()), k]).sort((a, b) => a[0] - b[0] || a[1].localeCompare(b[1]));
  return best && best[0] <= Math.max(1, Math.floor(word.length / 3)) ? best[1] : '';
}

/** Every name known under engines.unity: the harness's own list and what other fragments own there. */
export function engineUnityKeys(registry = null) {
  const owned = (registry?.fragments || []).flatMap((f) => f.keys || []).map((k) => /^engines\.(?:unity|\*)\.([^.]+)/.exec(k)?.[1]);
  const always = ['accelerator', 'cache', 'landRecords', 'mcp', 'playtest', 'rules', 'trim', 'twoPhase'];
  return [...new Set([...ENGINE_UNITY_KEYS, ...always, ...owned.filter(Boolean)])].sort();
}

const ENGINE_NAMES = ['unity', 'godot', 'unreal'];

/** Every name rulesConfig (harness/engine-rules.mjs) and the rules tools read under engines.unity.rules. */
const RULES_KEYS = Object.freeze(['ahead', 'build', 'byName', 'env', 'first', 'focus', 'guard', 'ignore', 'infra', 'inputs', 'inputsIgnore',
  'inputsWritten', 'keyEnv', 'landGate', 'lfs', 'limits', 'long', 'maxLanes', 'memory', 'paths', 'peak', 'pins', 'quarantineFilter',
  'ratchets', 'shards', 'share', 'slow', 'test', 'testAfterBuild', 'timedOutTtlMin', 'timeoutMin', 'times']);

/** One error per unknown key of engines.unity, and per engine whose name is nearly one; a warning for a name only test fixtures write. */
function engineKeyProblems(json, registry) {
  const u = json.engines?.unity;
  const errors = Object.keys(isObj(json.engines) ? json.engines : {}).filter((k) => !ENGINE_NAMES.includes(k) && nearest(k, ENGINE_NAMES))
    .map((k) => `studio/game.json: engines.${k} is no engine; did you mean ${nearest(k, ENGINE_NAMES)}?`);
  const warnings = [];
  if (!isObj(u)) return { errors, warnings };
  const known = engineUnityKeys(registry);
  for (const k of Object.keys(u)) {
    if (isCommentKey(k) || known.includes(k)) continue;
    const at = `studio/game.json: engines.unity.${k}`;
    if (Object.hasOwn(ENGINE_UNITY_UNREAD, k)) {
      const where = ENGINE_UNITY_UNREAD[k];
      warnings.push(`${at} is not read by the harness${where ? ` (the setting is engines.unity.${where})` : ''}`);
      continue;
    }
    const near = nearest(k, known);
    errors.push(`${at} is not a setting${near ? `; did you mean ${near}?` : ''}`);
  }
  for (const k of Object.keys(isObj(u.rules) ? u.rules : {})) {
    if (isCommentKey(k) || RULES_KEYS.includes(k)) continue;
    const near = nearest(k, RULES_KEYS);
    errors.push(`studio/game.json: engines.unity.rules.${k} is not a setting${near ? `; did you mean ${near}?` : ''}: the rules check would run without it`);
  }
  return { errors, warnings };
}

/**
 * { errors, warnings }: one line per unknown key; with config.strict true they are errors. Comment keys are skipped.
 * registry (harness/config-registry.mjs's report, optional): its topKeys are known, its problems and error are errors.
 */
export function checkGameConfig(json, registry = null) {
  const errors = [...(registry?.error ? [registry.error] : []), ...(registry?.problems || [])].map((p) => `studio/game.json: ${p}`);
  const unknown = [];
  const fromFragments = registry?.topKeys || [];
  if (!isObj(json)) return { errors: ['studio/game.json is not a JSON object'], warnings: [] };
  for (const [k, v] of Object.entries(json)) {
    if (isCommentKey(k)) continue;
    if (!KNOWN_TOP.includes(k) && !fromFragments.includes(k)) { unknown.push(k); continue; }
    const known = SECTIONS[k];
    if (!known || !isObj(v)) continue;
    for (const sub of Object.keys(v)) if (!isCommentKey(sub) && !known.includes(sub)) unknown.push(`${k}.${sub}`);
  }
  const strict = isObj(json.config) && json.config.strict === true;
  const lines = unknown.map(
    (k) => `studio/game.json: unknown key "${k}"${strict ? ' (config.strict is on)' : `: ${later}`}`,
  );
  const engine = engineKeyProblems(json, registry);
  errors.push(...engine.errors);
  return strict ? { errors: [...errors, ...lines], warnings: engine.warnings } : { errors, warnings: [...lines, ...engine.warnings] };
}

/** The check of the file at root (or of `file`): { exists, errors, warnings }. An unreadable file is one error. */
export function checkGameConfigFile(root, file = null) {
  const f = file || path.join(root, 'studio', 'game.json');
  if (!fs.existsSync(f)) return { exists: false, errors: [], warnings: [] };
  let json;
  try { json = JSON.parse(fs.readFileSync(f, 'utf8').replace(/^\uFEFF/, '')); } catch (e) {
    return { exists: true, errors: [`studio/game.json is not valid JSON: ${e.message}`], warnings: [] };
  }
  return { exists: true, ...checkGameConfig(json, registryReportSync({ file: f })) };
}

/** Preflight rows ({ level, label, detail }) for the file at root: a fail per error, a warn per warning. */
export function gameConfigRows(root) {
  const r = checkGameConfigFile(root);
  const one = (level) => (label) => ({ level, label, detail: '' });
  return [...r.errors.map(one('fail')), ...r.warnings.map(one('warn'))];
}

/** Does the studio at root hold a game: a cartridge that is not a template, or engine/<game>/? */
function hasGame(root) {
  const dirs = (d) => {
    try {
      return fs.readdirSync(path.join(root, d), { withFileTypes: true }).filter((e) => e.isDirectory()).map((e) => e.name);
    } catch { return []; }
  };
  return dirs('cartridges').some((n) => n !== '_template' && n !== 'example-sim') || dirs('engine').some((n) => !n.startsWith('_'));
}

function main() {
  const given = process.argv.slice(2).find((a) => !a.startsWith('--')) || null;
  const isDir = Boolean(given) && fs.existsSync(given) && fs.statSync(given).isDirectory();
  const root = isDir ? path.resolve(given) : process.cwd();
  const file = given && !isDir ? path.resolve(given) : path.join(root, 'studio', 'game.json');
  const r = checkGameConfigFile(root, file);
  const missing = r.exists ? '' : `${file} does not exist: there are no game settings to check`;
  if (process.argv.includes('--json')) console.log(JSON.stringify(r));
  else for (const l of [...r.errors.map((e) => `ERROR ${e}`), ...r.warnings.map((w) => `WARN ${w}`)]) console.error(l);
  if (missing) console.error(missing);
  process.exitCode = r.errors.length || (missing && (given || hasGame(root))) ? 1 : 0;
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) main();
