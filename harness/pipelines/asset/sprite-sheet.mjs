/**
 * harness/pipelines/asset/sprite-sheet.mjs — the asset pipeline's sprite-sheet stage: a folder of frames (one animation or
 * one tile set) becomes one sheet and its manifest; a sheet whose frames changed since is refused until it is made again.
 *   withSheet(root, folder, o, use)   `npm run asset -- stamp <folder>`: compiles, hands the sheet to the stamp, clears up
 *   sheetProblems(root, made)         catalog.mjs asks it of every stamped sheet: are its inputs still what it was made of?
 * Every frame is cut to one box round its anchor, so size and pivot are the same in all of them; a tile is not cut. The
 * folder may hold sprites.json: { kind: animation | tiles, anchor: [x, y], anchors: { "<frame>.png": [x, y] },
 * pixelsPerUnit }, in pixels from the top left. Without an anchor it is the bottom centre, for tiles the centre.
 * Pixels and manifest are the same on every machine; the PNG's packed bytes also depend on the zlib of the Node that ran.
 */
import fs from 'node:fs';
import path from 'node:path';
import { isPreview } from '../../asset-gate.mjs';
import { DEFAULT_CLASS, DEFAULT_PPU } from '../../config-schemas/quality.mjs';
import settings, { spriteSettings } from '../../config-schemas/sprites.mjs';
import { readJson } from '../../fsafe.mjs';
import { inside, listCut, relPosix, sha256Hex } from '../../helpers.mjs';
import { decodePng, encodePng } from '../../png.mjs';
import { resolveBudget } from './budgets.mjs';

export const BOOK_EXT = '.sprites.json';
const HOW = 'sprites.json';
const KINDS = ['animation', 'tiles'];
const COLOUR = { 0: 'grey', 2: 'RGB without alpha', 3: 'a palette', 4: 'grey with alpha', 6: 'RGBA' };
const OTHER_ART = /\.(jpe?g|webp|tga|psd|gif|bmp|exr|hdr|ktx2)$/i;
const isObj = (v) => Boolean(v) && typeof v === 'object' && !Array.isArray(v);
const isPoint = (v) => Array.isArray(v) && v.length === 2 && v.every(Number.isFinite);
/** walk_2 before walk_10, the same on every machine. */
const inOrder = (a, b) => {
  const key = (s) => s.replace(/\d+/g, (n) => n.replace(/^0+(?=\d)/, '').padStart(12, '0'));
  const [x, y] = key(a) === key(b) ? [a, b] : [key(a), key(b)];
  return x < y ? -1 : Number(x > y);
};
/** JSON with its keys in order, so what is hashed does not depend on how somebody wrote it. */
const plain = (v) => (Array.isArray(v) ? v.map(plain) : !isObj(v) ? v
  : Object.fromEntries(Object.keys(v).sort().map((k) => [k, plain(v[k])])));
const hashOf = (v) => sha256Hex(JSON.stringify(plain(v)));

// ---------- what goes in ----------

/** The SHA-256 of a frame. A Git LFS pointer names the one of the picture it stands for. */
function frameHash(buf) {
  const lfs = buf.length < 1024 && /^version https:\/\/git-lfs[^\n]*\noid sha256:([0-9a-f]{64})/m.exec(buf.toString('latin1'));
  return lfs ? lfs[1] : sha256Hex(buf);
}

/** The PNG's own words: { w, h, depth, colour, density } (density: its pHYs chunk), or null when it is not a PNG. */
function pngHead(buf) {
  if (buf.length < 33 || buf.toString('latin1', 1, 4) !== 'PNG' || buf.toString('latin1', 12, 16) !== 'IHDR') return null;
  const head = { w: buf.readUInt32BE(16), h: buf.readUInt32BE(20), depth: buf[24], colour: buf[25], density: '' };
  for (let o = 33; o + 8 <= buf.length; o += 12 + buf.readUInt32BE(o)) {
    const type = buf.toString('latin1', o + 4, o + 8);
    if (type === 'pHYs' && o + 17 <= buf.length) head.density = buf.toString('hex', o + 8, o + 17);
    if (type === 'IDAT' || type === 'IEND') break;
  }
  return head;
}

