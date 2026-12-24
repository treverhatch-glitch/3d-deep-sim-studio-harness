#!/usr/bin/env node
/**
 * qa/verify-live-tuning.mjs — harness/live-tuning.mjs against a copy of the Unity template in a git repository of its own.
 * git and .NET (when it is installed) are real. The running game is qa/fixtures/playthrough-bridge.mjs, so this proves what
 * the harness sends and keeps; that the real game's numbers move is Assets/Tests/PlayMode/TuningTests.cs, in a real editor.
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn, spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { cleanEnv, onPath } from '../harness/helpers.mjs';
import { keep, openGame, parseValues, tune, tuningText } from '../harness/live-tuning.mjs';
import { refusal } from '../harness/playthrough-wire.mjs';
import { editorOf } from '../harness/engines/editor.mjs';
import { simGate } from '../harness/sim-gates.mjs';

const TUNING = editorOf('unity').rules.tuning;
import { ledgerProject } from './fixtures/kits/ledger.mjs';

const HERE = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const T = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), 'verify-tuning-')));
const REPO = path.join(T, 'game');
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
const at = { repo: REPO, project: '' };
const KNOBS = [
  { id: 'sim.SpawnCost', label: 'Spawn cost', value: 400, min: 0, max: 5000, step: 10, default: 400, atStart: false },
  { id: 'camera.fov', label: 'Camera angle', value: 60, min: 10, max: 100, step: 1, default: 60, atStart: false },
];
const defaults = Object.fromEntries(KNOBS.map((k) => [k.id, k.default]));
const state = () => [git('rev-parse', 'main'), git('status', '--porcelain'), git('branch', '--show-current')].join('|');

function makeGame() {
  ledgerProject(REPO);
  fs.writeFileSync(path.join(REPO, '.gitignore'), 'obj/\nbin/\nLibrary/\n');
  git('init', '-q', '-b', 'main');
  git('add', '-A');
  git('commit', '-q', '-m', 'the game');
}

/** Two clicks on Open must not start two games. The launch command is one that ends at once: no game is started here. */
function opening() {
  const root = path.join(T, 'opening');
  const session = path.join(root, '.studio', 'tuning', 'session.json');
  fs.mkdirSync(path.dirname(session), { recursive: true });
  const none = openGame({ root });
  ok(
    'a studio that says no launch command is told so, and is not left "starting"',
    /launch/.test(none.error) && !fs.existsSync(session),
    none,
  );
  fs.writeFileSync(session, JSON.stringify({ startingAt: Date.now() }));
  ok('a second open while a game starts is refused', /already starting/.test(openGame({ root }).error));
  fs.writeFileSync(session, JSON.stringify({ startingAt: Date.now() - 3600000 }));
  ok('a start that never came up does not block the next', /launch/.test(openGame({ root }).error));
}

async function sliders() {
  const box = path.join(T, 'box');
  const scene = path.join(T, 'scene.json');
  fs.writeFileSync(scene, JSON.stringify({ mode: 'blue', caps: ['ping', 'tune', 'quit'], knobs: KNOBS }));
  const game = spawn(process.execPath, [path.join(HERE, 'qa', 'fixtures', 'playthrough-bridge.mjs'), '--box', box, '--scene', scene], {
    stdio: 'ignore',
    windowsHide: true,
  });
  try {
    const first = tune(box);
    ok('the running game says its knobs, with their range and default', first.knobs?.length === 2 && first.knobs[0].max === 5000, first);
    const moved = tune(box, { 'camera.fov': 42, 'sim.SpawnCost': 9999, 'no.knob': 1 });
    ok(
      'a good value moves and a bad one beside it does not hold it back',
      moved.knobs?.find((k) => k.id === 'camera.fov').value === 42 && moved.knobs.find((k) => k.id === 'sim.SpawnCost').value === 400,
      moved,
    );
    ok(
      'a value out of range and a name that is not there are refused by name',
      moved.refused?.length === 2 &&
        /SpawnCost goes from 0 to 5000/.test(moved.refused.join()) &&
        /no knob no\.knob/.test(moved.refused.join()),
      moved,
    );
  } finally {
    fs.writeFileSync(path.join(box, 'stop'), '');
    await new Promise((r) => {
      game.on('exit', r);
      setTimeout(r, 5000);
    });
  }
  ok('no game open is said, not waited for', /no game is open/.test(tune('').error));
  for (const persona of ['blue', 'red']) {
    ok(
      `a ${persona} player cannot send tune: a playtest judges the game as it is`,
      /harness's own/.test(refusal('tune', {}, { caps: ['tune'], persona })),
    );
  }
}

