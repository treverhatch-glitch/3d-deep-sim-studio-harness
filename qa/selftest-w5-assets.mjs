// W5 asset ingestion: the embedded-texture budgets and the data-map compression rule of harness/asset-budgets.mjs,
// run on .glb/.gltf fixtures the test writes itself (the oversized model is declared, never written out).
import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

const GB3 = 3 * 1024 * 1024 * 1024;

const png = (w, h) => {
  const b = Buffer.alloc(33);
  Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]).copy(b);
  b.writeUInt32BE(13, 8);
  b.write('IHDR', 12, 'latin1');
  b.writeUInt32BE(w, 16);
  b.writeUInt32BE(h, 20);
  return b;
};
const tga = (w, h) => { const b = Buffer.alloc(18); b[2] = 2; b.writeUInt16LE(w, 12); b.writeUInt16LE(h, 14); b[16] = 32; return b; };

/** A .glb: a JSON chunk, then a BIN chunk whose header says `declared` bytes while only `bin` is written. */
function glb(json, bin, declared = bin.length) {
  let j = Buffer.from(JSON.stringify(json), 'utf8');
  j = Buffer.concat([j, Buffer.alloc((4 - (j.length % 4)) % 4, 0x20)]);
  const head = Buffer.alloc(12);
  head.write('glTF', 0, 'latin1');
  head.writeUInt32LE(2, 4);
  head.writeUInt32LE(12 + 8 + j.length + 8 + declared, 8);
  const ch = (len, type) => { const h = Buffer.alloc(8); h.writeUInt32LE(len, 0); h.writeUInt32LE(type, 4); return h; };
  return Buffer.concat([head, ch(j.length, 0x4e4f534a), j, ch(declared, 0x004e4942), bin]);
}

const modelJson = (extra = {}) => ({
  asset: { version: '2.0' },
  buffers: [{ byteLength: 1 }],
  bufferViews: [{ buffer: 0, byteOffset: 0, byteLength: 1 }],
  images: [{ name: 'albedo', bufferView: 0, mimeType: 'image/png' }],
  textures: [{ source: 0 }],
  materials: [{ pbrMetallicRoughness: { baseColorTexture: { index: 0 } } }],
  ...extra,
});