/** sprites.json: { how, why }. */
function readHow(folder) {
  const file = path.join(folder, HOW);
  if (!fs.existsSync(file)) return { how: {}, why: [] };
  let how;
  try { how = JSON.parse(fs.readFileSync(file, 'utf8').replace(/^\uFEFF/, '')); } catch (err) {
    return { how: {}, why: [`it cannot be read (${err.message})`] };
  }
  if (!isObj(how)) return { how: {}, why: ['it is not an object'] };
  const why = Object.keys(how).filter((k) => !k.startsWith('_') && !['kind', 'anchor', 'anchors', 'pixelsPerUnit'].includes(k))
    .map((k) => `${k} is not a key of it (kind, anchor, anchors, pixelsPerUnit)`);
  if (how.kind !== undefined && !KINDS.includes(how.kind)) why.push(`kind is not one of ${KINDS.join(', ')}`);
  if (how.anchor !== undefined && !isPoint(how.anchor)) why.push('anchor is not [x, y]');
  if (how.anchors !== undefined && !(isObj(how.anchors) && Object.values(how.anchors).every(isPoint))) {
    why.push('anchors is not { "<frame>.png": [x, y] }');
  }
  return { how, why };
}

/** A folder's frames in order, not decoded: { source, how, frames: [{ name, rel, abs, sha256, ppu, head }], problems }. */
function readFolder(root, folder) {
  const source = relPosix(root, folder);
  const problems = [];
  const bad = (name, why, fix) => problems.push({ file: name ? `${source}/${name}` : source, why, fix });
  const names = fs.readdirSync(folder).filter((n) => !n.startsWith('.') && !isPreview(n)).sort(inOrder);
  const { how, why } = readHow(folder);
  for (const w of why) bad(HOW, w, 'put sprites.json right');
  for (const n of names.filter((x) => OTHER_ART.test(x))) bad(n, 'a frame is a PNG with RGBA, 8 bits each', 'export it as one');
  const frames = names.filter((n) => /\.png$/i.test(n)).map((name) => {
    const abs = path.join(folder, name);
    const buf = fs.readFileSync(abs);
    const side = readJson(path.join(folder, `${name.slice(0, -4)}.asset.json`), null);
    return { name, abs, rel: `${source}/${name}`, sha256: frameHash(buf), ppu: side?.pixelsPerUnit ?? how.pixelsPerUnit ?? null,
      head: pngHead(buf) };
  });
  if (!frames.length) bad('', 'it holds no PNG frame', 'export the frames into it, one PNG each');
  for (const n of Object.keys(how.anchors || {}).filter((x) => !frames.some((f) => f.name === x))) {
    bad(HOW, `anchors names ${n}, which is no frame of the folder`, 'correct the name or take it out');
  }
  return { source, how, frames, problems, bad };
}

/** One scale for all: the 2D camera and the import of every sprite use assets.spritePpu. */
function scaleProblems({ frames, bad }, ppu) {
  const said = new Map(frames.map((f) => [f.name, f.ppu ?? ppu]));
  const kinds = [...new Set(said.values())];
  const fix = 'draw them all at the game\'s scale, and say so in each .asset.json or in sprites.json ("pixelsPerUnit")';
  if (kinds.length > 1) {
    const each = kinds.map((k) => `${k} (${listCut([...said].filter(([, v]) => v === k).map(([n]) => n), 3)})`);
    bad('', `its frames have different pixels per unit: ${each.join(', ')}`, fix);
  } else if (kinds.length && kinds[0] !== ppu) bad('', `its frames have ${kinds[0]} pixels per unit, and assets.spritePpu is ${ppu}`, fix);
}

/** What a frame's header alone rules out, before any pixel is read. */
function headProblems({ frames, bad }, max, cls) {
  const depths = [...new Set(frames.filter((f) => f.head).map((f) => f.head.depth))].sort((a, b) => a - b);
  if (depths.length > 1) bad('', `its frames mix ${depths.join(' and ')} bits per channel`, 'export them all with 8 bits per channel');
  for (const { name, head } of frames) {
    if (!head) bad(name, 'it is not a PNG (or a Git LFS pointer)', 'export it as PNG with RGBA (git lfs pull fetches a pointer\'s file)');
    else if (head.colour !== 6) bad(name, `it is ${COLOUR[head.colour] || 'an unknown colour type'}, not RGBA`, 'export it with RGBA');
    else if (head.depth !== 8 && depths.length === 1) bad(name, `it has ${head.depth} bits per channel, not 8`, 'export it with 8 bits');
    if (head && Math.max(head.w, head.h) > max) {
      bad(name, `it is ${head.w}x${head.h} px, over the ${max} a ${cls} may have (maxSpriteSheetPx)`, 'make it smaller, or name its class');
    }
  }
}

