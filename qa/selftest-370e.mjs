/**
 * qa/selftest-370e.mjs — 3.70 (e): the image provider meets a real model (a Gemini image model answers `:generateContent`
 * on the `global` location, and may answer JPEG). Every request goes to a local server standing in for the service: never
 * proof that the real one answers.
 * e1 the api: unset + a model named gemini* -> `:generateContent`; any other model -> `:predict`; target.api overrides both.
 * e2 location "global" -> the host has no region prefix; any other location keeps it.
 * e3 a JPEG answer becomes a PNG with the first converter on PATH, the sheet is made and the design filed; with no
 *    converter: the exact sentence, `needsPng`, nothing filed, the spend line still written once.
 * e4 `--refile` files a round after a converter appears, makes no request, writes no spend line; refuses a stand-in round.
 * e6/e7 a 400 that names the PNG option: one retry without it, remembered per model; any other 400 is not retried.
 * e5 a 404 names the api and the location and hints at the other; no key or project in the text.
 */
import crypto from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { guardOf, out, pinnedMachine } from './kit.mjs';

const KEY = 'made-up-image-key-for-a-unit-370e';
const PROJECT = 'made-up-project-for-a-unit-370e';
const FAKE_JPEG = Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0, 16]), Buffer.from('JFIF made up for a unit'), Buffer.from([0xff, 0xd9])]);
const sha = (b) => crypto.createHash('sha256').update(b).digest('hex');

/** A local HTTP server standing in for the image service: records each request, answers per `state`. */
function fakeService(png) {
  const seen = [];
  const state = { status: 200, jpeg: false, rejectPng: false, mention: false };
  const server = http.createServer((req, res) => {
    let body = '';
    req.on('data', (c) => { body += c; });
    req.on('end', () => {
      seen.push({ url: req.url, headers: req.headers, body });
      const refuse = state.status !== 200 || (state.rejectPng && /utputOptions/.test(body));
      if (refuse) {
        res.writeHead(state.status !== 200 ? state.status : 400, { 'content-type': 'application/json' });
        res.end(JSON.stringify({ error: { message: `no such model for key ${KEY} in projects/${PROJECT}${state.mention || state.rejectPng ? ' (unknown field imageOutputOptions)' : ''}` } }));
        return;
      }
      const bytes = (state.jpeg ? FAKE_JPEG : png).toString('base64');
      const mimeType = state.jpeg ? 'image/jpeg' : 'image/png';
      const answer = req.url.includes(':generateContent')
        ? { candidates: [{ content: { parts: [{ text: 'here' }, { inlineData: { mimeType, data: bytes } }] } }] }
        : { predictions: [{ mimeType, bytesBase64Encoded: bytes }] };
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(JSON.stringify(answer));
    });
  });
  return { server, seen, state };
}

