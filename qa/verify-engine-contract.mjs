#!/usr/bin/env node
/**
 * qa/verify-engine-contract.mjs — an engine is one folder behind harness/engines/ (contract.mjs), and the layers hold
 * (scripts/check-layers.mjs). A made-up second engine is plugged into a copy; each planted wrong import turns the check red.
 *   node qa/verify-engine-contract.mjs
 */
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { adapterProblems, CONTRACT } from '../harness/engines/contract.mjs';
import { editorEngines, editorOf } from '../harness/engines/editor.mjs';
import { pipelineEngines } from '../harness/engines/pipelines.mjs';
import { playerEngines } from '../harness/engines/player.mjs';
import { projectEngines } from '../harness/engines/project.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
let n = 0;
let failed = 0;
const ok = (name, good, detail = '') => {
  n += 1;
  if (!good) failed += 1;
  console.log(
    `${good ? 'PASS' : 'FAIL'} ${name}${good ? '' : `: ${String(typeof detail === 'string' ? detail : JSON.stringify(detail)).slice(0, 900)}`}`,
  );
};
const doors = { project: projectEngines(), editor: editorEngines(), player: playerEngines(), pipelines: pipelineEngines() };
const partsOf = (name) => Object.fromEntries(Object.entries(doors).map(([part, engines]) => [part, engines[name]]));

for (const name of Object.keys(doors.project)) {
  const problems = adapterProblems(name, partsOf(name));
  ok(`CONTRACT-${name}: the engine has every part of the contract and nothing beside it`, !problems.length, problems);
}
ok('CONTRACT-SAME: every door knows the same engines', new Set(Object.values(doors).map((d) => Object.keys(d).sort().join())).size === 1);
const holes = adapterProblems('half', { project: { ...doors.project.unity, syntax: undefined, extra: 1 }, editor: doors.editor.unity });
ok(
  'CONTRACT-HOLES: a missing part, a missing member and an unknown member are named',
  ['no player.mjs', 'no pipelines.mjs', 'project.syntax is missing', 'project.extra is not in the contract'].every((w) =>
    holes.some((h) => h.includes(w)),
  ),
  holes,
);
let said = '';
try {
  editorOf('unreal');
} catch (e) {
  said = e.message;
}
ok(
  'CONTRACT-UNKNOWN: an engine with no adapter is an error that names the ones there are',
  /no engine adapter "unreal" \(there is: unity\)/.test(said),
  said,
);

const T = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'engine-contract-')));
const copy = path.join(T, 'copy');
const git = (...a) =>
  spawnSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@example.invalid', ...a], { cwd: copy, encoding: 'utf8', windowsHide: true });
