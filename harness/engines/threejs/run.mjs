#!/usr/bin/env node
/**
 * harness/engines/threejs/run.mjs — a Three.js game from the command line (npm run engine starts it).
 *   node harness/engines/threejs/run.mjs sim <folder>                          the rules are pure, their tests pass; no browser
 *   node harness/engines/threejs/run.mjs gate <folder>                         everything a land asks, the game in a browser included
 *   node harness/engines/threejs/run.mjs build <folder> [--target web|page] [--out <folder>]
 *   node harness/engines/threejs/run.mjs capture <folder> --out <folder>       pictures of a whole game
 * Exit: 0 good, 1 a check failed, 3 not run (no browser here, or the machine is busy).
 */
import fs from 'node:fs';
import path from 'node:path';
import { readJson } from '../../fsafe.mjs';
import { flagOf } from '../../helpers.mjs';
import { isMain } from '../../is-main.mjs';
import { mainRoot } from '../../main-root.mjs';
import { editor } from './editor.mjs';
import { isThree } from './layout.mjs';
import { build, capture } from './play.mjs';

const NOT_RUN = /no browser is here|did not start:/;
/** The recorded games end as recorded: the first look at a changed rule, before the land's own gates (harness/sim-gates.mjs). */
function recorded(dir) {
  const kept = readJson(path.join(dir, 'golden.json'), null)?.games || [];
  if (!kept.length) return { ok: false, problems: ['golden.json is missing: node harness/sim-gates.mjs golden <folder> --update'] };
  const r = editor.rules.play(dir, { seeds: kept.map((g) => g.seed).join(',') });
  if (r.error) return { ok: false, problems: [r.error] };
  const other = r.games.filter((g) => !kept.some((k) => k.seed === g.seed && k.hash === g.hash));
  return {
    ok: !other.length,
    total: r.games.length,
    problems: other.map((g) => `seed ${g.seed} ended ${g.outcome || 'open'} at tick ${g.tick}, not as recorded`),
  };
}

export function gate(dir, { log = console.log, root = mainRoot() } = {}) {
  const { names, run } = editor.tests;
  const steps = [
    ['text', () => editor.statics.stage(dir, { root })],
    ['rules', () => editor.sim(dir, { log })],
    ['recorded games', () => recorded(dir)],
    [
      'types',
      () => {
        const r = editor.validators({ dir, log });
        return { ok: r.ran && r.ok, problems: r.ran ? r.results.flatMap((x) => x.problems) : [r.why] };
      },
    ],
    ['parts', () => run(dir, names.edit, { log })],
    ['game in a browser', () => run(dir, names.play, { heavyRoot: root, log })],
    ['build', () => build(dir, 'web', { log })],
  ];
  for (const [name, step] of steps) {
    const t0 = Date.now();
    const r = step();
    const s = ((Date.now() - t0) / 1000).toFixed(1);
    for (const w of r.warnings || []) log(`[threejs] WARN ${w}`);
    if (r.ok) {
      log(`[threejs] PASS ${name} (${s} s)`);
      continue;
    }
    if (r.busy || (r.problems || []).some((p) => NOT_RUN.test(p))) return { ok: false, notRun: r.problems[0] };
    return { ok: false, step: name, problems: r.problems || [] };
  }
  return { ok: true, problems: [] };
}

function main([cmd, folder, ...rest]) {
  const flag = flagOf(rest);
  const dir = path.resolve(folder || '.');
  if (!isThree(dir)) {
    console.error(`[threejs] ${folder || '.'} is not a Three.js game of the harness (no modules.json and package.json)`);
    return 1;
  }
  const say = (r, good) => {
    for (const p of r.problems || []) console.error(`[threejs] FAIL ${p}`);
    if (r.ok) console.log(`[threejs] ${good}`);
    return r.ok ? 0 : r.busy || (r.problems || []).some((p) => NOT_RUN.test(p)) ? 3 : 1;
  };
  if (cmd === 'sim') return say(editor.sim(dir), 'PASS the rules');
  if (cmd === 'build') {
    const r = build(dir, flag('target') || 'web', { out: flag('out'), log: console.log });
    return say(r, `built: ${r.output}`);
  }
  if (cmd === 'capture') {
    const outDir = path.resolve(flag('out') || path.join(dir, 'captures'));
    fs.mkdirSync(outDir, { recursive: true });
    return say(capture({ project: dir, outDir, log: console.log }), `pictures in ${outDir}`);
  }
  if (cmd !== 'gate') {
    console.error('Usage: node harness/engines/threejs/run.mjs sim|gate|build|capture <folder>');
    return 2;
  }
  const r = gate(dir);
  if (r.notRun) {
    console.error(`[engine-gate] NOT RUN ${r.notRun}`);
    return 3;
  }
  return say(r, 'PASS the whole game');
}
if (isMain(import.meta.url)) process.exitCode = main(process.argv.slice(2));
