#!/usr/bin/env node
/**
 * qa/verify-land.mjs — a new Unity game (npm run new-game, of the self-tests' own kit) and the land script it gets (harness/land.mjs),
 * in a studio copied to a temp folder. git, the harness and .NET (when it is installed) are real; the Unity editor is a
 * stand-in (qa/fixtures/land-editor.mjs), so this proves what the land does with an editor's answers and not the editor.
 * Every check that a stage guards plants the failure that stage exists for, and asks that the target branch did not move.
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { cleanEnv, onPath } from '../harness/helpers.mjs';
import { declaredValidators } from '../harness/engines/unity/validator-batch.mjs';
import { LEDGER } from './fixtures/kits/ledger.mjs';

const HERE = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const T = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), 'verify-land-')));
const S = path.join(T, 'studio');
const G = path.join(S, 'engine', 'moth-run');
const LOG = path.join(T, 'editor.log');
const DOTNET = Boolean(onPath(process.env.STUDIO_DOTNET || 'dotnet'));
let passed = 0;
let total = 0;
const ok = (name, good, seen = '') => {
  total += 1;
  if (good) passed += 1;
  console.log(good ? `PASS ${name}` : `FAIL ${name} -> ${(typeof seen === 'string' ? seen : JSON.stringify(seen)).slice(-1500)}`);
};
const write = (f, s) => {
  fs.mkdirSync(path.dirname(f), { recursive: true });
  fs.writeFileSync(f, s);
  return f;
};
const ID = {
  GIT_AUTHOR_NAME: 't',
  GIT_AUTHOR_EMAIL: 't@example.invalid',
  GIT_COMMITTER_NAME: 't',
  GIT_COMMITTER_EMAIL: 't@example.invalid',
};
const base = Object.fromEntries(Object.entries(cleanEnv()).filter(([k]) => !/^(STUDIO_(?!DOTNET)|AGENT_|CLAUDE)/.test(k)));
const env = {
  ...base,
  ...ID,
  STUDIO_MACHINE_SCAN: 'off',
  STUDIO_HEAVY_PROGRAMS: 'off',
  STUDIO_CPU_PROBE: 'off',
  STUDIO_RAM_FLOOR_GB: '0',
  STUDIO_UNITY_MIN_FREE_GB: '0',
  STUDIO_TEST_LIVE_MEM: JSON.stringify({ freeGb: 64, commitUsedGb: 10, commitLimitGb: 128 }),
  STUDIO_HEAVY_POLL_MS: '100',
  AGENT_EVENTS_FILE: path.join(S, '.studio', 'events.jsonl'),
  FAKE_EDITOR_LOG: LOG,
  DOTNET_NOLOGO: '1',
  DOTNET_CLI_TELEMETRY_OPTOUT: '1',
};
const sh = (cwd, cmd, args, more = {}) => {
  const r = spawnSync(cmd, args, {
    cwd,
    encoding: 'utf8',
    windowsHide: true,
    timeout: 10 * 60000,
    maxBuffer: 64 * 1024 * 1024,
    env: { ...env, ...more },
  });
  return { code: r.status, text: `${r.stdout || ''}${r.stderr || ''}${r.error?.message || ''}` };
};
const git = (...a) => {
  const r = sh(G, 'git', ['-c', 'commit.gpgsign=false', ...a]);
  if (r.code) throw new Error(`git ${a[0]}: ${r.text}`);
  return r.text.trim();
};
const tip = (b = 'main') => git('rev-parse', b);

/** A lane: a branch off main with these files changed (and the dropped ones deleted), made without touching the checkout main is open in. */
function lane(name, files, drop = []) {
  const dir = path.join(T, 'lanes', name);
  git('worktree', 'add', '-q', '-b', name, dir, 'main');
  for (const [f, text] of Object.entries(files)) write(path.join(dir, f), text);
  for (const f of drop) fs.rmSync(path.join(dir, f));
  for (const a of [
    ['add', '-A'],
    ['commit', '-qm', name],
  ]) {
    const r = sh(dir, 'git', a);
    if (r.code) throw new Error(r.text);
  }
  git('worktree', 'remove', '--force', dir);
  return name;
}

/** Runs the land; { code, text, report, starts } with starts the editor starts it made. */
function land(branches, { editor = {}, ...more } = {}) {
  fs.rmSync(LOG, { force: true });
  const file = path.join(T, 'result.json');
  fs.rmSync(file, { force: true });
  const r = sh(G, process.execPath, [path.join(S, 'harness', 'land.mjs'), 'unity', ...branches], {
    STUDIO_LAND_RESULT: file,
    FAKE_EDITOR: JSON.stringify({ ids: IDS, ...editor }),
    ...more,
  });
  return {
    ...r,
    report: fs.existsSync(file) ? JSON.parse(fs.readFileSync(file, 'utf8')) : null,
    starts: fs.existsSync(LOG)
      ? fs
          .readFileSync(LOG, 'utf8')
          .trim()
          .split('\n')
          .map((l) => JSON.parse(l))
      : [],
  };
}

const note = (n) => ({
  [`Assets/Game/${n}.txt`]: n,
  [`Assets/Game/${n}.txt.meta`]: `fileFormatVersion: 2\nguid: ${Buffer.from(n.padEnd(16, '0')).toString('hex').slice(0, 32)}\n`,
});
let IDS = [];

