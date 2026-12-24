#!/usr/bin/env node
/**
 * qa/verify-walk.mjs — a studio from nothing to landed work, by the commands a person and an agent type: new-studio (a clone of this
 * checkout's commit), setup, intake, a signed Bible, new-game, the loop, sessions, the merge trains. The agents are a script (no
 * model, no tokens) and the editor is a stand-in (qa/fixtures/land-editor.mjs): it proves the wiring, not Unity.
 *   node qa/verify-walk.mjs [--keep]      needs git and .NET 8; about three minutes
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn, spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { cleanEnv, onPath } from '../harness/helpers.mjs';
import { declaredValidators } from '../harness/engines/unity/validator-batch.mjs';
import { ROUND } from './fixtures/bible-round.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const T = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'studio-walk-')));
const S = path.join(T, 'moonlit');
const G = path.join(S, 'engine', 'moonlit');
const fwd = (p) => p.replace(/\\/g, '/');
const env = {
  ...Object.fromEntries(
    Object.entries(cleanEnv()).filter(([k]) => !/^(STUDIO_(?!DOTNET)|AGENT_|CLAUDE|CODEX|CURSOR|ANTHROPIC|OPENAI|GEMINI)/i.test(k)),
  ),
  GIT_AUTHOR_NAME: 't',
  GIT_AUTHOR_EMAIL: 't@example.invalid',
  GIT_COMMITTER_NAME: 't',
  GIT_COMMITTER_EMAIL: 't@example.invalid',
  CI: '',
  GITHUB_ACTIONS: '',
  NODE_OPTIONS: '',
  STUDIO_OWNER_KEY: path.join(T, 'none.pem'),
  STUDIO_RESERVE_RAM_GB: '0',
  STUDIO_UNITY_MIN_FREE_GB: '0',
  STUDIO_DISK_MIN_FREE_GB: '1',
  STUDIO_HEAVY_POLL_MS: '100',
  STUDIO_TEST_LIVE_MEM: JSON.stringify({ freeGb: 64 }),
  DOTNET_NOLOGO: '1',
  DOTNET_CLI_TELEMETRY_OPTOUT: '1',
};
const run = (cmd, args, cwd = S) => {
  const r = spawnSync(cmd, args, {
    cwd,
    env,
    encoding: 'utf8',
    windowsHide: true,
    timeout: 600000,
    shell: process.platform === 'win32' && cmd === 'npm',
  });
  return { ok: r.status === 0, text: `${r.stdout || ''}${r.stderr || ''}${r.error?.message || ''}` };
};
const npm = (...a) => run('npm', ['run', '--silent', ...a]);
const git = (dir, ...a) => run('git', a, dir);
const read = (f) => {
  try {
    return fs.readFileSync(f, 'utf8');
  } catch {
    return '';
  }
};
const passed = [];
function step(what, r) {
  if (!r.ok) throw new Error(`${what}\n${r.text.trim().split('\n').slice(-16).join('\n')}`);
  passed.push(what);
  console.log(`PASS ${what}`);
  return r.text;
}

/** What the scripted agent does with a task, by the first word of its title. */
const AGENT = `import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
const [agent, task] = process.argv.slice(2);
const at = process.env.STUDIO_ENGINE_LANE_DIR || process.cwd();
const studio = process.env.STUDIO_ENGINE_LANE_DIR ? process.env.STUDIO_MAIN_ROOT : process.cwd();
const run = (cwd, ...a) => { const r = spawnSync(a[0], a.slice(1), { cwd, encoding: 'utf8', windowsHide: true }); console.log(a.join(' ') + ' -> ' + r.status + '\\n' + r.stdout + r.stderr); return r.status; };
const word = (fs.readFileSync(path.join(process.env.STUDIO_MAIN_ROOT, 'studio', 'NEXT.md'), 'utf8').split('\\n').find((l) => l.includes('**' + task + '**')) || '').match(/(Note|Harbour|Storm|Idle):/)?.[1];
if (!word || word === 'Idle') process.exit(0);
const put = (f, s) => { fs.mkdirSync(path.dirname(path.join(at, f)), { recursive: true }); fs.writeFileSync(path.join(at, f), s); };
if (word === 'Note') put('docs/notes/moonlit.md', '# Moonlit\\n\\nA note from a lane.\\n');
else { const n = word.toLowerCase(); put('Assets/Game/' + n + '.txt', n + '\\n'); put('Assets/Game/' + n + '.txt.meta', 'fileFormatVersion: 2\\nguid: ' + Buffer.from(n.padEnd(16, '0')).toString('hex') + '\\n'); }
run(at, 'git', 'add', '-A', '--', word === 'Note' ? 'docs' : 'Assets');
if (run(at, 'git', 'commit', '-qm', task + ': ' + word) !== 0) process.exit(1);
process.exit(run(studio, process.execPath, 'harness/task.mjs', 'done', task, '--agent', agent));
`;

