#!/usr/bin/env node
/**
 * qa/verify-idea-10-sprites.mjs — the asset pipeline's sprite-sheet stage (harness/pipelines/asset/sprite-sheet.mjs) on
 * pictures drawn here: a walking blob with a fixed foot point and a 3x3 tile set. IDEA10-0x to 2x read the compiled pixels;
 * 3x stamp a folder through the asset catalog in a temp studio; 4x run a real `task done`. No editor, no network.
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { retireAsset, stampAsset } from '../harness/asset-catalog.mjs';
import settings from '../harness/config-schemas/sprites.mjs';
import { sha256File, sha256Hex } from '../harness/helpers.mjs';
import { catalogGate, catalogOfChange, laneCatalog, verifyCatalog } from '../harness/pipelines/asset/catalog.mjs';
import { compileSheet } from '../harness/pipelines/asset/sprite-sheet.mjs';
import { decodePng, encodePng } from '../harness/png.mjs';
import { closeWith, mediaStudio } from './fixtures/media-studio.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const T = fs.mkdtempSync(path.join(os.tmpdir(), 'verify-idea10-'));
const PROJECT = 'engine/sample';
const WALK = 'assets/sprites/walk';
const HOME = 'Assets/Art/Characters/hero-walk';
let passed = 0;
let total = 0;
const ok = (id, good, detail = '') => {
  total += 1;
  if (good) passed += 1;
  console.log(good ? `PASS ${id}` : `FAIL ${id} -> ${typeof detail === 'string' ? detail : JSON.stringify(detail)}`.slice(0, 1500));
};
const J = JSON.stringify;
const json = (f) => (fs.existsSync(f) ? JSON.parse(fs.readFileSync(f, 'utf8')) : null);

// ---------- pictures ----------

/** A picture from a function of (x, y) that gives [r, g, b, a] or nothing. */
function picture(width, height, at) {
  const rgba = new Uint8Array(width * height * 4);
  for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) rgba.set(at(x, y) || [0, 0, 0, 0], (y * width + x) * 4);
  return { width, height, rgba };
}
const FOOT = [24, 60];
const RED = [255, 0, 0, 255];
/** One step of the walk: the body leans and bobs, so its outline differs in every frame; one red pixel is the foot. */
const step = (i, [fx, fy] = FOOT, [w, h] = [48, 64]) =>
  picture(w, h, (x, y) => {
    if (x === fx && y === fy - 1) return RED;
    const [dx, dy] = [x - fx - [0, 6, 0, -9][i % 4], y - (fy - 24) + (i % 4) * 3];
    return (dx * dx) / 81 + (dy * dy) / 196 <= 1 ? [40 + ((x * 7) % 90), 90 + ((y * 5) % 90), 60 * (i % 4), 255] : null;
  });
const TILE = 15;
/** Nine opaque tiles, each of one colour no other has. */
const tileColour = (i) => [20 + i * 25, 250 - i * 25, (i * 90) % 256, 255];
const px = (p, x, y) => [...p.rgba.subarray((y * p.width + x) * 4, (y * p.width + x) * 4 + 4)];

function studio(name, game = {}) {
  const root = path.join(T, name);
  const at = (rel) => path.join(root, rel);
  const write = (rel, data) => {
    fs.mkdirSync(path.dirname(at(rel)), { recursive: true });
    fs.writeFileSync(at(rel), data);
    return rel;
  };
  write('studio/game.json', J({ dimension: '2d', assets: { spritePpu: 32 }, ...game }));
  const folder = (rel, files) => {
    for (const [n, d] of Object.entries(files)) write(`${rel}/${n}`, d?.rgba ? encodePng(d) : Buffer.isBuffer(d) ? d : J(d));
    return at(rel);
  };
  return { root, at, write, folder, compile: (rel, o) => compileSheet(root, at(rel), o) };
}
const walk = (n = 4) => Object.fromEntries(Array.from({ length: n }, (_, i) => [`walk_${i + 1}.png`, step(i)]));
const tiles = () => Object.fromEntries(Array.from({ length: 9 }, (_, i) => [`t${i}.png`, picture(TILE, TILE, () => tileColour(i))]));

// ---------- the compiled pixels ----------

/** The box of what is drawn in a frame, as a trim of that frame alone would cut it. */
function ownBox(p) {
  const on = [];
  for (let y = 0; y < p.height; y++) for (let x = 0; x < p.width; x++) if (px(p, x, y)[3]) on.push([x, y]);
  return { x: Math.min(...on.map((v) => v[0])), y: Math.min(...on.map((v) => v[1])) };
}

