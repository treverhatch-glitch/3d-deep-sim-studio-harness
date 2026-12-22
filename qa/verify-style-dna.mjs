#!/usr/bin/env node
/**
 * qa/verify-style-dna.mjs — studio/style-dna.json: its validation messages, the brief each kind of generator gets,
 * unchanged prompts without it, what a generator stand-in receives with it, off-palette pictures and materials named,
 * and init from two locked frames.
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { buildPrompt, makeTarget } from '../harness/asset-target.mjs';
import { TARGET_PROVIDERS } from '../harness/asset-target-providers.mjs';
import visual from '../harness/config-schemas/visual.mjs';
import { encodePng } from '../harness/png.mjs';
import { storyboardGenerate } from '../harness/storyboard.mjs';
import { BRIEF_KINDS, briefFor, distance, dnaHash, initStyleDna, paletteReport, readStyleDna } from '../harness/style-dna.mjs';
import { styleRules } from '../harness/pipelines/asset/style.mjs';
import { lookDevRules } from '../harness/pipelines/unity-validation/adapters/unity-lookdev.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const T = fs.mkdtempSync(path.join(os.tmpdir(), 'verify-style-'));
const STARTER = JSON.parse(fs.readFileSync(path.join(ROOT, 'studio', 'templates', 'style-dna.json'), 'utf8'));
let passed = 0;
let total = 0;
const ok = (id, good, detail = '') => {
  total += 1;
  if (good) passed += 1;
  console.log(good ? `PASS ${id}` : `FAIL ${id} -> ${JSON.stringify(detail)}`.slice(0, 1800));
};
const write = (root, rel, body) => {
  const file = path.join(root, rel);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, Buffer.isBuffer(body) || typeof body === 'string' ? body : JSON.stringify(body, null, 2));
};
let n = 0;
/** A studio folder with these files; dna: the style DNA (null: none). */
function studio(files = {}, dna = STARTER) {
  const root = path.join(T, `s${n += 1}`);
  fs.mkdirSync(root, { recursive: true });
  if (dna) write(root, 'studio/style-dna.json', dna);
  for (const [rel, body] of Object.entries(files)) write(root, rel, body);
  return root;
}
/** A 16 x 16 picture whose left half is one colour and right half the other. */
function picture(a, b = a) {
  const rgba = new Uint8Array(16 * 16 * 4).fill(255);
  for (let i = 0; i < 256; i += 1) rgba.set([1, 3, 5].map((k) => parseInt((i % 16 < 8 ? a : b).slice(k, k + 2), 16)), i * 4);
  return encodePng({ width: 16, height: 16, rgba });
}
const said = (list, re) => list.some((p) => re.test(p));

function validation() {
  const none = readStyleDna(studio({}, null));
  ok('SD-01: no file is fine and has no DNA', none.ok && none.dna === null && !none.problems.length, none);
  const starter = readStyleDna(studio());
  ok('SD-02: the starter is valid', starter.ok && starter.dna.palette.length > 3, starter);
  const bad = readStyleDna(studio({}, { schema: 1, palete: [], references: ['assets/gone.png'],
    palette: [{ token: 'grass', hex: 'green' }], materials: [{ id: 'wood', palette: 'gras', metallic: 2 }],
    light: { keyIntensity: [3, 1], fogg: false } }));
  const want = [/palete is not a known key; did you mean palette\?/, /hex "green" is not a colour like #7BAE5A/,
    /material wood names the palette token gras, which is not in the palette; did you mean grass\?/, /metallic 2 is not a number/,
    /reference file assets\/gone\.png is missing/, /keyIntensity .* lower one first/,
    /light\.fogg is not a known key; did you mean fog\?/];
  ok('SD-03: every problem is said in plain words', !bad.ok && bad.dna === null && want.every((re) => said(bad.problems, re)),
    bad.problems);
  const json = readStyleDna(studio({}, '{ nope'));
  ok('SD-04: a file that is not JSON is a problem, not a crash', !json.ok && said(json.problems, /not valid JSON/), json);
  const crlf = readStyleDna(studio({}, `\uFEFF${JSON.stringify(STARTER, null, 2).replace(/\n/g, '\r\n')}`));
  ok('SD-05: Windows line endings and a byte order mark are fine, and the hash is the same', crlf.ok
    && dnaHash(crlf.dna) === dnaHash(STARTER), crlf.problems);
  ok('SD-06: visual.styleDna is "warn" or "enforce"', !visual.validate({ visual: { styleDna: 'enforce' } }).length
    && visual.validate({ visual: { styleDna: true } }).length === 1);
}

