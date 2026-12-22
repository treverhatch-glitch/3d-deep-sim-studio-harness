/**
 * harness/asset-budgets.mjs — the asset gate's texture-weight and data-map checks for glTF models and loose images.
 * Reads only headers through file descriptors (the glTF JSON chunk, then 64 KB at each image), so a model with gigabytes
 * of embedded texture data is judged without being loaded. Limits come from studio/game.json "assets":
 * maxEmbeddedTextureMB (64), maxDecodedTextureMB (512), requireCompressedAbove (2048 px), textureBudgets (false = off),
 * dataMaps (false = off, or { nameRe, settingsFile, colourRe, linearRe }). The edge limit is the gate's textureMaxPx.
 * In a game that chose its budgets (config-schemas/quality.mjs) the flat ceilings rise to its highest class: which class
 * an asset is, and what that class may weigh, is harness/pipelines/asset/budgets.mjs.
 */
import fs from 'node:fs';
import path from 'node:path';
import { imageSize } from './asset-gate.mjs';
import { budgetsChosen, flatCeilings } from './config-schemas/quality.mjs';

const HEAD_BYTES = 65536;
const JSON_CAP = 256 * 1024 * 1024;
const BIG_MODEL = 512 * 1024 * 1024;
const MB = 1048576;
const NO_MIPS = new Set([9728, 9729]);
const IMAGE_FILE = /\.(png|jpe?g|webp|tga|bmp|ktx2|dds|exr|hdr)$/i;
const DEFAULT_NAME_RE = '(?i)(_|-)(height|mask|normal|nrm|rough|metal|ao|orm|data)\\b';

/** The flat limits of a game that chose its budgets: no lower than its highest class, so none refuses what a class allows. */
function classCeilings(own) {
  if (!budgetsChosen(own)) return {};
  const top = flatCeilings(own);
  const atLeast = (v, d) => Math.max(Number(v) > 0 ? Number(v) : 0, d);
  return { triangleBudget: { lod0: top.maxTriangles }, textureMaxPx: atLeast(own.textureMaxPx, top.maxTexturePx),
    requireCompressedAbove: atLeast(own.requireCompressedAbove, top.maxTexturePx) };
}

/** The budget keys of the asset config, from the game's "assets" block (or null). */
export function budgetConfig(own) {
  const n = (v, d) => (Number(v) > 0 ? Number(v) : d);
  const dm = own?.dataMaps;
  return {
    textureBudgets: own?.textureBudgets !== false,
    maxEmbeddedTextureMB: n(own?.maxEmbeddedTextureMB, 64),
    maxDecodedTextureMB: n(own?.maxDecodedTextureMB, 512),
    requireCompressedAbove: n(own?.requireCompressedAbove, 2048),
    dataMaps: dm === false ? false : dm && typeof dm === 'object' && !Array.isArray(dm) ? dm : {},
    sanitizer: own?.sanitizer === false ? false : { rules: Array.isArray(own?.sanitizer?.rules) ? own.sanitizer.rules : [] },
    dedup: own?.dedup === false ? false : { allowlist: (Array.isArray(own?.dedup?.allowlist) ? own.dedup.allowlist : []).map(String) },
    ...classCeilings(own),
  };
}

const mbText = (bytes) => `${(bytes / MB).toFixed(1)} MB`;

/** A regex from a config string; a leading (?i) means case-insensitive. Null when it doesn't compile. */
export function toRegex(text) {
  if (typeof text !== 'string' || !text) return null;
  const ci = text.startsWith('(?i)');
  try { return new RegExp(ci ? text.slice(4) : text, ci ? 'i' : ''); } catch { return null; }
}

/** Up to n bytes at a file offset, whatever the file's size (fewer when the file ends first). */
function readAt(fd, off, n) {
  const b = Buffer.alloc(n);
  let got = 0;
  while (got < n) {
    const r = fs.readSync(fd, b, got, n - got, off + got);
    if (r <= 0) break;
    got += r;
  }
  return b.subarray(0, got);
}

function readBytes(file, off, n) {
  const fd = fs.openSync(file, 'r');
  try { return readAt(fd, off, Math.min(n, HEAD_BYTES)); } finally { fs.closeSync(fd); }
}