/** Every frame, put back at its trim on a canvas of its source size, has the pixels it came with. */
const sameAsSource = (r, sheet, sources) =>
  r.manifest.frames.every((f, i) => {
    const src = sources[i];
    return (
      src.width === f.source.w &&
      src.height === f.source.h &&
      Buffer.from(
        picture(src.width, src.height, (x, y) => {
          const [dx, dy] = [x - f.trim.x, y - f.trim.y];
          return dx >= 0 && dy >= 0 && dx < f.rect.w && dy < f.rect.h ? px(sheet, f.rect.x + dx, f.rect.y + dy) : null;
        }).rgba,
      ).equals(Buffer.from(src.rgba))
    );
  });

function pivots() {
  const s = studio('pivots');
  s.folder(WALK, { ...walk(), 'sprites.json': { anchor: FOOT } });
  const r = s.compile(WALK);
  const f = r.manifest?.frames || [];
  const sheet = decodePng(r.png);
  const sources = Object.values(walk());
  const alone = new Set(sources.map((p) => J([FOOT[0] - ownBox(p).x, FOOT[1] - ownBox(p).y])));
  ok(
    'IDEA10-01: the pivot is the same in every frame, where a trim of each frame alone gives several',
    r.ok && f.length === 4 && new Set(f.map((x) => J([x.pivot, x.pivotUnit, x.rect.w, x.rect.h]))).size === 1 && alone.size > 1,
    { f, alone: [...alone] },
  );
  ok(
    'IDEA10-02: the foot pixel is on the pivot in the pixels of every frame',
    f.every(
      (x) =>
        J(px(sheet, x.rect.x + x.pivot.x, x.rect.y + x.pivot.y - 1)) === J(RED) &&
        x.pivot.x === FOOT[0] - x.trim.x &&
        x.pivot.y === FOOT[1] - x.trim.y,
    ),
    f,
  );
  ok(
    'IDEA10-03: the clear border is gone, and the trim puts every pixel back where it was',
    f.every((x) => x.rect.w < 48 && x.rect.h < 64) && sameAsSource(r, sheet, sources),
    f,
  );
  const drift = [
    [24, 60],
    [30, 55],
    [11, 58],
    [20, 61],
  ];
  s.folder('assets/sprites/drift', {
    ...Object.fromEntries(drift.map((a, i) => [`d${i}.png`, step(i, a, [48 + i * 5, 64 + i])])),
    'sprites.json': { anchors: Object.fromEntries(drift.map((a, i) => [`d${i}.png`, a])) },
  });
  const d = s.compile('assets/sprites/drift');
  const dSheet = d.png && decodePng(d.png);
  ok(
    'IDEA10-04: frames on canvases of other sizes with the foot at another place share the pivot once each foot point is named',
    d.ok &&
      new Set(d.manifest.frames.map((x) => J([x.pivot, x.pivotUnit]))).size === 1 &&
      d.manifest.frames.every((x) => J(px(dSheet, x.rect.x + x.pivot.x, x.rect.y + x.pivot.y - 1)) === J(RED)) &&
      d.manifest.frames.every((x, i) => x.trim.x + x.pivot.x === drift[i][0] && x.trim.y + x.pivot.y === drift[i][1]),
    d.problems?.length ? d.problems : d.manifest?.frames,
  );
  const many = studio('order');
  many.folder(WALK, walk(11));
  ok(
    'IDEA10-05: frame 2 comes before frame 10',
    many
      .compile(WALK)
      .manifest.frames.map((x) => x.name)
      .join() === Array.from({ length: 11 }, (_, i) => `walk_${i + 1}`).join(),
  );
}

/** Smooth sampling as a graphics card does it: the four texels round a point, mixed. u, v in pixels of this picture. */
function sample(p, u, v) {
  const [x, y] = [Math.floor(u - 0.5), Math.floor(v - 0.5)];
  const [fx, fy] = [u - 0.5 - x, v - 0.5 - y];
  const at = (i, j) => px(p, Math.min(p.width - 1, Math.max(0, i)), Math.min(p.height - 1, Math.max(0, j)));
  const [a, b, c, d] = [at(x, y), at(x + 1, y), at(x, y + 1), at(x + 1, y + 1)];
  return a.map((_, k) => (a[k] * (1 - fx) + b[k] * fx) * (1 - fy) + (c[k] * (1 - fx) + d[k] * fx) * fy);
}
/** The next mip level: each texel is the mean of four. */
const half = (p) =>
  picture(p.width / 2, p.height / 2, (x, y) =>
    [0, 1, 2, 3].map(
      (k) => (px(p, 2 * x, 2 * y)[k] + px(p, 2 * x + 1, 2 * y)[k] + px(p, 2 * x, 2 * y + 1)[k] + px(p, 2 * x + 1, 2 * y + 1)[k]) / 4,
    ),
  );

