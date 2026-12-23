#!/usr/bin/env node
/**
 * qa/verify-v4-01-2d-budgets.mjs — the 2d, 2.5d and 3d Unity projects a new game gets, the rules each keeps to, the texture
 * import of a sprite and a mesh texture, and the per-class asset budgets with the real asset pipeline. Each rule is
 * broken in a copy and named, and the copy put right passes. A check whose id has "structure" reads C# as text only.
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import zlib from 'node:zlib';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { DEFAULT_CLASS, PRESET_BUDGETS } from '../harness/config-schemas/quality.mjs';
import quality from '../harness/config-schemas/quality.mjs';
import { importSettings, textureRuleFor } from '../harness/asset-intake.mjs';
import { measureAsset, resolveBudget, vramMb } from '../harness/pipelines/asset/budgets.mjs';
import { rendererKind, unityStaticStage } from '../harness/engines/unity/craft.mjs';
import { applyDimension } from '../harness/engines/unity/kit.mjs';
import { scaffoldUnitySystems } from '../scripts/scaffold-unity-systems.mjs';
import { projectFiles } from '../harness/engines/unity/checks/docs.mjs';
import { lintUnityFiles } from '../harness/engines/unity/yaml-lint.mjs';
import { mediaStudio, png } from './fixtures/media-studio.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const T = fs.mkdtempSync(path.join(os.tmpdir(), 'verify-v401-'));
let passed = 0;
let total = 0;
const ok = (id, good, detail = '') => {
  total += 1;
  if (good) passed += 1;
  console.log(good ? `PASS ${id}` : `FAIL ${id} -> ${typeof detail === 'string' ? detail : JSON.stringify(detail)}`.slice(0, 1800));
};
const read = (f) => fs.readFileSync(f, 'utf8');
const write = (f, text) => {
  fs.mkdirSync(path.dirname(f), { recursive: true });
  fs.writeFileSync(f, text);
};
const hits = (r, re) => r.problems.filter((p) => re.test(p)).length;

// ---------- the projects ----------

function newGame(name, game) {
  const root = path.join(T, name);
  write(path.join(root, 'studio', 'game.json'), JSON.stringify(game));
  fs.cpSync(path.join(ROOT, 'engine', '_unity'), path.join(root, 'engine', '_unity'), { recursive: true });
  const r = scaffoldUnitySystems({ root, name: 'sample', updateGameJson: true });
  return { root, dir: r.unityDir, ok: r.ok, game: JSON.parse(read(path.join(root, 'studio', 'game.json'))) };
}
const stage = (p) => unityStaticStage(p.dir, { root: p.root });

/** Breaks one file of a project, runs the static stage, puts the file back: the problems, and those after it is put back. */
function broken(p, rel, change) {
  const f = path.join(p.dir, rel);
  const was = fs.existsSync(f) ? read(f) : null;
  const text = change(was);
  if (text === was) throw new Error(`${rel}: the change changed nothing`);
  write(f, text);
  const bad = stage(p);
  if (was === null) fs.rmSync(f);
  else write(f, was);
  return { bad, good: stage(p) };
}
function rule(id, p, rel, change, re) {
  const { bad, good } = broken(p, rel, change);
  ok(id, hits(bad, re) >= 1 && !bad.ok && good.ok, { bad: bad.problems, good: good.problems });
}

