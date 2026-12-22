#!/usr/bin/env node
/**
 * scripts/ut1-baseline.mjs: the Unity speed baseline (.studio/ut1-baseline.json) and fast Enter Play Mode's two safety parts:
 * auditStaticResets (every mutable static a play session could leave behind is reset at SubsystemRegistration) and the
 * EditorSettings switch. enterPlayModeGate is the Unity gate's one call for both; engines.unity.trim.enterPlayModeFast
 * false puts the domain reload back.
 *   node scripts/ut1-baseline.mjs --validate [file] | --audit <unityProjectDir> | --rollback <unityProjectDir>
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { readJson, writeAtomic, writeJson } from '../harness/fsafe.mjs';
import { scanStatics } from './unity-statics.mjs';

export const BASELINE_REL = '.studio/ut1-baseline.json';
export const REQUIRED_METRICS = Object.freeze([
  'peakRamGb', 'coldStartSec', 'importSec', 'testWallClockSec', 'buildersBusyPct',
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
  for (const [key, v] of [['m_EnterPlayModeOptionsEnabled', en], ['m_EnterPlayModeOptions', opt]]) {
    const re = new RegExp(`^(\\s*${key}:[ \\t]*)\\d+`, 'm');
    if (!re.test(text)) return { ok: false, why: `${file} has no ${key} line` };
    text = text.replace(re, `$1${v}`);
  }
  try { writeAtomic(file, text, { strict: true }); } catch (e) { return { ok: false, why: `${file} was not written: ${e.message}` }; }
  return { ok: true, file, enabled: en, options: opt, fast };
}

/** Read the rollback switch from studio/game.json (`engines.unity.trim.enterPlayModeFast`, default true). */
export function enterPlayModeConfig(root) {
  const trim = root ? readJson(path.join(root, 'studio', 'game.json'), null)?.engines?.unity?.trim : null;
  const fast = trim && typeof trim === 'object' && trim.enterPlayModeFast === false ? false : true;
  return { fast, rollbackKey: 'engines.unity.trim.enterPlayModeFast' };
}

/**
 * Every mutable static of the project's play-time C# (Assets/ and embedded Packages/, not Editor or EditMode code) that no
 * SubsystemRegistration reset puts back. { ok, checked: files read, statics, problems }. A project with no C# is a problem:
 * nothing was checked. A static kept on purpose carries `// static-ok: <why>` on its line.
 */
export function auditStaticResets(projectDir) {
  let r;
  try { r = scanStatics(projectDir); } catch (e) {
    return { ok: false, checked: 0, statics: 0, problems: [`the C# could not be read: ${e.message}`] };
  }
  const how = 'a [RuntimeInitializeOnLoadMethod(RuntimeInitializeLoadType.SubsystemRegistration)] method must set it';
  const problems = r.statics.filter((x) => !x.reset).map((x) => `${x.file}:${x.line}: static ${x.type}.${x.name} is never reset (${how})`);
  if (!r.files) problems.push(`no play-time C# found under ${projectDir}`);
  return { ok: problems.length === 0, checked: r.files, statics: r.statics.length, problems };
}

/**
 * The Unity gate's call, before an editor starts. Fast mode on: the audit must pass. Off (engines.unity.trim
 * .enterPlayModeFast false): the two EditorSettings values go back to a full reload when they are not. A project without
 * fast mode in its settings has nothing to check. { ok, fast, applied, problems }.
 */
export function enterPlayModeGate({ root, projectDir }) {
  const want = enterPlayModeConfig(root).fast;
  const now = readEnterPlayModeOptions(projectDir);
  const out = (problems, applied = false) => ({ ok: problems.length === 0, fast: want && now.enabled === 1, applied, problems });
  if (!now.exists || now.enabled !== 1) return out([]);
  if (want) return out(auditStaticResets(projectDir).problems);
  const r = applyEnterPlayModeOptions(projectDir, { fast: false });
  return out(r.ok ? [] : [r.why], r.ok);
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