/** The frames whose border, sampled all the way round, shows another colour than their own. scale: 1, or 2 on the first mip. */
function seams(p, frames, scale) {
  return frames
    .filter((f, i) => {
      const { x, y, w, h } = f.rect;
      const round = [];
      for (let t = 0; t <= 1; t += 1 / 64) round.push([x + t * w, y], [x + t * w, y + h], [x, y + t * h], [x + w, y + t * h]);
      return round.some(([u, v]) => sample(p, u / scale, v / scale).some((c, k) => Math.abs(c - tileColour(i)[k]) > 1e-6));
    })
    .map((f) => f.name);
}

/** Is every pixel of the drawn-out edge the nearest edge pixel of its frame? */
const edgeRepeats = (sheet, f, out) => {
  const { x, y, w, h } = f.rect;
  for (let j = -out; j < h + out; j++) {
    for (let i = -out; i < w + out; i++) {
      const near = px(sheet, x + Math.min(w - 1, Math.max(0, i)), y + Math.min(h - 1, Math.max(0, j)));
      if (J(px(sheet, x + i, y + j)) !== J(near)) return false;
    }
  }
  return true;
};

function bleeding() {
  const s = studio('tiles');
  s.folder('assets/tiles/floor', { ...tiles(), 'sprites.json': { kind: 'tiles' } });
  s.folder(WALK, walk());
  const r = s.compile('assets/tiles/floor');
  const f = r.manifest?.frames || [];
  const sheet = decodePng(r.png);
  const w = s.compile(WALK);
  const wSheet = decodePng(w.png);
  ok(
    'IDEA10-06: a tile is not cut and its pivot is its centre',
    f.length === 9 &&
      f.every((x) => x.rect.w === TILE && x.rect.h === TILE && J(x.pivotUnit) === J({ x: 0.5, y: 0.5 })) &&
      sameAsSource(r, sheet, Object.values(tiles())),
    f,
  );
  ok(
    "IDEA10-07: the 2 px round every frame, corners too, equal the frame's edge pixels",
    f.every((x) => edgeRepeats(sheet, x, 2)) && w.manifest.frames.every((x) => edgeRepeats(wSheet, x, 2)),
  );
  const tight = picture(TILE * 3, TILE * 3, (x, y) => tileColour(Math.floor(y / TILE) * 3 + Math.floor(x / TILE)));
  const tightFrames = f.map((x, i) => ({ name: x.name, rect: { x: (i % 3) * TILE, y: Math.floor(i / 3) * TILE, w: TILE, h: TILE } }));
  ok(
    "IDEA10-08: smooth sampling all round a tile's border reads only its own colour; on tiles laid side by side it does not",
    seams(sheet, f, 1).length === 0 && seams(tight, tightFrames, 1).length === 9,
    { own: seams(sheet, f, 1), tight: seams(tight, tightFrames, 1) },
  );
  ok('IDEA10-09: the same holds on the first mip level', seams(half(sheet), f, 2).length === 0, seams(half(sheet), f, 2));
  const owner = new Map();
  let clash = false;
  for (const [n, x] of f.entries()) {
    for (let j = -2; j < TILE + 2; j++)
      for (let i = -2; i < TILE + 2; i++) {
        const k = (x.rect.y + j) * sheet.width + x.rect.x + i;
        if (owner.has(k) || x.rect.x - 2 < 0 || x.rect.y - 2 < 0 || x.rect.x + TILE + 2 > sheet.width || x.rect.y + TILE + 2 > sheet.height)
          clash = true;
        owner.set(k, n);
      }
  }
  const free = Array.from({ length: sheet.width * sheet.height }, (_, k) => k).filter((k) => !owner.has(k));
  ok(
    'IDEA10-10: no two frames overlap, all are inside, what is between them is clear, the sides are multiples of 4',
    !clash && free.length > 0 && free.every((k) => !sheet.rgba[k * 4 + 3]) && sheet.width % 4 === 0 && sheet.height % 4 === 0,
    { clash, w: sheet.width },
  );
  s.write('studio/game.json', J({ dimension: '2d', assets: { spritePpu: 32 }, sprites: { extrudePx: 3, paddingPx: 5, powerOfTwo: true } }));
  const own = s.compile('assets/tiles/floor');
  const g = own.manifest.frames;
  const big = decodePng(own.png);
  ok(
    "IDEA10-11: the game's own settings are used: 3 px drawn out, 5 px apart, sides that are powers of two",
    g.every((x) => edgeRepeats(big, x, 3)) &&
      g[1].rect.x - g[0].rect.x >= TILE + 11 &&
      [big.width, big.height].every((v) => Number.isInteger(Math.log2(v))) &&
      seams(big, g, 1).length === 0,
    own.manifest,
  );
}

