#!/usr/bin/env node
/**
 * scripts/bench.mjs — does a part of the harness help? Twenty Unity tasks with hidden milestones (qa/bench/tasks/), done by real
 * sessions under two
 * or more arms (qa/bench/arms.json: AGENTS.md, lite, four lines or none; every tool or few), each pair on the same task. It says what an
 * accepted task cost in each arm, and whether the difference is more than chance. It spends money: a person names the most it may cost.
 *   node scripts/bench.mjs list
 *   node scripts/bench.mjs check [<task> …]        untouched, a task is not accepted; with the solution kept beside it, it is. No model
 *   node scripts/bench.mjs run --arms lite,minimal --max-usd 40 --by <you> [--tasks a,b] [--model m] [--effort low] [--repeat 1]
 *   node scripts/bench.mjs report [<results.json>]
 *   node scripts/bench.mjs make|judge <task> <folder>          one task by hand
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';
import { agentEnv } from '../harness/agent-env.mjs';
import { readJson, writeJson } from '../harness/fsafe.mjs';
import { git } from '../harness/helpers.mjs';
import { killHolderTree } from '../harness/heavy.mjs';
import { isMain } from '../harness/is-main.mjs';
import { spawnAgent } from '../harness/launch.mjs';
import { costOf } from '../harness/models.mjs';
import { personRefusal } from '../harness/person.mjs';
import { spawnedIdentity } from '../harness/proc-identity.mjs';
import { usageOf } from '../harness/session-usage.mjs';
import { toolCommand } from '../harness/tool-adapters.mjs';
import { judge, makeTask, solve, tasks } from '../qa/bench/judge.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const ARMS = path.join(ROOT, 'qa', 'bench', 'arms.json');
const RESULTS = path.join(ROOT, '.studio', 'bench');
const STUDIO = ['harness', 'scripts', 'studio', 'package.json', 'tools', '.claude', '.gitignore', 'docs'];
const SKIP = /(^|[\\/])(node_modules|Library|Temp|obj|bin|\.studio)([\\/]|$)/;
const SESSION_MAX_MS = 40 * 60000;
const LOOK_MS = 5000;
/** Below this many pairs that differ, not even all of them on one side is more than chance. */
const ENOUGH = 0.05;

/** A studio of its own for one session: the harness, the game and the arm's instructions. The tasks' folder is not in it. */
export function workspace(task, arm, dir) {
  for (const f of STUDIO)
    fs.cpSync(path.join(ROOT, f), path.join(dir, f), { recursive: true, filter: (x) => !SKIP.test(path.relative(ROOT, x)) });
  fs.rmSync(path.join(dir, 'scripts', 'bench.mjs'), { force: true });
  const project = path.join(dir, 'engine', 'game');
  makeTask(task, project);
  const say = (name, text) => fs.writeFileSync(path.join(dir, name), text);
  const from = (f) => fs.readFileSync(path.join(ROOT, f), 'utf8');
  const how = arm.instructions;
  if (how === 'full' || how === 'lite') {
    say('AGENTS.md', from('AGENTS.md'));
    say('AGENTS.lite.md', from('AGENTS.lite.md'));
    say('CLAUDE.md', how === 'full' ? '@AGENTS.md\n' : '@AGENTS.lite.md\n');
  } else if (how === 'minimal') say('CLAUDE.md', from('qa/bench/minimal.md'));
  spawnSync('git', ['init', '-q', dir], { windowsHide: true });
  git(dir, 'add', '-A');
  git(
    dir,
    '-c',
    'user.name=bench',
    '-c',
    'user.email=bench@example.invalid',
    '-c',
    'commit.gpgsign=false',
    'commit',
    '-qm',
    'The game',
    '--no-gpg-sign',
  );
  return project;
}

export const promptOf = (task) =>
  `The game is the Unity project engine/game. Unity does not run here; "dotnet test engine/game/tools/SimTests" does.\n\n${task.ask}\n\n` +
  'Ask nothing. Work only in engine/game, and stop when it is done; there is no board and nothing to commit.';

