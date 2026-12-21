#!/usr/bin/env node
/**
 * qa/verify-pr12-standards-id.mjs — Wave 2 PR-12 (Standards ID capacity: AS-99 -> AS-100+) regression suite.
 * Run: node qa/verify-pr12-standards-id.mjs
 */
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath, pathToFileURL } from 'node:url';

const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const std = await import(pathToFileURL(path.join(REPO, 'harness', 'autonomous-standards.mjs')).href);
const { readRegistry, validateRegistry } = std;

const results = [];
function check(id, fn) {
  try {
    const r = fn();
    results.push({ id, ok: Boolean(r?.ok), detail: r?.detail || '' });
  } catch (err) {
    results.push({ id, ok: false, detail: `THREW: ${err?.stack || err?.message || err}` });
  }
}

const realReg = readRegistry(REPO);
const sample = realReg.standards.find((e) => e.status === 'autonomous');

// 1. Accepts AS-01..AS-99, AS-100, AS-101 in order
check('PR12-accept-100-101', () => {
  const standards = Array.from({ length: 101 }, (_, i) => ({
    ...sample,
    id: `AS-${String(i + 1).padStart(2, '0')}`,
    name: `Standard ${i + 1}`,
  }));
  const r = validateRegistry({
    registryVersion: realReg.registryVersion,
    contractVersion: realReg.contractVersion,
    standards,
  }, { root: REPO });
  const tailIds = standards.slice(98).map((s) => s.id);
  return {
    ok: r.ok === true && r.problems.length === 0 && JSON.stringify(tailIds) === JSON.stringify(['AS-99', 'AS-100', 'AS-101']),
    detail: JSON.stringify({ ok: r.ok, tailIds, problems: r.problems }),
  };
});

// 2. Rejects AS-9 and AS-1a with updated 2+ digits error text, and live CLI check exits 0
check('PR12-reject-invalid-and-cli', () => {
  const mk = (badId) => validateRegistry({
    registryVersion: realReg.registryVersion,
    contractVersion: realReg.contractVersion,
    standards: [{ ...sample, id: badId }],
  }, { root: REPO });
  const r9 = mk('AS-9');
  const r1a = mk('AS-1a');
  const cli = spawnSync(process.execPath, [path.join(REPO, 'harness', 'autonomous-standards.mjs'), 'check'], {
    cwd: REPO, encoding: 'utf8', windowsHide: true,
  });
  const msgOk = (p) => p.some((x) => /id must match AS-nn \(2\+ digits\)|AS-\d\{2,\}/i.test(x));
  const ok = r9.ok === false && msgOk(r9.problems)
    && r1a.ok === false && msgOk(r1a.problems)
    && cli.status === 0 && /autonomous-standards: ok/.test(cli.stdout || '');
  return {
    ok,
    detail: JSON.stringify({ r9: r9.problems, r1a: r1a.problems, cliStatus: cli.status, cliOut: String(cli.stdout || '').trim() }),
  };
});

let fail = 0;
for (const r of results) {
  console.log(`[${r.ok ? 'PASS' : 'FAIL'}] ${r.id}${r.detail ? ` — ${r.detail}` : ''}`);
  if (!r.ok) fail += 1;
}
console.log(`\nPR-12 verify summary: ${results.length - fail}/${results.length} PASS, ${fail} FAIL`);
process.exit(fail ? 1 : 0);
