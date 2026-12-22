/**
 * harness/pipelines/unity-validation/adapters/unity-2d.mjs — what a 2d or a 2.5d project keeps to beyond its packages and
 * renderer (harness/unity-craft.mjs checkDimension), from the project's text:
 *   both    StudioDimension.cs says what studio/game.json says; every sorting layer used is in the TagManager
 *   2d      sprites sort by Y (custom axis 0,1,0); build cameras are orthographic, with pixels per unit as the game's; the
 *           sprite packer is on; no sprite is imported with mipmaps or lossy compression, nor packed that way
 *   2.5d    build cameras are orthographic or narrow; cards write depth; what stands on the ground has a shadow; bodies
 *           use 3D physics, which the NavMesh sees
 *   dimensionRules(dir, { dimension, game }) -> [problem]      a 3d project: only its StudioDimension.cs
 * The editor's twin is Studio2DProjectValidator.cs.
 */
import fs from 'node:fs';
import path from 'node:path';
import { DEFAULT_PPU } from '../../../config-schemas/quality.mjs';
import { assetText, docsOf, flow, guidOf, isOn, numberAt, projectFiles } from './unity-docs.mjs';

export const DIMENSION_FILE = 'Assets/Game/LookDev/StudioDimension.cs';
const RIG_FILE = 'Assets/Game/LookDev/Rendering/StudioDimensionRig.cs';
const PIXEL_CAMERA = 'c88f5cead0c0b2a4eb05b5900433f8d1';
const CARD_SHADER = 'StudioBillboardCard.shader';
const CUSTOM_AXIS = 3;
/** A perspective camera wider than this shows that a card is flat. */
const NARROW_FOV = 40;
const CLASS = Object.freeze({ object: 1, transform: 4, camera: 20, script: 114, sprite: 212 });
const SORTED = new Set([199, 210, 212, 483693784]);
const FLAT_BODIES = new Set([50, 58, 60, 61, 66, 68, 70, 19719996]);
const SOLID_BODIES = new Set([64, 65, 135, 136, 143]);
const AGENT = 195;
const FIX = 'node scripts/scaffold-unity-systems.mjs --name <game> writes it';

const textOf = (dir, rel) => (fs.existsSync(path.join(dir, rel)) ? fs.readFileSync(path.join(dir, rel), 'utf8') : '');
const isUp = (v) => { const a = flow(v); return Number(a.x) === 0 && Number(a.y) === 1 && Number(a.z) === 0; };

/** What StudioDimension.cs should hold for a game. pixelArt: point-filtered sprites. */
export const dimensionValues = (game, dimension) => ({ Value: dimension, PixelsPerUnit: game?.assets?.spritePpu ?? DEFAULT_PPU,
  PixelArt: dimension === '2d' && game?.assets?.sprites?.filter !== 'bilinear' });

/** The file's text with a game's values in it. */
export function writeDimension(text, game, dimension) {
  const v = dimensionValues(game, dimension);
  return Object.entries(v).reduce((t, [k, x]) => t.replace(new RegExp(`(\\b${k} = )[^;]+;`), `$1${JSON.stringify(x)};`), text);
}

function constantProblems(dir, game, dimension) {
  const text = textOf(dir, DIMENSION_FILE);
  if (!text) return [];
  const off = Object.entries(dimensionValues(game, dimension)).filter(([k, v]) => !text.includes(`${k} = ${JSON.stringify(v)};`));
  return off.length ? [`${DIMENSION_FILE} does not say ${off.map(([k, v]) => `${k} = ${JSON.stringify(v)}`).join(', ')},`
    + ` as studio/game.json does: ${FIX}`] : [];
}

function sortProblems(dir) {
  const out = [];
  const bad = (rel, b) => {
    if (numberAt(b, 'm_TransparencySortMode') !== CUSTOM_AXIS || !isUp(b.m_TransparencySortAxis)) {
      out.push(`${rel} does not sort sprites by Y (m_TransparencySortMode: ${CUSTOM_AXIS}, axis 0, 1, 0): ${FIX}`);
    }
  };
  bad('ProjectSettings/GraphicsSettings.asset', docsOf(textOf(dir, 'ProjectSettings/GraphicsSettings.asset'))[0]?.body || {});
  for (const rel of projectFiles(dir, ['.asset'])) {
    const text = assetText(dir, rel).text || '';
    if (/guid: 11145981673336645838492a2d98e247/.test(text)) bad(rel, docsOf(text)[0].body);
  }
  if (!(numberAt(docsOf(textOf(dir, 'ProjectSettings/EditorSettings.asset'))[0]?.body, 'm_SpritePackerMode') >= 3)) {
    out.push('ProjectSettings/EditorSettings.asset: the sprite packer has no sprite atlas mode (m_SpritePackerMode),'
      + ` so each sprite is a draw call: ${FIX}`);
  }
  return out;
}