const add = (title, ...more) => {
  const r = npm('task', '--', 'add', title, '--priority', 'P0', '--phase', '1', '--serves', 'pillar:Calm', ...more);
  const id = /"id":\s*"(T-\d+)"/.exec(r.text)?.[1];
  if (!id) throw new Error(`task add "${title}"\n${r.text}`);
  return id;
};
const done = (id) => read(path.join(S, 'studio', 'DONE.md')).includes(`**${id}**`);
const events = () =>
  read(path.join(S, '.studio', 'events.jsonl'))
    .split('\n')
    .filter(Boolean)
    .map((l) => JSON.parse(l));

let loop = null;
let failed = '';
try {
  if (!onPath(env.STUDIO_DOTNET || 'dotnet')) throw new Error('no .NET SDK here: the walk was not made');
  step(
    'a new studio is cloned from this checkout',
    run('npm', ['run', '--silent', 'new-studio', '--', '--name', 'Moonlit', '--dir', S, '--from', 'local', '--no-install'], ROOT),
  );
  git(S, 'checkout', '-q', '-B', 'main');
  git(S, 'update-ref', 'refs/remotes/origin/main', 'main');
  step('setup', npm('setup', '--', '--no-browsers'));
  fs.mkdirSync(path.join(S, '.studio'), { recursive: true });
  fs.writeFileSync(path.join(S, '.studio', 'round.json'), JSON.stringify(ROUND));
  step('the intake is answered', npm('bible', '--', 'intake', '--answers', 'studio/templates/intake-example.json'));
  step('a game is made from the Unity template', npm('new-game', '--', 'moonlit'));
  const early = npm('task', '--', 'add', 'Note: too early', '--role', 'builder', '--priority', 'P0');
  step('no build task is taken before the Bible is signed', { ok: !early.ok && /Bible is not signed/.test(early.text), text: early.text });
  step('the Bible is written', npm('bible', '--', 'interview', '--answers', '.studio/round.json', '--by', 'Robin'));
  step('a person signs it', npm('bible', '--', 'interview', '--sign', '--by', 'Robin'));

  const version = /m_EditorVersion: (\S+)/.exec(read(path.join(G, 'ProjectSettings', 'ProjectVersion.txt')))[1];
  const editor = path.join(T, 'Hub', version, 'Editor', 'unity.mjs');
  fs.mkdirSync(path.dirname(editor), { recursive: true });
  fs.copyFileSync(path.join(ROOT, 'qa', 'fixtures', 'land-editor.mjs'), editor);
  const agent = path.join(T, 'agent.mjs');
  fs.writeFileSync(agent, AGENT);
  const cmd = `node "${fwd(agent)}" {agent} {task}`;
  Object.assign(env, {
    STUDIO_UNITY: editor,
    FAKE_EDITOR_LOG: path.join(T, 'editor.log'),
    STUDIO_AGENT_TOOL: 'custom',
    STUDIO_AGENT_CMD: cmd,
    FAKE_EDITOR: JSON.stringify({ ids: declaredValidators(G), redIf: { 'Game.Tests.Weather': 'Assets/Game/storm.txt' } }),
  });

  const note = add('Note: write a note', '--role', 'builder', '--track', 'web', '--lane', 'docs/notes');
  const harbour = add('Harbour: add the harbour text', '--role', 'engine-porter', '--track', 'engine:unity');
  const storm = add('Storm: add the storm that breaks a test', '--role', 'engine-porter', '--track', 'engine:unity');
  const idle = add('Idle: an agent that does nothing', '--role', 'builder', '--track', 'web', '--lane', 'docs/idle');
  git(S, 'add', '-A');
  step(
    'the first commit, through the hooks',
    git(S, 'commit', '-qm', 'Moonlit: the new game', '-m', 'Golden-Reason: the first recorded games of a new game'),
  );

  step('every file an agent is told to follow is there', {
    ok: /Pitfalls/.test(read(path.join(S, 'studio', 'PITFALLS.md'))),
    text: 'no studio/PITFALLS.md',
  });
  // By hand, with no loop and no launcher: what a person's own session does with a task on the game.
  const hand = add('Hand: add a text by hand', '--role', 'engine-porter', '--track', 'engine:unity');
  const told = step('a task started by hand names its folder and branch', npm('task', '--', 'start', hand, '--agent', 'claude-h'));
  const copy = path.join(S, '.lanes', 'engine', hand);
  if (!told.includes(`.lanes/engine/${hand}`) || !fs.existsSync(path.join(copy, 'Assets')))
    throw new Error(`no folder to work in\n${told}`);
  // A rule's test that is red in this copy only: the command as the rules name it must play this copy, not the main checkout's.
  const red = path.join(copy, 'Assets', 'Tests', 'EditMode', 'HandTests.cs');
  fs.writeFileSync(
    red,
    'public class HandTests { [NUnit.Framework.Test] public void Two() { NUnit.Framework.Assert.AreEqual(2, 1 + 2); } }\n',
  );
  env.STUDIO_LOCK_OWNER = 'claude-h';
  const plays = [npm('engine', '--', 'sim'), npm('engine', '--', 'sim', '--', `.lanes/engine/${hand}`)];
  delete env.STUDIO_LOCK_OWNER;
  step('the sim an agent runs is its own copy, and a red says what was expected', {
    ok: plays.every((r) => !r.ok && /Expected: 2; But was: +3/.test(r.text)),
    text: plays.map((r) => r.text).join('\n'),
  });
  const early2 = npm('task', '--', 'done', hand, '--agent', 'claude-h', '--check');
  step('work that is not committed is not ready', { ok: !early2.ok && /not committed/.test(early2.text), text: early2.text });
  fs.rmSync(red);
  const guid = Buffer.from('hand'.padEnd(16, '0')).toString('hex');
  fs.writeFileSync(path.join(copy, 'Assets', 'Game', 'hand.txt'), 'hand\n');
  fs.writeFileSync(path.join(copy, 'Assets', 'Game', 'hand.txt.meta'), `fileFormatVersion: 2\nguid: ${guid}\n`);
  git(copy, 'add', '-A', '--', 'Assets');
  git(copy, 'commit', '-qm', `${hand}: a text by hand`);
  step('nothing is missing before it is finished', npm('task', '--', 'done', hand, '--agent', 'claude-h', '--check'));
  env.STUDIO_TRAIN_DETACH = 'off';
  const landed = npm('task', '--', 'done', hand, '--agent', 'claude-h');
  delete env.STUDIO_TRAIN_DETACH;
  step('and it lands', { ...landed, ok: landed.ok && done(hand) && git(G, 'cat-file', '-e', 'main:Assets/Game/hand.txt').ok });

  const log = fs.openSync(path.join(T, 'loop.log'), 'w');
  loop = spawn(process.execPath, ['harness/loop.mjs', 'start', '--foreground', '--hours', '1'], {
    cwd: S,
    env,
    stdio: ['ignore', log, log],
    windowsHide: true,
  });
  const t0 = Date.now();
  const till = t0 + 8 * 60000; // a stall is said here, with the log, before the CI job's own limit ends it without a word
  const back = (id) => events().some((e) => e.task === id && /^task\.train\.(\w+\.)?dropped$/.test(e.type));
  while (Date.now() < till && !(done(note) && done(harbour) && back(storm)))
    await new Promise((r) => {
      setTimeout(r, 1000);
    });
  console.log(`the loop needed ${Math.round((Date.now() - t0) / 1000)} s`);
  const board = npm('status').text;
  const said = {
    ok: false,
    text: `${read(path.join(T, 'loop.log'))}\n${board}\n${events()
      .slice(-25)
      .map((e) => `${e.type} ${e.agent} ${e.task || ''} ${e.msg || ''}`.slice(0, 220))
      .join('\n')}`,
  };
  step('the loop gave the note to an agent and the train landed it on main', {
    ...said,
    ok: done(note) && git(S, 'cat-file', '-e', 'main:docs/notes/moonlit.md').ok,
  });
  step("the harbour landed on the game's own branch through the land script", {
    ...said,
    ok: done(harbour) && git(G, 'cat-file', '-e', 'main:Assets/Game/harbour.txt').ok,
  });
  step('the lane that breaks a test did not land', {
    ...said,
    ok: !done(storm) && !git(G, 'cat-file', '-e', 'main:Assets/Game/storm.txt').ok,
  });
  step('the agent that did nothing closed nothing', {
    ...said,
    ok: !done(idle) && events().some((e) => e.type === 'agent.session.end' && e.task === idle),
  });
  step('the status names the game and the money', { ok: /moonlit/i.test(board) && /Spent today: \$0/.test(board), text: board });
  npm('studio', '--', 'stop', '--by', 'Robin');
  step('the loop ends when asked', {
    ok: await Promise.race([
      new Promise((r) => {
        loop.on('exit', () => r(true));
        if (loop.exitCode !== null) r(true);
      }),
      new Promise((r) => {
        setTimeout(() => r(false), 90000);
      }),
    ]),
    text: read(path.join(T, 'loop.log')),
  });
} catch (e) {
  failed = e.message;
} finally {
  if (loop && loop.exitCode === null) loop.kill();
  if (process.argv.includes('--keep')) console.log(T);
  else fs.rmSync(T, { recursive: true, force: true, maxRetries: 8, retryDelay: 500 });
}
if (failed) console.log(`FAIL ${failed}`);
console.log(`WALK verify summary: ${passed.length}/${passed.length + (failed ? 1 : 0)} PASS`);
process.exitCode = failed ? 1 : 0;