// ---------- one anchor, one box ----------

/** Gives every frame its anchor, or says why they cannot share one. */
function anchor({ frames, how, bad }) {
  const tiles = how.kind === 'tiles';
  const [first] = frames;
  const odd = frames.find((f) => f.head.w !== first.head.w || f.head.h !== first.head.h);
  const size = (f) => `${f.name} is ${f.head.w}x${f.head.h}`;
  if (odd && tiles) { bad(odd.name, `tiles have one size: ${size(first)} and ${size(odd)}`, 'export every tile at the same size'); return; }
  const lost = odd && frames.filter((f) => !how.anchors?.[f.name]);
  if (lost?.length) {
    bad(lost[0].name, `the frames cannot share an anchor: ${size(first)} and ${size(odd)}, and no anchor is given for`
      + ` ${listCut(lost.map((f) => f.name), 3)}`, 'export them on one canvas, or give each its foot point in sprites.json ("anchors")');
    return;
  }
  for (const f of frames) {
    const { w, h } = f.head;
    f.anchor = how.anchors?.[f.name] || how.anchor || (tiles ? [w / 2, h / 2] : [w / 2, h]);
    const [x, y] = f.anchor;
    if (x < 0 || y < 0 || x > w || y > h) bad(f.name, `its anchor ${x}, ${y} is outside its ${w}x${h} px`, 'correct sprites.json');
    f.base = f.anchor.map(Math.floor);
    f.part = f.anchor.map((v, i) => v - f.base[i]);
    if (f.part.some((v, i) => Math.abs(v - first.part[i]) > 1e-9)) {
      bad(f.name, `the frames cannot share an anchor: ${x}, ${y} here and ${first.anchor.join(', ')} in ${first.name} are not whole`
        + ' pixels apart', 'give every anchor the same fraction of a pixel');
    }
  }
}

/** A frame's pixels. The file must still be the one whose header was judged. */
function pixelsOf(f) {
  const buf = fs.readFileSync(f.abs);
  if (sha256Hex(buf) !== f.sha256) throw new Error(`${f.name} changed while the sheet was made`);
  return decodePng(buf);
}

/** The smallest [left, top, right, bottom] that holds every opaque pixel, or null for a clear picture. */
function opaque({ width, height, rgba }) {
  let box = null;
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      if (!rgba[(y * width + x) * 4 + 3]) continue;
      box = box ? [Math.min(box[0], x), box[1], Math.max(box[2], x + 1), y + 1] : [x, y, x + 1, y + 1];
    }
  }
  return box;
}

/** The one box for all frames, measured from each frame's anchor: { box, clear: [frames with nothing on them] }. */
function sharedBox({ frames, how, bad }) {
  const clear = [];
  let box = null;
  for (const f of frames) {
    try {
      const own = how.kind === 'tiles' ? [0, 0, f.head.w, f.head.h] : opaque(pixelsOf(f));
      if (!own) { clear.push(f.name); continue; }
      const [a, b, c, d] = own.map((v, i) => v - f.base[i % 2]);
      box = box ? [Math.min(box[0], a), Math.min(box[1], b), Math.max(box[2], c), Math.max(box[3], d)] : [a, b, c, d];
    } catch (err) { bad(f.name, `it cannot be read (${err.message})`, 'export it again'); }
  }
  return { box, clear };
}

// ---------- the sheet ----------

/** Where the n equal frames go: the grid whose longer side is shortest, then the smallest. */
function gridOf(n, w, h, { extrudePx, paddingPx, powerOfTwo }) {
  const step = [w, h].map((v) => v + 2 * extrudePx + paddingPx);
  const side = (v) => (powerOfTwo ? 2 ** Math.ceil(Math.log2(v)) : Math.ceil(v / 4) * 4);
  const across = (count, i) => side(count * step[i] - paddingPx);
  let best = null;
  for (let cols = 1; cols <= n; cols++) {
    const [W, H] = [across(cols, 0), across(Math.ceil(n / cols), 1)];
    const rank = [Math.max(W, H), W * H];
    if (!best || rank[0] < best.rank[0] || (rank[0] === best.rank[0] && rank[1] < best.rank[1])) best = { cols, W, H, rank };
  }
  return { width: best.W, height: best.H,
    at: (i) => [extrudePx + (i % best.cols) * step[0], extrudePx + Math.floor(i / best.cols) * step[1]] };
}

