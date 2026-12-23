#!/usr/bin/env node
/**
 * qa/verify-generators.mjs — harness/generators.mjs and harness/asset-thumb.mjs in a studio of its own (a temp folder).
 * The free providers are held to the repo's gates (geometryReport, judge). The paid ones get an injected fetch, so this
 * proves what is sent and what is done with the answers; no request leaves the machine and nothing is paid for.
 * The request and answer shapes in qa/fixtures/generators/ are written from each service's documentation (source and
 * date in each file). They are not a recorded paid call: no real call has been made.
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { generate, GENERATORS } from '../harness/generators.mjs';
import { MODELS } from '../harness/generators-paid.mjs';
import { fixture, MESH, moreChecks, service, wrongWith } from './fixtures/generators/checks.mjs';
import { thumbFor } from '../harness/asset-thumb.mjs';
import { writeGlb } from '../harness/glb-write.mjs';
import { geometryReport, shapeFailures } from '../harness/asset-shape.mjs';
import { starterSpec } from '../harness/asset-factory.mjs';
import { readGltf } from '../harness/asset-gate.mjs';
import { audioConfig, categoryOf, judge } from '../harness/audio-gate.mjs';
import { measureSound } from '../harness/audio-measure.mjs';
import { readWav } from '../harness/audio-wav.mjs';
import { decodePng, encodePng } from '../harness/png.mjs';
import * as vx from '../harness/vertex.mjs';

const HERE = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const T = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), 'verify-generators-')));
let passed = 0; let total = 0;
const ok = (name, good, seen = '') => {
  total += 1; if (good) passed += 1;
  console.log(good ? `PASS ${name}` : `FAIL ${name} -> ${(typeof seen === 'string' ? seen : JSON.stringify(seen)).slice(-900)}`);
};

function studio(name, { generators = null, env = {}, dna = false } = {}) {
  const root = path.join(T, name);
  fs.mkdirSync(path.join(root, 'studio'), { recursive: true });
  if (generators) fs.writeFileSync(path.join(root, 'studio', 'vault.json'), JSON.stringify({ generators }));
  if (dna) fs.copyFileSync(path.join(HERE, 'studio', 'templates', 'style-dna.json'), path.join(root, 'studio', 'style-dna.json'));
  fs.writeFileSync(path.join(root, '.env'), Object.entries(env).map(([k, v]) => `${k}=${v}\r\n`).join(''));
  return root;
}
const usageOf = (root) => vx.readUsage({ root });
const size = { width: 1.2, height: 0.8, length: 2.5 };
const same = (a, b) => Buffer.isBuffer(a) && Buffer.isBuffer(b) && a.equals(b);
const colourCount = (png) => {
  const { rgba } = decodePng(png);
  return new Set(Array.from({ length: rgba.length / 4 }, (_, i) => rgba.subarray(i * 4, i * 4 + 4).join())).size;
};

async function meshes(root) {
  const spec = starterSpec('crate', '1.2x0.8x2.5', { root });
  for (const prompt of ['a wooden crate', 'a rain barrel', 'a watch tower']) {
    const make = () => generate({ root, kind: 'mesh', name: 'crate', prompt, size });
    const a = await make();
    const b = await make();
    ok(`blockout "${prompt}" is the same bytes twice`, a.ok && same(a.bytes, b.bytes), a.why);
    const rep = geometryReport(a.bytes, '.glb', { spec });
    const failures = shapeFailures(rep, spec);
    ok(`blockout "${prompt}" passes the shape gate with the starter spec`, !failures.length, failures);
    ok(`blockout "${prompt}" is the size asked, bottom centre at the origin`, rep.dims.width === 1.2 && rep.dims.height === 0.8
      && rep.dims.length === 2.5 && rep.minY === 0 && rep.centreX === 0 && rep.centreZ === 0, rep);
    ok(`blockout "${prompt}" has fewer triangles at each LOD and a collider`, rep.lods[0] > rep.lods[1] && rep.lods[1] > rep.lods[2]
      && rep.collider?.name === 'UCX_crate' && rep.materials === 1, rep);
    const { json, bin } = readGltf(a.bytes, '.glb');
    ok(`blockout "${prompt}" has normals and UVs`, json.meshes.every((m) => 'NORMAL' in m.primitives[0].attributes
      && 'TEXCOORD_0' in m.primitives[0].attributes));
    ok(`blockout "${prompt}" faces outward (positive volume)`, volumes(json, bin).every((v) => v > 0), volumes(json, bin));
    const thumb = thumbFor(a.bytes, '.glb', { size: 96 });
    ok(`blockout "${prompt}" has a thumbnail that is not blank`, Buffer.isBuffer(thumb) && colourCount(thumb) >= 3, thumb.why);
  }
  const wrong = geometryReport((await generate({ root, kind: 'mesh', name: 'crate', prompt: 'a crate',
    size: { width: 2, height: 0.8, length: 2.5 } })).bytes, '.glb', { spec });
  ok('planted: a mesh of the wrong width fails that gate', shapeFailures(wrong, spec).some((f) => f.check === 'dims'));
  const none = await generate({ root, kind: 'mesh', name: 'crate', prompt: 'a crate' });
  ok('a mesh with no size is refused and says what to give', !none.ok && /width, height, length/.test(none.why), none);
  const empty = thumbFor(writeGlb({ meshes: [] }), '.glb');
  ok('planted: an empty mesh is said to be blank', /blank/.test(empty.why || ''), empty);
}

/** Six times the signed volume of each mesh. */
function volumes(json, bin) {
  return json.meshes.map((m) => {
    const a = json.accessors[m.primitives[0].attributes.POSITION];
    const from = json.bufferViews[a.bufferView].byteOffset;
    const p = (i) => [0, 4, 8].map((k) => bin.readFloatLE(from + i * 12 + k));
    let v = 0;
    for (let i = 0; i < a.count; i += 3) {
      const [x, y, z] = [p(i), p(i + 1), p(i + 2)];
      v += x[0] * (y[1] * z[2] - y[2] * z[1]) - x[1] * (y[0] * z[2] - y[2] * z[0]) + x[2] * (y[0] * z[1] - y[1] * z[0]);
    }
    return v;
  });
}

