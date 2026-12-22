/**
 * harness/unity-craft.mjs — what a Unity project must hold before an editor opens it, read as text (no .NET, no editor):
 * one render pipeline, Linear color, packages that ship with the pinned editor, a 2D or 3D renderer to match the game's
 * dimension with the rules of that dimension, a boot scene at build index 0, a mixer a built player can load, and the
 * look-dev ceilings (pipelines/unity-validation/adapters/unity-2d.mjs, unity-lookdev.mjs). unityStaticStage runs all on one
 * folder (the shipped template or a game's own project); scripts/check-engine.mjs and check-unity-template.mjs call it.
 */
import fs from 'node:fs';
import path from 'node:path';
import { auditCaptures } from './audio-gate.mjs';
import { checkSystemOwnership } from '../scripts/check-system-ownership.mjs';
import { importSettings, textureRuleFor } from './asset-intake.mjs';
import { dimensionRules } from './pipelines/unity-validation/adapters/unity-2d.mjs';
import { animRules } from './pipelines/unity-validation/adapters/unity-anim.mjs';
import { levelRules } from './pipelines/unity-validation/adapters/unity-level.mjs';
import { lookDevRules } from './pipelines/unity-validation/adapters/unity-lookdev.mjs';

export const URP_PKG = 'com.unity.render-pipelines.universal';
export const HDRP_PKG = 'com.unity.render-pipelines.high-definition';
export const PIPELINES = Object.freeze(['URP', 'HDRP']);
export const DIMENSIONS = Object.freeze(['2d', '2.5d', '3d']);
export const FLAT_PACKAGES = Object.freeze({ 'com.unity.2d.sprite': '1.0.0', 'com.unity.2d.tilemap': '1.0.0' });
export const SORTING_LAYERS = Object.freeze(['Background', 'Terrain', 'Props', 'Entities', 'VFX', 'UI']);
/** The guid of the script behind each renderer data asset (fixed in the URP package across versions). */
export const RENDERER_SCRIPTS = Object.freeze({
  '11145981673336645838492a2d98e247': '2d',
  de640fe3d0db1804a85f9fc8f5cadab6: '3d',
});
/** Scenes that exist for tests and look-dev: the game does not boot in them, so a build must not start there. */
export const TEST_SCENES = Object.freeze(['StudioTestWorld', 'GoldenLookDev', 'GoldenLookDev2D']);
/** The render pipeline line each editor line ships with (URP, HDRP and their core package share it). */
export const EDITOR_PACKAGES = Object.freeze({
  '2022.3': '14.0', '6000.0': '17.0', '6000.1': '17.1', '6000.2': '17.2', '6000.3': '17.3', '6000.4': '17.4', '6000.5': '17.5',
  '6000.6': '17.6', '6000.7': '17.7',
});

export const DEFAULT_VISUAL_BUDGETS = Object.freeze({
  URP: Object.freeze({ p95FrameMs: 16.6, drawCalls: 1500, textureVramMB: 2048 }),
  HDRP: Object.freeze({ p95FrameMs: 16.6, drawCalls: 2500, textureVramMB: 4096 }),
});

/** A file's text, or null when it does not exist; any other read error throws. */
const readText = (f) => {
  try { return fs.readFileSync(f, 'utf8').replace(/^\uFEFF/, ''); } catch (err) {
    if (err.code === 'ENOENT' || err.code === 'ENOTDIR') return null;
    throw err;
  }
};
const lineOf = (v) => (String(v || '').match(/^v?(\d+\.\d+)/) || [])[1] || null;
const is2D = (dimension) => dimension === '2d' || dimension === '2.5d';

function manifestDeps(unityDir) {
  const text = readText(path.join(unityDir, 'Packages', 'manifest.json'));
  if (!text) return null;
  try { return JSON.parse(text)?.dependencies || {}; } catch { return null; }
}

function filesUnder(dir, keep, out = []) {
  if (!fs.existsSync(dir)) return out;
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    const p = path.join(dir, e.name);
    if (e.name.endsWith('~')) continue; // Unity does not import it
    if (e.isDirectory()) filesUnder(p, keep, out);
    else if (keep(e.name)) out.push(p);
  }
  return out;
}

