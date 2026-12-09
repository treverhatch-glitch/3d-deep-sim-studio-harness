/**
 * qa/selftest-341a.mjs — 3.41 (a) STUDIO_EARLY_RED, on by default since 3.5.0: a complete batch land run reports its first failed
 * test at once (engine.land.first_red, to the owning lane's agent) and, once per train, ends there through the storm
 * guard's own rule (harness/land-watch.mjs). An early-stopped run is never a complete run: nothing lands by name on it.
 * Part A: a land command that writes one finished test per 100 ms to its play log ("[studio-test] FAIL|PASS <name>", the
 * documented listener's lines) and stops by itself after 3 s; runUnityGate is called as the train calls it (landMeta).
 * Part B: a stand-in train studio (as qa/selftest-340s2.mjs): a "test" is tests/<Class>.cs; "red-if: <file>" fails while
 * the file is in the tree, "red-once-if: <file>" only the first time it runs with it. The stub writes its play log as it goes.
 */
import fs from 'node:fs';
import path from 'node:path';
import { spawn, spawnSync } from 'node:child_process';
import { eventsOf as eventsFileOf, fileUrlOf, fwd, gEnvOf, gitUserCrlfOf, guardCap3000Of, pinnedMachine, readRunsJsonl as runsOf, writeIn as write } from './kit.mjs';

