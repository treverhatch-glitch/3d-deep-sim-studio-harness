#!/usr/bin/env node
/**
 * scripts/check-fresh-studio.mjs: a studio from nothing, the way the docs say a newcomer does it.
 *
 *   node scripts/check-fresh-studio.mjs
 *
 * In a temp folder, with no network but the package install: npm run new-studio (cloned from this checkout), setup,
 * new-game, one task done by the scripted rehearsal agent (no model, no tokens), and one task built in a lane copy and
 * landed on the new studio's main by the board's and the train's own commands. Exit 1 names the first step that broke.
 * The CI job fresh-studio runs it.
 */
import fs from 'node:fs';
import os from 'node:os';
import { ROUND } from '../qa/pipeline-probes/config-kickoff.mjs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const t0 = Date.now();
const T = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'fresh-studio-check-')));
const S = path.join(T, 'moonlit');
const fwd = (p) => p.replace(/\\/g, '/');
const ident = { GIT_AUTHOR_NAME: 't', GIT_AUTHOR_EMAIL: 't@example.invalid', GIT_COMMITTER_NAME: 't', GIT_COMMITTER_EMAIL: 't@example.invalid' };
const env = { ...process.env, ...ident };
for (const k of Object.keys(env)) if (/^(CLAUDE|CODEX|CURSOR|AIDER|GEMINI|AGENT_|AI_AGENT|ANTHROPIC|OPENAI|STUDIO_)/i.test(k)) delete env[k];
Object.assign(env, { CI: '', GITHUB_ACTIONS: '', NODE_OPTIONS: '', STUDIO_OWNER_KEY: path.join(T, 'no-owner-key.pem') });
const run = (cmd, args, cwd, extra = {}) => spawnSync(cmd, args, { windowsHide: true, cwd, env: { ...env, ...extra }, encoding: 'utf8', timeout: 540000, shell: process.platform === 'win32' && cmd === 'npm' });
const out = (r) => `${r.stdout || ''}${r.stderr || ''}`;
const fail = (what, r) => { throw new Error(`${what}${r ? `\n${out(r).trim().split('\n').slice(-14).join('\n')}` : ''}`); };
const step = (what, r) => { if (r.status !== 0) fail(`${what} failed (exit ${r.status})`, r); console.log(`[fresh-studio] ok: ${what}`); };
const npm = (args, extra) => run('npm', ['run', '--silent', ...args], S, extra);
const git = (...args) => run('git', args, S);
const idOf = (r) => (out(r).match(/"id":\s*"(T-\d+)"/) || [])[1];
const read = (rel) => { try { return fs.readFileSync(path.join(S, rel), 'utf8'); } catch { return ''; } };

// A builder that works in the lane copy the launcher made: starts its task, commits one file, queues the lane.
const BUILDER = `import fs from 'node:fs';
import { spawnSync } from 'node:child_process';

const [agent, task] = process.argv.slice(2);
const run = (...a) => { const r = spawnSync(a[0], a.slice(1), { windowsHide: true, encoding: 'utf8' }); console.log(a.slice(0, 3).join(' ') + ' -> ' + r.status + '\\n' + r.stdout + r.stderr); return r.status; };
if (run(process.execPath, 'harness/task.mjs', 'start', task, '--agent', agent) !== 0) process.exit(1);
fs.mkdirSync('docs/notes', { recursive: true });
fs.writeFileSync('docs/notes/moonlit.md', '# Moonlit\\n\\nA note from the lane.\\n');
run('git', 'add', '--', 'docs/notes/moonlit.md');
if (run('git', 'commit', '-qm', task + ': add a note') !== 0) process.exit(1);
process.exit(run(process.execPath, 'harness/task.mjs', 'done', task, '--agent', agent));
`;

/** A task on the studio's own files, not in the game's project. */
const ON_THE_STUDIO = ['--track', 'web', '--phase', '1', '--serves', 'pillar:Calm'];