/** True when the step across the wrap is no bigger than the steps inside, both ways. */
function tiles(png) {
  const { width, height, rgba } = decodePng(png);
  const column = (x, y) => (y * width + x) * 4;
  const row = (y, x) => (y * width + x) * 4;
  return [[width, height, column], [height, width, row]].every(([along, across, at]) => {
    const step = (i, j) => {
      let sum = 0;
      for (let k = 0; k < across; k += 1) for (let c = 0; c < 3; c += 1) sum += Math.abs(rgba[at(i, k) + c] - rgba[at(j, k) + c]);
      return sum;
    };
    let inside = 0;
    for (let i = 0; i + 1 < along; i += 1) inside = Math.max(inside, step(i, i + 1));
    return step(along - 1, 0) <= inside;
  });
}

async function pictures(root) {
  const make = (kind, prompt, more = {}) => generate({ root, kind, name: 'hero', prompt, ...more });
  const sprite = await make('sprite', 'a small knight');
  ok('a sprite is the same bytes twice', same(sprite.bytes, (await make('sprite', 'a small knight')).bytes), sprite.why);
  ok('another prompt gives another sprite', !same(sprite.bytes, (await make('sprite', 'a tall wizard')).bytes));
  const s = decodePng(sprite.bytes);
  ok('a sprite has a see-through ground and something on it', s.rgba[3] === 0 && s.rgba[(64 * 128 + 64) * 4 + 3] === 255);
  for (const prompt of ['a brick wall', 'a checked floor', 'mossy ground', 'sand', 'rough bark']) {
    const t = await make('texture', prompt);
    ok(`texture "${prompt}" tiles seamlessly`, t.ok && tiles(t.bytes) && colourCount(t.bytes) > 1, t.why);
  }
  const ramp = new Uint8Array(64 * 64 * 4).map((_, i) => (i % 4 === 3 ? 255 : ((i >> 2) % 64) * 4));
  ok('planted: a gradient is said not to tile', !tiles(encodePng({ width: 64, height: 64, rgba: ramp })));
  const sheet = await make('sheet', 'a small knight', { frames: 6, size: 64 });
  ok('a sheet is walk_1.png to walk_6.png', sheet.files?.map((f) => f.name).join() === [1, 2, 3, 4, 5, 6]
    .map((i) => `walk_${i}.png`).join(), sheet);
  const frames = (sheet.files || []).map((f) => decodePng(f.bytes));
  ok('its frames are one size and move', frames.every((f) => f.width === 64 && f.height === 64)
    && new Set(sheet.files.map((f) => f.bytes.toString('base64'))).size > 2);
  const sided = decodePng((await make('sprite', 'a small knight', { size: { width: 1, height: 1, length: 1 } })).bytes);
  const asked = decodePng((await make('sprite', 'a small knight', { size: { width: 48, height: 32 } })).bytes);
  ok('a size in metres leaves a picture at 128 px; width and height alone are pixels', sided.width === 128 && sided.height === 128
    && asked.width === 48 && asked.height === 32, [sided.width, sided.height, asked.width, asked.height]);
  const thumb = thumbFor(sprite.bytes, '.png', { size: 64 });
  ok('a picture thumbnail shows it on a checkered ground', Buffer.isBuffer(thumb) && colourCount(thumb) > 3
    && decodePng(thumb).rgba[3] === 255, thumb.why);
  const clear = thumbFor(encodePng({ width: 8, height: 8, rgba: new Uint8Array(256) }), '.png');
  ok('planted: an all see-through PNG is said to be blank', /blank/.test(clear.why || ''), clear);
  ok('a file that cannot be read says so', /read/.test(thumbFor(Buffer.from('nope'), '.png').why || ''));
}