function values() {
  ok('id=value is read', parseValues(['camera.fov=40', 'sim.SpawnCost=2.5e2']).values?.['sim.SpawnCost'] === 250);
  for (const bad of ['camera.fov', 'camera.fov=', 'camera.fov=wide', '../x=1', 'fov=3', 'a.b=1=2', '__proto__.x=1']) {
    ok(`"${bad}" is not a value`, Boolean(parseValues([bad]).error));
  }
  const text = tuningText({ 'sim.B': 2, 'camera.fov': 40 }, { 'sim.A': 1, 'camera.fov': 60 }, defaults);
  ok('the file is sorted, and a value back at its default leaves it', text === '{\n  "sim.A": 1,\n  "sim.B": 2\n}\n', text);
}

function keeping() {
  const before = state();
  const view = keep({
    values: { 'camera.fov': 42 },
    defaults,
    by: 'Hatch',
    at,
    gate: () => {
      throw new Error('no rule changed');
    },
  });
  ok('a kept view value is one commit on a branch of its own', git('rev-list', '--count', `main..${view.branch}`) === '1', view);
  ok(
    'its diff is that one line of StudioTuning.json',
    /\+\s+"camera\.fov": 42/.test(view.diff) && git('diff', '--name-only', 'main', view.branch) === TUNING,
    view,
  );
  ok(
    'the commit says who kept it and what it was',
    /camera\.fov: 60 -> 42/.test(git('log', '-1', '--format=%an %B', view.branch)) &&
      git('log', '-1', '--format=%an', view.branch) === 'Hatch',
  );
  ok('the checkout the editor has open, and main, did not move', state() === before, `${before} / ${state()}`);
  ok('the worktree it used is gone', git('worktree', 'list').split('\n').length === 1, git('worktree', 'list'));
  const branches = git('branch', '--list', 'tune/*');
  ok(
    'values the game has already make no branch',
    keep({ values: { 'camera.fov': 60 }, defaults, by: 'Hatch', at, now: 1 }).same === true &&
      git('branch', '--list', 'tune/*') === branches,
    git('branch', '--list', 'tune/*'),
  );
  ok("nobody's name, no keep", /--by/.test(keep({ values: { 'camera.fov': 1 }, defaults, at }).error));
  ok("a name that is not a knob's never reaches git", /not a knob/.test(keep({ values: { 'x;y': 1 }, defaults, by: 'H', at }).error));
  const gone = keep({
    values: { 'sim.SpawnCost': 200 },
    defaults,
    by: 'H',
    at,
    now: 2,
    gate: () => ({ ok: false, problems: ['no .NET'] }),
  });
  ok(
    'rules that could not be played again are said on the branch',
    /land will refuse this branch: no \.NET/.test(gone.notes?.join()),
    gone,
  );
}

function ranges() {
  const branches = () => git('branch', '--list', 'tune/*');
  const before = branches();
  const high = keep({ values: { 'sim.SpawnCost': 999999 }, defaults, by: 'H', at, now: 5, gate: () => ({ ok: true }) });
  const view = keep({ values: { 'camera.fov': 500 }, defaults, by: 'H', at, now: 6 });
  const live = keep({ values: { 'camera.fov': 42 }, defaults, ranges: { 'camera.fov': { min: 50, max: 70 } }, by: 'H', at, now: 7 });
  ok(
    "a value outside its knob's range is refused by name, and no branch is made",
    /sim\.SpawnCost goes from 0 to 5000/.test(high.error) &&
      /camera\.fov goes from 10 to 100, not 500/.test(view.error) &&
      /from 50 to 70/.test(live.error) &&
      branches() === before,
    { high, view, live },
  );
}

function realRules() {
  if (!DOTNET) {
    console.log('NOTE no .NET SDK here: the three checks that play the C# sim ran nowhere on this machine');
    return;
  }
  const r = keep({ values: { 'sim.SpawnCost': 200 }, defaults, by: 'Hatch', at, now: 3 });
  ok(
    "a rule's number records the known games again in the same commit",
    git('diff', '--name-only', 'main', r.branch).split('\n').sort().join() === [TUNING, 'golden.json'].sort().join(),
    r,
  );
  git('checkout', '-q', r.branch);
  ok("and the land's golden gate passes on that branch", simGate('golden', REPO).ok);
  git('checkout', '-q', 'main');
  const broke = keep({ values: { 'sim.SpawnCost': 5000, 'sim.StartCredits': 0 }, defaults, by: 'Hatch', at, now: 4 });
  ok('numbers that make the game unwinnable are said', /start-to-win policy ended/.test(broke.notes?.join()), broke.notes || broke);
}

try {
  makeGame();
  opening();
  await sliders();
  values();
  keeping();
  ranges();
  realRules();
} catch (e) {
  ok(`the suite ran to its end (${e.stack})`, false);
}
fs.rmSync(T, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
console.log(`LIVE-TUNING verify summary: ${passed}/${total} ${passed === total ? 'PASS' : 'FAIL'}`);
process.exit(passed === total ? 0 : 1);