/** { json, binOff, size } of a .glb (JSON chunk read, BIN chunk located) or .gltf (the JSON file). Throws when malformed. */
function readHead(abs, ext) {
  const fd = fs.openSync(abs, 'r');
  try {
    const size = fs.fstatSync(fd).size;
    if (ext === '.gltf') {
      if (size > JSON_CAP) throw new Error('glTF JSON too large');
      return { json: JSON.parse(readAt(fd, 0, size).toString('utf8')), binOff: -1, size };
    }
    if (readAt(fd, 0, 4).toString('latin1') !== 'glTF') throw new Error('not a binary glTF');
    let off = 12;
    let json = null;
    let binOff = -1;
    while (off + 8 <= size && !(json && binOff >= 0)) {
      const h = readAt(fd, off, 8);
      const len = h.readUInt32LE(0);
      const type = h.readUInt32LE(4);
      if (type === 0x4e4f534a) {
        if (len > JSON_CAP) throw new Error('glTF JSON too large');
        json = JSON.parse(readAt(fd, off + 8, len).toString('utf8').replace(/[\0 ]+$/, ''));
      } else if (type === 0x004e4942) binOff = off + 8;
      off += 8 + len + ((4 - (len % 4)) % 4);
    }
    if (!json) throw new Error('no JSON chunk');
    return { json, binOff, size };
  } finally {
    fs.closeSync(fd);
  }
}

function exrInfo(buf) {
  let off = 8;
  const out = { format: 'exr', gpu: false };
  const str = () => {
    const e = buf.indexOf(0, off);
    const s = e < 0 ? null : buf.toString('latin1', off, e);
    off = e + 1;
    return s;
  };
  while (off < buf.length) {
    const name = str();
    if (!name) break;
    str();
    if (off + 4 > buf.length) break;
    const len = buf.readInt32LE(off);
    off += 4;
    if (name === 'dataWindow' && off + 16 <= buf.length) {
      out.w = buf.readInt32LE(off + 8) - buf.readInt32LE(off) + 1;
      out.h = buf.readInt32LE(off + 12) - buf.readInt32LE(off + 4) + 1;
    }
    if (name === 'compression' && off < buf.length) out.raw = buf[off] === 0;
    off += len;
  }
  return out.w > 0 ? out : null;
}

