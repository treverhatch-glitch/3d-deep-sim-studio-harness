/**
 * qa/selftest-310h.mjs — 3.10 (h): a lane is compiled with the engine queue before it is queued (harness/queue-compile.mjs).
 * At the queue door the branch is compiled with every lane queued ahead in one run: a clash or a conflict with a queued
 * lane refuses it, naming that lane; what cannot be judged queues as before. Results are kept by tree (the train's
 * compile search and compileFirst do not compile the same tree again). After a landing a detached child compiles the
 * waiting lanes together and takes the newest clashing lane out. Scaffolding as qa/selftest-292a.mjs.
 */
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { eventsOf as eventsFileOf, eventTypesOf, fileUrlOf as fileUrlRelSOf, fwd, gEnvOf, gitUserCrlfOf, guardCap3000Of, out, queueUnityOf, writeIn as write } from './kit.mjs';

export async function selftest310H({ dir, report, tmpRoot }) {
  const ident = { GIT_AUTHOR_NAME: 't', GIT_AUTHOR_EMAIL: 't@example.invalid', GIT_COMMITTER_NAME: 't', GIT_COMMITTER_EMAIL: 't@example.invalid' };
  const g = gitUserCrlfOf(gEnvOf(ident));
  const guard = guardCap3000Of(report);
  const T = path.join(tmpRoot, `s310h-${process.pid}`);
  fs.mkdirSync(T, { recursive: true });
  const clean = {};
  for (const k of Object.keys(process.env)) if (/^(CLAUDE|CODEX|CURSOR|AIDER|GEMINI|STUDIO_|AGENT_|AI_AGENT|ANTHROPIC|OPENAI)/i.test(k)) clean[k] = '';
  if (process.platform === 'win32') for (const k of Object.keys(process.env)) if (/^(SystemRoot|windir|SystemDrive|ComSpec|PATHEXT|PATH|TEMP|TMP|USERPROFILE|APPDATA|LOCALAPPDATA|ProgramData|ALLUSERSPROFILE|PUBLIC|ProgramFiles|ProgramFiles\(x86\)|ProgramW6432|CommonProgramFiles|CommonProgramW6432|PSModulePath|PROCESSOR_ARCHITECTURE|NUMBER_OF_PROCESSORS|OS|COMPUTERNAME|HOMEDRIVE|HOMEPATH|USERNAME)$/i.test(k)) clean[k] = process.env[k];
  const base = {
    ...clean, ...ident, STUDIO_REFILL_WAKE: 'off', STUDIO_TASK_BUDGET: 'off', STUDIO_GATE_SLOTS: '0', STUDIO_WATCHDOG: 'off', STUDIO_VERIFY_DETACH: 'off', STUDIO_HOOKS_CHECK: 'off',
    STUDIO_MACHINE_SCAN: 'off', STUDIO_RAM_FLOOR_GB: '0', STUDIO_UNITY_MIN_FREE_GB: '0', STUDIO_HEAVY_POLL_MS: '100', STUDIO_HEAVY_WAIT_MIN: '0.03', STUDIO_HEAVY_PROGRAMS: 'off', STUDIO_CPU_PROBE: 'off',
    STUDIO_HEAVY_SLOTS: '1', STUDIO_UNITY_TRAIN_RETRIES: '0', STUDIO_UNITY_TRAIN_RETRY_MIN: '0', STUDIO_VISUAL_GATE: 'off', STUDIO_REACHABILITY: 'off',
    STUDIO_ENGINE_KILLED_RETRY_SEC: '0', STUDIO_UNITY_EDITMODE_PLAN: 'off', STUDIO_ENGINE_FULL_LAND_HOURS: 'off',
    STUDIO_OWNER_KEY: path.join(tmpRoot, `no-owner-key-310h-${process.pid}.pem`), CI: '', GITHUB_ACTIONS: '', NODE_OPTIONS: '', npm_lifecycle_event: '',
  };

  // ---- a studio copy (its own git, events file, engine settings) ----
  const S = path.join(tmpRoot, `310h-studio-${process.pid}`);
  fs.cpSync(dir, S, { recursive: true, filter: (src) => !/[\\/](\.git|\.lanes|node_modules)$/.test(src) });
  for (const x of ['.studio', 'studio/beta.json', 'studio/task-holds.json', 'studio/engine', 'studio/game.json', 'studio/mode.json']) fs.rmSync(path.join(S, x), { recursive: true, force: true });
  fs.mkdirSync(path.join(S, '.studio'), { recursive: true });
  const setEngines = (engines) => write(S, 'studio/game.json', `${JSON.stringify({ engines }, null, 2)}\n`);
  setEngines({});
  g(S, 'init', '-q', '-b', 'main'); g(S, 'add', '-A'); g(S, 'commit', '-qm', 'studio', '--no-verify');
  const evFile = path.join(S, '.studio', 'events-310h.jsonl');
  const envOf = (extra = {}) => ({ ...base, AGENT_EVENTS_FILE: evFile, STUDIO_MAIN_ROOT: S, ...extra });
  const evs = eventTypesOf(eventsFileOf(evFile));
  const u = fileUrlRelSOf(S);
  let pn = 0;
  const probe = (code, env = {}) => {
    const f = path.join(S, `.probe-310h-${++pn}.mjs`);
    fs.writeFileSync(f, code);
    const r = spawnSync(process.execPath, [f], { windowsHide: true, cwd: S, env: { ...envOf(), ...env }, encoding: 'utf8', timeout: 300000 });
    try { fs.rmSync(f, { force: true }); } catch { /* the runner's sweep */ }
    const l = String(r.stdout || '').split('\n').filter((x) => x.startsWith('{')).pop();
    try { return { ...JSON.parse(l), _out: out(r).slice(-1500) }; } catch { return { _raw: out(r).slice(-2500) }; }
  };
  const resetState = () => { for (const x of ['train', 'engine', 'comm', 'gates', 'tmp', 'locks']) fs.rmSync(path.join(S, '.studio', x), { recursive: true, force: true, maxRetries: 80, retryDelay: 500 }); fs.writeFileSync(evFile, ''); };
  const queueFile = () => { try { return JSON.parse(fs.readFileSync(path.join(S, '.studio', 'train', 'unity-queue.json'), 'utf8')); } catch { return []; } };
  const stateFile = () => { try { return JSON.parse(fs.readFileSync(path.join(S, '.studio', 'engine', 'unity-queue-compile.json'), 'utf8')); } catch { return null; } };
  const clog = path.join(T, 'compile-log.jsonl');
  const compiles = () => { try { return fs.readFileSync(clog, 'utf8').trim().split('\n').filter(Boolean).length; } catch { return 0; } };

  // ---- a made-up engine repo: one shared class ----
  const STATE = (one, two) => `namespace Game.Sim {\nclass State {\n  int a;\n  // one\n${one}  // 1\n  // 2\n  // 3\n  // 4\n  // two\n${two}}\n}\n`;
  const ONE = '  int X;\n';
  let rn = 0;
  const engineRepo = (lanes) => {
    const R = path.join(T, `repo-${++rn}`);
    const GW = path.join(T, `gate-${rn}`);
    fs.mkdirSync(R, { recursive: true });
    g(R, 'init', '-q', '-b', 'port/main');
    write(R, 'Sim/State.cs', STATE('', '')); write(R, 'x.txt', 'x\n'); write(R, '.gitignore', 'obj/\nbin/\nLogs/\n');
    g(R, 'add', '-A'); g(R, 'commit', '-qm', 'start');
    g(R, 'checkout', '-q', '-b', 'dev');
    g(R, 'worktree', 'add', '-q', GW, 'port/main');
    const heads = {};
    for (const [br, files] of Object.entries(lanes)) {
      g(R, 'checkout', '-q', '-B', br, 'port/main');
      for (const [f, t] of Object.entries(files)) write(R, f, t);
      g(R, 'add', '-A'); g(R, 'commit', '-qm', `${br} work`);
      heads[br] = g(R, 'rev-parse', br).stdout.trim();
      g(R, 'checkout', '-q', 'dev');
    }
    return { R, GW, heads };
  };
  // The compile command's stand-in (a dotnet build): a field declared twice in one class is error CS0102. Each run is logged.
  const compileStub = path.join(T, 'compile-stub.mjs');
  fs.writeFileSync(compileStub, `import fs from 'node:fs'; import path from 'node:path';
const cwd = process.cwd();
fs.appendFileSync(${JSON.stringify(clog)}, JSON.stringify({ cwd }) + '\\n');
if (Number(process.env.COMPILE_STUB_MS) > 0) Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, Number(process.env.COMPILE_STUB_MS));
const errs = [];
const f = path.join(cwd, 'Sim', 'State.cs');
let seen = new Set();
fs.readFileSync(f, 'utf8').split('\\n').forEach((l, i) => { const m = /^\\s*int\\s+(\\w+);/.exec(l); if (m) { if (seen.has(m[1])) errs.push(f + '(' + (i + 1) + ',7): error CS0102: The type \\'State\\' already contains a definition for \\'' + m[1] + '\\''); seen.add(m[1]); } });
if (errs.length) { for (const e of errs) console.log(e); console.log('Build FAILED.'); process.exit(1); }
console.log('Build succeeded.');
`);
  // The land script's stand-in: merges the branches into the gate worktree, compiles, keeps the merge.
  const landStub = path.join(T, 'land-stub.mjs');
  fs.writeFileSync(landStub, `import { spawnSync } from 'node:child_process';
const [gw, ...srcs] = process.argv.slice(2);
const git = (...a) => spawnSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@example.invalid', ...a], { cwd: gw, encoding: 'utf8', windowsHide: true });
const before = git('rev-parse', 'HEAD').stdout.trim();
for (const s of srcs) { if (git('merge', '--no-ff', '-m', 'land ' + s, 'refs/heads/' + s).status !== 0) { git('merge', '--abort'); git('reset', '-q', '--hard', before); process.exit(2); } }
const c = spawnSync(process.execPath, [${JSON.stringify(compileStub)}], { cwd: gw, encoding: 'utf8', windowsHide: true });
if (c.status !== 0) { git('reset', '-q', '--hard', before); console.log(c.stdout); process.exit(1); }
console.log('landed ' + srcs.join(' '));
`);
  const QUICK = `node "${fwd(compileStub)}"`;
  const cfgFor = (E, extra = {}) => ({ land: `node "${fwd(landStub)}" "${fwd(E.GW)}" {branch}`, target: 'port/main', cwd: fwd(E.R), gateWorktree: fwd(E.GW), timeoutMin: 5, rules: false, quickCheck: QUICK, ...extra });
  const queue = queueUnityOf(S);
  const Q = (task, branch) => `import { queueUnityTask } from ${u('harness/unity-train.mjs')};
const r = queueUnityTask(process.cwd(), { engine: 'unity', task: ${JSON.stringify(task)}, branch: ${JSON.stringify(branch)}, agent: 'porter-a' });
console.log(JSON.stringify({ ok: r.ok, error: r.error || null, message: r.message }));`;
  const TRAIN = (only = []) => `import { runUnityTrain } from ${u('harness/unity-train.mjs')};
const logs = [];
const r = await runUnityTrain({ root: process.cwd(), only: ${JSON.stringify(only)}, log: (m) => logs.push(String(m)), deps: { handBack: () => {} } });
console.log(JSON.stringify({ ok: r.ok, runs: r.runs, landed: r.landed, dropped: r.dropped, compile: r.compile || null, logs: logs.filter((l) => /compile|queued lane/.test(l)) }));`;
  const verdicts = () => evs(/^task\.train\.unity\.queue_compile$/).map((e) => e.meta || {});
  const B = { 'feat/a': { 'a.txt': 'a\n' }, 'feat/b': { 'Sim/State.cs': STATE(ONE, '') }, 'feat/c': { 'Sim/State.cs': STATE('', ONE) } };

  // h1: each green alone, red together: the second is refused at the door, naming the first and the file.
  {
    resetState();
    const E = engineRepo(B);
    setEngines({ unity: cfgFor(E) });
    const qa = probe(Q('T-101', 'feat/a'));
    const qb = probe(Q('T-102', 'feat/b'));
    const qc = probe(Q('T-103', 'feat/c'));
    const v = verdicts();
    await guard('3.10 (h1) two branches each compile on the target, not together (both add the same field): the second is refused at task done --train, naming the queued T-102 (not T-101), the file Sim/State.cs and the compiler line; it is not queued; the event says clash with cause queue-compile (fails before this fix: it was queued, and the train\'s combined compile was red)', () => [
      qa.ok && qb.ok && qc.ok === false && qc.error === 'compile' && /T-103 was not queued/.test(qc.message) && /does not compile together with T-102 \(feat\/b\), queued ahead of it/.test(qc.message) && !/T-101/.test(qc.message)
        && /Sim\/State\.cs\(\d+,7\): error CS0102/.test(qc.message) && queueFile().map((e) => e.task).join() === 'T-101,T-102' && v[2]?.verdict === 'clash' && v[2]?.cause === 'queue-compile' && v[2]?.with?.join() === 'T-102',
      JSON.stringify({ qa, qb, qc, v }).slice(0, 2500)]);
  }

  // h2: green together: queued; one combined compile; the train does not compile the same tree again.
  {
    resetState();
    fs.rmSync(clog, { force: true });
    const E = engineRepo({ 'feat/a': B['feat/a'], 'feat/b': B['feat/b'] });
    setEngines({ unity: cfgFor(E) });
    const qa = probe(Q('T-111', 'feat/a'));
    const n1 = compiles();
    const qb = probe(Q('T-112', 'feat/b'));
    const n2 = compiles();
    const r = probe(TRAIN());
    await guard('3.10 (h2) two branches that compile together: both are queued; the second\'s hand-in costs its own compile and ONE combined compile; the train\'s compile search on the same two finds the tree recorded green and runs no compile; both land (fails before this fix: the train compiled the batch again)', () => [
      qa.ok && qb.ok && n1 === 1 && n2 === 3 && compiles() === 3 + 1 && r.landed?.join() === 'T-111,T-112' && r.compile?.left?.length === 0 && r.logs.some((l) => /recorded green by queue door \(T-112\)/.test(l)),
      JSON.stringify({ n1, n2, n: compiles(), r }).slice(0, 2500)]);
    // compileFirst: the land command's own compile of the same tree on the same tip is not run by a second train.
    resetState();
    const E2 = engineRepo({ 'feat/a': B['feat/a'] });
    setEngines({ unity: cfgFor(E2, { compileFirst: true }) });
    queue(E2, [['T-113', 'feat/a']]);
    const CF = `import { runUnityTrain } from ${u('harness/unity-train.mjs')};
const calls = []; const res = [];
for (let i = 0; i < 2; i += 1) { const r = await runUnityTrain({ root: process.cwd(), log: () => {}, deps: { handBack: () => {}, land: async (a) => { calls.push(a.only || 'land'); return a.only === 'compile' ? { status: 'pass', why: 'compiles' } : { status: 'error', why: 'stand-in: not landed' }; } } }); res.push(r.landed.length); }
console.log(JSON.stringify({ calls, res }));`;
    const cf = probe(CF);
    const reused = evs(/^task\.train\.unity\.compile$/).filter((e) => e.meta?.status === 'reused');
    await guard('3.10 (h2) compileFirst: the first train compiles the lane with the land command (STUDIO_LAND_ONLY=compile) and keeps the green by tree; the second train on the same tip finds it and runs only the land run, with a compile event saying reused (fails before this fix: it compiled again)', () => [
      cf.calls?.join() === 'compile,land,land' && reused.length === 1,
      JSON.stringify({ cf, reused: reused.map((e) => e.msg) }).slice(0, 2000)]);
  }

  // h3: a branch that does not merge with a queued lane.
  {
    resetState();
    const E = engineRepo({ 'feat/a': B['feat/a'], 'feat/x': { 'x.txt': 'x one\n' }, 'feat/y': { 'x.txt': 'y two\n' } });
    setEngines({ unity: cfgFor(E) });
    probe(Q('T-121', 'feat/a')); probe(Q('T-122', 'feat/x'));
    const r = probe(Q('T-123', 'feat/y'));
    await guard('3.10 (h3) a branch that merges with the target but conflicts with a queued lane (both change x.txt): refused at the door, naming T-122 and x.txt; not queued (fails before this fix: it was queued and a train deferred it)', () => [
      r.ok === false && /does not merge with T-122 \(feat\/x\), queued ahead of it, in x\.txt/.test(r.message) && !/T-121/.test(r.message) && !queueFile().some((e) => e.task === 'T-123') && verdicts()[2]?.verdict === 'conflict',
      JSON.stringify(r).slice(0, 2000)]);
  }

  // h4: not judged: no compile command; a queued lane red with the target.
  {
    resetState();
    const E = engineRepo(B);
    setEngines({ unity: cfgFor(E, { quickCheck: '', queueCompile: true }) });
    const r = probe(Q('T-131', 'feat/b'));
    await guard('3.10 (h4) queueCompile true and no compile command: the branch is queued as before, with one line saying the combined compile was not judged and why; event verdict not-run', () => [
      r.ok === true && /combined compile with the queue was not judged \(engines\.unity has no quickCheck or compileSearch command\)/.test(r.message) && queueFile().length === 1 && verdicts()[0]?.verdict === 'not-run',
      JSON.stringify({ r, v: verdicts() }).slice(0, 2000)]);
    resetState();
    const E2 = engineRepo({ ...B, 'feat/dup': { 'Sim/State.cs': STATE(`${ONE}${ONE}`, '') } });
    setEngines({ unity: cfgFor(E2) });
    queue(E2, [['T-132', 'feat/dup']]);
    const r2 = probe(Q('T-133', 'feat/a'));
    await guard('3.10 (h4) a queued lane that is red with the target by itself: the new branch is not blamed; it is queued, with the line "not judged" and why (fails if a queued red refused every hand-in behind it)', () => [
      r2.ok === true && /was not judged \(the 1 lane\(s\) queued ahead do not compile together on port\/main without it/.test(r2.message) && queueFile().map((e) => e.task).join() === 'T-132,T-133' && verdicts()[0]?.verdict === 'not-judged',
      JSON.stringify({ r2, v: verdicts() }).slice(0, 2000)]);
  }

  // h5: after a landing the waiting lanes are compiled together; the newest of a clash goes back.
  {
    resetState();
    const E = engineRepo(B);
    setEngines({ unity: cfgFor(E) });
    queue(E, [['T-141', 'feat/a'], ['T-142', 'feat/b'], ['T-143', 'feat/c']]);
    const r = probe(TRAIN(['T-141']));
    let st = stateFile();
    for (const until = Date.now() + 90000; (!st || st.state !== 'done') && Date.now() < until;) { Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 200); st = stateFile(); }
    const d = evs(/^task\.train\.unity\.dropped$/).filter((e) => e.meta?.cause === 'queue-compile');
    const status = probe(`import { unityStatusText } from ${u('harness/unity-train.mjs')};\nconsole.log(JSON.stringify({ t: unityStatusText(process.cwd(), { engine: 'unity' }) }));`);
    await guard('3.10 (h5) a train lands T-141; the two lanes still queued clash with each other: a detached child compiles them together on the new target and takes the newest (T-143) out, handed back with cause queue-compile and naming T-142; T-142 stays queued; train status says what it took out (fails before this fix: both waited and the next train found the clash)', () => [
      r.landed?.join() === 'T-141' && st?.state === 'done' && st.out?.map((o) => `${o.task}:${o.with.join('+')}`).join() === 'T-143:T-142' && queueFile().map((e) => e.task).join() === 'T-142'
        && d.length === 1 && d[0].task === 'T-143' && /The queue compile on the target at \w+ took T-143 out \(it does not compile with T-142\)/.test(status.t || ''),
      JSON.stringify({ r, st, q: queueFile(), d: d.map((e) => e.msg), status: String(status.t || status._raw).slice(-600) }).slice(0, 2500)]);
  }

  // h6: queueCompile false, or no compile command: nothing changes.
  {
    resetState();
    const E = engineRepo(B);
    setEngines({ unity: cfgFor(E, { queueCompile: false }) });
    probe(Q('T-151', 'feat/b'));
    const r = probe(Q('T-152', 'feat/c'));
    const marked = queueFile().find((e) => e.task === 'T-152')?.clash?.with?.join();
    queue(E, [['T-153', 'feat/a'], ...queueFile().map((e) => [e.task, e.branch])]);
    const t = probe(TRAIN(['T-153']));
    await guard('3.10 (h6) engines.unity.queueCompile false: a clash with a queued lane is queued and marked as in 2.92, and a landing starts no queue compile', () => [
      r.ok === true && marked === 'T-151' && t.landed?.join() === 'T-153' && !stateFile(),
      JSON.stringify({ r, t, st: stateFile() }).slice(0, 2000)]);
    resetState();
    setEngines({ unity: cfgFor(E, { quickCheck: '' }) });
    probe(Q('T-161', 'feat/b'));
    const r2 = probe(Q('T-162', 'feat/c'));
    await guard('3.10 (h6) no compile command and queueCompile unset: queued with no compile and no queue_compile event, as before', () => [
      r2.ok === true && !verdicts().length && !/compile/i.test(r2.message.replace(/task done/g, '')),
      JSON.stringify({ r2, v: verdicts() }).slice(0, 2000)]);
  }

  // h7: the search for the other lane is capped.
  {
    resetState();
    const E = engineRepo({ ...B, 'feat/e': { 'e.txt': 'e\n' }, 'feat/f': { 'f.txt': 'f\n' } });
    setEngines({ unity: cfgFor(E, { queueCompileMaxMin: 0.05 }) });
    queue(E, [['T-171', 'feat/a'], ['T-172', 'feat/e'], ['T-173', 'feat/f'], ['T-174', 'feat/b']]);
    fs.rmSync(clog, { force: true });
    const r = probe(Q('T-175', 'feat/c'), { COMPILE_STUB_MS: '4000' });
    await guard('3.10 (h7) the bisect for the queued lane the branch meets stops at engines.unity.queueCompileMaxMin: the branch is still refused (it alone turned the queue red), and the message says the search was cut short and lists the lanes it may be (fails before this fix: no search; it was queued)', () => [
      r.ok === false && /The search for the other lane was cut short after 1 compile\(s\)/.test(r.message) && /it is one of T-174, T-171, T-172, T-173/.test(r.message) && !queueFile().some((e) => e.task === 'T-175'),
      JSON.stringify({ r, n: compiles() }).slice(0, 2000)]);
  }
  try { fs.rmSync(T, { recursive: true, force: true, maxRetries: 8, retryDelay: 500 }); fs.rmSync(S, { recursive: true, force: true, maxRetries: 8, retryDelay: 500 }); } catch { /* the runner's sweep */ }
}