let error = null;
try {
  // 1. The docs' first step: a new studio next to this one, cloned from this checkout (no GitHub).
  step('npm run new-studio', run('npm', ['run', '--silent', 'new-studio', '--', '--name', 'Moonlit', '--dir', S, '--from', 'local', '--no-install'], ROOT));
  // The clone is of this checkout's branch and keeps this repository's old remote branches. A newcomer's clone of
  // GitHub has main equal to origin/main, so the hooks check judges nothing before the first commit: the same here.
  git('checkout', '-q', '-B', 'main');
  git('update-ref', 'refs/remotes/origin/main', 'main');
  // 2. The docs' second step, and the game.
  step('npm run setup', npm(['setup', '--', '--no-browsers']));
  step('npm run new-game moonlit', npm(['new-game', '--', 'moonlit']));
  // A person answers for the game and signs its Bible: no build task starts before that.
  fs.mkdirSync(path.join(S, '.studio'), { recursive: true });
  fs.writeFileSync(path.join(S, '.studio', 'round.json'), JSON.stringify(ROUND));
  step('the intake', run(process.execPath, ['harness/intake.mjs', '--answers', 'studio/templates/intake-example.json'], S));
  step('the Game Bible', run(process.execPath, ['harness/bible.mjs', 'interview', '--answers', '.studio/round.json', '--by', 'Robin'], S));
  step('its signature', run(process.execPath, ['harness/bible.mjs', 'interview', '--sign', '--by', 'Robin'], S));
  git('add', '-A');
  step('the first commit (the new game and its goldens)', git('commit', '-qm', 'Moonlit: the new game', '-m', 'Golden-Reason: the first goldens of a new game'));

  // 3. One small task, done by the scripted rehearsal agent.
  const a = npm(['task', '--', 'add', 'Docs: a rehearsal note for Moonlit', '--role', 'builder', '--priority', 'P0', ...ON_THE_STUDIO]);
  const idA = idOf(a);
  if (!idA) fail('task add gave no id', a);
  git('add', '-A'); git('commit', '-qm', 'board');
  const reh = npm(['rehearse', '--', '--tasks', '1']);
  if (!/1 started, 1 done, 0 handed back/.test(out(reh)) || !new RegExp(`takes ${idA}\\b`).test(out(reh))) fail(`the rehearsal agent did not finish ${idA}`, reh);
  if (!new RegExp(`\\b${idA}\\b`).test(read('studio/DONE.md')) || !fs.existsSync(path.join(S, 'docs', 'rehearsal'))) fail(`${idA} is not done on the board, or the rehearsal left no work`);
  console.log(`[fresh-studio] ok: the rehearsal agent did ${idA} (zero tokens)`);
  git('add', '-A'); git('commit', '-qm', 'rehearsal work');

  // 4. A task built in a lane copy through the real launcher, queued, and landed by the real train command.
  const builder = path.join(T, 'builder.mjs');
  fs.writeFileSync(builder, BUILDER);
  const b = npm(['task', '--', 'add', 'Docs: a note from a lane', '--role', 'builder', '--priority', 'P0', '--lane', 'docs/notes', ...ON_THE_STUDIO]);
  const idB = idOf(b);
  if (!idB) fail('task add (lane) gave no id', b);
  git('add', '-A'); git('commit', '-qm', 'board');
  const agent = run(process.execPath, ['harness/agent.mjs', 'start', '--attach', '--role', 'builder', '--agent', 'builder-a', '--task', idB, '--model', 'scripted'], S,
    { STUDIO_BUILDER_CMD: `node "${fwd(builder)}" {agent} {task}` });
  if (agent.status !== 0 || !/queued/.test(out(npm(['task', '--', 'train', 'status'])) + out(agent))) fail(`the lane for ${idB} was not queued for the train`, agent);
  // No supervisor runs, so the lane's own task done must have started the train, detached. Wait for it.
  const landed = () => git('cat-file', '-e', 'main:docs/notes/moonlit.md').status === 0 && new RegExp(`\\b${idB}\\b`).test(read('studio/DONE.md'));
  for (const until = Date.now() + 240000; !landed() && Date.now() < until;) Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 1000);
  if (!landed()) {
    const runs = path.join(S, '.studio', 'train', 'runs');
    const newest = fs.existsSync(runs) ? fs.readdirSync(runs).map((f) => path.join(runs, f)).sort((x, y) => fs.statSync(y).mtimeMs - fs.statSync(x).mtimeMs)[0] : null;
    fail(`the train that task done starts did not land ${idB} in 4 minutes\n${newest ? fs.readFileSync(newest, 'utf8').split('\n').slice(-12).join('\n') : '(no train run log)'}\n${read('.studio/train/daemon.log').split('\n').slice(-8).join('\n')}\n${out(npm(['task', '--', 'train', 'status']))}`);
  }
  console.log(`[fresh-studio] ok: ${idB} was built in a lane, landed on main by the train its own task done started, and is done`);
} catch (e) {
  error = e;
} finally {
  try { fs.rmSync(T, { recursive: true, force: true, maxRetries: 8, retryDelay: 500 }); } catch { /* left in the temp folder */ }
}
const secs = Math.round((Date.now() - t0) / 1000);
if (error) {
  console.error(`[fresh-studio] FAIL ${error.message}`);
  process.exit(1);
}
console.log(`[fresh-studio] PASS a studio from nothing: new-studio, setup, new-game, a rehearsal task, and a lane landed on main by the train (${secs} s)`);
