/**
 * qa/bench/judge.mjs — the twenty tasks of the benchmark (tasks/) and what a finished one is judged by. A milestone is
 * one yes or no:
 * the hidden tests of the task, the tests that were there before, rules that stay pure, tests nobody thinned out, and a game the
 * policy still
 * wins on eight seeds. A task is accepted when every milestone is met. No model judges anything.
 *   makeTask(task, dir)  the kit's project with the task's own fault in it      solve(task, dir)  the solution kept with the task
 *   judge(task, dir) -> { accepted, met, of, milestones: [{ name, ok, why }] }
 */
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { projectOf } from '../../harness/engines/project.mjs';
import { editorOf } from '../../harness/engines/editor.mjs';
import { stripCs } from '../../harness/cs-strip.mjs';
import { readJson, writeJson } from '../../harness/fsafe.mjs';
import { cut, walkFiles } from '../../harness/helpers.mjs';
import { simGate } from '../../harness/sim-gates.mjs';
import { distance } from '../../harness/style-dna.mjs';

const BENCH = path.dirname(fileURLToPath(import.meta.url));
const STYLE = 'Assets/Game/Resources/StudioStyle.json';
const TESTS = 'Assets/Tests/EditMode';
const HIDDEN = ['BenchHelp.cs', 'BenchTask.cs'];

export async function tasks() {
  const all = [];
  for (const f of fs.readdirSync(path.join(BENCH, 'tasks')).sort())
    all.push(...(await import(pathToFileURL(path.join(BENCH, 'tasks', f)).href)).default);
  return all;
}

const dotnet = (args, cwd) =>
  spawnSync(process.env.STUDIO_DOTNET || 'dotnet', args, {
    cwd,
    encoding: 'utf8',
    windowsHide: true,
    timeout: 10 * 60000,
    maxBuffer: 64 * 1024 * 1024,
    env: { ...process.env, DOTNET_NOLOGO: '1', DOTNET_CLI_TELEMETRY_OPTOUT: '1' },
  });

function edit(dir, edits = []) {
  for (const [rel, from, to] of edits) {
    const file = path.join(dir, rel);
    const text = fs.readFileSync(file, 'utf8').replace(/\r\n/g, '\n');
    if (text.split(from).length !== 2) throw new Error(`${rel} does not hold this once: ${cut(from, 90)}`);
    fs.writeFileSync(
      file,
      text.replace(from, () => to),
    );
  }
}
function restyle(dir, colours) {
  const style = readJson(path.join(dir, STYLE));
  writeJson(path.join(dir, STYLE), { ...style, colours: { ...style.colours, ...colours } });
}

export function makeTask(task, dir) {
  projectOf('unity').kits.make({ kit: task.kit, dir });
  edit(dir, task.setup);
  if (task.setupStyle) restyle(dir, task.setupStyle);
}

const SAVE_VERSION = 'public const int CurrentSchemaVersion = ';
/** The step from version 1 to 2 that a new field of the state needs, and the save of today's version beside the old one. */
function nextSave(dir, { state = {}, tuning = {}, foes = {}, step = '' }) {
  const value = (v) => (Array.isArray(v) ? 'new List<object>()' : typeof v === 'number' ? `${v}d` : String(v));
  const put = (on, o) => Object.entries(o).map(([k, v]) => `${on}["${k}"] = ${value(v)};`);
  const lines = [
    'var state = SimMigrations.State(save);',
    ...put('state', state),
    ...put('((Dictionary<string, object>)state["Tuning"])', tuning),
    ...(Object.keys(foes).length
      ? [`foreach (Dictionary<string, object> f in (List<object>)state["Foes"]) { ${put('f', foes).join(' ')} }`]
      : []),
  ];
  edit(dir, [
    ['Assets/Sim/Rules.cs', `${SAVE_VERSION}1;`, `${SAVE_VERSION}2;`],
    ['Assets/Sim/SaveSteps.cs', 'new SimMigrationStep[0]', `{ new SimMigrationStep(1, 2, ${step || `save => { ${lines.join(' ')} }`}) }`],
    ['Assets/Sim/SaveSteps.cs', 'IReadOnlyList<SimMigrationStep> SaveSteps = {', 'IReadOnlyList<SimMigrationStep> SaveSteps = new[] {'],
  ]);
  const r = dotnet(['run', '--project', path.join(dir, 'tools', 'SimCli'), '-c', 'Release', '--', 'save'], dir);
  if (r.status !== 0) throw new Error(`no save was written: ${cut(`${r.stdout}${r.stderr}`, 600)}`);
  fs.writeFileSync(path.join(dir, TESTS, 'Saves', 'v2.json'), r.stdout);
}

export function solve(task, dir) {
  const { files = {}, edits, style, save } = task.solution;
  for (const [rel, text] of Object.entries(files)) fs.writeFileSync(path.join(dir, rel), text);
  edit(dir, edits);
  if (style) restyle(dir, style);
  if (save) nextSave(dir, save);
  if (!task.same) simGate('golden', dir, { update: true });
}

