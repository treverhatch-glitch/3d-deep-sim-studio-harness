/**
 * harness/engines/unity/dimension.mjs — is a project 2D, 2.5D or 3D in what it holds: its first renderer, its sprite packages, its sorting
 * layers; read as text. Imported by what makes a project (kit.mjs) and by what judges one (craft.mjs).
 */
import fs from 'node:fs';
import path from 'node:path';

export const DIMENSIONS = Object.freeze(['2d', '2.5d', '3d']);
export const FLAT_PACKAGES = Object.freeze({ 'com.unity.2d.sprite': '1.0.0', 'com.unity.2d.tilemap': '1.0.0' });
export const SORTING_LAYERS = Object.freeze(['Background', 'Terrain', 'Props', 'Entities', 'VFX', 'UI']);
/** The guid of the script behind each renderer data asset (fixed in the URP package across versions). */
export const RENDERER_SCRIPTS = Object.freeze({
  '11145981673336645838492a2d98e247': '2d',
  de640fe3d0db1804a85f9fc8f5cadab6: '3d',
});

/** A file's text, or null when it does not exist; any other read error throws. */
export const readText = (f) => {
  try { return fs.readFileSync(f, 'utf8').replace(/^\uFEFF/, ''); } catch (err) {
    if (err.code === 'ENOENT' || err.code === 'ENOTDIR') return null;
    throw err;
  }
};
export const is2D = (dimension) => dimension === '2d' || dimension === '2.5d';


export function manifestDeps(unityDir) {
  const text = readText(path.join(unityDir, 'Packages', 'manifest.json'));
  if (!text) return null;
  try { return JSON.parse(text)?.dependencies || {}; } catch { return null; }
}

export function filesUnder(dir, keep, out = []) {
  if (!fs.existsSync(dir)) return out;
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    const p = path.join(dir, e.name);
    if (e.name.endsWith('~')) continue; // Unity does not import it
    if (e.isDirectory()) filesUnder(p, keep, out);
    else if (keep(e.name)) out.push(p);
  }
  return out;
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
