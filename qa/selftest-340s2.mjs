/**
 * qa/selftest-340s2.mjs — 3.40 (s2) STUDIO_STORM_GUARD, off by default: a lost Play run ends early (engines.<x>.play.storm
 * counted from the land watch's log, harness/land-watch.mjs), a red run with more than storm.holdsOver failing tests places
 * no "own test is red" holds, and `train unalone` takes back a land-alone mark the train set.
 * Part A: a land command that writes its play log every 100 ms (as qa/selftest-340b.mjs) and stops by itself after 3-6 s.
 * Part B: a stand-in train studio (as qa/selftest-340j.mjs): a "test" is tests/<Class>.cs declaring `class <Class>`; it
 * fails when the file its "red-if:" names is in the tree. The land stub tests on a detached head and moves the target only
 * when every test passed (a run ended in the middle lands nothing), and it writes its own play log as the tests run.
 */
import fs from 'node:fs';
import path from 'node:path';
import { spawn, spawnSync } from 'node:child_process';
import { eventsOf as eventsFileOf, fileUrlOf, fwd, gEnvOf, gitUserCrlfOf, guardCap3000Of, pinnedMachine, readRunsJsonl as runsOf, writeIn as write } from './kit.mjs';

export async function selftest340S2({ dir, report, tmpRoot }) {
  const ident = { GIT_AUTHOR_NAME: 't', GIT_AUTHOR_EMAIL: 't@example.invalid', GIT_COMMITTER_NAME: 't', GIT_COMMITTER_EMAIL: 't@example.invalid' };
  const g = gitUserCrlfOf(gEnvOf(ident));
  const guard = guardCap3000Of(report);
  const J = (x) => JSON.stringify(x).slice(0, 2800);
  const T = path.join(tmpRoot, `s340s2-${process.pid}`);
  fs.mkdirSync(T, { recursive: true });
  const clean = {};
  for (const k of Object.keys(process.env)) if (/^(CLAUDE|CODEX|CURSOR|AIDER|GEMINI|STUDIO_|AGENT_|AI_AGENT|ANTHROPIC|OPENAI)/i.test(k)) clean[k] = '';
  if (process.platform === 'win32') for (const k of Object.keys(process.env)) if (/^(SystemRoot|windir|SystemDrive|ComSpec|PATHEXT|PATH|TEMP|TMP|USERPROFILE|APPDATA|LOCALAPPDATA|ProgramData|ALLUSERSPROFILE|PUBLIC|ProgramFiles|ProgramFiles\(x86\)|ProgramW6432|CommonProgramFiles|CommonProgramW6432|PSModulePath|PROCESSOR_ARCHITECTURE|NUMBER_OF_PROCESSORS|OS|COMPUTERNAME|HOMEDRIVE|HOMEPATH|USERNAME)$/i.test(k)) clean[k] = process.env[k];
  const base = {
    ...clean, ...ident, ...pinnedMachine(), STUDIO_REFILL_WAKE: 'off', STUDIO_TASK_BUDGET: 'off', STUDIO_GATE_SLOTS: '0', STUDIO_WATCHDOG: 'off', STUDIO_VERIFY_DETACH: 'off', STUDIO_HOOKS_CHECK: 'off',
    STUDIO_MACHINE_SCAN: 'off', STUDIO_RAM_FLOOR_GB: '0', STUDIO_UNITY_MIN_FREE_GB: '0', STUDIO_HEAVY_POLL_MS: '100', STUDIO_HEAVY_WAIT_MIN: '1', STUDIO_HEAVY_PROGRAMS: 'off', STUDIO_CPU_PROBE: 'off',
    STUDIO_HEAVY_SLOTS: '1', STUDIO_ENGINE_SLOTS: '1', STUDIO_UNITY_TRAIN_RETRIES: '0', STUDIO_UNITY_TRAIN_RETRY_MIN: '0', STUDIO_VISUAL_GATE: 'off', STUDIO_REACHABILITY: 'off', STUDIO_HEAVY_OOM_RETRY: 'off',
    STUDIO_ENGINE_KILLED_RETRY_SEC: '0', STUDIO_UNITY_EDITMODE_PLAN: 'off', STUDIO_ENGINE_FULL_LAND_HOURS: 'off', STUDIO_DISK_MIN_FREE_GB: '0',
    STUDIO_OWNER_KEY: path.join(tmpRoot, `no-owner-key-340s2-${process.pid}.pem`), CI: '', GITHUB_ACTIONS: '', NODE_OPTIONS: '', npm_lifecycle_event: '',
  };
  const S = path.join(tmpRoot, `340s2-studio-${process.pid}`);
  fs.cpSync(dir, S, { recursive: true, filter: (src) => !/[\\/](\.git|\.lanes|node_modules)$/.test(src) });
  for (const x of ['.studio', 'studio/beta.json', 'studio/task-holds.json', 'studio/engine', 'studio/game.json', 'studio/mode.json']) fs.rmSync(path.join(S, x), { recursive: true, force: true });
  fs.mkdirSync(path.join(S, '.studio'), { recursive: true });
  const setEngines = (engines) => write(S, 'studio/game.json', `${JSON.stringify({ engines }, null, 2)}\n`);
  setEngines({});
  g(S, 'init', '-q', '-b', 'main'); g(S, 'add', '-A'); g(S, 'commit', '-qm', 'studio', '--no-verify');
  const evFile = path.join(S, '.studio', 'events-340s2.jsonl');
  const envOf = (extra = {}) => ({ ...base, AGENT_EVENTS_FILE: evFile, STUDIO_MAIN_ROOT: S, ...extra });
  const ON = { STUDIO_STORM_GUARD: 'on' };
  const OFF = { STUDIO_STORM_GUARD: 'off' };
  const evs = (re) => eventsFileOf(evFile)().filter((e) => re.test(e.type));
  const u = fileUrlOf(S);
  const lastJson = (txt) => { const l = String(txt || '').split('\n').filter((x) => x.startsWith('{')).pop(); try { return JSON.parse(l); } catch { return { _raw: String(txt).slice(-2000) }; } };
  const readJ = (rel) => { try { return JSON.parse(fs.readFileSync(path.join(S, rel), 'utf8')); } catch { return null; } };
  const readT = (f) => { try { return fs.readFileSync(f, 'utf8'); } catch { return ''; } };

  // ================= Part A: the storm rule on one land run =================
  const stubA = path.join(T, 'play-stub.mjs');
  fs.writeFileSync(stubA, `import fs from 'node:fs';
const [mode, log] = process.argv.slice(2);
fs.mkdirSync('logs', { recursive: true });
const put = (l) => fs.appendFileSync(log, l + '\\n');
const failed = [];
let i = 0;
const end = () => { for (const f of failed) console.log('Failed : ' + f); process.exit(failed.length ? 1 : 0); };
setInterval(() => {
  i += 1;
  const t = 'Game.Tests.S.T' + i;
  if (mode === 'storm') { put('Running ' + t); if (i <= 15) { put('Failed : ' + t); failed.push(t); } else put('Passed : ' + t); if (i >= 60) end(); }
  if (mode === 'slow11') { put('Running ' + t); if (i % 5 === 0 && failed.length < 11) { put('Failed : ' + t); failed.push(t); } else put('Passed : ' + t); if (i >= 60) end(); }
  if (mode === 'clean') { put('Running ' + t); put('Passed : ' + t); if (i >= 30) end(); }
  if (mode === 'noisy') { put('Running ' + t); put('  request failed, retrying'); put('FAILED to load an optional asset (ignored)'); put('Assert.Fail was not called: ' + t + ' Failed : no'); put('[Failed : ] ' + t); put('Passed : ' + t); if (i >= 30) end(); }
  if (mode === 'retried') { put('Running ' + t); if (i <= 14) { put('Failed : ' + t); put('Running ' + t); } put('Passed : ' + t); if (i >= 30) end(); }
  if (mode === 'same') { if (i === 1) put('Running Game.Tests.S.One'); if (i <= 15) put('Failed : Game.Tests.S.One'); if (i === 16) failed.push('Game.Tests.S.One'); if (i >= 30) end(); }
}, 100);
`);
  const W = { log: 'logs/play-*.log', test: '^Running (\\S+)$', fail: '^Failed : (\\S+)$', pass: '^Passed : (\\S+)$', everySec: 0.2 };
  let n = 0;
  const landA = (mode, { env = ON, storm = { fails: 10, withinMin: 1 }, watch = W } = {}) => {
    const cwd = path.join(T, `run-${++n}`);
    fs.mkdirSync(cwd, { recursive: true });
    const log = path.join(cwd, 'logs', `play-${n}.log`);
    setEngines({ unity: { land: `node "${fwd(stubA)}" ${mode} logs/play-${n}.log`, cwd: fwd(cwd), timeoutMin: 5, rules: false, play: { ...(watch ? { watch } : {}), ...(storm !== undefined ? { storm } : {}) } } });
    fs.writeFileSync(evFile, '');
    const probe = path.join(S, '.probe-340s2-gate.mjs');
    fs.writeFileSync(probe, `import { runUnityGate } from ${u('harness/unity-gate.mjs')};
const logs = [];
const r = await runUnityGate({ engine: 'unity', landMeta: { train: 'TR-1' }, log: (m) => logs.push(String(m)) });
console.log(JSON.stringify({ ...r, logs }));`);
    const r = spawnSync(process.execPath, [probe], { windowsHide: true, cwd: S, env: envOf(env), encoding: 'utf8', timeout: 240000 });
    const j = lastJson(r.stdout);
    const text = readT(log);
    return { ...j, ranToEnd: /Game\.Tests\.S\.T(30|60)\b/.test(text) || /^Running Game\.Tests\.S\.One$/m.test(text) && (text.match(/^Failed : /gm) || []).length === 15, land: evs(/^engine\.land$/), hungEv: evs(/^engine\.land\.hung$/) };
  };
  const briefA = (r) => ({ status: r.status, why: r.why, failures: (r.failures || []).length, first: (r.failures || []).slice(0, 3), storm: r.storm, hung: r.hung, infra: r.infra, ranToEnd: r.ranToEnd, land: r.land.map((e) => ({ status: e.status, msg: e.msg, storm: e.meta?.storm })), hungEv: r.hungEv.length, logs: (r.logs || []).filter((l) => /storm|ended/i.test(l)), raw: r._raw });
  const first15 = new Set(Array.from({ length: 15 }, (_, i) => `Game.Tests.S.T${i + 1}`));

  try {
    const t1 = landA('storm');
    await guard('3.40 (s2-t1) STUDIO_STORM_GUARD on, play.storm { fails 10, withinMin 1 }: ten failed results in the first seconds end the land run before its end; RED (never not-run, no infra) on the tests that failed so far; the land event and the train log say "ended early: N tests failed in M minutes (storm)"; no engine.land.hung (fails before: the run went on to its end)', () => [
      t1.status === 'red' && !t1.infra && !t1.ranToEnd && /^ended early: \d+ tests failed in [\d.]+ minutes \(storm/.test(t1.why || '') && (t1.failures || []).length >= 10 && t1.failures.every((f) => first15.has(f)) && t1.storm?.fails >= 10
        && t1.land.length === 1 && t1.land[0].status === 'blocked' && /red \(ended early: .* \(storm/.test(t1.land[0].msg) && t1.land[0].meta?.storm?.fails >= 10 && t1.land[0].meta?.status === 'red' && !t1.hungEv.length
        && (t1.logs || []).some((l) => /ended early: \d+ tests failed in [\d.]+ minutes \(storm/.test(l)), J(briefA(t1))]);
    const t2 = landA('slow11', { storm: { fails: 10, withinMin: 0.05 } });
    await guard('3.40 (s2-t2) on: eleven failures spread out (the tenth after withinMin) are left alone: the run goes on to its end and is red as today, not "storm"', () => [
      t2.status === 'red' && t2.ranToEnd && !t2.storm && !/storm/.test(t2.why || '') && !/storm/.test(t2.land[0]?.msg || ''), J(briefA(t2))]);
    const t3 = landA('clean');
    await guard('3.40 (s2-t3) on: a run with no failure runs to its end and passes', () => [
      t3.status === 'pass' && t3.ranToEnd && !t3.storm, J(briefA(t3))]);
    const i2a = landA('noisy');
    const i2b = landA('retried');
    const i2c = landA('same');
    await guard('3.40 (s2-i2) on: the storm count reads FAILED results only: a log full of "failed" in passing tests\' output, fourteen tests that failed and passed on a retry, and one test whose failure line repeats fifteen times end no run (each runs to its end, never "storm")', () => [
      i2a.status === 'pass' && i2a.ranToEnd && !i2a.storm && i2b.status === 'pass' && i2b.ranToEnd && !i2b.storm && i2c.ranToEnd && !i2c.storm && !/storm/.test(i2c.why || ''), J({ i2a: briefA(i2a), i2b: briefA(i2b), i2c: briefA(i2c) })]);
    const nw = landA('storm', { watch: null });
    await guard('3.40 (s2-t1b) on, play.storm set but no play.watch: the storm rule is off and the run says so once; the run goes on to its end', () => [
      nw.ranToEnd && !nw.storm && (nw.logs || []).filter((l) => /storm rule is off/.test(l)).length === 1, J(briefA(nw))]);
    const off = landA('storm', { env: OFF });
    await guard('3.40 (s2-off) STUDIO_STORM_GUARD off, t1\'s run and settings: it runs to its end, red on its 15 failures; no "storm" in the result, the land event or its meta (as today)', () => [
      off.status === 'red' && off.ranToEnd && !('storm' in off) && !/storm/.test(off.why || '') && off.land.length === 1 && !/storm/.test(off.land[0].msg) && !('storm' in (off.land[0].meta || {})) && (off.failures || []).length === 15 && !(off.logs || []).some((l) => /storm/.test(l)), J(briefA(off))]);
  } catch (e) { report?.('3.40 (s2-A) part A crashed', false, String(e?.stack || e).slice(0, 1500)); }

  // ================= Part B: the train =================
  const stub = path.join(T, 'land-stub.mjs');
  fs.writeFileSync(stub, `import fs from 'node:fs'; import { spawnSync } from 'node:child_process';
const tests = (files, read) => files.filter((f) => /^tests\\/[A-Za-z_]\\w*\\.cs$/.test(f)).map((f) => { const t = read(f); const r = /red-if:\\s*(\\S+)/.exec(t); return { name: 'Game.Tests.' + /class\\s+(\\w+)/.exec(t)[1] + '.Run', red: Boolean(r && files.includes(r[1])) }; });
const [gw, ctl, ...srcs] = process.argv.slice(2);
const E = process.env;
const git = (...a) => spawnSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@example.invalid', ...a], { cwd: gw, encoding: 'utf8', windowsHide: true });
const target = 'port/main';
git('checkout', '-q', '--detach', target);
const before = git('rev-parse', 'HEAD').stdout.trim();
const named = E.STUDIO_LAND_RETRY_TESTS ? E.STUDIO_LAND_RETRY_TESTS.split(';') : null;
const probe = E.STUDIO_LAND_PROBE === '1';
const heads = Object.fromEntries(srcs.map((s) => [s, git('rev-parse', 'refs/heads/' + s).stdout.trim()]));
const done = (code, extra = {}) => { fs.appendFileSync(ctl + '-runs.jsonl', JSON.stringify({ srcs, heads, probe, named, target: before, code, ...extra }) + '\\n'); process.exit(code); };
for (const s of srcs) if (git('merge', '-q', '--no-ff', '-m', 'land ' + s, 'refs/heads/' + s).status !== 0) { git('merge', '--abort'); git('checkout', '-q', '--detach', before); done(2); }
if (probe) console.log('[land-probe] honoured');
const tree = git('rev-parse', 'HEAD^{tree}').stdout.trim();
const files = git('ls-tree', '-r', '--name-only', 'HEAD').stdout.split('\\n').map((x) => x.trim()).filter(Boolean);
const all = tests(files, (f) => git('show', 'HEAD:' + f).stdout).filter((t) => !named || named.includes(t.name));
const fails = all.filter((t) => t.red);
const linger = fs.existsSync(ctl + '-linger');
const log = ctl + '-play-' + Date.now() + '.log';
const nap = (ms) => Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
fs.appendFileSync(ctl + '-started.jsonl', JSON.stringify({ srcs, named, probe }) + '\\n');
for (const t of all) { fs.appendFileSync(log, 'Running ' + t.name + '\\n' + (t.red ? 'Failed : ' : 'Passed : ') + t.name + '\\n'); if (linger) nap(60); }
if (linger) nap(15000);
if (E.STUDIO_LAND_RESULT) fs.writeFileSync(E.STUDIO_LAND_RESULT, JSON.stringify({ stages: [{ name: 'play', status: fails.length ? 'fail' : 'pass', seconds: 1, total: all.length }] }));
for (const t of fails) console.log('Failed : ' + t.name + '\\n  Expected: 1  But was: 2');
if (fails.length) console.log(fails.length + ' test(s) failed');
if (!fails.length && !probe) git('branch', '-f', target, 'HEAD');
git('checkout', '-q', '--detach', before);
done(fails.length ? 1 : 0, { tree, fails: fails.map((t) => t.name) });
`);
  const trainCode = `import { runUnityTrain } from ${u('harness/unity-train.mjs')};
const handed = []; const logs = [];
const r = await runUnityTrain({ root: process.cwd(), log: (m) => logs.push(String(m)), deps: { handBack: (lane, note, o) => handed.push({ task: lane.task, cause: o?.cause || null }) } });
console.log(JSON.stringify({ id: r.id, landed: r.landed, dropped: (r.dropped || []).map((d) => d.task), held: (r.held || []).map((h) => h.task), handed, logs }));`;
  const runTrain = async (name, extra = {}) => {
    const f = path.join(S, `.probe-340s2-${name}.mjs`);
    fs.writeFileSync(f, trainCode);
    const child = spawn(process.execPath, [f], { windowsHide: true, cwd: S, env: envOf(extra), stdio: ['ignore', 'pipe', 'pipe'] });
    let so = '';
    child.stdout.on('data', (d) => { so += d; });
    await new Promise((res) => child.on('close', res));
    return lastJson(so);
  };
  const reset = () => { for (const x of ['train', 'engine', 'gates', 'tmp', 'locks', 'heavy', 'decisions.jsonl']) fs.rmSync(path.join(S, '.studio', x), { recursive: true, force: true }); fs.rmSync(path.join(S, 'studio', 'task-holds.json'), { force: true }); fs.writeFileSync(evFile, ''); };
  let m = 0;
  const world = ({ files, lanes, cfg = {} }) => {
    reset();
    m += 1;
    const R = path.join(T, `repo-${m}`); const GW = path.join(T, `gate-${m}`); const ctl = path.join(T, `ctl-${m}`);
    fs.mkdirSync(R, { recursive: true });
    g(R, 'init', '-q', '-b', 'port/main');
    for (const [f, t] of Object.entries(files)) write(R, f, t);
    g(R, 'add', '-A'); g(R, 'commit', '-qm', 'start'); g(R, 'checkout', '-q', '-b', 'dev'); g(R, 'worktree', 'add', '-q', '--detach', GW, 'port/main');
    const heads = {};
    const tasks = Object.keys(lanes);
    for (const [t, fs0] of Object.entries(lanes)) { const br = `feat/${t.toLowerCase()}`; g(R, 'checkout', '-q', '-B', br, 'port/main'); for (const [f, x] of Object.entries(fs0)) write(R, f, x); g(R, 'add', '-A'); g(R, 'commit', '-qm', br); heads[t] = g(R, 'rev-parse', br).stdout.trim(); g(R, 'checkout', '-q', 'dev'); }
    setEngines({ unity: { land: `node "${fwd(stub)}" "${fwd(GW)}" "${fwd(ctl)}" {branches}`, target: 'port/main', cwd: fwd(R), gateWorktree: fwd(GW), timeoutMin: 5, rules: false, batchMax: 12, landProbe: true, board: false, ...cfg } });
    fs.mkdirSync(path.join(S, '.studio', 'train'), { recursive: true });
    fs.writeFileSync(path.join(S, '.studio', 'train', 'unity-queue.json'), JSON.stringify(tasks.map((task, i) => ({ task, agent: `porter-${i}`, branch: `feat/${task.toLowerCase()}`, head: heads[task], at: new Date(Date.now() + i).toISOString() }))));
    return { R, GW, ctl, heads };
  };
  const holds = () => readJ('studio/task-holds.json')?.tasks || {};
  const queue = () => readJ('.studio/train/unity-queue.json') || [];
  const qe = (t) => queue().find((e) => e.task === t) || null;
  const targetFiles = (R) => g(R, 'ls-tree', '-r', '--name-only', 'port/main').stdout.split('\n').map((x) => x.trim()).filter(Boolean);
  const said = (a) => ({ id: a.id, landed: a.landed, dropped: a.dropped, held: a.held, handed: a.handed, raw: a._raw, logs: (a.logs || []).filter((l) => /storm|own test|alone|held|ownership|handed|red in/i.test(l)).slice(-10).map((l) => l.slice(0, 260)) });

  // Fallout: lane A breaks a shared file; B..E each bring 5 tests that touch it, the target 5 more: 25 failing tests.
  const red = (c) => `class ${c} {} // red-if: shared.txt\n`;
  const fallout = (cfg = {}) => {
    const files = { 'base.txt': 'base\n' };
    for (let i = 1; i <= 5; i += 1) files[`tests/Core${i}.cs`] = red(`Core${i}`);
    const lanes = { 'T-001': { 'shared.txt': 'broken bounds\n' } };
    for (const [t, L] of [['T-002', 'B'], ['T-003', 'C'], ['T-004', 'D'], ['T-005', 'E']]) { lanes[t] = {}; for (let i = 1; i <= 5; i += 1) lanes[t][`tests/Lane${L}${i}.cs`] = red(`Lane${L}${i}`); }
    return world({ files, lanes, cfg });
  };
  const OWNED = ['T-002', 'T-003', 'T-004', 'T-005'];
  const ownHolds = () => Object.entries(holds()).filter(([, h]) => h?.trainHold?.ownRed && !h.trainHold.ownRed.decided).map(([t]) => t).sort();
  const aloneOf = () => queue().filter((e) => e.alone).map((e) => e.task).sort();
  try {
    {
      const w = fallout();
      const a = await runTrain('t4', ON);
      const runs = runsOf(w.ctl);
      const redEv = evs(/^task\.train\.unity\.red$/);
      const landedRuns = runs.filter((r) => r.code === 0 && !r.probe && !r.named);
      const tf = targetFiles(w.R);
      await guard('3.40 (s2-t4) on: a red run with 25 failing tests (more than storm.holdsOver 20) places no own-test hold and no land-alone mark; its red event says ownership is not judged, and the blame search starts (further land runs with fewer lanes) (fails before: B..E were held and marked to land alone)', () => [
        !ownHolds().length && !aloneOf().length && redEv.length >= 1 && /25 failing tests, more than 20: ownership is not judged/.test(redEv[0].msg) && runs.length >= 2 && runs.slice(1).some((r) => r.srcs.length < 5) && !(a.handed || []).some((h) => h.cause === 'own-tests')
          && (a.logs || []).filter((l) => /storm rule is off/.test(l)).length === 1, J({ a: said(a), holds: holds(), q: queue(), red: redEv.map((e) => e.msg.slice(0, 300)), runs: runs.map((r) => ({ srcs: r.srcs, code: r.code, named: Boolean(r.named), n: (r.fails || []).length })) })]);
      await guard('3.40 (s2-i3) on, skipping the own-test holds never lets the red batch land: T-001 (the one that broke the shared file) is never landed and goes back (handed back or dropped), the target never holds shared.txt, and every run that moved the target had no failing test (fails before: no search, B..E held)', () => [
        !(a.landed || []).includes('T-001') && !tf.includes('shared.txt') && ((a.handed || []).some((h) => h.task === 'T-001') || (a.dropped || []).includes('T-001')) && landedRuns.every((r) => !(r.fails || []).length && !r.srcs.includes('feat/t-001'))
          && !ownHolds().length && OWNED.every((t) => (a.landed || []).includes(t)), J({ a: said(a), tf, runs: runs.map((r) => ({ srcs: r.srcs, code: r.code, n: (r.fails || []).length })) })]);
    }
    {
      // Small red: B brings 3 tests and the file that breaks them; A and C are innocent.
      const w = world({ files: { 'base.txt': 'base\n' }, lanes: { 'T-011': { 'a.txt': 'a\n' }, 'T-012': { 'b-break.txt': 'x\n', 'tests/Own1.cs': 'class Own1 {} // red-if: b-break.txt\n', 'tests/Own2.cs': 'class Own2 {} // red-if: b-break.txt\n', 'tests/Own3.cs': 'class Own3 {} // red-if: b-break.txt\n' }, 'T-013': { 'c.txt': 'c\n' } } });
      const a = await runTrain('t5', ON);
      await guard('3.40 (s2-t5) on: a red run with 3 failing tests owned by one lane holds that lane as today (own-test hold, land-alone mark, handed back with cause own-tests); the others land; the mark records that the train set it (aloneBy "train") (fails before: no aloneBy)', () => [
        ownHolds().join() === 'T-012' && qe('T-012')?.alone === true && qe('T-012')?.aloneBy === 'train' && (a.handed || []).some((h) => h.task === 'T-012' && h.cause === 'own-tests') && ['T-011', 'T-013'].every((t) => (a.landed || []).includes(t)), J({ a: said(a), holds: holds(), q: queue() })]);
      void w;
      // t6: `train unalone` on that mark.
      const cli = (args, env) => spawnSync(process.execPath, [path.join(S, 'harness', 'task.mjs'), 'train', 'unalone', ...args], { windowsHide: true, cwd: S, env: envOf(env), encoding: 'utf8', timeout: 60000 });
      const agent = cli(['T-012', '--by', 'Pat', '--why', 'fallout of another lane'], { ...ON, CLAUDECODE: '1' });
      const keptAgent = qe('T-012')?.alone === true;
      const asWorker = cli(['T-012', '--by', 'Pat', '--why', 'fallout of another lane'], { ...ON, STUDIO_ROLE: 'builder', STUDIO_LOCK_OWNER: 'builder-a' });
      const keptWorker = qe('T-012')?.alone === true;
      const person = cli(['T-012', '--by', 'Pat', '--why', 'fallout of another lane', '--engine', 'unity'], ON);
      const dec = readT(path.join(S, '.studio', 'decisions.jsonl')).trim().split('\n').filter(Boolean).map((l) => { try { return JSON.parse(l); } catch { return {}; } });
      const afterPerson = { alone: qe('T-012')?.alone, aloneBy: qe('T-012')?.aloneBy, hold: Boolean(holds()['T-012']?.trainHold) };
      // A person's own mark (--alone at the queue door: no aloneBy) is refused.
      const q = queue(); q.push({ task: 'T-099', agent: 'porter-9', branch: 'feat/t-011', head: w.heads['T-011'], at: new Date().toISOString(), alone: true }); fs.writeFileSync(path.join(S, '.studio', 'train', 'unity-queue.json'), JSON.stringify(q));
      const mine = cli(['T-099', '--by', 'Pat', '--why', 'try'], ON);
      await guard('3.40 (s2-t6) on: `train unalone` takes back the train\'s mark (exit 0; the lane no longer lands alone; its hold is untouched; one "train unalone" decision logged); refused for an agent shell and a worker (mark kept); refuses a person-set mark (no aloneBy) (fails before: no such subcommand)', () => [
        agent.status !== 0 && keptAgent && asWorker.status !== 0 && keptWorker && person.status === 0 && !afterPerson.alone && !afterPerson.aloneBy && afterPerson.hold
          && dec.filter((d) => d.action === 'train unalone' && d.subject === 'T-012' && d.by === 'Pat').length === 1 && dec.length === 1
          && mine.status !== 0 && qe('T-099')?.alone === true && /not set by the train/.test(mine.stderr), J({ agent: String(agent.stderr).slice(-300), worker: String(asWorker.stderr).slice(-300), person: [person.status, String(person.stdout).slice(-300), String(person.stderr).slice(-300)], afterPerson, dec, mine: [mine.status, String(mine.stderr).slice(-300)] })]);
      const offCli = cli(['T-099', '--by', 'Pat', '--why', 'try'], OFF);
      await guard('3.40 (s2-off) STUDIO_STORM_GUARD off: `train unalone` is not a train subcommand (exit 2, as today) and changes nothing', () => [
        offCli.status === 2 && /"unalone" is not a train subcommand/.test(offCli.stderr) && qe('T-099')?.alone === true, J([offCli.status, String(offCli.stderr).slice(0, 300)])]);
    }
    {
      const w = fallout();
      const a = await runTrain('off4', OFF);
      await guard('3.40 (s2-off) STUDIO_STORM_GUARD off, t4\'s train: the four lanes owning failing tests are held and marked to land alone, as today, and no mark records aloneBy', () => [
        ownHolds().join() === OWNED.join() && aloneOf().join() === OWNED.join() && !queue().some((e) => 'aloneBy' in e), J({ a: said(a), holds: Object.keys(holds()), q: queue() })]);
      void w;
    }
    {
      // i1: one lane breaks 12 tests; the stub writes its play log slowly and lingers 15 s before its end.
      const files = { 'base.txt': 'base\n' };
      for (let i = 1; i <= 12; i += 1) files[`tests/Core${i}.cs`] = red(`Core${i}`);
      for (let i = 1; i <= 8; i += 1) files[`tests/Fine${i}.cs`] = `class Fine${i} {}\n`;
      const w = world({ files, lanes: { 'T-021': { 'shared.txt': 'broken\n' } }, cfg: { play: { watch: { log: `${fwd(T)}/ctl-${m + 1}-play-*.log`, test: '^Running (\\S+)$', fail: '^Failed : (\\S+)$', pass: '^Passed : (\\S+)$', everySec: 0.2 }, storm: { fails: 10, withinMin: 1 } } } });
      fs.writeFileSync(`${w.ctl}-linger`, '1');
      const tip0 = g(w.R, 'rev-parse', 'port/main').stdout.trim();
      const a = await runTrain('i1', ON);
      const land = evs(/^engine\.land$/);
      const storm = land.filter((e) => e.meta?.storm);
      const green = readJ('.studio/train/unity-green.json') || [];
      await guard('3.40 (s2-i1) on: a run ended early by the storm rule lands nothing and is never recorded green or "not-run": the target did not move, T-021 is not landed, every engine.land event is red (none pass or not-run), every engine.land event of a run with the lane is red (none pass or not-run), the green record holds only probes of the target alone, and only those probes exited 0 (fails before: no run was ended early)', () => [
        storm.length >= 1 && storm.every((e) => e.meta.status === 'red' && e.status === 'blocked' && !e.meta.probe) && land.filter((e) => !e.meta?.probe).every((e) => e.meta?.status === 'red') && g(w.R, 'rev-parse', 'port/main').stdout.trim() === tip0
          && !(a.landed || []).length && green.every((x) => /^probe:/.test(x.kind)) && runsOf(w.ctl).filter((r) => r.code === 0 && !r.probe).length === 0, J({ a: said(a), land: land.map((e) => ({ s: e.meta?.status, probe: e.meta?.probe, msg: e.msg.slice(0, 200) })), green: green.map((x) => x.kind.slice(0, 40)) })]);
    }
  } catch (e) { report?.('3.40 (s2-B) part B crashed', false, String(e?.stack || e).slice(0, 1500)); }

  try { fs.rmSync(S, { recursive: true, force: true, maxRetries: 8, retryDelay: 500 }); } catch { /* the sweep */ }
  try { fs.rmSync(T, { recursive: true, force: true, maxRetries: 8, retryDelay: 500 }); } catch { /* the sweep */ }
}