/** Draws one frame's box at (left, top), its edge pixels repeated outward by `out` pixels. */
function draw(sheet, picture, { trim, left, top, w, h, out }) {
  const from = new Uint32Array(picture.rgba.buffer, picture.rgba.byteOffset, picture.width * picture.height);
  for (let y = -out; y < h + out; y++) {
    const sy = trim[1] + Math.min(h - 1, Math.max(0, y));
    if (sy < 0 || sy >= picture.height) continue;
    for (let x = -out; x < w + out; x++) {
      const sx = trim[0] + Math.min(w - 1, Math.max(0, x));
      if (sx >= 0 && sx < picture.width) sheet.px[(top + y) * sheet.width + left + x] = from[sy * picture.width + sx];
    }
  }
}

const round = (v) => Number(v.toFixed(6));

/** The sheet's pixels and the manifest's frames. Rects, trims and pivots count from the top left, pivotUnit from the bottom left. */
function build({ frames, box, grid, out }) {
  const [w, h] = [box[2] - box[0], box[3] - box[1]];
  const sheet = { width: grid.width, height: grid.height, px: new Uint32Array(grid.width * grid.height) };
  const [px, py] = [round(frames[0].part[0] - box[0]), round(frames[0].part[1] - box[1])];
  const list = frames.map((f, i) => {
    const [left, top] = grid.at(i);
    const trim = [f.base[0] + box[0], f.base[1] + box[1]];
    draw(sheet, pixelsOf(f), { trim, left, top, w, h, out });
    return { name: f.name.slice(0, -4), rect: { x: left, y: top, w, h }, pivot: { x: px, y: py },
      pivotUnit: { x: round(px / w), y: round(1 - py / h) }, trim: { x: trim[0], y: trim[1] }, source: { w: f.head.w, h: f.head.h } };
  });
  return { rgba: new Uint8Array(sheet.px.buffer), list };
}

const ppuOf = (game) => game?.assets?.spritePpu ?? DEFAULT_PPU;
const inputsOf = ({ source, how, frames }, ppu) => ({ source, how: hashOf(how), pixelsPerUnit: ppu,
  files: Object.fromEntries(frames.map((f) => [f.name, f.sha256])) });

/** The verdict on a folder that can be judged: { ok, problems, warn, png, manifest, made }. */
function compiled(input, { id, cls, max, ppu, set }) {
  const { frames, how, problems, bad, source } = input;
  const refused = () => ({ ok: false, problems, warn: [] });
  if (problems.length) return refused();
  anchor(input);
  if (problems.length) return refused();
  const { box, clear } = sharedBox(input);
  if (!box && !problems.length) bad('', 'every frame is clear: there is nothing to pack', 'export the frames again');
  if (problems.length) return refused();
  const grid = gridOf(frames.length, box[2] - box[0], box[3] - box[1], set);
  if (Math.max(grid.width, grid.height) > max) {
    bad('', `its ${frames.length} frames need a sheet of ${grid.width}x${grid.height} px, over the ${max} a ${cls} may have`
      + ' (maxSpriteSheetPx)', 'split the frames over two sheets, make them smaller, or name their class');
    return refused();
  }
  const { rgba, list } = build({ frames, box, grid, out: set.extrudePx });
  const inputs = inputsOf(input, ppu);
  const { width, height } = grid;
  const manifest = { schema: 1, sheet: { file: `${id}.png`, width, height, pixelsSha256: sha256Hex(rgba) },
    kind: how.kind || 'animation', pixelsPerUnit: ppu, ...set, inputs: { hash: hashOf({ ...inputs, set }), ...inputs }, frames: list };
  const png = encodePng({ width, height, rgba });
  const dense = new Set(frames.map((f) => f.head.density)).size > 1;
  const warn = [...(clear.length ? [`${source}: nothing is drawn on ${listCut(clear)}`] : []),
    ...(dense ? [`${source}: its frames name different print densities (pHYs): were they drawn at one scale?`] : [])];
  return { ok: true, problems, warn, png, manifest, made: { sha256: sha256Hex(png), ...inputs } };
}

/**
 * Compiles a folder: { ok, problems: [{ file, why, fix }], warn, png, manifest, made }. made is what the stamp keeps of it.
 * o: { id, assetClass }, the asset's id and class. Nothing is written.
 */
