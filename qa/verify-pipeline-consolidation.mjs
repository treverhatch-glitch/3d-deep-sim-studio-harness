#!/usr/bin/env node
/**
 * qa/verify-pipeline-consolidation.mjs — studio/pipelines.json is true: one canonical pipeline per domain, and a gate
 * that cannot be skipped really runs it. The rules (R1-R8) are in harness/pipelines/registry.mjs; R9 runs each closed
 * row's probe (qa/pipeline-probes/<domain>.mjs, see _example.mjs there); MUT breaks every link in memory and expects
 * R3 and R4 to notice. First the verifier checks itself on made-up studios (SELF-*).
 *   node qa/verify-pipeline-consolidation.mjs [--root <dir>] [--registry <file>] [--strict]
 * An open row is not wired yet: its findings are OPEN lines and fail nothing, but with --strict any open row fails.
 * Exit 0 all pass, 1 a failure, 2 the typescript package is not installed (nothing was checked).
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { callSites, codeReader, compiler, moduleGraph } from '../harness/pipelines/graph.mjs';
import { countsOf, domainProblems, isOpen, mutationProof, orphanProblems, overBaseline, ownerProblems, readRegistry,
  rowProblems } from '../harness/pipelines/registry.mjs';

const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const WHAT = { R1: 'the canonical file is there', R2: 'merged and retired files are gone or shims', R3: 'the gate calls its way to the canonical',
  R4: 'every condition on the way is declared', R5: 'the canonical calls each stage', R6: 'every listed module has a caller',
  R7: 'shims only forward', R8: 'no new judge outside the pipeline' };

/** R9: the row's probe, against the checkout at root. The findings. */
async function probeProblems(root, id) {
  const file = path.join(root, 'qa', 'pipeline-probes', `${id}.mjs`);
  if (!fs.existsSync(file)) return [`no probe: qa/pipeline-probes/${id}.mjs is missing`];
  try {
    const { probe } = await import(pathToFileURL(file).href);
    const r = await probe({ root });
    return ['bad', 'good'].filter((k) => r?.[k]?.ok !== true)
      .map((k) => `the ${k} input was not ${k === 'bad' ? 'refused and recorded' : 'let through and recorded'}: ${r?.[k]?.detail || 'no detail'}`);
  } catch (err) {
    return [`the probe threw: ${err.message}`];
  }
}

/** Every check of one tree: [{ id, status: PASS|FAIL|OPEN, text }] and the registry's counts. */
async function verifyTree({ root, registryFile, strict = false }) {
  const lines = [];
  const say = (id, what, problems, open = false) => lines.push(problems.length
    ? { id, status: open ? 'OPEN' : 'FAIL', text: `${what} -> ${problems.slice(0, 4).join('; ')}${problems.length > 4 ? `; and ${problems.length - 4} more` : ''}` }
    : { id, status: 'PASS', text: what });
  const { registry, problems } = readRegistry(registryFile);
  say('REGISTRY', 'the registry has the right shape', problems);
  if (problems.length) return { lines, counts: null, open: [] };
  const code = codeReader(root);
  const graph = moduleGraph(root);
  const open = registry.domains.filter(isOpen).map((d) => d.id);
  say('R1-domains', 'each domain has one row and one canonical', domainProblems(registry));
  say('R2-owners', 'a module is in one row, as one thing', ownerProblems(registry));
  say('R6-orphans', 'every file of harness/pipelines is in a row', orphanProblems(registry, graph));
  say('BASELINE', 'open rows, declared conditions and operator tools are within the baseline', overBaseline(registry));
  if (strict) say('STRICT', 'every row is closed', open.map((id) => `${id} is open`));
  for (const row of registry.domains) {
    for (const [rule, found] of Object.entries(rowProblems(code, graph, row))) say(`${rule}-${row.id}`, WHAT[rule], found, isOpen(row));
    if (isOpen(row)) continue;
    say(`MUT-${row.id}`, 'a removed or opt-in link is noticed', mutationProof(code, row));
    say(`R9-${row.id}`, 'the gate refuses a bad input and lets a good one through', await probeProblems(root, row.id));
  }
  return { lines, counts: countsOf(registry), open };
}

// ---------- the verifier's own check, on made-up studios ----------

