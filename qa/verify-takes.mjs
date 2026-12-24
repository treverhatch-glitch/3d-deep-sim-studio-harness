#!/usr/bin/env node
/**
 * qa/verify-takes.mjs — harness/takes.mjs in a studio of a temp folder whose game is a copy of the Unity template in a git
 * repository of its own. git, the worktrees, the board of sets and .NET (when it is installed) are real. The three sessions
 * and the player that takes the pictures are stand-ins, so this proves the bench and not what a model makes.
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn, spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { ledgerProject } from './fixtures/kits/ledger.mjs';

const HERE = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const T = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), 'verify-takes-')));
const REPO = path.join(T, 'engine', 'moth');
process.env.AGENT_EVENTS_FILE = path.join(T, '.studio', 'events.jsonl');
for (const k of ['STUDIO_ROLE', 'STUDIO_LOCK_OWNER']) delete process.env[k];
const { cleanEnv, onPath } = await import('../harness/helpers.mjs');
const { allSets, DIRECTIONS, dropTakes, landPicked, pickTake, readSet, setText, startTakes } = await import('../harness/takes.mjs');
const { promptFor, runTakes } = await import('../harness/takes-run.mjs');
const { playerKey } = await import('../harness/engines/unity/dev-player.mjs');
const { runUnityCapture } = await import('../harness/engines/unity/capture.mjs');
const TUNING = (await import('../harness/engines/editor.mjs')).editorOf('unity').rules.tuning;
const { pidAlive, spawnedIdentity } = await import('../harness/proc-identity.mjs');
const { writeJson } = await import('../harness/fsafe.mjs');

const DOTNET = Boolean(onPath(process.env.STUDIO_DOTNET || 'dotnet'));
let passed = 0;
let total = 0;
const ok = (name, good, seen = '') => {
  total += 1;
  if (good) passed += 1;
  console.log(good ? `PASS ${name}` : `FAIL ${name} -> ${(typeof seen === 'string' ? seen : JSON.stringify(seen)).slice(-900)}`);
};
const git = (...a) => {
  const r = spawnSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@example.invalid', '-c', 'commit.gpgsign=false', ...a], {
    cwd: REPO,
    encoding: 'utf8',
    windowsHide: true,
    env: cleanEnv(),
  });
  if (r.status !== 0) throw new Error(`git ${a[0]}: ${r.stderr}`);
  return r.stdout.trim();
};
const save = (set) => writeJson(path.join(set.home, 'take.json'), set);
const launched = [];
const deps = {
  refusal: () => '',
  launch: (args) => {
    launched.push(args);
    return 0;
  },
};
const start = (o) => startTakes({ prompt: 'the moth can dash', by: 'Hatch', ...o }, { root: T, env: {}, deps });
const branches = () => git('branch', '--format=%(refname:short)').split('\n').sort();

function studio() {
  ledgerProject(REPO);
  fs.writeFileSync(path.join(REPO, '.gitignore'), 'obj/\nbin/\nLibrary/\n');
  git('init', '-q', '-b', 'main');
  git('add', '-A');
  git('commit', '-q', '-m', 'the game');
  writeJson(path.join(T, 'studio', 'game.json'), { game: 'moth', engines: { unity: { folder: 'engine/moth' } } });
}

function refusals() {
  for (const [name, o, says] of [
    ['no wish', { prompt: ' ' }, /say what should change/],
    ['nobody', { by: '' }, /--by/],
    ['one take', { count: 1 }, /from 2 to 5/],
    ['six takes', { count: '6' }, /from 2 to 5/],
    ['a seed that is none', { seed: 'x' }, /--seed/],
  ]) {
    const r = start(o);
    ok(`${name} is refused`, !r.ok && says.test(r.why), r);
  }
  const stop = startTakes({ prompt: 'x', by: 'H' }, { root: T, env: {}, deps: { ...deps, refusal: () => 'the daily token cap is spent' } });
  ok('a spent budget starts nothing', !stop.ok && /token cap is spent/.test(stop.why) && branches().join() === 'main', stop);
}

/** a changes the rules, b the look and leaves it uncommitted, c nothing. */
const session = async (set, v) => {
  seen.push(promptFor(set, v));
  running += 1;
  most = Math.max(most, running);
  await new Promise((r) => setTimeout(r, 60));
  running -= 1;
  if (v.key === 'a') fs.writeFileSync(path.join(v.dir, TUNING), '{ "sim.SpawnCost": 200 }\n');
  if (v.key === 'b')
    fs.writeFileSync(path.join(v.dir, 'Assets', 'Game', 'Dash.cs'), 'namespace Studio.Game { public static class Dash { } }\n');
  return { code: v.key === 'c' ? 3 : 0, usage: { tokensIn: 1000, tokensOut: 200, costUsd: v.key === 'a' ? 0.25 : null } };
};
const seen = [];
let running = 0;
let most = 0;
const shots = [];
const shoot = async (set, v) => {
  shots.push([v.key, set.seed, set.shotList]);
  const dir = path.join(set.home, 'shots', v.key);
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, 'hero-closeup-day.png'), v.key);
  return { ok: true, dir };
};