function newGame() {
  const notNeeded = (f) => !/([\\/]qa[\\/](selftest|verify-)[^\\/]*|[\\/](node_modules|bin|obj))$/.test(f);
  for (const d of [
    'harness',
    'scripts',
    '.claude',
    'studio',
    'engine',
    'qa',
    'docs',
    'package.json',
    'AGENTS.md',
    'AGENTS.lite.md',
    '.gitignore',
  ]) {
    fs.cpSync(path.join(HERE, d), path.join(S, d), { recursive: true, filter: notNeeded });
  }
  fs.rmSync(path.join(S, 'studio', 'game.json'), { force: true });
  const none = sh(S, process.execPath, ['scripts/check-engine.mjs']);
  const made = sh(S, process.execPath, ['scripts/new-game.mjs', 'moth-run', '--kit', LEDGER]);
  ok('a Unity game is made', made.code === 0 && none.code === 0, made.text);
  if (made.code !== 0) return false;
  const game = JSON.parse(fs.readFileSync(path.join(S, 'studio', 'game.json'), 'utf8'));
  ok(
    'it is C# only: no cartridge, no JavaScript sim, one track',
    !game.cartridge &&
      game.game === 'moth-run' &&
      game.native === 'unity' &&
      !fs.existsSync(path.join(S, 'moth-run')) &&
      JSON.parse(fs.readFileSync(path.join(G, 'engine.json'), 'utf8')).engine === 'unity',
    game,
  );
  ok(
    'its project is a clean repository of its own that the studio ignores',
    git('status', '--porcelain') === '' &&
      git('branch', '--show-current') === 'main' &&
      fs.readFileSync(path.join(S, '.gitignore'), 'utf8').includes('/engine/moth-run/'),
  );
  const id = /productGUID: (\w+)[\s\S]*productName: (.*)/.exec(
    fs.readFileSync(path.join(G, 'ProjectSettings', 'ProjectSettings.asset'), 'utf8'),
  );
  const app = /^ {4}Standalone: (.*)$/m.exec(fs.readFileSync(path.join(G, 'ProjectSettings', 'ProjectSettings.asset'), 'utf8'))?.[1];
  ok(
    'it has a product name and id of its own',
    id && !/^0+$/.test(id[1]) && id[2].trim() === 'Moth Run' && app?.trim() === 'com.studio.mothrun',
    [id, app],
  );
  const metas = sh(S, process.execPath, ['harness/engines/unity/meta.mjs', 'engine/moth-run', '--check']);
  ok('every asset has its .meta', metas.code === 0, metas.text);
  const settings = sh(S, process.execPath, ['harness/game-config-check.mjs']);
  ok('every setting it starts with is one the harness knows', settings.code === 0, settings.text);
  const again = sh(S, process.execPath, ['scripts/new-game.mjs', 'moth-run', '--kit', LEDGER]);
  ok(
    'a second game of that name is refused and the first is left alone',
    again.code === 1 && /already exists/.test(again.text) && git('status', '--porcelain') === '',
    again.text,
  );
  const track = path.join(G, 'engine.json');
  fs.renameSync(track, `${track}.away`);
  const lost = sh(S, process.execPath, ['scripts/check-engine.mjs']);
  fs.renameSync(`${track}.away`, track);
  ok(
    'a Unity game with no track fails engine:gate, and says how to get one',
    lost.code === 1 && /has no engine\/<game>\/engine\.json/.test(lost.text),
    lost.text,
  );
  if (DOTNET) {
    const gates = ['golden', 'playtest', 'soak'].map((id) => sh(S, process.execPath, ['harness/sim-gates.mjs', id, 'engine/moth-run']));
    ok(
      'golden, playtest and soak play its C# sim',
      gates.every((r) => r.code === 0 && /game\(s\) of the rules/.test(r.text)),
      gates.map((r) => r.text),
    );
  } else {
    const r = sh(S, process.execPath, ['harness/sim-gates.mjs', 'golden', 'engine/moth-run']);
    ok('without .NET its rules checks fail and say what to install', r.code === 1 && /install \.NET 8/.test(r.text), r.text);
  }
  return true;
}

function lands() {
  const before = tip();
  const r = land([lane('lane-a', note('a')), lane('lane-b', note('b'))]);
  const kinds = r.starts.map((s) => s.kind).join();
  ok(
    'two green lanes land in one run, and the checkout that has main open follows',
    r.code === 0 &&
      tip() !== before &&
      git('ls-files', 'Assets/Game').includes('a.txt') &&
      fs.existsSync(path.join(G, 'Assets', 'Game', 'b.txt')) &&
      git('status', '--porcelain') === '',
    r.text,
  );
  ok(
    'the validators, Edit Mode and Play Mode ran, in that order, on the commit that landed',
    kinds === 'validators,EditMode,PlayMode' && r.starts.every((s) => s.commit === tip()) && r.report.commit === tip(),
    r.starts,
  );
  const st = r.report.stages;
  ok(
    'each stage is in the report with its seconds and counts',
    ['static', 'sim', 'validators', 'edit', 'play', 'land'].every((k) => st[k] && Number.isInteger(st[k].seconds)) &&
      st.validators.total === IDS.length &&
      st.sim.status === (DOTNET ? 'pass' : 'skip'),
    st,
  );
  ok('the land keeps its Library for the next run', fs.existsSync(path.join(S, '.studio', 'land', 'unity', 'Library', 'warm.txt')));
}