function judged(root, rel, bytes) {
  const cfg = audioConfig(root);
  const numbers = measureSound(readWav(bytes), { loop: /_loop\./.test(rel), silenceDb: cfg.silenceDb });
  return { ...judge(rel, numbers, cfg, categoryOf(rel, cfg)), numbers };
}

async function sounds(root) {
  for (const [kind, rel, seconds] of [['sound', 'assets/audio/sfx/coin.wav', 0.1], ['sound', 'assets/audio/sfx/hit.wav', undefined],
    ['sound', 'assets/audio/sfx/long.wav', 4], ['music', 'assets/audio/music/theme_loop.wav', undefined],
    ['music', 'assets/audio/music/walk_loop.wav', 13]]) {
    const name = path.basename(rel, '.wav');
    const make = () => generate({ root, kind, name, prompt: `a bright ${name}`, seconds });
    const a = await make();
    ok(`${kind} ${name} is the same bytes twice`, a.ok && same(a.bytes, (await make()).bytes), a.why);
    const v = judged(root, rel, a.bytes);
    ok(`${kind} ${name} passes the audio gate with no warning`, v.verdict === 'pass', v);
    const thumb = thumbFor(a.bytes, '.wav', { size: 64 });
    ok(`${kind} ${name} has a waveform`, Buffer.isBuffer(thumb) && colourCount(thumb) === 2, thumb.why);
  }
  const loud = Float32Array.from({ length: 48000 }, (_, i) => (i % 100 < 50 ? 1 : -1));
  const { writeWav } = await import('../harness/audio-wav.mjs');
  const bad = judged(root, 'assets/audio/sfx/x.wav', writeWav({ sampleRate: 48000, data: [loud] }));
  ok('planted: a clipped square wave fails that gate', bad.verdict === 'fail', bad);
  const quiet = thumbFor(writeWav({ sampleRate: 48000, data: [new Float32Array(100)] }), '.wav');
  ok('planted: a silent sound is said to be blank', /blank/.test(quiet.why || ''), quiet);
}

const KEY = 'plantedKEY0123456789abcdefXYZ';
const LINE = 'MY_SERVICE_LINE';
const meshyRow = { key: LINE, terms: 'Pro plan: owned by us', usdPerCall: 0.6, maxPerDay: 50 };
const SIGNED = 'https://assets.example.invalid/m.glb?sig=abc';
const glb = () => writeGlb({ meshes: [] });
const succeeded = [200, MESH.succeeded];

