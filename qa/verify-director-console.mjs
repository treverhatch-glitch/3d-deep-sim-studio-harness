#!/usr/bin/env node
/**
 * qa/verify-director-console.mjs — `npm run console` in a studio copied to a temp folder: the real server process, over HTTP,
 * with real questions, designs, held work, takes and records. Approve, Request change and Reject are pressed, and what they did
 * is read back from the studio's own files. --shots <folder>: the page in a browser too, a picture of each view (needs Chromium).
 */
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { spawn, spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { cleanEnv } from '../harness/helpers.mjs';
import { createConsole } from '../harness/director-console/server.mjs';
import { runAction } from '../harness/director-console/actions.mjs';
import { consoleState, FileList } from '../harness/director-console/data.mjs';
import { decodePng, encodePng } from '../harness/png.mjs';

const HERE = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const T = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), 'verify-console-')));
const S = path.join(T, 'studio');
let passed = 0;
let total = 0;
const ok = (name, good, seen = '') => {
  total += 1;
  if (good) passed += 1;
  console.log(good ? `PASS ${name}` : `FAIL ${name} -> ${(typeof seen === 'string' ? seen : JSON.stringify(seen)).slice(-1000)}`);
};
const env = {
  ...Object.fromEntries(Object.entries(cleanEnv()).filter(([k]) => !/^(STUDIO_|AGENT_|CLAUDE)/.test(k))),
  STUDIO_MACHINE_SCAN: 'off',
  AGENT_EVENTS_FILE: path.join(S, '.studio', 'events.jsonl'),
};
const run = (args, more = {}) => {
  const r = spawnSync(process.execPath, args, { cwd: S, encoding: 'utf8', windowsHide: true, timeout: 120000, env: { ...env, ...more } });
  return { code: r.status, text: `${r.stdout || ''}${r.stderr || ''}` };
};
const write = (rel, body) => {
  const f = path.join(S, rel);
  fs.mkdirSync(path.dirname(f), { recursive: true });
  fs.writeFileSync(f, Buffer.isBuffer(body) || typeof body === 'string' ? body : JSON.stringify(body, null, 2));
};
const json = (rel) => JSON.parse(fs.readFileSync(path.join(S, rel), 'utf8'));
const png = (r, g, b) =>
  encodePng({
    width: 64,
    height: 36,
    rgba: new Uint8Array(64 * 36 * 4).map((_, i) => [r, g, b, 255][i % 4] - (i % 4 < 3 && (i >> 7) % 2 ? 12 : 0)),
  });

/** One request as raw as another program could make it. */
function call(port, { method = 'GET', url = '/api/state', headers = {}, body = null }) {
  return new Promise((resolve, reject) => {
    const req = http.request({ host: '127.0.0.1', port, method, path: url, headers }, (res) => {
      const parts = [];
      res.on('data', (d) => parts.push(d));
      res.on('end', () => {
        const raw = Buffer.concat(parts);
        let j = null;
        try {
          j = JSON.parse(raw.toString('utf8'));
        } catch {
          /* not JSON */
        }
        resolve({ status: res.statusCode, headers: res.headers, raw, json: j });
      });
    });
    req.on('error', reject);
    req.end(body);
  });
}