function projects() {
  const flat = newGame('flat', { dimension: '2d', assets: { spritePpu: 32 } });
  const card = newGame('card', { dimension: '2.5d' });
  const solid = newGame('solid', {});
  const runs = [flat, card, solid].map((p) => ({ ...stage(p), kind: rendererKind(p.dir).kind, scaffold: p.ok }));
  ok(
    'V401-01: a new 2d, 2.5d and 3d project each pass the static stage; 2d has the 2D renderer, 2.5d and 3d the 3D one',
    runs.every((r) => r.ok && r.scaffold) && runs.map((r) => r.kind).join() === '2d,3d,3d',
    runs,
  );
  const has = (p, rel) => fs.existsSync(path.join(p.dir, rel));
  const grid = 'Assets/Game/LookDev/Flat/StudioTilemapGrid.prefab';
  const cardMat = 'Assets/Game/LookDev/Card/StudioBillboardCard.mat';
  const says = (p) =>
    /Value = "([^"]+)";[\s\S]*PixelsPerUnit = (\d+);[\s\S]*PixelArt = (\w+);/
      .exec(read(path.join(p.dir, 'Assets/Game/LookDev/StudioDimension.cs')))
      .slice(1)
      .join();
  ok(
    'V401-02: each gets its own files and constants only (tilemap grid; card shader, material and prefab)',
    has(flat, grid) &&
      !has(card, grid) &&
      !has(solid, grid) &&
      has(card, cardMat) &&
      !has(flat, cardMat) &&
      !has(solid, cardMat) &&
      says(flat) === '2d,32,true' &&
      says(card) === '2.5d,100,false' &&
      says(solid) === '3d,100,false',
    [says(flat), says(card), says(solid)],
  );
  const mine = (p) =>
    projectFiles(p.dir, ['.asset', '.mat', '.prefab', '.unity', '.shader', '.json'])
      .filter((f) => /LookDev|StudioURP2DRenderer/.test(f))
      .flatMap((f) => [f, `${f}.meta`]);
  const lint = [flat, card, solid]
    .flatMap((p) => lintUnityFiles(p.dir, mine(p)).problems)
    // A folder gets its .meta from the first import: the template ships none.
    .filter((x) => !/^[^.]+: has no \.meta/.test(x));
  const holed = path.join(card.dir, 'Assets/Game/LookDev/Card/StudioBillboardCard.shader.meta');
  const kept = read(holed);
  fs.rmSync(holed);
  const caught = lintUnityFiles(card.dir, mine(card)).problems;
  write(holed, kept);
  ok(
    'V401-03: the files a scaffold adds are sound Unity text (metas, guids and references: unity-yaml-lint)',
    !lint.length && mine(flat).length > 16 && caught.length > 0,
    { lint, caught },
  );
  ok(
    'V401-04: a new game starts with its budgets chosen (pixel-crisp for 2d), and one that chose is left alone',
    flat.game.assets.qualityPreset === 'pixel-crisp' &&
      flat.game.assets.spritePpu === 32 &&
      solid.game.assets.qualityPreset === 'standard' &&
      newGame('chosen', { assets: { qualityPreset: 'high' } }).game.assets.qualityPreset === 'high',
    [flat.game, solid.game],
  );

  const gfx = 'ProjectSettings/GraphicsSettings.asset';
  rule(
    'V401-05: 2d: sprites not sorted by Y in the graphics settings',
    flat,
    gfx,
    (t) => t.replace('m_TransparencySortMode: 3', 'm_TransparencySortMode: 0'),
    /does not sort sprites by Y/,
  );
  rule(
    'V401-06: 2d: sprites not sorted by Y in the 2D renderer',
    flat,
    'Assets/Rendering/StudioURP2DRenderer.asset',
    (t) => t.replace('{x: 0, y: 1, z: 0}', '{x: 0, y: 0, z: 1}'),
    /StudioURP2DRenderer.*by Y/,
  );
  rule(
    'V401-07: 2d: no sprite atlas mode',
    flat,
    'ProjectSettings/EditorSettings.asset',
    (t) => t.replace('m_SpritePackerMode: 5', 'm_SpritePackerMode: 0'),
    /sprite packer/,
  );
  rule(
    'V401-08: 2d: a tilemap on a sorting layer that is not registered',
    flat,
    grid,
    (t) => t.replace('m_SortingLayerID: 1100000002', 'm_SortingLayerID: 77'),
    /sorting layer 77/,
  );
  rule(
    'V401-09: the constants say another scale than studio/game.json',
    flat,
    'Assets/Game/LookDev/StudioDimension.cs',
    (t) => t.replace('= 32;', '= 16;'),
    /PixelsPerUnit = 32/,
  );
  const camera = read(path.join(ROOT, 'engine/_unity/Assets/Scenes/GoldenLookDev.unity'));
  const scene = (more) => (t) =>
    `${t.split('--- !u!1660057539')[0]}${camera
      .split(/^(?=--- )/m)
      .filter((d) => /&12725918(81|83|84)\b/.test(d))
      .join('')}${more}`;
  rule(
    'V401-10: 2d: a perspective camera in a build scene',
    flat,
    'Assets/Scenes/Main.unity',
    scene(''),
    /"Main Camera" is not orthographic/,
  );
  rule(
    'V401-11: 2.5d: a wide perspective camera in a build scene',
    card,
    'Assets/Scenes/Main.unity',
    scene(''),
    /neither orthographic nor at most 40/,
  );
  const pixel =
    '--- !u!114 &9\nMonoBehaviour:\n  m_GameObject: {fileID: 1272591881}\n  m_Script: {fileID: 11500000, guid: c88f5cead0c0b2a4eb05b5900433f8d1, type: 3}\n  m_AssetsPPU: 100\n';
  rule(
    'V401-12: 2d: a Pixel Perfect Camera with another scale than assets.spritePpu',
    flat,
    'Assets/Scenes/Main.unity',
    scene(pixel),
    /100 pixels per unit, and assets\.spritePpu is 32/,
  );

  const go = (id, name, more) =>
    `--- !u!1 &${id}\nGameObject:\n  m_Name: ${name}\n--- !u!4 &${id}1\nTransform:\n  m_GameObject: {fileID: ${id}}\n  m_Father: {fileID: ${more || 0}}\n`;
  const hero = (cast) =>
    `%YAML 1.1\n${go(5, 'Hero')}--- !u!212 &52\nSpriteRenderer:\n  m_GameObject: {fileID: 5}\n  m_CastShadows: ${cast}\n  m_SortingLayerID: 1100000004\n`;
  const prefab = 'Assets/Game/Hero.prefab';
  rule('V401-13: 2.5d: a sprite on the ground with no shadow', card, prefab, () => hero(0), /"Hero" stands on the ground with no shadow/);
  const fine = [
    broken(card, prefab, () => hero(1)).bad,
    broken(card, prefab, () => `${hero(0)}${go(6, 'ContactShadow', 51)}`).bad,
    broken(flat, prefab, () => hero(0)).bad,
  ];
  ok(
    'V401-14: a cast shadow or a ContactShadow child is enough, and a 2d game needs neither',
    fine.every((r) => r.ok),
    fine.map((r) => r.problems),
  );
  rule(
    'V401-15: 2.5d: a 2D physics body',
    card,
    prefab,
    () => `%YAML 1.1\n${go(5, 'Hero')}--- !u!61 &53\nBoxCollider2D:\n  m_GameObject: {fileID: 5}\n`,
    /2D physics body/,
  );
  rule(
    'V401-16: 2.5d: a NavMeshAgent with no 3D collider',
    card,
    'Assets/Game/LookDev/Card/StudioCard.prefab',
    (t) => t.replace(/--- !u!136[\s\S]*?(?=--- )/, ''),
    /NavMeshAgent and no 3D collider/,
  );
  rule('V401-17: 2.5d: a card that writes no depth', card, cardMat, (t) => t.replace('_ZWrite: 1', '_ZWrite: 0'), /writes no depth/);
  rule(
    'V401-18: 2.5d: the 2D renderer',
    card,
    'Assets/Rendering/StudioURPRenderer.asset',
    (t) => t.replace('de640fe3d0db1804a85f9fc8f5cadab6', '11145981673336645838492a2d98e247'),
    /needs a 3D Renderer Data asset/,
  );
  const atlas = (mips, lossy) =>
    `%YAML 1.1\n--- !u!687078895 &4343727234628468602\nSpriteAtlas:\n  m_EditorData:\n    textureSettings:\n      generateMipMaps: ${mips}\n      filterMode: 0\n` +
    `    platformSettings:\n    - buildTarget: DefaultTexturePlatform\n      textureCompression: ${lossy}\n      overridden: 0\n    packingSettings:\n      enableRotation: 0\n`;
  rule(
    'V401-19: INV-V401.1: a pixel sprite atlas with mipmaps and lossy compression',
    flat,
    'Assets/Art/All.spriteatlas',
    () => atlas(1, 1),
    /a sprite with mipmaps and lossy compression/,
  );
  ok('V401-20: the same atlas without them passes', broken(flat, 'Assets/Art/All.spriteatlas', () => atlas(0, 0)).bad.ok);

  const again = applyDimension(card.dir, '2.5d', card.game);
  const turned = applyDimension(flat.dir, '2.5d', { ...flat.game, dimension: '2.5d' });
  write(path.join(flat.root, 'studio', 'game.json'), JSON.stringify({ ...flat.game, dimension: '2.5d' }));
  ok(
    'V401-21: scaffolding again changes nothing that passes, and a 2d project can be made a 2.5d one',
    again.ok && turned.ok && stage(flat).ok,
    stage(flat).problems,
  );
}