export async function selftest({ dir, report, tmpRoot }) {
  const mod = await import(pathToFileURL(path.join(dir, 'harness', 'asset-budgets.mjs')).href);
  const gate = await import(pathToFileURL(path.join(dir, 'harness', 'asset-gate.mjs')).href);
  let n = 0;
  const makeRoot = (assets) => {
    const root = path.join(tmpRoot, `root${n++}`);
    fs.mkdirSync(path.join(root, 'studio'), { recursive: true });
    fs.mkdirSync(path.join(root, 'assets'), { recursive: true });
    fs.writeFileSync(path.join(root, 'studio', 'game.json'), JSON.stringify({ assets: { paths: ['assets'], previewRequired: false, ...assets } }));
    return root;
  };
  const write = (root, name, buf) => { fs.writeFileSync(path.join(root, 'assets', name), buf); return path.join(root, 'assets', name); };
  const check = (root, name, ext = '.glb') => mod.assetBudgets(path.join(root, 'assets', name), ext, gate.assetConfig(root), `assets/${name}`);
  const texts = (r) => r.failures.map((f) => f.why).join('\n');

  // ---- W5-6: the weight budgets
  const root = makeRoot({});
  const cfg = gate.assetConfig(root);
  report('W5-6: the asset config carries the defaults (64 MB embedded, 512 MB decoded, compress above 2048, both rules on)',
    cfg.maxEmbeddedTextureMB === 64 && cfg.maxDecodedTextureMB === 512 && cfg.requireCompressedAbove === 2048 && cfg.textureBudgets === true && cfg.dataMaps !== false,
    JSON.stringify(cfg));
  const bigJson = modelJson({ bufferViews: [{ buffer: 0, byteOffset: 0, byteLength: GB3 }], buffers: [{ byteLength: GB3 }] });
  write(root, 'big.glb', glb(bigJson, png(16384, 16384), GB3));
  const reads = [];
  const realRead = fs.readFileSync;
  fs.readFileSync = function patched(p, ...rest) { reads.push(String(p)); return realRead.call(this, p, ...rest); };
  const rss0 = process.memoryUsage().rss;
  const t0 = Date.now();
  let big;
  try { big = check(root, 'big.glb'); } finally { fs.readFileSync = realRead; }
  const took = Date.now() - t0;
  const grew = process.memoryUsage().rss - rss0;
  const why = texts(big);
  report('W5-6: an oversized embedded RGBA32 model is rejected, naming the model, the image, its decoded MB and the budget',
    big.failures.length >= 2 && why.includes('assets/big.glb') && why.includes('"albedo"') && why.includes('1365.3 MB decoded') && why.includes('budget of 512 MB')
      && why.includes('budget of 64 MB') && big.failures.every((f) => f.check === 'texture'), why);
  report('W5-6: the oversized model is judged without reading it whole (no readFileSync on it, under 2 s, RSS grows under 50 MB)',
    !reads.some((r) => r.endsWith('big.glb')) && took < 2000 && grew < 50 * 1024 * 1024, `reads=${reads.length} ${took} ms +${grew} bytes`);
  const smallJson = modelJson({ bufferViews: [{ buffer: 0, byteOffset: 0, byteLength: 4096 }], buffers: [{ byteLength: 4096 }] });
  write(root, 'small.glb', glb(smallJson, Buffer.concat([png(256, 256), Buffer.alloc(4096 - 33)])));
  report('W5-6: the same model within budget passes', check(root, 'small.glb').failures.length === 0, texts(check(root, 'small.glb')));
  const gateRes = await gate.runAssetGate({ root, files: ['assets/big.glb'], roundTrip: false });
  report('W5-6: runAssetGate fails the oversized model with a texture line from the new check',
    gateRes.status === 'fail' && gateRes.failures.some((f) => f.check === 'texture' && /decode to 1365\.3 MB/.test(f.why)), JSON.stringify(gateRes.failures));
  const mid = modelJson({ bufferViews: [{ buffer: 0, byteOffset: 0, byteLength: 1000 }], buffers: [{ byteLength: 1000 }] });
  write(root, 'wide.glb', glb(mid, Buffer.concat([png(4096, 4096), Buffer.alloc(1000 - 33)])));
  const wide = texts(check(root, 'wide.glb'));
  report('W5-6: an image over requireCompressedAbove that is not GPU-compressed is rejected', /"albedo" 4096x4096 PNG.*not GPU-compressed/.test(wide), wide);
  const basisu = modelJson({
    bufferViews: [{ buffer: 0, byteOffset: 0, byteLength: 1000 }], buffers: [{ byteLength: 1000 }],
    textures: [{ extensions: { KHR_texture_basisu: { source: 0 } } }],
  });
  write(root, 'basis.glb', glb(basisu, Buffer.concat([png(4096, 4096), Buffer.alloc(1000 - 33)])));
  report('W5-6: the same image carried as a KHR_texture_basisu source passes', check(root, 'basis.glb').failures.length === 0, texts(check(root, 'basis.glb')));
  const ext = modelJson({ bufferViews: undefined, buffers: undefined, images: [{ uri: 'wall_diffuse.tga' }] });
  write(root, 'wall_diffuse.tga', tga(2048, 2048));
  write(root, 'ext.gltf', Buffer.from(JSON.stringify(ext)));
  const rawLow = gate.assetConfig(makeRoot({ requireCompressedAbove: 1024 }));
  const extRes = mod.assetBudgets(path.join(root, 'assets', 'ext.gltf'), '.gltf', rawLow, 'assets/ext.gltf');
  report('W5-6: a raw TGA beside a .gltf is named as raw with its size', /"wall_diffuse\.tga" 2048x2048 raw TGA \(\d+\.\d MB stored, 21\.3 MB decoded\)/.test(texts(extRes)), texts(extRes));
  const offRoot = makeRoot({ textureBudgets: false });
  write(offRoot, 'big.glb', glb(bigJson, png(16384, 16384), GB3));
  report('W5-6: assets.textureBudgets false turns the weight rules off', check(offRoot, 'big.glb').failures.length === 0 && gate.assetConfig(offRoot).textureBudgets === false);
  const tuned = makeRoot({ maxEmbeddedTextureMB: 4000, maxDecodedTextureMB: 4000, requireCompressedAbove: 20000 });
  write(tuned, 'big.glb', glb(bigJson, png(16384, 16384), GB3));
  report('W5-6: the three limits are settable in the asset config', check(tuned, 'big.glb').failures.length === 0, texts(check(tuned, 'big.glb')));

  // ---- W5-7: data maps
  const dm = { settingsFile: '*.meta', colourRe: '(?i)srgb|colou?r', linearRe: '(?i)linear' };
  const dmRoot = makeRoot({ dataMaps: dm });
  const imgs = (names) => modelJson({
    bufferViews: undefined, buffers: undefined, images: names.map((uri) => ({ uri })), textures: names.map((_, i) => ({ source: i })), materials: [],
  });
  write(dmRoot, 'rock_height.png', png(32, 32));
  write(dmRoot, 'rock_height.png.meta', 'textureType: 0\nsRGB: srgb\n');
  write(dmRoot, 'rock_albedo.png', png(32, 32));
  write(dmRoot, 'rock_albedo.png.meta', 'sRGB: srgb\n');
  write(dmRoot, 'rock.gltf', Buffer.from(JSON.stringify(imgs(['rock_height.png', 'rock_albedo.png']))));
  const bad = texts(check(dmRoot, 'rock.gltf', '.gltf'));
  report('W5-7: a height map set to colour compression (settings file) is rejected', /rock_height\.png is set to colour compression in rock_height\.png\.meta/.test(bad), bad);
  report('W5-7: a colour (albedo) map with colour compression passes', !/albedo/.test(bad), bad);
  write(dmRoot, 'rock_height.png.meta', 'space: linear\n');
  report('W5-7: the same height map with linear settings passes', check(dmRoot, 'rock.gltf', '.gltf').failures.length === 0, texts(check(dmRoot, 'rock.gltf', '.gltf')));
  write(dmRoot, 'rock_height.png.meta', 'compression: default\n');
  const noLin = texts(check(dmRoot, 'rock.gltf', '.gltf'));
  report('W5-7: with linearRe set, a data map whose settings lack it is rejected', /no linear setting/.test(noLin), noLin);
  write(dmRoot, 'rock_height.png.meta', 'sRGB: srgb\n');
  const loose = mod.assetBudgets(path.join(dmRoot, 'assets', 'rock_height.png'), '.png', gate.assetConfig(dmRoot), 'assets/rock_height.png');
  report('W5-7: a loose height map image with colour settings is rejected too', loose.failures.length === 1 && loose.failures[0].check === 'texture', texts(loose));
  const looseAlbedo = mod.assetBudgets(path.join(dmRoot, 'assets', 'rock_albedo.png'), '.png', gate.assetConfig(dmRoot), 'assets/rock_albedo.png');
  report('W5-7: a loose albedo image with colour settings passes', looseAlbedo.failures.length === 0, texts(looseAlbedo));
  const offDm = makeRoot({ dataMaps: false });
  fs.copyFileSync(path.join(dmRoot, 'assets', 'rock_height.png'), path.join(offDm, 'assets', 'rock_height.png'));
  fs.copyFileSync(path.join(dmRoot, 'assets', 'rock_height.png.meta'), path.join(offDm, 'assets', 'rock_height.png.meta'));
  const offLoose = mod.assetBudgets(path.join(offDm, 'assets', 'rock_height.png'), '.png', { ...gate.assetConfig(offDm), dataMaps: false }, 'assets/rock_height.png');
  const offWith = makeRoot({ dataMaps: false });
  fs.writeFileSync(path.join(offWith, 'assets', 'rock_height.png'), png(32, 32));
  const offRes = mod.assetBudgets(path.join(dmRoot, 'assets', 'rock_height.png'), '.png', { ...gate.assetConfig(dmRoot), dataMaps: false }, 'assets/rock_height.png');
  report('W5-7: assets.dataMaps false turns the rule off (config key and behaviour)', gate.assetConfig(offWith).dataMaps === false && offRes.failures.length === 0 && offLoose.failures.length === 0);

  // the glTF-only conflict, with no settings configured
  const conflict = modelJson({
    bufferViews: [{ buffer: 0, byteOffset: 0, byteLength: 100 }], buffers: [{ byteLength: 100 }],
    materials: [{ pbrMetallicRoughness: { baseColorTexture: { index: 0 } }, normalTexture: { index: 0 } }],
  });
  const gRoot = makeRoot({});
  write(gRoot, 'conflict.glb', glb(conflict, Buffer.concat([png(64, 64), Buffer.alloc(67)])));
  const cf = texts(check(gRoot, 'conflict.glb'));
  report('W5-7: a texture that is both a normal map and a base-colour texture is rejected (glTF only)', /data map conflict: image "albedo" is a normal map and also a baseColor colour texture/.test(cf), cf);
  const sep = modelJson({
    bufferViews: [{ buffer: 0, byteOffset: 0, byteLength: 100 }, { buffer: 0, byteOffset: 100, byteLength: 100 }], buffers: [{ byteLength: 200 }],
    images: [{ name: 'albedo', bufferView: 0 }, { name: 'nrm', bufferView: 1 }], textures: [{ source: 0 }, { source: 1 }],
    materials: [{ pbrMetallicRoughness: { baseColorTexture: { index: 0 } }, normalTexture: { index: 1 } }],
  });
  write(gRoot, 'sep.glb', glb(sep, Buffer.concat([png(64, 64), Buffer.alloc(67), png(64, 64), Buffer.alloc(67)])));
  report('W5-7: separate colour and normal textures pass, and with no settings configured the rule stays silent otherwise', check(gRoot, 'sep.glb').failures.length === 0, texts(check(gRoot, 'sep.glb')));
  const offG = makeRoot({ dataMaps: false });
  write(offG, 'conflict.glb', glb(conflict, Buffer.concat([png(64, 64), Buffer.alloc(67)])));
  report('W5-7: assets.dataMaps false also silences the glTF conflict', check(offG, 'conflict.glb').failures.length === 0);
  report('W5-7: toRegex reads a leading (?i) as a case-insensitive flag', mod.toRegex('(?i)_height\\b')?.test('rock_HEIGHT.png') === true && mod.toRegex('(') === null);
}