/** The game's own choices from studio/game.json: { dimension, expectedPipeline, problems }. No file: the defaults. */
export function craftConfig(root) {
  const text = readText(path.join(root, 'studio', 'game.json'));
  if (text === null) return { dimension: '3d', expectedPipeline: null, problems: [] };
  let cfg;
  try { cfg = JSON.parse(text); } catch (err) {
    return { dimension: '3d', expectedPipeline: null, problems: [`studio/game.json is not valid JSON: ${err.message}`] };
  }
  const dimension = cfg?.dimension ?? '3d';
  const problems = DIMENSIONS.includes(dimension) ? [] : [
    `studio/game.json dimension "${dimension}" is not one of ${DIMENSIONS.join(', ')}`,
  ];
  return { dimension: problems.length ? '3d' : dimension, expectedPipeline: cfg?.renderPipeline ?? null, problems, game: cfg };
}

/** The editor line in ProjectVersion.txt against the render pipeline package in the manifest: { ok, problems, warnings }. */
export function editorPackageDrift(unityDir) {
  const out = (problems, warnings = []) => ({ ok: problems.length === 0, problems, warnings });
  const versionText = readText(path.join(unityDir, 'ProjectSettings', 'ProjectVersion.txt')) || '';
  const version = (versionText.match(/^m_EditorVersion:\s*(\S+)/m) || [])[1];
  if (!version) return out(['ProjectSettings/ProjectVersion.txt is missing or names no editor version']);
  const deps = manifestDeps(unityDir);
  if (!deps) return out(['Packages/manifest.json is missing or not valid JSON']);
  const want = EDITOR_PACKAGES[lineOf(version)];
  if (!want) return out([], [
    `editor ${version} is not in EDITOR_PACKAGES (harness/unity-craft.mjs): its package versions are not checked`,
  ]);
  const problems = [];
  const warnings = [];
  for (const pkg of [URP_PKG, HDRP_PKG, 'com.unity.render-pipelines.core']) {
    if (!deps[pkg]) continue;
    const has = lineOf(deps[pkg]);
    if (!has) warnings.push(`${pkg} is "${deps[pkg]}", not a version: it is not checked against editor ${version}`);
    else if (has !== want) {
      problems.push(`Packages/manifest.json pins ${pkg} ${deps[pkg]}, but ProjectVersion.txt is ${version}, which ships ${want}.x:`
        + ` pin ${want}.0, or move the project to the editor that ships ${has}`);
    }
  }
  return out(problems, warnings);
}

/** The installed editor against the pinned one: { level: 'ok'|'warn', why }. Never blocks: it tells the operator what to do. */
export function liveEditorDrift({ pinned, live } = {}) {
  if (!pinned || !live) return { level: 'warn',
    why: `editor versions are not both known (pinned ${pinned || '?'}, installed ${live || '?'})` };
  if (pinned === live) return { level: 'ok', why: `the installed editor is the pinned ${pinned}` };
  const why = `the project is pinned to ${pinned} and the installed editor is ${live}: opening it there rewrites ProjectVersion.txt,`
    + ' the package lock and project settings. Run it on a disposable shadow copy (never the lane or main checkout),'
    + ' or install the pinned editor';
  return { level: 'warn', why };
}