async function door() {
  const did = [];
  const slow = async (want) => {
    did.push(`${want.verb}>`);
    await new Promise((r) => setTimeout(r, 30));
    did.push(`<${want.verb}`);
    return { ok: true, message: 'x' };
  };
  const { server, token } = createConsole({ root: T, by: 'Hatch', deps: { state: async () => ({ secret: 'the board' }), act: slow } });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  const { port } = server.address();
  const key = { 'x-console-key': token };
  const post = { method: 'POST', url: '/api/act', body: '{"key":"a","verb":"v"}' };
  const js = { 'content-type': 'application/json' };
  const cases = [
    ['no key', {}, 401],
    ['a wrong key', { headers: { 'x-console-key': 'A'.repeat(token.length) } }, 401],
    ['another name for this machine (a rebound address)', { headers: { ...key, host: `evil.example:${port}` } }, 403],
    ['a page of another site', { headers: { ...key, origin: 'https://evil.example' } }, 403],
    ["another program's page on this machine", { headers: { ...key, origin: 'http://localhost:1' } }, 403],
    ['a decision with no key', { ...post, headers: js }, 401],
    ['a form post', { ...post, headers: { ...key, 'content-type': 'text/plain' } }, 415],
    ['half a JSON', { ...post, headers: { ...key, ...js }, body: '{' }, 400],
    ['a file nobody showed', { url: '/api/file/..%2f..%2fetc%2fpasswd', headers: key }, 404],
    ['a path of the server', { url: '/../server.mjs', headers: key }, 404],
  ];
  for (const [name, q, status] of cases) {
    const r = await call(port, q);
    ok(`${name} gets ${status} and nothing else`, r.status === status && !r.raw.includes('the board') && !did.length, [
      r.status,
      r.raw.toString().slice(0, 200),
    ]);
  }
  const odd = await call(port, { url: '//[', headers: { origin: 'https://evil.example' } }).catch((e) => ({ status: e.code }));
  ok(
    'an address that is none is answered, and the console lives on',
    odd.status === 400 && (await call(port, { headers: key })).status === 200,
    odd.status,
  );
  const good = await call(port, { headers: key });
  ok(
    "the page's own request gets the state",
    good.status === 200 && good.json.secret === 'the board' && good.json.by === 'Hatch',
    good.json,
  );
  const page = await call(port, { url: '/' });
  ok(
    'the page needs no key, holds none, and may load nothing from elsewhere',
    page.status === 200 &&
      !page.raw.includes(token) &&
      /default-src 'none'/.test(page.headers['content-security-policy']) &&
      !/https?:\/\//.test(page.raw.toString()),
  );
  await Promise.all(
    ['one', 'two'].map((v) => call(port, { ...post, headers: { ...key, ...js }, body: JSON.stringify({ key: 'a', verb: v }) })),
  );
  ok('two decisions at once are done one after the other', /^(one>,<one,two>,<two|two>,<two,one>,<one)$/.test(did.join()), did);
  const long = await call(port, { ...post, headers: { ...key, ...js }, body: JSON.stringify({ key: 'x'.repeat(70000) }) }).catch((e) => ({
    status: e.code,
  }));
  ok('a body without end is cut off', long.status === 400 || long.status === 'ECONNRESET' || long.status === 'EPIPE', long.status);
  await new Promise((r) => server.close(r));
}

async function buttons() {
  const said = [];
  const deps = {
    run: (file, args) => {
      said.push([file, ...args].join(' '));
      return { ok: true, message: 'ok' };
    },
    tuning: {
      openBox: () => 'box',
      tune: (_b, set) => ({
        knobs: [{ id: 'camera.fov', value: set?.['camera.fov'] ?? 50, default: 60 }],
        refused: set?.['camera.fov'] > 100 ? ['too wide'] : [],
      }),
      keep: (o) => ({ branch: 'tune/1', notes: [], diff: '+ 50', o }),
    },
  };
  const press = (key, verb, more = {}) => runAction({ key, verb, ...more }, { by: 'Hatch', root: T, deps });
  await press('held:T-1', 'approve');
  await press('held:T-1', 'reject', { note: 'not now' });
  await press('forced:T-2', 'change', { note: 'the test' });
  ok(
    "held and forced work go through the board's own commands, with the person's name and words",
    said.join('|') ===
      'task.mjs unhold T-1 --by Hatch|task.mjs drop T-1 --by Hatch --why not now|task.mjs pending T-2 --reopen --by Hatch --note the test',
    said,
  );
  ok(
    'a no without a why, where the board needs one, is asked for',
    !(await press('held:T-1', 'reject')).ok && !(await press('forced:T-2', 'change')).ok,
  );
  for (const [key, verb] of [
    ['nothing:1', 'approve'],
    ['held:../x', 'approve'],
    ['held:T-1', 'explode'],
    ['__proto__:x', 'approve'],
    ['constructor:x', 'approve'],
  ]) {
    ok(`"${key}" with "${verb}" does nothing`, !(await press(key, verb)).ok && said.length === 3);
  }
  ok(
    'what is no action is refused',
    !(await runAction(null, { by: 'Hatch', root: T })).ok && !(await runAction({ key: 1, verb: 2 }, { by: 'Hatch', root: T })).ok,
  );
  ok(
    'a slider moves its knob, and a refusal is said',
    (await press('tune:camera.fov', 'set', { value: 42 })).knob.value === 42 &&
      (await press('tune:camera.fov', 'set', { value: 200 })).message === 'too wide',
  );
  ok('Keep gives the diff to read', (await press('tune:game', 'keep')).diff === '+ 50');
}

