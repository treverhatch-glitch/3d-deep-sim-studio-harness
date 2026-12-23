#!/usr/bin/env node
/**
 * qa/verify-audit-fixes.mjs — small faults an audit found, each planted: an agent bridge with a plain name, a bad address at
 * the play server, a git that could wait for ever, a tier nobody could work out, and checks that judged another game or tree
 * (the fun check on a Unity studio, the rules gates in a lane copy). The studio is copied to a temp folder; git and .NET
 * (when it is installed) are real.
 */
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { spawn, spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { cleanEnv, git, gitTimeoutMs, GIT_NETWORK_TIMEOUT_MS, GIT_TIMEOUT_MS, onPath, walkFiles } from '../harness/helpers.mjs';
import { tierOrRefusal } from '../harness/tiers.mjs';
import { manifestRules } from '../harness/engines/unity/mcp-guard.mjs';
import { applicationId } from '../scripts/new-unity-game.mjs';

const HERE = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const T = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), 'verify-audit-')));
const S = path.join(T, 'studio');
const G = path.join(S, 'engine', 'moth-run');
const DOTNET = Boolean(onPath(process.env.STUDIO_DOTNET || 'dotnet'));
let passed = 0; let total = 0;
const ok = (name, good, seen = '') => {
  total += 1; if (good) passed += 1;
  console.log(good ? `PASS ${name}` : `FAIL ${name} -> ${(typeof seen === 'string' ? seen : JSON.stringify(seen)).slice(-900)}`);
};
const env = { ...Object.fromEntries(Object.entries(cleanEnv()).filter(([k]) => !/^(STUDIO_(?!DOTNET)|AGENT_|CLAUDE)/.test(k))),
  STUDIO_MACHINE_SCAN: 'off', AGENT_EVENTS_FILE: path.join(S, '.studio', 'events.jsonl'), GIT_AUTHOR_NAME: 't', GIT_COMMITTER_NAME: 't',
  GIT_AUTHOR_EMAIL: 't@example.invalid', GIT_COMMITTER_EMAIL: 't@example.invalid', DOTNET_NOLOGO: '1' };
const node = (cwd, args, more = {}) => {
  const r = spawnSync(process.execPath, args, { cwd, encoding: 'utf8', windowsHide: true, timeout: 10 * 60000, env: { ...env, ...more } });
  return { code: r.status, text: `${r.stdout || ''}${r.stderr || ''}` };
};
const must = (cwd, ...args) => {
  const r = spawnSync('git', ['-c', 'commit.gpgsign=false', ...args], { cwd, encoding: 'utf8', windowsHide: true, env });
  if (r.status !== 0) throw new Error(`git ${args[0]}: ${r.stderr}`);
  return r.stdout.trim();
};

