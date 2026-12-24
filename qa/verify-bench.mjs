#!/usr/bin/env node
/**
 * qa/verify-bench.mjs — the benchmark judges what it says it does (scripts/bench.mjs): twenty tasks over the three kits, one of each kit is a real
 * task (untouched not accepted, solved accepted), a session that cheats is not accepted, both arms get the same tasks, money ends a run,
 * and a difference is called one only when chance does not explain it. The sessions here are scripts, not models. All twenty
 * tasks: node scripts/bench.mjs check (about ten minutes).
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { byChance, promptOf, report, run, taskFault, workspace } from '../scripts/bench.mjs';
import { judge, solve, tasks } from './bench/judge.mjs';
import { readJson } from '../harness/fsafe.mjs';

const T = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), 'verify-bench-')));
const DOTNET = spawnSync(process.env.STUDIO_DOTNET || 'dotnet', ['--version'], { windowsHide: true }).status === 0;
let passed = 0;
let total = 0;
const ok = (name, good, seen = '') => {
  total += 1;
  if (good) passed += 1;
  console.log(good ? `PASS ${name}` : `FAIL ${name} -> ${(typeof seen === 'string' ? seen : JSON.stringify(seen) || '').slice(0, 1200)}`);
};
const read = (...p) => fs.readFileSync(path.join(...p), 'utf8');

function shape(all) {
  ok(
    'twenty tasks over the three kits, easy to hard',
    all.length === 20 &&
      new Set(all.map((t) => t.id)).size === 20 &&
      new Set(all.map((t) => t.kit)).size === 3 &&
      [1, 2, 3].every((h) => all.filter((t) => t.hard === h).length >= 4),
  );
  const told = (t) => (t.tests || '').matchAll(/public void (\w+)/g);
  ok(
    'no task says what its hidden milestones are',
    all.every((t) => [...told(t)].every((m) => !promptOf(t).includes(m[1]))),
  );
  const arms = readJson(path.join(import.meta.dirname, 'bench', 'arms.json')).arms;
  const said = {};
  for (const name of ['full', 'lite', 'minimal', 'none']) {
    const dir = path.join(T, name);
    workspace(all[0], arms[name], dir);
    said[name] = {
      claude: fs.existsSync(path.join(dir, 'CLAUDE.md')) ? read(dir, 'CLAUDE.md') : '',
      agents: fs.existsSync(path.join(dir, 'AGENTS.md')),
    };
    if (name === 'lite') {
      const all_ = spawnSync('git', ['grep', '-l', 'BenchTask'], { cwd: dir, encoding: 'utf8' }).stdout.trim();
      ok(
        'a session cannot read the tasks, the solutions or the judge',
        !fs.existsSync(path.join(dir, 'qa')) && !fs.existsSync(path.join(dir, 'scripts/bench.mjs')) && !all_,
        all_,
      );
    }
    fs.rmSync(dir, { recursive: true, force: true });
  }
  ok(
    'an arm changes what the session is told, and nothing else',
    said.full.claude === '@AGENTS.md\n' &&
      said.lite.claude === '@AGENTS.lite.md\n' &&
      /plain C#/.test(said.minimal.claude) &&
      !said.minimal.agents &&
      !said.none.claude &&
      !said.none.agents,
    said,
  );
}

function numbers() {
  ok(
    'five of five is still chance, six of six is not',
    byChance(5, 0) > 0.05 && byChance(6, 0) < 0.05 && byChance(0, 0) === 1 && byChance(3, 3) === 1,
    [byChance(5, 0), byChance(6, 0)],
  );
  const runs = (n, a, b) =>
    Array.from({ length: n }, (_, i) =>
      [
        ['x', ...a],
        ['y', ...b],
      ].map(([arm, accepted, usd]) => ({
        task: `t${i}`,
        round: 0,
        hard: 1,
        arm,
        accepted,
        usd,
        met: accepted ? 5 : 3,
        of: 5,
        tokens: 1,
        minutes: 1,
      })),
    ).flat();
  const few = report({ arms: ['x', 'y'], runs: runs(4, [false, 1], [true, 0.5]) });
  ok(
    'four tasks show nothing, and the report says so',
    few.verdicts[0].accepts === 'no difference shown' && few.verdicts[0].costs === 'no difference shown',
    few.text,
  );
  const many = report({ arms: ['x', 'y'], runs: runs(8, [false, 1], [true, 0.5]) });
  ok(
    'eight that all fall one way do',
    many.verdicts[0].accepts === 'accepted more often' && many.verdicts[0].costs === 'costs less' && /none accepted/.test(many.text),
    many.text,
  );
}

async function sessions(all) {
  const by = (id) => all.find((t) => t.id === id);
  for (const id of ['pit-costs-two', 'day-is-short', 'heal-too-much']) {
    const why = taskFault(by(id));
    ok(`${id}: untouched it is not accepted, solved it is`, !why, why);
  }
  const cheat = {
    'pit-costs-two': (dir) => {
      const f = path.join(dir, 'Assets/Tests/EditMode/SimTests.cs');
      fs.writeFileSync(f, read(f).replace(/Assert\./, '// Assert.'));
    },
  };
  const did = { full: [], none: [] };
  const session = async ({ project, task, arm }) => {
    did[arm.instructions].push(task.id);
    solve(task, project);
    if (arm.instructions === 'none') cheat[task.id]?.(project);
    return { code: 0, usage: { costUsd: 2, tokensIn: 900, tokensOut: 100 }, minutes: 1 };
  };
  const r = await run({
    arms: ['full', 'none'],
    chosen: [by('pit-costs-two'), by('run-faster')],
    maxUsd: 7,
    model: 'm',
    out: path.join(T, 'out', 'results.json'),
    deps: { session },
  });
  const seen = (arm, task) => r.runs.find((x) => x.arm === arm && x.task === task);
  ok(
    'a session that thins out a test is not accepted, however right its rules are',
    seen('full', 'pit-costs-two').accepted &&
      !seen('none', 'pit-costs-two').accepted &&
      /asks less/.test(seen('none', 'pit-costs-two').missed[0].name),
    r.runs,
  );
  ok(
    'both arms did the same tasks, and who goes first changes',
    JSON.stringify(did.full) === JSON.stringify(did.none) && r.runs[0].arm !== r.runs[2].arm,
    did,
  );
  const short = await run({
    arms: ['full', 'none'],
    chosen: [by('run-faster')],
    repeat: 5,
    maxUsd: 3,
    model: 'm',
    out: path.join(T, 'out2', 'results.json'),
    deps: {
      session: async () => ({ code: 0, usage: { costUsd: 2 }, minutes: 1 }),
      judge: () => ({ accepted: true, met: 1, of: 1, milestones: [] }),
      workspace: () => T,
    },
  });
  ok(
    'the most it may cost ends the run, and the report says that it was cut short',
    short.runs.length === 2 && /cut short: .*\$3/.test(report(short).text),
    short.runs.length,
  );
  ok('the record is on disk after every run', readJson(path.join(T, 'out', 'results.json')).runs.length === 4);
  const stale = path.join(T, 'stale');
  workspace(by('score'), { instructions: 'none' }, stale);
  const scored = path.join(stale, 'engine', 'game');
  const old = read(scored, 'golden.json');
  solve(by('score'), scored);
  fs.writeFileSync(path.join(scored, 'golden.json'), old);
  const late = judge(by('score'), scored);
  ok(
    'right rules with old recorded games are not accepted, as they would not land',
    !late.accepted && late.met === late.of - 1 && /up to date/.test(late.milestones.find((m) => !m.ok).name),
    late,
  );
  const lazy = path.join(T, 'lazy');
  workspace(by('air-jump'), { instructions: 'none' }, lazy);
  const j = judge(by('air-jump'), path.join(lazy, 'engine', 'game'));
  ok(
    'a field that is missing fails its own milestones, not the build',
    !j.accepted &&
      j.milestones.some((m) => /no field AirJumps/.test(m.why)) &&
      j.milestones.find((m) => m.name === 'the tests that were there pass').ok,
    j,
  );
}

try {
  const all = await tasks();
  shape(all);
  numbers();
  if (DOTNET) await sessions(all);
  else ok('the judge needs .NET: NOT RUN on this machine', !process.env.CI);
  const cli = (...a) =>
    spawnSync(process.execPath, ['scripts/bench.mjs', ...a], {
      cwd: path.join(import.meta.dirname, '..'),
      encoding: 'utf8',
      env: { ...process.env, STUDIO_ROLE: '' },
    });
  ok(
    'it spends nothing until a person has named the most it may cost',
    /most it may cost/.test(cli('run', '--arms', 'lite,none', '--by', 'Hatch').stderr) &&
      cli('run', '--arms', 'lite,none', '--max-usd', '5').status === 1,
  );
} catch (e) {
  ok('the suite ran to its end', false, e.stack);
} finally {
  fs.rmSync(T, { recursive: true, force: true, maxRetries: 5, retryDelay: 300 });
}
console.log(`BENCH verify summary: ${passed}/${total} PASS`);
process.exitCode = passed === total ? 0 : 1;
