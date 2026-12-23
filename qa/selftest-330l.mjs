/**
 * qa/selftest-330l.mjs — 3.30 (l): a Unity land script can leave quarantined tests out. A stand-in engine studio (a made-up
 * repo, a land stub that records its variables and says "[quarantine] honoured" or "not honoured: ...") drives real trains;
 * the filter string and the by-name argument are checked directly. A "test" is a file red-<N>.txt (fails Game.Tests.<N>).
 */
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { pathToFileURL } from 'node:url';
import { fileUrlOf, fwd, gEnvOf, gitUserCrlfOf, guardCap3000Of, out, queueUnityOf, readRunsJsonl as runsOf, writeIn as write } from './kit.mjs';

export async function selftest330L({ dir, report, tmpRoot }) {
  const ident = { GIT_AUTHOR_NAME: 't', GIT_AUTHOR_EMAIL: 't@example.invalid', GIT_COMMITTER_NAME: 't', GIT_COMMITTER_EMAIL: 't@example.invalid' };
  const g = gitUserCrlfOf(gEnvOf(ident));
  const guard = guardCap3000Of(report);
  const T = path.join(tmpRoot, `s330l-${process.pid}`);
  fs.mkdirSync(T, { recursive: true });
  const H = (f) => import(pathToFileURL(path.join(dir, 'harness', f)).href);

  // ---- the strings ----
  const { quarantineEnv } = await H('engine-quarantine.mjs');
  const { unityQuarantineFilter, unsafeQuarantineNames } = await H('engines/unity/quarantine-filter.mjs');
  const { unityFilterArg } = await H('unity-train.mjs');
  const mixed = ['Game.Tests.B', 'Game.Tests.A', 'x;y', 'say "hi"', 'two\nlines', 'Game.Tests.A'];
  const env2 = quarantineEnv(T, 'unity', ['Game.Tests.B', 'Game.Tests.A']);
  const envPos = quarantineEnv(T, 'unity', ['Game.Tests.A'], true);
  const envOther = quarantineEnv(T, 'other', ['Game.Tests.A']);
  await guard('3.30 (l3) the filter is built once: sorted, each name prefixed "!", joined by ";" with no space; a name with ;, " or a newline is never in it and is listed as refused; quarantineEnv sets it for unity only, and not for a run with a filter of its own (fails before this change: no such variable)', () => [
    unityQuarantineFilter(mixed) === '!Game.Tests.A;!Game.Tests.B' && unsafeQuarantineNames(mixed).length === 3 && unityQuarantineFilter([]) === ''
      && env2.STUDIO_UNITY_QUARANTINE_FILTER === '!Game.Tests.A;!Game.Tests.B' && !('STUDIO_UNITY_QUARANTINE_FILTER' in envPos) && !('STUDIO_UNITY_QUARANTINE_FILTER' in envOther) && envPos.STUDIO_QUARANTINE === 'Game.Tests.A',
    JSON.stringify({ f: unityQuarantineFilter(mixed), env2, envPos, envOther })]);

  // ---- a stand-in studio ----
  const clean = {};
  for (const k of Object.keys(process.env)) if (/^(CLAUDE|CODEX|CURSOR|AIDER|GEMINI|STUDIO_|AGENT_|AI_AGENT|ANTHROPIC|OPENAI)/i.test(k)) clean[k] = '';
  if (process.platform === 'win32') for (const k of Object.keys(process.env)) if (/^(SystemRoot|windir|SystemDrive|ComSpec|PATHEXT|PATH|TEMP|TMP|USERPROFILE|APPDATA|LOCALAPPDATA|ProgramData|ALLUSERSPROFILE|PUBLIC|ProgramFiles|ProgramFiles\(x86\)|ProgramW6432|CommonProgramFiles|NUMBER_OF_PROCESSORS|PROCESSOR_ARCHITECTURE|OS)$/i.test(k)) delete clean[k];
  const base = {
    ...clean, ...ident, STUDIO_REFILL_WAKE: 'off', STUDIO_TASK_BUDGET: 'off', STUDIO_GATE_SLOTS: '0', STUDIO_WATCHDOG: 'off', STUDIO_VERIFY_DETACH: 'off', STUDIO_HOOKS_CHECK: 'off',
    STUDIO_MACHINE_SCAN: 'off', STUDIO_RAM_FLOOR_GB: '0', STUDIO_UNITY_MIN_FREE_GB: '0', STUDIO_HEAVY_POLL_MS: '100', STUDIO_HEAVY_WAIT_MIN: '1', STUDIO_HEAVY_PROGRAMS: 'off', STUDIO_CPU_PROBE: 'off',
    STUDIO_HEAVY_SLOTS: '1', STUDIO_ENGINE_SLOTS: '1', STUDIO_UNITY_TRAIN_RETRIES: '0', STUDIO_UNITY_TRAIN_RETRY_MIN: '0', STUDIO_VISUAL_GATE: 'off', STUDIO_REACHABILITY: 'off',
    STUDIO_ENGINE_KILLED_RETRY_SEC: '0', STUDIO_UNITY_EDITMODE_PLAN: 'off', STUDIO_ENGINE_FULL_LAND_HOURS: 'off', STUDIO_DISK_MIN_FREE_GB: '0',
    STUDIO_OWNER_KEY: path.join(tmpRoot, `no-owner-key-330l-${process.pid}.pem`), CI: '', GITHUB_ACTIONS: '', NODE_OPTIONS: '', npm_lifecycle_event: '',
  };
  const S = path.join(tmpRoot, `330l-studio-${process.pid}`);
  fs.cpSync(dir, S, { recursive: true, filter: (src) => !/[\\/](\.git|\.lanes|node_modules)$/.test(src) });
  for (const x of ['.studio', 'studio/beta.json', 'studio/task-holds.json', 'studio/engine', 'studio/game.json', 'studio/mode.json']) fs.rmSync(path.join(S, x), { recursive: true, force: true });
  fs.mkdirSync(path.join(S, '.studio'), { recursive: true });
  const setEngines = (engines) => write(S, 'studio/game.json', `${JSON.stringify({ engines }, null, 2)}\n`);
  setEngines({});
  g(S, 'init', '-q', '-b', 'main'); g(S, 'add', '-A'); g(S, 'commit', '-qm', 'studio', '--no-verify');
  const evFile = path.join(S, '.studio', 'events-330l.jsonl');
  const envOf = (extra = {}) => ({ ...base, AGENT_EVENTS_FILE: evFile, STUDIO_MAIN_ROOT: S, ...extra });
  const u = fileUrlOf(S);
  const TRAIN = `import { runUnityTrain } from ${u('harness/unity-train.mjs')};
const handed = []; const logs = [];
const r = await runUnityTrain({ root: process.cwd(), log: (m) => logs.push(String(m)), deps: { handBack: (lane) => handed.push(lane.task) } });
console.log(JSON.stringify({ ok: r.ok, landed: r.landed, handed, logs }));`;
  const train = (env = {}) => {
    const f = path.join(S, '.probe-330l.mjs');
    fs.writeFileSync(f, TRAIN);
    const r = spawnSync(process.execPath, [f], { windowsHide: true, cwd: S, env: envOf(env), encoding: 'utf8', timeout: 300000 });
    const l = String(r.stdout || '').split('\n').filter((x) => x.startsWith('{')).pop();
    try { return JSON.parse(l); } catch { return { _raw: out(r).slice(-2500) }; }
  };
  const status = () => out(spawnSync(process.execPath, [path.join(S, 'harness', 'task.mjs'), 'train', 'status', '--engine', 'unity'], { windowsHide: true, cwd: S, env: envOf(), encoding: 'utf8', timeout: 120000 }));
  const reset = () => { for (const x of ['train', 'engine', 'gates', 'tmp', 'locks', 'heavy']) fs.rmSync(path.join(S, '.studio', x), { recursive: true, force: true }); fs.writeFileSync(evFile, ''); };
  const readJ = (rel) => { try { return JSON.parse(fs.readFileSync(path.join(S, rel), 'utf8')); } catch { return null; } };
  const entry = (test) => ({ test, by: 'owner', why: 'red', at: new Date().toISOString(), until: new Date(Date.now() + 12 * 3600000).toISOString() });

  const stub = path.join(T, 'land-stub.mjs');
  fs.writeFileSync(stub, `import fs from 'node:fs'; import { spawnSync } from 'node:child_process';
const [gw, ctl, ...srcs] = process.argv.slice(2);
const E = process.env;
const git = (...a) => spawnSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@example.invalid', ...a], { cwd: gw, encoding: 'utf8', windowsHide: true });
const before = git('rev-parse', 'HEAD').stdout.trim();
const rec = { srcs, probe: E.STUDIO_LAND_PROBE ?? null, named: E.STUDIO_LAND_RETRY_TESTS || null, retry: E.STUDIO_LAND_RETRY || null, q: E.STUDIO_QUARANTINE || null, qfilter: E.STUDIO_UNITY_QUARANTINE_FILTER ?? null };
const done = (code) => { fs.appendFileSync(ctl + '-runs.jsonl', JSON.stringify({ ...rec, code }) + '\\n'); if (code === 2) process.exit(2); process.exitCode = code; }; // a pipe: exit() would drop the lines still queued
for (const s of srcs) if (git('merge', '-q', '--no-ff', '-m', 'land ' + s, 'refs/heads/' + s).status !== 0) { git('merge', '--abort'); git('reset', '-q', '--hard', before); done(2); }
if (E.STUDIO_LAND_RESULT) fs.writeFileSync(E.STUDIO_LAND_RESULT, JSON.stringify({ gates: { tests: { status: 'pass', seconds: 1 } } }));
const q = (E.STUDIO_QUARANTINE || '').split(';').filter(Boolean);
const own = E.LAND_STUB_Q === 'not';
if (q.length) console.log(own ? '[quarantine] not honoured: the script passes its own -testFilter' : '[quarantine] honoured');
if (E.STUDIO_LAND_PROBE === '1') console.log('[land-probe] honoured');
const named = E.STUDIO_LAND_RETRY_TESTS ? E.STUDIO_LAND_RETRY_TESTS.split(';') : null;
const tests = git('ls-tree', '--name-only', 'HEAD').stdout.split('\\n').map((f) => /^red-(.+)\\.txt$/.exec(f.trim())).filter(Boolean).map((m) => 'Game.Tests.' + m[1]);
const fails = tests.filter((t) => (!named || named.includes(t)) && (own || !q.includes(t)));
for (const t of fails) console.log('Failed : ' + t + '\\n  Expected: 1  But was: 2');
if (fails.length) console.log(fails.length + ' test(s) failed');
if (fails.length || E.STUDIO_LAND_PROBE === '1') git('reset', '-q', '--hard', before);
done(fails.length ? 1 : 0);
`);
  let rn = 0;
  const repo = (lanesOf, onTarget = {}) => {
    const R = path.join(T, `repo-${++rn}`); const GW = path.join(T, `gate-${rn}`);
    fs.mkdirSync(R, { recursive: true });
    g(R, 'init', '-q', '-b', 'port/main'); write(R, 'base.txt', 'base\n');
    for (const [f, t] of Object.entries(onTarget)) write(R, f, t);
    g(R, 'add', '-A'); g(R, 'commit', '-qm', 'start');
    g(R, 'checkout', '-q', '-b', 'dev');
    g(R, 'worktree', 'add', '-q', GW, 'port/main');
    const heads = {};
    for (const [br, files] of Object.entries(lanesOf)) {
      g(R, 'checkout', '-q', '-B', br, 'port/main');
      for (const [f, t] of Object.entries(files)) write(R, f, t);
      g(R, 'add', '-A'); g(R, 'commit', '-qm', `${br} work`);
      heads[br] = g(R, 'rev-parse', br).stdout.trim();
      g(R, 'checkout', '-q', 'dev');
    }
    return { R, GW, heads };
  };
  const two = (onTarget = {}) => repo({ 'feat/a': { 'a.txt': 'a\n' }, 'feat/b': { 'b.txt': 'b\n' } }, onTarget);
  const cfgOf = (E, ctl, extra = {}) => ({ land: `node "${fwd(stub)}" "${fwd(E.GW)}" "${fwd(ctl)}" {branch}`, target: 'port/main', cwd: fwd(E.R), gateWorktree: fwd(E.GW), timeoutMin: 5, rules: false, batchMax: 4, landProbe: true, board: false, ...extra });
  const queue = queueUnityOf(S);
  const Q = [['T-001', 'feat/a'], ['T-002', 'feat/b']];

  // l1: a land run with two quarantined names (and one that cannot be named in a filter, for l3)
  {
    reset();
    const E = two();
    const ctl = path.join(T, 'ctl-l1');
    setEngines({ unity: cfgOf(E, ctl, { quarantine: [entry('Game.Tests.B'), entry('Game.Tests.A'), entry('Game.Tests.Bad;Name')] }) });
    queue(E, Q);
    const a = train();
    const runs = runsOf(ctl);
    const warns = (a.logs || []).filter((l) => /WARN quarantine/.test(l));
    await guard('3.30 (l1) a land run with two quarantined names is told STUDIO_UNITY_QUARANTINE_FILTER=!Game.Tests.A;!Game.Tests.B beside STUDIO_QUARANTINE (fails before this change: the variable is not set)', () => [
      a.landed?.join() === 'T-001,T-002' && runs.length >= 1 && runs.every((x) => x.qfilter === '!Game.Tests.A;!Game.Tests.B'),
      JSON.stringify({ a: { ...a, logs: undefined }, runs }).slice(0, 2500)]);
    await guard('3.30 (l3b) a quarantined name with ";" is refused loudly, once: one WARN line names it, it is in neither the filter nor STUDIO_QUARANTINE, so that test stays judged (fails before this change: it split STUDIO_QUARANTINE in two)', () => [
      warns.length === 1 && /Game\.Tests\.Bad;Name/.test(warns[0]) && runs.every((x) => x.q === 'Game.Tests.A;Game.Tests.B'),
      JSON.stringify({ warns, runs }).slice(0, 2500)]);
  }
  // l2: a by-name retry: no filter variable, and its positive list leaves the quarantined name out
  {
    reset();
    const E = two({ 'red-Shared.txt': 'x\n' });
    const ctl = path.join(T, 'ctl-l2');
    setEngines({ unity: cfgOf(E, ctl, { quarantine: [entry('Game.Tests.Q')] }) });
    queue(E, Q);
    const a = train();
    const runs = runsOf(ctl);
    const byName = runs.filter((x) => x.named);
    await guard('3.30 (l2) a by-name run (the check of the target alone) gets STUDIO_UNITY_QUARANTINE_FILTER unset, while the whole land run before it has it; and the by-name play argument leaves the quarantined name out of its list (fails before this change: the variable is not set anywhere)', () => [
      runs.length >= 2 && runs[0].qfilter === '!Game.Tests.Q' && byName.length >= 1 && byName.every((x) => x.qfilter === null)
        && unityFilterArg(['Game.Tests.X', 'Game.Tests.Q'], ['Game.Tests.Q']) === '-testFilter "Game.Tests.X"' && unityFilterArg(['Game.Tests.Q'], ['Game.Tests.Q']) === '-testFilter "Game.Tests.Q"',
      JSON.stringify({ a: { ...a, logs: undefined }, runs }).slice(0, 2500)]);
  }
  // l4: "[quarantine] honoured" lets targetRed "past" take the batch on; "not honoured: why" gets "stop"
  {
    reset();
    const E = two({ 'red-Shared.txt': 'x\n' });
    const ctl = path.join(T, 'ctl-l4a');
    setEngines({ unity: cfgOf(E, ctl, { targetRed: 'past' }) });
    queue(E, Q);
    const a = train();
    await guard('3.30 (l4a) a land script that prints "[quarantine] honoured": targetRed "past" lands both lanes with the test of the target left out (still true; the stand-in is the 3.20 one)', () => [
      a.landed?.join() === 'T-001,T-002' && !a.handed?.length && runsOf(ctl).length === 3,
      JSON.stringify({ a: { ...a, logs: undefined }, runs: runsOf(ctl) }).slice(0, 2500)]);
  }
  {
    reset();
    const E = two({ 'red-Shared.txt': 'x\n' });
    const ctl = path.join(T, 'ctl-l4b');
    setEngines({ unity: cfgOf(E, ctl, { targetRed: 'past', quarantine: [entry('Game.Tests.Other')] }) });
    queue(E, Q);
    const a = train({ LAND_STUB_Q: 'not' });
    const ack = readJ('.studio/engine/unity-quarantine-ack.json');
    const st = status();
    const n1 = runsOf(ctl).length;
    const b = train({ LAND_STUB_Q: 'not' });
    await guard('3.30 (l4b) a land script that prints "[quarantine] not honoured: <why>" is read as not honoured: the reason is kept and shown in train status, and targetRed "past" then stops (no lane handed back, nothing landed, no second run past the red) (fails before this change: the reason was dropped)', () => [
      ack?.honoured === false && /own -testFilter/.test(ack?.why || '') && /did not honour the quarantine: the script passes its own -testFilter/.test(st) && !a.landed?.length && !b.landed?.length && !a.handed?.length && !b.handed?.length
        && runsOf(ctl).length - n1 <= 2,
      JSON.stringify({ ack, st: st.slice(-800), a: { ...a, logs: undefined }, b: { ...b, logs: undefined }, n1, n2: runsOf(ctl).length }).slice(0, 3000)]);
  }
}