/** One real session; ended when it takes too long or the run's money is spent. { code, usage, minutes } */
async function session({ dir, prompt, arm, tool, model, effort, logFile, left }) {
  const cmd = toolCommand(tool, { model, prompt, effort, engineDir: dir, role: 'builder' });
  if (!cmd) throw new Error(`no command is known for the tool ${tool}`);
  const promptFile = `${logFile}.prompt.md`;
  fs.writeFileSync(promptFile, prompt);
  const env = agentEnv({ tool, role: 'builder', model, agent: 'bench', extra: { STUDIO_ROLE: 'builder', ...arm.env } });
  const out = fs.openSync(logFile, 'w');
  const from = Date.now();
  const usage = () => usageOf(fs.readFileSync(logFile, 'utf8')) || {};
  const code = await new Promise((resolve) => {
    const { child } = spawnAgent(cmd.argv, {
      cwd: dir,
      env,
      promptAt: cmd.promptAt,
      promptFile,
      stdio: [cmd.stdin ? 'pipe' : 'ignore', out, out],
    });
    const identity = spawnedIdentity(child.pid, cmd.argv[0]);
    const timer = setInterval(() => {
      if (Date.now() - from > SESSION_MAX_MS || (costOf(usage(), { model, tool }) ?? 0) >= left)
        killHolderTree({ pid: child.pid, identity });
    }, LOOK_MS);
    const end = (c) => {
      clearInterval(timer);
      resolve(c);
    };
    child.on('error', () => end(127));
    child.on('exit', (c) => end(c ?? 1));
    if (cmd.stdin) {
      child.stdin.on('error', () => {});
      child.stdin.end(cmd.stdin);
    }
  });
  fs.closeSync(out);
  return { code, usage: usage(), minutes: (Date.now() - from) / 60000 };
}

/** The runs in order: every arm does a task before the next task starts, so that a run cut short still has whole pairs. */
export async function run({ arms, chosen, repeat = 1, maxUsd, tool = 'claude', model, effort, by = '', out, deps = {} }) {
  const named = readJson(ARMS).arms;
  const doing = { session, judge, workspace, ...deps };
  const record = { at: new Date().toISOString(), by, tool, model, effort: effort || '', maxUsd, arms, runs: [], stopped: '' };
  const spent = () => record.runs.reduce((n, r) => n + (r.usd || 0), 0);
  fs.mkdirSync(path.dirname(out), { recursive: true });
  for (let k = 0; k < repeat; k += 1)
    for (const [i, task] of chosen.entries())
      // Who goes first changes with every task: the second of a pair may find a warm cache.
      for (const name of [...arms.slice((i + k) % arms.length), ...arms.slice(0, (i + k) % arms.length)]) {
        if (spent() >= maxUsd) {
          record.stopped = `the run reached its limit of $${maxUsd}`;
          writeJson(out, record);
          return record;
        }
        const dir = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), 'bench-')));
        try {
          const project = doing.workspace(task, named[name], dir);
          const logFile = path.join(path.dirname(out), `${task.id}-${name}-${k}.log`);
          const s = await doing.session({
            dir,
            project,
            task,
            prompt: promptOf(task),
            arm: named[name],
            tool,
            model,
            effort,
            logFile,
            left: maxUsd - spent(),
          });
          const j = doing.judge(task, project);
          const usd = s.usage.costUsd ?? costOf(s.usage, { model, tool });
          const tokens = (s.usage.tokensIn || 0) + (s.usage.tokensOut || 0);
          record.runs.push({
            task: task.id,
            hard: task.hard,
            arm: name,
            round: k,
            accepted: j.accepted,
            met: j.met,
            of: j.of,
            usd,
            tokens,
            minutes: s.minutes,
            code: s.code,
            missed: j.milestones.filter((m) => !m.ok),
          });
          writeJson(out, record);
          console.error(`[bench] ${task.id} ${name}: ${j.accepted ? 'accepted' : `${j.met} of ${j.of}`}, $${(usd ?? 0).toFixed(2)}`);
        } finally {
          fs.rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 300 });
        }
      }
  return record;
}