async function sources() {
  const files = new FileList(T);
  fs.writeFileSync(path.join(T, 'in.png'), png(1, 2, 3));
  const outside = path.join(os.tmpdir(), `console-outside-${process.pid}.png`);
  fs.writeFileSync(outside, png(1, 2, 3));
  fs.writeFileSync(path.join(T, 'key.env'), 'x');
  ok(
    'only pictures and sounds inside the studio get an address',
    /^[0-9a-f]{32}$/.test(files.add('in.png')) &&
      files.add(outside) === null &&
      files.add('../x.png') === null &&
      files.add('key.env') === null &&
      files.add(null) === null &&
      files.byId.size === 1,
  );
  fs.rmSync(outside);
  const parts = {
    waiting: [
      async () => {
        throw new Error('the board is broken');
      },
      [],
    ],
    designs: [async () => [], []],
    held: [async () => [], []],
    forced: [async () => [], []],
  };
  const s = await consoleState({ root: T, files, parts });
  ok(
    'a source that cannot be read is said on the page',
    s.trouble.join() === 'waiting: the board is broken' && s.decide.length === 0,
    s.trouble,
  );
}

function studio() {
  const skip = /(^|[\\/])(node_modules|\.git|\.studio|obj|bin|Library|dist)([\\/]|$)|^qa[\\/](selftest|verify-)/;
  for (const d of [
    'harness',
    'scripts',
    'studio',
    'docs',
    'engine/_unity',
    'qa',
    'package.json',
    'tools',
    '.claude',
    'AGENTS.md',
    '.gitignore',
  ]) {
    fs.cpSync(path.join(HERE, d), path.join(S, d), { recursive: true, filter: (f) => !skip.test(path.relative(HERE, f)) });
  }
  fs.rmSync(path.join(S, 'studio', 'game.json'), { force: true });
  const made = run(['scripts/new-game.mjs', 'moth-run', '--engine', 'unity']);
  ok('a studio with a Unity game', made.code === 0, made.text);
  for (const [name, kind] of [
    ['crate', 'mesh'],
    ['coin', 'sprite'],
    ['ping', 'sound'],
  ])
    run(['harness/assets.mjs', 'generate', name, '--kind', kind, '--prompt', `a ${name}`, '--by', 'art-1']);
  run(['harness/task.mjs', 'add', 'The moth dies in the light', '--role', 'builder', '--lane', 'engine/moth-run/Assets/Sim']);
  const stuck = /\b(T-\d+)\b[^\n]*moth dies/.exec(fs.readFileSync(path.join(S, 'studio', 'NEXT.md'), 'utf8'))?.[1];
  run(['harness/task.mjs', 'park', stuck, '--by', 'Hatch', '--why', 'should it lose a wing first?']);
  run(['harness/task.mjs', 'add', 'Lamps flicker before they go out', '--role', 'builder', '--lane', 'engine/moth-run/Assets/Game']);
  const task = /\b(T-\d+)\b[^\n]*Lamps flicker/.exec(fs.readFileSync(path.join(S, 'studio', 'NEXT.md'), 'utf8'))?.[1];
  const held = run(['harness/task.mjs', 'hold', task, '--by', 'Hatch', '--why', 'look at the flicker first']);
  ok('a task is held for the test', held.code === 0, held.text);
  extra();
  return task;
}