// ---------- the import of a texture ----------

function imports() {
  const root = path.join(T, 'import');
  const pick = (game, file) => {
    write(path.join(root, 'studio', 'game.json'), JSON.stringify(game));
    return textureRuleFor(importSettings(root), file);
  };
  const crisp = pick({ dimension: '2d' }, 'Assets/Art/hero.png');
  const painted = pick({ dimension: '2d', assets: { sprites: { filter: 'bilinear' } } }, 'Assets/Art/hero.png');
  const mesh = pick({ dimension: '3d' }, 'Assets/Models/rock_albedo.png');
  ok(
    'V401-22: INV-V401.1: a pixel sprite imports with point filter, no mipmaps, no lossy compression; a painted one bilinear, no mipmaps; a mesh texture keeps the 3D settings',
    crisp.filter === 'point' && !crisp.mipmaps && crisp.lossless && painted.filter === 'bilinear' && !painted.mipmaps && mesh === null,
    [crisp, painted, mesh],
  );
}

// ---------- the budgets ----------

function glb({ triangles, materials = 1, joints = 0, image = null, name = 'mesh' }) {
  const parts = image ? [Buffer.concat([image, Buffer.alloc((4 - (image.length % 4)) % 4)])] : [Buffer.alloc(4)];
  const bin = Buffer.concat(parts);
  const prims = Array.from({ length: materials }, (_, i) => ({ attributes: { POSITION: 0 }, indices: i ? 2 : 1, material: i }));
  let json = Buffer.from(
    JSON.stringify({
      asset: { version: '2.0' },
      meshes: [{ name, primitives: prims }],
      nodes: [{ mesh: 0 }],
      materials: prims.map(() => ({ pbrMetallicRoughness: image ? { baseColorTexture: { index: 0 } } : {} })),
      accessors: [
        { componentType: 5126, count: 8, type: 'VEC3', min: [0, 0, 0], max: [1, 1, 1] },
        { componentType: 5125, count: triangles * 3, type: 'SCALAR' },
        { componentType: 5125, count: 0, type: 'SCALAR' },
      ],
      ...(image
        ? {
            images: [{ name: 'skin', mimeType: 'image/png', bufferView: 0 }],
            textures: [{ source: 0 }],
            bufferViews: [{ buffer: 0, byteOffset: 0, byteLength: image.length }],
          }
        : {}),
      ...(joints ? { skins: [{ joints: Array.from({ length: joints }, (_, i) => i) }] } : {}),
      buffers: [{ byteLength: bin.length }],
    }),
  );
  json = Buffer.concat([json, Buffer.alloc((4 - (json.length % 4)) % 4, 32)]);
  const head = Buffer.alloc(20);
  head.write('glTF', 0, 'latin1');
  head.writeUInt32LE(2, 4);
  head.writeUInt32LE(28 + json.length + bin.length, 8);
  head.writeUInt32LE(json.length, 12);
  head.writeUInt32LE(0x4e4f534a, 16);
  const mid = Buffer.alloc(8);
  mid.writeUInt32LE(bin.length, 0);
  mid.writeUInt32LE(0x004e4942, 4);
  return Buffer.concat([head, json, mid, bin]);
}