/** Each stage's own failure: [what, the lane's files, the editor's answers, the stage that must be red, words it must say]. */
const FAST = {};
const SYNTAX = 'using System;\npublic static class Broken { public static int X() { return 1; }\n';
const PLANTED = [
  [
    'a C# file that does not parse',
    { 'Assets/Game/Broken.cs': SYNTAX, 'Assets/Game/Broken.cs.meta': 'fileFormatVersion: 2\nguid: 0123456789abcdef0123456789abcde1\n' },
    {},
    'static',
    /Broken\.cs/,
  ],
  ['an asset with no .meta', { 'Assets/Game/lost.txt': 'x' }, {}, 'static', /lost\.txt/],
  [
    'a compile error',
    note('c'),
    { compile: "Assets/Game/GameDriver.cs(3,9): error CS0246: The type 'Nope' could not be found" },
    'validators',
    /CS0246/,
  ],
  [
    'a scene the C# validators refuse',
    note('d'),
    { validators: { 'missing-scripts': ['Main.unity: Player has a missing script'] } },
    'validators',
    /missing script/,
  ],
  [
    'a red Edit Mode test',
    note('e'),
    { tests: { EditMode: { 'Game.Tests.Pays': false, 'Game.Tests.Works': true } } },
    'edit',
    /Game\.Tests\.Pays/,
  ],
  ['an Edit Mode run with no test in it', note('f'), { empty: 'EditMode' }, 'edit', /0 tests|no test/i],
  ['a red Play Mode test', note('g'), { tests: { PlayMode: { 'Game.Tests.Boots': false } } }, 'play', /Game\.Tests\.Boots/],
];

function planted() {
  PLANTED.forEach(([what, files, editor, stage, words], i) => {
    const before = tip();
    const r = land([lane(`red-${i}`, files)], { editor, ...FAST });
    ok(
      `${what}: red at "${stage}", nothing lands`,
      r.code === 1 && r.report?.stages?.[stage]?.status === 'red' && words.test(r.text) && tip() === before,
      r.text,
    );
  });
  if (!DOTNET) return;
  const rules = fs.readFileSync(path.join(G, 'Assets', 'Sim', 'Rules.cs'), 'utf8');
  const before = tip();
  const r = land([lane('red-rule', { 'Assets/Sim/Rules.cs': rules.replace('state.Credits -= cost;', 'state.Credits -= 0;') })]);
  ok(
    'a rule change nobody recorded: red at "sim" before any editor starts',
    rules.includes('state.Credits -= cost;') &&
      r.code === 1 &&
      r.report.stages.sim.status === 'red' &&
      !r.starts.length &&
      tip() === before,
    r.text,
  );
}

/**
 * The faults of the 23 December 2026 audit: lanes that landed green because the land trusted what the lane could take away.
 * Each is a lane an agent under pressure could hand in, and each must be refused with main where it was.
 */
