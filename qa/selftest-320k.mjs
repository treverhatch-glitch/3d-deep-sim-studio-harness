/**
 * qa/selftest-320k.mjs — 3.20 (k): a rules shard is run again only when something it reads changed. Its kept green is keyed
 * by its command, the tree content it reads and rules.keyEnv settings (never the whole environment), and the "ran again"
 * line says which: "its command changed", "N file(s) it reads changed: a, b", or "setting NAME changed". Scaffolding as
 * qa/selftest-310r.mjs: a studio copy, a made-up engine repo, a stand-in that logs each filter run.
 */
import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { spawnSync } from 'node:child_process';
import { fileUrlOf as fileUrlRelSOf, fwd, gEnvOf, gitUserCrlfOf, guardCap3000Of, out, writeIn as write } from './kit.mjs';

export async function selftest320K({ dir, report, tmpRoot }) {
  const ident = { GIT_AUTHOR_NAME: 't', GIT_AUTHOR_EMAIL: 't@example.invalid', GIT_COMMITTER_NAME: 't', GIT_COMMITTER_EMAIL: 't@example.invalid' };
  const g = gitUserCrlfOf(gEnvOf(ident));
  const guard = guardCap3000Of(report);
  const T = path.join(tmpRoot, `s320k-${process.pid}`);
  fs.mkdirSync(T, { recursive: true });
  const clean = {};
  if (process.platform === 'win32') for (const k of Object.keys(process.env)) if (/^(SystemRoot|windir|SystemDrive|ComSpec|PATHEXT|PATH|TEMP|TMP|USERPROFILE|APPDATA|LOCALAPPDATA|ProgramData|ALLUSERSPROFILE|PUBLIC|ProgramFiles|ProgramFiles\(x86\)|ProgramW6432|CommonProgramFiles|CommonProgramW6432|PSModulePath|PROCESSOR_ARCHITECTURE|NUMBER_OF_PROCESSORS|OS|COMPUTERNAME|HOMEDRIVE|HOMEPATH|USERNAME)$/i.test(k)) clean[k] = process.env[k];
  for (const k of Object.keys(process.env)) if (/^(CLAUDE|CODEX|CURSOR|AIDER|GEMINI|STUDIO_|AGENT_|AI_AGENT|ANTHROPIC|OPENAI)/i.test(k)) clean[k] = '';
  const base = { ...clean, ...ident, STUDIO_HEAVY_SLOTS: '1', STUDIO_HEAVY_PROGRAMS: 'off', STUDIO_MACHINE_SCAN: 'off', STUDIO_RAM_FLOOR_GB: '0', STUDIO_CPU_PROBE: 'off', STUDIO_HEAVY_WAIT_MIN: '0.5', STUDIO_TEST_FREEMEM_MB: '64000', CI: '', NODE_OPTIONS: '' };

  const S = path.join(tmpRoot, `320k-studio-${process.pid}`);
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
    const f = path.join(S, `.probe-320k-${++pn}.mjs`);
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
console.log(JSON.stringify({ ran, evs, green: r.status === 'pass', logs: logs.filter((l) => /ran again/.test(l)).map((l) => l.replace(/^.*ran again: /, '')) }));`);
    const r = spawnSync(process.execPath, [f], { windowsHide: true, cwd: S, env: { ...base, STUDIO_MAIN_ROOT: S, AGENT_EVENTS_FILE: path.join(S, '.studio', 'events-320k.jsonl'), ...env }, encoding: 'utf8', timeout: 400000 });
    try { fs.rmSync(f, { force: true }); } catch { /* left for the sweep */ }
    try { return JSON.parse(String(r.stdout || '').split('\n').filter((x) => x.startsWith('{')).pop()); } catch { return { _raw: out(r).slice(-2000) }; }
  };
  const J = (x) => JSON.stringify(x).slice(0, 2800);
  const all = 'Cat=Fees,Cat=Move,Cat=Smoke,Rest';
  const cacheFile = path.join(S, '.studio', 'engine', 'unity-rules.json');

  try {
    setRules();
    const a = warm();
    const b = warm({ STUDIO_ENGINE_RULES_MAX_RUNS: '5', STUDIO_HEAVY_POLL_MS: '250' });
    await guard('3.20 (k1) after a full sharded green, a run with an unrelated STUDIO_* variable set (a review tool, nothing the rules command reads) keeps every shard: no test runs, no "ran again" line (a studio saw all 43 shards run again after a .env edit and studio:reload-env)', () => [
      a.ran.join() === all && b.ran.length === 0 && b.green && b.logs.length === 0, J({ a, b })]);

    // A 3.1 green carries no note of what it was keyed by: it is still kept, and a changed command says so plainly.
    const cj = JSON.parse(fs.readFileSync(cacheFile, 'utf8'));
    for (const v of Object.values(cj.parts || {})) { delete v.cmd; delete v.set; delete v.kenv; delete v.in; }
    fs.writeFileSync(cacheFile, JSON.stringify(cj));
    const c = warm({ STUDIO_HEAVY_POLL_MS: '300' });
    await guard('3.20 (k2) greens kept by 3.1 (no note of command or settings in the cache) are still kept after the upgrade: an unrelated variable changed and nothing runs', () => [c.ran.length === 0 && c.green, J({ c })]);

    write(R, 'Sim/Fees/Fees.cs', 'class Fees { int f; }\n'); g(R, 'add', '-A'); g(R, 'commit', '-qm', 'fees');
    const d = warm();
    await guard('3.20 (k3) a changed file one shard reads re-runs only that shard and the line names the file: "Cat=Fees ran again: 1 file(s) it reads changed since its last green: Sim/Fees/Fees.cs" (Cat=Move, Cat=Smoke and Rest are kept)', () => [
      d.ran.join() === 'Cat=Fees' && d.logs.length === 1 && /1 file\(s\) it reads changed since its last green: Sim\/Fees\/Fees\.cs/.test(d.logs[0]), J({ d })]);

    // rules.keyEnv: a setting that changes what the command does. Fresh greens under FLAVOR=a first.
    setRules('', { keyEnv: ['TEST_FLAVOR'] });
    warm({ TEST_FLAVOR: 'a' });
    const e = warm({ TEST_FLAVOR: 'a', STUDIO_HEAVY_POLL_MS: '350' });
    const f = warm({ TEST_FLAVOR: 'b' });
    await guard('3.20 (k4) with rules.keyEnv ["TEST_FLAVOR"], an unrelated variable keeps every shard, and changing that setting runs every shard again, each line saying "setting TEST_FLAVOR changed" (before 3.20 there was no keyEnv: the setting never moved a key, and the reason said "command, inputs or settings changed")', () => [
      e.ran.length === 0 && f.ran.join() === all && f.logs.length === 4 && f.logs.every((l) => /^setting TEST_FLAVOR changed/.test(l)), J({ e, f })]);

    setRules(' --extra', { keyEnv: ['TEST_FLAVOR'] });
    const h = warm({ TEST_FLAVOR: 'b' });
    await guard('3.20 (k5) a changed command runs every shard again, each line saying "its command changed" (and no longer "command, inputs or settings changed")', () => [
      h.ran.join() === all && h.logs.length === 4 && h.logs.every((l) => /^its command changed/.test(l)), J({ h })]);

    // Two git-ignored input folders: a change under one names that folder, not "command, inputs or settings".
    fs.appendFileSync(path.join(R, '.git', 'info', 'exclude'), 'Ext/\n');
    write(R, 'Ext/one/a.bin', 'a1'); write(R, 'Ext/two/b.bin', 'b1');
    setRules('', { inputs: ['Ext/one', 'Ext/two'] });
    warm();
    const i1 = warm();
    write(R, 'Ext/two/b.bin', 'b2');
    const i2 = warm();
    await guard('3.20 (k7) when a git-ignored input folder (rules.inputs) changes, every shard runs again and each line names the folder: "input folder Ext/two (e.g. <path>) changed since its last green", not Ext/one and not "command, inputs or settings changed" (fails before: the line named no folder)', () => [
      i1.ran.length === 0 && i2.ran.join() === all && i2.logs.length === 4 && i2.logs.every((l) => /^input folder Ext\/two \(e\.g\. [^)]*b\.bin\) changed since its last green/.test(l) && !/Ext\/one/.test(l)), J({ i1, i2 })]);

    // The fingerprint of the inputs does not depend on which lane copies are listed, nor their order (a batch of 16, then 15).
    const { inputsPrint, inputIndex } = await import(pathToFileURL(path.join(S, 'harness', 'engine-rules.mjs')).href);
    const lanes = [];
    for (let n = 0; n < 16; n += 1) {
      const d = path.join(T, `lane${n}`);
      g(R, 'worktree', 'add', '-q', '-b', `lane/${n}`, d);
      write(d, 'Ext/one/a.bin', 'a1'); write(d, 'Ext/two/b.bin', 'b2');
      lanes.push({ dir: d, sha: g(d, 'rev-parse', 'HEAD').stdout.trim() });
    }
    const icfg = { inputs: ['Ext/one', 'Ext/two'], pins: null };
    const fp = (from) => `${inputsPrint(icfg, from)}|${JSON.stringify(inputIndex(icfg, from).map((x) => [x.name, x.digest]))}`;
    const f16 = fp([R, ...lanes]);
    const sets = { fifteen: [R, ...lanes.slice(1)], reversed: [R, ...lanes.slice().reverse()], plain: [R, ...lanes.map((l) => l.dir)], plain15: [R, ...lanes.slice(2).map((l) => l.dir)] };
    await guard('3.20 (k6) the inputs fingerprint (and each input file digest) is the same for 16 lane copies, 15 of them, the copies in reverse order and the copies as plain folders, when no input file differs (it holds today: a lane drop alone does not move it; it moves only when the lanes\' rules.pins differ)', () => [
      Object.values(sets).every((x) => fp(x) === f16), J(Object.fromEntries(Object.entries(sets).map(([k, v]) => [k, fp(v) === f16])))]);

    // A run rewrites an input file: the stand-in land run (the gate's last record) brackets the rewrite.
    const landRan = () => { write(S, '.studio/gates/unity-last.json', JSON.stringify({ status: 'pass', ms: 60000, at: new Date(Date.now() + 2000).toISOString() })); };
    setRules('', { inputs: ['Ext/one', 'Ext/two'] });
    write(R, 'Ext/two/save.dat', 'run 1');
    warm();
    landRan();
    write(R, 'Ext/two/save.dat', 'run 2');
    const w1 = warm();
    await guard('3.20 (k8) after a green check a stand-in land run rewrites Ext/two/save.dat (inside a rules.inputs folder): the next check runs every shard again (today\'s behaviour, seen in a studio) and each line says "input folder Ext/two (Ext/two/save.dat) was rewritten during this train\'s land run at HH:MM: ... rules.inputsIgnore", with ONE warn event engine.rules_input_written (fails before: no such line, no event)', () => [
      w1.ran.join() === all && w1.logs.length === 4 && w1.logs.every((l) => /^input folder Ext\/two \(Ext\/two\/save\.dat\) was rewritten during this train's land run at \d\d:\d\d: if runs write it, add it to rules\.inputsIgnore/.test(l)) && w1.evs === 1, J({ w1 })]);
    setRules('', { inputs: ['Ext/one', 'Ext/two'], inputsIgnore: ['Ext/two/save.dat'] });
    warm();
    landRan();
    write(R, 'Ext/two/save.dat', 'run 3');
    const w2 = warm();
    await guard('3.20 (k9) with rules.inputsIgnore ["Ext/two/save.dat"] the same kind of rewrite moves no fingerprint: every shard is kept, no line, no new event (fails before: every shard ran again)', () => [w2.ran.length === 0 && w2.logs.length === 0 && w2.evs === 1, J({ w2 })]);
    const ic = { inputs: ['Ext/two'], inputsIgnore: ['Ext/two/save.dat'] };
    const idx = inputIndex(ic, [R]).map((x) => x.name);
    await guard('3.20 (k9b) the ignored file is in neither the fingerprint nor the per-file digests, and without rules.inputsIgnore it is in both (the file is still copied into a checkout)', () => [!idx.includes('Ext/two/save.dat') && idx.includes('Ext/two/b.bin') && inputsPrint(ic, [R]) !== inputsPrint({ inputs: ['Ext/two'] }, [R]) && inputIndex({ inputs: ['Ext/two'] }, [R]).some((x) => x.name === 'Ext/two/save.dat'), J({ idx })]);
  } finally {
    try { fs.rmSync(T, { recursive: true, force: true, maxRetries: 8, retryDelay: 500 }); } catch { /* the sweep */ }
    try { fs.rmSync(S, { recursive: true, force: true, maxRetries: 8, retryDelay: 500 }); } catch { /* the sweep */ }
  }
}
