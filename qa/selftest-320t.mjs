/**
 * qa/selftest-320t.mjs — 3.20 (t): a red that is no lane's fault costs minutes, not hours. The pure steps (engine-steps.mjs)
 * are checked directly; a stand-in engine studio (a made-up repo, one gate, a land stub that runs tests by name, honours
 * STUDIO_LAND_PROBE and STUDIO_QUARANTINE) drives real trains. A "test" is a file in the tree: red-<N>.txt fails
 * Game.Tests.<N>; slow-<N>.txt times out except in a by-name retry; slowred-<N>.txt always times out.
 */
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { pathToFileURL } from 'node:url';
import { eventsOf as eventsFileOf, eventTypesOf, fileUrlOf, fwd, gEnvOf, gitUserCrlfOf, guardCap3000Of, out, queueUnityOf, readRunsJsonl as runsOf, writeIn as write } from './kit.mjs';

export async function selftest320T({ dir, report, tmpRoot }) {
  const ident = { GIT_AUTHOR_NAME: 't', GIT_AUTHOR_EMAIL: 't@example.invalid', GIT_COMMITTER_NAME: 't', GIT_COMMITTER_EMAIL: 't@example.invalid' };
  const g = gitUserCrlfOf(gEnvOf(ident));
  const guard = guardCap3000Of(report);
  const T = path.join(tmpRoot, `s320t-${process.pid}`);
  fs.mkdirSync(T, { recursive: true });

  // ================= pure steps =================
  const { nextStep, bisectPlan } = await import(pathToFileURL(path.join(dir, 'harness', 'engine-steps.mjs')).href);
  const red = (failures, extra = {}) => ({ kind: 'land', group: ['A', 'B', 'C'], status: 'red', failures, ...extra });
  const probeR = (status, failures = []) => ({ kind: 'probe', group: [], status, failures, check: true, byName: true });
  const lanes = ['A', 'B', 'C'];
  const s = {
    first: nextStep({ lanes, results: [red(['X'])], ties: null, byNameOk: true, targetCheck: true }),
    ties: nextStep({ lanes, results: [red(['X'])], byNameOk: true, targetCheck: true }),
    old: nextStep({ lanes, results: [red(['X'])], ties: null, byNameOk: true }),
    suspect: nextStep({ lanes, results: [red(['X'])], ties: { suspect: 'B', tied: ['B'], untied: ['A', 'C'] }, byNameOk: true, targetCheck: true }),
    noNames: nextStep({ lanes, results: [red([])], ties: null, byNameOk: true, targetCheck: true }),
    stop: nextStep({ lanes, results: [red(['X']), probeR('red', ['X'])], ties: null, byNameOk: true, targetCheck: true }),
    mixed: nextStep({ lanes, results: [red(['X', 'Y']), probeR('red', ['X'])], ties: null, byNameOk: true, targetCheck: true }),
    past: nextStep({ lanes, results: [red(['X']), probeR('red', ['X'])], ties: null, byNameOk: true, targetCheck: true, targetRedMode: 'past', pastOk: true }),
    pastNo: nextStep({ lanes, results: [red(['X']), probeR('red', ['X'])], ties: null, byNameOk: true, targetCheck: true, targetRedMode: 'past', pastOk: false }),
    green: nextStep({ lanes, results: [red(['X']), probeR('pass')], ties: null, byNameOk: true, targetCheck: true }),
    oneLane: nextStep({ lanes: ['A'], results: [{ kind: 'land', group: ['A'], status: 'red', failures: ['X'] }], byNameOk: true, targetCheck: true }),
  };
  await guard('3.20 (t1) nextStep with targetCheck: a red on tests no single branch is tied to runs those tests once by name on the target alone (a probe with check) before any narrowing; ties are worked out first; a suspect, a red with no names, or no targetCheck keep the old order; one lane is checked too (fails before this change: the search by land runs started at once)', () => [
    s.first.step === 'probe' && s.first.check && s.first.tests.join() === 'X' && s.first.run === 'name' && !s.first.lands && s.ties.step === 'ties'
      && s.old.step === 'bisect' && s.suspect.step === 'without' && s.noNames.step !== 'probe' && s.oneLane.step === 'probe',
    JSON.stringify(s)]);
  await guard('3.20 (t2) nextStep after the check: red on the target: wait-target with proof "check" ("stop"), naming the other failing tests it did not judge; "past" with pastOk: a known-red land run of all lanes with those tests quarantined (complete, lands), else "stop"; green: the search goes on exactly as without the check (fails before this change: no check result was read)', () => [
    s.stop.step === 'wait-target' && s.stop.proof === 'check' && s.stop.group.join() === 'A,B,C' && s.mixed.step === 'wait-target' && s.mixed.others.join() === 'Y'
      && s.past.step === 'known-red' && s.past.quarantine && s.past.known.join() === 'X' && s.past.run === 'complete' && s.pastNo.step === 'wait-target'
      && JSON.stringify(s.green) === JSON.stringify(s.old),
    JSON.stringify(s)]);
  const tr = (failures, timeoutOnly, extra = []) => [{ kind: 'land', group: lanes, status: 'red', failures, ...(timeoutOnly ? { timeoutOnly: true } : {}) }, ...extra];
  const t2 = {
    on: nextStep({ lanes, results: tr(['W'], true), ties: null, byNameOk: true, targetCheck: true, timeoutRetry: () => true }),
    mixed: nextStep({ lanes, results: tr(['W', 'X'], false), ties: null, byNameOk: true, timeoutRetry: () => true }),
    off: nextStep({ lanes, results: tr(['W'], true), ties: null, byNameOk: true, timeoutRetry: () => false }),
    again: nextStep({ lanes, results: tr(['W'], true, [{ kind: 'retry', group: lanes, status: 'red', failures: ['W'], timeout: true, timeoutOnly: true }]), ties: null, byNameOk: true, timeoutRetry: () => true }),
  };
  await guard('3.20 (t8) nextStep: a red whose every failure ran out of time is retried once by name on the same lanes first (it lands when green), before the target check or any narrowing; a mixed red, timeoutRetry off, or a second timeout red go on as before (fails before this change: a timeout-only red was sliced and blamed)', () => [
    t2.on.step === 'retry' && t2.on.timeout && t2.on.run === 'name' && t2.on.lands && t2.on.tests.join() === 'W' && t2.mixed.step === 'bisect' && t2.off.step === 'bisect' && t2.again.step === 'bisect',
    JSON.stringify(t2)]);
  const fmt = (o) => bisectPlan(o).map((x) => `${x.step}:${x.group.join('+')}:${x.status || x.cause || ''}`).join(' | ');
  const bp = { tred: fmt({ lanes: ['A', 'B', 'C', 'D'], targetRed: true, targetCheck: true }), green: fmt({ lanes: ['A', 'B', 'C', 'D'], red: ['B'], targetCheck: true }), old: fmt({ lanes: ['A', 'B', 'C', 'D'], red: ['B'] }) };
  await guard('3.20 (t3) bisectPlan: a test red on the target alone costs one land run and one run by name, no lane handed back (the 3.1 day: four lanes handed back); with the target green the plan is today\'s with one by-name run more (fails before this change: no check step)', () => [
    bp.tred === 'land:A+B+C+D:red | probe::red | wait-target:A+B+C+D:' && bp.green === bp.old.replace('land:A+B+C+D:red | ', 'land:A+B+C+D:red | probe::pass | '),
    JSON.stringify(bp)]);

  // ================= a stand-in studio =================
  const clean = {};
  for (const k of Object.keys(process.env)) if (/^(CLAUDE|CODEX|CURSOR|AIDER|GEMINI|STUDIO_|AGENT_|AI_AGENT|ANTHROPIC|OPENAI)/i.test(k)) clean[k] = '';
  if (process.platform === 'win32') for (const k of Object.keys(process.env)) if (/^(SystemRoot|windir|SystemDrive|ComSpec|PATHEXT|PATH|TEMP|TMP|USERPROFILE|APPDATA|LOCALAPPDATA|ProgramData|ALLUSERSPROFILE|PUBLIC|ProgramFiles|ProgramFiles\(x86\)|ProgramW6432|CommonProgramFiles|CommonProgramW6432|PSModulePath|PROCESSOR_ARCHITECTURE|NUMBER_OF_PROCESSORS|OS|COMPUTERNAME|HOMEDRIVE|HOMEPATH|USERNAME)$/i.test(k)) clean[k] = process.env[k];
  const base = {
    ...clean, ...ident, STUDIO_REFILL_WAKE: 'off', STUDIO_TASK_BUDGET: 'off', STUDIO_GATE_SLOTS: '0', STUDIO_WATCHDOG: 'off', STUDIO_VERIFY_DETACH: 'off', STUDIO_HOOKS_CHECK: 'off',
    STUDIO_MACHINE_SCAN: 'off', STUDIO_RAM_FLOOR_GB: '0', STUDIO_UNITY_MIN_FREE_GB: '0', STUDIO_HEAVY_POLL_MS: '100', STUDIO_HEAVY_WAIT_MIN: '1', STUDIO_HEAVY_PROGRAMS: 'off', STUDIO_CPU_PROBE: 'off',
    STUDIO_HEAVY_SLOTS: '1', STUDIO_ENGINE_SLOTS: '1', STUDIO_UNITY_TRAIN_RETRIES: '0', STUDIO_UNITY_TRAIN_RETRY_MIN: '0', STUDIO_VISUAL_GATE: 'off', STUDIO_REACHABILITY: 'off',
    STUDIO_ENGINE_KILLED_RETRY_SEC: '0', STUDIO_UNITY_EDITMODE_PLAN: 'off', STUDIO_ENGINE_FULL_LAND_HOURS: 'off', STUDIO_DISK_MIN_FREE_GB: '0',
    STUDIO_OWNER_KEY: path.join(tmpRoot, `no-owner-key-320t-${process.pid}.pem`), CI: '', GITHUB_ACTIONS: '', NODE_OPTIONS: '', npm_lifecycle_event: '',
  };
  const S = path.join(tmpRoot, `320t-studio-${process.pid}`);
  fs.cpSync(dir, S, { recursive: true, filter: (src) => !/[\\/](\.git|\.lanes|node_modules)$/.test(src) });
  for (const x of ['.studio', 'studio/beta.json', 'studio/task-holds.json', 'studio/engine', 'studio/game.json', 'studio/mode.json']) fs.rmSync(path.join(S, x), { recursive: true, force: true });
  fs.mkdirSync(path.join(S, '.studio'), { recursive: true });
  const setEngines = (engines) => write(S, 'studio/game.json', `${JSON.stringify({ engines }, null, 2)}\n`);
  setEngines({});
  g(S, 'init', '-q', '-b', 'main'); g(S, 'add', '-A'); g(S, 'commit', '-qm', 'studio', '--no-verify');
  const evFile = path.join(S, '.studio', 'events-320t.jsonl');
  const envOf = (extra = {}) => ({ ...base, AGENT_EVENTS_FILE: evFile, STUDIO_MAIN_ROOT: S, ...extra });
  const evs = eventTypesOf(eventsFileOf(evFile));
  const u = fileUrlOf(S);
  const TRAIN = `import { runUnityTrain } from ${u('harness/unity-train.mjs')};
const handed = []; const logs = [];
const r = await runUnityTrain({ root: process.cwd(), log: (m) => logs.push(String(m)), deps: { handBack: (lane) => handed.push(lane.task) } });
console.log(JSON.stringify({ ok: r.ok, landed: r.landed, dropped: (r.dropped || []).map((d) => d.task), handed, waitTarget: r.waitTarget || null, targetCheck: r.targetCheck || null, logs }));`;
  const train = (env = {}) => {
    const f = path.join(S, '.probe-320t.mjs');
    fs.writeFileSync(f, TRAIN);
    const r = spawnSync(process.execPath, [f], { windowsHide: true, cwd: S, env: envOf(env), encoding: 'utf8', timeout: 300000 });
    const l = String(r.stdout || '').split('\n').filter((x) => x.startsWith('{')).pop();
    try { return JSON.parse(l); } catch { return { _raw: out(r).slice(-2500) }; }
  };
  const status = () => out(spawnSync(process.execPath, [path.join(S, 'harness', 'task.mjs'), 'train', 'status', '--engine', 'unity'], { windowsHide: true, cwd: S, env: envOf(), encoding: 'utf8', timeout: 120000 }));
  const reset = () => { for (const x of ['train', 'engine', 'gates', 'tmp', 'locks', 'heavy']) fs.rmSync(path.join(S, '.studio', x), { recursive: true, force: true }); fs.writeFileSync(evFile, ''); };
  const readJ = (rel) => { try { return JSON.parse(fs.readFileSync(path.join(S, rel), 'utf8')); } catch { return null; } };
  const next = () => { try { return fs.readFileSync(path.join(S, 'studio', 'NEXT.md'), 'utf8'); } catch { return ''; } };

  const stub = path.join(T, 'land-stub.mjs');
  fs.writeFileSync(stub, `import fs from 'node:fs'; import { spawnSync } from 'node:child_process';
const [gw, ctl, ...srcs] = process.argv.slice(2);
const E = process.env;
const git = (...a) => spawnSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@example.invalid', ...a], { cwd: gw, encoding: 'utf8', windowsHide: true });
const before = git('rev-parse', 'HEAD').stdout.trim();
const rec = { srcs, probe: E.STUDIO_LAND_PROBE ?? null, named: E.STUDIO_LAND_RETRY_TESTS || null, retry: E.STUDIO_LAND_RETRY || null, q: E.STUDIO_QUARANTINE || null, qf: E.STUDIO_QUARANTINE_FILE ? fs.readFileSync(E.STUDIO_QUARANTINE_FILE, 'utf8') : null };
const done = (code) => { fs.appendFileSync(ctl + '-runs.jsonl', JSON.stringify({ ...rec, code }) + '\\n'); if (code === 2) process.exit(2); process.exitCode = code; }; // a pipe: exit() would drop the lines still queued
for (const s of srcs) if (git('merge', '-q', '--no-ff', '-m', 'land ' + s, 'refs/heads/' + s).status !== 0) { git('merge', '--abort'); git('reset', '-q', '--hard', before); done(2); }
if (E.STUDIO_LAND_RESULT) fs.writeFileSync(E.STUDIO_LAND_RESULT, JSON.stringify({ gates: { tests: { status: 'pass', seconds: 1 } } }));
const named = E.STUDIO_LAND_RETRY_TESTS ? E.STUDIO_LAND_RETRY_TESTS.split(';') : null;
const q = (E.STUDIO_QUARANTINE || '').split(';').filter(Boolean);
if (q.length) console.log('[quarantine] honoured');
if (E.STUDIO_LAND_PROBE === '1') console.log('[land-probe] honoured');
const tests = git('ls-tree', '--name-only', 'HEAD').stdout.split('\\n').map((f) => /^(red|slow|slowred)-(.+)\\.txt$/.exec(f.trim())).filter(Boolean).map((m) => ({ kind: m[1], name: 'Game.Tests.' + m[2] }));
const fails = tests.filter((t) => (!named || named.includes(t.name)) && !q.includes(t.name) && (t.kind !== 'slow' || !E.STUDIO_LAND_RETRY));
rec.fails = fails.map((t) => t.name);
for (const t of fails) console.log('Failed : ' + t.name + '\\n  ' + (t.kind === 'red' ? 'Expected: 1  But was: 2' : 'Test exceeded Timeout value of 900000ms'));
if (fails.length) console.log(fails.length + ' test(s) failed');
if (fails.length || E.STUDIO_LAND_PROBE === '1') git('reset', '-q', '--hard', before);
if (E.LAND_STUB_MOVE_CHECK && E.STUDIO_LAND_PROBE === '1' && /-target$/.test(srcs[0] || '')) { fs.writeFileSync(gw + '/moved.txt', 'x'); git('add', '-A'); git('commit', '-qm', 'moved'); }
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
  const four = (b = {}, onTarget = {}) => repo({ 'feat/a': { 'a.txt': 'a\n' }, 'feat/b': { 'b.txt': 'b\n', ...b }, 'feat/c': { 'c.txt': 'c\n' }, 'feat/d': { 'd.txt': 'd\n' } }, onTarget);
  const cfgOf = (E, ctl, extra = {}) => ({ land: `node "${fwd(stub)}" "${fwd(E.GW)}" "${fwd(ctl)}" {branch}`, target: 'port/main', cwd: fwd(E.R), gateWorktree: fwd(E.GW), timeoutMin: 5, rules: false, batchMax: 4, landProbe: true, board: false, ...extra });
  const queue = queueUnityOf(S);
  const Q = [['T-001', 'feat/a'], ['T-002', 'feat/b'], ['T-003', 'feat/c'], ['T-004', 'feat/d']];
  const queued = () => (readJ('.studio/train/unity-queue.json') || []).map((e) => e.task).join();
  const probes = (ctl) => runsOf(ctl).filter((x) => x.probe === '1' && x.srcs.length === 1 && /-target$/.test(x.srcs[0]));
  const fixTasks = () => (next().match(/Fix: port\/main is red by itself/g) || []).length;

  // ---- R1, "stop": the test is red on the target itself ----
  {
    reset();
    const E = four({}, { 'red-Shared.txt': 'x\n' });
    const ctl = path.join(T, 'ctl-r1');
    setEngines({ unity: cfgOf(E, ctl) });
    queue(E, Q);
    const a = train();
    const runs = runsOf(ctl);
    const tr = readJ('.studio/engine/unity-target-red.json');
    const page = evs(/^engine\.red_on_target$/)[0];
    const st = status();
    await guard('3.20 (t4) R1 "stop": a 4-lane batch red on a test the target itself fails: one land run, then ONE run of that test by name on the target alone (STUDIO_LAND_PROBE=1, no branch), red; no lane handed back, all four stay queued; the fix task is filed (source blame) and the page names the test, the task and the exact quarantine command; train status says it (fails before this change: the by-name search handed lanes back one by one)', () => [
      !a.handed?.length && !a.landed?.length && queued() === 'T-001,T-002,T-003,T-004' && runs.length === 2 && probes(ctl).length === 1 && probes(ctl)[0].named === 'Game.Tests.Shared'
        && tr?.reds?.length === 1 && tr.reds[0].source === 'blame' && fixTasks() === 1 && /quarantine add --engine unity --test "Game\.Tests\.Shared" --why "red on the target alone" --task [A-Z]+-\d+ --by <you>/.test(page?.msg || '')
        && /check of the target alone: port\/main alone \(no branch\) is red on Game\.Tests\.Shared: no lane is handed back/.test(st),
      JSON.stringify({ a, runs, tr, page, st: st.slice(-1500) }).slice(0, 3000)]);
    write(E.GW, 'other.txt', 'moved\n'); g(E.GW, 'add', '-A'); g(E.GW, 'commit', '-qm', 'an unrelated commit on the target');
    const b = train();
    await guard('3.20 (t5) R1: the target moved but is still red on the same test: the next train checks again, hands back nobody and files no second fix task (fails before this change: no check, no task)', () => [
      !b.handed?.length && fixTasks() === 1 && probes(ctl).length === 2 && (readJ('.studio/engine/unity-target-red.json')?.reds || []).length === 1,
      JSON.stringify({ b, n: fixTasks() }).slice(0, 2500)]);
    // ---- R3: the quarantine list, on the same studio ----
    const fix = readJ('.studio/engine/unity-target-red.json')?.reds?.[0]?.task;
    const qOf = () => readJ('studio/game.json')?.engines?.unity?.quarantine || [];
    const qcli = (env, ...a) => spawnSync(process.execPath, [path.join(S, 'harness', 'engine.mjs'), 'quarantine', ...a], { windowsHide: true, cwd: S, env: envOf(env), encoding: 'utf8', timeout: 120000 });
    const w = qcli({ STUDIO_LOCK_OWNER: 'builder-s9' }, 'add', '--test', 'Game.Tests.Shared', '--why', 'mine is red', '--by', 'builder-s9');
    const w2 = qcli({ STUDIO_ROLE: 'builder', STUDIO_LOCK_OWNER: 'helper-1' }, 'add', '--test', 'Game.Tests.Shared', '--why', 'x', '--by', 'someone');
    const nob = qcli({}, 'add', '--test', 'Game.Tests.Shared', '--why', 'x');
    await guard('3.20 (t12) R3 refusal: a worker (by its name or its role) cannot quarantine a test, nor can anyone without --by; nothing is written (fails before this change: no quarantine command)', () => [
      w.status !== 0 && /never quarantines a test/.test(out(w)) && w2.status !== 0 && /Refused/.test(out(w2)) && nob.status !== 0 && !qOf().length,
      JSON.stringify({ w: out(w), w2: out(w2), nob: out(nob), q: qOf() }).slice(0, 2500)]);
    const add = qcli({}, 'add', '--test', 'Game.Tests.Shared', '--why', 'red on the target alone', '--task', String(fix), '--until', '12h', '--by', 'owner');
    const st1 = status();
    const c = train();
    const runsC = runsOf(ctl);
    await guard('3.20 (t13) R3 add and apply: the owner\'s terminal adds the entry (test, by, why, at, until 12 h on, task) to engines.unity.quarantine with one engine.quarantine.added event; train status shows it with age, who, why and expiry; the lanes that waited on that test are taken again, the land run is told STUDIO_QUARANTINE and STUDIO_QUARANTINE_FILE, the stand-in leaves the test out and all four land (fails before this change: no quarantine)', () => [
      add.status === 0 && qOf().length === 1 && qOf()[0].by === 'owner' && qOf()[0].task === fix && Date.parse(qOf()[0].until) - Date.parse(qOf()[0].at) === 12 * 3600000 && evs(/^engine\.quarantine\.added$/).length === 1
        && /Quarantined: Game\.Tests\.Shared \(0 h ago by owner: red on the target alone; until \d{4}-\d\d-\d\dT\d\d:\d\d or [A-Z]+-\d+ done\)/.test(st1)
        && c.landed?.join() === 'T-001,T-002,T-003,T-004' && runsC[runsC.length - 1].q === 'Game.Tests.Shared' && /Game\.Tests\.Shared/.test(runsC[runsC.length - 1].qf || ''),
      JSON.stringify({ add: out(add), q: qOf(), st1: st1.slice(-1200), c, last: runsC[runsC.length - 1] }).slice(0, 3000)]);
    const nx = path.join(S, 'studio', 'NEXT.md');
    fs.writeFileSync(nx, fs.readFileSync(nx, 'utf8').replace(new RegExp(`([-*]\\s+)\\[ \\](\\s+\\*\\*${fix}\\*\\*)`), '$1[x]$2'));
    const { liftDue, addQuarantine } = await import(pathToFileURL(path.join(S, 'harness', 'engine-quarantine.mjs')).href);
    const evBefore = process.env.AGENT_EVENTS_FILE;
    process.env.AGENT_EVENTS_FILE = evFile;
    const gone = liftDue(S, 'unity');
    const st2 = status();
    await guard('3.20 (t14) R3 lift when the linked task lands: its fix task is done, so the entry is lifted (engines.unity.quarantine empty), one engine.quarantine.lifted event, and train status says it is out of quarantine (fails before this change: an entry stayed until a person removed it)', () => [
      gone.length === 1 && /task .* is done/.test(gone[0].why) && !qOf().length && evs(/^engine\.quarantine\.lifted$/).length === 1 && /Out of quarantine 0 h ago: Game\.Tests\.Shared/.test(st2),
      JSON.stringify({ gone, q: qOf(), st2: st2.slice(-800) }).slice(0, 2500)]);
    const e0 = { ...envOf(), STUDIO_LOCK_OWNER: '' };
    const now = Date.now();
    const a1 = await addQuarantine(S, 'unity', { test: 'Game.Tests.Slow', why: 'slow', until: '1h', by: 'owner', env: e0, now });
    const capped = await addQuarantine(S, 'unity', { test: 'Game.Tests.Long', why: 'long', until: '30d', by: 'owner', env: e0, now });
    setEngines({ unity: { ...readJ('studio/game.json').engines.unity, quarantineMax: 2 } });
    const full = await addQuarantine(S, 'unity', { test: 'Game.Tests.Third', why: 'x', by: 'owner', env: e0, now });
    const longUntil = qOf().find((x) => x.test === 'Game.Tests.Long')?.until;
    const expired = liftDue(S, 'unity', now + 2 * 3600000);
    if (evBefore === undefined) delete process.env.AGENT_EVENTS_FILE; else process.env.AGENT_EVENTS_FILE = evBefore;
    await guard('3.20 (t15) R3 expiry and limits: --until 1h is lifted once that time passes; --until 30d is capped at 7 days (quarantineMaxDays); a third entry past quarantineMax 2 is refused (fails before this change: no quarantine)', () => [
      a1.ok && capped.ok && Date.parse(longUntil) - now === 7 * 86400000 && !full.ok && /quarantineMax 2/.test(full.message) && expired.length === 1 && expired[0].e.test === 'Game.Tests.Slow' && qOf().map((x) => x.test).join() === 'Game.Tests.Long',
      JSON.stringify({ a1, capped, full, longUntil, expired, q: qOf() }).slice(0, 2500)]);
  }
  // ---- R1: the check of the target is a probe: a land script that moves the target during it stops the train ----
  {
    reset();
    const E = four({ 'red-OnlyB.txt': 'x\n' });
    const ctl = path.join(T, 'ctl-r1m');
    setEngines({ unity: cfgOf(E, ctl) });
    queue(E, Q);
    const a = train({ LAND_STUB_MOVE_CHECK: '1' });
    const pj = readJ('.studio/train/unity-probe.json');
    await guard('3.20 (t24) R1: the land script moves the target during the check of the target alone: the train stops as for any probe that moved the target (nobody handed back, nothing landed, all four still queued), the probe record is revoked and a probe_moved_target event is written (fails before this change: a run of the target alone that moved it was accepted)', () => [
      !a.handed?.length && !a.landed?.length && queued() === 'T-001,T-002,T-003,T-004' && pj?.revoked === true && evs(/^task\.train\.unity\.probe_moved_target$/).length === 1,
      JSON.stringify({ a, pj }).slice(0, 2500)]);
  }
  // ---- R1, "past": the land script honours the quarantine list ----
  {
    reset();
    const E = four({}, { 'red-Shared.txt': 'x\n' });
    const ctl = path.join(T, 'ctl-r1p');
    setEngines({ unity: cfgOf(E, ctl, { targetRed: 'past' }) });
    queue(E, Q);
    const a = train();
    const runs = runsOf(ctl);
    const last = runs[runs.length - 1];
    await guard('3.20 (t6) R1 "past": after the red check of the target the batch lands again with the test quarantined for this train (STUDIO_QUARANTINE and STUDIO_QUARANTINE_FILE name it; the stub says "[quarantine] honoured"): all four land, nobody is handed back, three runs in all (fails before this change: lanes handed back)', () => [
      a.landed?.join() === 'T-001,T-002,T-003,T-004' && !a.handed?.length && runs.length === 3 && probes(ctl).length === 1 && last.q === 'Game.Tests.Shared' && last.qf === 'Game.Tests.Shared\n' && last.code === 0,
      JSON.stringify({ a, runs }).slice(0, 3000)]);
  }
  // ---- R1, the target green: the search as today ----
  {
    reset();
    const E = four({ 'red-OnlyB.txt': 'x\n' });
    const ctl = path.join(T, 'ctl-r1g');
    setEngines({ unity: cfgOf(E, ctl) });
    queue(E, Q);
    const a = train();
    await guard('3.20 (t7) R1 with the target green: the check runs the red test once on the target alone (green), then the search goes on as before: T-002 handed back, the other three land (fails before this change: no check run)', () => [
      a.handed?.join() === 'T-002' && a.landed?.slice().sort().join() === 'T-001,T-003,T-004' && probes(ctl).length === 1 && probes(ctl)[0].code === 0,
      JSON.stringify({ a, runs: runsOf(ctl) }).slice(0, 3000)]);
  }
  // ---- R2: a red only by time limits, in the land run ----
  {
    reset();
    const E = four({ 'slow-Wait.txt': 'x\n' });
    const ctl = path.join(T, 'ctl-r2');
    setEngines({ unity: cfgOf(E, ctl) });
    queue(E, Q);
    const a = train();
    const runs = runsOf(ctl);
    const tf = evs(/^test\.timeout_flake$/);
    const fl = readJ('.studio/train/unity-flakes.json');
    await guard('3.20 (t9) R2 green on retry: the batch is red only by a time limit (NUnit "Test exceeded Timeout value"); the timed-out test runs once more by name on the same lanes (STUDIO_LAND_RETRY, its name only), passes, and the batch lands: two runs, nobody handed back, one test.timeout_flake event (source engine), the flake window notes it (fails before this change: the red was blamed and sliced)', () => [
      a.landed?.join() === 'T-001,T-002,T-003,T-004' && !a.handed?.length && runs.length === 2 && runs[1].named === 'Game.Tests.Wait' && runs[1].retry === '1' && runs[1].code === 0
        && tf.length === 1 && tf[0].meta?.source === 'engine' && Boolean(fl?.tests?.['Game.Tests.Wait']?.timeoutFlake) && /only by its time limit/.test(status()),
      JSON.stringify({ a, runs, tf, fl }).slice(0, 3000)]);
  }
  {
    reset();
    const E = four({ 'slowred-Wait.txt': 'x\n' });
    const ctl = path.join(T, 'ctl-r2r');
    setEngines({ unity: cfgOf(E, ctl) });
    queue(E, Q);
    const a = train();
    const runs = runsOf(ctl);
    await guard('3.20 (t10) R2 red on retry: the by-name retry times out again: no second retry, the train goes on as before (the target checked green, the search hands back T-002 alone), no timeout_flake event (fails before this change: no retry at all)', () => [
      a.handed?.join() === 'T-002' && runs.filter((x) => x.retry === '1' && x.probe !== '1').length === 1 && probes(ctl).length === 1 && !evs(/^test\.timeout_flake$/).length,
      JSON.stringify({ a, runs }).slice(0, 3000)]);
  }
  // ---- R2 in the rules check (its run stubbed: red by a time limit, green by name) ----
  {
    const E = four();
    const { rulesGate } = await import(pathToFileURL(path.join(S, 'harness', 'engine-rules.mjs')).href);
    const tip = g(E.R, 'rev-parse', 'port/main').stdout.trim();
    const lanesR = [{ task: 'T-001', branch: 'feat/a', head: E.heads['feat/a'] }];
    const calls = [];
    const fake = (a2) => { calls.push(a2.sel.mode); return a2.sel.mode === 'names' ? { status: 'pass', why: 'ok', ms: 1 } : { status: 'red', why: 'red', ms: 1, failures: ['Game.Tests.Wait'], timeouts: ['Game.Tests.Wait'] }; };
    const cfg = { command: 'rules', inputs: [], timeoutMin: 5, byName: { test: 'rules --filter {filter}', each: '{test}', join: '|' }, timeoutRetry: true };
    const rg = rulesGate({ engine: 'unity', repo: E.R, tip, lanes: lanesR, chain: () => ({ head: E.heads['feat/a'] }), cfg, root: S, useCache: false, run: fake, env: envOf() });
    const calls1 = calls.splice(0);
    const off = rulesGate({ engine: 'unity', repo: E.R, tip, lanes: lanesR, chain: () => ({ head: E.heads['feat/a'] }), cfg: { ...cfg, timeoutRetry: false }, root: S, useCache: false, run: fake, env: envOf() });
    await guard('3.20 (t11) R2 in the rules check: a batch red only by a time limit runs those tests once by name on the same tree; green there: the check is green (timeoutFlake names the test) with no narrowing; engines.<x>.timeoutRetry false: the old narrowing (the lane refused) (fails before this change: the check asked the target and narrowed)', () => [
      Boolean(rg.green) && rg.timeoutFlake?.join() === 'Game.Tests.Wait' && calls1.join() === 'full,names' && !off.green && !off.timeoutFlake && off.dropped?.length === 1,
      JSON.stringify({ rg, calls1, calls, off }).slice(0, 3000)]);
    calls.length = 0;
    const ahead = rulesGate({ engine: 'unity', repo: E.R, tip, lanes: lanesR, chain: () => ({ head: E.heads['feat/a'] }), cfg, root: S, useCache: false, run: fake, env: envOf(), batchOnly: true });
    const calls2 = calls.splice(0);
    const aheadNo = rulesGate({ engine: 'unity', repo: E.R, tip, lanes: lanesR, chain: () => ({ head: E.heads['feat/a'] }), cfg: { ...cfg, byName: undefined }, root: S, useCache: false, run: fake, env: envOf(), batchOnly: true });
    await guard('3.20 (t20) the check ahead (batch only) uses the same timeout-only retry: red only by a time limit, one by-name run of that test on the same tree, green there: the check ahead is green and names the timeout flake; without rules.byName it stays red as before (fails before this change: the check ahead was red on a timeout flake)', () => [
      ahead.ahead === 'pass' && ahead.green === E.heads['feat/a'] && ahead.timeoutFlake?.join() === 'Game.Tests.Wait' && calls2.join() === 'full,names' && aheadNo.ahead === 'red' && !aheadNo.timeoutFlake,
      JSON.stringify({ ahead, calls2, aheadNo }).slice(0, 2500)]);
    const two = [...lanesR, { task: 'T-002', branch: 'feat/b', head: E.heads['feat/b'] }];
    calls.length = 0;
    const sliced = rulesGate({ engine: 'unity', repo: E.R, tip, lanes: two, chain: (t, ls) => ({ head: ls[ls.length - 1]?.head || t }), cfg: { ...cfg, maxLanes: 1 }, root: S, useCache: false, run: fake, env: envOf() });
    await guard('3.20 (t21) a rules check in slices (rules.maxLanes 1): each slice and the whole-batch check retry the timeout-only red by name and pass; the sliced result is green and carries every slice\'s timeout flake, so the train notes them (fails before this change: the slices\' flakes were lost)', () => [
      Boolean(sliced.green) && sliced.sliced === 2 && !sliced.dropped.length && (sliced.timeoutFlake || []).length === 3 && sliced.timeoutFlake.every((t) => t === 'Game.Tests.Wait'),
      JSON.stringify({ sliced, calls }).slice(0, 2500)]);
  }
  // ---- R3 in the rules check: rules.quarantineFilter leaves quarantined tests out; their red judges no lane ----
  {
    reset();
    const q = await import(pathToFileURL(path.join(S, 'harness', 'engine-quarantine.mjs')).href);
    const er = await import(pathToFileURL(path.join(S, 'harness', 'engine-rules.mjs')).href);
    const qf = q.quarantineFilterOf({ term: 'FullyQualifiedName!={test}', join: '&', whole: '--filter "{terms}"' }).qf;
    const cmds = {
      shard: q.withQuarantine('dotnet test p.csproj --filter "Ns=A&Ns!=B"', 'Ns=A&Ns!=B', qf, ['Game.Tests.Q']),
      whole: q.withQuarantine('dotnet test p.csproj', '', qf, ['Game.Tests.Q', 'Game.Tests.R']),
      names: q.withQuarantine('dotnet test p.csproj --filter "FullyQualifiedName~X|FullyQualifiedName~Y"', 'FullyQualifiedName~X|FullyQualifiedName~Y', qf, ['Game.Tests.Q']),
      none: q.withQuarantine('dotnet test p.csproj', '', qf, []),
      bad: q.quarantineFilterOf({ term: 'x' }).errors.length,
    };
    await guard('3.20 (t17) rules.quarantineFilter: a shard with a filter gets "(filter)&FullyQualifiedName!=<test>", a run with no filter gets --filter "<terms>" appended, a by-name run keeps its names and leaves the test out too; no quarantined name: unchanged; a shape without {test} / {terms} is refused (fails before this change: the rules check ran quarantined tests)', () => [
      cmds.shard === 'dotnet test p.csproj --filter "(Ns=A&Ns!=B)&FullyQualifiedName!=Game.Tests.Q"' && cmds.whole === 'dotnet test p.csproj --filter "FullyQualifiedName!=Game.Tests.Q&FullyQualifiedName!=Game.Tests.R"'
        && cmds.names === 'dotnet test p.csproj --filter "(FullyQualifiedName~X|FullyQualifiedName~Y)&FullyQualifiedName!=Game.Tests.Q"' && cmds.none === 'dotnet test p.csproj' && cmds.bad === 1,
      JSON.stringify(cmds)]);
    const E = four();
    const sha = E.heads['feat/a'];
    const calls = path.join(T, 'rules-calls.txt');
    const rs = path.join(T, 'rules-stub.mjs');
    fs.writeFileSync(rs, `import fs from 'node:fs'; fs.appendFileSync(process.argv[2], JSON.stringify(process.argv.slice(3)) + '\\n'); console.log('Passed!');\n`);
    const at = new Date().toISOString();
    const entry = (t) => ({ test: t, by: 'owner', why: 'x', at, until: '2099-01-01T00:00:00.000Z' });
    setEngines({ unity: { quarantine: [entry('Game.Tests.Q')] } });
    const cfg = { command: `node "${fwd(rs)}" "${fwd(calls)}"`, inputs: [], timeoutMin: 2, quarantineFilter: qf };
    const logs = [];
    const runAt = () => er.runRulesAt({ engine: 'unity', repo: E.R, sha, cfg, root: S, env: envOf(), log: (m) => logs.push(m) });
    const callsN = () => { try { return fs.readFileSync(calls, 'utf8').trim().split('\n').filter(Boolean).map((l) => JSON.parse(l)); } catch { return []; } };
    const a1 = runAt();
    setEngines({ unity: { quarantine: [entry('Game.Tests.Q'), entry('Game.Tests.R')] } });
    const a2 = runAt();
    setEngines({ unity: { quarantine: [entry('Game.Tests.R')] } });
    const a3 = runAt();
    const c = callsN();
    await guard('3.20 (t18) the rules check run leaves the quarantined test out (its whole command gets --filter "FullyQualifiedName!=Game.Tests.Q") and keeps that green with the name it left out; a name ADDED later keeps the green (not run again); once Game.Tests.Q is LIFTED the green is stale: it runs again and the log says why (fails before this change: no filter, no such rule)', () => [
      a1.status === 'pass' && a1.excluded?.join() === 'Game.Tests.Q' && c[0]?.join(' ') === '--filter FullyQualifiedName!=Game.Tests.Q' && a2.cached === true && !a3.cached && c.length === 2
        && c[1]?.join(' ') === '--filter FullyQualifiedName!=Game.Tests.R' && logs.some((l) => /kept green was earned with Game\.Tests\.Q left out by the quarantine, now lifted: it runs again/.test(l)),
      JSON.stringify({ a1, a2, a3, c, logs: logs.slice(-6) }).slice(0, 3000)]);
    const tip = g(E.R, 'rev-parse', 'port/main').stdout.trim();
    const lanesR = [{ task: 'T-001', branch: 'feat/a', head: E.heads['feat/a'] }];
    const fakeOf = (failures) => (x) => (x.sha === tip ? { status: 'pass', why: 'green', ms: 1 } : { status: 'red', why: 'red', ms: 1, failures });
    const gate = (failures, trust) => er.rulesGate({ engine: 'unity', repo: E.R, tip, lanes: lanesR, chain: () => ({ head: sha }), cfg: { command: 'rules', inputs: [], timeoutMin: 5, quarantineTrustNames: trust }, root: S, useCache: false, run: fakeOf(failures), env: envOf() });
    const trusted = gate(['Game.Tests.R'], true);
    const untrusted = gate(['Game.Tests.R'], false);
    const mixed = gate(['Game.Tests.R', 'Game.Tests.Other'], false);
    await guard('3.20 (t19) the rules check judges a red as the land run does: red only on a quarantined test with quarantineTrustNames counts green (no lane refused); without it the red is judged by every name it gave; a mixed red is judged without the quarantined name (fails before this change: the quarantined red refused the lane)', () => [
      Boolean(trusted.green) && !trusted.dropped.length && untrusted.dropped.length === 1 && untrusted.dropped[0].failures.join() === 'Game.Tests.R'
        && mixed.dropped.length === 1 && mixed.dropped[0].failures.join() === 'Game.Tests.Other',
      JSON.stringify({ trusted, untrusted: untrusted.dropped, mixed: mixed.dropped }).slice(0, 3000)]);
    setEngines({});
  }
  // ---- R1: a red whose names the land script cannot be told: the old order, and status says why ----
  {
    reset();
    const E = four({ 'red-Bad;Name.txt': 'x\n' });
    const ctl = path.join(T, 'ctl-r1n');
    setEngines({ unity: cfgOf(E, ctl) });
    queue(E, Q);
    const a = train();
    const st = status();
    await guard('3.20 (t22) R1 when the failing name cannot be told by name (it holds ";"): no check of the target runs, the search goes on as before (T-002 handed back), and train status says "Last train\'s check of the target alone: not run: the red names no test the land script can run by name" (fails before this change: no such line)', () => [
      a.handed?.join() === 'T-002' && !probes(ctl).length && /Last train's check of the target alone: not run: the red names no test the land script can run by name/.test(st),
      JSON.stringify({ a, st: st.slice(-1000) }).slice(0, 2500)]);
  }
  // ---- R9 through the real detached check-ahead child ----
  {
    reset();
    const E = repo({ 'feat/fees': { 'src/Fees.cs': 'class Fees {}\n' }, 'feat/menu': { 'src/Menu.cs': 'class Menu {}\n' } });
    const rstub = path.join(T, 'rules-red.mjs');
    fs.writeFileSync(rstub, "console.log('Failed : Game.Tests.FeesTests.Pays'); console.log('1 test(s) failed'); process.exit(1);\n");
    setEngines({ unity: { land: 'node -e 0', target: 'port/main', cwd: fwd(E.R), rules: { test: `node "${fwd(rstub)}"` }, board: false } });
    const mach = path.join(T, 'machine-r9.json');
    fs.writeFileSync(mach, JSON.stringify({ os: 'linux', cores: { logical: 8 }, ram: { totalGb: 64, freeGb: 50 }, gpus: [], at: new Date().toISOString() }));
    const CH = `import { rulesConfig } from ${u('harness/engine-rules.mjs')}; import { aheadStart } from ${u('harness/rules-ahead.mjs')};
import { chainOnTarget } from ${u('harness/unity-train.mjs')}; import fs from 'node:fs'; import path from 'node:path'; import { spawnSync } from 'node:child_process';
const [repo] = process.argv.slice(2); const h = (r) => spawnSync('git', ['rev-parse', r], { cwd: repo, encoding: 'utf8' }).stdout.trim();
const root = process.cwd(); const tip = h('port/main');
const lanes = [{ task: 'T-021', branch: 'feat/fees', head: h('feat/fees') }, { task: 'T-022', branch: 'feat/menu', head: h('feat/menu') }];
const cfg = rulesConfig('unity', { root, repo, ref: 'port/main' });
const next = chainOnTarget(repo, tip, lanes, 'r9', 'unity').head;
const m = aheadStart({ root, engine: 'unity', repo, target: 'port/main', head: tip, next, lanes, cfg, from: [repo], extraFrom: [], train: 'TR-9', landLabel: 'none' });
const f = path.join(root, '.studio', 'engine', 'unity-rules-ahead.json'); const j = JSON.parse(fs.readFileSync(f, 'utf8')); j.verdict = 'kept'; fs.writeFileSync(f, JSON.stringify(j));
const outF = path.join(root, '.studio', 'engine', 'unity-rules-ahead-out.json');
for (const t = Date.now(); Date.now() - t < 120000;) { try { if (JSON.parse(fs.readFileSync(outF, 'utf8')).state === 'done' || JSON.parse(fs.readFileSync(outF, 'utf8')).state === 'not-started') break; } catch {} Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 200); }
console.log(JSON.stringify({ pid: m.pid, out: JSON.parse(fs.readFileSync(outF, 'utf8')) }));`;
    const cf = path.join(S, '.probe-320t-r9.mjs');
    fs.writeFileSync(cf, CH);
    const rr = spawnSync(process.execPath, [cf, E.R], { windowsHide: true, cwd: S, env: envOf({ STUDIO_MACHINE_SCAN: '', STUDIO_TEST_MACHINE: mach, STUDIO_HEAVY_RAM_FLOOR_GB: '1' }), encoding: 'utf8', timeout: 180000 });
    const res = (() => { try { return JSON.parse(String(rr.stdout).trim().split('\n').pop()); } catch { return { _raw: out(rr).slice(-1500) }; } })();
    const last = readJ('.studio/engine/unity-ahead-last.json');
    const st = status();
    await guard('3.20 (t23) R9 through the real detached check-ahead child: its rules run is red on Game.Tests.FeesTests.Pays; its state names the failing test and the tied lane (T-021 changes src/Fees.cs), its last outcome keeps them, one rules_ahead_red event, and train status says "Check ahead red ... most likely tied: T-021" (fails before this change: the child kept only "red")', () => [
      res.out?.state === 'done' && res.out.status === 'red' && res.out.failures?.join() === 'Game.Tests.FeesTests.Pays' && res.out.tied?.map((t) => t.task).join() === 'T-021'
        && last?.red?.tied?.[0]?.task === 'T-021' && evs(/^task\.train\.unity\.rules_ahead_red$/).length === 1 && /Check ahead red \([^)]*train TR-9\): the check ahead of T-021, T-022 was red on Game\.Tests\.FeesTests\.Pays; most likely tied: T-021/.test(st),
      JSON.stringify({ res, last, st: st.slice(-800) }).slice(0, 3000)]);
    setEngines({});
  }
  // ---- R9: the check ahead names what failed and the lanes tied to it ----
  {
    const E = repo({ 'feat/fees': { 'src/Fees.cs': 'class Fees {}\n' }, 'feat/menu': { 'src/Menu.cs': 'class Menu {}\n' } });
    const tip = g(E.R, 'rev-parse', 'port/main').stdout.trim();
    const lanesR = [{ task: 'T-011', branch: 'feat/fees', head: E.heads['feat/fees'] }, { task: 'T-012', branch: 'feat/menu', head: E.heads['feat/menu'] }];
    const { rulesGate } = await import(pathToFileURL(path.join(S, 'harness', 'engine-rules.mjs')).href);
    const ra = await import(pathToFileURL(path.join(S, 'harness', 'rules-ahead.mjs')).href);
    const { tiesOf } = await import(pathToFileURL(path.join(S, 'harness', 'unity-train.mjs')).href);
    const fake = () => ({ status: 'red', why: 'red', ms: 1, failures: ['Game.Tests.FeesTests.Pays'] });
    const rg = rulesGate({ engine: 'unity', repo: E.R, tip, lanes: lanesR, chain: () => ({ head: E.heads['feat/menu'] }), cfg: { command: 'rules', inputs: [], timeoutMin: 5 }, root: S, useCache: false, run: fake, env: envOf(), batchOnly: true });
    const red = ra.aheadTies({ repo: E.R, tip, lanes: lanesR, failures: rg.failures || [], cfg: {}, tiesOf, train: 'TR-1', tasks: ['T-011', 'T-012'] });
    fs.mkdirSync(path.join(S, '.studio', 'engine'), { recursive: true });
    fs.writeFileSync(path.join(S, '.studio', 'engine', 'unity-ahead-last.json'), JSON.stringify({ at: red.at, train: 'TR-1', outcome: 'red', why: '', red }));
    const st = status();
    await guard('3.20 (t16) R9: a red check ahead (batch only) returns its failing tests; the lanes tied to them by the blame rules are named (T-011 changes src/Fees.cs, the class under Game.Tests.FeesTests; T-012 is not), and train status says "Check ahead red ... on Game.Tests.FeesTests.Pays; most likely tied: T-011" so a person can act before the batch starts (fails before this change: the status named no test)', () => [
      rg.ahead === 'red' && rg.failures?.join() === 'Game.Tests.FeesTests.Pays' && red.tied.map((t) => t.task).join() === 'T-011'
        && /Check ahead red \([^)]*train TR-1\): the check ahead of T-011, T-012 was red on Game\.Tests\.FeesTests\.Pays; most likely tied: T-011 \(Game\.Tests\.FeesTests\.Pays; /.test(st),
      JSON.stringify({ rg, red, st: st.slice(-1200) }).slice(0, 3000)]);
  }

  try { fs.rmSync(S, { recursive: true, force: true, maxRetries: 8, retryDelay: 500 }); } catch { /* the sweep */ }
  try { fs.rmSync(T, { recursive: true, force: true, maxRetries: 8, retryDelay: 500 }); } catch { /* the sweep */ }
}