const RUN = JSON.stringify(pathToFileURL(path.join(REPO, 'harness', 'pipelines', 'run.mjs')).href);
const TASK = `import { audioAtDone } from './pipelines/audio/core.mjs';
export function completeTask(id, { studio, cfg = {} } = {}) {
  const target = id ? { id } : null;
  if (!target) return null;
  const refusal = audioAtDone(target, studio);
  if (refusal) return { error: 'audio-gate', why: refusal };
  return { closed: id };
}
`;
const CORE = `import fs from 'node:fs';
import path from 'node:path';
import { definePipeline, runPipelineSync } from ${RUN};
import { checkSound } from '../../audio-gate.mjs';
const pipeline = definePipeline({ domain: 'audio', stages: [
  { id: 'gate', run: ({ studio, task }) => checkSound(fs.readFileSync(path.join(studio, task + '.wav'), 'utf8')) },
] });
export function audioAtDone(target, studio) {
  const r = runPipelineSync(pipeline, { task: target.id, studio }, { key: target.id, root: studio, emit: () => {} });
  return r.ok ? null : r.failures[0].why;
}
`;
const FILES = {
  'harness/task.mjs': TASK,
  'harness/pipelines/audio/core.mjs': CORE,
  'harness/audio-gate.mjs': "export const checkSound = (t) => ({ ok: t !== 'clipped', why: t === 'clipped' ? 'it clips' : '' });\n",
  'harness/audio-done.mjs': `import { audioAtDone } from './pipelines/audio/core.mjs';
export function audioGateAtDone(target, studio) {
  console.error('[audio-done] deprecated: use harness/pipelines/audio/core.mjs');
  return audioAtDone(target, studio);
}
`,
  'harness/flakes.mjs': 'export const isFlaky = (n) => n.length > 3;\n',
  'harness/reader.mjs': "import { isFlaky } from './flakes.mjs';\nexport const read = (n) => isFlaky(n);\n",
  'qa/pipeline-probes/audio.mjs': fs.readFileSync(path.join(REPO, 'qa', 'pipeline-probes', '_example.mjs'), 'utf8'),
};
const emptyRow = (id) => ({ id, status: 'open', canonical: `harness/pipelines/${id}/core.mjs`, rationale: 'made up',
  gate: { kind: 'task-done', caller: 'harness/task.mjs:completeTask', chain: ['harness/task.mjs#completeTask', `harness/pipelines/${id}/core.mjs#run`] } });
const NO_TARGET = { at: 'harness/task.mjs#completeTask', text: 'return if !target', why: 'no such task' };

function goodRegistry() {
  const audio = { ...emptyRow('audio'), status: 'closed',
    stages: [{ id: 'gate', module: 'harness/audio-gate.mjs', symbol: 'checkSound' }], merged: ['harness/audio-done.mjs'],
    shims: [{ path: 'harness/audio-done.mjs', forwardsTo: 'harness/pipelines/audio/core.mjs' }],
    judges: { symbols: ['harness/flakes.mjs#isFlaky'], callers: { 'harness/reader.mjs': 1 } } };
  audio.gate = { ...audio.gate, chain: ['harness/task.mjs#completeTask', 'harness/pipelines/audio/core.mjs#audioAtDone'], guards: [NO_TARGET] };
  const rest = ['asset', 'unity-validation', 'visual-qa', 'config-kickoff', 'lane-hardware', 'train-verify'].map(emptyRow);
  return { schema: 1, baseline: { open: 6, guards: 1, operator: 0 }, infra: [], domains: [audio, ...rest] };
}

/** Verifies a made-up studio: the good one with `files` laid over it (null: taken out) and `edit` made to its registry. */
async function trial({ files = {}, edit = () => {}, strict = false } = {}) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'pipelines-'));
  try {
    for (const [rel, text] of Object.entries({ ...FILES, ...files })) {
      if (text === null) continue;
      fs.mkdirSync(path.dirname(path.join(root, rel)), { recursive: true });
      fs.writeFileSync(path.join(root, rel), text);
    }
    const registry = goodRegistry();
    edit(registry, registry.domains[0]);
    const registryFile = path.join(root, 'pipelines.json');
    fs.writeFileSync(registryFile, JSON.stringify(registry));
    const { lines } = await verifyTree({ root, registryFile, strict });
    return lines.filter((l) => l.status === 'FAIL');
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
}

const swap = (text, from, to) => { if (!text.includes(from)) throw new Error(`the made-up file has no "${from}"`); return text.replace(from, to); };
const task = (from, to) => ({ files: { 'harness/task.mjs': swap(TASK, from, to) } });
const CALL = 'const refusal = audioAtDone(target, studio);';