/** The chance that a coin falls at least this unevenly, both ways (the sign test). */
export function byChance(a, b) {
  const n = a + b;
  if (!n) return 1;
  let ways = 1;
  let sum = 0;
  for (let k = 0; k <= Math.min(a, b); k += 1) {
    sum += ways;
    ways = (ways * (n - k)) / (k + 1);
  }
  return Math.min(1, (2 * sum) / 2 ** n);
}

const WIDE = [15, 11, 12, 10, 19, 11, 8];
export function report(record) {
  const of = (arm, hard) => record.runs.filter((r) => r.arm === arm && (!hard || r.hard === hard));
  const sum = (list, k) => list.reduce((n, r) => n + (r[k] || 0), 0);
  const each = (list) => (list.some((r) => r.accepted) ? sum(list, 'usd') / list.filter((r) => r.accepted).length : null);
  const money = (n) => (n === null ? 'none accepted' : `$${n.toFixed(2)}`);
  const lines = [
    ['arm', 'accepted', 'milestones', 'cost', 'for each accepted', 'tokens', 'minutes']
      .map((c, i) => c.padEnd(WIDE[i]))
      .join('')
      .trimEnd(),
  ];
  for (const a of record.arms) {
    const l = of(a);
    const accepted = `${l.filter((r) => r.accepted).length} of ${l.length}`;
    const share = `${Math.round((100 * sum(l, 'met')) / Math.max(1, sum(l, 'of')))}%`;
    const cells = [a, accepted, share, money(sum(l, 'usd')), money(each(l)), String(sum(l, 'tokens')), sum(l, 'minutes').toFixed(0)];
    lines.push(
      cells
        .map((c, i) => c.padEnd(WIDE[i]))
        .join('')
        .trimEnd(),
    );
  }
  const [first, ...others] = record.arms;
  const pairs = (b) =>
    of(first).flatMap((x) => {
      const y = of(b).find((r) => r.task === x.task && r.round === x.round);
      return y ? [[x, y]] : [];
    });
  const verdicts = others.map((b) => {
    const p = pairs(b);
    const better = p.filter(([x, y]) => y.accepted && !x.accepted).length;
    const worse = p.filter(([x, y]) => x.accepted && !y.accepted).length;
    const cheaper = p.filter(([x, y]) => (y.usd ?? 0) < (x.usd ?? 0)).length;
    const dearer = p.filter(([x, y]) => (y.usd ?? 0) > (x.usd ?? 0)).length;
    const won = byChance(better, worse);
    const cost = byChance(cheaper, dearer);
    const said = (chance, yes, no, up, down) => (chance <= ENOUGH ? (yes > no ? up : down) : 'no difference shown');
    return {
      arm: b,
      pairs: p.length,
      better,
      worse,
      cheaper,
      dearer,
      won,
      cost,
      accepts: said(won, better, worse, 'accepted more often', 'accepted less often'),
      costs: said(cost, cheaper, dearer, 'costs less', 'costs more'),
    };
  });
  for (const v of verdicts)
    lines.push(
      `${v.arm} against ${first}, ${v.pairs} pairs: ${v.accepts} (${v.better} better, ${v.worse} worse, by chance ${v.won.toFixed(2)}); ` +
        `${v.costs} (${v.cheaper} cheaper, ${v.dearer} dearer, by chance ${v.cost.toFixed(2)})`,
    );
  for (const hard of [1, 2, 3]) {
    const best = record.arms
      .map((a) => [a, each(of(a, hard))])
      .filter(([, c]) => c !== null)
      .sort((a, b) => a[1] - b[1])[0];
    if (best)
      lines.push(
        `${['easy', 'middle', 'hard'][hard - 1]} tasks: an accepted one was cheapest with ${best[0]} (${money(best[1])}, ${of(best[0], hard).length} runs)`,
      );
  }
  if (record.stopped) lines.push(`cut short: ${record.stopped}`);
  return { text: lines.join('\n'), verdicts };
}

