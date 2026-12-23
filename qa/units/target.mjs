/**
 * qa/units/target.mjs — the visual target. Reference pictures made from an asset's spec and the game's style,
 * approved once as a concept design, and a second look that compares an asset's previews with the approved target.
 * d1 `asset target` refuses with no spec; with no image model the stand-in writes pictures, ledger and prompt file.
 * d2 the vertex provider against a local server standing in for the service (never proof that the real one answers):
 *    the request shape, the key in the x-goog-api-key header only, in no file and no line; a 4xx is scrubbed, no row.
 * d3 maxPerDay refuses the pictures over the cap; stand-in pictures are not counted.
 * d4 only an approved target is a reference; a stand-in target never is.
 * d5 lookNumbers: palette and aspect warnings, never a gate failure (a make with a mismatching reference still proposes).
 * d6 the judge: off with no model; two "off" file a changes round with the sentences; a malformed answer changes nothing.
 * d7 the spend line: one per paid picture, none for a stand-in.
 */
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { guardOf, out, pinnedMachine } from './kit.mjs';

const KEY = 'made-up-image-key-for-a-unit';
const PROJECT = 'made-up-project-for-a-unit';

/** A local HTTP server standing in for the image service: records each request, answers per `mode`. */
function fakeService(png) {
  const seen = [];
  const state = { mode: 'ok' };
  const server = http.createServer((req, res) => {
    let body = '';
    req.on('data', (c) => {
      body += c;
    });
    req.on('end', () => {
      seen.push({ method: req.method, url: req.url, headers: req.headers, body });
      if (state.mode === 'deny') {
        res.writeHead(400, { 'content-type': 'application/json' });
        res.end(JSON.stringify({ error: { message: `bad request for key ${KEY} in projects/${PROJECT}` } }));
        return;
      }
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ predictions: [{ mimeType: 'image/png', bytesBase64Encoded: png.toString('base64') }] }));
    });
  });
  return { server, seen, state };
}