function ask(root, s, more = {}) {
  const slept = [];
  const call = generate({ root, kind: 'mesh', name: 'crate', prompt: 'a wooden crate', provider: 'meshy', by: 'claude-a',
    fetchImpl: s.fetchImpl, sleep: async (ms) => { slept.push(ms); }, ...more });
  return call.then((r) => ({ ...r, slept }));
}

async function meshyRight() {
  const root = studio('meshy', { generators: { meshy: meshyRow }, env: { [LINE]: KEY }, dna: true });
  const s = service([202, { id: 'task-1', status: 'PENDING' }], [200, { status: 'IN_PROGRESS' }, { 'retry-after': '7' }],
    [429, 'slow down'], succeeded, [200, glb()]);
  const r = await ask(root, s);
  const [post, poll] = s.calls;
  ok('meshy returns the GLB with its terms and model', r.ok && r.ext === '.glb' && r.generated.terms === meshyRow.terms
    && r.generated.model === 'latest' && r.generated.seed === null, r);
  ok('meshy: the request fits the documented shape', !wrongWith(MESH, post.body).length, wrongWith(MESH, post.body));
  ok('planted: a body with mode fails that check', wrongWith(MESH, { ...post.body, mode: 'preview' }).join() === 'unknown field mode');
  const { texture_model: dropped, ...bare } = post.body;
  ok('planted: a textured body with no texture_model fails it', wrongWith(MESH, bare).join() === 'missing texture_model', dropped);
  ok('meshy: the values sent', post.url === MESH.create.url && post.method === MESH.create.method
    && post.headers.Authorization === `Bearer ${KEY}` && post.body.texture_model === MODELS.meshy.texture && post.body.enable_pbr === true
    && post.body.should_remesh === true && post.body.should_texture === true && post.body.target_formats.join() === 'glb'
    && post.body.target_polycount === 2500 && !('auto_size' in post.body) && !('origin_at' in post.body), post);
  ok('meshy: the prompt carries the style brief, within 800 characters', post.body.prompt.startsWith('a wooden crate\nStyle:')
    && post.body.prompt.length <= 800 && r.generated.prompt === post.body.prompt, post.body.prompt);
  ok('meshy: it polls the task and honours Retry-After', poll.url === MESH.read_url.replace('{id}', 'task-1')
    && r.slept.join() === '5000,7000,5000', r.slept);
  const last = s.calls[s.calls.length - 1];
  ok('meshy: the key is only in its header and never sent to the signed URL', last.url === SIGNED
    && !JSON.stringify(last).includes(KEY) && !s.calls.some((c) => `${c.url}${JSON.stringify(c.body)}`.includes(KEY))
    && !JSON.stringify(r.generated).includes(KEY), last);
  const lines = usageOf(root);
  ok('meshy: one spend line', lines.length === 1 && lines[0].kind === 'mesh' && lines[0].tool === 'meshy'
    && lines[0].provider === 'meshy' && lines[0].by === 'claude-a' && !JSON.stringify(lines).includes(KEY), lines);
}

async function meshyWrong() {
  const root = studio('meshy-bad', { generators: { meshy: meshyRow }, env: { [LINE]: KEY } });
  const failed = await ask(root, service([202, { id: 't2' }], [200, { status: 'FAILED', task_error: { message: `no ${KEY}` } }]));
  ok('meshy: a FAILED task gives its reason without the key', !failed.ok && /t2 FAILED: no <hidden>/.test(failed.why), failed);
  ok('meshy: a task that was accepted is still a spend line', usageOf(root).length === 1, usageOf(root));
  const busy = await ask(root, service([429, `limit for ${KEY}`, { 'retry-after': '30' }]));
  ok('meshy: a 429 says when to try again, without the key', !busy.ok && /429.*30 s/.test(busy.why) && !busy.why.includes(KEY), busy);
  ok('meshy: a refused request is no spend line', usageOf(root).length === 1);
  const thrown = await ask(root, service(new Error(`socket closed for Bearer ${KEY}`)));
  ok('meshy: a thrown error is scrubbed', !thrown.ok && !thrown.why.includes(KEY), thrown);
  const plain = await ask(root, service([202, { id: 't3' }], [200, { status: 'SUCCEEDED',
    output: { model_urls: { glb: 'http://x.invalid/m.glb' } } }]));
  ok('meshy: a GLB address that is not https is refused', !plain.ok && /https/.test(plain.why), plain);
  const forever = await ask(root, service([202, { id: 't4' }], [200, { status: 'IN_PROGRESS' }]));
  const waited = forever.slept.reduce((a, b) => a + b, 0);
  ok('meshy: gives up after 15 minutes', !forever.ok && /gave up.*t4/.test(forever.why) && waited === 15 * 60000, forever.why);
  const long = service([202, { id: 't5' }]);
  const over = await ask(root, long, { prompt: 'x'.repeat(801) });
  ok('meshy: a prompt over 800 characters is refused before any request', !over.ok && /800/.test(over.why) && !long.calls.length, over);
}