export function compileSheet(root, folder, { id = path.basename(folder).toLowerCase(), assetClass: cls = DEFAULT_CLASS } = {}) {
  const game = readJson(path.join(root, 'studio', 'game.json'), null) || {};
  const refused = (file, why, fix) => ({ ok: false, problems: [{ file, why, fix }], warn: [] });
  if (!inside(folder, root)) return refused(folder, 'it is outside the studio, so no other machine could check it', 'put it under assets/');
  const wrong = settings.validate(game);
  if (wrong.length) return refused('studio/game.json', wrong.join('; '), 'the owner corrects the setting');
  const max = resolveBudget(game, { cls }).budget.maxSpriteSheetPx;
  const input = readFolder(root, folder);
  scaleProblems(input, ppuOf(game));
  headProblems(input, max, cls);
  return compiled(input, { id, cls, max, ppu: ppuOf(game), set: spriteSettings(game) });
}

/**
 * Compiles a folder and calls use(sheet file, what the stamp keeps) with the manifest beside the sheet; both go when it returns.
 * The answer is use's, with what the compiler warns of among its hints, or { ok: false, why }.
 */
export function withSheet(root, folder, o, use) {
  const id = String(o.id || path.basename(folder)).toLowerCase();
  const r = compileSheet(root, folder, { id, assetClass: o.assetClass });
  if (!r.ok) return { ok: false, why: r.problems.map((p) => `${p.file}: ${p.why} (${p.fix})`).join('\n  ') };
  fs.mkdirSync(path.join(root, '.studio'), { recursive: true });
  const dir = fs.mkdtempSync(path.join(root, '.studio', 'sheet-'));
  try {
    const file = path.join(dir, `${path.basename(folder)}.png`);
    fs.writeFileSync(file, r.png);
    fs.writeFileSync(file.replace(/\.png$/, BOOK_EXT), `${JSON.stringify(r.manifest, null, 2)}\n`);
    const done = use(file, r.made);
    return done.ok ? { ...done, hints: [...(done.hints || []), ...r.warn] } : done;
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
}

// ---------- a stamped sheet ----------

/** What changed in a stamped sheet's inputs since: [why]. made: the `sprites` of its stamp; no other asset has one. */
export function sheetProblems(root, made) {
  if (!made) return [];
  const folder = path.join(root, made.source);
  if (!fs.existsSync(folder)) return [`the frames it was made of are gone (${made.source}/)`];
  const input = readFolder(root, folder);
  const ppu = ppuOf(readJson(path.join(root, 'studio', 'game.json'), null));
  scaleProblems(input, ppu);
  const now = inputsOf(input, ppu);
  const names = [...new Set([...Object.keys(made.files), ...Object.keys(now.files)])].sort(inOrder);
  const off = names.filter((n) => made.files[n] !== now.files[n])
    .map((n) => `${n} ${!now.files[n] ? 'is gone' : made.files[n] ? 'changed' : 'is new'}`);
  if (now.how !== made.how) off.push(`${HOW} changed`);
  if (ppu !== made.pixelsPerUnit) off.push(`assets.spritePpu is ${ppu} now, not ${made.pixelsPerUnit}`);
  return [...(off.length ? [`it was made of other frames than ${made.source}/ holds: ${listCut(off)}`] : []),
    ...input.problems.map((p) => `${p.file}: ${p.why}`)];
}

/** Is one of the changed files (studio-relative) in the folder a sheet was made of? */
export const touchesFrames = (made, files) => Boolean(made) && (files || []).some((f) => f.startsWith(`${made.source}/`));

/**
 * Who may ship a compiled sheet: null when the file is not that sheet, else rightsOf's kind of answer ({ row } or { why }).
 * It holds only pixels of its frames, so it may ship when each frame may, all under one licence.
 */
export function sheetRights(root, made, sha256, rightsOf) {
  if (!made || made.sha256 !== sha256) return null;
  const old = sheetProblems(root, made);
  if (old.length) return { why: `${old.join('; ')}: stamp the folder again` };
  const each = Object.keys(made.files).map((n) => rightsOf(path.join(root, made.source, n), `${made.source}/${n}`));
  const why = each.map((r) => r.why).filter(Boolean);
  if (why.length) return { why: why.join('\n  ') };
  const terms = [...new Set(each.map((r) => r.row?.licence || ''))];
  if (terms.length > 1) return { why: `${made.source}/: its frames have different licences (${terms.join('; ')}): one sheet, one licence` };
  return each[0];
}