/** The scenes a build has, by path: the only ones whose cameras a player sees. */
const inBuild = (dir) => new Set([...textOf(dir, 'ProjectSettings/EditorBuildSettings.asset')
  .matchAll(/enabled: 1\s+path:[ \t]*(.+?)[ \t]*$/gm)].map((m) => m[1]));

function cameraProblems(dir, rel, docs, { flat, values }) {
  const out = [];
  for (const { body: b } of docs.filter((d) => d.cls === CLASS.camera && d.body.m_Enabled !== '0')) {
    const owner = flow(b.m_GameObject).fileID;
    const name = docs.find((d) => d.id === owner)?.body.m_Name || 'a camera';
    const ortho = isOn(b, 'orthographic');
    if (flat && !ortho) out.push(`${rel}: the camera "${name}" is not orthographic`);
    if (!flat && !ortho && !(numberAt(b, 'field of view') <= NARROW_FOV)) {
      out.push(`${rel}: the camera "${name}" is neither orthographic nor at most ${NARROW_FOV} degrees wide, so cards look flat`);
    }
    const pixel = docs.find((d) => d.cls === CLASS.script && flow(d.body.m_GameObject).fileID === owner
      && flow(d.body.m_Script).guid === PIXEL_CAMERA);
    if (!flat || !values.PixelArt) continue;
    if (!pixel && !textOf(dir, RIG_FILE)) out.push(`${rel}: the camera "${name}" has no Pixel Perfect Camera`);
    if (pixel && numberAt(pixel.body, 'm_AssetsPPU') !== values.PixelsPerUnit) {
      out.push(`${rel}: the Pixel Perfect Camera of "${name}" has ${pixel.body.m_AssetsPPU} pixels per unit,`
        + ` and assets.spritePpu is ${values.PixelsPerUnit}`);
    }
  }
  return out;
}

/** { id -> name } of the TagManager's sorting layers. */
const layersOf = (dir) => new Map((docsOf(textOf(dir, 'ProjectSettings/TagManager.asset'))[0]?.body.m_SortingLayers || [])
  .map((l) => [Number(l.uniqueID) >>> 0, l.name]));

function layerProblems(rel, docs, layers) {
  const lost = docs.filter((d) => SORTED.has(d.cls) && numberAt(d.body, 'm_SortingLayerID') !== null)
    .map((d) => numberAt(d.body, 'm_SortingLayerID') >>> 0).filter((id) => !layers.has(id));
  return [...new Set(lost)].map((id) => `${rel}: it draws on the sorting layer ${id}, which is not in ProjectSettings/TagManager.asset`);
}

/** For each game object of a file, the top of its hierarchy. */
function rootsOf(docs) {
  const byId = new Map(docs.filter((d) => d.cls === CLASS.transform).map((d) => [d.id, d.body]));
  const top = (id, left = 200) => {
    const up = flow(byId.get(id)?.m_Father).fileID;
    return left && byId.has(up) ? top(up, left - 1) : id;
  };
  return new Map([...byId].map(([id, b]) => [flow(b.m_GameObject).fileID, top(id)]));
}

function standingProblems(rel, docs, layers) {
  const out = [];
  const root = rootsOf(docs);
  const at = (d) => root.get(flow(d.body.m_GameObject).fileID);
  const nameOf = (d) => docs.find((x) => x.id === flow(d.body.m_GameObject).fileID)?.body.m_Name || 'an object';
  const isBlob = (d) => d.cls === CLASS.object && /contact ?shadow/i.test(d.body.m_Name || '');
  const blobs = new Set(docs.filter(isBlob).map((d) => root.get(d.id)));
  const stands = (d) => d.cls === CLASS.sprite && layers.get(numberAt(d.body, 'm_SortingLayerID') >>> 0) === 'Entities';
  for (const d of docs.filter(stands)) {
    if (!(numberAt(d.body, 'm_CastShadows') > 0) && !blobs.has(at(d))) {
      out.push(`${rel}: "${nameOf(d)}" stands on the ground with no shadow: cast one (m_CastShadows), use the StudioBillboardCard`
        + ' material, or give it a child named ContactShadow');
    }
  }
  for (const d of docs.filter((x) => FLAT_BODIES.has(x.cls))) {
    out.push(`${rel}: "${nameOf(d)}" has a 2D physics body, which the NavMesh and 3D colliders do not see: use a 3D collider`);
  }
  const solid = new Set(docs.filter((x) => SOLID_BODIES.has(x.cls)).map(at));
  for (const d of docs.filter((x) => x.cls === AGENT && !solid.has(at(x)))) {
    out.push(`${rel}: "${nameOf(d)}" has a NavMeshAgent and no 3D collider`);
  }
  return out;
}