async function setup() {
  const s = service([200, {}]);
  const cases = [
    ['no config', {}, /"generators".*"meshy".*"key".*"terms"/],
    ['the key itself as "key"', { generators: { meshy: { key: KEY, terms: 't' } } }, /NAME of the line/],
    ['no terms', { generators: { meshy: { key: LINE } } }, /"terms"/],
    ['no line in .env', { generators: { meshy: meshyRow } }, new RegExp(`set ${LINE}=`)],
  ];
  for (const [name, o, want] of cases) {
    const r = await ask(studio(`setup-${name.replace(/\W+/g, '-')}`, o), s);
    ok(`paid with ${name} says what to set`, !r.ok && want.test(r.why) && !r.why.includes(KEY), r);
  }
  const root = studio('setup-by', { generators: { meshy: meshyRow }, env: { [LINE]: KEY } });
  const anon = await ask(root, s, { by: '' });
  ok('paid with no "by" says so', !anon.ok && /by/.test(anon.why), anon);
  ok('none of those made a request', !s.calls.length, s.calls);
  const free = service([200, {}]);
  await generate({ root, kind: 'mesh', name: 'crate', prompt: 'a crate', size, fetchImpl: free.fetchImpl });
  ok('a configured paid provider is not used unless named', !free.calls.length && !usageOf(root).length);
  const odd = await generate({ root, kind: 'music', name: 'a', prompt: 'p', provider: 'meshy', by: 'x' });
  ok('a provider is refused a kind it does not make', !odd.ok && /makes mesh/.test(odd.why), odd);
}

async function dayCap() {
  const root = studio('cap', { generators: { meshy: { ...meshyRow, maxPerDay: 1 } }, env: { [LINE]: KEY } });
  const day = Date.UTC(2030, 0, 1, 10);
  const answers = () => service([202, { id: 't' }], succeeded, [200, glb()]);
  const first = await ask(root, answers(), { now: day });
  const s = answers();
  const second = await ask(root, s, { now: day + 3600000 });
  ok('maxPerDay refuses the request after the last one, before it is sent', first.ok && !second.ok && /maxPerDay is 1/.test(second.why)
    && !s.calls.length, [first.why, second]);
  const next = await ask(root, answers(), { now: day + 24 * 3600000 });
  ok('the next UTC day counts from nothing', next.ok, next);
}

/** A spend budget's cut is read from the state folder, so this runs on a copy of harness/ with a state of its own. */
async function budgetCut() {
  const app = path.join(T, 'app');
  fs.cpSync(path.join(HERE, 'harness'), path.join(app, 'harness'), { recursive: true });
  fs.mkdirSync(path.join(app, '.studio'), { recursive: true });
  fs.writeFileSync(path.join(app, '.studio', 'spend-budgets.json'), JSON.stringify({ budgets:
    { meshy: { usd: 1, since: '2030-01-01T00:00:00Z', cut: { spent: 2 } } } }));
  const copy = await import(pathToFileURL(path.join(app, 'harness', 'generators.mjs')).href);
  const root = studio('cut', { generators: { meshy: meshyRow }, env: { [LINE]: KEY } });
  const s = service([202, { id: 't' }]);
  const r = await copy.generate({ root, kind: 'mesh', name: 'c', prompt: 'p', provider: 'meshy', by: 'x', fetchImpl: s.fetchImpl });
  ok('a spend budget that cut the provider stops the request', !r.ok && /spend budget/.test(r.why) && !s.calls.length, r);
}

