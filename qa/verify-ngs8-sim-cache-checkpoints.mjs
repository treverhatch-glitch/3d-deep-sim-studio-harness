#!/usr/bin/env node
/**
 * qa/verify-ngs8-sim-cache-checkpoints.mjs — PR-09: the Unity sim's core state stays the game's own (the save and replay
 * helpers sit beside it), the C# purity gate finds loops that depend on hash order and no others, and a kept compile
 * lives in one store that really skips work. The check that needs .NET says SKIP and counts as not run without it.
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath, pathToFileURL } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const TPL = path.join(ROOT, 'engine', '_unity');
const load = (rel) => import(pathToFileURL(path.join(ROOT, rel)).href);
const read = (...p) => fs.readFileSync(path.join(TPL, ...p), 'utf8');
const results = [];
let skipped = 0;
async function check(id, name, fn) {
  let detail = '';
  try { await fn(); } catch (err) { detail = err?.message || String(err); }
  results.push(!detail);
  if (detail) console.error(`FAIL ${id}: ${name} -> ${detail}`); else console.log(`PASS ${id}: ${name}`);
}
const assert = (cond, msg) => { if (!cond) throw new Error(typeof msg === 'string' ? msg : JSON.stringify(msg)); };
const { stripCs } = await load('harness/cs-strip.mjs');
const code = (...p) => stripCs(read(...p));

await check('PR09-01', 'Sim.cs: no save version and no action counter in SimState, no throw in a step, nothing used from the helpers', () => {
  const sim = code('Assets', 'Sim', 'Sim.cs');
  const helper = code('Assets', 'Sim', 'Sim.Replay.cs');
  const names = [...helper.matchAll(/public (?:static|const) [\w<>, ]+? (\w+)\s*(?:\(|=)/g)].map((m) => m[1]).filter((n) => n !== 'Step');
  assert(names.includes('ComputeStateHash') && names.includes('CurrentSchemaVersion'), names);
  assert(!/SchemaVersion|UnknownAction|\bthrow\b/.test(sim), 'the core state or the step changed');
  const used = names.filter((n) => new RegExp(`\\b${n}\\b`).test(sim));
  assert(!used.length, `Sim.cs uses ${used.join(', ')}`);
  assert(!/\.SchemaVersion/.test(helper.slice(helper.indexOf('string ComputeStateHash'), helper.indexOf('StepResult Step('))), 'the hash holds a save version');
});

await check('PR09-02', 'no C# file of the template uses a member SimState and Sim do not have', () => {
  const gone = /\bUnknownAction\w*|\bThrowOnUnknownAction\b|\bResetTelemetry\b|\b[sS]tate\s*\.\s*SchemaVersion\b/;
  const hits = [];
  const walk = (dir) => {
    for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
      const f = path.join(dir, e.name);
      if (e.isDirectory()) { if (!/^(bin|obj)$/.test(e.name)) walk(f); continue; }
      if (!e.name.endsWith('.cs')) continue;
      stripCs(fs.readFileSync(f, 'utf8')).split('\n').forEach((l, i) => { if (gone.test(l)) hits.push(`${path.relative(TPL, f).split(path.sep).join('/')}:${i + 1}`); });
    }
  };
  walk(path.join(TPL, 'Assets')); walk(path.join(TPL, 'tools'));
  assert(!hits.length, `will not compile: ${hits.join(', ')}`);
});

const { simPurity } = await load('harness/engines/unity/unity.mjs');
const T = fs.mkdtempSync(path.join(os.tmpdir(), 'pr09-'));
let k = 0;
const purity = (files) => {
  const d = path.join(T, `p${k += 1}`, 'Assets', 'Sim');
  fs.mkdirSync(d, { recursive: true });
  fs.writeFileSync(path.join(d, 'Sim.asmdef'), JSON.stringify({ name: 'Sim', references: [], noEngineReferences: true }));
  for (const [n, t] of Object.entries(files)) fs.writeFileSync(path.join(d, n), t);
  return simPurity(path.dirname(path.dirname(d))).problems;
};
const loop = (decl, over) => `class A {\n  ${decl}\n  void F() { foreach (var x in ${over}) { } }\n}\n`;

try {
  await check('PR09-03', 'a foreach over a Dictionary or HashSet, or its Keys/Values, is named with its line', () => {
    const bad = {
      dictionary: loop('Dictionary<string, List<int>> m;', 'm'), keys: loop('Dictionary<int, int> m;', 'this.m.Keys'),
      values: loop('IReadOnlyDictionary<int, int> m;', 'm.Values'), hashSet: loop('HashSet<int> m = new HashSet<int>();', 'm'),
      listed: loop('Dictionary<int, int> m;', 'm.Keys.ToList()'), where: loop('HashSet<int> m;', 'm.Where(q => q > 1)'),
      unknown: loop('', 's.Thing.Keys'),
      inferred: 'class A { void F() {\n var m = new Dictionary<int, int>();\n foreach (\n  var x in m) { } } }\n',
    };
    for (const [n, t] of Object.entries(bad)) assert(purity({ 'A.cs': t }).filter((p) => /A\.cs:3 uses .*iteration order/.test(p)).length === 1, `${n} was not named: ${purity({ 'A.cs': t })}`);
    const other = purity({ 'A.cs': loop('', 's.Stock'), 'State.cs': 'class S { public Dictionary<int, int> Stock; }\n' });
    assert(other.length === 1 && /A\.cs:3/.test(other[0]), `a field declared in another file: ${other}`);
  });

  await check('PR09-04', 'a loop with a fixed order passes: sorted collections, lists, arrays, sorted first, one element; so does the template', () => {
    const good = {
      sortedDictionary: loop('SortedDictionary<int, int> m;', 'm.Keys'), sortedList: loop('SortedList<int, int> m;', 'm.Values'),
      list: loop('List<Dictionary<int, int>> m;', 'm'), array: loop('int[] m;', 'm'), arrayOf: loop('Dictionary<int, int>[] m;', 'm'),
      sorted: loop('Dictionary<int, int> m;', 'm.Keys.OrderBy(q => q)'), element: loop('Dictionary<int, List<int>> m;', 'm[3]'),
      nearest: 'class A {\n void F(Dictionary<int, int> m) { }\n void G(List<int> m) { foreach (var x in m) { } }\n}\n',
    };
    for (const [n, t] of Object.entries(good)) assert(!purity({ 'A.cs': t }).length, `${n}: ${purity({ 'A.cs': t })}`);
    const tpl = simPurity(TPL);
    assert(tpl.ok, tpl.problems);
  });

  await check('PR09-05', 'the C# purity gate still names the wall clock, an unseeded Random, a thread and a script engine', () => {
    const p = purity({ 'A.cs': 'using Jint;\nclass A {\n  long a = DateTime.Now.Ticks;\n  int b = new Random().Next();\n  object c = new Thread(F);\n}\n' }).join('\n');
    for (const re of [/A\.cs:1 .*Jint/, /A\.cs:3 .*wall clock/, /A\.cs:4 .*Random/, /A\.cs:5 .*thread/]) assert(re.test(p), `${re} not in ${p}`);
  });

  await check('PR09-06', 'a kept compile has one store, and a hit really skips the compile', async () => {
    const { noteCompileKey, skipCompileHint } = await load('harness/compile-reuse.mjs');
    const key = { tree: 'a'.repeat(40), version: '6000.3.1f1', defines: ['A'] };
    const ask = (o) => skipCompileHint({ root: T, engine: 'unity', cfg: {}, honours: () => true, ...key, ...o }).hints;
    assert(!ask({}).skipCompile, 'nothing is kept yet');
    noteCompileKey(T, 'unity', { ...key, command: 'build', status: 'pass' });
    assert(ask({}).skipCompile === true && !ask({ tree: 'b'.repeat(40) }).skipCompile && !ask({ defines: ['B'] }).skipCompile, 'the hint follows the key');
    const files = fs.readdirSync(path.join(T, '.studio'), { recursive: true }).map(String).filter((f) => /\.jsonl?$/.test(f));
    assert(files.length === 1 && /unity-compiled\.json$/.test(files[0]), files);
  });
} finally { fs.rmSync(T, { recursive: true, force: true }); }

const dotnet = process.env.STUDIO_DOTNET || 'dotnet';
if (spawnSync(dotnet, ['--version'], { windowsHide: true, encoding: 'utf8', timeout: 60000 }).status !== 0) {
  skipped += 1;
  console.log('SKIP PR09-07: dotnet not found: the C# sim, its helpers and SimTests.cs were NOT compiled or run');
} else {
  await check('PR09-07', 'the sim, its helpers and their tests compile and pass on .NET', async () => {
    const { runSim } = await load('harness/engines/unity/unity.mjs');
    const r = runSim(TPL, { log: () => {} });
    assert(r.ok, r.problems);
  });
}
const passed = results.filter(Boolean).length;
console.log(`\nPR-09 verify summary: ${passed}/${results.length} PASS${skipped ? `, ${skipped} not run (no dotnet)` : ''}`);
process.exit(passed === results.length ? 0 : 1);
