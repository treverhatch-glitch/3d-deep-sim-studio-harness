#!/usr/bin/env node
/**
 * scripts/release.mjs — the one command to run before you tag, merge or hand off.  `npm run release`
 * `npm run release -- <version>` ships a release end to end instead: scripts/release-ship.mjs.
 * `npm run release -- predict --metric <name> --expect "-30%"` (2.73.0) records a predicted scorecard change instead.
 *
 * 1. Syntax-checks every JS module and Python tool.
 * 2. Runs every required gate (scripts/run-gates.mjs --required-only; --except <ids> leaves some to CI jobs of their own).
 * 3. Fails if any gate modified a tracked file (gates must be read-only).
 * 4. Checks CHANGELOG.md has an entry for the package.json version.
 * Exit 1 if anything fails.
 */
import { findPython } from '../qa/run-python.mjs';
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { walkFiles } from '../harness/helpers.mjs';
import { debtLines } from '../harness/done-report.mjs';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
// 2.73.0 (f): `npm run release -- predict --metric <name> --expect "-30%"` records what the release expects to move
// (docs/releases/<version>.json, harness/release-predict.mjs); `npm run autonomy -- impact` scores it.
if (process.argv[2] === 'predict') {
  const { predictCli } = await import('../harness/release-predict.mjs');
  const r = predictCli(process.argv.slice(3), { root, version: JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8')).version });
  (r.code ? console.error : console.log)(r.text);
  process.exit(r.code);
}
// 2.30c: `npm run release -- <version>` ships (scripts/release-ship.mjs); with no version, this is the check CI runs.
if (/^\d+\.\d+\.\d+/.test(process.argv[2] || '')) {
  const r = spawnSync(process.execPath, [path.join(root, 'scripts', 'release-ship.mjs'), ...process.argv.slice(2)], { windowsHide: true, cwd: root, stdio: 'inherit' });
  process.exit(r.status ?? 1);
}
const steps = [];
const run = (cmd, args, opts = {}) => spawnSync(cmd, args, { windowsHide: true, cwd: root, encoding: 'utf8', ...opts });
const step = (label, ok, detail = '') => {
  steps.push({ label, ok });
  console.log(`[release] ${ok ? 'PASS' : 'FAIL'} ${label}${ok || !detail ? '' : `\n${detail}`}`);
};

const walk = (dir, re) => walkFiles(dir, (n) => re.test(n), (n) => ['node_modules', 'dist', '.git', '__pycache__'].includes(n));

// 1. Syntax
const js = ['harness', 'qa', 'scripts', 'tools'].flatMap((d) => walk(path.join(root, d), /\.(mjs|js)$/));
const bad = js.filter((f) => run(process.execPath, ['--check', f]).status !== 0);
step(`syntax: ${js.length} JS module(s)`, bad.length === 0, bad.map((f) => `  ${path.relative(root, f)}`).join('\n'));
const py = ['tools', 'scripts'].flatMap((d) => walk(path.join(root, d), /\.py$/));
const python = py.length ? findPython() : null;
const pyRes = !py.length ? { status: 0 } : python ? run(python.cmd, [...python.pre, '-m', 'py_compile', ...py], { env: { ...process.env, PYTHONDONTWRITEBYTECODE: '1' } }) : { status: 1, stderr: 'no Python 3 found (tried python3, python, py -3)' };
step(`syntax: ${py.length} Python file(s)`, pyRes.status === 0, pyRes.stderr);

// 3 (before): what git sees now
const isGit = run('git', ['rev-parse', '--is-inside-work-tree']).stdout.trim() === 'true';
const tracked = () => (isGit ? run('git', ['diff', '--name-only']).stdout.trim() : '');
const before = tracked();

// 2. Gates
// 2.72.0 (d): `--except selftest` (CI only) leaves gates out for jobs of their own: the self-test runs in parallel
// shards (node qa/selftest.mjs --shard i/N) and a summary job fails the run when any shard failed.
const exceptArg = process.argv.includes('--except') ? String(process.argv[process.argv.indexOf('--except') + 1] || '') : null;
if (exceptArg !== null) console.log(`[release] note: --except ${exceptArg}: those gates run in jobs of their own; this alone is not a full release check`);
const gates = spawnSync(process.execPath, [path.join(root, 'scripts', 'run-gates.mjs'), '--required-only', '--deep', ...(exceptArg !== null ? ['--except', exceptArg] : [])], { windowsHide: true, cwd: root, stdio: 'inherit' });
step(exceptArg !== null ? `required gates (except ${exceptArg})` : 'required gates', gates.status === 0);

// 3 (after)
const after = tracked();
step('gates left tracked files unchanged', before === after, `changed by gates:\n${after}`);

// 4. Changelog
const version = JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8')).version;
const changelog = fs.existsSync(path.join(root, 'CHANGELOG.md')) ? fs.readFileSync(path.join(root, 'CHANGELOG.md'), 'utf8') : '';
step(`CHANGELOG.md has an entry for ${version}`, changelog.includes(version));
// npm install rewrites package-lock.json's version to match package.json, so a lagging lock shows up as
// a changed file in every studio after its first install (Jed's runs: "M package-lock.json" in every hand-back).
let lockVersion = null;
try {
  lockVersion = JSON.parse(fs.readFileSync(path.join(root, 'package-lock.json'), 'utf8')).version;
} catch {}
// 2.30h: outside CI the check sets the lock's version itself (the 2.30d miss: package.json bumped, lock not).
// In CI it only checks, so a commit with a lagging lock still fails there.
if (lockVersion !== null && lockVersion !== version && !process.env.CI && !process.argv.includes('--check-only')) {
  const { syncLockVersion } = await import('./lock-version.mjs');
  syncLockVersion(root, version);
  console.log(`[release] set package-lock.json's version from ${lockVersion} to ${version} (commit it)`);
  lockVersion = version;
}
step(`package-lock.json says ${version} too`, lockVersion === null || lockVersion === version, `package-lock.json has ${lockVersion}; set its two "version" fields to ${version} (npm run release sets them itself outside CI)`);

for (const l of debtLines({ root })) console.log(`[release] ${l}`); // listed, never a failed step
const failed = steps.filter((s) => !s.ok);
console.log(`\n[release] ${steps.length - failed.length}/${steps.length} steps passed`);
if (failed.length) {
  console.error(`[release] NOT READY: ${failed.map((s) => s.label).join('; ')}`);
  process.exit(1);
}
console.log(`[release] READY ${version}`);