/** What a crowd and a crash may not do: pass the day's count together, or leave paid work out of the record. */
async function countedFirst() {
  const { spendFor } = await import('../harness/spend-budget.mjs');
  const root = studio('crowd', { generators: { elevenlabs: { key: LINE, terms: 'Creator plan', usdPerCall: 0.1, maxPerDay: 2 } }, env: { [LINE]: KEY } });
  const calls = [];
  const slow = async (url) => { calls.push(url); await new Promise((r) => setTimeout(r, 40)); return new Response(Buffer.alloc(4800, 1), { status: 200 }); };
  const go = (fetchImpl) => generate({ root, kind: 'sound', name: 'coin', prompt: 'a coin', provider: 'elevenlabs', by: 'x', fetchImpl });
  const five = await Promise.all([1, 2, 3, 4, 5].map(() => go(slow)));
  ok('five requests at once cannot pass a count of two', calls.length === 2 && five.filter((r) => r.ok).length === 2, [calls.length, five.map((r) => r.why)]);
  const usage = usageOf(root);
  ok('a budget on the key\'s name, or on the provider, counts them at the price that was set', [LINE, 'elevenlabs'].every((n) => spendFor(n, { events: [], usage }).usd === 0.2)
    && !JSON.stringify(usage).includes(KEY), usage);
  const again = studio('refused', { generators: { elevenlabs: { key: LINE, terms: 't', usdPerCall: 0.1, maxPerDay: 1 } }, env: { [LINE]: KEY } });
  const ask1 = (f) => generate({ root: again, kind: 'sound', name: 'coin', prompt: 'p', provider: 'elevenlabs', by: 'x', fetchImpl: f });
  await ask1(async () => new Response('busy', { status: 500 }));
  ok('a request the service refused gives its place back', (await ask1(slow)).ok);
  const root3 = studio('killed', { generators: { meshy: meshyRow }, env: { [LINE]: KEY } });
  let seen = null;
  const s = service([202, { id: 't1' }], [200, { status: 'FAILED', task_error: { message: 'x' } }]);
  await ask(root3, s, { sleep: async () => { seen = usageOf(root3).length; } });
  ok('work the service accepted is in the record before the wait for it, so a crash cannot hide it', seen === 1 && usageOf(root3).length === 1, seen);
}

async function elevenlabs() {
  const root = studio('eleven', { generators: { elevenlabs: { key: LINE, terms: 'Creator plan', usdPerCall: 0.1 } }, env: { [LINE]: KEY }, dna: true });
  const pcm = Buffer.alloc(4800);
  for (let i = 0; i < 2400; i += 1) pcm.writeInt16LE((i % 48) * 200 - 4800, i * 2);
  const make = (kind, s, more = {}) => generate({ root, kind, name: 'coin', prompt: 'a coin', provider: 'elevenlabs', by: 'x',
    fetchImpl: s.fetchImpl, ...more });
  const s = service([200, pcm]);
  const r = await make('sound', s, { seconds: 90 });
  const [c] = s.calls;
  ok('elevenlabs sound: the documented request', c.url === 'https://api.elevenlabs.io/v1/sound-generation?output_format=pcm_24000'
    && c.headers['xi-api-key'] === KEY && c.body.duration_seconds === 30 && c.body.loop === false
    && c.body.model_id === 'eleven_text_to_sound_v3' && c.body.text.startsWith('a coin\nMusic:')
    && !wrongWith(fixture('elevenlabs-sound-effects'), c.body).length
    && !`${c.url}${JSON.stringify(c.body)}`.includes(KEY), c);
  const wav = r.ok ? readWav(r.bytes) : null;
  ok('elevenlabs sound: the PCM comes back as a 24 kHz mono WAV', wav?.sampleRate === 24000 && wav.channels === 1
    && wav.frames === 2400, r.why);
  const m = service([200, pcm]);
  await make('music', m, { seconds: 1 });
  ok('elevenlabs music: the documented request', m.calls[0].url === 'https://api.elevenlabs.io/v1/music?output_format=pcm_24000'
    && m.calls[0].body.music_length_ms === 3000 && m.calls[0].body.model_id === 'music_v2_5'
    && !wrongWith(fixture('elevenlabs-music'), m.calls[0].body).length
    && m.calls[0].body.force_instrumental === true, m.calls[0]);
  ok('elevenlabs: a spend line each, of the asset kind', usageOf(root).map((u) => u.kind).join() === 'sound,music', usageOf(root));
  for (const [name, body] of [['an empty body', Buffer.alloc(0)], ['an odd byte count', Buffer.alloc(3)]]) {
    const bad = await make('music', service([200, body]));
    ok(`elevenlabs: ${name} is an error`, !bad.ok && /16-bit/.test(bad.why), bad);
  }
  const denied = await make('sound', service([401, `bad key ${KEY}`]));
  ok('elevenlabs: a refusal is said without the key', !denied.ok && /401/.test(denied.why) && !denied.why.includes(KEY), denied);
}

