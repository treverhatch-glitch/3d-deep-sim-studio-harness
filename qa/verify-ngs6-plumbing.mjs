#!/usr/bin/env node
/**
 * qa/verify-ngs6-plumbing.mjs — PR-11: asset intake (stamp, gate, waivers), the texture import rules by game dimension,
 * and the day-1 files of a new Unity project. The C# is text here (no editor): its rule choice is run by applying the
 * settings file's own patterns, and its structure is read. Not compiled.
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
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

const load = (rel) => import(pathToFileURL(path.join(ROOT, rel)).href);
const putJson = (f, v) => {
  fs.mkdirSync(path.dirname(f), { recursive: true });
  fs.writeFileSync(f, JSON.stringify(v, null, 2));
};
const temp = async (tag, fn) => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), tag));
  try {
    await fn(tmp);
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
};

await check('PR11-01', 'texture rules follow the dimension: 2D sprites point, no mipmaps, lossless; 3D keeps its settings', () =>
  temp('pr11-rules-', async (tmp) => {
    const { importSettings, textureRuleFor } = await load('harness/asset-intake.mjs');
    const pick = (cfg, file) => {
      putJson(path.join(tmp, 'studio', 'game.json'), cfg);
      return textureRuleFor(importSettings(tmp), file);
    };
    const isSprite = (r, filter = 'point') => r?.filter === filter && r.mipmaps === false && r.lossless === true;
    assert(isSprite(pick({ dimension: '2d' }, 'Assets/Art/hero.png')), 'a 2D game: every texture is a sprite');
    assert(isSprite(pick({ dimension: '2.5d' }, 'Assets/Art/sprites/hero.png')), 'a 2.5D game: the sprite folders');
    assert(pick({ dimension: '2.5d' }, 'Assets/Art/rock_albedo.png') === null, 'a 2.5D game: other textures keep the 3D settings');
    assert(pick({}, 'Assets/Sprites/hero.png') === null, 'a 3D game keeps its settings');
    const named = { assets: { sprites: { folders: ['Hud+Icons'], filter: 'bilinear' } } };
    assert(
      isSprite(pick(named, 'Assets/Hud+Icons/a.png'), 'bilinear') && pick(named, 'Assets/HudIcons/a.png') === null,
      'a named folder is matched as written',
    );
    const { default: fragment } = await load('harness/config-schemas/assets.mjs');
    assert(
      !fragment.validate(named).length && fragment.validate({ assets: { sprites: { filter: 'soft', folders: [], x: 1 } } }).length === 3,
      'the fragment names bad values',
    );
  }),
);

await check(
  'PR11-01b',
  'StudioAssetPostprocessor.cs reads StudioImport.json, not game.json, and applies each field of a rule (text only)',
  async () => {
    const src = fs.readFileSync(path.join(UNITY_TPL, 'Assets', 'Editor', 'StudioAssetPostprocessor.cs'), 'utf8');
    const code = src.replace(/\/\/[^\n]*/g, '');
    const { importSettings, IMPORT_SETTINGS_REL } = await load('harness/asset-intake.mjs');
    assert(IMPORT_SETTINGS_REL.split('/').every((p) => code.includes(`"${p}"`)) && !/game\.json/.test(code), 'the settings file it opens');
    const tex = code.slice(code.indexOf('void OnPreprocessTexture'), code.indexOf('void OnPreprocessAudio'));
    assert(
      /rule != null \? rule\.mipmaps : !isUi/.test(tex) && /filterMode = FilterOf\(rule\)/.test(tex),
      'mipmaps and filter come from the rule',
    );
    assert(
      tex.indexOf('rule.lossless') < tex.indexOf('TextureImporterCompression.Uncompressed') &&
        tex.indexOf('.Uncompressed') < tex.indexOf('TextureImporterFormat.BC7'),
      'a lossless rule comes before the BC7 branch',
    );
    await temp('pr11-cs-', async (tmp) => {
      putJson(path.join(tmp, 'studio', 'game.json'), { dimension: '2d' });
      const cls = code.slice(code.indexOf('class TextureRule'), code.indexOf('class ImportSettings'));
      for (const k of Object.keys(importSettings(tmp).textureRules[0]))
        assert(new RegExp(`public (string|bool) ${k}\\b`).test(cls), `TextureRule has no field ${k}`);
    });
    assert((code.match(/\{/g) || []).length === (code.match(/\}/g) || []).length, 'unbalanced braces');
  },
);