/** [name, the id that must fail, what is made wrong, words the finding must have] */
const VIOLATIONS = [
  ['R1 canonical file missing', 'R1-audio', { files: { 'harness/pipelines/audio/core.mjs': null } }, 'does not exist'],
  ['R1 a domain with no row', 'R1-domains', { edit: (r) => { r.domains.pop(); r.baseline.open = 5; } }, 'train-verify has no row'],
  ['R1 a domain with two rows', 'R1-domains', { edit: (r) => { r.domains.push({ ...emptyRow('asset') }); r.baseline.open = 7; } }, 'two rows'],
  ['R2 a module in two rows', 'R2-owners', { edit: (r) => { r.domains[1].merged = ['harness/audio-gate.mjs']; } }, 'is in audio and in asset'],
  ['R2 a retired file still there', 'R2-audio', { edit: (r, a) => { a.retired = ['harness/flakes.mjs']; } }, 'still there'],
  ['R3 the call deleted', 'R3-audio', task(CALL, 'const refusal = null;'), 'does not call'],
  ['R3 only named in a message', 'R3-audio', task(CALL, "const refusal = null; const note = 'audioAtDone(target)'; if (note === '') throw new Error(note);"), 'does not call'],
  ['R3 a chain that starts at no gate', 'R3-audio', { edit: (r, a) => { a.gate.kind = 'start-gate'; } }, 'is not where a start-gate gate starts'],
  ['R4 the call behind an opt-in', 'R4-audio', task(CALL, 'let refusal = null; if (cfg.audio) refusal = audioAtDone(target, studio);'), 'cfg.audio'],
  ['R4 the call behind &&', 'R4-audio', task(CALL, 'const refusal = cfg.audio && audioAtDone(target, studio);'), 'cfg.audio'],
  ['R4 a new early return', 'R4-audio', task(CALL, `if (!cfg.audio) return { closed: id }; ${CALL}`), 'return if !cfg.audio'],
  ['R4 a declared condition that is gone', 'R4-audio', task('if (!target) return null;', ''), 'declared condition is not there'],
  ['R5 a stage nobody calls', 'R5-audio', { files: { 'harness/pipelines/audio/core.mjs': swap(CORE, 'checkSound(fs.readFileSync', 'String(fs.readFileSync') } }, 'stage gate'],
  ['R6 a pipeline file in no row', 'R6-orphans', { files: { 'harness/pipelines/audio/second.mjs': 'export const x = 1;\n' } }, 'second.mjs is in no row'],
  ['R6 a stage only tests call', 'R6-audio', { files: { 'harness/lonely.mjs': 'export const x = 1;\n' },
    edit: (r, a) => { a.stages.push({ id: 'lonely', module: 'harness/lonely.mjs', symbol: 'x' }); } }, 'lonely.mjs is called by nothing'],
  ['R7 a shim with logic', 'R7-audio', { files: { 'harness/audio-done.mjs': swap(FILES['harness/audio-done.mjs'], '  return', '  if (!target) return null;\n  return') } }, 'logic of its own'],
  ['R7 a shim that says nothing', 'R7-audio', { files: { 'harness/audio-done.mjs': "export { audioAtDone } from './pipelines/audio/core.mjs';\n" } }, 'no deprecation line'],
  ['R8 a new judge', 'R8-audio', { files: { 'harness/other.mjs': "import { isFlaky } from './flakes.mjs';\nexport const y = isFlaky('abcd');\n" } }, 'other.mjs judges by itself'],
  ['R9 no probe', 'R9-audio', { files: { 'qa/pipeline-probes/audio.mjs': null } }, 'no probe'],
  ['R9 a gate that runs and is not listened to', 'R9-audio', task("if (refusal) return { error: 'audio-gate', why: refusal };", ''), 'the bad input was not refused'],
  ['BASELINE a count that rose', 'BASELINE', { edit: (r, a) => { a.operator = [{ module: 'harness/reader.mjs', why: 'a tool' }]; } }, 'operator: 1, over the baseline of 0'],
  ['STRICT with an open row', 'STRICT', { strict: true }, 'asset is open'],
];

/** A gate that starts a script, and one handed over as an argument: every link is broken in turn. */
const LINKS = {
  'harness/task.mjs': `import { spawnSync } from 'node:child_process';
import path from 'node:path';
import { gates } from './gates.mjs';
export function completeTask(id) { return gates(id, { asset: assetGate }); }
function assetGate(id) { return spawnSync(process.execPath, [path.join('/x', 'harness', 'core.mjs'), id]); }
`,
  'harness/gates.mjs': 'export const gates = (id, o) => o.asset(id);\n',
  'harness/core.mjs': 'export function run() { return 1; }\nif (process.argv[1] === import.meta.url) run();\n',
};
const LINK_ROW = { canonical: 'harness/core.mjs', gate: { kind: 'task-done', caller: 'harness/task.mjs:completeTask',
  chain: ['harness/task.mjs#completeTask', 'harness/task.mjs#assetGate', 'harness/core.mjs#cli', 'harness/core.mjs#run'],
  passed: [{ ref: 'harness/task.mjs#assetGate', why: 'gates calls it' }] } };