export async function selftest370E({ dir, run, report, tmpRoot }) {
  const guard = guardOf(report);
  const T = path.join(tmpRoot, `s370e-${process.pid}`);
  fs.mkdirSync(T, { recursive: true });
  const events = path.join(T, 'events.jsonl');
  const base = { ...pinnedMachine(), STUDIO_HEAVY_SLOTS: '1', STUDIO_HEAVY_HELD: '', STUDIO_LOCK_OWNER: '', STUDIO_AGENT: '', STUDIO_ROLE: '',
    STUDIO_GAME: '', STUDIO_TRAIN: 'off', STUDIO_GATE_CHANGED: '', STUDIO_REFILL_WAKE: 'off', STUDIO_WATCHDOG: 'off', STUDIO_MAIN_ROOT: '',
    npm_lifecycle_event: '', AGENT_EVENTS_FILE: events, CLAUDECODE: '', AI_AGENT: '', CODEX_SANDBOX: '', GEMINI_CLI: '' };
  const keepEnv = Object.fromEntries(['AGENT_EVENTS_FILE', 'STUDIO_LOCK_OWNER', 'STUDIO_ROLE', 'STUDIO_PRODUCER_NAME', 'PATH'].map((k) => [k, process.env[k]]));
  Object.assign(process.env, { AGENT_EVENTS_FILE: events, STUDIO_LOCK_OWNER: '', STUDIO_ROLE: '', STUDIO_PRODUCER_NAME: '' });
  const w = (rel, data) => { const f = path.join(dir, rel); fs.mkdirSync(path.dirname(f), { recursive: true }); fs.writeFileSync(f, data); return f; };
  const rj = (f) => { try { return JSON.parse(fs.readFileSync(f, 'utf8')); } catch { return null; } };
  const imp = (rel) => import(pathToFileURL(path.join(dir, rel)).href);
  const { encodePng } = await imp('harness/png.mjs');
  const { cubeSpec } = await imp('qa/fixtures/glb-cube.mjs');
  const T1 = await imp('harness/asset-target.mjs');
  const art = await imp('harness/art.mjs');
  const rgba = Buffer.alloc(64 * 64 * 4, 200);
  const PNG = encodePng({ width: 64, height: 64, rgba });
  const vaultDir = path.join(T, 'vault');
  const setTarget = (target) => w('studio/vault.json', JSON.stringify({ folder: vaultDir, hitLine: 0.6, target }, null, 2));
  const ledgerOf = (name) => rj(path.join(vaultDir, 'refs', name, 'target.json'));
  const usage = () => { try { return fs.readFileSync(path.join(dir, '.studio', 'vertex-usage.jsonl'), 'utf8').trim().split('\n').filter(Boolean).map((l) => JSON.parse(l)); } catch { return []; } };
  const spends = () => usage().filter((u) => u.session === 'asset-target').length;
  w('studio/art/style.json', JSON.stringify({ palette: [{ name: 'brick red', hex: '#b03a2e' }], materials: ['painted steel'], avoid: ['neon'] }));
  w('studio/art/specs/kiosk.asset-spec.json', JSON.stringify({ ...cubeSpec('kiosk'), dimsMeters: { width: 2.4, height: 3.1, length: 1.6, tolerancePct: 5 } }));
  w('studio/asset-review.json', JSON.stringify({ blender: 'blender-that-is-not-installed-370e', maxRounds: 5 }));

  // A fake converter: an ffmpeg that copies a prepared PNG over its last argument; an empty folder for "no converter".
  const goodPng = path.join(T, 'converted.png');
  fs.writeFileSync(goodPng, PNG);
  const bin = path.join(T, 'bin');
  const empty = path.join(T, 'empty');
  fs.mkdirSync(bin, { recursive: true });
  fs.mkdirSync(empty, { recursive: true });
  const impl = path.join(bin, 'ffmpeg-impl.mjs');
  fs.writeFileSync(impl, `import fs from 'node:fs'; fs.copyFileSync(${JSON.stringify(goodPng)}, process.argv[process.argv.length - 1]);\n`);
  if (process.platform === 'win32') fs.writeFileSync(path.join(bin, 'ffmpeg.cmd'), `@"${process.execPath}" "${impl}" %*\r\n`);
  else {
    fs.writeFileSync(path.join(bin, 'ffmpeg'), `#!/bin/sh\nexec "${process.execPath}" "${impl}" "$@"\n`);
    fs.chmodSync(path.join(bin, 'ffmpeg'), 0o755);
  }
  const withPath = (p) => { process.env.PATH = p; };
  const setBase = (url) => fs.writeFileSync(path.join(dir, '.env'), `VERTEX_API_KEY=${KEY}\nVERTEX_PROJECT_ID=${PROJECT}\n${url ? `STUDIO_VERTEX_BASE_URL=${url}\n` : ''}`);

  const svc = fakeService(PNG);
  await new Promise((r) => svc.server.listen(0, '127.0.0.1', r));
  const origin = `http://127.0.0.1:${svc.server.address().port}`;
  setBase(origin);
  const lastReq = () => svc.seen[svc.seen.length - 1];
  const bodyOf = (r) => { try { return JSON.parse(r.body); } catch { return null; } };
  const one = async (cfg, o = {}, deps = {}) => {
    setTarget({ provider: 'vertex', location: 'test-region', views: ['front'], maxPerDay: 40, ...cfg });
    return T1.makeTarget({ name: 'kiosk', by: 'art-a', ...o }, { root: dir, ...deps });
  };

  await guard('3.70 (e1): target.api unset: a gemini* model gets :generateContent (contents, responseModalities), any other model :predict (instances); target.api overrides both', async () => {
    const got = [];
    for (const cfg of [{ model: 'gemini-x-image' }, { model: 'imagen-x' }, { model: 'gemini-x-image', api: 'predict' }, { model: 'imagen-x', api: 'generateContent' }]) {
      const r = await one(cfg);
      got.push({ ok: r.ok, url: lastReq().url, body: bodyOf(lastReq()) });
    }
    const gen = (g) => g.url.endsWith(':generateContent') && typeof g.body?.contents?.[0]?.parts?.[0]?.text === 'string'
      && g.body.generationConfig?.responseModalities?.includes('IMAGE');
    const pred = (g) => g.url.endsWith(':predict') && typeof g.body?.instances?.[0]?.prompt === 'string' && g.body.parameters?.sampleCount === 1;
    const ok = got.every((g) => g.ok) && gen(got[0]) && pred(got[1]) && pred(got[2]) && gen(got[3]) && lastReq().headers['x-goog-api-key'] === KEY;
    return [ok, JSON.stringify(got.map((g) => ({ ok: g.ok, url: g.url, keys: Object.keys(g.body || {}) })))];
  });

  await guard('3.70 (e2): location "global" builds the host with no region prefix; another location keeps its prefix', async () => {
    setBase('');
    const urls = [];
    const fetchImpl = async (url) => {
      urls.push(String(url));
      return { ok: true, status: 200, text: async () => JSON.stringify({ predictions: [{ mimeType: 'image/png', bytesBase64Encoded: PNG.toString('base64') }] }) };
    };
    await one({ model: 'imagen-x', location: 'global' }, {}, { fetchImpl });
    await one({ model: 'imagen-x', location: 'us-central1' }, {}, { fetchImpl });
    setBase(origin);
    const ok = urls[0]?.startsWith(`https://aiplatform.googleapis.com/v1/projects/${PROJECT}/locations/global/publishers/google/models/imagen-x:predict`)
      && urls[1]?.startsWith(`https://us-central1-aiplatform.googleapis.com/v1/projects/${PROJECT}/locations/us-central1/`);
    return [ok, JSON.stringify(urls.map((u) => u.replace(PROJECT, '<project>')))];
  });

  let jpegRound = 0;
  await guard('3.70 (e3): a JPEG answer becomes a PNG with a converter on PATH (sheet made, design filed, original kept, both hashes); with none: the exact sentence, needsPng, nothing filed, one spend line', async () => {
    svc.state.jpeg = true;
    withPath(bin);
    const s0 = spends();
    const good = await one({ model: 'gemini-x-image' });
    const p = ledgerOf('kiosk').pictures.at(-1);
    const refs = path.join(vaultDir, 'refs', 'kiosk');
    const okA = good.ok && good.design && p.file.endsWith('.png') && /\.jpg$/.test(p.original || '') && fs.existsSync(path.join(refs, p.original))
      && p.sha256 === sha(FAKE_JPEG) && p.pngSha256 === sha(PNG) && !p.needsPng && fs.existsSync(path.join(dir, 'studio/art/targets', `kiosk-r${p.round}.png`))
      && spends() === s0 + 1;
    withPath(empty);
    const designs0 = art.readDesigns().length;
    const none = await one({ model: 'gemini-x-image' });
    const q = ledgerOf('kiosk').pictures.at(-1);
    jpegRound = q.round;
    const sentence = 'the picture is a JPEG and no converter was found (ffmpeg or Blender): install one, then `npm run asset -- target kiosk --refile`';
    const okB = !none.design && none.lines.join('\n').includes(sentence) && q.needsPng === true && q.design === null && /\.jpg$/.test(q.file)
      && art.readDesigns().length === designs0 && spends() === s0 + 2 && !/no sheet/.test(none.lines.join('\n'));
    return [okA && okB, JSON.stringify({ okA, okB, good: good.lines, none: none.lines, p, q })];
  });

  await guard('3.70 (e4): --refile files a round once a converter exists, with no request and no spend line; a stand-in round is refused', async () => {
    const { refileTarget } = await imp('harness/asset-target-refile.mjs');
    const n0 = svc.seen.length;
    const s0 = spends();
    withPath(empty);
    const still = await refileTarget({ name: 'kiosk', round: jpegRound, by: 'art-a' }, { root: dir });
    withPath(bin);
    const designs0 = art.readDesigns().length;
    const done = await refileTarget({ name: 'kiosk', round: jpegRound, by: 'art-a' }, { root: dir });
    const rows = ledgerOf('kiosk').pictures.filter((x) => x.round === jpegRound);
    const stand = await T1.makeTarget({ name: 'kiosk', provider: 'stand-in', by: 'art-a' }, { root: dir });
    const standRound = ledgerOf('kiosk').pictures.at(-1).round;
    const refused = await refileTarget({ name: 'kiosk', round: standRound, by: 'art-a' }, { root: dir });
    const cli = run(dir, `node harness/assets.mjs target kiosk --refile --round ${standRound} --by art-a`, base);
    const ok = !still.ok && /refile/.test(still.lines.join(' ')) && done.ok && done.design && art.readDesigns().length === designs0 + 1
      && rows.length && rows.every((x) => x.file.endsWith('.png') && !x.needsPng && x.design === done.design && x.pngSha256 === sha(PNG))
      && svc.seen.length === n0 && spends() === s0 && stand.ok && !refused.ok && /stand-in/.test(refused.lines.join(' ')) && cli.status !== 0;
    return [ok, JSON.stringify({ still: still.lines, done: done.lines, refused: refused.lines, cli: out(cli).slice(-300), rows })];
  });

  await guard('3.70 (e5): a 404 names the api and the location and hints at the other api or global; no key or project in the text; no ledger row', async () => {
    svc.state.status = 404;
    const before = ledgerOf('kiosk').pictures.length;
    const r = await one({ model: 'gemini-x-image', location: 'test-region' });
    svc.state.status = 200;
    const text = r.lines.join('\n');
    const ok = !r.ok && /404/.test(text) && /generateContent/.test(text) && /test-region/.test(text) && /predict/.test(text) && /global/.test(text)
      && !text.includes(KEY) && !text.includes(PROJECT) && ledgerOf('kiosk').pictures.length === before;
    return [ok, JSON.stringify({ lines: r.lines })];
  });

  const hasOption = (r) => /utputOptions/.test(r.body);
  await guard('3.70 (e6): a 400 on the PNG option: the same request once more without it (JPEG converted and filed, one spend line, the sentence, pngAsked false); the next run for that model sends no option', async () => {
    svc.state.jpeg = true;
    svc.state.rejectPng = true;
    withPath(bin);
    const n0 = svc.seen.length;
    const s0 = spends();
    const first = await one({ model: 'gemini-x-six' });
    const reqs = svc.seen.slice(n0);
    const row = ledgerOf('kiosk').pictures.at(-1);
    const n1 = svc.seen.length;
    const second = await one({ model: 'gemini-x-six' });
    const after = svc.seen.slice(n1);
    const said = 'the service refused the PNG option; asked again without it';
    const ok = first.ok && first.design && reqs.length === 2 && hasOption(reqs[0]) && !hasOption(reqs[1]) && reqs[0].url === reqs[1].url
      && first.lines.join('\n').includes(said) && spends() === s0 + 2 && row.pngAsked === false && row.file.endsWith('.png')
      && second.ok && after.length === 1 && !hasOption(after[0]) && !second.lines.join('\n').includes(said);
    svc.state.rejectPng = false;
    return [ok, JSON.stringify({ reqs: reqs.length, after: after.length, row, lines: first.lines })];
  });

  await guard('3.70 (e7): a 400 with no PNG option sent, or one that does not name it, is not retried; a retry that fails too ends with the service text, scrubbed; target.png "never" sends no option and no empty image config (the request a studio\'s patch proved)', async () => {
    svc.state.status = 400;
    const n0 = svc.seen.length;
    const never = await one({ model: 'gemini-x-seven', png: 'never' });
    const a = svc.seen.slice(n0);
    const n1 = svc.seen.length;
    const plain = await one({ model: 'gemini-x-nine', png: 'ask' });
    const p1 = svc.seen.length - n1;
    svc.state.mention = true;
    const n2 = svc.seen.length;
    const both = await one({ model: 'gemini-x-eight', png: 'ask' });
    const b = svc.seen.slice(n2);
    svc.state.status = 200;
    svc.state.mention = false;
    const text = [...never.lines, ...plain.lines, ...both.lines].join('\n');
    const ok = !never.ok && !plain.ok && p1 === 1 && a.length === 1 && !hasOption(a[0]) && !/imageConfig/.test(a[0].body) && !both.ok && b.length === 2 && hasOption(b[0]) && !hasOption(b[1])
      && /no such model/.test(text) && !text.includes(KEY) && !text.includes(PROJECT);
    return [ok, JSON.stringify({ a: a.length, b: b.length, lines: text })];
  });

  await new Promise((r) => svc.server.close(r));
  try { fs.rmSync(path.join(dir, '.env'), { force: true }); } catch {}
  for (const [k, v] of Object.entries(keepEnv)) { if (v === undefined) delete process.env[k]; else process.env[k] = v; }
  try { fs.rmSync(T, { recursive: true, force: true }); } catch {}
}