function cardProblems(dir) {
  const shader = projectFiles(dir, ['.shader']).find((f) => f.endsWith(`/${CARD_SHADER}`));
  const guid = shader ? guidOf(dir, shader) : '';
  if (!guid) return [];
  return projectFiles(dir, ['.mat']).flatMap((rel) => {
    const b = docsOf(assetText(dir, rel).text || '').find((d) => d.cls === 21)?.body;
    if (flow(b?.m_Shader).guid !== guid) return [];
    const floats = Object.assign({}, ...(Array.isArray(b.m_SavedProperties?.m_Floats) ? b.m_SavedProperties.m_Floats : []));
    return numberAt(floats, '_ZWrite') === 0 ? [`${rel}: a card that writes no depth sorts wrongly against the world (_ZWrite: 1)`] : [];
  });
}

/** Sprites and atlases whose committed import settings blur or compress them. ruleFor: the import rule of a path, or null. */
function spriteProblems(dir, ruleFor) {
  const post = textOf(dir, 'Assets/Editor/StudioAssetPostprocessor.cs');
  const out = [];
  const say = (rel, b, rule, textures) => {
    const why = [isOn(b, textures.mips) && !rule.mipmaps ? 'mipmaps' : '',
      rule.filter === 'point' && ![0, null].includes(numberAt(b, textures.filter)) ? 'a smooth filter' : '',
      rule.lossless && (b.platformSettings || []).some((p) => Number(p.textureCompression) > 0
        && (p.buildTarget === 'DefaultTexturePlatform' || p.overridden === '1')) ? 'lossy compression' : ''].filter(Boolean);
    if (why.length) out.push(`${rel}: a sprite with ${why.join(' and ')}`);
  };
  // The postprocessor sets a texture's import from the same rule, whatever its .meta still says.
  if (!post) {
    for (const rel of projectFiles(dir, ['.png.meta', '.tga.meta', '.jpg.meta', '.psd.meta'])) {
      const rule = ruleFor(rel.slice(0, -5));
      const b = rule && docsOf(`--- x\n${textOf(dir, rel)}`)[0].body.TextureImporter;
      if (b) say(rel, { ...b, ...b.mipmaps, ...b.textureSettings }, rule, { mips: 'enableMipMap', filter: 'filterMode' });
    }
  }
  for (const rel of projectFiles(dir, ['.spriteatlas', '.spriteatlasv2.meta'])) {
    const text = textOf(dir, rel);
    const b = rel.endsWith('.meta') ? docsOf(`--- x\n${text}`)[0].body.SpriteAtlasImporter : docsOf(text)[0]?.body.m_EditorData;
    const rule = ruleFor(rel.replace(/\.meta$/, ''));
    if (b && rule) say(rel, { ...b, ...b.textureSettings }, rule, { mips: 'generateMipMaps', filter: 'filterMode' });
    if (b && rule?.filter === 'point' && isOn(b, 'packingSettings.enableRotation')) {
      out.push(`${rel}: it turns pixel art when it packs it (enableRotation)`);
    }
  }
  return out;
}

/** testScenes: names of scenes no player sees (their cameras are free). ruleFor: a texture path's import rule, or null. */
export function dimensionRules(dir, { dimension = '3d', game = {}, ruleFor = null, testScenes = [] } = {}) {
  const out = constantProblems(dir, game, dimension);
  if (dimension === '3d') return out;
  const flat = dimension === '2d';
  const layers = layersOf(dir);
  const builds = inBuild(dir);
  const values = dimensionValues(game, dimension);
  if (flat) out.push(...sortProblems(dir));
  if (ruleFor) out.push(...spriteProblems(dir, ruleFor));
  if (!flat) {
    const deps = textOf(dir, 'Packages/manifest.json');
    for (const m of ['com.unity.modules.physics', 'com.unity.modules.ai']) {
      if (!deps.includes(`"${m}"`)) out.push(`Packages/manifest.json lacks ${m}, which a 2.5d game's colliders and NavMesh need`);
    }
    out.push(...cardProblems(dir));
  }
  for (const rel of projectFiles(dir, ['.prefab', '.unity'])) {
    const { text } = assetText(dir, rel);
    if (!text) continue;
    const docs = docsOf(text);
    out.push(...layerProblems(rel, docs, layers));
    const played = builds.has(rel) && !testScenes.includes(path.posix.basename(rel, '.unity'));
    if (played) out.push(...cameraProblems(dir, rel, docs, { flat, values }));
    if (!flat) out.push(...standingProblems(rel, docs, layers));
  }
  return out;
}
