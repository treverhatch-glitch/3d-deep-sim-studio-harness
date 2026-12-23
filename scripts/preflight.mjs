#!/usr/bin/env node
/**
 * scripts/preflight.mjs — is this studio ready to work by itself? Every row says what is wrong and what to do.
 *   npm run preflight                 look only
 *   npm run preflight -- --fix        also: the git hooks, .env, the rules file, copies that ended sessions left; and freeze the harness,
 *                                     so an agent's commit to it is refused (.studio/harness-frozen)
 *   npm run preflight -- --quick      without running the gates
 */
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { launchableRoles } from '../harness/agent.mjs';
import { readBible } from '../harness/bible.mjs';
import { readStop } from '../harness/board.mjs';
import { clean } from '../harness/clean.mjs';
import { identityLines } from '../harness/dotenv.mjs';
import { engineBin, readTrack } from '../harness/engine.mjs';
import { REPO_ROOT } from '../harness/event.mjs';
import { readJson } from '../harness/fsafe.mjs';
import { checkGameConfigFile } from '../harness/game-config-check.mjs';
import { activeGame, isTemplateGame } from '../harness/game.mjs';
import { git, gitOut, onPath } from '../harness/helpers.mjs';
import { diskFloorGb, freeDiskGb, freeRamGb, totalRamGb } from '../harness/machine.mjs';
import { CLAUDE_MD, describeMode, readMode, SCOPES } from '../harness/mode.mjs';
import { dayLimits } from '../harness/money.mjs';
import { worktreeSupport } from '../harness/worktree.mjs';

const FIX = process.argv.includes('--fix');
const at = (...p) => path.join(REPO_ROOT, ...p);
const rows = [];
const row = (state, label, fix = '') => rows.push({ state, label, fix });
const ok = (good, label, fix, bad = 'fail') => row(good ? 'ok' : bad, label, good ? '' : fix);
const node = (...args) => spawnSync(process.execPath, args, { cwd: REPO_ROOT, encoding: 'utf8', windowsHide: true });

const [major, minor] = process.versions.node.split('.').map(Number);
ok(major > 22 || (major === 22 && minor >= 3), `Node ${process.versions.node}`, 'install Node 22.3 or newer');
ok(fs.existsSync(at('node_modules')), 'The packages are installed', 'npm install');
ok(
  gitOut(REPO_ROOT, 'rev-parse', '--is-inside-work-tree') === 'true',
  'This folder is a git checkout',
  'git clone the studio, or git init here',
);
const hooked = () => gitOut(REPO_ROOT, 'config', 'core.hooksPath') === 'scripts/hooks';
if (FIX && !hooked()) node('scripts/install-hooks.mjs');
ok(hooked(), 'The git hooks are on (secrets, locks, protected files)', 'run with --fix');
const lanes = worktreeSupport();
ok(lanes.ok, 'Each agent works in a copy of its own', lanes.why, 'warn');

const env = at('.env');
if (FIX && !fs.existsSync(env) && fs.existsSync(at('.env.example'))) fs.copyFileSync(at('.env.example'), env);
ok(fs.existsSync(env), '.env is there', 'run with --fix (it copies .env.example)');
ok(git(REPO_ROOT, 'ls-files', '--error-unmatch', '.env').status !== 0, '.env is not in git', 'git rm --cached .env: it holds keys');
const ids = fs.existsSync(env) ? identityLines(fs.readFileSync(env, 'utf8')) : [];
ok(
  !ids.length,
  '.env names no session',
  `remove ${ids.map((x) => x.key).join(', ')}: they belong to a session and are ignored in .env`,
  'warn',
);