async function small() {
  const dir = path.join(T, 'bridge');
  fs.mkdirSync(path.join(dir, 'Packages'), { recursive: true });
  fs.writeFileSync(path.join(dir, 'Packages', 'manifest.json'), '{ "dependencies": { "com.unity.pipeline": "1.0.0" } }');
  const found = manifestRules(dir).problems;
  ok('Unity\'s own agent bridge is refused though its name says no such thing', found.length === 1 && /com\.unity\.pipeline/.test(found[0]),
    found);
  const prompt = git(T, '-c', 'alias.p=!echo $GIT_TERMINAL_PROMPT', 'p').stdout?.trim();
  ok('git never waits for a typed password', prompt === '0', prompt);
  ok('and has a time limit, longer for the network', gitTimeoutMs(['status']) === GIT_TIMEOUT_MS
    && gitTimeoutMs(['-c', 'a=b', 'fetch']) === GIT_NETWORK_TIMEOUT_MS && GIT_TIMEOUT_MS === 600000);
  const threw = await tierOrRefusal(async () => { throw new Error('bad manifest\nmore'); });
  const fine = await tierOrRefusal(async () => ({ tier: 'A' }));
  ok('a tier that cannot be worked out refuses the landing', threw.tier === null && /could not be worked out \(bad manifest\)/
    .test(threw.refuse) && fine.refuse === null && (await tierOrRefusal(async () => null)).refuse !== null, threw);
  const task = fs.readFileSync(path.join(HERE, 'harness', 'task.mjs'), 'utf8');
  ok('task done takes its tier from there', /tierOrRefusal\(\(\) => laneTier\(/.test(task) && /let cpBad = refuse;/.test(task));
  ok('an application id is one word per part', applicationId('My Co.', 'moth-run') === 'com.myco.mothrun'
    && applicationId('', '2-far') === 'com.g.g2far', applicationId('', '2-far'));
}

function studio() {
  const skip = /(^|[\\/])(node_modules|\.git|\.studio|obj|bin|Library|dist)([\\/]|$)|^qa[\\/](selftest|verify-)/;
  for (const d of ['harness', 'scripts', 'studio', 'docs', 'engine/_unity', 'cartridges', 'qa', 'package.json', '.gitignore']) {
    fs.cpSync(path.join(HERE, d), path.join(S, d), { recursive: true, filter: (f) => !skip.test(path.relative(HERE, f)) });
  }
  fs.rmSync(path.join(S, 'studio', 'game.json'), { force: true });
  const made = node(S, ['scripts/new-game.mjs', 'moth-run', '--engine', 'unity']);
  ok('a studio with a Unity game', made.code === 0, made.text);
  must(S, 'init', '-q', '-b', 'main'); must(S, 'add', '-A'); must(S, 'commit', '-q', '-m', 'the studio');
}

/** A request the server cannot read gets 400, and the server is still there for the next one. */
async function playServer() {
  const build = path.join(S, '.studio', 'builds', 'b1');
  fs.mkdirSync(build, { recursive: true });
  fs.writeFileSync(path.join(build, 'build.json'), JSON.stringify({ id: 'b1', at: new Date().toISOString(), page: 'index.html' }));
  const port = 20000 + (process.pid % 20000);
  const child = spawn(process.execPath, ['harness/builds.mjs', '--port', String(port)], { cwd: S, env, windowsHide: true });
  let said = '';
  child.stdout.on('data', (d) => { said += d; });
  child.stderr.on('data', (d) => { said += d; });
  const get = (url) => new Promise((resolve) => {
    http.get({ host: '127.0.0.1', port, path: url }, (res) => { res.resume(); resolve(res.statusCode); }).on('error', () => resolve(0));
  });
  try {
    for (let i = 0; i < 100 && !/Playing build/.test(said); i += 1) await new Promise((r) => setTimeout(r, 100));
    const got = [await get('/%E0%A4%A'), await get('//['), await get('/nothing.js')];
    ok('a malformed address is answered 400 and the play server lives on', got.join() === '400,400,404', [got, said]);
  } finally { child.kill(); }
}

function fun() {
  if (!DOTNET) { console.log('NOTE no .NET SDK here: the fun check could only be seen not to run'); }
  const none = node(S, ['scripts/fun-check.mjs'], { STUDIO_DOTNET: path.join(T, 'no-dotnet') });
  ok('without .NET the fun check of a Unity studio says NOT RUN, and judges nothing else', none.code === 2
    && /NOT RUN/.test(none.text) && !/PASS|example/.test(none.text), none);
  if (!DOTNET) return;
  const r = node(S, ['scripts/fun-check.mjs']);
  ok('with it, the C# sim is what is judged', /moth-run \(C# sim\)/.test(r.text) && !/example/.test(r.text) && [0, 1].includes(r.code), r);
}

/** The lane copy of the studio has no engine/moth-run: it may judge the engine lane's tree, never the main checkout's. */
function laneCopy() {
  if (!DOTNET) { console.log('NOTE no .NET SDK here: the lane copy\'s rules gates ran nowhere'); return; }
  const lane = path.join(S, '.lanes', 'maker');
  must(S, 'worktree', 'add', '-q', '-b', 'lane/maker', lane);
  const gate = (more = {}, ...extra) => node(lane, ['harness/sim-gates.mjs', 'golden', 'engine/moth-run', ...extra], more);
  const blind = gate();
  ok('a studio lane with no part of the game says NOT RUN, never PASS, and is not red for it', blind.code === 0 && /NOT RUN golden: .*no engine lane is known/
    .test(blind.text) && !/PASS/.test(blind.text), blind);
  const own = path.join(S, '.lanes', 'engine', 'T-9');
  must(G, 'worktree', 'add', '-q', '-b', 'unity/t-9', own, 'main');
  const golden = path.join(own, 'golden.json');
  const kept = JSON.parse(fs.readFileSync(golden, 'utf8'));
  kept.games[0].tick += 1;
  fs.writeFileSync(golden, `${JSON.stringify(kept, null, 2)}\n`);
  must(own, 'commit', '-qam', 'a lane whose rules differ');
  const theirs = gate({ STUDIO_ENGINE_LANE_DIR: own });
  ok('the engine lane\'s work copy is what is judged', theirs.code === 1 && /FAIL golden: seed/.test(theirs.text), theirs);
  must(G, 'worktree', 'remove', '--force', own);
  const state = path.join(S, '.studio', 'engine');
  fs.mkdirSync(state, { recursive: true });
  fs.writeFileSync(path.join(state, 'tasks.json'), JSON.stringify({ 'T-9': { engine: 'unity', track: 'engine:unity',
    branch: 'unity/t-9' } }));
  const commit = gate({ STUDIO_TASK_PIN: 'T-9' });
  ok('with its work copy gone, the last commit of the task\'s branch is', commit.code === 1 && /the last commit of unity\/t-9/
    .test(commit.text) && must(G, 'worktree', 'list').split('\n').length === 1, commit);
  const update = gate({ STUDIO_TASK_PIN: 'T-9' }, '--update');
  ok('nothing is recorded into a checkout that is thrown away', update.code === 1 && /NOT RUN/.test(update.text), update);
  const main = node(S, ['harness/sim-gates.mjs', 'golden', 'engine/moth-run']);
  ok('the main checkout judges its own game as before', main.code === 0 && /PASS golden/.test(main.text), main);
}

/** Started through a link, a command compared two names of one file, did nothing and exited 0 (N29). */
function linked() {
  const link = path.join(T, 'linked');
  fs.symlinkSync(HERE, link, 'junction');
  const mute = ['harness/map.mjs', 'scripts/check-names.mjs', 'harness/engines/unity/meta.mjs', 'harness/upgrade-guard.mjs'].filter((f) => {
    const args = f === 'harness/map.mjs' ? ['find', 'isMain', '--harness'] : f === 'harness/upgrade-guard.mjs' ? ['--check'] : [];
    return !node(link, [path.join(link, f), ...args]).text.trim();
  });
  ok('a command started through a linked checkout runs', !mute.length, mute);
  const files = ['harness', 'scripts', 'tools'].flatMap((d) => walkFiles(path.join(HERE, d), (n) => n.endsWith('.mjs')));
  const old = files.filter((f) => /pathToFileURL\(process\.argv\[1\]|path\.resolve\(process\.argv\[1\]\) ===/.test(fs.readFileSync(f, 'utf8')))
    .map((f) => path.relative(HERE, f));
  ok('every module asks isMain (harness/is-main.mjs) whether it was started', files.length > 300 && !old.length, old);
}

try { await small(); studio(); await playServer(); fun(); laneCopy(); linked(); } catch (e) { ok(`the suite ran to its end (${e.stack})`, false); }
fs.rmSync(T, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
console.log(`AUDIT-FIXES verify summary: ${passed}/${total} ${passed === total ? 'PASS' : 'FAIL'}`);
process.exit(passed === total ? 0 : 1);