function repeats() {
  const s = studio('again');
  s.folder(WALK, { ...walk(), 'sprites.json': { kind: 'animation', anchor: [24, 60] } });
  const a = s.compile(WALK, { id: 'hero-walk' });
  const b = s.compile(WALK, { id: 'hero-walk' });
  const t = studio('again-elsewhere');
  t.folder(WALK, Object.fromEntries(Object.entries(walk()).reverse()));
  t.write(`${WALK}/sprites.json`, '\uFEFF{\r\n  "anchor": [24, 60],\r\n  "kind": "animation"\r\n}\r\n');
  t.write(`${WALK}/Thumbs.db`, 'x');
  const c = t.compile(WALK, { id: 'hero-walk' });
  const same = (x, y) => x.png.equals(y.png) && J(x.manifest) === J(y.manifest);
  ok(
    'IDEA10-12: a second run is byte-identical, also in another folder, written in another order with Windows line ends',
    a.ok && same(a, b) && same(a, c),
    [a.manifest?.inputs, c.manifest?.inputs],
  );
  const back = JSON.parse(J(a.manifest));
  const sheet = decodePng(a.png);
  ok(
    'IDEA10-13: the manifest round-trips, and what it says of the sheet is true',
    J(back) === J(a.manifest) &&
      back.schema === 1 &&
      back.sheet.width === sheet.width &&
      back.sheet.height === sheet.height &&
      back.sheet.pixelsSha256 === sha256Hex(sheet.rgba) &&
      back.pixelsPerUnit === 32 &&
      back.extrudePx === 2 &&
      back.inputs.source === WALK &&
      Object.entries(back.inputs.files).every(([n, h]) => h === sha256File(s.at(`${WALK}/${n}`))) &&
      !J(back).includes(s.root),
    back,
  );
  const other = step(2);
  other.rgba[(30 * 48 + 24) * 4] ^= 1;
  s.folder(WALK, { 'walk_3.png': other });
  const d = s.compile(WALK, { id: 'hero-walk' });
  ok(
    'IDEA10-14: one changed bit of one frame changes the hash of the inputs and the sheet',
    d.manifest.inputs.hash !== a.manifest.inputs.hash && !d.png.equals(a.png),
  );
}

/** A PNG whose header says another depth or colour type; what the header rules out is refused before a pixel is read. */
const headed = (p, { depth = 8, colour = 6 }) => {
  const b = encodePng(p);
  b[24] = depth;
  b[25] = colour;
  return b;
};
/** The same picture with a pHYs chunk after its header. */
function dense(p, n) {
  const b = encodePng(p);
  const c = Buffer.alloc(21);
  c.writeUInt32BE(9, 0);
  c.write('pHYs', 4, 'latin1');
  c.writeUInt32BE(n, 8);
  c.writeUInt32BE(n, 12);
  c[16] = 1;
  return Buffer.concat([b.subarray(0, 33), c, b.subarray(33)]);
}