await check('PR11-02', 'Mesh/rig/polycount/texture/WAV intake validation and waivers', async () => {
  const intake = await load('harness/asset-intake.mjs');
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
    assert(
      !rTexBig.ok && rTexBig.violations.some((v) => v.rule === 'texture-max-px'),
      `4096px PNG must fail texture-max-px without waiver: ${JSON.stringify(rTexBig)}`,
    );

    const rMeshOk = intake.validateAssetIntake(meshOk, { root: tmp, relPath: 'assets/crate.glb' });
    assert(
      rMeshOk.ok && rMeshOk.metrics.triangles === 500 && rMeshOk.metrics.rigged === false,
      `valid crate.glb failed: ${JSON.stringify(rMeshOk)}`,
    );

    const rMeshRig = intake.validateAssetIntake(meshRig, { root: tmp, relPath: 'assets/worker.glb' });
    assert(
      rMeshRig.ok && rMeshRig.metrics.rigged === true && rMeshRig.metrics.bones === 3,
      `rigged worker.glb failed: ${JSON.stringify(rMeshRig)}`,
    );

    const rMeshHeavy = intake.validateAssetIntake(meshHeavy, { root: tmp, relPath: 'assets/heavy_hero.glb' });
    assert(
      !rMeshHeavy.ok && rMeshHeavy.violations.some((v) => v.rule === 'polycount-budget'),
      `9000-tri GLB must fail polycount-budget without waiver: ${JSON.stringify(rMeshHeavy)}`,
    );

    const rWavOk = intake.validateAssetIntake(wavOk, { root: tmp, relPath: 'assets/beep.wav' });
    assert(rWavOk.ok, `valid WAV failed: ${JSON.stringify(rWavOk)}`);
    const rWavBad = intake.validateAssetIntake(wavBad, { root: tmp, relPath: 'assets/broken.wav' });
    assert(!rWavBad.ok, 'corrupt WAV must fail intake');

    // Add explicit waiver in studio/assets/waivers.json -> previously failing assets now pass with waived[]
    const waiverFile = path.join(tmp, 'studio', 'assets', 'waivers.json');
    fs.mkdirSync(path.dirname(waiverFile), { recursive: true });
    fs.writeFileSync(
      waiverFile,
      JSON.stringify(
        {
          waivers: [
            { path: 'assets/oversized_albedo.png', rules: ['texture-max-px'], reason: 'hero sky dome', approvedBy: 'fable' },
            { path: 'assets/heavy_hero.glb', rules: ['polycount-budget'], reason: 'hero landmark', approvedBy: 'fable' },
          ],
        },
        null,
        2,
      ),
    );

    const rTexWaived = intake.validateAssetIntake(texBig, { root: tmp, relPath: 'assets/oversized_albedo.png' });
    assert(rTexWaived.ok && rTexWaived.waived.includes('texture-max-px'), `waived texture must pass: ${JSON.stringify(rTexWaived)}`);
    const rMeshWaived = intake.validateAssetIntake(meshHeavy, { root: tmp, relPath: 'assets/heavy_hero.glb' });
    assert(
      rMeshWaived.ok && rMeshWaived.waived.includes('polycount-budget'),
      `waived heavy mesh must pass: ${JSON.stringify(rMeshWaived)}`,
    );
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

await check(
  'PR11-02b',
  'the assets gate: a file intake read is held to the rules; one it could not read, or recorded before, is a warning',
  () =>
    temp('pr11-gate-', async (tmp) => {
      const SKIP = /^(\.git|node_modules|\.studio|\.lanes|engine|web|bench|assets)(\/|$)/;
      fs.cpSync(ROOT, tmp, { recursive: true, filter: (f) => !SKIP.test(path.relative(ROOT, f).split(path.sep).join('/')) });
      const node = (...args) => {
        const r = spawnSync(process.execPath, args, { cwd: tmp, encoding: 'utf8', windowsHide: true });
        return { code: r.status, out: r.stdout, err: r.stderr };
      };
      const put = (rel, buf) => {
        fs.mkdirSync(path.dirname(path.join(tmp, rel)), { recursive: true });
        fs.writeFileSync(path.join(tmp, rel), buf);
      };
      const add = (rel) =>
        node('harness/assets.mjs', 'add', rel, '--use', 'game', '--owner', 'qa', '--licence', 'own work', '--by', 'hatch');
      const gate = () => node('scripts/check-assets.mjs');
      const man = path.join(tmp, 'studio', 'assets', 'manifest.json');
      const row = (rel) => JSON.parse(fs.readFileSync(man, 'utf8')).assets.find((a) => a.file === rel);
      put('assets/own/standin.glb', 'model');
      put('assets/own/crate.glb', makeMinimalGlb({ triangles: 500 }));
      const a = [add('assets/own/standin.glb'), add('assets/own/crate.glb')];
      assert(
        a.every((r) => r.code === 0) &&
          /intake unreadable \(mesh-parse\)/.test(a[0].err) &&
          row('assets/own/crate.glb').intake.status === 'passed',
        JSON.stringify(a),
      );
      const g1 = gate();
      assert(
        g1.code === 0 && /1 file\(s\) not intake-checked: assets\/own\/standin\.glb/.test(g1.err) && !/WARN/.test(g1.out),
        JSON.stringify(g1),
      );
      put('assets/own/heavy.glb', makeMinimalGlb({ triangles: 9000 }));
      const h = add('assets/own/heavy.glb');
      const g2 = gate();
      assert(h.code === 0 && g2.code === 1 && /heavy\.glb failed intake \(polycount-budget\)/.test(g2.out), JSON.stringify({ h, g2 }));
      putJson(path.join(tmp, 'studio', 'assets', 'waivers.json'), {
        waivers: [{ path: 'assets/own/heavy.glb', rules: ['polycount-budget'], reason: 'landmark', approvedBy: 'owner' }],
      });
      assert(gate().code === 0, 'a waiver clears it');
      fs.rmSync(path.join(tmp, 'studio', 'assets', 'waivers.json'));
      const m = JSON.parse(fs.readFileSync(man, 'utf8')); // as a record from before intake
      for (const x of m.assets) delete x.intake;
      putJson(man, m);
      const g3 = gate();
      assert(g3.code === 0 && /3 file\(s\) not intake-checked/.test(g3.err) && /recorded before intake/.test(g3.err), JSON.stringify(g3));
      const u = node('harness/assets.mjs', 'update', 'assets/own/heavy.glb', '--by', 'hatch');
      assert(u.code === 0 && row('assets/own/heavy.glb').intake.status === 'failed' && gate().code === 1, 'update runs the check again');
    }),
);

await check('PR11-03', 'All 4 Day-1 plumbing templates exist under engine/_unity/Assets/Game/Day1Plumbing/', async () => {
  const dir = path.join(UNITY_TPL, 'Assets', 'Game', 'Day1Plumbing');
  const expected = {
    '../StudioSaveFile.cs': ['File.Replace', 'BackupOf', 'InvalidOperationException'],
    'CameraInputBaseline.cs': ['StudioCameraRig', 'InputAction', 'RebindAction', 'Orbit', 'Pan', 'Zoom'],
    'UiScaleGuard.cs': ['StudioUiScaleGuard', 'CanvasScaler', 'ScaleWithScreenSize', 'safeArea'],
    'GraphicsAudioSettings.cs': [
      'GameSettingsProfile',
      'AudioMixer',
      'MasterVolume',
      'MusicVolume',
      'SFXVolume',
      'AmbienceVolume',
      'VoicePAVolume',
      'UIVolume',
    ],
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

await check('PR11-04', 'a new Unity game gets the day-1 files, import settings for its dimension; the gate sees them drift', () =>
  temp('pr11-newgame-', async (tmp) => {
    const { newGameConfig, scaffoldEngine } = await load('scripts/new-game-config.mjs');
    const { config, error } = newGameConfig({ root: ROOT, name: 'sample-day1', engine: 'unity' });
    assert(!error, error);
    fs.cpSync(UNITY_TPL, path.join(tmp, 'engine', '_unity'), { recursive: true });
    const game = path.join(tmp, 'studio', 'game.json');
    putJson(game, { ...config, dimension: '2d' });
    putJson(path.join(tmp, 'studio', 'bible', 'bible.json'), {
      techProfile: { engine: 'unity', renderPipeline: 'URP' },
      systemMap: [{ name: 'Economy' }],
    });
    await scaffoldEngine({ root: tmp, name: 'sample-day1', engine: 'unity', keepActive: true });
    const { DAY1_PLUMBING_FILES, IMPORT_SETTINGS_REL, importProjects, importSettingsProblem, writeImportSettings } =
      await load('harness/asset-intake.mjs');
    const proj = path.join(tmp, 'engine', 'sample-day1');
    for (const rel of DAY1_PLUMBING_FILES) assert(fs.existsSync(path.join(proj, rel)), `scaffolded Unity project missing ${rel}`);
    const at = { root: tmp, unityDir: proj };
    assert(JSON.parse(fs.readFileSync(path.join(proj, IMPORT_SETTINGS_REL), 'utf8')).textureRules[0].filter === 'point', 'the 2D rule');
    assert(JSON.stringify(importProjects(tmp)) === JSON.stringify([proj]) && importSettingsProblem(at) === '', importSettingsProblem(at));
    putJson(game, { ...config, dimension: '3d' });
    assert(/does not match studio\/game\.json/.test(importSettingsProblem(at)), 'a changed dimension must be named');
    writeImportSettings(at);
    assert(importSettingsProblem(at) === '', 'written again');
  }),
);

const failed = results.filter((r) => !r.ok);
console.log(`\nPR-11 verify summary: ${results.length - failed.length}/${results.length} PASS`);
process.exit(failed.length ? 1 : 0);