async function aSet() {
  const r = start({ directions: ['a dash that costs credits'] });
  ok(
    'three takes start: their own branch and folder, off one commit',
    r.ok &&
      r.set.takes.length === 3 &&
      branches().filter((b) => b.startsWith('take/tk-1/')).length === 3 &&
      launched.at(-1).join() === '--run,TK-1',
    r,
  );
  ok(
    "no two go the same way, and the person's own direction is first",
    new Set(r.set.takes.map((v) => v.direction)).size === 3 &&
      r.set.takes[0].direction === 'a dash that costs credits' &&
      r.set.takes[1].direction === DIRECTIONS[0],
  );
  ok(
    'it cannot be picked while the sessions work',
    /only takes that are ready/.test(pickTake('TK-1', 'a', { by: 'Hatch', root: T, env: {}, deps }).why),
  );
  const main = git('rev-parse', 'main');
  await runTakes(r.set, { save, deps: { session, shoot, ...(DOTNET ? {} : { gates: async () => ({ ok: true, why: [] }) }) } });
  const set = readSet(T, 'TK-1');
  const [a, b, c] = set.takes;
  ok(
    'the sessions ran at the same time, each told its own direction and the wish',
    most === 3 &&
      seen.every((p) => p.includes('the moth can dash')) &&
      new Set(seen.map((p) => /Your direction: (.*)/.exec(p)[1])).size === 3,
    seen[0],
  );
  ok(
    'what a session left uncommitted is kept',
    b.status === 'made' && b.changed.files === 2 && git('show', '--stat', '--format=', `${b.branch}`).includes('Dash.cs.meta'),
    b,
  );
  ok(
    'a session that changed nothing is an empty take, with why',
    c.status === 'empty' && /exit 3/.test(c.why) && set.status === 'ready',
    c,
  );
  ok(
    'every take is shown with one seed and one shot list',
    shots.length === 2 && shots.every((s) => s[1] === 1337 && s[2] === shots[0][2]),
    shots,
  );
  if (DOTNET) {
    ok(
      'the rules were played for each: the take that changed a price has its games recorded again',
      a.gates.ok &&
        b.gates.ok &&
        git('diff', '--name-only', 'main', a.branch).split('\n').includes('golden.json') &&
        !git('diff', '--name-only', 'main', b.branch).split('\n').includes('golden.json'),
      [a.gates, b.gates],
    );
    ok(
      'a take that changed the rules says which recorded games it changed, and one that did not says nothing',
      a.rulesChanged.length >= 1 &&
        a.rulesChanged.every((x) => /^golden\.json seed \d+: /.test(x)) &&
        !b.rulesChanged.length &&
        /recorded games CHANGED/.test(setText(set)),
      a.rulesChanged,
    );
  } else console.log('NOTE no .NET SDK here: the rules were not played for the takes');
  const spent = fs
    .readFileSync(process.env.AGENT_EVENTS_FILE, 'utf8')
    .trim()
    .split('\n')
    .map((l) => JSON.parse(l))
    .filter((e) => e.type === 'agent.session.end');
  ok(
    "what each cost is in the studio's own record",
    spent.length === 3 && spent.every((e) => e.meta.take === 'TK-1') && spent.some((e) => e.meta.costUsd === 0.25),
    spent,
  );
  ok('main did not move', git('rev-parse', 'main') === main && git('status', '--porcelain') === '');
  ok(
    'the list says it in words',
    /TK-1 \(ready\)/.test(setText(set)) && /\$0\.25/.test(setText(set)) && /1 pictures/.test(setText(set)),
    setText(set),
  );
}

