#!/usr/bin/env node
/**
 * qa/verify-takes.mjs — harness/takes.mjs in a studio of a temp folder whose game is a copy of the Unity template in a git
 * repository of its own. git, the worktrees, the board of sets and .NET (when it is installed) are real. The three sessions
 * and the player that takes the pictures are stand-ins, so this proves the bench and not what a model makes.
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const HERE = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const T = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), 'verify-takes-')));
const REPO = path.join(T, 'engine', 'moth');
process.env.AGENT_EVENTS_FILE = path.join(T, '.studio', 'events.jsonl');
for (const k of ['STUDIO_ROLE', 'STUDIO_LOCK_OWNER']) delete process.env[k];
const { cleanEnv, onPath } = await import('../harness/helpers.mjs');
const { allSets, DIRECTIONS, dropTakes, pickTake, readSet, setText, startTakes } = await import('../harness/takes.mjs');
const { promptFor, runTakes } = await import('../harness/takes-run.mjs');
const { runUnityCapture } = await import('../harness/unity-capture.mjs');
const { TUNING } = await import('../harness/sim-gates.mjs');
const { writeJson } = await import('../harness/fsafe.mjs');

const DOTNET = Boolean(onPath(process.env.STUDIO_DOTNET || 'dotnet'));
let passed = 0; let total = 0;
const ok = (name, good, seen = '') => {
  total += 1; if (good) passed += 1;
  console.log(good ? `PASS ${name}` : `FAIL ${name} -> ${(typeof seen === 'string' ? seen : JSON.stringify(seen)).slice(-900)}`);
};
const git = (...a) => {
  const r = spawnSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@example.invalid', '-c', 'commit.gpgsign=false', ...a],
    { cwd: REPO, encoding: 'utf8', windowsHide: true, env: cleanEnv() });
  if (r.status !== 0) throw new Error(`git ${a[0]}: ${r.stderr}`);
  return r.stdout.trim();
};
const save = (set) => writeJson(path.join(set.home, 'take.json'), set);
const launched = [];
const deps = { refusal: () => '', launch: (args) => { launched.push(args); return 0; } };
const start = (o) => startTakes({ prompt: 'the moth can dash', by: 'Hatch', ...o }, { root: T, env: {}, deps });
const branches = () => git('branch', '--format=%(refname:short)').split('\n').sort();

function studio() {
  const skip = /(^|[\\/])(Library|Temp|Logs|obj|bin|\.git)([\\/]|$)/;
  const from = path.join(HERE, 'engine', '_unity');
  fs.cpSync(from, REPO, { recursive: true, filter: (f) => !skip.test(path.relative(from, f)) });
  fs.writeFileSync(path.join(REPO, '.gitignore'), 'obj/\nbin/\nLibrary/\n');
  git('init', '-q', '-b', 'main'); git('add', '-A'); git('commit', '-q', '-m', 'the game');
  writeJson(path.join(T, 'studio', 'game.json'), { game: 'moth', engines: { unity: { folder: 'engine/moth' } } });
}

function refusals() {
  for (const [name, o, says] of [['no wish', { prompt: ' ' }, /say what should change/], ['nobody', { by: '' }, /--by/],
    ['one take', { count: 1 }, /from 2 to 5/],
    ['six takes', { count: '6' }, /from 2 to 5/], ['a seed that is none', { seed: 'x' }, /--seed/]]) {
    const r = start(o);
    ok(`${name} is refused`, !r.ok && says.test(r.why), r);
  }
  const stop = startTakes({ prompt: 'x', by: 'H' }, { root: T, env: {}, deps: { ...deps, refusal: () => 'the daily token cap is spent' } });
  ok('a spent budget starts nothing', !stop.ok && /token cap is spent/.test(stop.why) && branches().join() === 'main', stop);
}

/** a changes the rules, b the look and leaves it uncommitted, c nothing. */
const session = async (set, v) => {
  seen.push(promptFor(set, v));
  running += 1; most = Math.max(most, running);
  await new Promise((r) => setTimeout(r, 60));
  running -= 1;
  if (v.key === 'a') fs.writeFileSync(path.join(v.dir, TUNING), '{ "sim.SpawnCost": 200 }\n');
  if (v.key === 'b') fs.writeFileSync(path.join(v.dir, 'Assets', 'Game', 'Dash.cs'),
    'namespace Studio.Game { public static class Dash { } }\n');
  return { code: v.key === 'c' ? 3 : 0, usage: { tokensIn: 1000, tokensOut: 200, costUsd: v.key === 'a' ? 0.25 : null } };
};
const seen = []; let running = 0; let most = 0;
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
  ok('three takes start: their own branch and folder, off one commit', r.ok && r.set.takes.length === 3 && branches()
    .filter((b) => b.startsWith('take/tk-1/')).length === 3
    && launched.at(-1).join() === '--run,TK-1', r);
  ok('no two go the same way, and the person\'s own direction is first', new Set(r.set.takes.map((v) => v.direction)).size === 3
    && r.set.takes[0].direction === 'a dash that costs credits' && r.set.takes[1].direction === DIRECTIONS[0]);
  ok('it cannot be picked while the sessions work',
    /only takes that are ready/.test(pickTake('TK-1', 'a', { by: 'Hatch', root: T, env: {}, deps }).why));
  const main = git('rev-parse', 'main');
  await runTakes(r.set, { save, deps: { session, shoot, ...(DOTNET ? {} : { gates: async () => ({ ok: true, why: [] }) }) } });
  const set = readSet(T, 'TK-1');
  const [a, b, c] = set.takes;
  ok('the sessions ran at the same time, each told its own direction and the wish', most === 3
    && seen.every((p) => p.includes('the moth can dash'))
    && new Set(seen.map((p) => /Your direction: (.*)/.exec(p)[1])).size === 3, seen[0]);
  ok('what a session left uncommitted is kept', b.status === 'made' && b.changed.files === 2
    && git('show', '--stat', '--format=', `${b.branch}`).includes('Dash.cs.meta'), b);
  ok('a session that changed nothing is an empty take, with why', c.status === 'empty' && /exit 3/.test(c.why) && set.status === 'ready',
    c);
  ok('every take is shown with one seed and one shot list', shots.length === 2
    && shots.every((s) => s[1] === 1337 && s[2] === shots[0][2]), shots);
  if (DOTNET) {
    ok('the rules were played for each: the take that changed a price has its games recorded again', a.gates.ok && b.gates.ok
      && git('diff', '--name-only', 'main', a.branch).split('\n').includes('golden.json')
      && !git('diff', '--name-only', 'main', b.branch).split('\n').includes('golden.json'), [a.gates, b.gates]);
  } else console.log('NOTE no .NET SDK here: the rules were not played for the takes');
  const spent = fs.readFileSync(process.env.AGENT_EVENTS_FILE, 'utf8').trim().split('\n').map((l) => JSON.parse(l))
    .filter((e) => e.type === 'agent.session.end');
  ok('what each cost is in the studio\'s own record', spent.length === 3 && spent.every((e) => e.meta.take === 'TK-1')
    && spent.some((e) => e.meta.costUsd === 0.25), spent);
  ok('main did not move', git('rev-parse', 'main') === main && git('status', '--porcelain') === '');
  ok('the list says it in words', /TK-1 \(ready\)/.test(setText(set)) && /\$0\.25/.test(setText(set)) && /1 pictures/.test(setText(set)),
    setText(set));
}

