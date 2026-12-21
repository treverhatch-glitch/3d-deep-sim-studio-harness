#!/usr/bin/env node
/**
 * qa/verify-ngs6-plumbing.mjs — PR-11 (NGS-6) regression suite.
 * Verifies:
 *   PR11-01: StudioAssetPostprocessor.cs enforces FBX/GLB/PNG/WAV presets + waivers.json + CI VIOLATION logging
 *   PR11-02: harness/asset-intake.mjs + harness/assets.mjs + scripts/check-assets.mjs mesh/rig/polycount/texture/WAV hook + waivers
 *   PR11-03: Day-1 plumbing templates under engine/_unity/Assets/Game/Day1Plumbing/ (SaveSchema, CameraInputBaseline, UiScaleGuard, GraphicsAudioSettings)
 *   PR11-04: scripts/new-game.mjs copies Day-1 plumbing into scaffolded Unity projects while preserving roles: { shadow: false }
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const UNITY_TPL = path.join(ROOT, 'engine', '_unity');
const results = [];

function assert(cond, msg) {
  if (!cond) throw new Error(msg);
}

async function check(id, name, fn) {
  try {
    await fn();
    results.push({ id, name, ok: true });
    console.log(`PASS ${id}: ${name}`);
  } catch (err) {
    results.push({ id, name, ok: false, error: err?.message || String(err) });
    console.error(`FAIL ${id}: ${name} -> ${err?.message || err}`);
  }
}

function makePngHeader(width, height) {
  const buf = Buffer.alloc(33);
  Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]).copy(buf, 0);
  buf.writeUInt32BE(13, 8);
  buf.write('IHDR', 12, 'ascii');
  buf.writeUInt32BE(width, 16);
  buf.writeUInt32BE(height, 20);
  buf[24] = 8;
  buf[25] = 6;
  return buf;
}

function makeMinimalGlb({ triangles = 12, rigged = false } = {}) {
  const indexCount = triangles * 3;
  const gltf = {
    asset: { version: '2.0' },
    meshes: [{ primitives: [{ attributes: { POSITION: 0 }, indices: 1 }] }],
    accessors: [
      { bufferView: 0, componentType: 5126, count: 8, type: 'VEC3', min: [0, 0, 0], max: [1, 1, 1] },
      { bufferView: 1, componentType: 5125, count: indexCount, type: 'SCALAR' },
    ],
    bufferViews: [
      { buffer: 0, byteOffset: 0, byteLength: 96 },
      { buffer: 0, byteOffset: 96, byteLength: 12 },
    ],
    buffers: [{ byteLength: 108 }],
    ...(rigged ? { skins: [{ joints: [0, 1, 2] }] } : {}),
  };
  let jsonBuf = Buffer.from(JSON.stringify(gltf), 'utf8');
  while (jsonBuf.length % 4 !== 0) jsonBuf = Buffer.concat([jsonBuf, Buffer.from(' ')]);
  const binBuf = Buffer.alloc(108);
  const totalLen = 12 + 8 + jsonBuf.length + 8 + binBuf.length;
  const out = Buffer.alloc(totalLen);
  out.write('glTF', 0, 'ascii');
  out.writeUInt32LE(2, 4);
  out.writeUInt32LE(totalLen, 8);
  out.writeUInt32LE(jsonBuf.length, 12);
  out.writeUInt32LE(0x4e4f534a, 16);
  jsonBuf.copy(out, 20);
  const binOff = 20 + jsonBuf.length;
  out.writeUInt32LE(binBuf.length, binOff);
  out.writeUInt32LE(0x004e4942, binOff + 4);
  binBuf.copy(out, binOff + 8);
  return out;
}

function makeMinimalWav() {
  const buf = Buffer.alloc(44);
  buf.write('RIFF', 0, 'ascii');
  buf.writeUInt32LE(36, 4);
  buf.write('WAVE', 8, 'ascii');
  buf.write('fmt ', 12, 'ascii');
  buf.writeUInt32LE(16, 16);
  buf.writeUInt16LE(1, 20);
  buf.writeUInt16LE(2, 22);
  buf.writeUInt32LE(48000, 24);
  buf.writeUInt32LE(192000, 28);
  buf.writeUInt16LE(4, 32);
  buf.writeUInt16LE(16, 34);
  buf.write('data', 36, 'ascii');
  buf.writeUInt32LE(0, 40);
  return buf;
}

await check('PR11-01', 'StudioAssetPostprocessor.cs enforces FBX/GLB/PNG/WAV presets + waivers.json + CI violations', async () => {
  const postPath = path.join(UNITY_TPL, 'Assets', 'Editor', 'StudioAssetPostprocessor.cs');
  assert(fs.existsSync(postPath), 'engine/_unity/Assets/Editor/StudioAssetPostprocessor.cs missing');
  const src = fs.readFileSync(postPath, 'utf8');
  for (const token of [
    'AssetPostprocessor',
    'OnPreprocessModel',
    'OnPreprocessTexture',
    'OnPreprocessAudio',
    'globalScale',
    'isReadable',
    'sRGBTexture',
    'BC7',
    'mipmapEnabled',
    'animationType',
    'waivers.json',
    'VIOLATION',
  ]) {
    assert(src.includes(token), `StudioAssetPostprocessor.cs missing required token: ${token}`);
  }
});

await check('PR11-02', 'Mesh/rig/polycount/texture/WAV intake validation hook + waivers in assets.mjs & check-assets.mjs', async () => {
  const intakePath = path.join(ROOT, 'harness', 'asset-intake.mjs');
  assert(fs.existsSync(intakePath), 'harness/asset-intake.mjs missing');
  const intake = await import(pathToFileURL(intakePath).href);
  const assetsSrc = fs.readFileSync(path.join(ROOT, 'harness', 'assets.mjs'), 'utf8');
  const checkSrc = fs.readFileSync(path.join(ROOT, 'scripts', 'check-assets.mjs'), 'utf8');
  assert(assetsSrc.includes('asset-intake.mjs'), 'harness/assets.mjs must wire harness/asset-intake.mjs');
  assert(checkSrc.includes('asset-intake.mjs'), 'scripts/check-assets.mjs must wire harness/asset-intake.mjs');

  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'pr11-intake-'));
  try {
    const texOk = path.join(tmp, 'assets', 'prop_albedo.png');
    const texBig = path.join(tmp, 'assets', 'oversized_albedo.png');
    const meshOk = path.join(tmp, 'assets', 'crate.glb');
    const meshRig = path.join(tmp, 'assets', 'worker.glb');
    const meshHeavy = path.join(tmp, 'assets', 'heavy_hero.glb');
    const wavOk = path.join(tmp, 'assets', 'beep.wav');
    const wavBad = path.join(tmp, 'assets', 'broken.wav');
    fs.mkdirSync(path.dirname(texOk), { recursive: true });
    fs.writeFileSync(texOk, makePngHeader(1024, 1024));
    fs.writeFileSync(texBig, makePngHeader(4096, 4096));
    fs.writeFileSync(meshOk, makeMinimalGlb({ triangles: 500, rigged: false }));
    fs.writeFileSync(meshRig, makeMinimalGlb({ triangles: 1200, rigged: true }));
    fs.writeFileSync(meshHeavy, makeMinimalGlb({ triangles: 9000, rigged: false }));
    fs.writeFileSync(wavOk, makeMinimalWav());
    fs.writeFileSync(wavBad, Buffer.from('NOT_A_WAV_FILE'));

    const rTexOk = intake.validateAssetIntake(texOk, { root: tmp, relPath: 'assets/prop_albedo.png' });
    assert(rTexOk.ok, `valid 1024px PNG failed: ${JSON.stringify(rTexOk)}`);

    const rTexBig = intake.validateAssetIntake(texBig, { root: tmp, relPath: 'assets/oversized_albedo.png' });
    assert(!rTexBig.ok && rTexBig.violations.some((v) => v.rule === 'texture-max-px'),
      `4096px PNG must fail texture-max-px without waiver: ${JSON.stringify(rTexBig)}`);

    const rMeshOk = intake.validateAssetIntake(meshOk, { root: tmp, relPath: 'assets/crate.glb' });
    assert(rMeshOk.ok && rMeshOk.metrics.triangles === 500 && rMeshOk.metrics.rigged === false,
      `valid crate.glb failed: ${JSON.stringify(rMeshOk)}`);

    const rMeshRig = intake.validateAssetIntake(meshRig, { root: tmp, relPath: 'assets/worker.glb' });
    assert(rMeshRig.ok && rMeshRig.metrics.rigged === true && rMeshRig.metrics.bones === 3,
      `rigged worker.glb failed: ${JSON.stringify(rMeshRig)}`);

    const rMeshHeavy = intake.validateAssetIntake(meshHeavy, { root: tmp, relPath: 'assets/heavy_hero.glb' });
    assert(!rMeshHeavy.ok && rMeshHeavy.violations.some((v) => v.rule === 'polycount-budget'),
      `9000-tri GLB must fail polycount-budget without waiver: ${JSON.stringify(rMeshHeavy)}`);

    const rWavOk = intake.validateAssetIntake(wavOk, { root: tmp, relPath: 'assets/beep.wav' });
    assert(rWavOk.ok, `valid WAV failed: ${JSON.stringify(rWavOk)}`);
    const rWavBad = intake.validateAssetIntake(wavBad, { root: tmp, relPath: 'assets/broken.wav' });
    assert(!rWavBad.ok, 'corrupt WAV must fail intake');

    // Add explicit waiver in studio/assets/waivers.json -> previously failing assets now pass with waived[]
    const waiverFile = path.join(tmp, 'studio', 'assets', 'waivers.json');
    fs.mkdirSync(path.dirname(waiverFile), { recursive: true });
    fs.writeFileSync(waiverFile, JSON.stringify({
      waivers: [
        { path: 'assets/oversized_albedo.png', rules: ['texture-max-px'], reason: 'hero sky dome', approvedBy: 'fable' },
        { path: 'assets/heavy_hero.glb', rules: ['polycount-budget'], reason: 'hero landmark', approvedBy: 'fable' },
      ],
    }, null, 2));

    const rTexWaived = intake.validateAssetIntake(texBig, { root: tmp, relPath: 'assets/oversized_albedo.png' });
    assert(rTexWaived.ok && rTexWaived.waived.includes('texture-max-px'),
      `waived texture must pass: ${JSON.stringify(rTexWaived)}`);
    const rMeshWaived = intake.validateAssetIntake(meshHeavy, { root: tmp, relPath: 'assets/heavy_hero.glb' });
    assert(rMeshWaived.ok && rMeshWaived.waived.includes('polycount-budget'),
      `waived heavy mesh must pass: ${JSON.stringify(rMeshWaived)}`);
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

await check('PR11-03', 'All 4 Day-1 plumbing templates exist under engine/_unity/Assets/Game/Day1Plumbing/', async () => {
  const dir = path.join(UNITY_TPL, 'Assets', 'Game', 'Day1Plumbing');
  const expected = {
    'SaveSchema.cs': ['SaveSchemaEnvelope', 'SimMigrations.Migrate', 'CurrentSchemaVersion', 'ComputeStateHash'],
    'CameraInputBaseline.cs': ['StudioCameraRig', 'InputAction', 'RebindAction', 'Orbit', 'Pan', 'Zoom'],
    'UiScaleGuard.cs': ['StudioUiScaleGuard', 'CanvasScaler', 'ScaleWithScreenSize', 'safeArea'],
    'GraphicsAudioSettings.cs': ['GameSettingsProfile', 'AudioMixer', 'MasterVolume', 'MusicVolume', 'SFXVolume', 'AmbienceVolume', 'VoicePAVolume', 'UIVolume'],
  };
  for (const [file, tokens] of Object.entries(expected)) {
    const full = path.join(dir, file);
    assert(fs.existsSync(full), `missing Day-1 plumbing template: ${file}`);
    const src = fs.readFileSync(full, 'utf8');
    for (const tok of tokens) {
      assert(src.includes(tok), `${file} missing required symbol/token: ${tok}`);
    }
  }
});

await check('PR11-04', 'Fresh new-game.mjs Unity scaffold copies Day-1 plumbing & preserves roles: { shadow: false }', async () => {
  const ngSrc = fs.readFileSync(path.join(ROOT, 'scripts', 'new-game.mjs'), 'utf8');
  assert(ngSrc.includes('roles: { shadow: false }'), 'scripts/new-game.mjs must preserve HF-03 roles: { shadow: false }');
  assert(ngSrc.includes('Day1Plumbing') || ngSrc.includes('copyDay1Plumbing'),
    'scripts/new-game.mjs must copy Day-1 plumbing templates into scaffolded Unity projects');

  const { scaffoldUnitySystems } = await import(pathToFileURL(path.join(ROOT, 'scripts', 'scaffold-unity-systems.mjs')).href);
  const { copyDay1Plumbing } = await import(pathToFileURL(path.join(ROOT, 'harness', 'asset-intake.mjs')).href);
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'pr11-newgame-'));
  try {
    const proj = path.join(tmp, 'engine', 'sample-day1');
    const sc = scaffoldUnitySystems({
      root: ROOT,
      name: 'sample-day1',
      unityDir: proj,
      bible: { techProfile: { engine: 'unity', renderPipeline: 'URP' }, systemMap: [{ name: 'Economy' }] },
      updateGameJson: false,
    });
    assert(sc.ok, `scaffoldUnitySystems failed: ${JSON.stringify(sc)}`);
    const copied = copyDay1Plumbing({ root: ROOT, unityDir: proj });
    assert(copied.ok && copied.files.length >= 5, `copyDay1Plumbing failed: ${JSON.stringify(copied)}`);
    for (const rel of [
      'Assets/Game/Day1Plumbing/SaveSchema.cs',
      'Assets/Game/Day1Plumbing/CameraInputBaseline.cs',
      'Assets/Game/Day1Plumbing/UiScaleGuard.cs',
      'Assets/Game/Day1Plumbing/GraphicsAudioSettings.cs',
      'Assets/Editor/StudioAssetPostprocessor.cs',
    ]) {
      assert(fs.existsSync(path.join(proj, rel)), `scaffolded Unity project missing ${rel}`);
    }
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

const failed = results.filter((r) => !r.ok);
console.log(`\nPR-11 verify summary: ${results.length - failed.length}/${results.length} passed`);
process.exit(failed.length ? 1 : 0);