/** { format, w, h, gpu?, raw? } from an image file's first bytes, or null. `hint` is a file name or mime type. */
export function headerInfo(buf, hint = '') {
  const s = imageSize(buf);
  if (s) return s;
  const word = (o) => buf.readUInt32LE(o);
  if (buf.length >= 48 && buf.toString('latin1', 1, 7) === 'KTX 20') return { format: 'ktx2', w: word(20), h: word(24), gpu: true };
  if (buf.length >= 128 && buf.toString('latin1', 0, 4) === 'DDS ') return { format: 'dds', w: word(16), h: word(12), gpu: true };
  if (buf.length >= 26 && buf.toString('latin1', 0, 2) === 'BM') {
    return { format: 'bmp', w: buf.readInt32LE(18), h: Math.abs(buf.readInt32LE(22)), raw: true };
  }
  if (buf.length >= 16 && buf.readUInt32BE(0) === 0x762f3101) return exrInfo(buf);
  const rad = buf.toString('latin1', 0, Math.min(buf.length, 512)).match(/^#\?(?:RADIANCE|RGBE)[\s\S]*?[-+]Y (\d+) [-+]X (\d+)/);
  if (rad) return { format: 'hdr', w: Number(rad[2]), h: Number(rad[1]) };
  if (/tga/i.test(hint) && buf.length >= 18 && [1, 2, 3, 9, 10, 11].includes(buf[2])) {
    return { format: 'tga', w: buf.readUInt16LE(12), h: buf.readUInt16LE(14), raw: true };
  }
  return null;
}

const dataBytes = (uri) => Buffer.from(uri.slice(uri.indexOf(',') + 1), 'base64');

/** Where an image's bytes are: { file, off, len, embedded } | { bytes, len, embedded } | null. */
function locate(json, im, head, abs) {
  const dir = path.dirname(abs);
  const ext = (f) => path.join(dir, decodeURIComponent(f));
  if (im.bufferView !== undefined) {
    const bv = json.bufferViews?.[im.bufferView];
    if (!bv) return null;
    const off = Number(bv.byteOffset) || 0;
    const len = Number(bv.byteLength) || 0;
    const uri = json.buffers?.[bv.buffer || 0]?.uri;
    if (typeof uri !== 'string') return head.binOff >= 0 ? { file: abs, off: head.binOff + off, len, embedded: true } : null;
    if (uri.startsWith('data:')) return { bytes: dataBytes(uri).subarray(off, off + len), len, embedded: true };
    return { file: ext(uri), off, len, embedded: true };
  }
  if (typeof im.uri !== 'string') return null;
  if (im.uri.startsWith('data:')) { const b = dataBytes(im.uri); return { bytes: b, len: b.length, embedded: true }; }
  try { return { file: ext(im.uri), off: 0, len: fs.statSync(ext(im.uri)).size, embedded: false }; } catch { return null; }
}

const textureSource = (t) => t?.source ?? t?.extensions?.KHR_texture_basisu?.source;

/** Images used as colour and as data by the materials: { colour: Map(image -> role), data: Map(image -> role) }. */
export function textureUses(json) {
  const colour = new Map();
  const data = new Map();
  const put = (map, info, role) => {
    const src = textureSource(json.textures?.[info?.index]);
    if (src !== undefined && !map.has(src)) map.set(src, role);
  };
  for (const m of json.materials || []) {
    const pbr = m.pbrMetallicRoughness || {};
    put(colour, pbr.baseColorTexture, 'baseColor');
    put(colour, m.emissiveTexture, 'emissive');
    put(data, m.normalTexture, 'normal');
    put(data, m.occlusionTexture, 'occlusion');
    put(data, pbr.metallicRoughnessTexture, 'metallicRoughness');
  }
  return { colour, data };
}

const usesMips = (json, i) => {
  const mine = (json.textures || []).filter((t) => textureSource(t) === i);
  return !(mine.length && mine.every((t) => NO_MIPS.has(json.samplers?.[t.sampler]?.minFilter)));
};

/** Every image of the model with its size and weight: [{ i, name, format, w, h, stored, embedded, gpu, raw, decoded, file }]. */
function modelImages(json, head, abs) {
  const basisu = new Set((json.textures || []).map((t) => t.extensions?.KHR_texture_basisu?.source).filter((s) => s !== undefined));
  const out = [];
  for (const [i, im] of (json.images || []).entries()) {
    const loc = locate(json, im, head, abs);
    if (!loc) continue;
    const name = im.name || (typeof im.uri === 'string' && !im.uri.startsWith('data:') ? path.basename(im.uri) : `image ${i}`);
    let bytes = null;
    try { bytes = loc.bytes ?? readBytes(loc.file, loc.off, loc.len); } catch { /* unreadable file: no size */ }
    const h = bytes ? headerInfo(bytes.subarray(0, HEAD_BYTES), `${im.uri || ''} ${im.mimeType || ''} ${name}`) : null;
    if (!h) continue;
    const gpu = Boolean(h.gpu) || basisu.has(i) || im.mimeType === 'image/ktx2';
    const raw = Boolean(h.raw) || (h.format === 'hdr' && loc.len >= h.w * h.h * 3);
    const decoded = gpu ? loc.len : h.w * h.h * 4 * (usesMips(json, i) ? 4 / 3 : 1);
    out.push({ i, name, format: h.format, w: h.w, h: h.h, stored: loc.len, embedded: loc.embedded, gpu, raw, decoded, file: loc.file });
  }
  return out;
}

/**
 * The pictures of a model or a loose image: { images: [{ name, format, w, h, gpu, mips }], unread: [names] }. unread: a
 * picture whose size nothing here can tell. Throws when the model itself cannot be read.
 */
export function assetImages(abs, ext) {
  if (ext !== '.glb' && ext !== '.gltf') {
    const h = headerInfo(readBytes(abs, 0, HEAD_BYTES), abs);
    const name = path.basename(abs);
    return h ? { images: [{ ...h, name, mips: true }], unread: [] } : { images: [], unread: [name] };
  }
  const head = readHead(abs, ext);
  const images = modelImages(head.json, head, abs).map((x) => ({ ...x, mips: usesMips(head.json, x.i) }));
  const seen = new Set(images.map((x) => x.i));
  const nameOf = (im, i) => im.name || im.uri?.slice(0, 80) || `image ${i}`;
  return { images, unread: (head.json.images || []).map((im, i) => (seen.has(i) ? '' : nameOf(im, i))).filter(Boolean) };
}

const describe = (x) => {
  const kind = `${x.raw ? 'raw ' : ''}${x.format.toUpperCase()}`;
  return `"${x.name}" ${x.w}x${x.h} ${kind} (${mbText(x.stored)} stored, ${mbText(x.decoded)} decoded)`;
};

/** The weight rules over a model's images: problem lines. */
function weightProblems(rel, imgs, c) {
  const out = [];
  const big = (a, b) => (b.decoded > a.decoded ? b : a);
  const emb = imgs.filter((x) => x.embedded);
  const embedded = emb.reduce((s, x) => s + x.stored, 0);
  if (embedded > c.maxEmbeddedTextureMB * MB) {
    const top = describe(emb.reduce(big));
    const limit = `${c.maxEmbeddedTextureMB} MB`;
    out.push(`${rel}: embedded textures are ${mbText(embedded)} (${emb.length} image(s); largest ${top}), over the budget of ${limit}`);
  }
  const decoded = imgs.reduce((s, x) => s + x.decoded, 0);
  if (decoded > c.maxDecodedTextureMB * MB) {
    const top = describe(imgs.reduce(big));
    const limit = `${c.maxDecodedTextureMB} MB`;
    out.push(`${rel}: textures decode to ${mbText(decoded)} (w x h x 4, x 4/3 with mips; largest ${top}), over the budget of ${limit}`);
  }
  for (const x of imgs) {
    if (!x.gpu && Math.max(x.w, x.h) > c.requireCompressedAbove) {
      const edge = c.requireCompressedAbove;
      out.push(`${rel}: image ${describe(x)} is over ${edge} px and not GPU-compressed (use KTX2 / KHR_texture_basisu)`);
    }
  }
  return out;
}

/** The settings-file rule for one image file: a problem line, or null (no settings file, or the settings fit). */
export function settingsProblem(file, rel, dm, asData) {
  const colourRe = toRegex(dm.colourRe);
  if (!dm.settingsFile || !colourRe) return null;
  const base = path.basename(file);
  const stem = base.replace(/\.[^.]+$/, '');
  const pat = path.basename(String(dm.settingsFile));
  for (const f of [pat.replace('*', base), pat.replace('*', stem)]) {
    let text;
    try { text = readBytes(path.join(path.dirname(file), f), 0, HEAD_BYTES).toString('utf8'); } catch { continue; }
    if (!asData && !toRegex(dm.nameRe || DEFAULT_NAME_RE)?.test(base)) return null;
    const lin = toRegex(dm.linearRe);
    if (colourRe.test(text)) return `${rel}: data map ${base} is set to colour compression in ${f} (it must be linear)`;
    if (lin && !lin.test(text)) return `${rel}: data map ${base} has no linear setting in ${f}`;
    return null;
  }
  return null;
}

function dataMapProblems(rel, json, imgs, dm) {
  const out = [];
  const uses = textureUses(json);
  for (const [i, role] of uses.data) {
    const name = json.images?.[i]?.name || `image ${i}`;
    const as = uses.colour.get(i);
    if (as) out.push(`${rel}: data map conflict: image "${name}" is a ${role} map and also a ${as} colour texture`);
  }
  for (const x of imgs) {
    const p = x.file && !x.embedded ? settingsProblem(x.file, rel, dm, uses.data.has(x.i)) : null;
    if (p) out.push(p);
  }
  return out;
}

function looseImageProblems(abs, rel, c) {
  let bytes;
  let stored = 0;
  try {
    stored = fs.statSync(abs).size;
    bytes = readBytes(abs, 0, HEAD_BYTES);
  } catch { return []; }
  const h = headerInfo(bytes, abs);
  if (!h) return [];
  const gpu = Boolean(h.gpu);
  const raw = Boolean(h.raw) || (h.format === 'hdr' && stored >= h.w * h.h * 3);
  const decoded = gpu ? stored : h.w * h.h * 4 * (4 / 3);
  const img = { i: 0, name: path.basename(abs), format: h.format, w: h.w, h: h.h, stored, embedded: false, gpu, raw, decoded, file: abs };
  const probs = weightProblems(rel, [img], c);
  const maxPx = Number(c.maxImagePx) > 0 ? Number(c.maxImagePx) : 0;
  if (maxPx && Math.max(h.w, h.h) > maxPx) probs.push(`${rel}: image ${describe(img)} exceeds maxImagePx (${maxPx} px)`);
  const maxMb = Number(c.maxTotalMb) > 0 ? Number(c.maxTotalMb) : 0;
  if (maxMb && stored > maxMb * MB) probs.push(`${rel}: image ${describe(img)} exceeds maxTotalMb (${maxMb} MB)`);
  return probs;
}

/** The budget problems of one file: { failures: [{ check, why }], big }. `big` = too large to read whole. */
export function assetBudgets(abs, ext, cfg, rel) {
  const c = { ...budgetConfig(null), ...cfg };
  const out = { failures: [], big: false };
  const add = (list) => out.failures.push(...list.map((why) => ({ check: 'texture', why })));
  if (ext !== '.glb' && ext !== '.gltf') {
    if (IMAGE_FILE.test(abs)) {
      if (c.dataMaps !== false) { const p = settingsProblem(abs, rel, c.dataMaps, false); if (p) add([p]); }
      if (c.textureBudgets !== false) add(looseImageProblems(abs, rel, c));
    }
    return out;
  }
  let head;
  try { head = readHead(abs, ext); } catch { return out; }
  out.big = head.size > BIG_MODEL;
  const imgs = modelImages(head.json, head, abs);
  if (c.textureBudgets !== false) add(weightProblems(rel, imgs, c));
  if (c.dataMaps !== false) add(dataMapProblems(rel, head.json, imgs, c.dataMaps));
  return out;
}