function picking() {
  const pick = (key, by, env = {}) => pickTake('TK-1', key, { by, root: T, env, deps });
  ok(
    'an agent cannot pick',
    /agent's name/.test(pick('a', 'producer-1').why) &&
      /launched/.test(pick('a', 'Hatch', { STUDIO_ROLE: 'builder' }).why) &&
      /--by/.test(pick('a', '').why),
  );
  ok('an empty take cannot win', /nothing in it/.test(pick('c', 'Hatch').why));
  ok('nothing was cleaned by a refused pick', branches().length === 4);
  const r = pick('a', 'Hatch');
  ok(
    'one word picks: the winner goes to land, and nothing is cleaned before it has landed',
    r.ok && launched.at(-1).join() === '--land,TK-1' && branches().length === 4 && git('worktree', 'list').split('\n').length === 4,
    [r, branches()],
  );
  const set = readSet(T, 'TK-1');
  ok(
    "the losers' last commits are still named",
    /^[0-9a-f]{40}$/.test(set.takes[1].commit) && set.pickedBy === 'Hatch' && set.status === 'landing',
  );
  ok('it cannot be picked twice', !pick('b', 'Hatch').ok);
}

/** Work that was cut off, by a crash or a reboot, leaves nothing that a person cannot get out of. */
function cutOff() {
  const gone = spawnSync(process.execPath, ['-e', ''], { windowsHide: true }).pid;
  const landing = readSet(T, 'TK-1');
  save({ ...landing, pid: gone, identity: { start: 1000 } });
  ok(
    'a land that was cut off is red, and says how to go on',
    readSet(T, 'TK-1').status === 'red' && /pick the same take again/.test(readSet(T, 'TK-1').landWhy),
  );
  ok(
    'after a red land another take can be picked: it is still there',
    pickTake('TK-1', 'b', { by: 'Hatch', root: T, env: {}, deps }).ok &&
      readSet(T, 'TK-1').picked === 'b' &&
      branches().includes('take/tk-1/b'),
  );
  save({ ...landing, pid: gone, identity: { start: 1000 } });
  ok(
    'and so can the same one',
    pickTake('TK-1', 'a', { by: 'Hatch', root: T, env: {}, deps }).ok && readSet(T, 'TK-1').status === 'landing',
  );
  save({ ...landing, askedAt: new Date(Date.now() - 600000).toISOString(), pid: null });
  ok('so is one whose process never came up', readSet(T, 'TK-1').status === 'red');
  save({
    ...landing,
    status: 'running',
    pid: gone,
    identity: { start: 1000 },
    takes: landing.takes.map((v, i) => ({ ...v, status: i ? 'working' : 'made' })),
  });
  const half = readSet(T, 'TK-1');
  ok(
    'a set whose sessions were cut off keeps the takes that were made',
    half.status === 'ready' && half.takes[0].status === 'made' && half.takes[1].status === 'empty',
    half,
  );
  save(landing);
}

