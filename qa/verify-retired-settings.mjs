#!/usr/bin/env node
/**
 * qa/verify-retired-settings.mjs — settings the studio no longer reads: preflight warns about each one set in the
 * environment or .env, prints no value, and no code reads one. Runs preflight in a temp copy.
 *   node qa/verify-retired-settings.mjs
 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { RETIRED, retiredIn } from '../harness/retired-settings.mjs';
import { walkFiles } from '../harness/helpers.mjs';
import { formatTiers, listedNames, pruneTiers, readTiers } from '../scripts/settings-tiers.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const full = (k) => ['STUDIO', k].join('_');
const PLANTED_ENV = full('GATE_REUSE');
const PLANTED_FILE = full('PREPARE');
let failed = 0;
function check(name, fn) {
  try {
    fn();
    console.log(`PASS ${name}`);
  } catch (e) {
    failed += 1;
    console.log(`FAIL ${name}: ${e.message}`);
  }
}

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'retired-settings-'));
for (const d of ['harness', 'scripts']) fs.cpSync(path.join(ROOT, d), path.join(tmp, d), { recursive: true });
fs.mkdirSync(path.join(tmp, 'qa'));
for (const f of fs.readdirSync(path.join(ROOT, 'qa')).filter((n) => n.endsWith('.mjs'))) {
  fs.copyFileSync(path.join(ROOT, 'qa', f), path.join(tmp, 'qa', f));
}
fs.copyFileSync(path.join(ROOT, 'package.json'), path.join(tmp, 'package.json'));
const clean = Object.fromEntries(Object.entries(process.env).filter(([k]) => !k.startsWith(full(''))));
const preflight = (envText, env = {}) => {
  fs.writeFileSync(path.join(tmp, '.env'), envText);
  const r = spawnSync(process.execPath, [path.join(tmp, 'scripts', 'preflight.mjs'), '--quick'],
    { cwd: tmp, encoding: 'utf8', env: { ...clean, ...env }, windowsHide: true });
  assert.match(r.stdout, /\[preflight\] (READY|NOT READY)/, `preflight did not finish: ${String(r.stderr).slice(-400)}`);
  return `${r.stdout}${r.stderr}`;
};
const warned = (out) => out.split('\n').filter((l) => l.includes('is no longer read'));

try {
  check('taking a name out of the tiers list loses nothing else of it', () => {
    const tiers = readTiers(ROOT);
    assert.deepEqual(JSON.parse(formatTiers(tiers)), tiers);
    const names = new Set([...listedNames(tiers), ...Object.keys(tiers.needs)]);
    const one = Object.keys(tiers.hatch)[0];
    names.delete(one);
    const r = pruneTiers(tmp, names);
    const { hatch, maxNames: _m, ...rest } = readTiers(tmp);
    const { hatch: was, maxNames: _w, ...restWas } = tiers;
    assert.deepEqual(rest, restWas);
    assert.deepEqual([r.gone, hatch[one], Object.keys(hatch).length], [[one], undefined, Object.keys(was).length - 1]);
  });
  check('a planted environment value and a planted .env line are each warned about once', () => {
    const lines = warned(preflight(`export ${PLANTED_FILE}="secret-in-file"\r\n`, { [PLANTED_ENV]: 'secret-in-env' }));
    assert.equal(lines.length, 2, lines.join(' | '));
    for (const n of [PLANTED_ENV, PLANTED_FILE]) {
      assert.equal(lines.filter((l) => l.includes(`WARN ${n} is no longer read: `)).length, 1, `no single warning for ${n}`);
    }
  });
  check('no value is printed', () => {
    const out = preflight(`${PLANTED_FILE}=secret-in-file\n`, { [PLANTED_ENV]: 'secret-in-env' });
    assert.ok(!/secret-in-(file|env)/.test(out), 'a planted value is in the output');
  });
  check('a clean environment, an empty line and a commented line warn about nothing', () => {
    assert.deepEqual(warned(preflight(`${PLANTED_FILE}=\n# ${PLANTED_ENV}=off\n`)), []);
    assert.deepEqual(retiredIn({}, ''), []);
  });
  check('every retired name is recognised, and has a sentence', () => {
    const all = Object.keys(RETIRED);
    assert.deepEqual(retiredIn(Object.fromEntries(all.map((k) => [full(k), '1'])), ''), all.map(full));
    assert.ok(Object.isFrozen(RETIRED) && all.every((k) => RETIRED[k].endsWith('.')));
  });
  check('no retired name is in harness/, scripts/ or .claude/hooks', () => {
    const re = new RegExp(`\\b(${Object.keys(RETIRED).map(full).join('|')})\\b`);
    const files = [];
    for (const d of ['harness', 'scripts', '.claude/hooks']) {
      walkFiles(path.join(ROOT, d), () => true, (n) => n === 'node_modules', files);
    }
    assert.ok(files.length > 100, `only ${files.length} files scanned`);
    const hits = files.filter((f) => re.test(fs.readFileSync(f, 'utf8'))).map((f) => path.relative(ROOT, f));
    assert.deepEqual(hits, []);
  });
} finally {
  fs.rmSync(tmp, { recursive: true, force: true });
}
console.log(failed ? `[verify-retired-settings] FAIL ${failed}` : '[verify-retired-settings] PASS');
process.exit(failed ? 1 : 0);