async function vertex() {
  const env = { [vx.VERTEX_KEY_ENV]: KEY, [vx.VERTEX_PROJECT_ENV]: 'planted-project' };
  const root = studio('vertex', { generators: { vertex: { terms: 'Google terms', model: 'imagen-test' } }, env });
  const png = encodePng({ width: 2, height: 2, rgba: new Uint8Array(16).fill(255) });
  const s = service([200, { predictions: [{ bytesBase64Encoded: png.toString('base64'), mimeType: 'image/png' }] }]);
  const make = (svc) => generate({ root, kind: 'sprite', name: 'hero', prompt: 'a knight', provider: 'vertex', by: 'x',
    fetchImpl: svc.fetchImpl });
  const r = await make(s);
  ok('vertex: the picture comes back through the target provider', r.ok && same(r.bytes, png) && r.ext === '.png'
    && r.generated.model === 'imagen-test' && r.generated.terms === 'Google terms', r);
  const [c] = s.calls;
  ok('vertex: the key is only in its header', c?.headers['x-goog-api-key'] === KEY
    && !`${c.url}${JSON.stringify(c.body)}`.includes(KEY), c);
  ok('vertex: one spend line', usageOf(root).length === 1 && usageOf(root)[0].kind === 'sprite', usageOf(root));
  const bad = await make(service([403, { error: { message: `denied ${KEY}` } }]));
  ok('vertex: a refusal is said without the key, and is no spend line', !bad.ok && /403/.test(bad.why) && !bad.why.includes(KEY)
    && usageOf(root).length === 1, bad);
}

async function table() {
  ok('the table names its six providers, paid ones marked', Object.keys(GENERATORS).sort().join()
    === 'blockout,elevenlabs,meshy,swatch,synth,vertex' && Object.values(GENERATORS).every((g) => g.about && g.make && g.kinds.length)
    && Object.keys(GENERATORS).filter((id) => GENERATORS[id].paid).sort().join() === 'elevenlabs,meshy,vertex');
  const root = studio('table', { dna: true });
  const r = await generate({ root, kind: 'texture', name: 'ground', prompt: 'grass' });
  ok('a free file records its provider, prompt with brief, terms and seed', r.generated?.provider === 'swatch'
    && r.generated.tool === 'swatch'
    && /^grass\nStyle:/.test(r.generated.prompt) && r.generated.terms === 'own work (made in this studio)'
    && Number.isInteger(r.generated.seed), r.generated);
  for (const [name, o] of [['kind', { kind: 'video' }], ['name', { name: '../x' }], ['prompt', { prompt: ' ' }]]) {
    const bad = await generate({ root, kind: 'sprite', name: 'a', prompt: 'p', ...o });
    ok(`a bad ${name} is refused`, !bad.ok && bad.why, bad);
  }
}

try {
  const root = studio('free', { dna: true });
  await table();
  await meshes(root);
  await meshes(studio('grey'));
  await pictures(root);
  await sounds(root);
  await meshyRight();
  await meshyWrong();
  await moreChecks({ ok, studio, service, ask, usageOf, KEY, LINE, meshyRow, glb, succeeded });
  await setup();
  await dayCap();
  await budgetCut();
  await countedFirst();
  await elevenlabs();
  await vertex();
} finally {
  fs.rmSync(T, { recursive: true, force: true });
}
console.log(`GENERATORS verify summary: ${passed}/${total} PASS`);
process.exit(passed === total ? 0 : 1);