/** Dropping while a session works ends that session: a real process, started by the set's own. */
async function atWork() {
  const r = start({ count: 2 });
  const file = path.join(T, 'child.pid');
  const inner = `require('fs').writeFileSync(${JSON.stringify(file)}, String(process.pid)); setTimeout(() => {}, 60000)`;
  const boss = spawn(
    process.execPath,
    [
      '-e',
      `require('child_process').spawn(process.execPath, ['-e', ${JSON.stringify(inner)}], { stdio: 'ignore' }); setTimeout(() => {}, 60000)`,
    ],
    { stdio: 'ignore', windowsHide: true },
  );
  for (let i = 0; i < 100 && !fs.existsSync(file); i++) await new Promise((x) => setTimeout(x, 100));
  save({ ...r.set, pid: boss.pid, identity: spawnedIdentity(boss.pid) });
  const child = Number(fs.readFileSync(file, 'utf8'));
  const d = dropTakes(r.set.id, { by: 'Hatch', root: T, env: {} });
  for (let i = 0; i < 50 && (pidAlive(child) || pidAlive(boss.pid)); i++) await new Promise((x) => setTimeout(x, 100));
  ok('dropping a set at work ends its sessions too', d.ok && !pidAlive(child) && !pidAlive(boss.pid), [d, child, boss.pid]);
}

/** kill -9 on the process that runs a set: its session goes on, paid for and unseen, until somebody reads the set. */
async function orphans() {
  const r = start({ count: 2 });
  const child = spawn(process.execPath, ['-e', 'setTimeout(() => {}, 60000)'], {
    stdio: 'ignore',
    windowsHide: true,
    detached: process.platform !== 'win32',
  });
  child.unref();
  await new Promise((x) => setTimeout(x, 300));
  const gone = spawnSync(process.execPath, ['-e', ''], { windowsHide: true }).pid;
  fs.writeFileSync(
    path.join(r.set.home, 'a.log'),
    `${JSON.stringify({ type: 'assistant', message: { id: 'm1', usage: { input_tokens: 70000, output_tokens: 900 } } })}\n`,
  );
  save({
    ...r.set,
    pid: gone,
    identity: { start: 1000 },
    takes: r.set.takes.map((v) => (v.key === 'a' ? { ...v, pid: child.pid, identity: spawnedIdentity(child.pid) } : v)),
  });
  const set = readSet(T, r.set.id);
  for (let i = 0; i < 50 && pidAlive(child.pid); i++) await new Promise((x) => setTimeout(x, 100));
  ok(
    'a session whose runner was killed is ended when the set is read, and what it used is counted',
    !pidAlive(child.pid) && set.status === 'failed' && set.takes[0].tokens === 70900,
    set,
  );
  const again = fs.readFileSync(path.join(set.home, 'take.json'), 'utf8');
  readSet(T, r.set.id);
  ok('reading it again changes nothing', fs.readFileSync(path.join(set.home, 'take.json'), 'utf8') === again);
  dropTakes(r.set.id, { by: 'Hatch', root: T, env: {} });
}

/** The set that lands is cleaned after the land, by the land. */
async function landed() {
  const r = start({ count: 2 });
  await runTakes(r.set, {
    save,
    deps: {
      shoot,
      gates: async () => ({ ok: true, why: [] }),
      session: async (_s, v) => {
        fs.writeFileSync(path.join(v.dir, `${v.key}.txt`), v.key);
        return { code: 0 };
      },
    },
  });
  pickTake(r.set.id, 'b', { by: 'Hatch', root: T, env: {}, deps });
  const set = readSet(T, r.set.id);
  const red = await landPicked(set, { land: () => ({ code: 1, why: 'edit: red' }) });
  ok(
    'a red land keeps every take',
    red === 1 && readSet(T, set.id).status === 'red' && branches().filter((b) => b.includes(set.id.toLowerCase())).length === 2,
  );
  pickTake(set.id, 'a', { by: 'Hatch', root: T, env: {}, deps });
  const green = await landPicked(readSet(T, set.id), {
    land: ({ branches: [b] }) => {
      git('merge', '-q', '--no-edit', b);
      return { code: 0 };
    },
  });
  ok(
    'the second choice lands, and only then are both gone',
    green === 0 &&
      readSet(T, set.id).status === 'landed' &&
      readSet(T, set.id).picked === 'a' &&
      !branches().some((b) => b.includes(set.id.toLowerCase())) &&
      fs.existsSync(path.join(REPO, 'a.txt')),
    branches(),
  );
}

