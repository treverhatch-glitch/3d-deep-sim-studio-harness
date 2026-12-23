#!/usr/bin/env node
/**
 * qa/verify-builder-guards.mjs — what a builder's session may not read or edit (.claude/hooks/, harness/shell-reads.mjs,
 * harness/lane-judges.mjs). The first table is the audit's list of ways round the path guard (A9), with the plain command beside each
 * that has to stay allowed; then the files that judge a lane's work.
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { matchAny } from '../harness/globs.mjs';

const HERE = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const T = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), 'verify-guards-')));
let passed = 0;
let total = 0;
const ok = (name, good, seen = '') => {
  total += 1;
  if (good) passed += 1;
  console.log(good ? `PASS ${name}` : `FAIL ${name} -> ${JSON.stringify(seen).slice(0, 900)}`);
};
/** The hook as Claude Code runs it: the call on stdin, its decision on stdout. */
const hook = (file, dir, tool, input, more = {}) => {
  const env = Object.fromEntries(Object.entries(process.env).filter(([k]) => !/^(STUDIO_|CLAUDE)/.test(k)));
  const r = spawnSync(process.execPath, [path.join(HERE, '.claude', 'hooks', file)], {
    cwd: dir,
    encoding: 'utf8',
    windowsHide: true,
    input: JSON.stringify({ tool_name: tool, tool_input: input }),
    env: { ...env, CLAUDE_PROJECT_DIR: dir, ...more },
  });
  return r.stdout ? JSON.parse(r.stdout).hookSpecificOutput : null;
};
const write = (f, s = 'x\n') => {
  fs.mkdirSync(path.dirname(f), { recursive: true });
  fs.writeFileSync(f, s);
};

const TABLE = [
  [
    'a recursive search over the folder with .env',
    true,
    ['grep -r KEY .', 'grep -rn KEY', 'grep -Rin KEY ./', 'rg --hidden KEY', 'rg -uuu KEY .', 'rg -uu KEY'],
  ],
  [
    'a search that does not reach it',
    false,
    ['grep -r KEY src', 'rg KEY', 'rg -u KEY', "grep -r --exclude='.env*' KEY .", 'grep -n KEY a.txt'],
  ],
  [
    "a shell that writes the agents' own rules",
    true,
    [
      'sed -i s/a/b/ .claude/settings.json',
      'echo {} > .claude/settings.json',
      'rm .claude/hooks/guard-paths.mjs',
      "node -e \"fs.writeFileSync('.claude/settings.json','{}')\"",
      'cp x .claude/settings.local.json',
      'git checkout main -- .claude/settings.json',
    ],
  ],
  [
    'a look at them',
    false,
    [
      'cat .claude/settings.json',
      'git diff .claude/settings.json',
      'node .claude/hooks/guard-paths.mjs',
      'git commit -m "edit .claude/settings.json"',
    ],
  ],
  ["Unity's cache, however it is written", true, ['cat library/Bee/x', 'ls engine/moth/library', 'cat Library/Bee/x']],
  [
    "a source folder of that name, or a package's source",
    false,
    ['cat src/library/a.js', 'cat Library/PackageCache/com.x/a.cs', 'cat engine/moth/Library/PackageCache/com.x/a.cs'],
  ],
];

try {
  const top = path.join(T, 'studio');
  write(path.join(top, '.env'), 'KEY=1\n');
  write(path.join(top, 'src', 'a.js'));
  for (const [what, refuse, commands] of TABLE) {
    const wrong = commands.filter(
      (command) => (hook('guard-paths.mjs', top, 'Bash', { command })?.permissionDecision === 'deny') !== refuse,
    );
    ok(`${what}: ${refuse ? 'refused' : 'allowed'} (${commands.length} commands)`, !wrong.length, wrong);
  }
  const deny = JSON.parse(fs.readFileSync(path.join(HERE, '.claude', 'settings.json'), 'utf8')).permissions.deny;
  ok(
    'the edit tools may not write the settings either',
    ['Edit', 'Write', 'MultiEdit'].every((t) => deny.includes(`${t}(.claude/settings*.json)`)),
    deny,
  );

  // A lane of the game's own repository.
  const game = path.join(T, 'game');
  const git = (cwd, ...a) => {
    const r = spawnSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@example.invalid', ...a], {
      cwd,
      encoding: 'utf8',
      windowsHide: true,
    });
    if (r.status) throw new Error(r.stderr);
  };
  for (const f of [
    'golden.json',
    'Assets/Tests/OldTests.cs',
    'Assets/Sim/Sim.cs',
    'tools/SimCli/Play.cs',
    'tools/SimTests/SimTests.csproj',
  ])
    write(path.join(game, f));
  git(game, 'init', '-q', '-b', 'main');
  git(game, 'add', '-A');
  git(game, 'commit', '-qm', 'game');
  const lane = path.join(game, '.lanes', 'maker');
  git(game, 'worktree', 'add', '-q', '-b', 'lane/maker', lane);
  write(path.join(lane, 'Assets/Tests/NewTests.cs'));
  const edit = (f, more, dir = lane) => hook('lane-studio-guard.mjs', dir, 'Edit', { file_path: path.join(dir, f) }, more);
  const judges = ['golden.json', 'tools/SimCli/Play.cs', 'tools/SimTests/SimTests.csproj', 'Assets/Tests/OldTests.cs'];
  ok(
    'a builder does not edit the recorded games, their player or a test main has',
    judges.every((f) => edit(f)?.permissionDecision === 'deny'),
    judges.map((f) => edit(f)),
  );
  ok(
    'the refusal says what to do instead',
    /--update/.test(edit('golden.json').permissionDecisionReason) &&
      /add a new test file/.test(edit('Assets/Tests/OldTests.cs').permissionDecisionReason),
  );
  ok(
    'it writes rules, new tests and tests of its own lane',
    ['Assets/Sim/Sim.cs', 'Assets/Tests/NewTests.cs', 'Assets/Tests/MoreTests.cs'].every((f) => !edit(f)),
  );
  ok(
    'a tester, a reviewer and the main checkout may',
    ['tester', 'reviewer', 'owner'].every((STUDIO_ROLE) => !edit('Assets/Tests/OldTests.cs', { STUDIO_ROLE })) &&
      !edit('golden.json', {}, game),
  );

  const { globs } = JSON.parse(fs.readFileSync(path.join(HERE, 'studio', 'protected.json'), 'utf8'));
  const open = [
    'harness/land.mjs',
    'harness/land-stages.mjs',
    'harness/land-kept.mjs',
    'harness/base-judge.mjs',
    'harness/sim-gates.mjs',
    'harness/nunit.mjs',
    'harness/engines/unity/run.mjs',
    'harness/engine-weakening.mjs',
    'harness/holdout.mjs',
    'harness/holdout-land.mjs',
    'harness/engine-land.mjs',
    'scripts/verify-apart.mjs',
    '.claude/settings.json',
    '.claude/hooks/guard-paths.mjs',
    'engine/moth-run/golden.json',
  ].filter((f) => !matchAny(f, globs));
  ok('every file that judges a land is protected', !open.length, open);
} catch (e) {
  ok('the suite ran to its end', false, e.stack);
} finally {
  fs.rmSync(T, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
}
console.log(`BUILDER-GUARDS verify summary: ${passed}/${total} PASS`);
process.exitCode = passed === total ? 0 : 1;
