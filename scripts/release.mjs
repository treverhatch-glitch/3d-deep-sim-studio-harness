#!/usr/bin/env node
/**
 * scripts/release.mjs — is this commit fit to release, and releasing it.
 *   npm run release                         check: syntax, every required gate with the harness's own suites, the changelog, the lock file
 *   npm run release -- --except <ids>       the same without gates that CI runs in jobs of their own
 *   npm run release -- <version> [--notes <file>] [--dry-run]   bump, commit, check a fresh clone, back main up, push (never forced)
 *   npm run release -- game [...]           the game's own release: licences, AI disclosure, store checks (harness/release-package.mjs)
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { flagOf, gitOut, git, isoDay, stampCompact, walkFiles } from '../harness/helpers.mjs';
import { syncLockVersion } from './lock-version.mjs';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const argv = process.argv.slice(2);
const flag = flagOf(argv);
const readVersion = (f) => JSON.parse(fs.readFileSync(path.join(root, f), 'utf8')).version;
const node = (cwd, ...args) => spawnSync(process.execPath, args, { cwd, windowsHide: true, stdio: 'inherit' }).status === 0;
const failed = [];
const step = (label, ok, why = '') => {
  console.log(`[release] ${ok ? 'PASS' : 'FAIL'} ${label}${ok || !why ? '' : `: ${why}`}`);
  if (!ok) failed.push(label);
  return ok;
};

function check() {
  const js = ['harness', 'qa', 'scripts', 'tools'].flatMap((d) =>
    walkFiles(
      path.join(root, d),
      (n) => /\.(mjs|js)$/.test(n),
      (n) => n === 'node_modules',
    ),
  );
  const bad = js.filter((f) => spawnSync(process.execPath, ['--check', f], { windowsHide: true }).status !== 0);
  step(`syntax of ${js.length} modules`, !bad.length, bad.map((f) => path.relative(root, f)).join(', '));
  const before = gitOut(root, 'diff', '--name-only');
  const except = flag('except');
  step(
    `required gates${except ? ` (except ${except})` : ''}`,
    node(root, 'scripts/run-gates.mjs', '--no-detach', '--required-only', '--deep', ...(except ? ['--except', except] : [])),
  );
  step('the gates changed no file git holds', gitOut(root, 'diff', '--name-only') === before);
  const version = readVersion('package.json');
  step(`CHANGELOG.md has an entry for ${version}`, fs.readFileSync(path.join(root, 'CHANGELOG.md'), 'utf8').includes(version));
  step(`package-lock.json says ${version} too`, readVersion('package-lock.json') === version, 'npm install, and commit it');
}

/** Everything up to the push happens on this machine; a red step puts the commit back and leaves the files as they are. */
function ship(version) {
  const main = gitOut(root, 'symbolic-ref', '--short', 'HEAD');
  if (!step('on main', main === 'main', main || 'no branch')) return;
  if (!step('origin/main fetched', git(root, 'fetch', '-q', 'origin', 'main').status === 0)) return;
  const [head, remote] = [gitOut(root, 'rev-parse', 'HEAD'), gitOut(root, 'rev-parse', 'origin/main')];
  if (!step('in step with origin/main', head === remote, 'pull first')) return;
  if (
    !step(
      `${version} is new`,
      !gitOut(root, 'log', '--format=%s', '-n', '300')
        .split('\n')
        .some((s) => s.startsWith(`${version}:`)),
    )
  )
    return;
  const file = path.join(root, 'CHANGELOG.md');
  let log = fs.readFileSync(file, 'utf8');
  if (!log.includes(`## [${version}]`)) {
    if (!step('the changelog entry', Boolean(flag('notes')), `write "## [${version}]" in CHANGELOG.md, or pass --notes <file>`)) return;
    const at = Math.max(0, log.indexOf('## ['));
    log = `${log.slice(0, at)}## [${version}] — ${isoDay()}\n${fs.readFileSync(path.resolve(flag('notes')), 'utf8').trim()}\n\n${log.slice(at)}`;
    fs.writeFileSync(file, log);
  }
  const pkg = JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8'));
  fs.writeFileSync(path.join(root, 'package.json'), `${JSON.stringify({ ...pkg, version }, null, 2)}\n`);
  syncLockVersion(root, version);
  git(root, 'add', '-A');
  const c = git(
    root,
    'commit',
    '-q',
    '-m',
    `${version}: ${
      log
        .slice(log.indexOf(`## [${version}]`))
        .split('\n')[1]
        ?.slice(0, 100) || 'release'
    }`,
  );
  if (
    !step(
      'one commit, through the hooks',
      c.status === 0,
      String(c.stderr || c.stdout)
        .trim()
        .split('\n')
        .pop(),
    )
  )
    return;
  const undo = () => git(root, 'reset', '-q', '--soft', remote);
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'release-'));
  const good =
    step('a fresh clone', git(root, 'clone', '-q', '--no-hardlinks', root, tmp).status === 0) &&
    step('npm ci in it', spawnSync('npm', ['ci', '--no-audit', '--no-fund'], { cwd: tmp, shell: true, windowsHide: true }).status === 0) &&
    step('every gate in it', node(tmp, 'scripts/run-gates.mjs', '--no-detach', '--required-only', '--deep'));
  fs.rmSync(tmp, { recursive: true, force: true });
  if (!good) {
    undo();
    return;
  }
  const dir = path.resolve(flag('backup-dir') || path.join(root, '..', 'backups'));
  fs.mkdirSync(dir, { recursive: true });
  const bundle = path.join(dir, `${path.basename(root)}-before-${version}-${stampCompact()}.bundle`);
  if (
    !step(
      `main backed up in ${bundle}`,
      git(root, 'bundle', 'create', bundle, 'origin/main').status === 0 && git(root, 'bundle', 'verify', bundle).status === 0,
    )
  ) {
    undo();
    return;
  }
  if (argv.includes('--dry-run')) {
    undo();
    console.log('[release] --dry-run: nothing is pushed, the files stay changed');
    return;
  }
  const p = git(root, 'push', 'origin', 'HEAD:main');
  if (!step('pushed to main', p.status === 0, String(p.stderr).trim().split('\n').pop())) undo();
}

if (argv[0] === 'game') process.exit(node(root, 'harness/release-package.mjs', ...argv.slice(1)) ? 0 : 1);
if (/^\d+\.\d+\.\d+(-[\w.]+)?$/.test(argv[0] || '')) ship(argv[0]);
else check();
console.log(failed.length ? `[release] NOT READY: ${failed.join('; ')}` : `[release] READY ${readVersion('package.json')}`);
process.exitCode = failed.length ? 1 : 0;