/** A real session of the set's own code, with a program on the path in place of the model: STOP ends it. */
async function realSession() {
  const bin = path.join(T, 'bin');
  fs.mkdirSync(bin, { recursive: true });
  const script = path.join(bin, 'claude.js');
  fs.writeFileSync(
    script,
    `if (process.argv.includes('--help')) { console.log(''); process.exit(0); }
process.stdin.resume(); let s = ''; process.stdin.on('data', (d) => { s += d; });
process.stdin.on('end', () => { require('fs').writeFileSync('Assets/Game/Made.cs', '// ' + s.length + '\\n');
  console.log(JSON.stringify({ type: 'result', total_cost_usd: 0.5, usage: { input_tokens: 10, output_tokens: 5 } })); });`,
  );
  fs.writeFileSync(path.join(bin, 'claude'), `#!/bin/sh\nexec "${process.execPath}" "${script}" "$@"\n`, { mode: 0o755 });
  fs.writeFileSync(path.join(bin, 'claude.cmd'), `@"${process.execPath}" "${script}" %*\r\n`);
  const name = Object.keys(process.env).find((k) => k.toLowerCase() === 'path');
  const was = process.env[name];
  process.env[name] = `${bin}${path.delimiter}${was}`;
  try {
    const r = start({ count: 2 });
    await runTakes(r.set, { save, deps: { shoot, gates: async () => ({ ok: true, why: [] }) } });
    const [a] = readSet(T, r.set.id).takes;
    ok(
      "the real launcher runs a session in the take's own folder and reads what it cost",
      a.status === 'made' && a.changed.files >= 1 && a.costUsd === 0.5,
      a,
    );
    dropTakes(r.set.id, { by: 'Hatch', root: T, env: {} });
    fs.writeFileSync(
      script,
      `if (process.argv.includes('--help')) { console.log(''); process.exit(0); }
process.stdin.resume(); let n = 0; setInterval(() => console.log(JSON.stringify({ type: 'assistant', message: { id: 'm' + n++, usage: { input_tokens: 200000, output_tokens: 20000 } } })), 100);`,
    );
    const dear = start({ count: 2, maxUsd: 2 });
    Object.assign(dear.set, { lookMs: 200 });
    const from = Date.now();
    await runTakes(dear.set, { save, deps: { shoot, gates: async () => ({ ok: true, why: [] }) } });
    ok(
      "sessions that reach the set's limit are all ended, and it says so",
      Date.now() - from < 45000 && dear.set.takes.every((v) => /limit of \$2/.test(v.why || '') && v.pid === null),
      dear.set.takes,
    );
    dropTakes(dear.set.id, { by: 'Hatch', root: T, env: {} });
    ok('a limit that is no amount is refused', !start({ maxUsd: '0' }).ok && !start({ maxUsd: 'x' }).ok);
  } finally {
    process.env[name] = was;
  }
}