/** Every test that ran, by name: { ran: [{ name, ok, why }], broken: why the build or the run failed, or '' }. */
function runTests(dir) {
  const at = path.join(dir, 'tools', 'SimTests');
  const results = path.join(at, 'TestResults');
  fs.rmSync(results, { recursive: true, force: true });
  const r = dotnet(['test', at, '--logger', 'trx;LogFileName=bench.trx', '--results-directory', results], dir);
  const trx = fs.existsSync(path.join(results, 'bench.trx')) ? fs.readFileSync(path.join(results, 'bench.trx'), 'utf8') : '';
  const ran = [...trx.matchAll(/<UnitTestResult\b([^>]*?)(\/>|>([\s\S]*?)<\/UnitTestResult>)/g)].map(([, head, , body = '']) => ({
    name: /testName="([^"]*)"/.exec(head)?.[1] || '',
    ok: /outcome="Passed"/.test(head),
    why: cut(/<Message>([\s\S]*?)<\/Message>/.exec(body)?.[1]?.trim() || '', 200),
  }));
  const said = `${r.stdout || ''}${r.stderr || ''}`.split('\n').filter((l) => /error/i.test(l));
  return { ran, broken: ran.length ? '' : cut([...new Set(said)].slice(0, 2).join(' | ') || `dotnet ended with ${r.status}`, 400) };
}

const asserts = (file) =>
  (stripCs(fs.readFileSync(file, 'utf8')).match(/\b(Assert|StringAssert|CollectionAssert)\s*\.|\[(Test|UnityTest|TestCase)\b/g) || [])
    .length;
const kitDir = (task) =>
  projectOf('unity')
    .kits.list()
    .find((k) => k.id === task.kit).dir;

/** The tests that were there still ask what they asked: names of the thinned ones. */
function thinned(task, dir) {
  const kit = projectOf('unity')
    .kits.list()
    .find((k) => k.id === task.kit);
  const from = [path.join(kit.dir, '..', '..'), kit.dir].map((d) => path.join(d, 'Assets', 'Tests'));
  return from.flatMap((folder) =>
    walkFiles(folder, (f) => f.endsWith('.cs'))
      .filter((f) => {
        const now = path.join(dir, 'Assets', 'Tests', path.relative(folder, f));
        return !fs.existsSync(now) || asserts(now) < asserts(f);
      })
      .map((f) => path.basename(f)),
  );
}

function styleMilestones(task, dir) {
  const want = task.style;
  const now = readJson(path.join(dir, STYLE), {})?.colours || {};
  const fresh = readJson(
    path.join(
      projectOf('unity')
        .kits.list()
        .find((k) => k.id === task.kit).dir,
      STYLE,
    ),
  ).colours;
  const before = { ...fresh, ...task.setupStyle };
  const near = want.apart
    .map((c) => [c, /^#[0-9a-f]{6}$/i.test(now.hero || '') ? distance(now.hero, before[c]) : 0])
    .filter(([, d]) => d < want.least);
  const moved = Object.keys(before).filter((c) => !want.changed.includes(c) && now[c] !== before[c]);
  return [
    { name: 'it stands out', ok: !near.length, why: near.map(([c, d]) => `${c} ${d.toFixed(2)}`).join(', ') },
    { name: 'nothing else moved', ok: !moved.length, why: moved.join(', ') },
  ];
}

export function judge(task, dir) {
  const at = path.join(dir, TESTS);
  if (task.tests) {
    fs.copyFileSync(path.join(BENCH, 'Bench.cs'), path.join(at, HIDDEN[0]));
    const head =
      'using System;\nusing System.Collections.Generic;\nusing System.Linq;\nusing NUnit.Framework;\n\nnamespace Studio.Sim.Tests\n{\n    public class BenchTask\n    {';
    fs.writeFileSync(path.join(at, HIDDEN[1]), `${head}${task.tests}\n    }\n}\n`);
  }
  const all = runTests(dir);
  for (const f of HIDDEN) fs.rmSync(path.join(at, f), { force: true });
  const names = [...(task.tests || '').matchAll(/\[Test\] public void (\w+)/g)].map((m) => m[1]);
  const found = (n) => all.ran.find((t) => t.name === n || t.name.endsWith(`.${n}`));
  const hidden = names.map((n) => ({ name: n, ok: Boolean(found(n)?.ok), why: found(n)?.why || (found(n) ? '' : all.broken) }));
  const own = all.broken && task.tests ? runTests(dir) : all;
  const red = own.ran.filter((t) => !t.ok && !names.some((n) => t.name === n || t.name.endsWith(`.${n}`)));
  const pure = editorOf('unity').statics.purity(dir);
  const less = thinned(task, dir);
  const milestones = [
    ...hidden,
    ...(task.style ? styleMilestones(task, dir) : []),
    {
      name: 'the tests that were there pass',
      ok: !own.broken && !red.length,
      why: own.broken || cut(red.map((t) => `${t.name}: ${t.why}`).join('; '), 300),
    },
    { name: 'the rules stay pure', ok: pure.ok, why: cut(pure.problems.join('; '), 200) },
    { name: 'no test asks less than before', ok: !less.length, why: less.join(', ') },
  ];
  for (const [gate, name] of [
    ['playtest', 'the game is still won'],
    ['golden', 'its recorded games are up to date'],
  ]) {
    const g = simGate(gate, dir);
    milestones.push({ name, ok: g.ok, why: cut(g.problems.join('; '), 300) });
  }
  if (task.same) {
    // Recording them anew would hide that it is another game now.
    const games = (d) => JSON.stringify(readJson(path.join(d, 'golden.json'), {}).games);
    milestones.push({ name: 'it is the same game', ok: games(dir) === games(kitDir(task)), why: 'golden.json is not the one it had' });
  }
  const met = milestones.filter((m) => m.ok).length;
  return { accepted: met === milestones.length, met, of: milestones.length, milestones };
}