/** A binary FBX of quads: one mesh named by its model, bones on clusters, materials on the model. */
function fbx({ quads, bones = 0, materials = 1, name = 'Body', wide = false }) {
  const str = (s) => {
    const b = Buffer.alloc(5 + s.length);
    b.write('S');
    b.writeUInt32LE(s.length, 1);
    b.write(s, 5, 'latin1');
    return b;
  };
  const id = (n) => {
    const b = Buffer.alloc(9);
    b.write('L');
    b.writeBigInt64LE(BigInt(n), 1);
    return b;
  };
  const ints = (list) => {
    const raw = Buffer.alloc(list.length * 4);
    list.forEach((v, i) => raw.writeInt32LE(v, i * 4));
    const z = zlib.deflateSync(raw);
    const h = Buffer.alloc(13);
    h.write('i');
    h.writeUInt32LE(list.length, 1);
    h.writeUInt32LE(1, 5);
    h.writeUInt32LE(z.length, 9);
    return Buffer.concat([h, z]);
  };
  const w = wide ? 8 : 4;
  const node =
    (n, props, kids = []) =>
    (at) => {
      const body = Buffer.concat(props);
      let o = at + 3 * w + 1 + n.length + body.length;
      const inner = kids.map((k) => {
        const b = k(o);
        o += b.length;
        return b;
      });
      if (kids.length) {
        inner.push(Buffer.alloc(3 * w + 1));
        o += 3 * w + 1;
      }
      const h = Buffer.alloc(3 * w + 1);
      [o, props.length, body.length].forEach((v, i) => (wide ? h.writeBigUInt64LE(BigInt(v), i * 8) : h.writeUInt32LE(v, i * 4)));
      h[3 * w] = n.length;
      return Buffer.concat([h, Buffer.from(n, 'latin1'), body, ...inner]);
    };
  const obj = (kind, n, label, sub, kids) => node(kind, [id(n), str(`${label}\0\x01${kind}`), str(sub)], kids);
  const link = (a, b) => node('C', [str('OO'), id(a), id(b)]);
  const list = Array.from({ length: quads }, () => [0, 1, 2, -4]).flat();
  const range = (n) => Array.from({ length: n }, (_, i) => i);
  const top = [
    node(
      'Objects',
      [],
      [
        obj('Geometry', 1, 'g', 'Mesh', [node('PolygonVertexIndex', [ints(list)])]),
        obj('Model', 2, name, 'Mesh'),
        ...range(materials).map((i) => obj('Material', 100 + i, `m${i}`, '')),
        ...range(bones).flatMap((i) => [obj('Model', 1000 + i, `b${i}`, 'LimbNode'), obj('Deformer', 5000 + i, 'c', 'Cluster')]),
      ],
    ),
    node(
      'Connections',
      [],
      [link(1, 2), ...range(materials).map((i) => link(100 + i, 2)), ...range(bones).map((i) => link(1000 + i, 5000 + i))],
    ),
  ];
  const head = Buffer.alloc(27);
  head.write('Kaydara FBX Binary  ', 'latin1');
  head[21] = 0x1a;
  head.writeUInt32LE(wide ? 7500 : 7400, 23);
  let out = head;
  for (const n of top) out = Buffer.concat([out, n(out.length)]);
  return Buffer.concat([out, Buffer.alloc(3 * w + 1)]);
}

