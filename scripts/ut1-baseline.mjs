#!/usr/bin/env node
/**
 * scripts/ut1-baseline.mjs — UT-1 Step 0 & Step 3 (PR-14): records and validates `.studio/ut1-baseline.json`,
 * audits `[RuntimeInitializeOnLoadMethod(RuntimeInitializeLoadType.SubsystemRegistration)]` static resets,
 * and manages the `EnterPlayModeOptions` (`1/3` fast vs `0/0` rollback) toggle in `ProjectSettings/EditorSettings.asset`.
 *   node scripts/ut1-baseline.mjs --validate [file]
 *   node scripts/ut1-baseline.mjs --audit <unityProjectDir>
 *   node scripts/ut1-baseline.mjs --rollback <unityProjectDir>
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { readJson, writeJson } from '../harness/fsafe.mjs';

export const BASELINE_REL = '.studio/ut1-baseline.json';
export const REQUIRED_METRICS = Object.freeze([
  'peakRamGb', 'coldStartSec', 'importSec', 'testWallClockSec', 'buildersBusyPct',
]);
export const STATIC_RESET_TARGETS = Object.freeze([
  { rel: 'Assets/Game/StudioBridge.cs', fields: ['Current', 'StartMode', 'clock', 'source', 'saves', 'actions', 'pauser'] },
  { rel: 'Assets/Game/GameDriver.cs', fields: ['Instance'] },
  { rel: 'Assets/Game/StudioDevSpeed.cs', fields: ['applied'] },
  { rel: 'Assets/Tests/PlayMode/ControlsTests.cs', fields: ['Results'] },
]);

/** Validate a UT-1 Step 0 baseline JSON object. Returns { ok, problems }. */
export function validateBaseline(data) {
  const problems = [];
  if (!data || typeof data !== 'object' || Array.isArray(data)) return { ok: false, problems: ['baseline is not an object'] };
  if (!String(data.recordedAt || '').trim() || Number.isNaN(Date.parse(data.recordedAt))) {
    problems.push('recordedAt must be a valid ISO timestamp');
  }
  if (!String(data.unityVersion || '').trim()) problems.push('unityVersion must be a non-empty string');
  for (const k of REQUIRED_METRICS) {
    const v = data[k];
    if (typeof v !== 'number' || !Number.isFinite(v) || v < 0) problems.push(`${k} must be a finite number >= 0`);
  }
  if (data.buildersBusyPct > 100) problems.push('buildersBusyPct must be <= 100');
  if (data.landP90Gb !== undefined && data.landP90Gb !== null) {
    if (typeof data.landP90Gb !== 'number' || !Number.isFinite(data.landP90Gb) || data.landP90Gb < 0) {
      problems.push('landP90Gb must be a finite number >= 0 when present');
    }
  }
  const v = data.verdicts;
  if (!v || typeof v !== 'object' || !Number.isInteger(v.passed) || !Number.isInteger(v.failed) || v.passed < 0 || v.failed < 0) {
    problems.push('verdicts must be { passed: int >= 0, failed: int >= 0 }');
  }
  return { ok: problems.length === 0, problems };
}

/** Validate and write `.studio/ut1-baseline.json` under `root`. */
export function writeBaseline(root, data) {
  const rec = { recordedAt: new Date().toISOString(), ...data };
  const v = validateBaseline(rec);
  if (!v.ok) return { ok: false, problems: v.problems, file: null };
  const file = path.join(root, BASELINE_REL);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  writeJson(file, rec);
  return { ok: true, problems: [], file, baseline: rec };
}

/** Read `.studio/ut1-baseline.json` under `root`, or null. */
export function readBaseline(root) {
  return readJson(path.join(root, BASELINE_REL), null);
}

/** Read m_EnterPlayModeOptionsEnabled and m_EnterPlayModeOptions from ProjectSettings/EditorSettings.asset. */
export function readEnterPlayModeOptions(projectDir) {
  const file = path.join(projectDir, 'ProjectSettings', 'EditorSettings.asset');
  if (!fs.existsSync(file)) return { exists: false, enabled: 0, options: 0, file };
  const text = fs.readFileSync(file, 'utf8');
  const en = Number((text.match(/^\s*m_EnterPlayModeOptionsEnabled:\s*(\d+)/m) || [])[1]);
  const opt = Number((text.match(/^\s*m_EnterPlayModeOptions:\s*(\d+)/m) || [])[1]);
  return {
    exists: true,
    enabled: Number.isFinite(en) ? en : 0,
    options: Number.isFinite(opt) ? opt : 0,
    fast: en === 1 && opt === 3,
    file,
  };
}

