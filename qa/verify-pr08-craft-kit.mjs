/**
 * qa/verify-pr08-craft-kit.mjs — fail-before / pass-after regressions for PR-08:
 * single-pipeline manifest lock (URP XOR HDRP), Linear color space (m_ActiveColorSpace: 1),
 * StudioCraftValidator.cs URP/HDRP 17.6.0 API checks & safe Placeholder check (no CompareTag),
 * Day-0 kit assets + GoldenLookDev.unity, and C-31 image header parsers + loose image budgets.
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const J = (x) => JSON.stringify(x);
const mk = (p) => { fs.mkdirSync(p, { recursive: true }); return p; };
const wf = (p, b) => { mk(path.dirname(p)); fs.writeFileSync(p, b); };
const rd = (p) => { try { return fs.readFileSync(p, 'utf8'); } catch { return null; } };
const url = (dir, rel) => pathToFileURL(path.join(dir, rel)).href;

function makePng(w, h) {
  const b = Buffer.alloc(33);
  Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]).copy(b);
  b.writeUInt32BE(13, 8);
  b.write('IHDR', 12, 'latin1');
  b.writeUInt32BE(w, 16);
  b.writeUInt32BE(h, 20);
  return b;
}

function makeWebpVp8x(w, h) {
  const b = Buffer.alloc(30);
  b.write('RIFF', 0, 'latin1');
  b.writeUInt32LE(22, 4);
  b.write('WEBP', 8, 'latin1');
  b.write('VP8X', 12, 'latin1');
  b.writeUInt32LE(10, 16);
  const ww = w - 1; const hh = h - 1;
  b[24] = ww & 0xff; b[25] = (ww >> 8) & 0xff; b[26] = (ww >> 16) & 0xff;
  b[27] = hh & 0xff; b[28] = (hh >> 8) & 0xff; b[29] = (hh >> 16) & 0xff;
  return b;
}

function makeTga(w, h) {
  const b = Buffer.alloc(18);
  b[2] = 2;
  b.writeUInt16LE(w, 12);
  b.writeUInt16LE(h, 14);
  b[16] = 32;
  return b;
}

function makeKtx2(w, h) {
  const b = Buffer.alloc(48);
  Buffer.from([0xab, 0x4b, 0x54, 0x58, 0x20, 0x32, 0x30, 0xbb, 0x0d, 0x0a, 0x1a, 0x0a]).copy(b);
  b.writeUInt32LE(w, 20);
  b.writeUInt32LE(h, 24);
  return b;
}

function makeExr(w, h) {
  const head = Buffer.from([0x76, 0x2f, 0x31, 0x01, 0x02, 0x00, 0x00, 0x00]);
  const name = Buffer.from('dataWindow\0box2i\0', 'latin1');
  const len = Buffer.alloc(4); len.writeInt32LE(16, 0);
  const box = Buffer.alloc(16);
  box.writeInt32LE(0, 0); box.writeInt32LE(0, 4);
  box.writeInt32LE(w - 1, 8); box.writeInt32LE(h - 1, 12);
  return Buffer.concat([head, name, len, box, Buffer.from([0])]);
}

function makeHdr(w, h) {
  return Buffer.from(`#?RADIANCE\nFORMAT=32-bit_rle_rgbe\n\n-Y ${h} +X ${w}\n`, 'latin1');
}

async function testManifestAndLinear({ dir, T, ok }) {
  const tpl = path.join(dir, 'engine', '_unity');
  const mf = JSON.parse(rd(path.join(tpl, 'Packages', 'manifest.json')) || '{}');
  const deps = mf.dependencies || {};
  const hasUrp = Boolean(deps['com.unity.render-pipelines.universal']);
  const hasHdrp = Boolean(deps['com.unity.render-pipelines.high-definition']);
  ok('PR08-01: engine/_unity manifest locks exactly one render pipeline at 17.6.0 (URP XOR HDRP)',
    (hasUrp !== hasHdrp) && (deps['com.unity.render-pipelines.universal'] === '17.6.0'
      || deps['com.unity.render-pipelines.high-definition'] === '17.6.0'),
    J({ hasUrp, hasHdrp, urp: deps['com.unity.render-pipelines.universal'], hdrp: deps['com.unity.render-pipelines.high-definition'] }));

  const ps = rd(path.join(tpl, 'ProjectSettings', 'ProjectSettings.asset')) || '';
  ok('PR08-02: ProjectSettings.asset sets m_ActiveColorSpace: 1 (Linear)',
    /^\s*m_ActiveColorSpace:\s*1\b/m.test(ps), ps);

  const craftPath = path.join(dir, 'harness', 'unity-craft.mjs');
  const chkTpl = rd(path.join(dir, 'scripts', 'check-unity-template.mjs')) || '';
  if (!fs.existsSync(craftPath)) {
    ok('PR08-03: unity-craft manifest/Linear checks reject dual-pipeline, no-pipeline, mismatch, and Gamma', false, 'harness/unity-craft.mjs missing');
    return;
  }
  const { checkUnityManifestAndColorSpace } = await import(url(dir, 'harness/unity-craft.mjs'));
  const good = checkUnityManifestAndColorSpace(tpl, { expectedPipeline: 'URP' });
  const fix = (name, d, cs) => {
    const p = mk(path.join(T, name));
    wf(path.join(p, 'Packages/manifest.json'), J({ dependencies: d }));
    wf(path.join(p, 'ProjectSettings/ProjectSettings.asset'), cs);
    return checkUnityManifestAndColorSpace(p);
  };
  const both = fix('both', { 'com.unity.render-pipelines.universal': '17.6.0', 'com.unity.render-pipelines.high-definition': '17.6.0' }, '  m_ActiveColorSpace: 1\n');
  const none = fix('none', { 'com.unity.inputsystem': '1.20.1' }, '  m_ActiveColorSpace: 1\n');
  const gamma = fix('gamma', { 'com.unity.render-pipelines.universal': '17.6.0' }, '  m_ActiveColorSpace: 0\n');
  const mismatch = checkUnityManifestAndColorSpace(tpl, { expectedPipeline: 'HDRP' });
  ok('PR08-03: unity-craft manifest/Linear checks wired in check-unity-template and reject dual/none/Gamma/mismatch',
    good.ok && !both.ok && !none.ok && !gamma.ok && !mismatch.ok && chkTpl.includes('checkUnityManifestAndColorSpace'),
    J({ good, both, none, gamma, mismatch }));
}

async function testValidatorAndAssets({ dir, ok }) {
  const tpl = path.join(dir, 'engine', '_unity');
  const core = rd(path.join(tpl, 'Assets/Editor/StudioCraft/StudioCraftValidator.cs')) || '';
  const urp = rd(path.join(tpl, 'Assets/Editor/StudioCraft/URP/StudioCraftUrpValidator.cs')) || '';
  const hdrp = rd(path.join(tpl, 'Assets/Editor/StudioCraft/HDRP/StudioCraftHdrpValidator.cs')) || '';
  const allCs = `${core}\n${urp}\n${hdrp}`;

  ok('PR08-04: StudioCraftValidator.cs + URP/HDRP adapters exist with verified 17.6.0 APIs and zero CompareTag("Placeholder")',
    Boolean(core && urp && hdrp)
    && core.includes('RunBatch')
    && core.includes('GetSourceTextureWidthAndHeight')
    && core.includes('GetIndexCount')
    && core.includes('Library/unity default resources')
    && core.includes('.lightUnit')
    && !/CompareTag\s*\(\s*"Placeholder"\s*\)/.test(allCs)
    && urp.includes('m_RendererDataList') && urp.includes('m_Settings.Intensity')
    && hdrp.includes('ScreenSpaceAmbientOcclusion') && hdrp.includes('ContactShadows') && hdrp.includes('TryGet<Exposure>'),
    J({ core: Boolean(core), urp: Boolean(urp), hdrp: Boolean(hdrp), hasCompareTag: /CompareTag\s*\(\s*"Placeholder"\s*\)/.test(allCs) }));

  const reqAssets = [
    'Assets/Rendering/StudioURPAsset.asset',
    'Assets/Rendering/StudioURPRenderer.asset',
    'Assets/Rendering/StudioDay0VolumeProfile.asset',
    'Assets/Scenes/GoldenLookDev.unity',
    'ProjectSettings/GraphicsSettings.asset',
  ];
  const missing = reqAssets.filter((r) => !fs.existsSync(path.join(tpl, r)));
  const gs = rd(path.join(tpl, 'ProjectSettings/GraphicsSettings.asset')) || '';
  ok('PR08-05: Day-0 URP lighting kit assets, GoldenLookDev.unity, and GraphicsSettings pipeline assignment shipped',
    missing.length === 0 && /m_CustomRenderPipeline:\s*\{fileID:/.test(gs),
    J({ missing, hasPipeline: /m_CustomRenderPipeline:\s*\{fileID:/.test(gs) }));
}

async function testImageParsersAndLooseBudgets({ dir, T, ok }) {
  const gate = await import(url(dir, 'harness/asset-gate.mjs'));
  const bud = await import(url(dir, 'harness/asset-budgets.mjs'));

  const res = {
    webp: gate.imageSize(makeWebpVp8x(640, 480)),
    tga: gate.imageSize(makeTga(512, 256)),
    ktx2: gate.imageSize(makeKtx2(1024, 512)),
    exr: gate.imageSize(makeExr(2048, 1024)),
    hdr: gate.imageSize(makeHdr(2048, 1024)),
  };
  ok('PR08-06: asset-gate.imageSize parses WebP, TGA, KTX2, EXR, and HDR headers (C-31)',
    res.webp?.w === 640 && res.webp?.h === 480
    && res.tga?.w === 512 && res.tga?.h === 256
    && res.ktx2?.w === 1024 && res.ktx2?.h === 512
    && res.exr?.w === 2048 && res.exr?.h === 1024
    && res.hdr?.w === 2048 && res.hdr?.h === 1024,
    J(res));

  const loosePng = path.join(T, 'big_loose.png');
  wf(loosePng, Buffer.concat([makePng(4096, 4096), Buffer.alloc(50000)]));
  const rLoose = bud.assetBudgets(loosePng, '.png', {
    textureBudgets: true, requireCompressedAbove: 2048, maxImagePx: 512, maxTotalMb: 0.01,
  }, 'assets/big_loose.png');
  const smallPng = path.join(T, 'small_loose.png');
  wf(smallPng, makePng(256, 256));
  const rSmall = bud.assetBudgets(smallPng, '.png', {
    textureBudgets: true, requireCompressedAbove: 2048, maxDecodedTextureMB: 512,
  }, 'assets/small_loose.png');
  ok('PR08-07: asset-budgets enforces textureBudgets on loose non-glTF images (C-31)',
    rLoose.failures.length >= 2 && rSmall.failures.length === 0,
    J({ loose: rLoose.failures, small: rSmall.failures }));
}

export async function verify({ dir, report, tmpRoot }) {
  const T = mk(path.join(tmpRoot, `pr08-${process.pid}`));
  const ok = (name, cond, detail) => report(name, Boolean(cond), cond ? '' : String(detail).slice(0, 1200));
  await testManifestAndLinear({ dir, T, ok });
  await testValidatorAndAssets({ dir, ok });
  await testImageParsersAndLooseBudgets({ dir, T, ok });
}

if (process.argv[1] && path.resolve(process.argv[1]) === path.resolve(fileURLToPath(import.meta.url))) {
  const dir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
  const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'verify-pr08-'));
  let bad = 0; let total = 0;
  const report = (label, pass, detail = '') => {
    total += 1;
    console.log(`[pr08] ${pass ? 'PASS' : 'FAIL'} ${label}${pass ? '' : ` :: ${detail}`}`);
    if (!pass) bad += 1;
  };
  verify({ dir, report, tmpRoot })
    .catch((e) => { bad += 1; console.error(`[pr08] ERROR ${e.stack || e}`); })
    .finally(() => {
      fs.rmSync(tmpRoot, { recursive: true, force: true });
      console.log(`[pr08] SUMMARY ${total - bad}/${total} PASS, ${bad}/${total} FAIL`);
      process.exit(bad ? 1 : 0);
    });
}