/** Takes, a tour, a record and spend, written as their own code writes them. */
function extra() {
  const now = Date.now();
  const home = path.join(S, '.studio', 'takes', 'TK-1');
  const says = ['Dash on Space, costs 40 light', 'Dash leaves a trail and shakes the camera'];
  write('.studio/takes/TK-1/take.json', {
    schema: 1,
    id: 'TK-1',
    prompt: 'The moth can dash through a gap',
    by: 'Hatch',
    at: new Date(now - 3e6).toISOString(),
    seed: 1337,
    root: S,
    home,
    repo: path.join(S, 'engine', 'moth-run'),
    target: 'main',
    status: 'ready',
    takes: ['a', 'b', 'c'].map((key, i) => ({
      key,
      branch: `take/tk-1/${key}`,
      dir: path.join(home, key),
      direction: ['the plainest version', 'the version a player would remember', 'the most choice'][i],
      status: i < 2 ? 'made' : 'empty',
      says: says[i] || '',
      why: i < 2 ? '' : 'the session changed nothing',
      changed: i < 2 ? { files: 3 + i, added: 41 * (i + 1), removed: 4 } : null,
      gates: i < 2 ? { ok: i === 0, why: i ? ['playtest: seed 3: the start-to-win policy ended lost at tick 412'] : [] } : null,
      costUsd: 0.4 + i,
      tokens: 1000,
      shots: i < 2 ? ['hero-closeup-day.png', 'wide-night.png'] : [],
    })),
  });
  for (const [k, c] of [
    ['a', [60, 80, 140]],
    ['b', [150, 90, 50]],
  ])
    for (const n of ['hero-closeup-day', 'wide-night']) write(`.studio/takes/TK-1/shots/${k}/${n}.png`, png(...c));
  write('.studio/gates/unity-visual-capture.json', {
    at: new Date(now).toISOString(),
    commit: 'abcdef1234',
    ok: true,
    outDir: '.studio/tour',
    presets: [{ preset: 'hero-closeup-day' }],
  });
  write('.studio/tour/hero-closeup-day.png', png(90, 130, 90));
  write('studio/look/golden/hero-closeup-day.png', png(90, 90, 130));
  const game = json('studio/game.json');
  write('studio/game.json', { ...game, visual: { ...game.visual, goldenDir: 'studio/look/golden' } });
  write('.studio/records/asset/change.json', {
    schema: 1,
    domain: 'asset',
    key: 'change',
    verdict: 'fail',
    at: new Date(now).toISOString(),
    stages: [
      { id: 'intake', status: 'pass', why: '' },
      { id: 'gate', status: 'fail', why: 'licence assets/x.png: no row' },
    ],
  });
  const end = (model, costUsd, tokensIn, tokensOut) =>
    JSON.stringify({
      ts: new Date(now).toISOString(),
      type: 'agent.session.end',
      agent: 'builder-1',
      model,
      tokensIn,
      tokensOut,
      task: 'T-1',
      msg: 'ended',
      meta: { role: 'builder', tool: 'claude', costUsd, cacheRead: 90000 },
    });
  fs.appendFileSync(env.AGENT_EVENTS_FILE, `${end('claude-opus-5-6', 1.5, 20000, 3000)}\n${end('claude-sonnet-5-6', 0.25, 9000, 1200)}\n`);
}

function start(more = [], extraEnv = {}) {
  const child = spawn(process.execPath, ['harness/director-console/server.mjs', '--port', '0', ...more], {
    cwd: S,
    env: { ...env, ...extraEnv },
    windowsHide: true,
  });
  let text = '';
  return new Promise((resolve) => {
    const see = (d) => {
      text += d;
      const m = /http:\/\/127\.0\.0\.1:(\d+)\/#(\S+)/.exec(text);
      if (m) resolve({ child, port: Number(m[1]), token: m[2], text });
    };
    child.stdout.on('data', see);
    child.stderr.on('data', see);
    child.on('exit', (code) => resolve({ child, code, text }));
  });
}

/** A game open for tuning: the stand-in bridge, with knobs of two kinds. */
function openGame() {
  const box = path.join(S, '.studio', 'tuning', 'box');
  const knob = (id, label, value, min, max, step, atStart = false) => ({ id, label, value, min, max, step, default: value, atStart });
  write('scene.json', {
    mode: 'blue',
    caps: ['ping', 'tune', 'quit'],
    knobs: [
      knob('sim.SpawnCost', 'Spawn cost', 400, 0, 5000, 10),
      knob('sim.StartCredits', 'Start credits', 1000, 0, 100000, 50, true),
      knob('camera.fov', 'Camera angle', 60, 10, 100, 1),
      knob('light.kelvin', 'Sun warmth', 6500, 1500, 12000, 100),
    ],
  });
  write('.studio/tuning/session.json', { box, job: '', caps: ['tune'] });
  return spawn(
    process.execPath,
    [path.join(S, 'qa', 'fixtures', 'playthrough-bridge.mjs'), '--box', box, '--scene', path.join(S, 'scene.json')],
    { stdio: 'ignore', windowsHide: true },
  );
}