export async function selftest341A({ dir, report, tmpRoot }) {
  const ident = { GIT_AUTHOR_NAME: 't', GIT_AUTHOR_EMAIL: 't@example.invalid', GIT_COMMITTER_NAME: 't', GIT_COMMITTER_EMAIL: 't@example.invalid' };
  const g = gitUserCrlfOf(gEnvOf(ident));
  const guard = guardCap3000Of(report);
  const J = (x) => JSON.stringify(x).slice(0, 2800);
  const T = path.join(tmpRoot, `s341a-${process.pid}`);
  fs.mkdirSync(T, { recursive: true });
  const clean = {};
  for (const k of Object.keys(process.env)) if (/^(CLAUDE|CODEX|CURSOR|AIDER|GEMINI|STUDIO_|AGENT_|AI_AGENT|ANTHROPIC|OPENAI)/i.test(k)) clean[k] = '';
  if (process.platform === 'win32') for (const k of Object.keys(process.env)) if (/^(SystemRoot|windir|SystemDrive|ComSpec|PATHEXT|PATH|TEMP|TMP|USERPROFILE|APPDATA|LOCALAPPDATA|ProgramData|ALLUSERSPROFILE|PUBLIC|ProgramFiles|ProgramFiles\(x86\)|ProgramW6432|CommonProgramFiles|CommonProgramW6432|PSModulePath|PROCESSOR_ARCHITECTURE|NUMBER_OF_PROCESSORS|OS|COMPUTERNAME|HOMEDRIVE|HOMEPATH|USERNAME)$/i.test(k)) clean[k] = process.env[k];
  const base = {
    ...clean, ...ident, ...pinnedMachine(), STUDIO_REFILL_WAKE: 'off', STUDIO_TASK_BUDGET: 'off', STUDIO_GATE_SLOTS: '0', STUDIO_WATCHDOG: 'off', STUDIO_VERIFY_DETACH: 'off', STUDIO_HOOKS_CHECK: 'off',
    STUDIO_MACHINE_SCAN: 'off', STUDIO_RAM_FLOOR_GB: '0', STUDIO_UNITY_MIN_FREE_GB: '0', STUDIO_HEAVY_POLL_MS: '100', STUDIO_HEAVY_WAIT_MIN: '1', STUDIO_HEAVY_PROGRAMS: 'off', STUDIO_CPU_PROBE: 'off',
    STUDIO_HEAVY_SLOTS: '1', STUDIO_ENGINE_SLOTS: '1', STUDIO_UNITY_TRAIN_RETRIES: '0', STUDIO_UNITY_TRAIN_RETRY_MIN: '0', STUDIO_VISUAL_GATE: 'off', STUDIO_REACHABILITY: 'off', STUDIO_HEAVY_OOM_RETRY: 'off',
    STUDIO_ENGINE_KILLED_RETRY_SEC: '0', STUDIO_UNITY_EDITMODE_PLAN: 'off', STUDIO_ENGINE_FULL_LAND_HOURS: 'off', STUDIO_DISK_MIN_FREE_GB: '0',
    STUDIO_OWNER_KEY: path.join(tmpRoot, `no-owner-key-341a-${process.pid}.pem`), CI: '', GITHUB_ACTIONS: '', NODE_OPTIONS: '', npm_lifecycle_event: '',
  };
  const S = path.join(tmpRoot, `341a-studio-${process.pid}`);
  fs.cpSync(dir, S, { recursive: true, filter: (src) => !/[\\/](\.git|\.lanes|node_modules)$/.test(src) });
  for (const x of ['.studio', 'studio/beta.json', 'studio/task-holds.json', 'studio/engine', 'studio/game.json', 'studio/mode.json']) fs.rmSync(path.join(S, x), { recursive: true, force: true });
  fs.mkdirSync(path.join(S, '.studio'), { recursive: true });
  const setEngines = (engines) => write(S, 'studio/game.json', `${JSON.stringify({ engines }, null, 2)}\n`);
  setEngines({});
  g(S, 'init', '-q', '-b', 'main'); g(S, 'add', '-A'); g(S, 'commit', '-qm', 'studio', '--no-verify');
  const evFile = path.join(S, '.studio', 'events-341a.jsonl');
  const envOf = (extra = {}) => ({ ...base, AGENT_EVENTS_FILE: evFile, STUDIO_MAIN_ROOT: S, ...extra });
  const ON = { STUDIO_EARLY_RED: 'on' };
  const OFF = { STUDIO_EARLY_RED: 'off' };
  const allEv = () => eventsFileOf(evFile)();
  const evs = (re) => allEv().filter((e) => re.test(e.type));
  const u = fileUrlOf(S);
  const lastJson = (txt) => { const l = String(txt || '').split('\n').filter((x) => x.startsWith('{')).pop(); try { return JSON.parse(l); } catch { return { _raw: String(txt).slice(-2000) }; } };
  const readJ = (rel) => { try { return JSON.parse(fs.readFileSync(path.join(S, rel), 'utf8')); } catch { return null; } };
  const readT = (f) => { try { return fs.readFileSync(f, 'utf8'); } catch { return ''; } };
  // The documented watch (docs/NATIVE-ENGINE.md): the listener's own lines, one per finished test.
  const FAIL = '^\\[studio-test\\] FAIL (.+)$';
  const PASS = '^\\[studio-test\\] PASS (.+)$';

  // ================= Part A: one land run, as the train calls it =================
  const stubA = path.join(T, 'play-stub.mjs');
  fs.writeFileSync(stubA, `import fs from 'node:fs';
const [mode, log, cls] = process.argv.slice(2);
fs.mkdirSync('logs', { recursive: true });
fs.writeFileSync('lines-env.txt', process.env.STUDIO_TEST_LINES || '');
const put = (l) => fs.appendFileSync(log, l + '\\n');
const failed = [];
let i = 0;
const name = (k) => k === 3 ? 'Game.Tests.' + (cls || 'Core') + '.Run' : 'Game.Tests.S.T' + k;
const end = () => { for (const f of failed) console.log('Failed : ' + f); process.exit(failed.length ? 1 : 0); };
setInterval(() => {
  i += 1;
  const t = name(i);
  const red = mode === 'third' ? i === 3 || i === 20 : mode === 'flaky' ? i === 3 : false;
  if (mode === 'retried' && i === 3) { put('[studio-test] ' + t + ' failed on attempt 1, retrying'); put('Failed : ' + t); put('[studio-test] FAIL-RETRY ' + t); put('[studio-test] PASS ' + t); }
  else if (mode === 'repeated' && i === 3) { put('[studio-test] FAIL ' + t); put('[studio-test] PASS ' + t); }
  else { put('[studio-test] ' + (red ? 'FAIL ' : 'PASS ') + t); if (red) failed.push(t); }
  if (i >= 30) end();
}, 100);
`);
  // The owners' repo: lane A declares OwnA and Both, lane B declares OwnB and Both; Core is the target's own.
  const R = path.join(T, 'owners');
  fs.mkdirSync(R, { recursive: true });
  g(R, 'init', '-q', '-b', 'port/main'); write(R, 'tests/Core.cs', 'class Core {}\n'); g(R, 'add', '-A'); g(R, 'commit', '-qm', 'start');
  const tipR = g(R, 'rev-parse', 'HEAD').stdout.trim();
  const headOfLane = (br, files) => { g(R, 'checkout', '-q', '-B', br, 'port/main'); for (const [f, t] of Object.entries(files)) write(R, f, t); g(R, 'add', '-A'); g(R, 'commit', '-qm', br); const h = g(R, 'rev-parse', 'HEAD').stdout.trim(); g(R, 'checkout', '-q', 'port/main'); return h; };
  const LANES = [
    { task: 'T-101', agent: 'porter-a', head: headOfLane('feat/a', { 'tests/OwnA.cs': 'class OwnA {}\n', 'tests/BothA.cs': 'class Both {}\n' }) },
    { task: 'T-102', agent: 'porter-b', head: headOfLane('feat/b', { 'tests/OwnB.cs': 'class OwnB {}\n', 'tests/BothB.cs': 'class Both {}\n' }) },
  ];
  const W = { log: 'logs/play-*.log', fail: FAIL, pass: PASS, everySec: 0.2 };
  const META0 = { train: 'TR-1', round: 1, mode: 'batch', tests: 'all' };
  const META = { ...META0, lanes: LANES, repo: fwd(R), tip: tipR, stop: true };
  let n = 0;
  const landA = (mode, { env = ON, meta = META, watch = W, play = {}, cls = 'Core', durations = null, cfg = {} } = {}) => {
    const cwd = path.join(T, `run-${++n}`);
    fs.mkdirSync(cwd, { recursive: true });
    const log = path.join(cwd, 'logs', `play-${n}.log`);
    setEngines({ unity: { land: `node "${fwd(stubA)}" ${mode} logs/play-${n}.log ${cls}`, cwd: fwd(cwd), timeoutMin: 5, rules: false, ...cfg, play: { ...(watch ? { watch } : {}), ...play } } });
    fs.writeFileSync(evFile, '');
    fs.rmSync(path.join(S, '.studio', 'engine', 'durations.json'), { force: true });
    if (durations) write(S, '.studio/engine/durations.json', JSON.stringify({ unity: durations }));
    const probe = path.join(S, '.probe-341a-gate.mjs');
    fs.writeFileSync(probe, `import { runUnityGate } from ${u('harness/unity-gate.mjs')};
const logs = [];
const r = await runUnityGate({ engine: 'unity', landMeta: ${JSON.stringify(meta)}, log: (m) => logs.push(String(m)) });
console.log(JSON.stringify({ ...r, logs }));`);
    const r = spawnSync(process.execPath, [probe], { windowsHide: true, cwd: S, env: envOf(env), encoding: 'utf8', timeout: 240000 });
    const j = lastJson(r.stdout);
    const text = readT(log);
    return { ...j, linesEnv: readT(path.join(cwd, 'lines-env.txt')).split(path.sep).join('/'), ranToEnd: /Game\.Tests\.S\.T30\b/.test(text), sawT20: /Game\.Tests\.S\.T20\b/.test(text), all: allEv(), land: evs(/^engine\.land$/), first: evs(/^engine\.land\.first_red$/), durations: readJ('.studio/engine/durations.json') };
  };
  const briefA = (r) => ({ status: r.status, why: r.why, failures: r.failures, early: r.early, storm: r.storm, hung: r.hung, ranToEnd: r.ranToEnd, land: r.land.map((e) => ({ ts: e.ts, status: e.status, msg: e.msg.slice(0, 200), early: e.meta?.early })), first: r.first.map((e) => ({ ts: e.ts, to: e.to, task: e.task, meta: e.meta })), logs: (r.logs || []).filter((l) => /early|first|storm/i.test(l)), raw: r._raw });
  const T3 = (c = 'Core') => `Game.Tests.${c}.Run`;
  const firstOk = (r, test, stops) => r.first.length === 1 && r.land.length === 1 && r.first[0].ts <= r.land[0].ts && r.first[0].meta?.test === test && r.first[0].meta?.stops === stops && r.first[0].meta?.train === 'TR-1' && r.first[0].meta?.round === 1 && Number.isFinite(r.first[0].meta?.minute) && JSON.stringify(r.first[0].meta?.lanes) === JSON.stringify(['T-101', 'T-102']);

  try {
    // ---- a2 STOP ----
    const a2 = landA('third');
    const lw = fs.readFileSync(path.join(dir, 'harness', 'land-watch.mjs'), 'utf8');
    const oneRule = (lw.match(/\bendsRun\(/g) || []).length;
    await guard('3.41 (a2) STUDIO_EARLY_RED on: a batch run whose third test fails is ended there: the stand-in\'s later tests never ran, RED on that one test, `early` { test, minute, fails } on the result and on engine.land, never "not-run" or storm; the storm rule and the early stop go through one function (land-watch.mjs endsRun, one call per rule; no other count of failures) (fails before: the run went on to its end and failed T20 too)', () => [
      a2.status === 'red' && !a2.ranToEnd && !a2.sawT20 && JSON.stringify(a2.failures) === JSON.stringify([T3()]) && a2.early?.test === T3() && a2.early?.fails === 1 && Number.isFinite(a2.early?.minute) && !a2.storm && !a2.infra
        && /ended at the first failure/.test(a2.why || '') && a2.land.length === 1 && a2.land[0].meta?.status === 'red' && a2.land[0].meta?.early?.test === T3() && /ended at the first failure/.test(a2.land[0].msg)
        && oneRule === 2 && !/>=\s*w\.(storm|early)/.test(lw) && /const endsRun = /.test(lw), J({ ...briefA(a2), oneRule })]);

    // ---- a1 REPORT ----
    const own = landA('third', { cls: 'OwnA' });
    const two = landA('third', { cls: 'Both' });
    const none = a2;
    const goes = landA('third', { meta: { ...META, stop: false } });
    await guard('3.41 (a1) on: engine.land.first_red is emitted before the run\'s engine.land, names the test, train, round, minute and the run\'s lanes; to the owning lane\'s agent (task set) when one lane owns the failing class; to the producer naming every lane with two owners or none; once per run, also when the run is not stopped (stops false, the run goes on) (fails before: no such event)', () => [
      firstOk(own, T3('OwnA'), true) && own.first[0].to === 'porter-a' && own.first[0].task === 'T-101'
        && firstOk(two, T3('Both'), true) && two.first[0].to === 'producer' && !two.first[0].task && /T-101/.test(two.first[0].msg) && /T-102/.test(two.first[0].msg)
        && firstOk(none, T3(), true) && none.first[0].to === 'producer' && /T-101/.test(none.first[0].msg) && /T-102/.test(none.first[0].msg)
        && firstOk(goes, T3(), false) && goes.ranToEnd && goes.status === 'red' && !goes.early && (goes.failures || []).length === 2, J({ own: briefA(own), two: briefA(two), none: briefA(none).first, goes: briefA(goes) })]);

    // ---- a4 NOT FOR ----
    const fl = landA('flaky', { cfg: { flakyTests: [T3()] }, meta: { ...META, skip: [T3()] } });
    const byName = landA('third', { env: { ...ON, STUDIO_LAND_PROBE: '1', STUDIO_LAND_RETRY: '1', STUDIO_LAND_RETRY_TESTS: T3() }, meta: { ...META, mode: 'by-name' } });
    const alone = landA('third', { env: { ...ON, STUDIO_LAND_PROBE: '1' }, meta: { ...META, mode: 'target', lanes: [] } });
    const full = landA('third', { env: { ...ON, STUDIO_LAND_PROBE: '1', STUDIO_LAND_FULL: '1' }, meta: { ...META, mode: 'full', lanes: [] } });
    const probe = landA('third', { env: { ...ON, STUDIO_LAND_PROBE: '1' } });
    const offEngine = landA('third', { play: { early: false } });
    const whole = (r, k) => r.ranToEnd && !r.early && !('early' in r) && r.land.every((e) => !('early' in (e.meta || {}))) && (r.failures || []).length === k;
    await guard('3.41 (a4) on: a listed flaky test\'s failure, a by-name step, the target alone, the owed full run, a probe run (STUDIO_LAND_PROBE=1) and an engine with play.early false each run to their end as today: no `early` (a by-name step, the target alone and the full run also have no first_red); the flaky run passes no test it was not given', () => [
      whole(fl, 1) && fl.status === 'red' && whole(byName, 2) && !byName.first.length && whole(alone, 2) && !alone.first.length && whole(full, 2) && !full.first.length && whole(probe, 2) && whole(offEngine, 2) && !offEngine.first.length,
      J({ fl: briefA(fl), byName: briefA(byName), alone: briefA(alone), full: briefA(full), probe: briefA(probe), offEngine: briefA(offEngine) })]);

    // ---- a5 MEASURE ----
    const rec = [7, 9, 10, 12, 30].map((m) => ({ kind: 'land', ms: m * 60000, status: 'red', at: new Date().toISOString() }));
    const m1 = landA('third', { durations: rec });
    const m0 = landA('third');
    const dig = path.join(S, '.probe-341a-digest.mjs');
    const ev5 = [...m1.all, ...m0.all];
    fs.writeFileSync(path.join(T, 'ev5.json'), JSON.stringify(ev5));
    fs.writeFileSync(dig, `import fs from 'node:fs';
import { buildDigest } from ${u('harness/digest.mjs')};
import { earlyDigestLine } from ${u('harness/land-watch.mjs')};
const events = JSON.parse(fs.readFileSync(${JSON.stringify(path.join(T, 'ev5.json'))}, 'utf8'));
const d = await buildDigest({ root: process.cwd(), events, env: process.env });
console.log(JSON.stringify({ line: earlyDigestLine(events), text: d.text }));`);
    const dOn = lastJson(spawnSync(process.execPath, [dig], { windowsHide: true, cwd: S, env: envOf(ON), encoding: 'utf8', timeout: 120000 }).stdout);
    const dOff = lastJson(spawnSync(process.execPath, [dig], { windowsHide: true, cwd: S, env: envOf(OFF), encoding: 'utf8', timeout: 120000 }).stdout);
    const saved = m1.early?.savedMin;
    await guard('3.41 (a5) on: early.savedMin is the median recorded land run (10 min) minus the minutes the stopped run ran (on the result and engine.land); null with no run on record; the stopped run adds no length to the record; the digest has one "Early red" line (2 runs, the minutes saved) only with the switch on', () => [
      typeof saved === 'number' && saved > 9 && saved <= 10 && m1.land[0]?.meta?.early?.savedMin === saved && m0.early && m0.early.savedMin === null && (m1.durations?.unity || []).length === 5 && !m0.durations
        && /^Early red: 2 land runs? ended at the first failure in 24 h/.test(dOn.line || '') && (dOn.text || '').split('\n').filter((l) => /^Early red:/.test(l)).length === 1 && !/Early red/.test(dOff.text || ''), J({ m1: m1.early, m0: m0.early, d1: m1.durations, dOn: [dOn.line, String(dOn.text || dOn._raw).slice(-600)], dOff: String(dOff.text || dOff._raw).slice(-300) })]);

    // ---- a6 NO WATCH ----
    const nw = landA('third', { watch: null });
    const nf = landA('third', { watch: { log: 'logs/play-*.log', test: '^\\[studio-test\\] (?:PASS|FAIL) (.+)$', everySec: 0.2 } });
    const k = n + 1;
    const fixed = landA('third', { watch: { ...W, log: `logs/play-${k}.log` } });
    await guard('3.41 (a6b) on, a watch log that is one file: the land command is told STUDIO_TEST_LINES (that file, for the template\'s listener) and the run ends at its first failure; a glob log (a2) tells it nothing', () => [
      fixed.linesEnv.endsWith(`/run-${k}/logs/play-${k}.log`) && fixed.early?.test === T3() && a2.linesEnv === '', J({ fixed: briefA(fixed), env: fixed.linesEnv })]);
    await guard('3.41 (a6) on, no play.watch or a watch with no "fail" regex: the run goes on to its end as today (no early, no first_red) and the run says once that the early stop is off', () => [
      whole(nw, 2) && !nw.first.length && (nw.logs || []).filter((l) => /STUDIO_EARLY_RED is on, but .*the early stop is off/.test(l)).length === 1
        && whole(nf, 2) && !nf.first.length && (nf.logs || []).filter((l) => /STUDIO_EARLY_RED is on, but .*has no valid "fail" regex.*the early stop is off/.test(l)).length === 1, J({ nw: briefA(nw), nf: briefA(nf) })]);

    // ---- a-i2 a repeated test ----
    const rp = landA('repeated');
    const rt = landA('retried');
    const docs = readT(path.join(dir, 'docs', 'NATIVE-ENGINE.md'));
    const reF = new RegExp(FAIL);
    const retryLines = ['[studio-test] Game.Tests.S.T3 failed on attempt 1, retrying', '[studio-test] FAIL-RETRY Game.Tests.S.T3', 'Failed : Game.Tests.S.T3', '[studio-test] FAILED Game.Tests.S.T3', ' [studio-test] FAIL Game.Tests.S.T3'];
    await guard('3.41 (a-i2) on: a FAIL line followed by a PASS line for the same test in one look stops nothing and reports nothing (the run passes at its end); the documented "fail" pattern is in docs/NATIVE-ENGINE.md, which says a FAIL line means the test finished failed, and it matches none of the "a retry failed" lines', () => [
      rp.status === 'pass' && rp.ranToEnd && !rp.early && !rp.first.length && rt.status === 'pass' && rt.ranToEnd && !rt.early && !rt.first.length
        && docs.includes('"fail": "^\\\\[studio-test\\\\] FAIL (.+)$"') && /FAIL line means the test finished failed/.test(docs) && retryLines.every((l) => !reF.test(l)) && reF.test('[studio-test] FAIL Game.Tests.S.T3'), J({ rp: briefA(rp), rt: briefA(rt) })]);

    // ---- a-off ----
    const offNew = landA('third', { env: OFF });
    const offOld = landA('third', { env: OFF, meta: META0 });
    const shape = (r) => ({ status: r.status, why: r.why, failures: r.failures, keys: Object.keys(r).filter((k) => !['ms', 'at', 'waitMs', 'measured', 'logs', 'all', 'land', 'first', 'durations', 'ranToEnd', 'sawT20', 'linesEnv'].includes(k)).sort(), types: r.all.map((e) => e.type), meta: Object.keys(r.land[0]?.meta || {}).sort(), msg: r.land[0]?.msg, logs: (r.logs || []).map((l) => l.replace(/run-\d+/g, 'run-N')), dur: (r.durations?.unity || []).length });
    await guard('3.41 (a-off) STUDIO_EARLY_RED off, a2\'s run with the new landMeta fields: the run goes on to its end, red on both failures; the same events, engine.land fields, message, result fields, log lines and recorded length as a call without those fields (today\'s call); no first_red, no `early`', () => [
      offNew.ranToEnd && offNew.linesEnv === '' && offNew.status === 'red' && (offNew.failures || []).length === 2 && !offNew.first.length && !('early' in offNew) && J(shape(offNew)) === J(shape(offOld)), J({ n: shape(offNew), o: shape(offOld) })]);
  } catch (e) { report?.('3.41 (a-A) part A crashed', false, String(e?.stack || e).slice(0, 1500)); }

  // ================= Part B: the train =================
  const stub = path.join(T, 'land-stub.mjs');
  fs.writeFileSync(stub, `import fs from 'node:fs'; import { spawnSync } from 'node:child_process';
const [gw, ctl, ...srcs] = process.argv.slice(2);
const E = process.env;
const git = (...a) => spawnSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@example.invalid', ...a], { cwd: gw, encoding: 'utf8', windowsHide: true });
const target = 'port/main';
git('checkout', '-q', '--detach', target);
const before = git('rev-parse', 'HEAD').stdout.trim();
const named = E.STUDIO_LAND_RETRY_TESTS ? E.STUDIO_LAND_RETRY_TESTS.split(';') : null;
const probe = E.STUDIO_LAND_PROBE === '1';
const done = (code, extra = {}) => { fs.appendFileSync(ctl + '-runs.jsonl', JSON.stringify({ srcs, probe, named, target: before, code, ...extra }) + '\\n'); process.exit(code); };
for (const s of srcs) if (git('merge', '-q', '--no-ff', '-m', 'land ' + s, 'refs/heads/' + s).status !== 0) { git('merge', '--abort'); git('checkout', '-q', '--detach', before); done(2); }
if (probe) console.log('[land-probe] honoured');
const tree = git('rev-parse', 'HEAD^{tree}').stdout.trim();
const files = git('ls-tree', '-r', '--name-only', 'HEAD').stdout.split('\\n').map((x) => x.trim()).filter(Boolean);
const once = (n) => { const f = ctl + '-once-' + n; if (fs.existsSync(f)) return false; fs.writeFileSync(f, '1'); return true; };
const all = files.filter((f) => /^tests\\/[A-Za-z_]\\w*\\.cs$/.test(f)).map((f) => { const t = git('show', 'HEAD:' + f).stdout; const name = 'Game.Tests.' + /class\\s+(\\w+)/.exec(t)[1] + '.Run'; const r = /red-if:\\s*(\\S+)/.exec(t); const o = /red-once-if:\\s*(\\S+)/.exec(t); return { name, r: r && files.includes(r[1]), o: o && files.includes(o[1]) }; }).filter((t) => !named || named.includes(t.name));
const log = ctl + '-play-' + Date.now() + '.log';
const nap = (ms) => Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
fs.appendFileSync(ctl + '-started.jsonl', JSON.stringify({ srcs, named, probe, tree }) + '\\n');
const fails = [];
for (const t of all) { const red = t.r || (t.o && once(t.name)); if (red) fails.push(t.name); fs.appendFileSync(log, '[studio-test] ' + (red ? 'FAIL ' : 'PASS ') + t.name + '\\n'); nap(150); }
if (E.STUDIO_LAND_RESULT) fs.writeFileSync(E.STUDIO_LAND_RESULT, JSON.stringify({ stages: [{ name: 'play', status: fails.length ? 'fail' : 'pass', seconds: 1, total: all.length }] }));
for (const t of fails) console.log('Failed : ' + t + '\\n  Expected: 1  But was: 2');
if (fails.length) console.log(fails.length + ' test(s) failed');
if (!fails.length && !probe) git('branch', '-f', target, 'HEAD');
git('checkout', '-q', '--detach', before);
done(fails.length ? 1 : 0, { tree, fails, ran: all.length });
`);
  const trainCode = `import { runUnityTrain } from ${u('harness/unity-train.mjs')};
import { runUnityGate } from ${u('harness/unity-gate.mjs')};
const handed = []; const logs = []; const runs = [];
const land = async (a) => { const r = await runUnityGate(a); if (a.only !== 'compile') runs.push({ mode: a.landMeta?.mode || null, named: a.env?.STUDIO_LAND_RETRY_TESTS || null, probe: a.env?.STUDIO_LAND_PROBE === '1', status: r.status, failures: r.failures || [], early: r.early || null, why: String(r.why || '').slice(0, 200) }); return r; };
const r = await runUnityTrain({ root: process.cwd(), log: (m) => logs.push(String(m)), deps: { land, handBack: (lane, note, o) => handed.push({ task: lane.task, cause: o?.cause || null, note: String(note).slice(-400) }) } });
console.log(JSON.stringify({ id: r.id, landed: r.landed, dropped: (r.dropped || []).map((d) => d.task), held: (r.held || []).map((h) => h.task), handed, runs, logs }));`;
  const runTrain = async (name, extra = {}) => {
    const f = path.join(S, `.probe-341a-${name}.mjs`);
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
    const R2 = path.join(T, `repo-${m}`); const GW = path.join(T, `gate-${m}`); const ctl = path.join(T, `ctl-${m}`);
    fs.mkdirSync(R2, { recursive: true });
    g(R2, 'init', '-q', '-b', 'port/main');
    for (const [f, t] of Object.entries(files)) write(R2, f, t);
    g(R2, 'add', '-A'); g(R2, 'commit', '-qm', 'start'); g(R2, 'checkout', '-q', '-b', 'dev'); g(R2, 'worktree', 'add', '-q', '--detach', GW, 'port/main');
    const heads = {};
    const tasks = Object.keys(lanes);
    for (const [t, fs0] of Object.entries(lanes)) { const br = `feat/${t.toLowerCase()}`; g(R2, 'checkout', '-q', '-B', br, 'port/main'); for (const [f, x] of Object.entries(fs0)) write(R2, f, x); g(R2, 'add', '-A'); g(R2, 'commit', '-qm', br); heads[t] = g(R2, 'rev-parse', br).stdout.trim(); g(R2, 'checkout', '-q', 'dev'); }
    const watch = { log: `${fwd(T)}/ctl-${m}-play-*.log`, fail: FAIL, pass: PASS, everySec: 0.2 };
    setEngines({ unity: { land: `node "${fwd(stub)}" "${fwd(GW)}" "${fwd(ctl)}" {branches}`, target: 'port/main', cwd: fwd(R2), gateWorktree: fwd(GW), timeoutMin: 5, rules: false, batchMax: 12, landProbe: true, board: false, play: { watch }, ...cfg } });
    fs.mkdirSync(path.join(S, '.studio', 'train'), { recursive: true });
    fs.writeFileSync(path.join(S, '.studio', 'train', 'unity-queue.json'), JSON.stringify(tasks.map((task, i) => ({ task, agent: `porter-${i}`, branch: `feat/${task.toLowerCase()}`, head: heads[task], at: new Date(Date.now() + i).toISOString() }))));
    return { R: R2, GW, ctl, heads };
  };
  const targetFiles = (R2) => g(R2, 'ls-tree', '-r', '--name-only', 'port/main').stdout.split('\n').map((x) => x.trim()).filter(Boolean);
  const startedOf = (ctl) => { try { return fs.readFileSync(`${ctl}-started.jsonl`, 'utf8').trim().split('\n').filter(Boolean).map((l) => JSON.parse(l)); } catch { return []; } };
  const said = (a) => ({ id: a.id, landed: a.landed, dropped: a.dropped, held: a.held, handed: a.handed, runs: a.runs, raw: a._raw, logs: (a.logs || []).filter((l) => /early|first failure|by name|complete|red in|handed|landed/i.test(l)).slice(-14).map((l) => l.slice(0, 260)) });
  // X makes the target's first test (A1) fail once; Y breaks Z1 and Z2, which run last.
  const files = { 'base.txt': 'base\n', 'tests/A1.cs': 'class A1 {} // red-once-if: x.txt\n', 'tests/Z1.cs': 'class Z1 {} // red-if: y.txt\n', 'tests/Z2.cs': 'class Z2 {} // red-if: y.txt\n' };
  for (let i = 1; i <= 8; i += 1) files[`tests/M${i}.cs`] = `class M${i} {}\n`;
  const LN = { 'T-201': { 'x.txt': 'x\n' }, 'T-202': { 'y.txt': 'y\n' } };
  const Z = ['Game.Tests.Z1.Run', 'Game.Tests.Z2.Run'];
  const scenario = async (name, env) => {
    const w = world({ files, lanes: LN });
    const tip0 = g(w.R, 'rev-parse', 'port/main').stdout.trim();
    const a = await runTrain(name, env);
    const land = evs(/^engine\.land$/);
    const first = evs(/^engine\.land\.first_red$/);
    const red = evs(/^task\.train\.unity\.red$/);
    const started = startedOf(w.ctl);
    const runs = runsOf(w.ctl);
    const green = readJ('.studio/train/unity-green.json') || [];
    const dur = (readJ('.studio/engine/durations.json')?.unity || []).length;
    return { w, a, tip0, land, first, red, started, runs, green, dur, tf: targetFiles(w.R) };
  };
  try {
    for (const [tag, extra] of [['unset', {}], ['set', { STUDIO_RETRY_SAME_TREE: 'on' }]]) {
      const sc = await scenario(`i1-${tag}`, { ...ON, ...extra });
      const { a, land, first, red, started, runs, green, dur, tf } = sc;
      const complete = (a.runs || []).filter((r) => r.mode === 'batch' && !r.named && !r.probe);
      const earlyRuns = complete.filter((r) => r.early);
      const earlyTree = started[0]?.tree;
      if (tag === 'unset') {
        await guard('3.41 (a3) on: the train\'s first complete run is ended at its first failure (A1); the next complete run of the same train, red again, runs to its end and lists every failure it has (Z1, Z2); first_red went out for each complete run (fails before: no run was ended early)', () => [
          earlyRuns.length === 1 && complete[0]?.early?.test === 'Game.Tests.A1.Run' && complete.length >= 2 && !complete[1].early && complete[1].status === 'red' && JSON.stringify([...complete[1].failures].sort()) === JSON.stringify(Z)
            && runs.some((r) => !r.named && !r.probe && r.code === 1 && r.ran === 11 && JSON.stringify(r.fails) === JSON.stringify(Z)) && first.length >= 2 && first.every((e) => e.meta?.train === a.id)
            && land.filter((e) => e.meta?.early).length === 1, J({ a: said(a), first: first.map((e) => [e.to, e.meta?.test, e.meta?.stops]) })]);
        await guard('3.41 (a-i3) on: the early-stopped run writes no green record: no green entry for its tree, no recorded length (one per run that ran to its end), the lanes were not landed by it (the target moved only in runs that exited 0 with every test run), and the red event and hand-back words say the run was ended at the first failure and other failures may exist', () => [
          earlyTree && !green.some((x) => x.tree === earlyTree) && dur === land.filter((e) => !e.meta?.early && ['pass', 'red', 'conflict'].includes(e.meta?.status)).length
            && runs.filter((r) => r.code === 0 && !r.probe).every((r) => !r.named && r.fails.length === 0) && started.length > runs.length
            && red.some((e) => /ended at its first failure.*other failures may exist/.test(e.msg)) && (a.handed || []).filter((h) => h.task === 'T-202').every((h) => /ended at its first failure.*other failures may exist/.test(h.note)), J({ green: green.map((x) => [x.kind, x.tree === earlyTree]), dur, land: land.map((e) => [e.meta?.status, Boolean(e.meta?.early), e.meta?.mode]), runs: runs.map((r) => [r.code, r.probe, Boolean(r.named), r.fails.length]), started: started.length, red: red.map((e) => e.msg.slice(-200)), handed: a.handed })]);
      }
      await guard(`3.41 (a-i1) on, STUDIO_RETRY_SAME_TREE ${tag}: after a run ended early on A1 (made red by X), the retry of A1 that would have landed X and Y by name is a complete run instead; it finds Y's failures (Z1, Z2), so Y never lands and Z\'s file never reaches the target; X lands only through a complete green run; nothing landed by name (fails before: no run was ended early)`, () => [
        earlyRuns.length === 1 && !(a.landed || []).includes('T-202') && !tf.includes('y.txt') && (a.landed || []).includes('T-201') && tf.includes('x.txt')
          && !(a.runs || []).some((r) => r.named && !r.probe && r.status === 'pass') && runs.filter((r) => r.code === 0 && !r.probe).every((r) => !r.named)
          && (a.logs || []).some((l) => /a complete land run, not by name \(STUDIO_EARLY_RED\)/.test(l)), J({ a: said(a), tf })]);
    }
    const off = await scenario('off', OFF);
    await guard('3.41 (a-off) STUDIO_EARLY_RED off, a-i1\'s train: every complete run goes on to its end (the first lists A1, Z1, Z2); no first_red event, no `early` on any result or engine.land; Y does not land', () => [
      !off.first.length && !(off.a.runs || []).some((r) => r.early) && !off.land.some((e) => 'early' in (e.meta || {})) && (off.a.runs || [])[0]?.failures?.length === 3 && off.started.length === off.runs.length && !(off.a.landed || []).includes('T-202'), J({ a: said(off.a) })]);
  } catch (e) { report?.('3.41 (a-B) part B crashed', false, String(e?.stack || e).slice(0, 1500)); }

  try { fs.rmSync(S, { recursive: true, force: true, maxRetries: 8, retryDelay: 500 }); } catch { /* the sweep */ }
  try { fs.rmSync(T, { recursive: true, force: true, maxRetries: 8, retryDelay: 500 }); } catch { /* the sweep */ }
}