/** Is a task a task: untouched it is not accepted, solved it is. '' or what is wrong with it. */
export function taskFault(task) {
  const dir = path.join(fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), 'bench-check-'))), 'game');
  try {
    makeTask(task, dir);
    if (judge(task, dir).accepted) return 'it is accepted before anybody did anything';
    fs.rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 300 });
    makeTask(task, dir);
    solve(task, dir);
    const j = judge(task, dir);
    return j.accepted
      ? ''
      : `its own solution is not accepted: ${j.milestones
          .filter((m) => !m.ok)
          .map((m) => `${m.name} (${m.why})`)
          .join('; ')}`;
  } finally {
    fs.rmSync(path.dirname(dir), { recursive: true, force: true, maxRetries: 5, retryDelay: 300 });
  }
}

async function main() {
  const text = { type: 'string' };
  const {
    values: v,
    positionals: [cmd, ...rest],
  } = parseArgs({
    allowPositionals: true,
    options: { arms: text, tasks: text, model: text, effort: text, tool: text, repeat: text, 'max-usd': text, by: text },
  });
  const all = await tasks();
  const pick = (ids) => {
    const bad = ids.filter((id) => !all.some((t) => t.id === id));
    if (bad.length) throw new Error(`there is no task ${bad.join(', ')}`);
    return ids.length ? all.filter((t) => ids.includes(t.id)) : all;
  };
  if (cmd === 'list')
    for (const t of all) console.log(`${t.id.padEnd(18)}${t.kit.padEnd(12)}${'*'.repeat(t.hard).padEnd(5)}${t.ask.slice(0, 90)}`);
  else if (cmd === 'check') {
    let bad = 0;
    for (const t of pick(rest)) {
      const why = taskFault(t);
      if (why) bad += 1;
      console.log(why ? `FAIL ${t.id}: ${why}` : `PASS ${t.id}`);
    }
    process.exitCode = bad ? 1 : 0;
  } else if (cmd === 'make') makeTask(pick([rest[0]])[0], path.resolve(rest[1]));
  else if (cmd === 'judge') console.log(JSON.stringify(judge(pick([rest[0]])[0], path.resolve(rest[1]))));
  else if (cmd === 'report') {
    const newest = () =>
      fs
        .readdirSync(RESULTS)
        .filter((d) => fs.existsSync(path.join(RESULTS, d, 'results.json')))
        .sort()
        .at(-1);
    console.log(report(readJson(path.resolve(rest[0] || path.join(RESULTS, newest(), 'results.json')))).text);
  } else if (cmd === 'run') {
    const arms = (v.arms || '').split(',').filter(Boolean);
    const unknown = arms.filter((a) => !readJson(ARMS).arms[a]);
    const why =
      personRefusal(v.by || '') ||
      (unknown.length ? `there is no arm ${unknown.join(', ')} (qa/bench/arms.json)` : '') ||
      (arms.length < 2 ? 'a comparison needs two arms (--arms lite,minimal)' : '') ||
      (Number(v['max-usd']) > 0 ? '' : 'say the most it may cost (--max-usd)');
    if (why) throw new Error(why);
    const out = path.join(RESULTS, new Date().toISOString().replace(/\D/g, '').slice(0, 14), 'results.json');
    const record = await run({
      arms,
      chosen: pick((v.tasks || '').split(',').filter(Boolean)),
      repeat: Number(v.repeat) || 1,
      maxUsd: Number(v['max-usd']),
      tool: v.tool,
      model: v.model,
      effort: v.effort,
      by: v.by,
      out,
    });
    console.log(`${report(record).text}\n${path.relative(ROOT, out)}`);
  } else
    throw new Error(
      'Usage: node scripts/bench.mjs list | check [task …] | run --arms a,b --max-usd n --by <you> | report | make|judge <task> <folder>',
    );
}
if (isMain(import.meta.url))
  main().catch((e) => {
    console.error(`[bench] ${e.message}`);
    process.exitCode = 1;
  });