async function theRealOne(task) {
  const agent = await start(['--by', 'Hatch'], { STUDIO_ROLE: 'builder' });
  ok("an agent's session cannot open it", agent.code === 1 && /a person decides this/.test(agent.text), agent.text);
  const bot = await start(['--by', 'claude-a']);
  ok("nor can an agent's name", bot.code === 1 && /agent's name/.test(bot.text), bot.text);
  const game = openGame();
  const c = await start(['--by', 'Hatch']);
  if (!c.port) {
    ok('the console starts', false, c.text);
    return;
  }
  const headers = { 'x-console-key': c.token, 'content-type': 'application/json' };
  const state = async () => (await call(c.port, { headers })).json;
  const press = async (key, verb, more = {}) =>
    (await call(c.port, { method: 'POST', url: '/api/act', headers, body: JSON.stringify({ key, verb, ...more }) })).json;
  try {
    const s = await state();
    const of = (title) => s.decide.find((d) => d.title.includes(title));
    ok(
      'every kind of decision that waits is on the page',
      Boolean(of('crate') && of('coin') && of('ping') && of('moth dies') && of('flicker')) && !s.trouble.length,
      [s.decide?.map((d) => d.title), s.trouble],
    );
    const pic = await call(c.port, { url: `/api/file/${of('crate')?.image}`, headers });
    ok(
      'an asset comes with its picture, a sound with itself',
      pic.status === 200 &&
        pic.headers['content-type'] === 'image/png' &&
        pic.raw.length > 200 &&
        (await call(c.port, { url: `/api/file/${of('ping')?.sound}`, headers })).headers['content-type'] === 'audio/wav',
    );
    ok(
      "takes, builds, records, landings, look and cost come from the studio's records",
      s.takes[0].takes[1].shots.length === 2 &&
        s.floor.records.some((r) => r.domain === 'asset' && r.verdict === 'fail') &&
        s.look.shots[0].before &&
        s.look.shots[0].after &&
        s.look.shots[0].before !== s.look.shots[0].after &&
        s.cost.today
          .map((r) => `${r.name} ${r.usd}`)
          .sort()
          .join() === 'claude-opus-5-6 1.5,claude-sonnet-5-6 0.25',
      [s.floor, s.look, s.cost],
    );
    if (process.argv.includes('--shots')) await inABrowser(c);
    const design = (t) =>
      json('studio/art/designs.json')
        .designs.filter((d) => d.title === t)
        .pop();
    await press(of('crate').key, 'approve');
    ok(
      "Approve: the asset is approved, in its place, and in the ledger under the person's name",
      design('crate').status === 'approved' &&
        design('crate').decidedBy === 'Hatch' &&
        json('studio/assets/manifest.json').assets.some((a) => a.file === design('crate').file && !a.pending),
      design('crate'),
    );
    const bare = await press(of('coin').key, 'change');
    const change = await press(of('coin').key, 'change', { note: 'make it rounder' });
    ok(
      'Request change: the words go to the art department as a task',
      !bare.ok &&
        change.ok &&
        design('coin').status === 'changes' &&
        design('coin').feedback.at(-1).text === 'make it rounder' &&
        /make it rounder/.test(fs.readFileSync(path.join(S, 'studio', 'NEXT.md'), 'utf8')),
      change,
    );
    const before = fs.readFileSync(path.join(S, 'studio', 'NEXT.md'), 'utf8');
    const rejected = await press(of('ping').key, 'reject', { note: 'no beeps in this game' });
    ok(
      'Reject: it is off the table, with no new round of it',
      rejected.ok && design('ping').status === 'rejected' && fs.readFileSync(path.join(S, 'studio', 'NEXT.md'), 'utf8') === before,
      rejected,
    );
    ok(
      'a second press on the same card changes nothing',
      !(await press(of('ping').key, 'approve')).ok && design('ping').status === 'rejected',
    );
    const stuck = of('moth dies');
    const a = await press(stuck.key, 'change', { note: 'it loses a wing' });
    ok(
      "stuck work goes on, with the person's words for the next agent",
      a.ok &&
        !json('studio/task-holds.json').tasks?.[stuck.key.slice(7)]?.parked &&
        /it loses a wing/.test(fs.readFileSync(path.join(S, 'studio', 'handoffs', `${stuck.key.slice(7)}.md`), 'utf8')),
      a,
    );
    const go = await press(`held:${task}`, 'approve');
    ok('held work is let go', go.ok && !json('studio/task-holds.json').tasks?.[task]?.held, go);
    ok(
      'and all of it is off the page',
      !(await state()).decide.some((d) => /crate|coin|ping|moth dies|flicker/.test(d.title)),
      (await state()).decide,
    );
    const moved = await press('tune:camera.fov', 'set', { value: 42 });
    ok(
      'a slider reaches the running game',
      moved.ok && moved.knob.value === 42 && (await state()).tuning.knobs.find((k) => k.id === 'camera.fov').value === 42,
      moved,
    );
  } finally {
    c.child.kill();
    game.kill();
  }
}

/** A game that is not built says so, and one that hangs holds nobody else up. */
async function whenTheGameFails() {
  const session = path.join(S, '.studio', 'tuning', 'session.json');
  const play = fs.existsSync(path.join(S, 'studio', 'playthrough.json')) ? json('studio/playthrough.json') : null;
  ok('a new Unity game says how it starts', play?.project === 'engine/moth-run' && /\{box\}/.test(play.launch), play);
  fs.rmSync(session, { force: true });
  const c = await start(['--by', 'Hatch']);
  if (!c.port) {
    ok('the console starts again', false, c.text);
    return;
  }
  const headers = { 'x-console-key': c.token, 'content-type': 'application/json' };
  try {
    const open = await call(c.port, { method: 'POST', url: '/api/act', headers, body: JSON.stringify({ key: 'tune:game', verb: 'open' }) });
    ok(
      '"Open the game" says why nothing opened',
      open.status === 409 && /Game\.exe, which is not there/.test(open.json?.message),
      open.json,
    );
    write('.studio/tuning/session.json', { box: path.join(S, '.studio', 'tuning', 'hung'), job: '', caps: ['tune'] });
    const done = [];
    const slow = call(c.port, { headers }).then((r) => {
      done.push('state');
      return r;
    });
    await new Promise((r) => setTimeout(r, 1500));
    const asked = Date.now();
    await call(c.port, { url: '/' });
    done.push('page');
    const took = Date.now() - asked;
    const state = (await slow).json;
    ok(
      'while the console waits on a hung game, another request is answered',
      done.join() === 'page,state' && took < 1000 && /no answer to tune/.test(state.tuning.why),
      [done, took, state.tuning],
    );
  } finally {
    c.child.kill();
    fs.rmSync(session, { force: true });
  }
}

/** The slider's left is the approved picture (blue) and its right the new one (green). */
async function halves(page) {
  const shot = decodePng(await page.locator('.wipe').first().screenshot());
  const at = (x) => {
    const i = (Math.round(shot.height / 2) * shot.width + Math.round(shot.width * x)) * 4;
    return [...shot.rgba.slice(i, i + 3)];
  };
  const [left, right] = [at(0.25), at(0.75)];
  ok('in a browser: before is on the left of the slider and after on its right', left[2] > left[1] && right[1] > right[2], [left, right]);
}

/** Every view in a real browser: nothing on the page may fail, and what it shows is kept to be looked at. */
async function inABrowser(c) {
  const out = path.resolve(process.argv[process.argv.indexOf('--shots') + 1]);
  fs.mkdirSync(out, { recursive: true });
  const { chromium } = await import('playwright');
  const browser = await chromium.launch(process.env.CHROMIUM_PATH ? { executablePath: process.env.CHROMIUM_PATH } : {});
  const page = await browser.newPage({ viewport: { width: 1280, height: 860 } });
  const bad = [];
  page.on('console', (m) => {
    if (m.type() === 'error') bad.push(m.text());
  });
  page.on('pageerror', (e) => bad.push(e.message));
  await page.goto(`http://127.0.0.1:${c.port}/#${c.token}`);
  for (const name of ['Decide', 'Takes', 'Floor', 'Look', 'Tune', 'Cost']) {
    await page.locator('nav button', { hasText: name }).click();
    await page.waitForTimeout(300);
    await page.screenshot({ path: path.join(out, `${name.toLowerCase()}.png`), fullPage: true });
    if (name === 'Look') await halves(page);
  }
  await page.setViewportSize({ width: 390, height: 800 });
  await page.locator('nav button', { hasText: 'Decide' }).click();
  const wide = await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
  await page.screenshot({ path: path.join(out, 'decide-narrow.png') });
  ok(
    'in a browser: every view draws with no error, and a narrow window does not scroll sideways',
    !bad.length && wide <= 0 && !page.url().includes(c.token),
    [bad, wide, page.url()],
  );
  await browser.close();
}

try {
  await door();
  await buttons();
  await sources();
  await theRealOne(studio());
  await whenTheGameFails();
} catch (e) {
  ok('the suite ran to its end', false, e.stack);
}
fs.rmSync(T, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
console.log(`DIRECTOR-CONSOLE verify summary: ${passed}/${total} ${passed === total ? 'PASS' : 'FAIL'}`);
process.exit(passed === total ? 0 : 1);
