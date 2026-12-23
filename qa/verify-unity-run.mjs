#!/usr/bin/env node
/**
 * qa/verify-unity-run.mjs — harness/engines/unity/run.mjs, the one way the harness starts a Unity editor: the wrong editor is
 * refused before it touches a project, a time limit ends the editor and everything below it, no outer limit is shorter
 * than an inner one, the first compile error is the one shown, and nothing else in the harness starts an editor.
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { GATE_LIMIT_MIN, LIMIT_MIN, THROWAWAY, binaryVersion, editorMatch, firstErrors, lockFile, runEditor, throwawayCopy } from '../harness/engines/unity/run.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const T = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'unity-run-')));
let passed = 0; let total = 0;
/** Does this code name the editor's program and start something that is not plainly another one? */
const startsEditor = (code) => /\bspawn(?:Sync)?\(\s*(?:unityBin\(\)|(?:process\.)?env\.STUDIO_UNITY)/.test(code)
  || (/\b(?:unityBin|editorCommand)\(/.test(code) && /\bspawn(?:Sync)?\(\s*(?:bin|cmd|command|editor|exe|program|unity)\s*,(?!\s*\{)/.test(code));
const ok = (name, good, seen) => { total += 1; if (good) passed += 1; console.log(`${good ? 'PASS' : 'FAIL'} ${name}${good ? '' : ` -> ${JSON.stringify(seen)}`}`); };
const write = (f, s) => { fs.mkdirSync(path.dirname(f), { recursive: true }); fs.writeFileSync(f, s); return f; };
const alive = (pid) => { try { process.kill(pid, 0); } catch { return false; }
  if (process.platform !== 'linux') return true;
  return !/\) [ZX] /.test(fs.readFileSync(`/proc/${pid}/stat`, 'utf8')); };
const project = (name, version) => { write(path.join(T, name, 'ProjectSettings', 'ProjectVersion.txt'), `m_EditorVersion: ${version}\r\n`); return path.join(T, name); };
const editor = (version, code) => write(path.join(T, 'Hub', version, 'Editor', 'unity.mjs'), code);

try {
  const P = project('game', '6000.3.26f1');
  const NOTE = `import fs from 'node:fs'; fs.writeFileSync('opened.txt', process.argv.slice(2).join(' ')); console.log('hello from the editor'); process.exit(Number(process.env.EXIT || 0));`;
  const [same, other] = [editor('6000.3.26f1', NOTE), editor('6000.6.7f1', NOTE)];
  ok('the version of an editor is read from its folder, also on Windows', binaryVersion(other) === '6000.6.7f1'
    && binaryVersion('C:\\Program Files\\Unity\\Hub\\Editor\\6000.3.26f1\\Editor\\Unity.exe') === '6000.3.26f1' && binaryVersion('unity') === null);
  const bad = runEditor(P, ['-batchmode'], { bin: other });
  ok('another version is refused and never started', bad.status === 1 && /for Unity 6000\.3\.26f1 and the editor is 6000\.6\.7f1/.test(bad.refused)
    && !fs.existsSync(path.join(P, 'opened.txt')), bad);
  const good = runEditor(P, ['-batchmode', '-x', 'a b'], { bin: same });
  ok('the right version runs: its output, exit code and arguments come through', good.status === 0 && /hello from the editor/.test(good.stdout)
    && fs.readFileSync(path.join(P, 'opened.txt'), 'utf8') === '-batchmode -x a b', good);
  ok('a failing editor\'s exit code comes through', runEditor(P, [], { bin: same, env: { ...process.env, EXIT: '2' } }).status === 2);
  if (process.platform !== 'win32') {
    const killed = runEditor(P, [], { bin: editor('6000.3.26f1/k', "process.kill(process.pid, 'SIGKILL');") });
    ok('an editor killed from outside is told as killed, not as an exit code', killed.signal === 'SIGKILL' && killed.status === null, killed);
  }
  const m = editorMatch(P, { bin: 'unity' });
  ok('an editor whose version cannot be read is let through and that is said', m.ok && /not in its path/.test(m.note), m);

  write(path.join(P, 'Assets', 'a.txt'), 'x'); write(path.join(P, 'Library', 'big.bin'), 'x');
  const C = throwawayCopy(P, path.join(T, 'copy'));
  ok('a throwaway copy has the project and not its Library, and another version may open it', fs.existsSync(path.join(C, 'Assets', 'a.txt'))
    && !fs.existsSync(path.join(C, 'Library')) && fs.existsSync(path.join(C, THROWAWAY)) && runEditor(C, [], { bin: other }).status === 0);

  const HANG = `import fs from 'node:fs'; import path from 'node:path'; import { spawn } from 'node:child_process';
    const c = spawn(process.execPath, ['-e', 'setInterval(()=>{},1000)'], { stdio: 'ignore', windowsHide: true });
    fs.mkdirSync('Temp', { recursive: true }); fs.writeFileSync(path.join('Temp', 'UnityLockfile'), '');
    fs.writeFileSync('pids.json', JSON.stringify([process.pid, c.pid])); setInterval(() => {}, 1000);`;
  const H = project('hang', '6000.3.26f1');
  const hang = write(path.join(T, 'Hub', '6000.3.26f1', 'Hang', 'unity.mjs'), HANG);
  const t0 = Date.now();
  const late = runEditor(H, [], { bin: hang, timeoutMin: 4 / 60 });
  const pids = JSON.parse(fs.readFileSync(path.join(H, 'pids.json'), 'utf8'));
  ok('a time limit is reported as one', late.error?.code === 'ETIMEDOUT' && late.status === null && Date.now() - t0 < 40000, late);
  ok('the editor and the process it started are both gone', pids.length === 2 && pids.every((p) => !alive(p)), pids);
  ok('its lock file is cleaned up, so the next run can start', !fs.existsSync(lockFile(H)));
  ok('an editor that is not there is said', runEditor(P, [], { bin: path.join(T, 'nowhere', 'Unity') }).error?.code === 'ENOENT');

  const log = ['Assets/A.cs(3,5): error CS0246: the cause', ...Array.from({ length: 80 }, (_, i) => `Assets/B${i}.cs(1,1): error CS0103: a consequence`),
    'Assets/A.cs(3,5): error CS0246: the cause'].join('\r\n');
  ok('the first compile errors are the ones shown, each once', firstErrors(log, 2).join('|') === 'Assets/A.cs(3,5): error CS0246: the cause|Assets/B0.cs(1,1): error CS0103: a consequence', firstErrors(log, 2));

  ok('the gate around the editor runs waits longer than everything inside it', GATE_LIMIT_MIN > LIMIT_MIN.codeOnly + LIMIT_MIN.tests * 4
    && GATE_LIMIT_MIN > LIMIT_MIN.codeOnly + LIMIT_MIN.bothPlatforms * 2, { GATE_LIMIT_MIN, LIMIT_MIN });
  const gate = fs.readFileSync(path.join(ROOT, 'scripts/check-engine.mjs'), 'utf8');
  ok('engine:gate uses that limit and ends the whole tree with it', /runLimitedSync\(cmd, \{ timeoutMs: minutes/.test(gate) && !/spawnSync/.test(gate));
  // Two files start an editor: this one, and the editor service, whose editor stays open. Whoever names the editor's program and
  // spawns something held in a variable is a starter too, and must be added here with its own version check.
  const starters = ['harness', 'scripts'].flatMap((d) => fs.readdirSync(path.join(ROOT, d), { recursive: true }).map((f) => path.join(ROOT, d, String(f))))
    .filter((f) => f.endsWith('.mjs') && startsEditor(fs.readFileSync(f, 'utf8'))).map((f) => path.relative(ROOT, f).split(path.sep).join('/')).sort();
  ok('only the controller and the editor service start the editor, and both ask for its version first', starters.join() === 'harness/engines/unity/editor-service.mjs,harness/engines/unity/run.mjs'
    && starters.every((f) => /editorMatch\(/.test(fs.readFileSync(path.join(ROOT, f), 'utf8'))), starters);
  ok('a third starter would be seen', startsEditor("const bin = unityBin(); spawn(bin, ['-batchmode']);") && startsEditor('spawnSync(process.env.STUDIO_UNITY, a)')
    && !startsEditor("unityBin(); spawnSync('git', a); spawnSync(process.execPath, [f])"));

  const fail = spawnSync(process.execPath, [path.join(ROOT, 'harness/engines/unity/run.mjs'), 'match', P], { encoding: 'utf8', windowsHide: true, env: { ...process.env, STUDIO_UNITY: other } });
  ok('the command line says the same and exits 1', fail.status === 1 && /REFUSED/.test(fail.stderr), fail.stderr);
} finally { fs.rmSync(T, { recursive: true, force: true, maxRetries: 4, retryDelay: 200 }); }
console.log(`UNITY-RUN verify summary: ${passed}/${total} PASS`);
process.exitCode = passed === total ? 0 : 1;
