/**
 * harness/engines/unity/run.mjs — the one way the harness starts a Unity editor and waits for it.
 *   runEditor(project, args, { timeoutMin, env, cwd, bin })   a spawnSync result; .refused says why nothing was started
 *   editorMatch(project, { bin })   { ok, why, note }: may this editor open this project?
 *   firstErrors(log, n)             the first C# errors of a log, each once: the first is the cause, the rest often follow
 *   throwawayCopy(project, dest)    a copy another editor version may open
 *   node harness/engines/unity/run.mjs match <project> | copy <project> <dest>
 * What it owns: the editor's version against the project's (another version rewrites the project's files, so it is refused,
 * except in a throwaway copy); the time limit, which ends the editor and every process below it; the lock file an ended
 * editor leaves; and the limits themselves (LIMIT_MIN), so that nothing around a run gives up before the run does.
 */
import fs from 'node:fs';
import path from 'node:path';
import { spawn, spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { isMain } from '../../is-main.mjs';

const SELF = fileURLToPath(import.meta.url);
const MARK = '[unity-run] ended after';
/** A file in a project's folder: another editor version may open and rewrite this copy. */
export const THROWAWAY = '.studio-throwaway';
/** Minutes one editor start may take, by what it is for. */
export const LIMIT_MIN = Object.freeze({ tests: 30, build: 60, bothPlatforms: 60, codeOnly: 20 });
/** Longer than anything a gate can start in a row: code-only steps, Edit Mode, Play Mode split in two, each retried once. */
export const GATE_LIMIT_MIN = LIMIT_MIN.codeOnly * 2 + LIMIT_MIN.tests * 6 + 20;

const VERSION = /\b(\d{4}\.\d+\.\d+[abfp]\d+)\b/;
export const lockFile = (project) => path.join(project, 'Temp', 'UnityLockfile');

/** How to run the editor binary: [command, args before ours]. A .mjs path is a stand-in editor, run with node. */
export const editorCommand = (bin) => (/\.(mjs|cjs|js)$/i.test(bin) ? [process.execPath, [bin]] : [bin, []]);

const read = (f) => { try { return fs.readFileSync(f, 'utf8'); } catch { return ''; } };

export const projectEditor = (project) =>
  (read(path.join(project, 'ProjectSettings', 'ProjectVersion.txt')).match(/m_EditorVersion:\s*(\S+)/) || [])[1] || null;

/** The version of an editor binary, from where it is installed (Unity Hub keeps one folder a version), or null. */
export function binaryVersion(bin) {
  let real = bin;
  try { real = fs.realpathSync(bin); } catch { /* a command on the PATH */ }
  return (real.match(VERSION) || bin.match(VERSION) || [])[1] || null;
}

export function editorMatch(project, { bin = process.env.STUDIO_UNITY || 'unity' } = {}) {
  const [want, have] = [projectEditor(project), binaryVersion(bin)];
  if (!want) return { ok: true, note: `${project} names no editor version yet` };
  if (!have) return { ok: true, note: `the version of ${bin} is not in its path: it is not compared with the project's ${want}` };
  if (want === have) return { ok: true, version: have };
  if (fs.existsSync(path.join(project, THROWAWAY))) {
    return { ok: true, version: have, note: `a throwaway copy: ${have} opens a ${want} project` };
  }
  return { ok: false, version: have, why: `the project is for Unity ${want} and the editor is ${have}: opening it would rewrite`
    + ` the project's files. Install ${want} in Unity Hub and point STUDIO_UNITY at it, or try the upgrade on a copy:`
    + ' node harness/engines/unity/run.mjs copy <project> <folder>' };
}

/** On Windows an open editor holds its lock file; one that can be opened for writing was left by an editor that is gone. */
export function heldLock(project) {
  if (process.platform !== 'win32' || !fs.existsSync(lockFile(project))) return false;
  try { fs.closeSync(fs.openSync(lockFile(project), 'r+')); return false; } catch { return true; }
}

const refusal = (why) => ({ status: 1, signal: null, error: null, stdout: '', stderr: `[unity-run] REFUSED ${why}\n`, refused: why });

export function runEditor(project, args, opts = {}) {
  const { timeoutMin = LIMIT_MIN.tests, env = process.env, cwd = project, bin = env.STUDIO_UNITY || 'unity' } = opts;
  const match = editorMatch(project, { bin });
  if (!match.ok) return refusal(match.why);
  if (heldLock(project)) return refusal(`another editor has ${project} open (Temp/UnityLockfile is held)`);
  const ms = Math.max(1, Math.round(timeoutMin * 60000));
  const [cmd, pre] = editorCommand(bin);
  const had = fs.existsSync(lockFile(project));
  const r = spawnSync(process.execPath, [SELF, '--run'], { input: JSON.stringify({ cmd, args: [...pre, ...args], ms }), windowsHide: true,
    cwd, env, encoding: 'utf8', timeout: ms + 60000, maxBuffer: 256 * 1024 * 1024 });
  if (r.status === 124 && String(r.stderr).includes(MARK)) {
    Object.assign(r, { status: null, signal: 'SIGTERM', error: Object.assign(new Error('timed out'), { code: 'ETIMEDOUT' }) });
  }
  if (r.status === 127) {
    const code = (String(r.stderr).match(/could not start the editor: (\w+)/) || [])[1] || 'ENOENT';
    Object.assign(r, { status: null, error: Object.assign(new Error(`spawn ${cmd} ${code}`), { code }) });
  }
  if (r.error && !had) fs.rmSync(lockFile(project), { force: true });
  return r;
}

const CS_ERROR = /[^\s"']+\.cs\(\d+,\d+\): error CS\d+:[^\r\n]*/g;
export const firstErrors = (log, n = 5) => [...new Set(String(log || '').match(CS_ERROR) || [])].slice(0, n);

export function throwawayCopy(project, dest) {
  if (fs.existsSync(dest) && fs.readdirSync(dest).length) throw new Error(`${dest} is not empty`);
  const skip = new Set(['Library', 'Temp', 'Logs', 'obj', 'Build', 'Builds', 'UserSettings', '.git']);
  fs.cpSync(project, dest, { recursive: true, filter: (f) => !skip.has(path.relative(project, f).split(path.sep)[0]) });
  fs.writeFileSync(path.join(dest, THROWAWAY), 'A copy made to be opened by another editor version. Delete it afterwards.\n');
  return dest;
}

/** pid and everything below it, deepest first. */
function treeOf(pid) {
  const rows = String(spawnSync('ps', ['-A', '-o', 'pid=,ppid='], { encoding: 'utf8', windowsHide: true }).stdout || '')
    .trim().split('\n').map((l) => l.trim().split(/\s+/).map(Number));
  const below = (p) => rows.filter(([, parent]) => parent === p).flatMap(([c]) => [...below(c), c]);
  return [...below(pid), pid];
}

function signalAll(pids, signal) {
  for (const p of pids) { try { process.kill(p, signal); } catch { /* gone */ } }
}

function endTree(pid, then) {
  if (process.platform === 'win32') {
    spawnSync('taskkill', ['/pid', String(pid), '/T', '/F'], { windowsHide: true, stdio: 'ignore' });
    then();
    return;
  }
  const pids = treeOf(pid);
  signalAll(pids, 'SIGTERM');
  setTimeout(() => { signalAll(pids, 'SIGKILL'); then(); }, 2000);
}

/** The process between spawnSync and the editor: it can end the whole tree, which spawnSync's own time limit cannot. */
function runChild({ cmd, args, ms }) {
  const child = spawn(cmd, args, { stdio: ['ignore', 'inherit', 'inherit'], windowsHide: true });
  let ending = false;
  const stop = (code, say) => {
    if (ending) return;
    ending = true;
    endTree(child.pid, () => { if (say) console.error(say); process.exit(code); });
  };
  const timer = setTimeout(() => stop(124, `${MARK} ${Math.round(ms / 600) / 100} min: the time limit`), ms);
  for (const s of ['SIGTERM', 'SIGINT']) process.on(s, () => stop(143));
  child.on('error', (e) => { console.error(`[unity-run] could not start the editor: ${e.code || e.message}`); process.exit(127); });
  child.on('exit', (code, signal) => {
    if (ending) return;
    clearTimeout(timer);
    if (!signal) process.exit(code ?? 1);
    // Ended from outside: this process ends the same way, so the caller sees the signal and not a made-up exit code.
    for (const s of ['SIGTERM', 'SIGINT']) process.removeAllListeners(s);
    process.kill(process.pid, signal);
  });
}

if (isMain(import.meta.url)) {
  const [verb, a, b] = process.argv.slice(2);
  if (verb === '--run') runChild(JSON.parse(fs.readFileSync(0, 'utf8')));
  else if (verb === 'match' && a) {
    const m = editorMatch(a);
    console[m.ok ? 'log' : 'error'](`[unity-run] ${m.ok ? 'OK' : 'REFUSED'} ${m.why || m.note || m.version}`);
    process.exitCode = m.ok ? 0 : 1;
  } else if (verb === 'copy' && a && b) console.log(`[unity-run] ${throwawayCopy(a, b)}: another editor version may open this copy`);
  else { console.error('Usage: node harness/engines/unity/run.mjs match <project> | copy <project> <folder>'); process.exitCode = 2; }
}