/** What the call reader must see and must not see: [name, from-file text, expected kinds]. */
const READS = [
  ['a stand-in for tests is no condition', "import { go } from './b.mjs';\nexport function f(deps) { const g = deps.go || go; return g(); }", 'call:'],
  ['a promise callback', "export function f() { return import('./b.mjs').then((m) => m.go()); }", 'call:'],
  ['a taken-apart dynamic import', "export async function f() { const { go } = await import('./b.mjs'); return go(); }", 'call:'],
  ['a table of functions', "import { go } from './b.mjs';\nexport function f(x) { const d = { run: go, ...x }; return d.run(); }", 'call:'],
  ['a table handed to a helper', "import { go } from './b.mjs';\nfunction help({ d, on }) { if (on) d.run(); }\nexport function f(x) { const d = { run: go }; if (!x) return 1; help({ d, on: x }); }",
    'call:on,return if !x'],
  ['an early refusal is no way past', "import { go } from './b.mjs';\nexport function f(x) { if (!x) return { error: 'no' }; return go(); }", 'call:'],
  ['the same name from another file', "import { go } from './c.mjs';\nexport function f() { return go(); }", ''],
  ['given to a function that may call it', "import { go } from './b.mjs';\nexport function f(x) { return x(go); }", 'passed:'],
  ['a continue in an earlier loop', "import { go } from './b.mjs';\nexport function f(l) { for (const x of l) { if (x) continue; } return go(); }", 'call:'],
];

async function selfCheck() {
  const out = [];
  const add = (name, ok, detail) => out.push({ id: `SELF-${name.replace(/[^A-Za-z0-9]+/g, '-')}`, status: ok ? 'PASS' : 'FAIL', text: `${name}${ok ? '' : ` -> ${detail}`}` });
  const good = await trial();
  add('a sound registry passes', !good.length, good.map((l) => `${l.id}: ${l.text}`).join(' | '));
  for (const [name, id, change, says] of VIOLATIONS) {
    const found = await trial(change);
    const hit = found.find((l) => l.id === id && l.text.includes(says));
    add(`${name} fails`, Boolean(hit), `expected ${id} with "${says}", got ${found.map((l) => `${l.id}: ${l.text}`).join(' | ') || 'no failure'}`);
  }
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'reads-'));
  try {
    const found = mutationProof(codeReader(root, LINKS), LINK_ROW);
    add('MUT breaks a script link and a handed-over link', !found.length, found.join('; '));
    const bare = mutationProof(codeReader(root, { ...LINKS, 'harness/gates.mjs': '', 'harness/core.mjs': 'export function run() {}' }), LINK_ROW);
    add('MUT says when there is no call to break', bare.length === 1 && bare[0].includes('no call to break'), bare.join('; '));
    for (const [name, text, want] of READS) {
      const code = codeReader(root, { 'a.mjs': text, 'b.mjs': 'export const go = () => 1;', 'c.mjs': 'export const go = () => 2;' });
      const r = callSites(code, 'a.mjs#f', 'b.mjs#go');
      const got = r.sites.map((s) => `${s.kind}:${s.guards.join(',')}`).join(' ');
      add(`reads ${name}`, got === want && !r.error, `expected "${want}", got "${got}" ${r.error}`);
    }
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
  return out;
}

async function main() {
  const arg = (n) => { const i = process.argv.indexOf(n); return i > 0 ? process.argv[i + 1] : null; };
  try { compiler(); } catch (err) {
    console.error(`[pipelines] the typescript package is not installed (npm ci); nothing was checked: ${err.code || err.message}`);
    process.exitCode = 2;
    return;
  }
  const root = path.resolve(arg('--root') || REPO);
  const registryFile = path.resolve(arg('--registry') || path.join(root, 'studio', 'pipelines.json'));
  const self = await selfCheck();
  const { lines, counts, open } = await verifyTree({ root, registryFile, strict: process.argv.includes('--strict') });
  const all = [...self, ...lines];
  for (const l of all) console.log(`${l.status} ${l.id}: ${l.text}`);
  if (counts) console.log(`open rows: ${open.join(', ') || 'none'}; counts: ${Object.entries(counts).map(([k, v]) => `${k} ${v}`).join(', ')}`);
  const judged = all.filter((l) => l.status !== 'OPEN');
  const failed = judged.filter((l) => l.status === 'FAIL').length;
  console.log(`PIPELINES verify summary: ${judged.length - failed}/${judged.length} PASS${open.length ? ` (${all.length - judged.length} finding(s) on open rows)` : ''}`);
  process.exitCode = failed ? 1 : 0;
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) await main();
