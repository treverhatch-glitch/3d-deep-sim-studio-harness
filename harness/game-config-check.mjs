#!/usr/bin/env node
/**
 * harness/game-config-check.mjs — checkGameConfig(json) -> { errors, warnings } for studio/game.json. A key whose name
 * starts with `_` (at any depth: `_patch_notes`, `_comment`) is a comment: never read, never a warning. An unknown
 * top-level key, or an unknown key inside a section with a known-keys list (SECTIONS), is a warning for this release
 * ("this will be an error in the next release"); `"config": { "strict": true }` makes it an error now. The known keys
 * are what the harness reads (KNOWN_TOP) plus what the fragments in harness/config-schemas/ own; a fragment's own
 * problem with a value is an error. Called by `npm run preflight`, never on each read of the file.
 *   node harness/game-config-check.mjs [--json]     exit 1 on an error
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { registryReportSync } from './config-registry.mjs';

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
  config: ['strict'],
  dispatcher: ['name', 'cronPeriodMin', 'watchdog', 'authority', 'requeueAfterMin'],
});

const isObj = (v) => v && typeof v === 'object' && !Array.isArray(v);
export const isCommentKey = (k) => String(k).startsWith('_');
const later = 'this will be an error in the next release';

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
  return strict ? { errors: [...errors, ...lines], warnings: [] } : { errors, warnings: lines };
}

/** The check of the file at root: { exists, errors, warnings }. An unreadable file is one error. */
export function checkGameConfigFile(root) {
  const f = path.join(root, 'studio', 'game.json');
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

function main() {
  const r = checkGameConfigFile(process.cwd());
  if (process.argv.includes('--json')) console.log(JSON.stringify(r));
  else for (const l of [...r.errors.map((e) => `ERROR ${e}`), ...r.warnings.map((w) => `WARN ${w}`)]) console.error(l);
  process.exitCode = r.errors.length ? 1 : 0;
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) main();