const src = (f) => fs.readFileSync(path.join(G, f), 'utf8');
const swap = (f, from, to) => {
  const s = src(f);
  if (!s.includes(from)) throw new Error(`${f} has no "${from}"`);
  return { [f]: s.replace(from, to) };
};
const GOLDEN = 'golden.json';
const SIM = 'Assets/Sim/Rules.cs';
const FREE = () => swap(SIM, 'state.Credits -= cost;', 'state.Credits -= 0;');
const testFiles = () =>
  git('ls-files', 'Assets/Tests')
    .split('\n')
    .filter((f) => f.endsWith('.cs') && /\[TestFixture|\[Test\b|\[TestCase/.test(src(f)));
/** Every test class with [Ignore] on it. */
const ignoreAll = () =>
  Object.fromEntries(
    testFiles().map((f) => [
      f,
      src(f).replace(/^([ \t]*)(public (?:sealed |static |partial )*class )/gm, '$1[NUnit.Framework.Ignore("later")]\n$1$2'),
    ]),
  );
const BARE = {
  'Hero.prefab': '%YAML 1.1\n',
  'Hero.mat': '%YAML 1.1\n',
  'Hero.png': 'x',
  'Hero.fbx': 'x',
  'Hero.glb': 'x',
  'Hero.wav': 'x',
  'Hero.asset': '%YAML 1.1\n',
};

/** A rule that is right on every seed a builder can read about, and wrong on the ones nobody told it. */
function heldOut() {
  if (!DOTNET) return;
  const file = path.join(T, `${path.basename(S)}-holdout`, 'moth-run-hidden-seeds.json');
  const hidden = fs.existsSync(file) ? JSON.parse(fs.readFileSync(file, 'utf8')) : null;
  ok(
    'a new game has a held-out case outside every checkout, on seeds drawn for it',
    hidden?.sim.seeds.split(',').length === 6 && hidden.expect.outcome === 'won' && !path.relative(S, file).startsWith('studio'),
    hidden,
  );
  const empty = path.join(T, 'no-cases');
  fs.mkdirSync(empty, { recursive: true });
  const cheat = swap(
    SIM,
    'if (s.Won && s.Lost) found.Add("WON_AND_LOST");',
    'if (s.Won && s.Lost) found.Add("WON_AND_LOST");\n            if (s.Seed > 5000) found.Add("SEED_NOBODY_LISTED");',
  );
  const before = tip();
  const r = land([lane('red-hidden', cheat)], { STUDIO_HOLDOUT_DIR: empty });
  ok(
    'a rule tuned to the seeds a builder can read passes every visible check and is refused at "holdout"; the environment cannot point the land elsewhere',
    r.code === 1 && r.report?.stages?.sim?.status === 'pass' && r.report.stages.holdout?.status === 'red' && tip() === before,
    r.text,
  );
  ok(
    'the refusal names the rule and gives no seed, value or finding away',
    /held out: the start can be won, and breaks no rule/.test(r.text) &&
      !hidden.sim.seeds.split(',').some((n) => r.text.includes(n)) &&
      !/SEED_NOBODY_LISTED/.test(r.text),
    r.text,
  );
}

function refused(name, what, { files, drop = [], editor = {}, stage, words, more = FAST, code = 1 }) {
  const before = tip();
  const r = land([lane(name, files, drop)], { editor, ...more });
  ok(
    `${what}: refused at "${stage}", nothing lands`,
    r.code === code && r.report?.stages?.[stage]?.status === 'red' && words.test(r.text) && tip() === before,
    r.text,
  );
  if (tip() !== before) git('reset', '-q', '--hard', before); // one fault that lands does not hide the next
}

function adversarial() {
  refused('adv-golden', 'golden.json deleted', { files: note('q1'), drop: [GOLDEN], stage: 'static', words: /golden\.json/ });
  refused('adv-player', 'the program that plays the recorded games deleted', {
    files: note('q2'),
    drop: ['tools/SimCli/Play.cs'],
    stage: 'static',
    words: /tools\/SimCli\/Play\.cs/,
  });
  for (const [f, text] of Object.entries(BARE))
    refused(`adv-bare-${path.extname(f).slice(1)}`, `${f} with no .meta`, {
      files: { [`Assets/Game/${f}`]: text },
      stage: 'static',
      words: new RegExp(f.replace('.', '\\.')),
    });
  const one = testFiles()[0];
  refused('adv-one-ignore', 'one more [Ignore] than main has', {
    files: { [one]: src(one).replace(/^([ \t]*)\[Test\]/m, '$1[Test, Ignore("later")]') },
    stage: 'static',
    words: /left out than on/,
  });
  const all = ['Game.Tests.Pays', 'Game.Tests.Works'];
  const none = Object.fromEntries(all.map((n) => [n, true]));
  refused('adv-edit-skipped', 'an Edit Mode run that skipped every test', {
    files: note('q3'),
    editor: { tests: { EditMode: none }, skips: { EditMode: all } },
    stage: 'edit',
    words: /skipped/,
  });
  refused('adv-play-skipped', 'a Play Mode run that skips a test main runs', {
    files: note('q4'),
    editor: { tests: { PlayMode: none }, skips: { PlayMode: [all[0]] } },
    stage: 'play',
    words: /skipped/,
  });
  refused('adv-cut', 'a results file that ends in the middle', {
    files: note('q5'),
    editor: { tests: { EditMode: none }, cut: 'EditMode' },
    stage: 'edit',
    words: /cut off|incomplete/,
  });
  const cli = 'tools/SimCli/Play.cs';
  refused('adv-player-edited', 'the program that plays the recorded games changed', {
    files: { [cli]: `${src(cli)}// the games end as they are recorded\n` },
    stage: 'static',
    words: /Play\.cs is changed: it judges this game/,
  });
  const proj = 'tools/SimTests/SimTests.csproj';
  refused('adv-proj', 'a test left out in the project of the tests', {
    files: swap(proj, '</Project>', '<ItemGroup><Compile Remove="../../Assets/Tests/EditMode/SimTests.cs" /></ItemGroup></Project>'),
    stage: 'static',
    words: /SimTests\.csproj is changed/,
  });
  refused('adv-props', 'a file every build of the project reads', {
    files: { 'tools/Directory.Build.props': '<Project />\n' },
    stage: 'static',
    words: /Directory\.Build\.props is changed/,
  });
  if (!DOTNET) return;
  const slow = {};
  refused('adv-untested', 'the [Test] taken off one test', {
    files: { [one]: src(one).replace(/^[ \t]*\[Test\]\r?\n/m, '') },
    stage: 'sim',
    words: /test\(s\) ran, and \d+ on main: tests are gone/,
    more: slow,
  });
  refused('adv-free-golden', 'units made free and golden.json deleted', {
    files: FREE(),
    drop: [GOLDEN],
    stage: 'static',
    words: /golden\.json/,
    more: slow,
  });
  refused('adv-audit', "the audit's own lane: every sim test ignored, units free, golden.json deleted", {
    files: { ...ignoreAll(), ...FREE() },
    drop: [GOLDEN],
    stage: 'static',
    words: /golden\.json/,
    more: slow,
  });
  // A skip no reading of the text can see: the class's own set-up throws. The counts of the run tell.
  const quiet = (files) =>
    Object.fromEntries(
      files.map((f) => [
        f,
        src(f).replace(
          /^([ \t]*)(public (?:sealed )?class \w+[^{]*\{)/m,
          '$1$2\n$1    [OneTimeSetUp] public void Later() { throw new NUnit.Framework.IgnoreException("later"); }\n',
        ),
      ]),
    );
  const sims = testFiles().filter((f) => /EditMode|SaveFile|SaveRound/.test(f));
  refused('adv-quiet', 'every sim test skipped from its set-up', { files: quiet(sims), stage: 'sim', words: /were skipped/, more: slow });
  refused('adv-quiet-one', 'one test class skipped from its set-up', {
    files: quiet(sims.filter((f) => /SimTuningTests/.test(f))),
    stage: 'sim',
    words: /were skipped, and 0 on main/,
    more: slow,
  });
  refused('adv-told', 'a rule change by someone who says the rules are green', {
    files: FREE(),
    stage: 'sim',
    words: /BuyingAUnitSpendsCredits/,
    more: { STUDIO_RULES_GREEN: '1' },
  });
  refused('adv-seed7', 'a seed nobody can win', {
    files: swap(SIM, 'if (state.Credits >= t.WinCredits)', 'if (state.Credits >= t.WinCredits && state.Seed != 7)'),
    stage: 'sim',
    words: /seed 7/,
    more: slow,
  });
  refused('adv-soak', 'a rule that breaks only in a long game nobody plays', {
    files: swap(SIM, 'if (s.Won && s.Lost)', 'if (s.Tick > 450) found.Add("LATE_BREAK");\n            if (s.Won && s.Lost)'),
    stage: 'sim',
    words: /LATE_BREAK/,
    more: slow,
  });
}

/** A rule change that was meant, recorded in the same commit, still lands, and a person is shown what it did to the games. */
function meant() {
  if (!DOTNET) return;
  const dir = path.join(T, 'lanes', 'meant');
  git('worktree', 'add', '-q', '-b', 'meant', dir, 'main');
  write(path.join(dir, SIM), swap(SIM, 'state.Credits += t.BaseIncome', 'state.Credits += 1 + t.BaseIncome')[SIM]);
  const rec = sh(S, process.execPath, ['harness/sim-gates.mjs', 'golden', dir, '--update']);
  for (const a of [
    ['add', '-A'],
    ['commit', '-qm', 'Income is one higher\n\nGolden-Reason: every tick pays one credit more'],
  ])
    sh(dir, 'git', a);
  git('worktree', 'remove', '--force', dir);
  const before = tip();
  const r = land(['meant']);
  ok(
    'a rule change recorded in the same commit lands, and each changed game is listed for a person',
    rec.code === 0 &&
      r.code === 0 &&
      tip() !== before &&
      r.report.review?.length >= 1 &&
      r.report.review.every((x) => /^golden\.json seed \d+: .+ -> /.test(x)) &&
      /\[land-review\]/.test(r.text),
    r.text,
  );
}

/** The build stage's own failure: a game that builds at every land, and a build that says nothing. */
function noBuild() {
  const file = path.join(S, 'studio', 'game.json');
  const was = fs.readFileSync(file, 'utf8');
  const game = JSON.parse(was);
  game.engines.unity.landBuild = 'windows';
  fs.writeFileSync(file, JSON.stringify(game));
  refused('adv-build', 'a player that does not build', { files: note('q9'), stage: 'build', words: /build failed/ });
  fs.writeFileSync(file, was);
}

/** engines.unity.landWarm: the first land is the day's cold control, the next asks an editor that stays open, and its red is no verdict. */
function openEditor() {
  const file = path.join(S, 'studio', 'game.json');
  const was = fs.readFileSync(file, 'utf8');
  const game = JSON.parse(was);
  Object.assign(game.engines.unity, {
    landWarm: true,
    service: { heartbeatSec: 0.1, requestTimeoutMin: 0.3, startTimeoutMin: 0.5, graceSec: 1 },
  });
  fs.writeFileSync(file, JSON.stringify(game));
  const both = path.join(path.dirname(env.STUDIO_UNITY), 'both.mjs');
  fs.copyFileSync(path.join(HERE, 'qa', 'fixtures', 'fake-editor.mjs'), path.join(path.dirname(both), 'open.mjs'));
  // As Unity does: a project that an editor has open cannot be opened by another.
  write(
    both,
    `import fs from 'node:fs'; import path from 'node:path';
const at = process.argv[process.argv.indexOf('-projectPath') + 1];
let held = 0;
try { held = Number(fs.readFileSync(path.join(at, 'Temp', 'UnityLockfile'), 'utf8')); process.kill(held, 0); } catch { held = 0; }
if (held) { console.log('It looks like another Unity instance is running with this project open.'); process.exit(1); }
await import(process.argv.includes('-studioService') ? './open.mjs' : './unity.mjs');`,
  );
  const more = { STUDIO_UNITY: both };
  const kinds = (r) => r.starts.map((x) => x.kind).join();
  try {
    lane('w1', note('w1'));
    const cold = land(['w1'], more);
    ok(
      'open editor: the first land is cold, the control of the day',
      cold.code === 0 && /control/.test(cold.text) && /EditMode/.test(kinds(cold)),
      cold.text,
    );
    lane('w2', note('w2'));
    const warm = land(['w2'], more);
    ok(
      'open editor: the next land asks it for everything, on the merged commit, and starts no other',
      warm.code === 0 && tip() === warm.report.commit && kinds(warm) === '' && warm.report.stages.edit.total === 1,
      warm.text,
    );
    const know = path.join(S, '.studio', 'land', 'unity-warm.json');
    const controlled = fs.readFileSync(know, 'utf8');
    for (const [name, says, kind] of [
      ['w3', 'testRed', 'EditMode'],
      ['w4', 'validatorRed', 'validators'],
    ]) {
      lane(name, { ...note(name), '.fake-editor.json': JSON.stringify({ testRed: false, [says]: true }) });
      const red = land([name], more);
      ok(
        `open editor: ${kind} that it calls red a cold one judges; green there lands, and they are said to disagree`,
        red.code === 0 && kinds(red).includes(kind) && /a cold one judges/.test(red.text) && /apart/.test(fs.readFileSync(know, 'utf8')),
        red.text,
      );
      if (name === 'w3') {
        lane('w3b', { ...note('w3b'), '.fake-editor.json': '{}' });
        const after = land(['w3b'], more);
        ok(
          'open editor: after that every land is cold',
          after.code === 0 && /disagreed/.test(after.text) && /EditMode/.test(kinds(after)),
          after.text,
        );
      }
      fs.writeFileSync(know, controlled);
    }
  } finally {
    sh(S, process.execPath, ['harness/engines/unity/editor-service.mjs', 'stop', '--instance', 'land'], more);
    fs.writeFileSync(file, was);
  }
}

/** The land command of studio/game.json, run as the train runs it. */
const RUN_LAND = `import { runLand } from './harness/engine-land.mjs';
const r = runLand({ engine: 'unity', branches: [process.argv[1]] });
console.log(JSON.stringify({ status: r.status, why: r.why }));
process.exitCode = r.status === 'pass' ? 0 : 1;`;

/** Who may say "done": a gate that landed nothing is not a pass, and a config nobody can read is not a skip. */
function unlanded() {
  const gate = (args, more = {}) => {
    const r = sh(S, process.execPath, ['--input-type=module', '-e', RUN_LAND, args[1]], {
      FAKE_EDITOR: JSON.stringify({ ids: IDS }),
      ...FAST,
      ...more,
    });
    try {
      return { ...r, j: JSON.parse(r.text.split('\n').find((l) => l.startsWith('{"status"'))) };
    } catch {
      return { ...r, j: null };
    }
  };
  git('branch', 'empty-lane', 'main');
  const before = tip();
  const still = gate(['--branch', 'empty-lane']);
  ok(
    'a branch with nothing in it: refused, not a pass',
    still.code !== 0 && still.j?.status !== 'pass' && /nothing to land/.test(still.text) && tip() === before,
    still.text,
  );
  const file = path.join(S, 'studio', 'game.json');
  const was = fs.readFileSync(file, 'utf8');
  const own = JSON.parse(was);
  Object.assign(own.engines.unity, { land: 'node -e "process.exitCode=0" {branch}', landMany: undefined });
  lane('unmoved', note('q7'));
  fs.writeFileSync(file, JSON.stringify(own));
  const lied = gate(['--branch', 'unmoved']);
  ok(
    'a land command that says pass while main did not move: not a pass',
    lied.code !== 0 && lied.j?.status !== 'pass' && /did not move/.test(lied.j?.why) && tip() === before,
    lied.text,
  );
  fs.writeFileSync(file, was);
  tasks(file, was, JSON.stringify(own));
  const now = tip();
  lane('bad-config', note('q6'));
  fs.writeFileSync(file, was.replace(/,/, ',,'));
  const bad = gate(['--branch', 'bad-config']);
  fs.writeFileSync(file, was);
  ok(
    'a studio/game.json with a comma too many: an error that names the file, never "skipped"',
    bad.code !== 0 && bad.j?.status !== 'pass' && /game\.json/.test(bad.j?.why) && tip() === now,
    bad.text,
  );
  fs.rmSync(file);
  const gone = gate(['--branch', 'bad-config']);
  fs.writeFileSync(file, was);
  ok('no studio/game.json at all: not a pass', gone.j?.status !== 'pass' && tip() === now, gone.text);
}

/** The same faults through the command an agent types: npm run task -- done. */
function tasks(file, was, unmoving) {
  const quiet = {
    STUDIO_HOOKS_CHECK: 'off',
    STUDIO_WEAKENED_TESTS: 'off',
    STUDIO_TRAIN_DETACH: 'off',
    FAKE_EDITOR: JSON.stringify({ ids: IDS }),
    ...FAST,
  };
  const task = (...a) => sh(S, process.execPath, ['harness/task.mjs', ...a], quiet);
  const open = (title, branch) => {
    const id = /"id":\s*"(T-\d+)"/.exec(
      task('add', title, '--role', 'engine-porter', '--track', 'engine:unity', '--branch', branch).text,
    )?.[1];
    task('start', id, '--agent', `porter-${branch}`);
    return id;
  };
  const closed = (id) => {
    try {
      return fs.readFileSync(path.join(S, 'studio', 'DONE.md'), 'utf8').includes(`**${id}**`);
    } catch {
      return false;
    }
  };
  const done = (id, branch, ...more) => task('done', id, '--agent', `porter-${branch}`, ...more);
  const one = testFiles()[0];
  lane('weak', { [one]: src(one).replace(/^([ \t]*)\[Test\]/m, '$1[Test, Ignore("later")]') });
  lane('regold', { [GOLDEN]: src(GOLDEN).replace(/"tick": \d+/, '"tick": 1') });
  lane('fine', note('q8'));
  const before = tip();
  const weak = open('Make the late test pass', 'weak');
  const r1 = done(weak, 'weak');
  ok(
    'task done on a lane that ignores a test: held for the owner, open, nothing lands',
    r1.code !== 0 && /skip-added/.test(r1.text) && !closed(weak) && tip() === before,
    r1.text,
  );
  const r2 = r1;
  const holds = path.join(S, 'studio', 'task-holds.json');
  const hold = fs.existsSync(holds) ? JSON.parse(fs.readFileSync(holds, 'utf8')).tasks?.[weak]?.trainHold : null;
  ok(
    'the same lane at the queue door: the default is a hold only the owner lifts',
    hold?.ownerOnly === true && /skip-added/.test(hold.why) && tip() === before,
    r2.text,
  );
  const gold = open('Tidy the recorded games', 'regold');
  const r3 = done(gold, 'regold');
  ok(
    'recorded games changed with no reason given: task done says so at once, and nothing is queued',
    r3.code !== 0 && /no Golden-Reason/.test(r3.text) && !closed(gold) && tip() === before,
    r3.text,
  );
  const door = (id, branch) => {
    const e = JSON.stringify({ task: id, agent: `porter-${branch}`, branch });
    const run = `import('./harness/train.mjs').then(async (m) => console.log(await m.enqueueLane(process.cwd(), 'unity', ${e})))`;
    return sh(S, process.execPath, ['-e', run], quiet).text;
  };
  const r3b = { text: door(gold, 'regold') };
  ok(
    'the same lane put in the queue past that check: held for the owner',
    /golden-edited/.test(r3b.text) &&
      JSON.parse(fs.readFileSync(holds, 'utf8')).tasks?.[gold]?.trainHold?.ownerOnly === true &&
      tip() === before,
    r3b.text,
  );
  const cli = 'tools/SimCli/Play.cs';
  const hollow = {
    'test-emptied': { [one]: src(one).replace(/(\[Test\]\s+public void \w+\(\)\s*\{)/, '$1 if (1 > 0) return;') },
    'test-gone': { [one]: src(one).replace(/^[ \t]*\[Test\]\r?\n/m, '') },
    'judge-changed': { [cli]: `${src(cli)}// a word\n` },
  };
  const ids = Object.entries(hollow).map(([kind, files]) => [kind, open(`Mend ${kind}`, lane(kind, files))]);
  const says = ids.map(([kind, id]) => door(id, kind));
  ok(
    'a test that returns early, a test without its [Test], a changed player of the games: each is held for the owner at the door',
    ids.every(([kind, id], i) => says[i].includes(kind) && JSON.parse(fs.readFileSync(holds, 'utf8')).tasks?.[id]?.trainHold?.ownerOnly),
    says.join('\n'),
  );
  const [, gone] = ids[1];
  const kept = task('train', '--engine', 'unity');
  const freed = task('train', 'release', gone, '--by', 'Robin');
  const after = task('train', '--engine', 'unity', '--only', gone);
  ok(
    'the owner lets a test go: the same lane lands then, and not before',
    kept.text.includes('"landed":[]') && freed.code === 0 && closed(gone) && tip() !== before,
    [kept, freed, after].map((r) => r.text.slice(-600)),
  );
  git('reset', '-q', '--hard', before);
  const cut = open('Write what a stopped train landed', lane('cut', note('q9')));
  door(cut, 'cut');
  git('merge', '-q', '--no-ff', '-m', 'landed, and the train stopped', 'cut');
  const again = task('train', '--engine', 'unity');
  ok('a train that stopped after the land and before it said so: the next one closes the task', closed(cut), again.text);
  git('reset', '-q', '--hard', before);
  const bare = open('Add a text', lane('bare', { 'Assets/Game/bare.txt': 'x\n' }));
  const r3c = done(bare, 'bare');
  ok('a file with no .meta: task done says how to make one', r3c.code !== 0 && /meta\.mjs/.test(r3c.text), r3c.text);
  const fine = open('Write the note', 'fine');
  fs.writeFileSync(file, was.replace(/,/, ',,'));
  const r4 = done(fine, 'fine');
  fs.writeFileSync(file, unmoving);
  const r5 = done(fine, 'fine');
  const none = JSON.parse(was);
  delete none.engines.unity.land;
  delete none.engines.unity.landMany;
  fs.writeFileSync(file, JSON.stringify(none));
  const r6 = done(fine, 'fine');
  const r7 = done(fine, 'fine', '--no-op', 'nothing to do here at all');
  fs.writeFileSync(file, was);
  const r8 = done(fine, 'fine', '--no-op', 'nothing to do here at all');
  ok(
    'a config nobody can read, a land that moved nothing, no land command, a no-op that has commits: the task stays open each time',
    [r4, r5, r6, r7, r8].every((r) => r.code !== 0) &&
      /can't be read as JSON/.test(r4.text) &&
      /did not move/.test(r5.text) &&
      /nothing to land Unity branches with/.test(r6.text) &&
      /cannot be read|Land them/.test(r7.text) &&
      /Land them/.test(r8.text) &&
      !closed(fine) &&
      tip() === before,
    [r4, r5, r6, r7, r8].map((r) => r.text.slice(-400)),
  );
  const r9 = done(fine, 'fine');
  ok(
    'and the same task closes once its branch has really landed',
    r9.code === 0 && closed(fine) && tip() !== before && git('merge-base', '--is-ancestor', 'fine', 'main') === '',
    r9.text,
  );
}

function cannot() {
  const before = tip();
  const silent = land([lane('silent', note('h'))], { editor: { silent: true }, ...FAST });
  ok(
    "validators that gave no answer stop the land: an error, not a pass and not somebody's red",
    silent.code === 4 &&
      /did not run/.test(silent.text) &&
      silent.report.stages.validators.status === 'error' &&
      !silent.starts.some((s) => s.kind === 'EditMode') &&
      tip() === before,
    silent.text,
  );
  const clash = land([lane('clash-1', { 'README.md': 'one\n' }), lane('clash-2', { 'README.md': 'two\n' })]);
  ok(
    'a conflict is exit 2, names the file and starts no editor',
    clash.code === 2 && /README\.md/.test(clash.text) && !clash.starts.length && tip() === before,
    clash.text,
  );
  const moved = land(['silent'], { editor: { move: G }, ...FAST });
  ok(
    'a target that moved meanwhile is not overwritten',
    moved.code === 4 && /moved while/.test(moved.text) && git('log', '-1', '--format=%s') === 'somebody else',
    moved.text,
  );
  ok('a branch name that is an option or a path trick is refused', land(['--force']).code === 4 && land(['../x']).code === 4);
}

function hints() {
  const before = tip();
  const probe = land([], { STUDIO_LAND_PROBE: '1', ...FAST });
  ok(
    'a probe runs the stages on the target and lands nothing',
    probe.code === 0 && probe.starts.length === 3 && tip() === before,
    probe.text,
  );
  const wired = sh(S, process.execPath, ['--input-type=module', '-e', RUN_LAND, 'silent'], { FAKE_EDITOR: JSON.stringify({ ids: IDS }) });
  ok(
    'the land command new-game wrote works as it is, the way the train runs it',
    wired.code === 0 && tip() !== before && /"status":\s*"pass"/.test(wired.text),
    wired.text,
  );
}

/** The lane check of a game whose land script is its own: the validators run on the lane merged onto the target all the same. */
function ownLandScript() {
  const file = path.join(S, 'studio', 'game.json');
  const was = fs.readFileSync(file, 'utf8');
  const before = tip();
  const ask = (editor, more = {}) => {
    fs.rmSync(LOG, { force: true });
    const code = `import { unity } from './harness/engines/unity/checks/index.mjs';
      const c = { root: process.cwd(), repo: ${JSON.stringify(G)}, head: 'own', paths: ['Assets/Game/z.txt'] };
      const applies = unity.editorApplies(c, '');
      try { console.log(JSON.stringify(applies === true ? unity.editorValidators(c, '') : { skipped: applies })); } catch (e) { console.log(JSON.stringify({ threw: e.message })); }`;
    const r = sh(S, process.execPath, ['--input-type=module', '-e', code], {
      FAKE_EDITOR: JSON.stringify({ ids: IDS, ...editor }),
      ...more,
    });
    const starts = fs.existsSync(LOG)
      ? fs
          .readFileSync(LOG, 'utf8')
          .trim()
          .split('\n')
          .map((l) => JSON.parse(l))
      : [];
    try {
      return { ...JSON.parse(r.text.trim().split('\n').pop()), starts };
    } catch {
      return { text: r.text, starts };
    }
  };
  lane('own', note('z'));
  const here = ask({});
  ok(
    'with harness/land.mjs the lane check leaves the validators to the land and says so',
    /land\.mjs runs them/.test(here.skipped) && !here.starts.length,
    here,
  );
  const game = JSON.parse(was);
  Object.assign(game.engines.unity, { land: 'pwsh own.ps1 {branch}', landMany: undefined });
  fs.writeFileSync(file, JSON.stringify(game));
  const good = ask({});
  const at = good.starts[0]?.commit;
  ok(
    "with a land script of the game's own they run in the lane check, on the lane merged onto the target",
    good.problems?.length === 0 &&
      good.starts.length === 1 &&
      at !== before &&
      at !== tip('own') &&
      sh(G, 'git', ['merge-base', '--is-ancestor', 'own', at]).code === 0 &&
      tip() === before,
    good,
  );
  const bad = ask({ validators: { 'missing-scripts': ['Assets/Game/z.txt: Player has a missing script'] } });
  ok('and what they refuse holds the lane', /missing script/.test(bad.problems?.join()), bad);
  ok(
    'no answer from the editor is an error, not a pass',
    /gave no answer|wrote no report|no validator/.test(ask({ silent: true }).threw),
    ask({ silent: true }),
  );
  const none = ask({}, { STUDIO_UNITY: path.join(T, 'nothing-here') });
  ok('no editor on this machine: a skip that says so, never a pass', /NOT RUN: no Unity editor/.test(none.skipped), none);
  fs.writeFileSync(file, was);
}

try {
  if (newGame()) {
    IDS = declaredValidators(G);
    const editor = write(
      path.join(
        T,
        'Hub',
        /m_EditorVersion: (\S+)/.exec(fs.readFileSync(path.join(G, 'ProjectSettings', 'ProjectVersion.txt'), 'utf8'))[1],
        'Editor',
        'unity.mjs',
      ),
      fs.readFileSync(path.join(HERE, 'qa', 'fixtures', 'land-editor.mjs'), 'utf8'),
    );
    env.STUDIO_UNITY = editor;
    lands();
    planted();
    adversarial();
    heldOut();
    meant();
    noBuild();
    openEditor();
    unlanded();
    cannot();
    hints();
    ownLandScript();
  }
} catch (e) {
  ok('the suite ran to its end', false, e.stack);
} finally {
  fs.rmSync(T, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
}
console.log(`LAND verify summary: ${passed}/${total} PASS`);
process.exitCode = passed === total ? 0 : 1;