const game = activeGame();
ok(!isTemplateGame(game.name), `The game: ${game.name || 'none yet'}`, 'npm run new-game <name>', 'warn');
const config = checkGameConfigFile(REPO_ROOT);
if (config) {
  ok(!config.errors.length, 'studio/game.json holds only settings the harness reads', config.errors.slice(0, 5).join('; '));
  for (const w of config.warnings.slice(0, 5)) row('warn', 'studio/game.json', w);
}
const bible = readBible();
ok(
  bible?.signed,
  `The Game Bible ${bible ? (bible.signed ? 'is signed' : 'is not signed') : 'does not exist yet'}`,
  bible ? 'npm run bible -- check, then sign' : 'npm run bible -- intake',
  'warn',
);
const track = readTrack();
if (track) {
  const bin = engineBin(track.engine);
  ok(
    fs.existsSync(bin) || onPath(bin),
    `${track.label} can be started`,
    `set STUDIO_UNITY in .env to the editor's full path (${bin} is not found)`,
    'warn',
  );
  ok(onPath(process.env.STUDIO_DOTNET || 'dotnet'), "The .NET SDK plays the game's rules", 'install .NET 8, or set STUDIO_DOTNET');
}

ok(
  launchableRoles(['builder']).length,
  'A builder can be started',
  'install Claude Code (claude) and sign in, or set STUDIO_AGENT_TOOL',
  'warn',
);
const day = dayLimits();
ok(
  day.usd || day.tokens,
  `A day may cost ${day.usd ? `$${day.usd}` : 'any amount'} and ${day.tokens ? `${day.tokens / 1e6} million tokens` : 'any number of tokens'}`,
  'set dayUsd or dayTokens in studio/budget.json',
  'warn',
);
ok(freeDiskGb() > diskFloorGb(), `${freeDiskGb()} GB of disk is free`, `free some: nothing new starts under ${diskFloorGb()} GB`);
row('ok', `${freeRamGb()} of ${totalRamGb()} GB of memory is free`);

const mode = readMode();
const claudeMd = fs.existsSync(at('CLAUDE.md')) ? fs.readFileSync(at('CLAUDE.md'), 'utf8') : '';
if (FIX && claudeMd !== CLAUDE_MD[mode.scope] && Object.values(CLAUDE_MD).includes(claudeMd))
  fs.writeFileSync(at('CLAUDE.md'), CLAUDE_MD[mode.scope]);
ok(
  claudeMd.includes(CLAUDE_MD[mode.scope].trim()) || FIX,
  describeMode(mode),
  `CLAUDE.md does not load the rules of ${SCOPES[mode.scope]}: run with --fix`,
  'warn',
);
const frozen = at('.studio', 'harness-frozen');
if (FIX && !fs.existsSync(frozen)) {
  fs.mkdirSync(path.dirname(frozen), { recursive: true });
  fs.writeFileSync(frozen, `${gitOut(REPO_ROOT, 'rev-parse', 'HEAD')}\n`);
}
ok(fs.existsSync(frozen), "The harness is frozen: an agent's commit to it is refused", 'run with --fix', 'warn');
const left = clean({ apply: FIX }).removed;
if (left.length)
  row(
    FIX ? 'ok' : 'warn',
    `${left.length} thing(s) that ended work left behind${FIX ? ' are gone' : ''}`,
    FIX ? '' : 'npm run studio -- clean',
  );
const stop = readStop();
ok(!stop, 'The studio is not stopped', `it was stopped by ${stop?.by}: npm run studio -- resume --by <name>`, 'warn');
const [pkg, lock] = ['package.json', 'package-lock.json'].map((f) => readJson(at(f), {})?.version);
ok(pkg === lock, 'package-lock.json has the version of package.json', 'npm install, and commit package-lock.json', 'warn');

if (!process.argv.includes('--quick')) {
  const r = spawnSync(process.execPath, [at('scripts', 'run-gates.mjs'), '--no-detach', '--required-only'], {
    cwd: REPO_ROOT,
    encoding: 'utf8',
    windowsHide: true,
  });
  ok(
    r.status === 0,
    'Every required gate passes',
    `${r.stdout}${r.stderr}`
      .split('\n')
      .filter((l) => /^\[gates\] (FAIL|NOT RUN)/.test(l))
      .join('; ') || 'npm run verify',
  );
}
for (const r of rows)
  console.log(`${{ ok: '  ok  ', warn: ' WARN ', fail: ' FAIL ' }[r.state]} ${r.label}${r.fix ? `\n         ${r.fix}` : ''}`);
const bad = rows.filter((r) => r.state === 'fail').length;
console.log(bad ? `\n${bad} thing(s) to fix before the studio works by itself.` : '\nReady: npm run studio -- start');
process.exitCode = bad ? 1 : 0;