function refusals() {
  const s = studio('refused');
  let n = 0;
  const no = (id, files, re, file = '', o = {}, at = s) => {
    const rel = `assets/bad/${(n += 1)}`;
    at.folder(rel, files);
    const r = at.compile(rel, o);
    const hit = r.problems.find((p) => re.test(p.why) && p.fix);
    ok(id, !r.ok && !r.png && hit?.file === (file ? `${rel}/${file}` : rel), r.problems);
  };
  const p = step(0);
  no(
    'IDEA10-15: refused: a frame without alpha',
    { 'a.png': p, 'b.png': headed(p, { colour: 2 }) },
    /RGB without alpha, not RGBA/,
    'b.png',
  );
  no('IDEA10-16: refused: a palette frame', { 'a.png': headed(p, { colour: 3 }) }, /a palette, not RGBA/, 'a.png');
  no('IDEA10-17: refused: mixed colour depth', { 'a.png': p, 'b.png': headed(p, { depth: 16 }) }, /mix 8 and 16 bits per channel/);
  no('IDEA10-18: refused: 16 bits in every frame', { 'a.png': headed(p, { depth: 16 }) }, /has 16 bits per channel, not 8/, 'a.png');
  no(
    'IDEA10-19: refused: a picture that is no PNG, by its name or its bytes',
    { 'a.png': p, 'b.jpg': Buffer.from('x') },
    /a frame is a PNG/,
    'b.jpg',
  );
  no('IDEA10-19b: refused: bytes that are no PNG', { 'a.png': p, 'b.png': Buffer.from('not a picture') }, /it is not a PNG/, 'b.png');
  no('IDEA10-20: refused: a frame cut short', { 'a.png': encodePng(p).subarray(0, 120) }, /cannot be read/, 'a.png');
  no(
    'IDEA10-21: refused: frames with different pixels per unit',
    { 'a.png': p, 'b.png': p, 'b.asset.json': { pixelsPerUnit: 64 } },
    /different pixels per unit: 32 \(a\.png\), 64 \(b\.png\)/,
  );
  no(
    "IDEA10-22: refused: another scale than the game's",
    { 'a.png': p, 'sprites.json': { pixelsPerUnit: 16 } },
    /have 16 pixels per unit, and assets\.spritePpu is 32/,
  );
  no(
    "IDEA10-23: refused: a frame over its class's budget",
    { 'a.png': picture(1025, 4, () => RED) },
    /1025x4 px, over the 1024 a background-prop/,
    'a.png',
    { assetClass: 'background-prop' },
  );
  no(
    "IDEA10-24: refused: a sheet over its class's budget",
    { 'a.png': picture(1000, 1000, () => RED), 'b.png': picture(1000, 1000, () => RED) },
    /2 frames need a sheet of \d+x\d+ px, over the 1024/,
    '',
    { assetClass: 'background-prop' },
  );
  no(
    'IDEA10-25: refused: canvases of two sizes with no foot points',
    { 'a.png': p, 'b.png': step(1, FOOT, [50, 64]) },
    /cannot share an anchor: a\.png is 48x64 and b\.png is 50x64/,
    'a.png',
  );
  no(
    'IDEA10-26: refused: anchors that are not whole pixels apart',
    { 'a.png': p, 'b.png': p, 'sprites.json': { anchors: { 'a.png': [24, 60], 'b.png': [24.5, 60] } } },
    /not whole pixels apart/,
    'b.png',
  );
  no(
    'IDEA10-27: refused: an anchor outside the frame',
    { 'a.png': p, 'sprites.json': { anchor: [24, 65] } },
    /anchor 24, 65 is outside its 48x64/,
    'a.png',
  );
  no(
    'IDEA10-28: refused: tiles of two sizes',
    { 'a.png': picture(16, 16, () => RED), 'b.png': picture(16, 15, () => RED), 'sprites.json': { kind: 'tiles' } },
    /tiles have one size/,
    'b.png',
  );
  no('IDEA10-29: refused: nothing drawn on any frame', { 'a.png': picture(8, 8, () => null) }, /every frame is clear/);
  no('IDEA10-29b: refused: no frame at all', { 'notes.txt': 'x' }, /holds no PNG frame/);
  for (const [i, [bad, re]] of [
    ['{', /cannot be read/],
    [{ kind: 'walk' }, /kind is not one of/],
    [{ pivot: 1 }, /pivot is not a key/],
    [{ anchor: [1] }, /anchor is not \[x, y\]/],
    [{ anchors: { 'z.png': [1, 1] } }, /names z\.png, which is no frame/],
  ].entries()) {
    no(
      `IDEA10-30.${i + 1}: refused: a wrong sprites.json`,
      { 'a.png': p, 'sprites.json': typeof bad === 'string' ? Buffer.from(bad) : bad },
      re,
      'sprites.json',
    );
  }
  s.folder('assets/warn', { 'a.png': p, 'b.png': picture(48, 64, () => null), 'c.png': dense(p, 2835) });
  const w = s.compile('assets/warn');
  ok(
    'IDEA10-31: a clear frame and frames of two print densities are warned of, and the sheet is made',
    w.ok && w.manifest.frames.length === 3 && /nothing is drawn on b\.png/.test(w.warn.join()) && /print densities/.test(w.warn.join()),
    w,
  );
  const v = (sprites) => settings.validate({ sprites }).length;
  s.write('studio/game.json', J({ sprites: { extrudePx: 0 } }));
  const set = s.compile('assets/warn');
  ok(
    'IDEA10-32: wrong settings are named and stop the compiler; the starter settings are right',
    v({ extrudePx: 0 }) === 1 &&
      v({ paddingPx: 1.5 }) === 1 &&
      v({ powerOfTwo: 1 }) === 1 &&
      v({ bleed: 2 }) === 1 &&
      v([]) === 1 &&
      v(undefined) === 0 &&
      !settings.validate(settings.starterDefaults).length &&
      J(settings.starterDefaults.sprites) === J({ extrudePx: 2, paddingPx: 2, powerOfTwo: false }) &&
      !set.ok &&
      set.problems[0].file === 'studio/game.json',
    set,
  );
}