/**
 * Toggle EnterPlayModeOptions in ProjectSettings/EditorSettings.asset:
 * fast=true -> m_EnterPlayModeOptionsEnabled: 1, m_EnterPlayModeOptions: 3 (DisableDomainReload | DisableSceneReload).
 * fast=false (rollback) -> m_EnterPlayModeOptionsEnabled: 0, m_EnterPlayModeOptions: 0 (default full reload).
 */
export function applyEnterPlayModeOptions(projectDir, { fast = true } = {}) {
  const file = path.join(projectDir, 'ProjectSettings', 'EditorSettings.asset');
  if (!fs.existsSync(file)) return { ok: false, why: `EditorSettings.asset not found at ${file}` };
  let text = fs.readFileSync(file, 'utf8');
  const en = fast ? 1 : 0;
  const opt = fast ? 3 : 0;
  text = text.replace(/^(\s*m_EnterPlayModeOptionsEnabled:\s*)\d+/m, `$1${en}`);
  text = text.replace(/^(\s*m_EnterPlayModeOptions:\s*)\d+/m, `$1${opt}`);
  fs.writeFileSync(file, text);
  return { ok: true, file, enabled: en, options: opt, fast };
}

/** Read the rollback switch from studio/game.json (`engines.unity.trim.enterPlayModeFast`, default true). */
export function enterPlayModeConfig(root) {
  const trim = root ? readJson(path.join(root, 'studio', 'game.json'), null)?.engines?.unity?.trim : null;
  const fast = trim && typeof trim === 'object' && trim.enterPlayModeFast === false ? false : true;
  return { fast, rollbackKey: 'engines.unity.trim.enterPlayModeFast' };
}

/**
 * Audit runtime C# static-reset prerequisites before enabling DisableDomainReload.
 * Returns { ok, checked, problems }.
 */
export function auditStaticResets(projectDir) {
  const problems = [];
  const checked = [];
  const attrRe = /\[RuntimeInitializeOnLoadMethod\s*\(\s*RuntimeInitializeLoadType\.SubsystemRegistration\s*\)\]/;
  for (const target of STATIC_RESET_TARGETS) {
    const abs = path.join(projectDir, target.rel);
    if (!fs.existsSync(abs)) { problems.push(`${target.rel}: file missing`); continue; }
    const text = fs.readFileSync(abs, 'utf8');
    const hasAttr = attrRe.test(text);
    const missingFields = target.fields.filter((f) => !new RegExp(`\\b${f}\\b\\s*=|\\b${f}\\.Clear\\s*\\(`).test(text));
    checked.push({ file: target.rel, hasAttr, missingFields });
    if (!hasAttr) problems.push(`${target.rel}: missing [RuntimeInitializeOnLoadMethod(RuntimeInitializeLoadType.SubsystemRegistration)]`);
    else if (missingFields.length) problems.push(`${target.rel}: static reset does not clear ${missingFields.join(', ')}`);
  }
  return { ok: problems.length === 0, checked, problems };
}

function main() {
  const argv = process.argv.slice(2);
  const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
  if (argv.includes('--audit')) {
    const proj = path.resolve(argv[argv.indexOf('--audit') + 1] || path.join(root, 'engine', '_unity'));
    const r = auditStaticResets(proj);
    console.log(JSON.stringify(r, null, 2));
    process.exit(r.ok ? 0 : 1);
  }
  if (argv.includes('--rollback')) {
    const proj = path.resolve(argv[argv.indexOf('--rollback') + 1] || path.join(root, 'engine', '_unity'));
    const r = applyEnterPlayModeOptions(proj, { fast: false });
    console.log(JSON.stringify(r));
    process.exit(r.ok ? 0 : 1);
  }
  if (argv.includes('--validate')) {
    const file = path.resolve(argv[argv.indexOf('--validate') + 1] || path.join(root, BASELINE_REL));
    const data = readJson(file, null);
    const r = validateBaseline(data);
    console.log(JSON.stringify(r, null, 2));
    process.exit(r.ok ? 0 : 1);
  }
  console.log('Usage: node scripts/ut1-baseline.mjs --validate [file] | --audit <proj> | --rollback <proj>');
}

if (process.argv[1] && path.resolve(process.argv[1]) === path.resolve(fileURLToPath(import.meta.url))) main();