function resolver() {
  const best = { assets: { qualityPreset: 'best-graphics' } };
  const hero = resolveBudget(best, { cls: 'hero' }).budget;
  const three = {
    assets: {
      qualityPreset: 'standard',
      budgets: { hero: { maxTriangles: 40000 } },
      assetBudgets: { 'assets/a.glb': { maxTexturePx: 8192 } },
    },
  };
  const r = resolveBudget(three, { cls: 'hero', file: 'assets/a.glb' });
  ok(
    'V401-23: the resolver: hero in best-graphics has 85000 triangles and 4096 px; file over class over preset, field by field',
    hero.maxTriangles === 85000 &&
      hero.maxTexturePx === 4096 &&
      r.budget.maxTriangles === 40000 &&
      r.budget.maxTexturePx === 8192 &&
      r.budget.maxMaterialSlots === PRESET_BUDGETS.standard.hero.maxMaterialSlots &&
      r.from.maxTexturePx === 'this file',
    r,
  );
  const loose = Object.entries(PRESET_BUDGETS).flatMap(([p, rows]) =>
    Object.entries(rows)
      .filter(
        ([, b]) =>
          vramMb([{ w: b.maxSpriteSheetPx, h: b.maxSpriteSheetPx }], b.compressionPolicy, { sheet: true }) > b.maxVramMb ||
          vramMb([{ w: b.maxTexturePx, h: b.maxTexturePx, mips: true }], b.compressionPolicy) > b.maxVramMb,
      )
      .map(([c]) => `${p}/${c}`),
  );
  ok("V401-24: every preset is consistent: one picture at a class's largest size fits that class's graphics memory", !loose.length, loose);
  const bad = quality.validate({
    assets: {
      qualityPreset: 'ultra',
      spritePpu: 0,
      budgets: { hero: { maxTris: 1 }, prop: {} },
      assetBudgets: { x: {} },
    },
    lookdev: { vfx: { a: 1 } },
  });
  ok(
    "V401-25: the settings are validated, and the plan's own example is valid",
    bad.length === 6 &&
      !quality.validate({
        assets: { qualityPreset: 'best-graphics', spritePpu: 32, budgets: { hero: { ...hero } } },
      }).length &&
      DEFAULT_CLASS in PRESET_BUDGETS.standard,
    bad,
  );
  const f = path.join(T, 'm.fbx');
  const facts = [false, true].map((wide) => {
    fs.writeFileSync(f, fbx({ quads: 300, bones: 4, materials: 2, wide }));
    return Object.fromEntries(measureAsset(f).figures);
  });
  fs.writeFileSync(f, 'Kaydara FBX Binary');
  const blind = measureAsset(f);
  ok(
    'V401-26: a binary FBX is measured (300 quads = 600 triangles, 2 materials, 4 joints, both record widths); one that cannot be read says so',
    facts.every((m) => m.maxTriangles === 600 && m.maxMaterialSlots === 2 && m.maxRigJoints === 4) && blind.unread.length === 1,
    [facts, blind],
  );
}

