#!/usr/bin/env node
/**
 * qa/verify-config-registry.mjs — IDEA-01: the studio/game.json fragment registry (harness/config-registry.mjs).
 * Proves on temp folders: fragments load in name order; a key owned twice (or a key and a path under it) refuses to
 * load and names both files; a fragment's validate problems reach game-config-check as errors; an owned top-level key
 * is no longer "unknown"; defaults merge to the same bytes whatever the file order; a new game's config is
 * defaults < engine starter < the game's own keys; and the shipped fragments load clean.
 *   node qa/verify-config-registry.mjs      exit 0 only when every check passes
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import * as R from '../harness/config-registry.mjs';
import { checkGameConfig } from '../harness/game-config-check.mjs';
import { newGameConfig } from '../scripts/new-game-config.mjs';

const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const results = [];
async function check(id, fn) {
  try {
    const detail = await fn();
    results.push({ id, ok: true, detail: detail || '' });
  } catch (err) {
    results.push({ id, ok: false, detail: err.message });
  }
}
const must = (cond, msg) => { if (!cond) throw new Error(msg); };
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'cfg-registry-'));
let n = 0;
function dirWith(files) {
  const d = path.join(tmp, `set-${n += 1}`);
  fs.mkdirSync(d, { recursive: true });
  for (const [name, body] of Object.entries(files)) fs.writeFileSync(path.join(d, name), `export default ${body};\n`);
  return d;
}
const A = `{ id: 'alpha', keys: ['alpha'], starterDefaults: { alpha: { on: false, n: 3 } },
  validate(cfg) { return cfg.alpha && typeof cfg.alpha.n !== 'number' ? ['alpha.n must be a number'] : []; } }`;
const B = `{ id: 'beta', keys: ['engines.x.beta'], starterDefaults: { engines: { x: { beta: { cap: 20 } } } } }`;

await check('CR-01-load-sorted', async () => {
  const fr = await R.loadFragments(dirWith({ 'b.mjs': B, 'a.mjs': A }));
  must(fr.map((f) => f.id).join(',') === 'alpha,beta', `order ${fr.map((f) => f.id)}`);
  must(R.topKeysOf(fr).join(',') === 'alpha,engines', `top keys ${R.topKeysOf(fr)}`);
  return 'two fragments, name order, top keys alpha+engines';
});

await check('CR-02-duplicate-key-refused', async () => {
  const d = dirWith({ 'a.mjs': A, 'z.mjs': `{ id: 'zed', keys: ['alpha'] }` });
  let msg = '';
  try { await R.loadFragments(d); } catch (err) { msg = err.message; }
  must(/a\.mjs/.test(msg) && /z\.mjs/.test(msg) && /"alpha"/.test(msg), `no refusal naming both files: ${msg || 'it loaded'}`);
  return 'load throws and names both owners';
});

await check('CR-03-nested-overlap-refused', async () => {
  const d = dirWith({ 'b.mjs': B, 'c.mjs': `{ id: 'gamma', keys: ['engines.x.beta.cap'] }` });
  let msg = '';
  try { await R.loadFragments(d); } catch (err) { msg = err.message; }
  must(/already owned/.test(msg), `a path under an owned key loaded: ${msg || 'no error'}`);
  const ok = await R.loadFragments(dirWith({ 'b.mjs': B, 'c.mjs': `{ id: 'gamma', keys: ['engines.x.gamma'] }` }));
  must(ok.length === 2, 'sibling paths under one top key must load');
  return 'a.b vs a.b.c refused; a.b vs a.c fine';
});

await check('CR-04-bad-shape-and-repeated-id', async () => {
  const p1 = R.ownershipProblems([{ id: 'Bad Id', keys: ['k'] }]);
  const p2 = R.ownershipProblems([{ id: 'one', keys: ['k'] }, { id: 'one', keys: ['j'] }]);
  const p3 = R.ownershipProblems([{ id: 'nokeys' }]);
  must(p1.length === 1 && p2.length === 1 && p3.length === 1, `problems ${p1.length}/${p2.length}/${p3.length}`);
  return 'bad id, repeated id, no keys: one problem each';
});

await check('CR-05-validate-reaches-game-config-check', async () => {
  const d = dirWith({ 'a.mjs': A });
  const file = path.join(d, 'game.json');
  fs.writeFileSync(file, JSON.stringify({ cartridge: 'g', alpha: { n: 'three' } }));
  const reg = R.registryReportSync({ file, dir: d });
  must(reg.error === null && reg.problems.length === 1, `report ${JSON.stringify(reg).slice(0, 200)}`);
  const bad = checkGameConfig({ cartridge: 'g', alpha: { n: 'three' } }, reg);
  must(bad.errors.some((e) => /alpha\.n must be a number/.test(e)), `no error: ${JSON.stringify(bad)}`);
  must(!bad.warnings.some((w) => /unknown key "alpha"/.test(w)), 'an owned key still warns as unknown');
  const plain = checkGameConfig({ cartridge: 'g', alpha: { n: 3 } }, null);
  must(plain.warnings.some((w) => /unknown key "alpha"/.test(w)), 'without the registry the key must be unknown (fail-before)');
  return 'problem is an error; owned key known; unknown without the registry';
});

await check('CR-06-load-failure-is-an-error-not-silence', async () => {
  const d = dirWith({ 'a.mjs': A, 'z.mjs': `{ id: 'zed', keys: ['alpha'] }` });
  const reg = R.registryReportSync({ dir: d });
  must(reg.error && /refuse to load/.test(reg.error), `no error on the report: ${JSON.stringify(reg).slice(0, 160)}`);
  must(checkGameConfig({ cartridge: 'g' }, reg).errors.length === 1, 'the load error must be a game-config error');
  const thrown = R.validateConfig({}, [{ id: 'boom', keys: ['b'], validate() { throw new Error('kaput'); } }]);
  must(thrown.length === 1 && /validate threw: kaput/.test(thrown[0]), 'a validate that throws must be a problem line');
  return 'unsound set -> error row; throwing validate -> problem';
});

await check('CR-07-defaults-deterministic', async () => {
  const one = await R.loadFragments(dirWith({ 'a.mjs': A, 'b.mjs': B }));
  const two = await R.loadFragments(dirWith({ '1-b.mjs': B, '2-a.mjs': A }));
  const j1 = JSON.stringify(R.mergedDefaults(one));
  must(j1 === JSON.stringify(R.mergedDefaults(two)), 'file order changed the merged defaults');
  must(j1 === '{"alpha":{"n":3,"on":false},"engines":{"x":{"beta":{"cap":20}}}}', `bytes ${j1}`);
  let msg = '';
  try {
    R.mergedDefaults([{ id: 'p', starterDefaults: { k: { v: 1 } } }, { id: 'q', starterDefaults: { k: { v: 2 } } }]);
  } catch (err) { msg = err.message; }
  must(/differs between p and q/.test(msg), 'two different defaults for one leaf must throw');
  return 'same bytes in any order; clashing leaf throws';
});

await check('CR-08-new-game-merge-order', async () => {
  const root = path.join(tmp, 'studio-root');
  fs.mkdirSync(path.join(root, 'studio', 'templates'), { recursive: true });
  fs.writeFileSync(path.join(root, 'studio', 'templates', 'game.demo-starter.json'),
    JSON.stringify({ _comment: 'x', alpha: { n: 7 }, roles: { shadow: true } }));
  const registry = { error: null, defaults: { alpha: { on: false, n: 3 } } };
  const fixed = () => new Date('2026-01-02T03:04:05.000Z');
  const a = newGameConfig({ root, name: 'my-game', engine: 'demo', now: fixed, registry });
  const want = '{"alpha":{"n":7,"on":false},"cartridge":"my-game","roles":{"shadow":false},"since":"2026-01-02T03:04:05.000Z"}';
  must(JSON.stringify(a.config) === want, `got ${JSON.stringify(a.config)}`);
  const none = newGameConfig({ root, name: 'my-game', engine: '', now: fixed, registry });
  must(none.config.alpha.n === 3 && !('_comment' in none.config), 'no engine: defaults only');
  const broken = newGameConfig({ root, name: 'g', registry: { error: 'fragments refuse to load' } });
  must(broken.config === null && broken.error, 'a registry error must stop the write');
  return 'defaults < engine starter < own keys; comments dropped; error stops it';
});

await check('CR-09-shipped-fragments-load', async () => {
  const fr = await R.loadFragments();
  const rep = R.registryReportSync({ file: path.join(REPO, 'studio', 'game.json') });
  must(rep.error === null, `shipped fragments: ${rep.error}`);
  must(rep.problems.length === 0, `studio/game.json problems: ${rep.problems.join(' | ')}`);
  R.mergedDefaults(fr);
  const starter = path.join(REPO, 'studio', 'templates', 'game.unity-starter.json');
  if (fs.existsSync(starter)) {
    const made = newGameConfig({ root: REPO, name: 'probe-game', engine: 'unity' });
    must(made.error === null, made.error || '');
    const probs = R.validateConfig(made.config, fr);
    must(probs.length === 0, `a new Unity game's config fails its own fragments: ${probs.join(' | ')}`);
  }
  return `${fr.length} shipped fragment(s) load; studio/game.json and a new Unity game's config are clean`;
});

fs.rmSync(tmp, { recursive: true, force: true });
for (const r of results) console.log(`${r.ok ? 'PASS' : 'FAIL'} ${r.id}: ${r.detail}`);
const pass = results.filter((r) => r.ok).length;
console.log(`IDEA-01 verify summary: ${pass}/${results.length} PASS`);
process.exit(pass === results.length ? 0 : 1);