// ---------- the stamp and the catalog ----------

/** The engine project, the lanes, and a ledger in a studio, written through `write(rel, data)`. */
function projectIn(write) {
  write(`${PROJECT}/ProjectSettings/ProjectVersion.txt`, 'm_EditorVersion: 6000.3.26f1\n');
  write(`${PROJECT}/Assets/Game/Combat.cs`, 'class Combat {}\n');
  const lane = (laneId, more) => ({
    laneId,
    laneClass: 'gameplay',
    systemId: null,
    asmdefs: [],
    dependsOn: [],
    assetFolders: [],
    testBuckets: { headless: [], playthrough: [] },
    resourceProfile: { cpuWeight: 1, ramReserveGb: 1, requiresUnity: true },
    ...more,
  });
  write(
    'studio/system-lanes.json',
    J({ schemaVersion: '1.0.0', lanes: [lane('combat'), lane('art-vfx', { laneClass: 'art-vfx', assetFolders: ['Assets/Art/'] })] }),
  );
}
/** Gives every frame of a folder its ledger row for the bytes it has now. */
function rowsFor(root, rel, more = {}) {
  const file = path.join(root, 'studio/assets/manifest.json');
  const m = json(file) || {};
  const names = fs.readdirSync(path.join(root, rel)).filter((n) => n.endsWith('.png'));
  const others = (m.assets || []).filter((r) => !r.file.startsWith(`${rel}/`));
  const rows = names.map((n) => ({
    id: `A-${n}`,
    file: `${rel}/${n}`,
    use: 'game',
    licence: 'own work',
    source: 'drawn here',
    sha256: sha256File(path.join(root, rel, n)),
    intake: { status: 'passed', rules: [] },
    ...more[n],
  }));
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, J({ ...m, assets: [...others, ...rows] }));
}
const stateOf = (root) =>
  J(
    ['studio', `${PROJECT}/Assets`].flatMap((d) =>
      fs
        .readdirSync(path.join(root, d), { recursive: true })
        .map(String)
        .sort()
        .filter((f) => fs.statSync(path.join(root, d, f)).isFile())
        .map((f) => [f, sha256File(path.join(root, d, f))]),
    ),
  );
const AS = { id: 'hero-walk', lane: 'combat', assetClass: 'hero' };