export default async function unit({ dir, run, report, tmpRoot }) {
  const guard = guardOf(report);
  const T = path.join(tmpRoot, `s360d-${process.pid}`);
  fs.mkdirSync(T, { recursive: true });
  const events = path.join(T, 'events.jsonl');
  const base = {
    ...pinnedMachine(),
    STUDIO_HEAVY_SLOTS: '1',
    STUDIO_HEAVY_HELD: '',
    STUDIO_LOCK_OWNER: '',
    STUDIO_AGENT: '',
    STUDIO_ROLE: '',
    STUDIO_GAME: '',
    STUDIO_TRAIN: 'off',
    STUDIO_GATE_CHANGED: '',
    STUDIO_REFILL_WAKE: 'off',
    STUDIO_WATCHDOG: 'off',
    STUDIO_MAIN_ROOT: '',
    npm_lifecycle_event: '',
    AGENT_EVENTS_FILE: events,
    CLAUDECODE: '',
    AI_AGENT: '',
    CODEX_SANDBOX: '',
    GEMINI_CLI: '',
  };
  const keep = Object.fromEntries(
    ['AGENT_EVENTS_FILE', 'STUDIO_LOCK_OWNER', 'STUDIO_ROLE', 'STUDIO_PRODUCER_NAME'].map((k) => [k, process.env[k]]),
  );
  Object.assign(process.env, { AGENT_EVENTS_FILE: events, STUDIO_LOCK_OWNER: '', STUDIO_ROLE: '', STUDIO_PRODUCER_NAME: '' });
  const w = (rel, data) => {
    const f = path.join(dir, rel);
    fs.mkdirSync(path.dirname(f), { recursive: true });
    fs.writeFileSync(f, data);
    return f;
  };
  const rj = (f) => {
    try {
      return JSON.parse(fs.readFileSync(f, 'utf8'));
    } catch {
      return null;
    }
  };
  const imp = (rel) => import(pathToFileURL(path.join(dir, rel)).href);
  const { encodePng } = await imp('harness/png.mjs');
  const { cubeGlb, cubeSpec } = await imp('qa/fixtures/glb-cube.mjs');
  /** A 256 px picture: a box of colour c on a light ground (rect in pixels). */
  const pic = (rect, c, size = 256) => {
    const rgba = Buffer.alloc(size * size * 4, 235);
    for (let y = rect.y; y < rect.y + rect.h; y++) {
      for (let x = rect.x; x < rect.x + rect.w; x++) {
        const i = (y * size + x) * 4;
        rgba[i] = c[0];
        rgba[i + 1] = c[1];
        rgba[i + 2] = c[2];
      }
    }
    return encodePng({ width: size, height: size, rgba });
  };
  const RED = [200, 30, 30];
  const BLUE = [30, 40, 200];
  const vaultDir = path.join(T, 'vault');
  const setTarget = (target) => w('studio/vault.json', JSON.stringify({ folder: vaultDir, hitLine: 0.6, target }, null, 2));
  setTarget({});
  w(
    'studio/art/style.json',
    JSON.stringify(
      {
        palette: [
          { name: 'brick red', hex: '#b03a2e' },
          { name: 'slate grey', hex: '#5d6d7e' },
        ],
        materials: ['painted steel'],
        avoid: ['neon'],
      },
      null,
      2,
    ),
  );
  const spec = {
    ...cubeSpec('kiosk'),
    dimsMeters: { width: 2.4, height: 3.1, length: 1.6, tolerancePct: 5 },
    sockets: { door: [0, 0, 0.8] },
  };
  const node = (args) => run(dir, `node ${args}`, base);
  const ledgerOf = (name) => rj(path.join(vaultDir, 'refs', name, 'target.json'));
  const usage = () => {
    try {
      return fs
        .readFileSync(path.join(dir, '.studio', 'paid.jsonl'), 'utf8')
        .trim()
        .split('\n')
        .filter(Boolean)
        .map((l) => JSON.parse(l));
    } catch {
      return [];
    }
  };
  const hasModules =
    fs.existsSync(path.join(dir, 'harness', 'asset-target.mjs')) && fs.existsSync(path.join(dir, 'harness', 'asset-look.mjs'));
  const T1 = hasModules ? await imp('harness/asset-target.mjs') : {};
  const LK = hasModules ? await imp('harness/asset-look.mjs') : {};
  const B = await imp('harness/asset-bundle.mjs');
  const art = await imp('harness/art.mjs');

  // ---------- d1: no spec, then the stand-in ----------
  let d1Lines = '';
  await guard(
    '3.60 (d1): `asset target` refuses with no spec; with no image model the stand-in writes pictures, ledger and prompt file in the vault, the prompt built from the spec and the style',
    async () => {
      const none = node('harness/assets.mjs target kiosk --by art-a');
      w('studio/art/specs/kiosk.asset-spec.json', JSON.stringify(spec, null, 2));
      const made = node('harness/assets.mjs target kiosk --note "a ticket window on the front" --by art-a');
      d1Lines = out(made);
      const led = ledgerOf('kiosk');
      const tdir = path.join(vaultDir, 'refs', 'kiosk', 'target');
      const prompt = fs.existsSync(path.join(tdir, 'prompt.txt')) ? fs.readFileSync(path.join(tdir, 'prompt.txt'), 'utf8') : '';
      const pics = led?.pictures || [];
      const ok =
        none.status !== 0 &&
        /spec/i.test(out(none)) &&
        made.status === 0 &&
        pics.length === 3 &&
        pics.every(
          (p) =>
            p.provider === 'stand-in' &&
            p.approved === false &&
            /^[0-9a-f]{64}$/.test(p.sha256) &&
            p.promptSha256 &&
            p.at &&
            p.by === 'art-a' &&
            fs.existsSync(path.join(vaultDir, 'refs', 'kiosk', p.file)),
        ) &&
        ['front', 'side', 'three-quarter'].every((v) => pics.some((p) => p.view === v)) &&
        /2\.4 m/.test(prompt) &&
        /3\.1 m/.test(prompt) &&
        /1\.6 m/.test(prompt) &&
        /brick red/.test(prompt) &&
        /painted steel/.test(prompt) &&
        /neon/.test(prompt) &&
        /door/.test(prompt) &&
        /ticket window/.test(prompt) &&
        /stand-in/i.test(out(made)) &&
        /target\.model/.test(out(made)) &&
        !fs.existsSync(path.join(dir, 'refs'));
      return [ok, JSON.stringify({ none: out(none).slice(-300), made: out(made).slice(-600), pics, prompt: prompt.slice(0, 600) })];
    },
  );

  // ---------- the local stand-in for the image service ----------
  const svc = fakeService(pic({ x: 60, y: 30, w: 120, h: 200 }, RED));
  await new Promise((r) => svc.server.listen(0, '127.0.0.1', r));
  const port = svc.server.address().port;
  const dotenv = path.join(dir, '.env');
  fs.writeFileSync(dotenv, `VERTEX_API_KEY=${KEY}\nVERTEX_PROJECT_ID=${PROJECT}\nSTUDIO_VERTEX_BASE_URL=http://127.0.0.1:${port}\n`);
  const MODEL = 'made-up-image-model';
  setTarget({ provider: 'vertex', model: MODEL, location: 'test-region', views: ['front', 'side'], maxPerDay: 4 });
  const allFiles = (root) => {
    const o = [];
    const walk = (d) => {
      let es = [];
      try {
        es = fs.readdirSync(d, { withFileTypes: true });
      } catch {
        return;
      }
      for (const e of es) {
        const f = path.join(d, e.name);
        if (e.isDirectory()) {
          if (e.name !== 'node_modules' && e.name !== '.git') walk(f);
        } else o.push(f);
      }
    };
    walk(root);
    return o;
  };
  const keyIn = (files) => files.filter((f) => f !== dotenv && fs.statSync(f).size < 8e6 && fs.readFileSync(f).includes(KEY));
  let paid = null;

  // ---------- d2: the vertex provider ----------
  await guard(
    '3.60 (d2): the vertex provider sends the documented :predict request with the key in the x-goog-api-key header only; the key is in no file and no line; a 4xx is scrubbed and writes no ledger row',
    async () => {
      if (!hasModules) return [false, 'harness/asset-target.mjs or harness/asset-look.mjs is missing'];
      paid = await T1.makeTarget({ name: 'kiosk', by: 'art-a' }, { root: dir });
      const req = svc.seen[0];
      let body = null;
      try {
        body = JSON.parse(req.body);
      } catch {
        /* below */
      }
      const before = ledgerOf('kiosk')?.pictures?.length || 0;
      svc.state.mode = 'deny';
      const denied = await T1.makeTarget({ name: 'kiosk', by: 'art-a' }, { root: dir });
      svc.state.mode = 'ok';
      const after = ledgerOf('kiosk')?.pictures?.length || 0;
      const lines = [...(paid.lines || []), ...(denied.lines || []), d1Lines].join('\n');
      const leaks = keyIn([...allFiles(vaultDir), ...allFiles(path.join(dir, '.studio')), ...allFiles(path.join(dir, 'studio'))]);
      const want = `/v1/projects/${PROJECT}/locations/test-region/publishers/google/models/${MODEL}:predict`;
      const ok =
        paid.ok &&
        paid.pictures?.length === 2 &&
        svc.seen.length === 3 &&
        req.method === 'POST' &&
        req.url === want &&
        req.headers['x-goog-api-key'] === KEY &&
        !/key=/.test(req.url) &&
        !/authorization/i.test(Object.keys(req.headers).join(',')) &&
        Array.isArray(body?.instances) &&
        typeof body.instances[0]?.prompt === 'string' &&
        /3\.1 m/.test(body.instances[0].prompt) &&
        body.parameters?.sampleCount === 1 &&
        before === 5 &&
        after === 5 &&
        !denied.ok &&
        /400/.test(denied.lines.join(' ')) &&
        !lines.includes(KEY) &&
        !lines.includes(PROJECT) &&
        !leaks.length &&
        paid.design;
      return [
        ok,
        JSON.stringify({
          paid: paid && { ok: paid.ok, lines: paid.lines, design: paid.design },
          req: req && { url: req.url, h: Object.keys(req.headers) },
          body: body && { ...body, instances: body.instances?.map((i) => String(i.prompt).slice(0, 80)) },
          before,
          after,
          denied: denied.lines,
          leaks,
        }),
      ];
    },
  );

  // ---------- d3: maxPerDay ----------
  await guard(
    '3.60 (d3): over maxPerDay the target is refused before any request and says when the day ends; stand-in pictures are not counted',
    async () => {
      if (!hasModules) return [false, 'modules missing'];
      const n0 = svc.seen.length;
      setTarget({ provider: 'vertex', model: MODEL, location: 'test-region', views: ['front', 'side'], maxPerDay: 3 });
      const over = await T1.makeTarget({ name: 'kiosk', by: 'art-a' }, { root: dir });
      const n1 = svc.seen.length;
      const stand = await T1.makeTarget(
        { name: 'kiosk', provider: 'stand-in', views: ['front', 'side', 'three-quarter'], by: 'art-a' },
        { root: dir },
      );
      setTarget({ provider: 'vertex', model: MODEL, location: 'test-region', views: ['front', 'side'], maxPerDay: 4 });
      const fits = await T1.makeTarget({ name: 'kiosk', by: 'art-a' }, { root: dir });
      const ok =
        !over.ok &&
        n1 === n0 &&
        /day ends|UTC/i.test(over.lines.join(' ')) &&
        /3/.test(over.lines.join(' ')) &&
        stand.ok &&
        fits.ok &&
        svc.seen.length === n0 + 2;
      return [ok, JSON.stringify({ over: over.lines, stand: stand.lines, fits: fits.lines, n0, n1, n2: svc.seen.length })];
    },
  );

  // ---------- d4: approval ----------
  await guard(
    '3.60 (d4): referencesFor returns an approved target only: not while its concept design waits, yes once a person approves it; a stand-in target never',
    async () => {
      if (!hasModules || !paid?.design) return [false, 'no paid target design from d2'];
      const kept = path.join(T, 'hand.png');
      fs.writeFileSync(kept, pic({ x: 10, y: 10, w: 50, h: 50 }, RED));
      B.keepRefs(dir, 'kiosk', [kept]);
      const waiting = B.referencesFor(spec, dir);
      const look1 = LK.targetLines(dir, 'kiosk').join('\n');
      const ap = await art.approve(paid.design, 'dev-person');
      const after = B.referencesFor(spec, dir);
      const led = ledgerOf('kiosk');
      const paidFiles = paid.pictures.map((p) => path.join(vaultDir, 'refs', 'kiosk', p.file));
      // A stand-in row edited by hand to look approved is still never the target.
      const forged = { ...led, pictures: led.pictures.map((p) => (p.provider === 'stand-in' ? { ...p, approved: true } : p)) };
      fs.writeFileSync(path.join(vaultDir, 'refs', 'kiosk', 'target.json'), JSON.stringify(forged, null, 2));
      const forgedRefs = B.referencesFor(spec, dir);
      const standFiles = led.pictures.filter((p) => p.provider === 'stand-in').map((p) => path.join(vaultDir, 'refs', 'kiosk', p.file));
      const stands = led.pictures.filter((p) => p.provider === 'stand-in');
      const ok =
        waiting.length === 1 &&
        waiting[0].endsWith('hand.png') &&
        /waiting for approval/.test(look1) &&
        ap.ok &&
        paidFiles.every((f) => after.includes(f)) &&
        after.includes(waiting[0]) &&
        led.pictures.filter((p) => p.design === paid.design).every((p) => p.approved === true) &&
        stands.length >= 6 &&
        stands.every((p) => !p.design) &&
        !standFiles.some((f) => forgedRefs.includes(f));
      return [ok, JSON.stringify({ waiting, after, look1, ap: ap.message || ap.next, forgedRefs, stands: stands.length })];
    },
  );

  // ---------- d5: the numbers ----------
  await guard(
    '3.60 (d5): lookNumbers: a red box against a red reference is inside the limits, a blue one warns on palette, a tall one against a wide reference warns on aspect; a make with that reference still proposes, the warning in its review',
    async () => {
      if (!hasModules) return [false, 'modules missing'];
      const f = (n, data) => {
        const p = path.join(T, n);
        fs.writeFileSync(p, data);
        return p;
      };
      const redRef = f('red-ref.png', pic({ x: 60, y: 60, w: 120, h: 120 }, RED));
      const wideRef = f('wide-ref.png', pic({ x: 20, y: 100, w: 216, h: 60 }, RED));
      const redBox = f('red.preview-front.png', pic({ x: 70, y: 70, w: 110, h: 110 }, RED));
      const blueBox = f('blue.preview-front.png', pic({ x: 70, y: 70, w: 110, h: 110 }, BLUE));
      const tallBox = f('tall.preview-front.png', pic({ x: 100, y: 10, w: 50, h: 236 }, RED));
      const same = LK.lookNumbers([redBox], [redRef]);
      const blue = LK.lookNumbers([blueBox], [redRef]);
      const tall = LK.lookNumbers([tallBox], [wideRef]);
      const nums =
        same.warnings.length === 0 &&
        same.pairs.length === 1 &&
        blue.warnings.some((x) => /palette/i.test(x)) &&
        !blue.warnings.some((x) => /aspect|width/i.test(x)) &&
        tall.warnings.some((x) => /aspect|width/i.test(x)) &&
        !tall.warnings.some((x) => /palette/i.test(x));
      // A make whose previews are blue against a red reference: the gate passes, the round is proposed, the warning is in the review file.
      const glb = f('cube.glb', cubeGlb('stall'));
      const big = f(
        'blue512.png',
        (() => {
          const s = 512;
          const rgba = Buffer.alloc(s * s * 4);
          for (let i = 0; i < s * s; i++) {
            rgba[i * 4] = 30;
            rgba[i * 4 + 1] = 32;
            rgba[i * 4 + 2] = 36;
            rgba[i * 4 + 3] = 255;
          }
          for (let y = 120; y < 400; y++)
            for (let x = 150; x < 360; x++) {
              const i = (y * s + x) * 4;
              rgba[i] = BLUE[0];
              rgba[i + 1] = BLUE[1];
              rgba[i + 2] = BLUE[2];
            }
          return encodePng({ width: s, height: s, rgba });
        })(),
      );
      const norm = f(
        'normaliser.mjs',
        [
          "import fs from 'node:fs';",
          "const a = process.argv.slice(process.argv.indexOf('--') + 1); const o = a[a.indexOf('--out') + 1]; const s = o.replace(/\\.glb$/, '');",
          `fs.copyFileSync(${JSON.stringify(glb)}, o);`,
          `for (const v of ['front', '34', 'top']) fs.copyFileSync(${JSON.stringify(big)}, s + '.preview-' + v + '.png');`,
          "fs.writeFileSync(s + '.sanitize.json', '{}');",
        ].join('\n'),
      );
      const game = rj(path.join(dir, 'studio', 'game.json')) || {};
      w('studio/game.json', JSON.stringify({ ...game, assets: { paths: ['assets'] } }, null, 2));
      w(
        'studio/asset-review.json',
        JSON.stringify({ ...(rj(path.join(dir, 'studio', 'asset-review.json')) || {}), blender: `node ${norm}`, maxRounds: 5 }, null, 2),
      );
      w('studio/art/specs/stall.asset-spec.json', JSON.stringify(cubeSpec('stall'), null, 2));
      const made = node(`harness/assets.mjs make stall --from ${glb} --ref ${redRef} --licence "own work" --new "test" --by art-b --json`);
      const reqs = fs.existsSync(path.join(dir, '.studio/asset-reviews')) ? fs.readdirSync(path.join(dir, '.studio/asset-reviews')) : [];
      const md = reqs.find((x) => /stall.*\.md$/.test(x));
      const text = md ? fs.readFileSync(path.join(dir, '.studio/asset-reviews', md), 'utf8') : '';
      const ok = nums && made.status === 0 && /WARNING[^\n]*palette/i.test(text) && /palette distance/i.test(text);
      return [ok, JSON.stringify({ same, blue, tall, made: out(made).slice(-500), text: text.slice(-800) })];
    },
  );

  // ---------- d6: the judge ----------
  await guard(
    '3.60 (d6): the judge is off with no model (exit 0); with a fake ask two "off" file a changes round with the sentences; a malformed answer changes nothing; nothing is ever approved',
    async () => {
      if (!hasModules) return [false, 'modules missing'];
      const asked = [];
      const answer =
        (txt) =>
        async ({ prompt, model, images }) => {
          asked.push({ model, n: images.length + (prompt ? 1 : 0) });
          return { ok: true, text: txt };
        };
      const off = await LK.judgeLook('stall', { root: dir, ask: answer('{}') });
      setTarget({ provider: 'vertex', model: MODEL, location: 'test-region', judge: { models: ['made-up-judge'], tool: 'vertex' } });
      // The stall's target: a paid picture, approved by a person.
      const t = await T1.makeTarget({ name: 'stall', views: ['front'], by: 'art-b' }, { root: dir });
      const ta = t.design ? await art.approve(t.design, 'dev-person') : { ok: false };
      const designs = () => art.readDesigns();
      const stallDesign = () =>
        designs()
          .filter((d) => d.kind === 'asset' && d.title === 'stall' && d.status !== 'replaced')
          .pop();
      const statusBefore = stallDesign()?.status;
      const nextBefore = fs.readFileSync(path.join(dir, 'studio', 'NEXT.md'), 'utf8');
      const bad = await LK.judgeLook('stall', { root: dir, ask: answer('the silhouette looks fine to me') });
      const nextBad = fs.readFileSync(path.join(dir, 'studio', 'NEXT.md'), 'utf8');
      const shaped = JSON.stringify({
        silhouette: { verdict: 'off', why: 'The roof is flat where the target has a peak.' },
        palette: { verdict: 'off', why: 'The walls are blue where the target is brick red.' },
        proportions: { verdict: 'match', why: 'Width and height agree.' },
        materials: { verdict: 'match', why: 'Painted metal in both.' },
      });
      const good = await LK.judgeLook('stall', { root: dir, ask: answer(`\`\`\`json\n${shaped}\n\`\`\``) });
      const nextGood = fs.readFileSync(path.join(dir, 'studio', 'NEXT.md'), 'utf8');
      const d = stallDesign();
      const approvedNow = designs().filter((x) => x.status === 'approved' && x.decidedBy && !/dev-person/.test(x.decidedBy));
      const reqs = fs.readdirSync(path.join(dir, '.studio/asset-reviews'));
      const md = reqs.find((x) => /stall.*\.md$/.test(x));
      const text = md ? fs.readFileSync(path.join(dir, '.studio/asset-reviews', md), 'utf8') : '';
      const ok =
        off.code === 0 &&
        /off/i.test(off.lines.join(' ')) &&
        /target\.judge\.models/.test(off.lines.join(' ')) &&
        ta.ok &&
        bad.code === 0 &&
        /no answer/i.test(bad.lines.join(' ')) &&
        nextBad === nextBefore &&
        stallDesign()?.status === statusBefore &&
        good.code === 0 &&
        asked.length === 2 &&
        asked[0].n === 2 &&
        /roof is flat/.test(nextGood) &&
        /brick red/.test(nextGood) &&
        nextGood !== nextBefore &&
        d?.status === statusBefore &&
        statusBefore === 'proposed' &&
        !approvedNow.length &&
        /roof is flat/.test(text) &&
        /no answer/i.test(text);
      return [
        ok,
        JSON.stringify({
          off: off.lines,
          t: t.lines,
          ta: ta.message || ta.next,
          bad: bad.lines,
          good: good.lines,
          statusBefore,
          d: d && d.status,
          asked,
          text: text.slice(-600),
        }),
      ];
    },
  );

  // ---------- d7: the spend line ----------
  await guard('3.60 (d7): every paid picture writes one spend line (provider, model, count); a stand-in writes none', async () => {
    const lines = usage();
    const paidPics =
      (ledgerOf('kiosk')?.pictures || []).filter((p) => p.provider === 'vertex').length +
      (ledgerOf('stall')?.pictures || []).filter((p) => p.provider === 'vertex').length;
    const ok =
      hasModules &&
      paidPics === 5 &&
      lines.length === 5 &&
      lines.every((u) => u.service === 'vertex' && u.model === MODEL && u.kind === 'image');
    return [ok, JSON.stringify({ lines, paidPics })];
  });

  await new Promise((r) => svc.server.close(r));
  try {
    fs.rmSync(dotenv, { force: true });
  } catch {}
  for (const [k, v] of Object.entries(keep)) {
    if (v === undefined) delete process.env[k];
    else process.env[k] = v;
  }
  try {
    fs.rmSync(T, { recursive: true, force: true });
  } catch {}
}