function picking() {
  const pick = (key, by, env = {}) => pickTake('TK-1', key, { by, root: T, env, deps });
  ok('an agent cannot pick', /agent's name/.test(pick('a', 'producer-1').why)
    && /launched/.test(pick('a', 'Hatch', { STUDIO_ROLE: 'builder' }).why)
    && /--by/.test(pick('a', '').why));
  ok('an empty take cannot win', /nothing in it/.test(pick('c', 'Hatch').why));
  ok('nothing was cleaned by a refused pick', branches().length === 4);
  const r = pick('a', 'Hatch');
  ok('one word picks: the winner goes to land, the others are gone, folders and branches', r.ok && launched.at(-1).join() === '--land,TK-1'
    && branches().join() === 'main,take/tk-1/a' && git('worktree', 'list').split('\n').length === 1 && !r.left.length, [r, branches()]);
  const set = readSet(T, 'TK-1');
  ok('the losers\' last commits are still named', /^[0-9a-f]{40}$/.test(set.takes[1].commit) && set.pickedBy === 'Hatch'
    && set.status === 'landing');
  ok('it cannot be picked twice', !pick('b', 'Hatch').ok);
}

function dropping() {
  const r = start({ count: 2 });
  ok('the next set has the next number', r.set.id === 'TK-2' && allSets(T).map((s) => s.id).join() === 'TK-2,TK-1');
  ok('an agent cannot drop it', !dropTakes('TK-2', { by: 'claude-a', root: T, env: {} }).ok && branches().length === 4);
  const d = dropTakes('TK-2', { by: 'Hatch', root: T, env: {} });
  ok('dropped: nothing of it is left but its record', d.ok && branches().join() === 'main,take/tk-1/a' && readSet(T, 'TK-2')
    .status === 'dropped', d);
  ok('an id that is a path finds nothing', readSet(T, '../TK-1') === null);
}

/** The seed reaches the player: the real capture code with a stand-in for the program it starts. */
function seeded() {
  let args = null;
  const exe = path.join(T, 'Game.exe');
  fs.writeFileSync(exe, '');
  runUnityCapture({ root: T, outDir: path.join(T, 'cap'), exe, seed: 7, shotList: path.join(HERE, 'studio', 'world', 'visual-presets.json'),
    deps: { headroom: () => ({ availRamGb: 64, commitHeadroomGb: 64 }), withHeavy: (_r, _l, fn) => fn(),
      spawnSync: (_p, a) => { args = a; return { status: 1 }; } } });
  ok('the player is told the seed', args?.[args.indexOf('-studioSeed') + 1] === '7', args || 'it was not started');
}

try { studio(); refusals(); await aSet(); picking(); dropping(); seeded(); } catch (e) { ok('the suite ran to its end', false, e.stack); }
fs.rmSync(T, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
console.log(`TAKES verify summary: ${passed}/${total} ${passed === total ? 'PASS' : 'FAIL'}`);
process.exit(passed === total ? 0 : 1);