function stamping() {
  const s = studio('stamp');
  projectIn(s.write);
  s.folder(WALK, walk());
  const none = stampAsset(s.root, WALK, AS);
  ok(
    'IDEA10-33: frames with no ledger row are not stamped as a sheet',
    !none.ok && /walk_1\.png has no approved row in the asset ledger/.test(none.why) && !fs.existsSync(s.at(`${PROJECT}/${HOME}`)),
    none,
  );
  rowsFor(s.root, WALK, { 'walk_2.png': { licence: 'CC0' } });
  const mixed = stampAsset(s.root, WALK, AS);
  rowsFor(s.root, WALK, { 'walk_2.png': { licence: 'CC-BY-NC 4.0' } });
  const nc = stampAsset(s.root, WALK, AS);
  ok(
    'IDEA10-34: nor are frames under two licences, or one that cannot ship',
    /its frames have different licences/.test(mixed.why) && /does not let it ship/.test(nc.why),
    { mixed, nc },
  );
  rowsFor(s.root, WALK);
  const r = stampAsset(s.root, WALK, AS);
  const stamp = json(s.at('studio/stamps/hero-walk.stamp.json'));
  const book = json(s.at(`${PROJECT}/${HOME}/hero-walk.sprites.json`));
  const sheet = s.at(`${PROJECT}/${HOME}/hero-walk.png`);
  ok(
    'IDEA10-35: a folder of frames is stamped as one sheet with its manifest beside it, and the stamp keeps the hash of every frame',
    r.ok &&
      r.entry.canonicalPath === `${HOME}/hero-walk.png` &&
      r.entry.parts?.[0]?.file === `${HOME}/hero-walk.sprites.json` &&
      stamp?.sprites?.source === WALK &&
      stamp.sprites.sha256 === sha256File(sheet) &&
      J(stamp.sprites.files) === J(book.inputs.files) &&
      book.sheet.file === 'hero-walk.png' &&
      book.frames.length === 4 &&
      verifyCatalog({ root: s.root }).ok &&
      !fs.readdirSync(s.at('.studio')).some((n) => n.startsWith('sheet-')),
    { r, stamp, v: verifyCatalog({ root: s.root }).problems },
  );
  if (!r.ok) return;
  const before = stateOf(s.root);
  const twice = stampAsset(s.root, WALK, { id: 'hero-walk' });
  ok('IDEA10-36: stamped again with the same frames, not one byte changes', twice.ok && stateOf(s.root) === before);
  const stale = (id, harm, re, mend) => {
    harm();
    const v = verifyCatalog({ root: s.root });
    const gate = catalogGate({ root: s.root });
    mend();
    const after = verifyCatalog({ root: s.root });
    ok(
      id,
      !v.ok &&
        v.problems.every((p) => p.kind === 'sheet' && p.id === 'hero-walk' && re.test(p.why)) &&
        gate.problems.some((l) => re.test(l)) &&
        after.ok,
      { v: v.problems, after: after.problems },
    );
  };
  const keep = fs.readFileSync(s.at(`${WALK}/walk_2.png`));
  stale(
    'IDEA10-37: a changed frame makes the sheet stale, in the catalog and in the required gate',
    () => s.folder(WALK, { 'walk_2.png': step(3) }),
    /walk_2\.png changed/,
    () => s.write(`${WALK}/walk_2.png`, keep),
  );
  stale(
    'IDEA10-38: so do a new one',
    () => s.folder(WALK, { 'walk_5.png': step(1) }),
    /walk_5\.png is new/,
    () => fs.rmSync(s.at(`${WALK}/walk_5.png`)),
  );
  stale(
    'IDEA10-39: one that is gone',
    () => fs.rmSync(s.at(`${WALK}/walk_2.png`)),
    /walk_2\.png is gone/,
    () => s.write(`${WALK}/walk_2.png`, keep),
  );
  stale(
    'IDEA10-40: another anchor',
    () => s.folder(WALK, { 'sprites.json': { anchor: [24, 60] } }),
    /sprites\.json changed/,
    () => fs.rmSync(s.at(`${WALK}/sprites.json`)),
  );
  const game = fs.readFileSync(s.at('studio/game.json'));
  stale(
    'IDEA10-41: and another scale of the game',
    () => s.write('studio/game.json', J({ dimension: '2d', assets: { spritePpu: 64 } })),
    /spritePpu is 64 now, not 32/,
    () => s.write('studio/game.json', game),
  );
  stale(
    'IDEA10-42: the whole folder gone',
    () => fs.renameSync(s.at(WALK), s.at('assets/away')),
    /frames it was made of are gone/,
    () => fs.renameSync(s.at('assets/away'), s.at(WALK)),
  );
  s.write(`${WALK}/walk_2.png`, `version https://git-lfs.github.com/spec/v1\noid sha256:${sha256Hex(keep)}\nsize ${keep.length}\n`);
  ok(
    'IDEA10-43: a Git LFS pointer to the same frame is the same frame',
    verifyCatalog({ root: s.root }).ok,
    verifyCatalog({ root: s.root }).problems,
  );
  s.folder(WALK, { 'walk_2.png': step(2, [24, 59]) });
  const change = catalogOfChange({
    root: s.root,
    files: [],
    list: [`${WALK}/walk_2.png`],
    cfg: { manifest: 'studio/assets/manifest.json' },
  });
  const other = catalogOfChange({
    root: s.root,
    files: [],
    list: ['assets/tex/wall.png'],
    cfg: { manifest: 'studio/assets/manifest.json' },
  });
  ok(
    'IDEA10-44: a task that changed only a frame is asked about its sheet, and any other task is not',
    change.problems?.some((p) => p.kind === 'sheet') && Boolean(other.skip),
    { change, other },
  );
  const held = stateOf(s.root);
  const refused = stampAsset(s.root, WALK, { id: 'hero-walk' });
  ok(
    'IDEA10-45: a refused second stamp puts the old sheet and its manifest back',
    !refused.ok && /walk_2\.png has no approved row/.test(refused.why) && stateOf(s.root) === held,
    refused,
  );
  rowsFor(s.root, WALK);
  const again = stampAsset(s.root, WALK, { id: 'hero-walk' });
  ok(
    'IDEA10-46: stamped again with its new row, the sheet is made of the new frame',
    again.ok && verifyCatalog({ root: s.root }).ok && stateOf(s.root) !== held,
    again,
  );
  const alone = stampAsset(s.root, `${HOME}/hero-walk.png`, { headless: 'EditMode.Other.Test' });
  ok(
    'IDEA10-47: the sheet itself stamped again (another test name) keeps what it was made of',
    alone.ok && json(s.at('studio/stamps/hero-walk.stamp.json')).sprites?.source === WALK,
    alone,
  );
  fs.renameSync(s.at(WALK), s.at('assets/away'));
  const gone = retireAsset(s.root, 'hero-walk');
  ok(
    'IDEA10-48: a retired sheet needs its frames no more',
    gone.ok && !verifyCatalog({ root: s.root }).problems.some((p) => p.kind === 'sheet'),
    verifyCatalog({ root: s.root }).problems,
  );
}

