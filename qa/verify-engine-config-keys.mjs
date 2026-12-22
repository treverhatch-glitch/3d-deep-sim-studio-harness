#!/usr/bin/env node
/**
 * qa/verify-engine-config-keys.mjs — a typo under studio/game.json engines.unity is an error with the nearest setting
 * (harness/game-config-check.mjs), every setting the docs and templates name is accepted, and a missing file is said.
 *   node qa/verify-engine-config-keys.mjs [--root <studio>]    --root: check another copy (to show a fail-before)
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const REPO = path.resolve(HERE, '..');
const at = process.argv.indexOf('--root');
const ROOT = at >= 0 ? path.resolve(process.argv[at + 1]) : REPO;
const CLI = path.join(ROOT, 'harness', 'game-config-check.mjs');
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'w1-keys-'));

const results = [];
function check(id, fn) {
  try { fn(); results.push(true); console.log(`PASS ${id}`); } catch (err) { results.push(false); console.log(`FAIL ${id}: ${err.message}`); }
}
const must = (ok, why) => { if (!ok) throw new Error(why); };

let n = 0;
function studio(json = null, dirs = []) {
  const d = path.join(tmp, `s${n += 1}`);
  for (const x of ['studio', ...dirs]) fs.mkdirSync(path.join(d, x), { recursive: true });
  if (json) fs.writeFileSync(path.join(d, 'studio', 'game.json'), typeof json === 'string' ? json : JSON.stringify(json));
  return d;
}
function cli(cwd, ...args) {
  const r = spawnSync(process.execPath, [CLI, ...args], { windowsHide: true, cwd, encoding: 'utf8', timeout: 60000 });
  return { code: r.status, out: `${r.stdout || ''}${r.stderr || ''}`.trim() };
}
const unity = (o) => ({ engines: { unity: o } });
const shown = (r) => `exit ${r.code}: ${r.out}`;

check('typo-is-refused-with-the-nearest-name', () => {
  const r = cli(studio(unity({ gateWorktre: 'x', chek: 'y', quickChek: 'z' })));
  must(r.code === 1, shown(r));
  must(r.out.includes('engines.unity.gateWorktre is not a setting; did you mean gateWorktree?'), shown(r));
  must(r.out.includes('engines.unity.chek is not a setting') && r.out.includes('did you mean quickCheck?'), shown(r));
});
check('a-misspelled-engine-is-refused', () => {
  const r = cli(studio({ engines: { unty: { check: 'x' } } }));
  must(r.code === 1 && r.out.includes('engines.unty is no engine; did you mean unity?'), shown(r));
  const own = cli(studio({ engines: { unity: {}, forge: {} } }));
  must(own.code === 0, shown(own));
});
check('comments-and-other-fragments-keys-are-accepted', () => {
  const r = cli(studio(unity({ _note: 1, gateWorktree: 'g', trim: {}, cache: {}, accelerator: {}, mcp: {}, landRecords: [], twoPhase: {}, rules: {} })));
  must(r.code === 0 && r.out === '', shown(r));
});
check('a-fixture-only-name-is-a-warning', () => {
  const r = cli(studio(unity({ shards: 1 })));
  must(r.code === 0 && /WARN .*engines\.unity\.shards is not read.*rules\.shards/.test(r.out), shown(r));
});
check('templates-and-doc-settings-are-accepted', () => {
  const t = cli(REPO, path.join(REPO, 'studio', 'templates', 'game.unity-starter.json'));
  must(t.code === 0 && !/is not a setting/.test(t.out), shown(t));
  const named = {};
  for (const f of fs.readdirSync(path.join(REPO, 'docs')).filter((x) => x.endsWith('.md'))) {
    const text = fs.readFileSync(path.join(REPO, 'docs', f), 'utf8');
    for (const m of text.matchAll(/engines\.(?:<x>|<name>|unity)\.([a-zA-Z][a-zA-Z0-9]*)/g)) named[m[1]] = 1;
  }
  must(Object.keys(named).length > 40, `only ${Object.keys(named).length} names found in docs`);
  // Every name is given the value 1: a fragment may refuse the value, never the name.
  const r = cli(studio(unity(named)));
  must(!/is not a setting|is not read|unknown key/.test(r.out), shown(r));
});
check('missing-file-with-no-game', () => {
  const r = cli(studio(null, ['cartridges/_template', 'cartridges/example-sim', 'engine/_unity']));
  must(r.code === 0 && r.out.split('\n').length === 1 && /game\.json does not exist/.test(r.out), shown(r));
});
check('missing-file-with-a-game', () => {
  for (const dir of ['cartridges/my-game', 'engine/my-game']) {
    const r = cli(studio(null, [dir]));
    must(r.code === 1 && /does not exist/.test(r.out), `${dir}: ${shown(r)}`);
  }
});
check('missing-file-named-on-the-command-line', () => {
  const r = cli(studio(), path.join(tmp, 'nope.json'));
  must(r.code === 1 && /nope\.json does not exist/.test(r.out), shown(r));
});

fs.rmSync(tmp, { recursive: true, force: true });
console.log(`ENGINE-CONFIG-KEYS verify summary: ${results.filter(Boolean).length}/${results.length} PASS`);
process.exitCode = results.every(Boolean) ? 0 : 1;
