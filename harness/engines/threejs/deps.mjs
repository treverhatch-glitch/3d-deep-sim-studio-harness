/**
 * harness/engines/threejs/deps.mjs — the packages of a Three.js game, installed once for every copy of it. A lane and the land get a link
 * to .studio/node/<hash of the lock file>/node_modules, so a new work copy is ready in a moment and none of them can change another's.
 * Install scripts never run: a package is only files (npm ci --ignore-scripts), each with the checksum the lock file names.
 */
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { git, sha256Hex, slash } from '../../helpers.mjs';
import { mainRoot } from '../../main-root.mjs';

const WIN = process.platform === 'win32';
const LIMIT_MS = 15 * 60000;
const lockText = (dir) => {
  try {
    return fs.readFileSync(path.join(dir, 'package-lock.json'), 'utf8').replace(/\r\n/g, '\n');
  } catch {
    return '';
  }
};
const complete = (dir) => fs.existsSync(path.join(dir, 'node_modules', '.package-lock.json'));

function install(dir, to) {
  const tmp = `${to}.${process.pid}`;
  fs.rmSync(tmp, { recursive: true, force: true });
  fs.mkdirSync(tmp, { recursive: true });
  for (const f of ['package.json', 'package-lock.json']) fs.copyFileSync(path.join(dir, f), path.join(tmp, f));
  // npm is a script file on Windows, which only a shell starts. Nothing in this line comes from the game.
  const r = spawnSync('npm', ['ci', '--ignore-scripts', '--no-audit', '--no-fund'], {
    cwd: tmp,
    encoding: 'utf8',
    shell: WIN,
    windowsHide: true,
    timeout: LIMIT_MS,
  });
  if (r.status !== 0 || !complete(tmp)) {
    fs.rmSync(tmp, { recursive: true, force: true });
    const said = `${r.stderr || ''}${r.stdout || ''}`
      .split('\n')
      .filter((l) => /npm (?:error|ERR)/i.test(l))
      .slice(0, 2)
      .join(' ');
    return `npm ci failed (${r.error?.code || `exit ${r.status}`}): ${said || 'no reason given'}`;
  }
  try {
    fs.renameSync(tmp, to);
  } catch (e) {
    fs.rmSync(tmp, { recursive: true, force: true }); // another process was first
    if (!complete(to)) return `the packages could not be put in ${slash(to)}: ${e.message}`;
  }
  return '';
}

/** Makes sure dir/node_modules is what its lock file says. { ok, why }. A folder a person installed is left alone when it is current. */
export function packagesReady(dir, { root = mainRoot(), log = () => {} } = {}) {
  const lock = lockText(dir);
  if (!lock) return { ok: false, why: 'package-lock.json is missing' };
  const here = path.join(dir, 'node_modules');
  const store = path.join(root, '.studio', 'node', sha256Hex(lock).slice(0, 16));
  const stat = fs.lstatSync(here, { throwIfNoEntry: false });
  if (stat?.isDirectory() && !stat.isSymbolicLink()) {
    if (String(git(dir, 'ls-files', '--', 'node_modules').stdout || '').trim())
      return { ok: false, why: 'git keeps node_modules: no package is taken from a commit' };
    if (
      complete(dir) &&
      fs.statSync(path.join(here, '.package-lock.json')).mtimeMs >= fs.statSync(path.join(dir, 'package-lock.json')).mtimeMs
    )
      return { ok: true, why: '' };
    fs.rmSync(here, { recursive: true, force: true });
  }
  if (!complete(store)) {
    log(`[threejs] the game's packages are installed (${slash(path.relative(root, store))})`);
    fs.mkdirSync(path.dirname(store), { recursive: true });
    const why = install(dir, store);
    if (why) return { ok: false, why };
  }
  const want = path.join(store, 'node_modules');
  if (stat?.isSymbolicLink() && fs.existsSync(here) && fs.realpathSync(here) === fs.realpathSync(want)) return { ok: true, why: '' };
  if (stat?.isSymbolicLink()) fs.unlinkSync(here);
  fs.symlinkSync(want, here, WIN ? 'junction' : 'dir');
  return { ok: true, why: '' };
}

const TOOLS = { tsc: 'typescript/bin/tsc', vite: 'vite/bin/vite.js' };
/** Runs a program of the game's packages in the game's folder: the answer of spawnSync, or { why } when there is none to run. */
export function runTool(folder, tool, args, { timeoutMin = 10, env = process.env, log } = {}) {
  const dir = path.resolve(folder);
  const ready = packagesReady(dir, { log });
  if (!ready.ok) return { status: null, stdout: '', stderr: '', why: ready.why };
  return spawnSync(process.execPath, [path.join(dir, 'node_modules', TOOLS[tool]), ...args], {
    cwd: dir,
    encoding: 'utf8',
    windowsHide: true,
    timeout: timeoutMin * 60000,
    maxBuffer: 64 * 1024 * 1024,
    env: { ...env, NO_COLOR: '1', FORCE_COLOR: '0', CI: '1' },
  });
}