/** Which renderer the project draws with: '2d', '3d', or null with why (nothing assigned, or a script not known here). */
export function rendererKind(unityDir) {
  const gs = readText(path.join(unityDir, 'ProjectSettings', 'GraphicsSettings.asset')) || '';
  const rpGuid = (gs.match(/^\s*m_CustomRenderPipeline:.*\bguid:\s*([0-9a-f]{32})/m) || [])[1];
  if (!rpGuid) return { kind: null,
    why: 'ProjectSettings/GraphicsSettings.asset assigns no render pipeline asset (m_CustomRenderPipeline)' };
  const metas = filesUnder(path.join(unityDir, 'Assets'), (n) => n.endsWith('.asset.meta'));
  const assetOf = (guid) => {
    const m = metas.find((f) => (readText(f) || '').includes(`guid: ${guid}`));
    return m ? readText(m.slice(0, -'.meta'.length)) : null;
  };
  const rp = assetOf(rpGuid);
  if (!rp) return { kind: null, why: `the render pipeline asset (guid ${rpGuid}) is not under Assets/` };
  const first = (rp.match(/^\s*m_RendererDataList:\s*\r?\n\s*-\s*\{.*?guid:\s*([0-9a-f]{32})/m) || [])[1];
  const data = first ? assetOf(first) : null;
  if (!data) return { kind: null, why: 'the render pipeline asset\'s first renderer (m_RendererDataList) is not under Assets/' };
  const script = (data.match(/^\s*m_Script:.*\bguid:\s*([0-9a-f]{32})/m) || [])[1];
  const kind = RENDERER_SCRIPTS[script] || null;
  return { kind, why: kind ? '' : `the first renderer's script (guid ${script || 'none'}) is not a known renderer` };
}

/**
 * What a 2D or 2.5D project needs, and what a 3D one must not have: { ok, dimension, problems }. A 2.5D game is flat cards
 * in a 3D world: the sprite packages and layers of a 2D one, drawn by the 3D renderer with its lights and shadows.
 */
export function checkDimension(unityDir, dimension = '3d') {
  const problems = [];
  const r = rendererKind(unityDir);
  if (!is2D(dimension)) {
    if (r.kind === '2d') problems.push('studio/game.json dimension is "3d" but the first renderer is a 2D Renderer Data asset');
    return { ok: problems.length === 0, dimension, problems };
  }
  const fix = `node scripts/scaffold-unity-systems.mjs --name <game> writes it for a ${dimension} game`;
  const deps = manifestDeps(unityDir) || {};
  for (const [pkg, v] of Object.entries(FLAT_PACKAGES)) {
    if (!deps[pkg]) problems.push(`Packages/manifest.json lacks ${pkg} (${v}), which a ${dimension} game needs: ${fix}`);
  }
  const want = dimension === '2d' ? '2d' : '3d';
  if (r.kind !== want) {
    const found = r.why || `found the ${r.kind} one`;
    problems.push(`a ${dimension} game needs a ${want.toUpperCase()} Renderer Data asset first in the pipeline's renderer list`
      + ` (${found}): ${fix}`);
  }
  const tags = readText(path.join(unityDir, 'ProjectSettings', 'TagManager.asset')) || '';
  const have = [...tags.matchAll(/^\s*- name:[ \t]*(.+?)\s*$/gm)].map((m) => m[1]);
  const missing = SORTING_LAYERS.filter((l) => !have.includes(l));
  if (missing.length) problems.push(`ProjectSettings/TagManager.asset lacks the sorting layer(s) ${missing.join(', ')}`);
  return { ok: problems.length === 0, dimension, problems };
}

/** The scenes in EditorBuildSettings.asset in order: [{ enabled, path, guid }]; null when there is no such file. */
export function buildScenes(unityDir) {
  const text = readText(path.join(unityDir, 'ProjectSettings', 'EditorBuildSettings.asset'));
  if (text === null) return null;
  const body = (text.match(/^\s*m_Scenes:[^\n]*\n([\s\S]*?)(?=^ {2}\w)/m) || [])[1] || '';
  return body.split(/^\s*- (?=enabled:)/m).slice(1).map((b) => ({
    enabled: /^enabled:\s*1/.test(b),
    path: (b.match(/^\s*path:\s*(.+?)\s*$/m) || [])[1] || '',
    guid: (b.match(/^\s*guid:\s*([0-9a-f]{32})/m) || [])[1] || '',
  }));
}

/** The scene a built player starts in must exist and be one the game boots in: { ok, boot, problems, warnings }. */
export function checkBuildScenes(unityDir) {
  const scenes = buildScenes(unityDir);
  const on = (scenes || []).filter((s) => s.enabled);
  if (!on.length) {
    return { ok: true, boot: null, problems: [],
      warnings: ['EditorBuildSettings lists no enabled scene: the build script chooses the boot scene'] };
  }
  const problems = [];
  const boot = on[0].path;
  const driver = readText(path.join(unityDir, 'Assets', 'Game', 'GameDriver.cs')) || '';
  const refused = [...driver.matchAll(/string\.Equals\(\s*scene\s*,\s*"([^"]+)"/g)].map((m) => m[1]);
  const name = path.posix.basename(boot, '.unity').toLowerCase();
  if ([...TEST_SCENES, ...refused].some((t) => t.toLowerCase() === name)) {
    problems.push(`build scene 0 is ${boot}, where the game does not boot: a built player would start no game.`
      + ' List the boot scene first');
  }
  for (const s of on) {
    const f = path.join(unityDir, s.path);
    if (!fs.existsSync(f)) { problems.push(`EditorBuildSettings lists ${s.path}, which does not exist`); continue; }
    const meta = readText(`${f}.meta`);
    if (meta && s.guid && !meta.includes(`guid: ${s.guid}`))
      problems.push(`EditorBuildSettings gives ${s.path} a guid its .meta does not have`);
  }
  return { ok: problems.length === 0, boot, problems, warnings: [] };
}

/** The audio module is in the manifest, and a mixer the capture runner loads by name sits in a Resources folder. */
export function checkUnityAudio(unityDir) {
  const problems = [];
  const audioDir = path.join(unityDir, 'Assets', 'Audio');
  const mixers = filesUnder(path.join(unityDir, 'Assets'), (n) => n.endsWith('.mixer'));
  if (!fs.existsSync(audioDir) && !mixers.length) return { ok: true, problems };
  const deps = manifestDeps(unityDir) || {};
  if (!deps['com.unity.modules.audio'])
    problems.push('Packages/manifest.json lacks com.unity.modules.audio (AudioMixer and AudioSource need it)');
  for (const f of filesUnder(audioDir, (n) => n.endsWith('.cs'))) {
    for (const m of (readText(f) || '').matchAll(/Resources\.Load<AudioMixer>\("([^"]+)"\)/g)) {
      const want = path.join('Resources', `${m[1]}.mixer`);
      const found = mixers.find((x) => x.endsWith(path.sep + want));
      if (!found) {
        problems.push(`${path.basename(f)} loads the mixer "${m[1]}" by name, but no Resources/${m[1]}.mixer is under Assets/:`
          + ' null in a built player');
      } else if (!fs.existsSync(`${found}.meta`)) problems.push(`${m[1]}.mixer has no .meta beside it`);
    }
  }
  return { ok: problems.length === 0, problems };
}

/** Check Packages/manifest.json single-pipeline lock (URP ^ HDRP) and ProjectSettings.asset Linear color space. */
export function checkUnityManifestAndColorSpace(unityDir, { expectedPipeline = null } = {}) {
  const problems = [];
  const mfPath = path.join(unityDir, 'Packages', 'manifest.json');
  const mfText = readText(mfPath);
  let pipeline = 'none';
  if (!mfText) {
    problems.push('Packages/manifest.json is missing');
  } else {
    let deps = {};
    try { deps = JSON.parse(mfText)?.dependencies || {}; } catch {
      problems.push('Packages/manifest.json is not valid JSON');
    }
    const hasUrp = Boolean(deps[URP_PKG]);
    const hasHdrp = Boolean(deps[HDRP_PKG]);
    if (hasUrp && hasHdrp) {
      pipeline = 'both';
      problems.push(`Packages/manifest.json pins both ${URP_PKG} and ${HDRP_PKG} (single-pipeline lock violated)`);
    } else if (!hasUrp && !hasHdrp) {
      pipeline = 'none';
      problems.push(`Packages/manifest.json pins neither ${URP_PKG} nor ${HDRP_PKG} (single-pipeline lock violated)`);
    } else {
      pipeline = hasUrp ? 'URP' : 'HDRP';
    }
    if (expectedPipeline && pipeline !== 'none' && pipeline !== 'both'
        && String(expectedPipeline).toUpperCase() !== pipeline) {
      problems.push(`Packages/manifest.json pipeline (${pipeline}) disagrees with expected renderPipeline (${expectedPipeline})`);
    }
  }
  const psPath = path.join(unityDir, 'ProjectSettings', 'ProjectSettings.asset');
  const psText = readText(psPath);
  let colorSpace = 'unknown';
  if (!psText) {
    problems.push('ProjectSettings/ProjectSettings.asset is missing');
  } else {
    const m = psText.match(/^\s*m_ActiveColorSpace:\s*(\d+)/m);
    if (!m || Number(m[1]) !== 1) {
      colorSpace = m && Number(m[1]) === 0 ? 'Gamma' : 'unset (defaults to Gamma)';
      problems.push(`ProjectSettings/ProjectSettings.asset color space is ${colorSpace}: set m_ActiveColorSpace: 1 (Linear)`);
    } else {
      colorSpace = 'Linear';
    }
  }
  return { ok: problems.length === 0, pipeline, colorSpace, problems };
}

/**
 * Every static check on one Unity project: { ok, problems, warnings, notes }. root is the studio whose game.json and
 * captured sounds count; the shipped template passes config itself. refs: unity-level.mjs commitRefs, when the folder has
 * only a commit's text. Text only, so it runs with neither .NET nor an editor.
 */
export function unityStaticStage(unityDir, { root = null, config = null, refs = null } = {}) {
  const cfg = config || (root ? craftConfig(root) : { dimension: '3d', expectedPipeline: null, problems: [] });
  const craft = checkUnityManifestAndColorSpace(unityDir, { expectedPipeline: cfg.expectedPipeline });
  const drift = editorPackageDrift(unityDir);
  const scenes = checkBuildScenes(unityDir);
  const own = checkSystemOwnership(unityDir);
  const caps = root ? auditCaptures(root) : { status: 'skipped', why: 'no studio folder given', problems: [] };
  const flat = craft.pipeline === 'HDRP'
    ? { problems: is2D(cfg.dimension) ? [`a ${cfg.dimension} game needs URP: HDRP draws no 2D renderer and no card shader`] : [] }
    : checkDimension(unityDir, cfg.dimension);
  const settings = root ? importSettings(root) : null;
  const rules = dimensionRules(unityDir, { dimension: cfg.dimension, game: cfg.game,
    testScenes: TEST_SCENES, ruleFor: settings && ((p) => textureRuleFor(settings, p)) });
  const look = lookDevRules(unityDir, cfg.game, { root });
  const anim = animRules(unityDir, { game: cfg.game, refs });
  const level = levelRules(unityDir, { dimension: cfg.dimension, game: cfg.game, root, refs });
  const tag = (id, list) => (list || []).map((p) => `${id}: ${p}`);
  const problems = [...tag('config', cfg.problems), ...tag('craft', craft.problems), ...tag('packages', drift.problems),
    ...tag('dimension', [...flat.problems, ...rules]), ...tag('look-dev', look.problems),
    ...tag('animation', anim.problems), ...tag('level', level.problems), ...tag('build-scenes', scenes.problems),
    ...tag('audio', checkUnityAudio(unityDir).problems),
    ...tag('audio-captures', caps.problems), ...tag('ownership', own.problems)];
  const warnings = [...tag('packages', drift.warnings), ...tag('build-scenes', scenes.warnings),
    ...tag('look-dev', look.warnings), ...tag('animation', anim.warnings),
    ...tag('level', level.warnings), ...tag('ownership', own.warnings)];
  const notes = [`pipeline ${craft.pipeline}, color ${craft.colorSpace}, dimension ${cfg.dimension},`
    + ` boot scene ${scenes.boot || 'from the build script'}, ${own.assemblies} assemblies`,
  `audio captures: ${caps.status}${caps.why ? ` (${caps.why})` : ''}`, look.note, anim.note, level.note];
  return { ok: problems.length === 0, problems: [...new Set(problems)], warnings, notes };
}
