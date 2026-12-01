/**
 * qa/selftest-330k.mjs — 3.30 (k): a rules check says, in the result its engine.rules event carries (shards.ranBy), how many
 * shards ran again for which reason: command, setting NAME, input folder X, input file F (a run rewrote it), no earlier
 * green. A restart that finds "0 kept" then names its cause in the event log itself. Scaffolding as qa/selftest-320k.mjs.
 */
import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { spawnSync } from 'node:child_process';
import { fileUrlOf as fileUrlRelSOf, fwd, gEnvOf, gitUserCrlfOf, guardCap3000Of, out, writeIn as write } from './kit.mjs';

export async function selftest330K({ dir, report, tmpRoot }) {
  const ident = { GIT_AUTHOR_NAME: 't', GIT_AUTHOR_EMAIL: 't@example.invalid', GIT_COMMITTER_NAME: 't', GIT_COMMITTER_EMAIL: 't@example.invalid' };
  const g = gitUserCrlfOf(gEnvOf(ident));
  const guard = guardCap3000Of(report);
  const T = path.join(tmpRoot, `s330k-${process.pid}`);
  fs.mkdirSync(T, { recursive: true });
  const clean = {};
  if (process.platform === 'win32') for (const k of Object.keys(process.env)) if (/^(SystemRoot|windir|SystemDrive|ComSpec|PATHEXT|PATH|TEMP|TMP|USERPROFILE|APPDATA|LOCALAPPDATA|ProgramData|ALLUSERSPROFILE|PUBLIC|ProgramFiles|ProgramFiles\(x86\)|ProgramW6432|CommonProgramFiles|CommonProgramW6432|PSModulePath|PROCESSOR_ARCHITECTURE|NUMBER_OF_PROCESSORS|OS|COMPUTERNAME|HOMEDRIVE|HOMEPATH|USERNAME)$/i.test(k)) clean[k] = process.env[k];
  for (const k of Object.keys(process.env)) if (/^(CLAUDE|CODEX|CURSOR|AIDER|GEMINI|STUDIO_|AGENT_|AI_AGENT|ANTHROPIC|OPENAI)/i.test(k)) clean[k] = '';
  const base = { ...clean, ...ident, STUDIO_HEAVY_SLOTS: '1', STUDIO_HEAVY_PROGRAMS: 'off', STUDIO_MACHINE_SCAN: 'off', STUDIO_RAM_FLOOR_GB: '0', STUDIO_CPU_PROBE: 'off', STUDIO_HEAVY_WAIT_MIN: '0.5', STUDIO_TEST_FREEMEM_MB: '64000', CI: '', NODE_OPTIONS: '' };

  const S = path.join(tmpRoot, `330k-studio-${process.pid}`);
  fs.cpSync(dir, S, { recursive: true, filter: (src) => !/[\\/](\.git|\.lanes|node_modules)$/.test(src) });
  for (const x of ['.studio', 'studio/beta.json', 'studio/task-holds.json', 'studio/engine', 'studio/game.json', 'studio/mode.json']) fs.rmSync(path.join(S, x), { recursive: true, force: true });
  fs.mkdirSync(path.join(S, '.studio'), { recursive: true });
  g(S, 'init', '-q', '-b', 'main'); g(S, 'add', '-A'); g(S, 'commit', '-qm', 'studio', '--no-verify');
  const u = fileUrlRelSOf(S);
  const R = path.join(T, 'repo');
  fs.mkdirSync(R, { recursive: true });
  g(R, 'init', '-q', '-b', 'port/main');
  for (const [f, t] of Object.entries({ 'Sim/Move/Move.cs': 'class Move { }\n', 'Sim/Fees/Fees.cs': 'class Fees { }\n', 'Smoke/S.txt': 's\n', 'Rest/R.txt': 'r\n' })) write(R, f, t);
  g(R, 'add', '-A'); g(R, 'commit', '-qm', 'start');
  const stub = path.join(T, 'rules-stub.mjs');
  fs.writeFileSync(stub, `import fs from 'node:fs';
fs.appendFileSync(process.argv[2] + '-rules.jsonl', JSON.stringify({ filter: process.argv[3] }) + '\\n');
console.log('  Passed Game.Rules.Tests.Works [1 ms]');
`);
  const ctl = path.join(T, 'ctl');
  // Smoke reads only Smoke/, Rest only Rest/: a change under Sim/Fees moves Cat=Fees alone.
  const setRules = (tail = '', extra = {}) => write(S, 'studio/game.json', `${JSON.stringify({ engines: { unity: { target: 'port/main', cwd: fwd(R), rules: {
    test: `node "${fwd(stub)}" "${fwd(ctl)}" ALL${tail}`,
    focus: { test: `node "${fwd(stub)}" "${fwd(ctl)}" "{filter}"${tail}`, map: [{ match: '^Sim/(Move|Fees)/', filter: 'Cat=$1' }], smoke: 'Cat=Smoke', fullEveryHours: 24 },
    shards: { keep: 'reads', rest: 'Rest', reads: { smoke: ['^Smoke/'], rest: ['^Rest/'] } }, ...extra } } } }, null, 2)}\n`);
  // One warm sharded run per call, with the given environment: { ran, logs (the "ran again" lines), kept }.
  let pn = 0;
  const warm = (env = {}) => {
    const f = path.join(S, `.probe-330k-${++pn}.mjs`);
    fs.writeFileSync(f, `import fs from 'node:fs'; import { spawnSync } from 'node:child_process';
import { rulesConfig, shardsRun } from ${u('harness/engine-rules.mjs')};
const root = process.cwd(); const repo = ${JSON.stringify(R)}; const ctl = ${JSON.stringify(`${ctl}-rules.jsonl`)};
const n = () => { try { return fs.readFileSync(ctl, 'utf8').trim().split('\\n').filter(Boolean).length; } catch { return 0; } };
const tip = String(spawnSync('git', ['rev-parse', 'port/main'], { cwd: repo, encoding: 'utf8', windowsHide: true }).stdout).trim();
const cfg = rulesConfig('unity', { root, repo, ref: 'port/main' });
const k = n(); const logs = [];
const r = shardsRun({ engine: 'unity', repo, sha: tip, cfg, from: [repo], root, id: 'k', log: (m) => logs.push(m) });
const ran = fs.readFileSync(ctl, 'utf8').trim().split('\\n').filter(Boolean).slice(k).map((l) => JSON.parse(l).filter).sort();
const evs = (() => { try { return fs.readFileSync(process.env.AGENT_EVENTS_FILE, 'utf8').split('\\n').filter((l) => l.includes('engine.rules_input_written')).length; } catch { return 0; } })();
console.log(JSON.stringify({ ran, evs, green: r.status === 'pass', by: r.shards?.ranBy || null, logs: logs.filter((l) => /ran again/.test(l)).map((l) => l.replace(/^.*ran again: /, '')) }));`);
    const r = spawnSync(process.execPath, [f], { windowsHide: true, cwd: S, env: { ...base, STUDIO_MAIN_ROOT: S, AGENT_EVENTS_FILE: path.join(S, '.studio', 'events-330k.jsonl'), ...env }, encoding: 'utf8', timeout: 400000 });
    try { fs.rmSync(f, { force: true }); } catch { /* left for the sweep */ }
    try { return JSON.parse(String(r.stdout || '').split('\n').filter((x) => x.startsWith('{')).pop()); } catch { return { _raw: out(r).slice(-2000) }; }
  };
  const J = (x) => JSON.stringify(x).slice(0, 2800);
  const all = 'Cat=Fees,Cat=Move,Cat=Smoke,Rest';
  const cacheFile = path.join(S, '.studio', 'engine', 'unity-rules.json');

  try {
    setRules();
    const a = warm();
    const b = warm({ STUDIO_HEAVY_POLL_MS: '250' });
    await guard('3.30 (k1) the first sharded run on a cache with no green counts every shard under "no earlier green"; a second run that keeps all of them carries no count (fails before: no ranBy)', () => [
      JSON.stringify(a.by) === JSON.stringify({ 'no earlier green': 4 }) && b.ran.length === 0 && !b.by, J({ a, b })]);

    write(R, 'Sim/Fees/Fees.cs', 'class Fees { int f; }\n'); g(R, 'add', '-A'); g(R, 'commit', '-qm', 'fees');
    const d = warm();
    await guard('3.30 (k2) a landing that changes files only one shard reads: that shard runs again and the count says {"files it reads":1}, the others are kept', () => [
      d.ran.join() === 'Cat=Fees' && JSON.stringify(d.by) === JSON.stringify({ 'files it reads': 1 }), J({ d })]);

    setRules('', { keyEnv: ['TEST_FLAVOR'] });
    warm({ TEST_FLAVOR: 'a' });
    const f = warm({ TEST_FLAVOR: 'b' });
    setRules(' --extra', { keyEnv: ['TEST_FLAVOR'] });
    const h = warm({ TEST_FLAVOR: 'b' });
    await guard('3.30 (k3) a changed setting counts under "setting TEST_FLAVOR" and a changed command under "command", each for all four shards', () => [
      JSON.stringify(f.by) === JSON.stringify({ 'setting TEST_FLAVOR': 4 }) && JSON.stringify(h.by) === JSON.stringify({ command: 4 }), J({ f, h })]);

    // The 3.20 stand-in land run (the gate's last record) brackets a rewrite of an input file; a plain edit of another is no run's.
    fs.appendFileSync(path.join(R, '.git', 'info', 'exclude'), 'Ext/\n');
    write(R, 'Ext/one/a.bin', 'a1'); write(R, 'Ext/two/b.bin', 'b1'); write(R, 'Ext/two/save.dat', 'run 1');
    setRules('', { inputs: ['Ext/one', 'Ext/two'] });
    warm();
    write(R, 'Ext/one/a.bin', 'a2');
    const i1 = warm();
    warm();
    write(S, '.studio/gates/unity-last.json', JSON.stringify({ status: 'pass', ms: 60000, at: new Date(Date.now() + 2000).toISOString() }));
    write(R, 'Ext/two/save.dat', 'run 2');
    const i2 = warm();
    await guard('3.30 (k4) an input folder edited by hand counts "input folder Ext/one": 4; a file a land run rewrote counts "input file Ext/two/save.dat": 4 (the 0-kept check after a land run names its cause in the event)', () => [
      JSON.stringify(i1.by) === JSON.stringify({ 'input folder Ext/one': 4 }) && JSON.stringify(i2.by) === JSON.stringify({ 'input file Ext/two/save.dat': 4 }), J({ i1, i2 })]);
  } finally {
    try { fs.rmSync(T, { recursive: true, force: true, maxRetries: 8, retryDelay: 500 }); } catch { /* the sweep */ }
    try { fs.rmSync(S, { recursive: true, force: true, maxRetries: 8, retryDelay: 500 }); } catch { /* the sweep */ }
  }
}