function briefs() {
  const by = Object.fromEntries(BRIEF_KINDS.map((k) => [k, briefFor(STARTER, k)]));
  ok('SD-07: a mesh gets scale, materials and palette, no camera and no music', /door is 2\.2 m/.test(by.mesh.prompt)
    && /painted-wood/.test(by.mesh.prompt) && /#7BAE5A/.test(by.mesh.prompt) && !/Camera|Music|Texel/.test(by.mesh.prompt), by.mesh);
  ok('SD-08: a sprite gets palette, camera and texels, no materials', /Camera: perspective/.test(by.sprite.prompt)
    && /512 pixels per metre/.test(by.sprite.prompt) && !/painted-wood|door|Music/.test(by.sprite.prompt), by.sprite);
  ok('SD-09: audio gets only the music', by.audio.prompt === 'Music: 80 to 100 beats per minute, mood calm.' && by.audio.negative === ''
    && !by.audio.palette.length && !by.audio.references.length && Object.keys(by.audio.facts).join() === 'music', by.audio);
  const turned = Object.fromEntries(Object.entries(STARTER).reverse());
  ok('SD-10: the same input gives the same bytes, whatever the key order', BRIEF_KINDS.every((k) => JSON.stringify(briefFor(STARTER, k))
    === JSON.stringify(by[k])) && dnaHash(turned) === dnaHash(STARTER) && /^[0-9a-f]{64}$/.test(dnaHash(STARTER))
    && dnaHash({ ...STARTER, words: ['other'] }) !== dnaHash(STARTER));
  ok('SD-11: distance is 0 for the same colour and large for opposites', distance('#7bae5a', '#7BAE5A') === 0
    && distance('#000000', '#ffffff') > 0.9 && distance('#7BAE5A', '#80B260') < 0.05);
}

async function generators() {
  const style = { design: null, palette: ['red #ff0000'], materials: ['clay'], avoid: ['chrome'] };
  const plain = buildPrompt('crate', { category: 'prop' }, style, 'front', 'Old.');
  const want = ['A reference picture for a 3D game asset named "crate", a prop.',
    'Real size: open wide, open tall, open long. Keep these proportions.',
    'View: the whole object seen straight from the front, centred, on a plain light background, even light, no text, no people.',
    'Palette: red #ff0000.', 'Materials: clay.', 'Avoid: chrome.', 'Note: Old.'].join('\n');
  const nulled = buildPrompt('crate', { category: 'prop' }, style, 'front', 'Old.', null);
  ok('SD-12: without a DNA the prompt is what it was', plain === want && nulled === want, plain);
  const got = [];
  const adapter = { provider: 'mock', generateFrame: async (a) => { got.push(a); return { ok: true, shotId: a.shotId, model: 'm' }; } };
  await storyboardGenerate({ root: studio({}, null), adapter });
  const without = got.splice(0);
  ok('SD-13: without a DNA a storyboard frame is asked for as before', without[0].prompt
    === '[URP] cohesive stylized 3D desktop game | Shot: Core gameplay view (core-gameplay-view)'
    && Object.keys(without[0]).join() === 'shotId,prompt,seed,outFile', without[0]);
  const dna = { ...STARTER, references: ['assets/ref.png'] };
  const root = studio({ 'assets/ref.png': picture('#7BAE5A') }, dna);
  const r = await storyboardGenerate({ root, adapter });
  const a = got[0];
  ok('SD-14: a storyboard generator is given palette, negatives and references, and the round records the hash',
    /#7BAE5A/.test(a.prompt) && /Avoid: photoreal/.test(a.prompt) && /assets\/ref\.png/.test(a.prompt) && /photoreal/.test(a.negative)
    && a.palette.length === 6 && a.references[0] === path.resolve(root, 'assets/ref.png') && r.manifest.dnaHash === dnaHash(dna), a);
  const dimsMeters = { width: 1, height: 1, length: 1 };
  write(root, 'studio/art/specs/crate.asset-spec.json', { name: 'crate', category: 'prop', dimsMeters });
  const real = TARGET_PROVIDERS['stand-in'].make;
  const asked = [];
  TARGET_PROVIDERS['stand-in'].make = async (x) => { asked.push(x); return { ok: false, why: 'stopped here' }; };
  try { await makeTarget({ name: 'crate', by: 'dana', provider: 'stand-in', views: ['front'] }, { root }); } finally {
    TARGET_PROVIDERS['stand-in'].make = real;
  }
  ok('SD-15: the visual target is asked for with the DNA', asked.length === 1 && /Avoid: photoreal/.test(asked[0].prompt)
    && /painted-wood/.test(asked[0].prompt) && asked[0].palette.length === 6 && asked[0].references.length === 1, asked);
}

function pictures() {
  const report = paletteReport(['#7BAE5A', '#7BAE5A', '#ff00ff', '#8A5A3B'], STARTER);
  ok('SD-16: the report gives the share near a token and names the worst', report.share === 0.75
    && report.worst[0].hex === '#ff00ff' && report.worst[0].nearest.length > 0, report);
  const files = { 'assets/tex/good.png': picture('#7BAE5A', '#8A5A3B'), 'assets/tex/bad.png': picture('#ff00ff', '#00ffff'),
    'assets/tex/bad_normal.png': picture('#8080ff'), 'assets/ui/menu_atlas.png': picture('#ff00ff') };
  const list = Object.keys(files);
  const warned = styleRules(list, { root: studio(files) });
  ok('SD-17: an off-palette picture is a warning that names it; maps and UI atlases are left out', !warned.problems.length
    && warned.warn.length === 1 && /bad\.png: only 0% .*#ff00ff/.test(warned.warn[0]) && warned.data.assets.length === 2
    && warned.data.dnaHash === dnaHash(STARTER), warned);
  const strict = { ...files, 'studio/game.json': { visual: { styleDna: 'enforce' } } };
  const failed = styleRules(list, { root: studio(strict) });
  ok('SD-18: with visual.styleDna "enforce" it is a failure', failed.problems.length === 1 && failed.problems[0].file
    === 'assets/tex/bad.png' && !failed.warn.length, failed);
  const none = styleRules(list, { root: studio(files, null) });
  ok('SD-19: without a DNA nothing is judged', !none.problems.length && !none.warn.length && none.data.dnaHash === null, none);
}

const YAML = '%YAML 1.1\n%TAG !u! tag:unity3d.com,2011:\n';
const material = (name, rgb, smoothness = 0.25) => `${YAML}--- !u!21 &2100000\nMaterial:\n  m_Name: ${name}\n  m_SavedProperties:\n`
  + `    m_Floats:\n    - _Metallic: 0\n    - _Smoothness: ${smoothness}\n    m_Colors:\n`
  + `    - _BaseColor: {r: ${rgb[0]}, g: ${rgb[1]}, b: ${rgb[2]}, a: 1}\n`;
const scene = (power, fog) => `${YAML}--- !u!104 &2\nRenderSettings:\n  m_Fog: ${fog}\n`
  + `--- !u!108 &3\nLight:\n  m_Type: 1\n  m_Intensity: ${power}\n`;

function lookDev() {
  const bark = [0.5412, 0.3529, 0.2314];
  const root = studio();
  const project = path.join(root, 'engine', 'g');
  write(project, 'Assets/Mat/Good.mat', material('PaintedWood', bark));
  write(project, 'Assets/Scenes/Good.unity', scene(1.2, 0));
  const clean = lookDevRules(project, {});
  ok('SD-20: an on-palette material and a light in range pass', !clean.problems.length && !clean.warnings.length, clean);
  write(project, 'Assets/Mat/Neon.mat', material('Neon', [1, 0, 1]));
  write(project, 'Assets/Mat/Gloss.mat', material('painted_wood', bark, 0.9).replace(/\n/g, '\r\n'));
  write(project, 'Assets/Scenes/Bright.unity', scene(4, 1));
  const want = [/Neon\.mat: its base colour #ff00ff is far from every palette token/, /Gloss\.mat: smoothness 0\.9/,
    /Bright\.unity: a directional light has intensity 4, outside 1 to 1\.6/, /Bright\.unity: fog is on/];
  const soft = lookDevRules(project, {});
  ok('SD-21: an off-palette material, a wrong smoothness and a light out of range are warnings', !soft.problems.length
    && soft.warnings.length === 4 && want.every((re) => said(soft.warnings, re)), soft);
  const hard = lookDevRules(project, { visual: { styleDna: 'enforce' } }, { root });
  ok('SD-22: enforced, they are problems', hard.problems.length === 4 && !hard.warnings.length, hard);
}

function init() {
  const root = studio({ 'assets/approved/style-lock/a.png': picture('#c02040'),
    'assets/approved/style-lock/b.png': picture('#2040c0') }, null);
  const r = initStyleDna(root);
  const read = readStyleDna(root);
  const found = (read.dna?.palette || []).map((p) => p.hex);
  ok('SD-23: init takes the colours of two locked frames', r.ok && read.ok && found.length === 2
    && ['#c02040', '#2040c0'].every((c) => found.some((h) => distance(c, h) < 0.02)) && read.dna.references.length === 2, [r, read]);
  ok('SD-24: init leaves an existing file alone', !initStyleDna(root).ok);
  const run = (...a) => spawnSync(process.execPath, [path.join(ROOT, 'harness', 'style-dna.mjs'), ...a],
    { encoding: 'utf8', windowsHide: true });
  const fresh = studio({}, null);
  const [first, check, show] = [run('init', '--root', fresh), run('check', '--root', fresh), run('show', '--root', fresh)];
  ok('SD-25: the command writes the starter, checks it and shows the briefs', !first.status && !check.status && !show.status
    && /## sprite/.test(show.stdout), [first.stderr, check.stdout, show.stderr]);
}

try {
  validation();
  briefs();
  await generators();
  pictures();
  lookDev();
  init();
} finally {
  fs.rmSync(T, { recursive: true, force: true });
}
console.log(`${passed}/${total} passed`);
process.exit(passed === total ? 0 : 1);