const CORE = 'harness/pipelines/asset/core.mjs';
/** Puts the stage into a copy whose core does not have it yet, as the hand-back says. */
function wire(dir) {
  const f = path.join(dir, CORE);
  const text = read(f);
  if (/classBudgets\(/.test(text)) return;
  const steps = [
    ["import { evidenceOf } from './evidence.mjs';\n", (x) => `import { classBudgets } from './budgets.mjs';\n${x}`],
    [
      'async function checkGate(c) {',
      (x) =>
        `/** What each file may weigh as the class of asset it is (budgets.mjs). */\nfunction checkBudgets(c) {\n  const { problems, warn, data } = classBudgets(shipped(c), c);\n  c.notes.push(...warn);\n  return found(c, problems, { warn, data });\n}\n\n${x}`,
    ],
    ["  { id: 'gate', applies: some, run: checkGate },\n", (x) => `  { id: 'class-budgets', applies: some, run: checkBudgets },\n${x}`],
  ];
  const out = steps.reduce((t, [find, put]) => {
    if (t.split(find).length !== 2) throw new Error(`${CORE}: "${find.trim()}" is not there once`);
    return t.replace(find, () => put(find));
  }, text);
  fs.writeFileSync(f, out);
}

function pipeline() {
  const paint = { qualityPreset: 'best-graphics', previewRequired: false };
  const s = mediaStudio(ROOT, { assets: paint });
  try {
    wire(s.dir);
    const row = (file) => ({
      id: file,
      file,
      use: 'game',
      licence: 'own work',
      source: 'made here',
      intake: { status: 'passed', rules: [] },
    });
    const run = (files, more = []) => {
      s.json('studio/assets/manifest.json', { assets: files.map(row) });
      const r = s.node([CORE, '--files', files.join(','), '--no-round-trip', '--json', ...more], { STUDIO_LOCK_OWNER: 'probe' });
      const line = r.text.split('\n').find((l) => l.startsWith('{"status"'));
      if (!line) throw new Error(`the pipeline printed no result: ${r.text.slice(-600)}`);
      const out = JSON.parse(line);
      return { ...out, own: out.failures.filter((x) => x.check === 'class-budget').map((x) => x.why), code: r.code };
    };
    const heavy = glb({ triangles: 85000, materials: 4, joints: 120, image: png(4096, 4096) });
    s.write('assets/hero.glb', heavy);
    s.json('assets/hero.asset.json', { assetClass: 'hero' });
    s.write('assets/hero_albedo.png', png(4096, 4096));
    const hero = run(['assets/hero.glb', 'assets/hero_albedo.png']);
    ok(
      'V401-28: INV-V401.2: the real pipeline passes a hero of 85000 triangles with 4096 px textures in best-graphics: no flat cap refuses it',
      hero.status === 'pass' &&
        hero.code === 0 &&
        hero.pipeline.stages.find((x) => x.id === 'class-budgets')?.data.assets[0].cls === 'hero',
      hero.failures,
    );
    s.write('assets/hero2.glb', glb({ triangles: 85001 }));
    s.json('assets/hero2.asset.json', { assetClass: 'hero' });
    const over = run(['assets/hero2.glb']);
    ok(
      'V401-29: one triangle more is refused',
      over.code === 1 && over.own.length === 1 && /85001 triangles, over the 85000/.test(over.own[0]),
      over.own,
    );
    s.write('assets/rock.glb', glb({ triangles: 84000, materials: 4, joints: 120, image: png(4096, 4090) }));
    s.json('assets/rock.asset.json', { assetClass: 'background-prop' });
    const rock = run(['assets/rock.glb']);
    ok(
      'V401-30: the same model as a background-prop is refused for its triangles, texture, materials, joints and memory',
      rock.code === 1 && rock.own.length === 5,
      rock.own,
    );
    s.json('studio/assets/waivers.json', { waivers: [{ path: 'assets/rock.glb', rules: ['*'], reason: 'mine', approvedBy: 'me' }] });
    s.json('assets/rock.asset.json', { assetClass: 'background-prop', budget: { maxTriangles: 90000 } });
    const self = run(['assets/rock.glb']);
    ok(
      'V401-31: its own sidecar and the unsigned waiver list cannot raise it',
      self.own.length === 6 && self.own.some((x) => /over what a background-prop may have/.test(x)),
      self.own,
    );
    s.json('assets/rock.asset.json', { assetClass: 'background-prop' });
    s.commit('rock as a prop');
    s.json('assets/rock.asset.json', { assetClass: 'hero' });
    const relabel = run(['assets/rock.glb'], ['--base', 'HEAD']);
    s.json('studio/game.json', { assets: { ...paint, assetBudgets: { 'assets/rock.glb': { assetClass: 'hero' } } } });
    const signed = run(['assets/rock.glb'], ['--base', 'HEAD']);
    ok(
      'V401-32: calling it a hero later is refused until the protected studio/game.json says so',
      relabel.own.length === 1 && /was a background-prop and now calls itself a hero/.test(relabel.own[0]) && signed.status === 'pass',
      [relabel.own, signed.failures],
    );
    s.json('studio/game.json', { assets: paint });
    s.write('assets/tree.fbx', fbx({ quads: 1000 }));
    s.write('assets/tree2.fbx', 'Kaydara FBX Binary  \0\x1a\0');
    s.write('assets/lod.glb', glb({ triangles: 7000, name: 'crate_LOD1' }));
    const others = run(['assets/tree.fbx', 'assets/tree2.fbx', 'assets/lod.glb']);
    ok(
      'V401-33: an FBX in budget passes, one that cannot be measured is refused, and LOD 1 has half the triangles',
      others.own.length === 2 &&
        others.own.some((x) => /cannot be read/.test(x)) &&
        others.own.some((x) => /LOD 1 has 7000 triangles, over the 6000/.test(x)),
      others.own,
    );
    s.json('studio/game.json', { assets: { previewRequired: false } });
    s.write('assets/man.glb', glb({ triangles: 900, joints: 60 }));
    const old = run(['assets/man.glb']);
    ok(
      'V401-34: a game that chose no budgets is only warned about an asset with no class',
      old.status === 'pass' && old.notes.some((n) => /60 joints, over the 24/.test(n)),
      [old.failures, old.notes],
    );
  } finally {
    s.end();
  }
}

function structure() {
  const cs = read(path.join(ROOT, 'engine/_unity/Assets/Editor/Validators/Studio2DProjectValidator.cs'));
  const names = (cs.match(/Layers = \{([^}]*)\}/) || [])[1];
  const tags = read(path.join(ROOT, 'engine/_unity/ProjectSettings/TagManager.asset'));
  ok(
    "V401-35-structure: Studio2DProjectValidator implements IStudioValidator with an id and names the template's layers (text only: not compiled)",
    /sealed class \w+ : IStudioValidator/.test(cs) &&
      /string Id => "dimension-project"/.test(cs) &&
      [...names.matchAll(/"(\w+)"/g)].every((m) => tags.includes(`name: ${m[1]}`)) &&
      (cs.match(/\{/g) || []).length === (cs.match(/\}/g) || []).length,
  );
}

try {
  if (spawnSync('git', ['--version'], { windowsHide: true }).status !== 0) throw new Error('git is needed');
  projects();
  imports();
  resolver();
  pipeline();
  structure();
} catch (err) {
  ok('V401-99: the script runs to its end', false, err.stack);
} finally {
  fs.rmSync(T, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
}
console.log(`V4-01 verify summary: ${passed}/${total} PASS`);
process.exitCode = passed === total ? 0 : 1;