/** Filmed by the set's own code: a kept player that is a script. a changes a rule, b the view, which only the editor can build. */
async function filmed() {
  if (!DOTNET || process.platform !== 'linux') return;
  const kept = path.join(T, '.studio', 'dev-player', playerKey(REPO));
  fs.mkdirSync(path.join(kept, 'Game_Data', 'Managed'), { recursive: true });
  fs.writeFileSync(path.join(kept, 'Game_Data', 'Managed', 'Sim.dll'), 'old');
  const player = `#!${process.execPath}
const fs = require('fs'); const a = (k) => process.argv[process.argv.indexOf(k) + 1]; const out = a('-studioClip');
fs.mkdirSync(out, { recursive: true }); fs.writeFileSync(out + '/000.jpg', 'a frame'); fs.writeFileSync(out + '/clip.json', JSON.stringify({ seed: a('-studioSeed') }));`;
  fs.writeFileSync(path.join(kept, 'Game.x86_64'), player, { mode: 0o755 });
  const was = process.env.STUDIO_UNITY;
  process.env.STUDIO_UNITY = path.join(T, 'no-unity-here');
  try {
    const r = start({ count: 2, seed: 7 });
    await runTakes(r.set, { save, deps: { session, gates: async () => ({ ok: true, why: [] }) } });
    const [a, b] = readSet(T, r.set.id).takes;
    const has = (n) => fs.existsSync(path.join(r.set.home, 'clips', `${n}.clip`));
    ok(
      'a take and the game as it is are filmed from the same seed, without the editor',
      a.clip?.seed === '7' && a.clip.built === false && has('a') && has('today') && readSet(T, r.set.id).today,
      [a, r.set.today],
    );
    ok('a take that changed the view says that the editor is missing', !b.clip && !has('b') && Boolean(b.shotsWhy), b);
    ok(
      'nothing of the filming is left in the repository',
      !fs.existsSync(path.join(r.set.home, 'today')) && !/today/.test(git('worktree', 'list')),
    );
    dropTakes(r.set.id, { by: 'Hatch', root: T, env: {} });
  } finally {
    if (was === undefined) delete process.env.STUDIO_UNITY;
    else process.env.STUDIO_UNITY = was;
  }
}

function dropping() {
  const r = start({ count: 2 });
  ok(
    'the next set has the next number',
    r.set.id === 'TK-2' &&
      allSets(T)
        .map((s) => s.id)
        .join() === 'TK-2,TK-1',
  );
  ok('an agent cannot drop it', !dropTakes('TK-2', { by: 'claude-a', root: T, env: {} }).ok && branches().length === 6);
  const d = dropTakes('TK-2', { by: 'Hatch', root: T, env: {} });
  ok(
    'dropped: nothing of it is left but its record',
    d.ok && !branches().some((b) => b.startsWith('take/tk-2')) && readSet(T, 'TK-2').status === 'dropped',
    d,
  );
  ok('an id that is a path finds nothing', readSet(T, '../TK-1') === null);
}

/** The seed reaches the player: the real capture code with a stand-in for the program it starts. */
function seeded() {
  let args = null;
  const exe = path.join(T, 'Game.exe');
  fs.writeFileSync(exe, '');
  runUnityCapture({
    root: T,
    outDir: path.join(T, 'cap'),
    exe,
    seed: 7,
    shotList: path.join(HERE, 'studio', 'world', 'visual-presets.json'),
    deps: {
      headroom: () => ({ availRamGb: 64, commitHeadroomGb: 64 }),
      withHeavy: (_r, _l, fn) => fn(),
      spawnSync: (_p, a) => {
        args = a;
        return { status: 1 };
      },
    },
  });
  ok('the player is told the seed', args?.[args.indexOf('-studioSeed') + 1] === '7', args || 'it was not started');
}

try {
  studio();
  refusals();
  await aSet();
  picking();
  cutOff();
  dropping();
  await atWork();
  await orphans();
  await landed();
  await realSession();
  await filmed();
  seeded();
} catch (e) {
  ok('the suite ran to its end', false, e.stack);
}
fs.rmSync(T, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
console.log(`TAKES verify summary: ${passed}/${total} ${passed === total ? 'PASS' : 'FAIL'}`);
process.exit(passed === total ? 0 : 1);
