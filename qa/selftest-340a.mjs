/**
 * qa/selftest-340a.mjs — 3.40 (a): `train decide` in a rules-stage window ends the check as in the land run; a decision
 * not taken in its window is stale and never applied later; a decision's hold shown wrong drops the "alone" mark; a run
 * that lands nothing says "probe" in its engine.land event; a by-name landing retry whose named stage ran no test is red.
 * Stand-in studio as qa/selftest-331d.mjs: a made-up repo, a land stub and a rules stub. A "test" is tests/<Class>.cs
 * declaring `class <Class>`; its name is Game.Tests.<Class>.Run, and it fails when the file its "red-if:" names is in the tree.
 */
import fs from 'node:fs';
import path from 'node:path';
import { spawn, spawnSync } from 'node:child_process';
import { eventsOf as eventsFileOf, fileUrlOf, fwd, gEnvOf, gitUserCrlfOf, guardCap3000Of, out, pinnedMachine, readRunsJsonl as runsOf, writeIn as write } from './kit.mjs';

export async function selftest340A({ dir, report, tmpRoot }) {
  const ident = { GIT_AUTHOR_NAME: 't', GIT_AUTHOR_EMAIL: 't@example.invalid', GIT_COMMITTER_NAME: 't', GIT_COMMITTER_EMAIL: 't@example.invalid' };
  const g = gitUserCrlfOf(gEnvOf(ident));
  const guard = guardCap3000Of(report);
  const T = path.join(tmpRoot, `s340a-${process.pid}`);
  fs.mkdirSync(T, { recursive: true });
  // ================= a stand-in studio =================
  const clean = {};
  for (const k of Object.keys(process.env)) if (/^(CLAUDE|CODEX|CURSOR|AIDER|GEMINI|STUDIO_|AGENT_|AI_AGENT|ANTHROPIC|OPENAI)/i.test(k)) clean[k] = '';
  if (process.platform === 'win32') for (const k of Object.keys(process.env)) if (/^(SystemRoot|windir|SystemDrive|ComSpec|PATHEXT|PATH|TEMP|TMP|USERPROFILE|APPDATA|LOCALAPPDATA|ProgramData|ALLUSERSPROFILE|PUBLIC|ProgramFiles|ProgramFiles\(x86\)|ProgramW6432|CommonProgramFiles|CommonProgramW6432|PSModulePath|PROCESSOR_ARCHITECTURE|NUMBER_OF_PROCESSORS|OS|COMPUTERNAME|HOMEDRIVE|HOMEPATH|USERNAME)$/i.test(k)) clean[k] = process.env[k];
  const base = {
    ...clean, ...ident, ...pinnedMachine(), STUDIO_REFILL_WAKE: 'off', STUDIO_TASK_BUDGET: 'off', STUDIO_GATE_SLOTS: '0', STUDIO_WATCHDOG: 'off', STUDIO_VERIFY_DETACH: 'off', STUDIO_HOOKS_CHECK: 'off',
    STUDIO_MACHINE_SCAN: 'off', STUDIO_RAM_FLOOR_GB: '0', STUDIO_UNITY_MIN_FREE_GB: '0', STUDIO_HEAVY_POLL_MS: '100', STUDIO_HEAVY_WAIT_MIN: '1', STUDIO_HEAVY_PROGRAMS: 'off', STUDIO_CPU_PROBE: 'off',
    STUDIO_HEAVY_SLOTS: '1', STUDIO_ENGINE_SLOTS: '1', STUDIO_UNITY_TRAIN_RETRIES: '0', STUDIO_UNITY_TRAIN_RETRY_MIN: '0', STUDIO_VISUAL_GATE: 'off', STUDIO_REACHABILITY: 'off',
    STUDIO_ENGINE_KILLED_RETRY_SEC: '0', STUDIO_UNITY_EDITMODE_PLAN: 'off', STUDIO_ENGINE_FULL_LAND_HOURS: 'off', STUDIO_DISK_MIN_FREE_GB: '0',
    STUDIO_OWNER_KEY: path.join(tmpRoot, `no-owner-key-340a-${process.pid}.pem`), CI: '', GITHUB_ACTIONS: '', NODE_OPTIONS: '', npm_lifecycle_event: '',
  };
  const S = path.join(tmpRoot, `340a-studio-${process.pid}`);
  fs.cpSync(dir, S, { recursive: true, filter: (src) => !/[\\/](\.git|\.lanes|node_modules)$/.test(src) });
  for (const x of ['.studio', 'studio/beta.json', 'studio/task-holds.json', 'studio/engine', 'studio/game.json', 'studio/mode.json']) fs.rmSync(path.join(S, x), { recursive: true, force: true });
  fs.mkdirSync(path.join(S, '.studio'), { recursive: true });
  const setEngines = (engines) => write(S, 'studio/game.json', `${JSON.stringify({ engines }, null, 2)}\n`);
  setEngines({});
  g(S, 'init', '-q', '-b', 'main'); g(S, 'add', '-A'); g(S, 'commit', '-qm', 'studio', '--no-verify');
  const evFile = path.join(S, '.studio', 'events-340a.jsonl');
  const envOf = (extra = {}) => ({ ...base, AGENT_EVENTS_FILE: evFile, STUDIO_MAIN_ROOT: S, ...extra });
  const evs = (re) => eventsFileOf(evFile)().filter((e) => re.test(e.type));
  const u = fileUrlOf(S);
  const J = (x) => JSON.stringify(x).slice(0, 2800);
  const lastJson = (txt) => { const l = String(txt || '').split('\n').filter((x) => x.startsWith('{')).pop(); try { return JSON.parse(l); } catch { return { _raw: String(txt).slice(-2000) }; } };
  const reset = () => { for (const x of ['train', 'engine', 'gates', 'tmp', 'locks', 'heavy']) fs.rmSync(path.join(S, '.studio', x), { recursive: true, force: true }); fs.rmSync(path.join(S, 'studio', 'task-holds.json'), { force: true }); fs.writeFileSync(evFile, ''); };
  const readJ = (rel) => { try { return JSON.parse(fs.readFileSync(path.join(S, rel), 'utf8')); } catch { return null; } };
  const cli = (...a) => spawnSync(process.execPath, [path.join(S, 'harness', 'task.mjs'), ...a], { windowsHide: true, cwd: S, env: envOf(), encoding: 'utf8', timeout: 120000 });
  const sleepA = (ms) => new Promise((r) => setTimeout(r, ms));
  const until = async (f, ms = 240000) => { for (const t0 = Date.now(); Date.now() - t0 < ms;) { if (f()) return true; await sleepA(200); } return false; };
  const testsOf = `const tests = (files, read) => files.filter((f) => /^tests\\/[A-Za-z_]\\w*\\.cs$/.test(f)).map((f) => { const t = read(f); const r = /red-if:\\s*(\\S+)/.exec(t); return { name: 'Game.Tests.' + /class\\s+(\\w+)/.exec(t)[1] + '.Run', red: Boolean(r && files.includes(r[1])) }; });`;
  // The land stub: one "play" stage. Named tests (STUDIO_LAND_RETRY_TESTS) of which none fails: the stage reports "skipped",
  // total 0 (no test ran). <ctl>-empty: a landing retry reports "skipped" whatever its names; <ctl>-keep: it lands anyway.
  const stub = path.join(T, 'land-stub.mjs');
  fs.writeFileSync(stub, `import fs from 'node:fs'; import { spawnSync } from 'node:child_process';
${testsOf}
const [gw, ctl, ...srcs] = process.argv.slice(2);
const E = process.env;
const git = (...a) => spawnSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@example.invalid', ...a], { cwd: gw, encoding: 'utf8', windowsHide: true });
const before = git('rev-parse', 'HEAD').stdout.trim();
const named = E.STUDIO_LAND_RETRY_TESTS ? E.STUDIO_LAND_RETRY_TESTS.split(';') : null;
const rec = { srcs, probe: E.STUDIO_LAND_PROBE || null, named };
const report = (status, total) => { if (E.STUDIO_LAND_RESULT) fs.writeFileSync(E.STUDIO_LAND_RESULT, JSON.stringify({ stages: [{ name: 'play', status, seconds: 1, total }] })); };
const done = (code, extra = {}) => { fs.appendFileSync(ctl + '-runs.jsonl', JSON.stringify({ ...rec, code, ...extra }) + '\\n'); process.exit(code); };
for (const s of srcs) if (git('merge', '-q', '--no-ff', '-m', 'land ' + s, 'refs/heads/' + s).status !== 0) { git('merge', '--abort'); git('reset', '-q', '--hard', before); done(2); }
if (E.STUDIO_LAND_PROBE === '1') console.log('[land-probe] honoured');
if (named && E.STUDIO_LAND_PROBE !== '1' && fs.existsSync(ctl + '-empty')) { report('skipped', 0); if (!fs.existsSync(ctl + '-keep')) git('reset', '-q', '--hard', before); done(0, { empty: true }); }
const files = git('ls-tree', '-r', '--name-only', 'HEAD').stdout.split('\\n').map((x) => x.trim()).filter(Boolean);
const all = tests(files, (f) => git('show', 'HEAD:' + f).stdout).filter((t) => !named || named.includes(t.name));
const fails = all.filter((t) => t.red);
if (named && !fails.length) { report('skipped', 0); if (E.STUDIO_LAND_PROBE === '1') git('reset', '-q', '--hard', before); done(0, { skipped: true }); }
report(fails.length ? 'fail' : 'pass', all.length);
for (const t of fails) console.log('Failed : ' + t.name + '\\n  Expected: 1  But was: 2');
if (fails.length) console.log(fails.length + ' test(s) failed');
if (fails.length || E.STUDIO_LAND_PROBE === '1') git('reset', '-q', '--hard', before);
done(fails.length ? 1 : 0);
`);
  // The rules stub: the tests of the checked tree. With <ctl>-hold, every call after the first waits for <ctl>-go.
  const rstub = path.join(T, 'rules-stub.mjs');
  fs.writeFileSync(rstub, `import fs from 'node:fs'; import path from 'node:path';
${testsOf}
const [calls, ctl] = process.argv.slice(2);
if (fs.existsSync(ctl + '-hold') && fs.existsSync(calls)) for (const t0 = Date.now(); !fs.existsSync(ctl + '-go') && Date.now() - t0 < 240000;) Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 200);
const walk = (d, p = '') => fs.readdirSync(d, { withFileTypes: true }).flatMap((e) => e.name === '.git' ? [] : e.isDirectory() ? walk(path.join(d, e.name), p + e.name + '/') : [p + e.name]);
const files = walk(process.cwd());
const fails = tests(files, (f) => fs.readFileSync(f, 'utf8')).filter((t) => t.red);
fs.appendFileSync(calls, JSON.stringify({ src: files.filter((f) => f.startsWith('src/')).sort(), fails: fails.map((t) => t.name) }) + '\\n');
for (const t of fails) console.log('Failed : ' + t.name);
if (fails.length) { console.log(fails.length + ' test(s) failed'); process.exit(1); }
console.log('Passed!');
`);
  const trainCode = `import { runUnityTrain } from ${u('harness/unity-train.mjs')};
const handed = []; const logs = [];
const r = await runUnityTrain({ root: process.cwd(), log: (m) => logs.push(String(m)), deps: { handBack: (lane, note, o) => handed.push({ task: lane.task, cause: o?.cause || null }) } });
console.log(JSON.stringify({ id: r.id, first: r.first ? { id: r.first.id, landed: r.first.landed, restart: Boolean(r.first.restart) } : null, landed: r.landed, dropped: (r.dropped || []).map((d) => d.task), handed, logs }));`;
  // Four queued lanes on a target whose OldTests turn red with src/break.txt (feat/b adds it) and OtherTests with
  // src/break2.txt (feat/c adds it when `two`). cfg: the engine's settings over the stand-in's.
  let n = 0;
  const world = (cfg = {}, two = false) => {
    reset();
    n += 1;
    const R = path.join(T, `repo-${n}`); const GW = path.join(T, `gate-${n}`); const ctl = path.join(T, `ctl-${n}`); const calls = `${ctl}-rules.jsonl`;
    fs.mkdirSync(R, { recursive: true });
    g(R, 'init', '-q', '-b', 'port/main'); write(R, 'base.txt', 'base\n');
    write(R, 'tests/OldTests.cs', 'class OldTests {} // red-if: src/break.txt\n'); write(R, 'tests/OtherTests.cs', 'class OtherTests {} // red-if: src/break2.txt\n');
    g(R, 'add', '-A'); g(R, 'commit', '-qm', 'start'); g(R, 'checkout', '-q', '-b', 'dev'); g(R, 'worktree', 'add', '-q', GW, 'port/main');
    const lanes = { 'feat/a': { 'a.txt': 'a\n' }, 'feat/b': { 'b.txt': 'b\n', 'src/break.txt': 'x\n' }, 'feat/c': { 'c.txt': 'c\n', ...(two ? { 'src/break2.txt': 'y\n' } : {}) }, 'feat/d': { 'd.txt': 'd\n' } };
    const heads = {};
    for (const [br, files] of Object.entries(lanes)) { g(R, 'checkout', '-q', '-B', br, 'port/main'); for (const [f, t] of Object.entries(files)) write(R, f, t); g(R, 'add', '-A'); g(R, 'commit', '-qm', br); heads[br] = g(R, 'rev-parse', br).stdout.trim(); g(R, 'checkout', '-q', 'dev'); }
    setEngines({ unity: { land: `node "${fwd(stub)}" "${fwd(GW)}" "${fwd(ctl)}" {branch}`, target: 'port/main', cwd: fwd(R), gateWorktree: fwd(GW), timeoutMin: 5, rules: false, batchMax: 12, landProbe: true, board: false, ...cfg, ...(cfg.rules === true ? { rules: { test: `node "${fwd(rstub)}" "${fwd(calls)}" "${fwd(ctl)}"`, timeoutMin: 5 } } : {}) } });
    fs.mkdirSync(path.join(S, '.studio', 'train'), { recursive: true });
    fs.writeFileSync(path.join(S, '.studio', 'train', 'unity-queue.json'), JSON.stringify(Object.keys(lanes).map((br, i) => ({ task: `T-00${i + 1}`, agent: `porter-${i}`, branch: br, head: heads[br], at: new Date(Date.now() + i).toISOString() }))));
    return { R, ctl, rules: () => { try { return fs.readFileSync(calls, 'utf8').trim().split('\n').filter(Boolean).map((l) => JSON.parse(l)); } catch { return []; } } };
  };
  const startTrain = (name) => {
    const f = path.join(S, `.probe-340a-${name}.mjs`);
    fs.writeFileSync(f, trainCode);
    const child = spawn(process.execPath, [f], { windowsHide: true, cwd: S, env: envOf(), stdio: ['ignore', 'pipe', 'pipe'] });
    const r = { so: '', ended: null };
    child.stdout.on('data', (d) => { r.so += d; });
    r.ended = new Promise((res) => child.on('close', res));
    return r;
  };
  const decide = (train, ids, ...more) => cli('train', 'decide', train, '--hold', ids, '--by', 'owner', '--why', 'its source breaks the old test', '--engine', 'unity', ...more);
  const windowRec = () => readJ('.studio/train/unity-window.json');
  const queue = () => readJ('.studio/train/unity-queue.json') || [];
  const holdOf = (t) => readJ('studio/task-holds.json')?.tasks?.[t]?.trainHold || null;
  const qe = (t) => queue().find((e) => e.task === t) || null;
  const said = (a) => ({ id: a.id, first: a.first, landed: a.landed, dropped: a.dropped, handed: a.handed, logs: (a.logs || []).filter((l) => /decision|window|rules check|restart|stale|alone|retry|STOP/i.test(l)).slice(-10).map((l) => l.slice(0, 260)) });

  // ================= a1: a decision with --restart in a rules-stage window =================
  {
    const w = world({ rules: true, overseerWindowMin: 2 });
    const t = startTrain('a1');
    const opened = await until(() => Boolean(windowRec()));
    const train = windowRec()?.train || 'none';
    const d = decide(train, 'T-002', '--restart');
    await t.ended;
    const a = lastJson(t.so);
    const rc = w.rules();
    const q2 = qe('T-002');
    const h2 = holdOf('T-002');
    const rel = cli('train', 'release', 'T-002', '--by', 'owner');
    await guard('3.40 (a1) `train decide --hold T-002 --restart` in a rules-stage window: the decision is taken, the rules check ends at once (one rules run, no narrowing), the train ends and ONE new train checks and lands T-001, T-003, T-004; T-002 stays queued, held and marked alone (fails before this change: the narrowing went on and the restart came after it)', () => [
      opened && d.status === 0 && /takes it/.test(out(d)) && a.first?.restart === true && rc.length === 2 && rc[0].src.includes('src/break.txt') && !rc[1].src.includes('src/break.txt')
        && (a.landed || []).slice().sort().join() === 'T-001,T-003,T-004' && runsOf(w.ctl).length === 1 && q2?.alone === true && h2?.ownRed?.decided === 'owner'
        && a.handed?.some((x) => x.task === 'T-002' && x.cause === 'own-tests') && !evs(/decision_stale$/).length,
      J({ opened, d: out(d).slice(0, 300), a: said(a), rc, q2, h2 })]);
    await guard('3.40 (a4) a decision\'s hold released as wrong (`train release`) takes the lane\'s "land alone" mark with it: T-002 is queued, not held, not alone (fails before this change: alone stayed set)', () => [
      rel.status === 0 && !holdOf('T-002') && Boolean(qe('T-002')) && !qe('T-002').alone,
      J({ rel: out(rel).slice(0, 300), q: qe('T-002') })]);
  }

  // ================= a2: two decisions in two windows =================
  {
    const w = world({ rules: true, overseerWindowMin: 2 }, true);
    const t = startTrain('a2');
    await until(() => Boolean(windowRec()));
    const w1 = windowRec();
    const train = w1?.train || 'none';
    const d1 = decide(train, 'T-002');
    const second = await until(() => { const x = windowRec(); return Boolean(x && x.until !== w1.until); });
    const again = decide(train, 'T-002', '--restart');
    const d2 = decide(train, 'T-003', '--restart');
    await t.ended;
    const a = lastJson(t.so);
    await guard('3.40 (a2) two decisions in two rules-stage windows: the first holds T-002 and the check goes on without it; in the second window T-002 again is refused (it has left the batch), and --hold T-003 --restart is taken: T-003 held, the train ends, the new train lands T-001 and T-004; both held lanes stay queued (fails before this change: the second decision was "hold none of this batch" and the narrowing went on)', () => [
      d1.status === 0 && second && again.status !== 0 && /not in the batch/.test(out(again)) && d2.status === 0 && a.first?.restart === true
        && (a.landed || []).slice().sort().join() === 'T-001,T-004' && Boolean(holdOf('T-002')) && Boolean(holdOf('T-003')) && qe('T-002')?.alone === true && qe('T-003')?.alone === true && w.rules().length === 3,
      J({ d1: out(d1).slice(0, 200), second, again: out(again).slice(0, 300), d2: out(d2).slice(0, 200), a: said(a), rc: w.rules() })]);
  }

  // ================= a3: a decision left over when the harness finds the culprit itself =================
  {
    const w = world({ rules: true, overseerWindowMin: 0.05 });
    fs.writeFileSync(`${w.ctl}-hold`, '1');
    const t = startTrain('a3');
    await until(() => Boolean(windowRec()));
    const train = windowRec()?.train || 'none';
    const closed = await until(() => !windowRec());
    // The race the window leaves: a decision written as it closed, after the train stopped looking.
    fs.writeFileSync(path.join(S, '.studio', 'train', 'unity-decide.json'), JSON.stringify({ train, engine: 'unity', hold: ['T-003'], restart: true, by: 'owner', why: 'late', at: new Date().toISOString() }));
    fs.writeFileSync(`${w.ctl}-go`, '1');
    await t.ended;
    const a = lastJson(t.so);
    const st = evs(/^task\.train\.unity\.decision_stale$/);
    const status = out(cli('train', 'status', '--engine', 'unity'));
    await guard('3.40 (a3) a decision left over after its window, when the rules check finds the culprit (T-002) itself: marked stale (one task.train.unity.decision_stale naming owner and why), never applied: no restart, T-003 not held, T-001/T-003/T-004 land on one land run; train status says STALE (fails before this change: no stale event, the status said "not taken yet")', () => [
      closed && st.length === 1 && st[0].agent === 'owner' && st[0].meta?.train === train && /rules check ended/.test(st[0].meta?.why || '') && !a.first && !holdOf('T-003')
        && (a.landed || []).slice().sort().join() === 'T-001,T-003,T-004' && a.dropped?.join() === 'T-002' && runsOf(w.ctl).length === 1 && /STALE/.test(status),
      J({ closed, st, a: said(a), status: status.slice(-600) })]);
  }

  // ================= a4: a decision's hold on the wrong lane, the harness finds another culprit =================
  {
    const w = world({ rules: true, overseerWindowMin: 0.25 });
    const t = startTrain('a4');
    await until(() => Boolean(windowRec()));
    const d = decide(windowRec()?.train || 'none', 'T-003');
    await t.ended;
    const a = lastJson(t.so);
    await guard('3.40 (a4) a decision holds T-003 for OldTests, the rules check then finds T-002 (red with it, green without): T-003 keeps the person\'s hold but no longer lands alone; T-002 is handed back, T-001 and T-004 land (fails before this change: T-003 stayed alone)', () => [
      d.status === 0 && Boolean(holdOf('T-003')) && Boolean(qe('T-003')) && !qe('T-003').alone && a.dropped?.join() === 'T-002' && (a.landed || []).slice().sort().join() === 'T-001,T-004' && runsOf(w.ctl).length === 1,
      J({ d: out(d).slice(0, 200), q: qe('T-003'), h: holdOf('T-003'), a: said(a) })]);
  }

  // ================= a6, a7, a9: a by-name search in the land run =================
  {
    const w = world({ retryStages: [] });
    const t = startTrain('a6'); await t.ended;
    const a = lastJson(t.so);
    const land = evs(/^engine\.land$/);
    const probes = land.filter((e) => e.meta?.probe);
    const landings = land.filter((e) => !e.meta?.probe && e.meta?.status === 'pass');
    const skipped = runsOf(w.ctl).filter((x) => x.skipped && x.probe === '1');
    await guard('3.40 (a6) every engine.land event of a run that lands nothing (STUDIO_LAND_PROBE=1: the target alone, a by-name step) says "probe passed (nothing landed)" and carries meta.probe; none says "landed" (fails before this change: "pass (passed and landed)")', () => [
      probes.length >= 2 && probes.filter((e) => e.meta.status === 'pass').every((e) => /probe passed \(nothing landed\)/.test(e.msg) && !/passed and landed/.test(e.msg)),
      J(land.map((e) => ({ msg: e.msg, probe: e.meta?.probe, status: e.meta?.status })))]);
    await guard('3.40 (a7) the land run that moved the target says "passed and landed" and has no meta.probe', () => [
      landings.length === 1 && /passed and landed/.test(landings[0].msg), J(landings.map((e) => e.msg))]);
    await guard('3.40 (a9) a by-name probe of the search whose stage ran no test (the failing test is not in that subset) is still green for the search: T-002 is handed back, T-001, T-003, T-004 land', () => [
      skipped.length >= 1 && a.dropped?.join() === 'T-002' && (a.landed || []).slice().sort().join() === 'T-001,T-003,T-004',
      J({ a: said(a), runs: runsOf(w.ctl) })]);
  }

  // ================= a8: a by-name landing retry whose stage ran no test =================
  for (const keep of [false, true]) {
    const w = world({});
    fs.writeFileSync(`${w.ctl}-empty`, '1');
    if (keep) fs.writeFileSync(`${w.ctl}-keep`, '1');
    const tip0 = g(w.R, 'rev-parse', 'port/main').stdout.trim();
    const t = startTrain(`a8${keep ? 'k' : ''}`); await t.ended;
    const a = lastJson(t.so);
    const er = evs(/^task\.train\.unity\.empty_retry$/);
    const runs = runsOf(w.ctl);
    const empty = runs.filter((x) => x.empty);
    if (!keep) {
      await guard('3.40 (a8) a by-name landing retry (play red, its failed test again by name, then land) whose stage report says the play stage was skipped is RED: nothing is closed on it, one task.train.unity.empty_retry says "ran no test", the search goes on and hands back T-002; T-001, T-003, T-004 land (fails before this change: the retry counted green, then "the land command said pass" stopped the train with nothing found)', () => [
        empty.length === 1 && er.length === 1 && /ran no test/.test(er[0].msg) && a.dropped?.join() === 'T-002' && (a.landed || []).slice().sort().join() === 'T-001,T-003,T-004',
        J({ a: said(a), er: er.map((e) => e.msg), runs })]);
    } else {
      const tip = g(w.R, 'rev-parse', 'port/main').stdout.trim();
      await guard('3.40 (a8) the same retry when the land script lands anyway: the train closes nothing and stops, nobody is blamed, the empty_retry event is blocked and names the script\'s fault (fails before this change: all four closed as landed)', () => [
        empty.length === 1 && tip !== tip0 && er.length === 1 && er[0].status === 'blocked' && /a person must look/.test(er[0].msg) && !(a.landed || []).length && !(a.dropped || []).length && queue().length === 4,
        J({ a: said(a), er: er.map((e) => [e.status, e.msg]), runs, q: queue().map((e) => e.task) })]);
    }
  }

  try { fs.rmSync(S, { recursive: true, force: true, maxRetries: 8, retryDelay: 500 }); } catch { /* the sweep */ }
  try { fs.rmSync(T, { recursive: true, force: true, maxRetries: 8, retryDelay: 500 }); } catch { /* the sweep */ }
}