/** A lane inside the studio changes frame and sheet together; the main checkout still has the old frame when it is judged. */
function lane() {
  const s = studio('lane');
  projectIn(s.write);
  s.folder(WALK, walk());
  rowsFor(s.root, WALK);
  const git = (...a) =>
    spawnSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@t', '-c', 'core.autocrlf=false', '-c', 'commit.gpgsign=false', ...a], {
      cwd: s.root,
      encoding: 'utf8',
      windowsHide: true,
    });
  const made = stampAsset(s.root, WALK, AS);
  git('init', '-q', '-b', 'main');
  git('add', '-A');
  git('commit', '-qm', 'sheet');
  s.folder(WALK, { 'walk_1.png': step(2) });
  const paths = [`${PROJECT}/${HOME}/hero-walk.png`];
  const inside = laneCatalog({ root: s.root, repo: s.root, head: 'HEAD', paths }, `${PROJECT}/`);
  ok(
    "IDEA10-49: a lane's commit is not judged by the frames of another checkout",
    made.ok && git('rev-parse', 'HEAD').status === 0 && inside.problems.length === 0,
    { made, inside },
  );
}

// ---------- a real task done ----------

function atDone() {
  const s = mediaStudio(ROOT, { dimension: '2d', assets: { spritePpu: 32, previewRequired: false } });
  try {
    projectIn(s.write);
    const put = (files) => {
      for (const [n, p] of Object.entries(files)) s.write(`${WALK}/${n}`, encodePng(p));
      rowsFor(s.dir, WALK);
    };
    let made;
    const good = closeWith(s, 'asset', 'sheet-a', () => {
      put(walk());
      made = s.node(['harness/assets.mjs', 'stamp', WALK, '--id', 'hero-walk', '--lane', 'combat', '--class', 'hero']);
    });
    const stages = s.record('asset', json(path.join(s.dir, '.studio', 'gates', 'asset-last.json'))?.task)?.stages.map((x) => x.id);
    ok(
      'IDEA10-50: `asset stamp <folder>` and a real task done let the sheet through',
      made.code === 0 && good.out.code === 0 && good.verdict === 'pass' && stages?.at(-1) === 'catalog',
      `${made.text} ${good.detail} ${stages}`,
    );
    const bad = closeWith(s, 'asset', 'sheet-b', () => put({ 'walk_2.png': step(3) }));
    ok(
      'IDEA10-51: a real task done that changed one frame and not its sheet is refused, with the frame and the way out',
      bad.out.code !== 0 &&
        bad.verdict === 'fail' &&
        /walk_2\.png changed/.test(bad.out.text) &&
        /stamp <its frames' folder> --id hero-walk/.test(bad.out.text),
      bad.detail,
    );
  } finally {
    s.end();
  }
}

for (const part of [pivots, bleeding, repeats, refusals, stamping, lane, atDone]) {
  try {
    part();
  } catch (err) {
    ok(`${part.name} ran to its end`, false, err.stack);
  }
}
fs.rmSync(T, { recursive: true, force: true });
console.log(`IDEA-10 verify summary: ${passed}/${total} PASS`);
process.exitCode = passed === total ? 0 : 1;