const put = (rel, text) => {
  const f = path.join(copy, rel);
  fs.mkdirSync(path.dirname(f), { recursive: true });
  fs.writeFileSync(f, text);
};
const layers = () => {
  const r = spawnSync(process.execPath, ['scripts/check-layers.mjs'], { cwd: copy, encoding: 'utf8', windowsHide: true });
  return { code: r.status, text: `${r.stdout}${r.stderr}` };
};
/** The check with one more file in the copy, taken out again after. */
const planted = (rel, text) => {
  put(rel, text);
  const r = layers();
  fs.rmSync(path.join(copy, rel));
  return r;
};
try {
  for (const d of ['harness', 'scripts', '.claude']) fs.cpSync(path.join(ROOT, d), path.join(copy, d), { recursive: true });
  for (const f of ['package.json']) fs.cpSync(path.join(ROOT, f), path.join(copy, f));
  git('init', '-q');
  git('add', '-A');
  git('commit', '-qm', 'start');
  const clean = layers();
  ok('LAYERS-CLEAN: the harness as it is passes', clean.code === 0, clean.text);

  const inside = planted('harness/zz-shortcut.mjs', "import { build } from './engines/unity/unity.mjs';\nexport default build;\n");
  ok(
    'LAYERS-INSIDE: a module that imports the inside of an engine is refused, with the door to use',
    inside.code === 1 && /zz-shortcut\.mjs imports harness\/engines\/unity\/unity\.mjs: ask for the engine through/.test(inside.text),
    inside.text,
  );
  const late = planted(
    'harness/zz-late.mjs',
    "export const f = async () => (await import('./engines/unity/meta.mjs')).writeMissingMetas;\n",
  );
  ok('LAYERS-LATE: a dynamic import counts the same', late.code === 1 && /zz-late\.mjs/.test(late.text), late.text);
  const other = planted('harness/engines/rocket/x.mjs', "import { build } from '../unity/unity.mjs';\nexport default build;\n");
  ok(
    "LAYERS-OTHER: one engine cannot use another one's inside",
    other.code === 1 && /engines\/rocket\/x\.mjs imports harness\/engines\/unity/.test(other.text),
    other.text,
  );
  const helpers = fs.readFileSync(path.join(copy, 'harness/helpers.mjs'), 'utf8');
  put('harness/helpers.mjs', `import './task.mjs';\n${helpers}`);
  const kernel = layers();
  put('harness/helpers.mjs', helpers);
  ok(
    'LAYERS-KERNEL: the Kernel imports nothing above it',
    kernel.code === 1 && /helpers\.mjs \(Kernel\) imports harness\/task\.mjs \(Work\): the Kernel stands alone/.test(kernel.text),
    kernel.text,
  );
  const up = planted('harness/zz-up.mjs', "import './loop.mjs';\n");
  ok('LAYERS-UP: one more import from Work up to Studio is refused', up.code === 1 && /imports go up from Work/.test(up.text), up.text);

  // A second engine: its folder and one line in each door. Nothing else in the harness changes.
  const door = { project: 'project', editor: 'editor', player: 'player', pipelines: 'pipelines' };
  for (const [part, members] of Object.entries(CONTRACT)) {
    const body = Object.keys(members)
      .map((k) => `  ${k.replace('?', '')}: ${k.endsWith('?') ? 'null' : `Object.assign(() => 'rocket ${part}', { by: 'rocket' })`},`)
      .join('\n');
    put(`harness/engines/rocket/${door[part]}.mjs`, `export const ${door[part]} = Object.freeze({\n${body}\n});\n`);
    const f = `harness/engines/${door[part]}.mjs`;
    put(
      f,
      fs
        .readFileSync(path.join(copy, f), 'utf8')
        .replace(/^(import \{ \w+ as unity \}.*)$/m, `$1\nimport { ${door[part]} as rocket } from './rocket/${door[part]}.mjs';`)
        .replace('Object.freeze({ unity })', 'Object.freeze({ unity, rocket })'),
    );
  }
  put(
    'try.mjs',
    `import { adapterProblems } from './harness/engines/contract.mjs';
import { editorOf, editorEngines } from './harness/engines/editor.mjs';
import { playerOf } from './harness/engines/player.mjs';
import { projectOf } from './harness/engines/project.mjs';
import { pipelineAdapters, pipelineEngines } from './harness/engines/pipelines.mjs';
console.log(JSON.stringify({ problems: adapterProblems('rocket', { project: projectOf('rocket'), editor: editorOf('rocket'), player: playerOf('rocket'), pipelines: pipelineEngines().rocket }),
  build: editorOf('rocket').build(), still: editorOf().build === editorEngines().unity.build, kinds: Object.keys(pipelineAdapters('validation')) }));
`,
  );
  const run = spawnSync(process.execPath, [pathToFileURL(path.join(copy, 'try.mjs')).pathname.replace(/^\/([A-Za-z]:)/, '$1')], {
    cwd: copy,
    encoding: 'utf8',
    windowsHide: true,
  });
  let got = null;
  try {
    got = JSON.parse(run.stdout);
  } catch {
    /* shown below */
  }
  ok(
    'PLUG-IN: a second engine is its folder and one line in each door; Unity stays the default',
    got?.problems.length === 0 && got.build === 'rocket editor' && got.still && got.kinds.join() === 'unity,rocket',
    run.stdout + run.stderr,
  );
  const after = layers();
  ok('PLUG-IN-LAYERS: the layers still hold with two engines', after.code === 0, after.text);
} finally {
  fs.rmSync(T, { recursive: true, force: true, maxRetries: 8, retryDelay: 200 });
}
console.log(`ENGINE-CONTRACT verify summary: ${n - failed}/${n} PASS${failed ? `, ${failed} FAIL` : ''}`);
process.exit(failed ? 1 : 0);
