/**
 * qa/selftest-331e.mjs — 3.31 (e): a red with many failing tests. Owners also by the files a failure's own words name
 * (stackOwners, unity-gate failurePaths), every failing test judged (200 at most), no whole-batch retry of a broad red
 * that cannot be run by name (nextStep retryMaxFailures), and a partly owned red's owners leave first. Stand-ins as
 * qa/selftest-330t.mjs: a "test" is tests/<Class>.cs; "red-if: <file>[~<word>]" makes it fail, "stack: <files>" are the
 * files its stack trace names, "name: <suffix>" ends its name.
 */
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { pathToFileURL } from 'node:url';
import { eventsOf as eventsFileOf, eventTypesOf, fileUrlOf, fwd, gEnvOf, gitUserCrlfOf, guardCap3000Of, out, readRunsJsonl as runsOf, writeIn as write } from './kit.mjs';

export async function selftest331E({ dir, report, tmpRoot }) {
  const ident = { GIT_AUTHOR_NAME: 't', GIT_AUTHOR_EMAIL: 't@example.invalid', GIT_COMMITTER_NAME: 't', GIT_COMMITTER_EMAIL: 't@example.invalid' };
  const g = gitUserCrlfOf(gEnvOf(ident));
  const guard = guardCap3000Of(report);
  const T = path.join(tmpRoot, `s331e-${process.pid}`);
  fs.mkdirSync(T, { recursive: true });
  const J = (x) => JSON.stringify(x).slice(0, 2800);

  // ================= the pure rules =================
  const steps = await import(pathToFileURL(path.join(dir, 'harness', 'engine-steps.mjs')).href);
  const gate = await import(pathToFileURL(path.join(dir, 'harness', 'unity-gate.mjs')).href);
  const L4 = ['A', 'B', 'C', 'D'];
  const many = (n, suffix = '("a,b")') => Array.from({ length: n }, (_, i) => `Game.Tests.W${i + 1}Tests.Run${suffix}`);
  const red = (failures) => ({ kind: 'land', group: L4, status: 'red', failures });
  const step = (F, o = {}) => { const s = steps.nextStep({ lanes: L4, results: [red(F)], stageRetry: true, ...o }); return `${s.step}${s.step === 'retry' ? `:${s.run}` : ''}`; };
  // [failures, options, expected step]: the retry "before anyone is blamed" is for a few failures, or for any that run by name.
  const table = [
    [many(2), {}, 'retry:complete'], [many(5), {}, 'retry:complete'], [many(6), {}, 'ties'], [many(60), {}, 'ties'],
    [many(60, ''), {}, 'ties'], [many(6, ''), {}, 'retry:name'], [many(50, ''), {}, 'retry:name'], [[], {}, 'retry:complete'],
    [many(6), { retryMaxFailures: 10 }, 'retry:complete'], [many(1), { retryMaxFailures: 0 }, 'ties'], [many(6), { retryMaxFailures: 'x' }, 'ties'],
    [many(5), { retryMaxFailures: null }, 'retry:complete'], [many(2), { stageRetry: false }, 'ties'],
  ];
  const rows = table.map(([F, o, want]) => ({ n: F.length, o, want, got: step(F, o) }));
  await guard('3.31 (e5) nextStep\'s retry rule, a table: a red with more than engines.<x>.retryMaxFailures (default 5; not a whole number at least 0: 5) failing tests that cannot be run by name (unsafe names, or more than 50) gets no whole-batch retry and goes to the step that followed it ("ties": the evidence, the suspect, the search); 5 or fewer, or names safe to run (a retry by name), or no names: the retry as before; no stage retry: never (fails before this change: every such red was retried whole)', () => [
    rows.every((r) => r.got === r.want), J(rows.filter((r) => r.got !== r.want))]);

  const v = steps.ownVerdict({ tests: ['X', 'Y', 'Z'], owners: { X: ['B'], Y: ['C'], Z: [] }, lanes: L4 });
  const capT = Array.from({ length: 201 }, (_, i) => `K${i}`);
  const vc = steps.ownVerdict({ tests: capT, owners: Object.fromEntries(capT.map((t) => [t, ['C']])), lanes: L4 });
  const v200 = steps.ownVerdict({ tests: capT.slice(0, 200), owners: Object.fromEntries(capT.map((t) => [t, ['C']])), lanes: L4 });
  const part = steps.nextStep({ lanes: L4, results: [red(['X', 'Y', 'Z'])], ownTestsRed: 'hold', owners: { X: ['B'], Y: ['C'], Z: [] }, ties: null, stageRetry: true });
  const hunt = steps.nextStep({ lanes: L4, results: [red(['X', 'Z'])], ownTestsRed: 'hunt', owners: { X: ['B'], Z: [] }, ties: null, stageRetry: true });
  await guard('3.31 (e4) ownVerdict: 201 failing tests all owned by one lane is not unique and nobody leaves (over the cap of 200); 200 is unique; a partly owned red (X by B, Y by C, Z by nobody): not unique, B and C leave (byOwner B 1, C 1) and nextStep says "own" for them with A and D the next round; "hunt": the retry as before (fails before this change: the cap and the partly owned leave did not exist)', () => [
    !vc.unique && !vc.leave?.length && vc.byOwner?.C === 201 && v200.unique && v200.leave?.join() === 'C' && !v.unique && v.leave?.join() === 'B,C' && J(v.byOwner) === '{"B":1,"C":1}'
      && part.step === 'own' && part.lanes.join() === 'B,C' && part.rounds[0].join() === 'A,D' && hunt.step === 'retry',
    J({ vc: { ...vc, lanes: vc.lanes, byOwner: vc.byOwner }, v200: v200.unique, v, part, hunt })]);

  const dotnet = ['  Failed Game.Tests.P.Run [3 ms]', '  Error Message:', '   Expected: 1 But was: 2', '  Stack Trace:', '     at Game.Lib.Z.Check() in C:\\gw\\lib\\Z.cs:line 7', '     at Game.Tests.P.Run() in C:\\gw\\tests\\P.cs:line 3',
    '  Passed Game.Tests.Q.Run [1 ms]', '   at Game.Lib.Y() in /gw/lib/Y.cs:4', '1) Failed : Game.Tests.R.Run', '  at Game.A.B () [0x0] in /gw/a/b/c.cs:1', '  at x in /gw/a/d.cs:2', '  at x in /gw/a/e.cs:3', '  at x in /gw/a/f.cs:4', '  Failed Game.Tests.L.Run [1 ms]'].join('\r\n');
  const xml = '<test-run><test-case fullname="Game.Tests.S.Run(&quot;a,b&quot;)" result="Passed" /><test-case fullname="Game.Tests.U.Run(&quot;a,b&quot;)" result="Failed"><failure><message><![CDATA[boom]]></message><stack-trace><![CDATA[at Game.View.Check () [0x00012] in /gw/src/View.cs:12\n]]></stack-trace></failure></test-case></test-run>';
  let fp = {}; let so = {};
  try { fp = gate.failurePaths(`${dotnet}\n${xml}`); so = steps.stackOwners({ paths: { P: fp['Game.Tests.P.Run'], R: fp['Game.Tests.R.Run'], U: fp['Game.Tests.U.Run("a,b")'] }, changed: { A: ['lib/Z.cs', 'a/f.cs'], B: ['LIB/z.cs'], C: ['src/View.cs', 'a/b/c.cs'], D: ['tests/P.cs'] } }) } catch (e) { fp = { error: String(e.message) }; }
  await guard('3.31 (e3) the files a failure names: dotnet test\'s stack lines (Windows paths), NUnit console lines and a results file\'s <test-case> body (not a passed test\'s lines, nor a results file\'s lines under the last failed line, at most 3 per test); a file two lanes change (lib/Z.cs: A, and B by letter case) owns nothing, the next file does (tests/P.cs: D); a 4th file is not read (a/f.cs) (fails before this change: no failurePaths, no stackOwners)', () => [
    J(fp['Game.Tests.P.Run']) === '["C:/gw/lib/Z.cs","C:/gw/tests/P.cs"]' && fp['Game.Tests.R.Run']?.length === 3 && J(fp['Game.Tests.U.Run("a,b")']) === '["/gw/src/View.cs"]' && !fp['Game.Tests.Q.Run'] && !fp['Game.Tests.L.Run'] && !fp['Game.Tests.S.Run("a,b")']
      && J(so) === '{"P":["D"],"R":["C"],"U":["C"]}',
    J({ fp, so })]);

  // ================= a stand-in studio =================
  const clean = {};
  for (const k of Object.keys(process.env)) if (/^(CLAUDE|CODEX|CURSOR|AIDER|GEMINI|STUDIO_|AGENT_|AI_AGENT|ANTHROPIC|OPENAI)/i.test(k)) clean[k] = '';
  if (process.platform === 'win32') for (const k of Object.keys(process.env)) if (/^(SystemRoot|windir|SystemDrive|ComSpec|PATHEXT|PATH|TEMP|TMP|USERPROFILE|APPDATA|LOCALAPPDATA|ProgramData|ALLUSERSPROFILE|PUBLIC|ProgramFiles|ProgramFiles\(x86\)|ProgramW6432|CommonProgramFiles|CommonProgramW6432|PSModulePath|PROCESSOR_ARCHITECTURE|NUMBER_OF_PROCESSORS|OS|COMPUTERNAME|HOMEDRIVE|HOMEPATH|USERNAME)$/i.test(k)) clean[k] = process.env[k];
  const base = {
    // 3.50 (c): STUDIO_GUILTY_LANE and STUDIO_STORM_GUARD off: this unit tests the owner hold and its cap of 200 before those switches (units 341b and 340* cover them on).
    ...clean, ...ident, STUDIO_GUILTY_LANE: 'off', STUDIO_STORM_GUARD: 'off', STUDIO_REFILL_WAKE: 'off', STUDIO_TASK_BUDGET: 'off', STUDIO_GATE_SLOTS: '0', STUDIO_WATCHDOG: 'off', STUDIO_VERIFY_DETACH: 'off', STUDIO_HOOKS_CHECK: 'off',
    STUDIO_MACHINE_SCAN: 'off', STUDIO_RAM_FLOOR_GB: '0', STUDIO_UNITY_MIN_FREE_GB: '0', STUDIO_HEAVY_POLL_MS: '100', STUDIO_HEAVY_WAIT_MIN: '1', STUDIO_HEAVY_PROGRAMS: 'off', STUDIO_CPU_PROBE: 'off',
    STUDIO_HEAVY_SLOTS: '1', STUDIO_ENGINE_SLOTS: '1', STUDIO_UNITY_TRAIN_RETRIES: '0', STUDIO_UNITY_TRAIN_RETRY_MIN: '0', STUDIO_VISUAL_GATE: 'off', STUDIO_REACHABILITY: 'off',
    STUDIO_ENGINE_KILLED_RETRY_SEC: '0', STUDIO_UNITY_EDITMODE_PLAN: 'off', STUDIO_ENGINE_FULL_LAND_HOURS: 'off', STUDIO_DISK_MIN_FREE_GB: '0',
    STUDIO_OWNER_KEY: path.join(tmpRoot, `no-owner-key-331e-${process.pid}.pem`), CI: '', GITHUB_ACTIONS: '', NODE_OPTIONS: '', npm_lifecycle_event: '',
  };
  const S = path.join(tmpRoot, `331e-studio-${process.pid}`);
  fs.cpSync(dir, S, { recursive: true, filter: (src) => !/[\\/](\.git|\.lanes|node_modules)$/.test(src) });
  for (const x of ['.studio', 'studio/beta.json', 'studio/task-holds.json', 'studio/engine', 'studio/game.json', 'studio/mode.json']) fs.rmSync(path.join(S, x), { recursive: true, force: true });
  fs.mkdirSync(path.join(S, '.studio'), { recursive: true });
  const setEngines = (engines) => write(S, 'studio/game.json', `${JSON.stringify({ engines }, null, 2)}\n`);
  setEngines({});
  g(S, 'init', '-q', '-b', 'main'); g(S, 'add', '-A'); g(S, 'commit', '-qm', 'studio', '--no-verify');
  const evFile = path.join(S, '.studio', 'events-331e.jsonl');
  const envOf = (extra = {}) => ({ ...base, AGENT_EVENTS_FILE: evFile, STUDIO_MAIN_ROOT: S, ...extra });
  const evs = eventTypesOf(eventsFileOf(evFile));
  const u = fileUrlOf(S);
  const trainFile = path.join(S, '.probe-331e.mjs');
  fs.writeFileSync(trainFile, `import { runUnityTrain } from ${u('harness/unity-train.mjs')};
const handed = []; const logs = [];
const r = await runUnityTrain({ root: process.cwd(), log: (m) => logs.push(String(m)), deps: { handBack: (lane, note, o) => handed.push({ task: lane.task, cause: o?.cause || null }) } });
console.log(JSON.stringify({ ok: r.ok, landed: r.landed, dropped: (r.dropped || []).map((d) => d.task), held: (r.held || []).filter((h) => h.at === 'own').map((h) => h.task), handed, logs }));`);
  const parse = (txt) => { const l = String(txt || '').split('\n').filter((x) => x.startsWith('{')).pop(); try { return JSON.parse(l); } catch { return { _raw: String(txt).slice(-2500) }; } };
  const brief = (a) => ({ landed: a?.landed, dropped: a?.dropped, held: a?.held, handed: a?.handed, raw: a?._raw, logs: (a?.logs || []).filter((l) => /owner|red in|retry|leave|held|not safe/.test(l)).slice(-6).map((l) => l.slice(0, 300)) });
  const train = () => { const r = spawnSync(process.execPath, [trainFile], { windowsHide: true, cwd: S, env: envOf(), encoding: 'utf8', timeout: 300000 }); return parse(r.stdout) || { _raw: out(r) }; };
  const reset = () => { for (const x of ['train', 'engine', 'gates', 'tmp', 'locks', 'heavy']) fs.rmSync(path.join(S, '.studio', x), { recursive: true, force: true }); fs.rmSync(path.join(S, 'studio', 'task-holds.json'), { force: true }); fs.writeFileSync(evFile, ''); };

  // The land stub: merges the branches, runs every tests/<Class>.cs, prints "Failed : <name>"; with a results folder it writes an
  // NUnit file there whose stack traces name the "stack:" files (as absolute paths in the gate worktree), else it prints them.
  const stub = path.join(T, 'land-stub.mjs');
  fs.writeFileSync(stub, `import fs from 'node:fs'; import path from 'node:path'; import { spawnSync } from 'node:child_process';
const [gw, ctl, resDir, ...srcs] = process.argv.slice(2);
const E = process.env;
const git = (...a) => spawnSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@example.invalid', ...a], { cwd: gw, encoding: 'utf8', windowsHide: true });
const before = git('rev-parse', 'HEAD').stdout.trim();
const rec = { srcs, probe: E.STUDIO_LAND_PROBE ?? null, named: E.STUDIO_LAND_RETRY_TESTS || null };
const done = (code) => { fs.appendFileSync(ctl + '-runs.jsonl', JSON.stringify({ ...rec, code }) + '\\n'); if (code === 2) process.exit(2); process.exitCode = code; }; // a pipe: exit() would drop the lines still queued
for (const s of srcs) if (git('merge', '-q', '--no-ff', '-m', 'land ' + s, 'refs/heads/' + s).status !== 0) { git('merge', '--abort'); git('reset', '-q', '--hard', before); done(2); }
const named = E.STUDIO_LAND_RETRY_TESTS ? E.STUDIO_LAND_RETRY_TESTS.split(';') : null;
if (E.STUDIO_LAND_PROBE === '1') console.log('[land-probe] honoured');
const files = git('ls-tree', '-r', '--name-only', 'HEAD').stdout.split('\\n').map((x) => x.trim()).filter(Boolean);
const read = (f) => { try { return fs.readFileSync(path.join(gw, f), 'utf8'); } catch { return ''; } };
const tests = files.filter((f) => /^tests\\/\\w+\\.cs$/.test(f)).map((f) => { const t = read(f); const r = /red-if:\\s*([^~\\s]+)(?:~(\\S+))?/.exec(t); return { name: 'Game.Tests.' + /class\\s+(\\w+)/.exec(t)[1] + '.Run' + ((/name:\\s*(\\S+)/.exec(t) || [])[1] || ''), stack: ((/stack:\\s*(\\S+)/.exec(t) || [])[1] || '').split(',').filter(Boolean), red: Boolean(r && files.includes(r[1]) && (!r[2] || read(r[1]).includes(r[2]))) }; });
const fails = tests.filter((t) => t.red && (!named || named.includes(t.name)));
rec.fails = fails.length; rec.lanes = files.filter((f) => /^lane-\\w+\\.txt$/.test(f)).map((f) => f.slice(5, -4));
const frames = (t) => t.stack.map((f, i) => '  at Game.Code.Step' + i + ' () [0x00012] in ' + path.join(gw, f) + ':' + (10 + i));
const esc = (x) => x.replace(/&/g, '&amp;').replace(/"/g, '&quot;').replace(/</g, '&lt;');
if (resDir !== '-' && fails.length) { fs.mkdirSync(resDir, { recursive: true }); fs.writeFileSync(path.join(resDir, 'TestResults.xml'), '<test-run>' + fails.map((t) => '<test-case fullname="' + esc(t.name) + '" result="Failed"><failure><message><![CDATA[Expected: 1  But was: 2]]></message><stack-trace><![CDATA[' + frames(t).join('\\n') + ']]></stack-trace></failure></test-case>').join('') + '</test-run>'); }
for (const t of fails) console.log(['Failed : ' + t.name, '  Expected: 1  But was: 2', ...(resDir === '-' ? frames(t) : [])].join('\\n'));
if (E.STUDIO_LAND_RESULT) fs.writeFileSync(E.STUDIO_LAND_RESULT, JSON.stringify({ gates: { play: { status: fails.length ? 'fail' : 'pass', seconds: 1 } } }));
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
  const Q4 = [['T-001', 'feat/a'], ['T-002', 'feat/b'], ['T-003', 'feat/c'], ['T-004', 'feat/d']];
  const putQueue = (E) => { fs.mkdirSync(path.join(S, '.studio', 'train'), { recursive: true }); fs.writeFileSync(path.join(S, '.studio', 'train', 'unity-queue.json'), JSON.stringify(Q4.map(([task, branch], i) => ({ task, agent: `porter-${i}`, branch, head: E.heads[branch], at: new Date(Date.now() + i).toISOString() })))); };
  const cfgOf = (E, ctl, res = null, extra = {}) => ({ land: `node "${fwd(stub)}" "${fwd(E.GW)}" "${fwd(ctl)}" "${res ? fwd(res) : '-'}" {branch}`, target: 'port/main', cwd: fwd(E.R), gateWorktree: fwd(E.GW), timeoutMin: 5, rules: false, batchMax: 12, landProbe: true, board: false, ...(res ? { results: [`${fwd(res)}/TestResults*.xml`] } : {}), ...extra });
  const testFiles = (prefix, n, body) => Object.fromEntries(Array.from({ length: n }, (_, i) => [`tests/${prefix}${i + 1}Tests.cs`, `class ${prefix}${i + 1}Tests {}\n${body(`tests/${prefix}${i + 1}Tests.cs`)}`]));
  const run = (lanes, onTarget, ctlName, { res = false, extra = {} } = {}) => {
    reset();
    const E = repo(Object.fromEntries(Object.entries(lanes).map(([br, fs]) => [br, { ...fs, [`lane-${br.slice(5)}.txt`]: 'x\n' }])), onTarget);
    const ctl = path.join(T, ctlName);
    setEngines({ unity: cfgOf(E, ctl, res ? path.join(T, `res-${ctlName}`) : null, extra) });
    putQueue(E);
    const a = train();
    return { a, runs: runsOf(ctl), rd: evs(/^task\.train\.unity\.red$/), retry: evs(/^task\.train\.unity\.retry$/) };
  };
  const sorted = (x) => (x || []).slice().sort().join();

  // ---- e1: the studio's case in small (stack traces from the NUnit results file) ----
  {
    const onTarget = { 'src/View.cs': 'ok\n', ...testFiles('V', 8, (f) => `// red-if: src/View.cs~broken\n// stack: src/View.cs,${f}\n`) };
    const x = run({ 'feat/a': { 'a.txt': 'a\n' }, 'feat/b': { 'src/View.cs': 'broken\n' }, 'feat/c': testFiles('C', 4, (f) => `// red-if: ${f}\n// stack: ${f}\n`), 'feat/d': { 'd.txt': 'd\n' } }, onTarget, 'ctl-e1', { res: true });
    const m = x.rd[0]?.meta || {};
    await guard('3.31 (e1) a batch of 4, 12 failing tests: 8 by one assert whose stack trace (in the results file) names src/View.cs, which only T-002 changes, and 4 of T-003\'s own new tests: ONE red event (failed 12, byOwner T-002 8 / T-003 4, unique true, "12 of 12 failing tests are owned by"), T-002 and T-003 leave held, T-001 and T-004 land on the next run, no retry (fails before this change: not unique, the whole batch ran again)', () => [
      x.rd.length === 1 && m.failed === 12 && J(m.byOwner) === '{"T-002":8,"T-003":4}' && m.unique === true && /12 of 12 failing tests are owned by T-002 \(8\), T-003 \(4\)/.test(x.rd[0].msg)
        && sorted(x.a.held) === 'T-002,T-003' && sorted(x.a.landed) === 'T-001,T-004' && !x.a.dropped?.length && x.runs.length === 2 && x.runs[1].code === 0 && x.runs[1].lanes?.join() === 'a,d' && !x.retry.length
        && x.a.handed?.every((h) => h.cause === 'own-tests'),
      J({ a: brief(x.a), runs: x.runs, rd: x.rd.map((e) => ({ msg: e.msg, meta: { ...e.meta, owners: undefined } })), retry: x.retry.length })]);
  }
  // ---- e2: a broad red nobody owns, names not safe on a command line ----
  const broad = (n, ctlName) => run({ 'feat/a': { 'a.txt': 'a\n' }, 'feat/b': { 'src/break.txt': 'x\n' }, 'feat/c': { 'c.txt': 'c\n' }, 'feat/d': { 'd.txt': 'd\n' } }, testFiles('W', n, () => '// red-if: src/break.txt\n// name: ("a,b")\n'), ctlName);
  {
    const x = broad(60, 'ctl-e2');
    const m = x.rd[0]?.meta || {};
    await guard('3.31 (e2) 60 failing tests nobody owns whose names are not safe on a command line, red in play: the red event says failed 60, unique false; no retry of the whole batch: the next run is a part of the batch (the step that followed the retry before: the ties, then the search), T-002 is handed back and the other three land (fails before this change: "land run again (red in play)" with all 4)', () => [
      m.failed === 60 && m.unique === false && J(m.byOwner) === '{}' && !x.retry.length && x.runs.length >= 2 && x.runs[1].lanes?.length < 4
        && sorted(x.a.dropped) === 'T-002' && sorted(x.a.landed) === 'T-001,T-003,T-004',
      J({ a: brief(x.a), runs: x.runs.map((r) => ({ lanes: r.lanes, code: r.code, fails: r.fails })), m: { ...m, owners: undefined, tests: m.tests?.length }, retry: x.retry.length })]);
    const y = broad(2, 'ctl-e2b');
    await guard('3.31 (e2b) the same with 2 such failures: the retry as before, one more run of all 4 (complete: the names cannot be told), then the search; T-002 handed back, three land (fails before this change: never, this is the old behaviour kept)', () => [
      y.retry.length === 1 && y.runs[1]?.lanes?.length === 4 && !y.runs[1].named && sorted(y.a.dropped) === 'T-002' && sorted(y.a.landed) === 'T-001,T-003,T-004',
      J({ a: brief(y.a), runs: y.runs.map((r) => ({ lanes: r.lanes, code: r.code, named: r.named })), retry: y.retry.length })]);
  }
  // ---- e4: over the cap ----
  {
    const x = run({ 'feat/a': { 'a.txt': 'a\n' }, 'feat/b': { 'b.txt': 'b\n' }, 'feat/c': testFiles('K', 201, (f) => `// red-if: ${f}\n`), 'feat/d': { 'd.txt': 'd\n' } }, {}, 'ctl-e4');
    const m = x.rd[0]?.meta || {};
    await guard('3.31 (e4b) 201 failing tests, all T-003\'s own: over the cap of 200 the red event says failed 201, unique false, its tests list stays at 40 and the message says ownership is not judged; nobody is held for it, there is no whole-batch retry, and the evidence step hands T-003 back (fails before this change: the first 40 were all owned, so "unique")', () => [
      m.failed === 201 && m.unique === false && m.tests?.length === 40 && /201 failing tests, more than 200: ownership is not judged/.test(x.rd[0]?.msg || '') && !x.a.held?.length && !x.retry.length
        && sorted(x.a.dropped) === 'T-003' && sorted(x.a.landed) === 'T-001,T-002,T-004',
      J({ a: brief(x.a), runs: x.runs.map((r) => ({ lanes: r.lanes, code: r.code })), m: { ...m, owners: undefined, tests: m.tests?.length }, msg: x.rd[0]?.msg, retry: x.retry.length })]);
  }
  // ---- e6: a partly owned red (stack traces printed in the output) ----
  {
    const onTarget = { 'src/View.cs': 'ok\n', ...testFiles('V', 3, (f) => `// red-if: src/View.cs~broken\n// stack: src/View.cs,${f}\n`), 'tests/OldTests.cs': 'class OldTests {}\n// red-if: src/break.txt\n' };
    const x = run({ 'feat/a': { 'a.txt': 'a\n' }, 'feat/b': { 'src/View.cs': 'broken\n' }, 'feat/c': { 'c.txt': 'c\n' }, 'feat/d': { 'src/break.txt': 'x\n' } }, onTarget, 'ctl-e6');
    const m = x.rd[0]?.meta || {};
    await guard('3.31 (e6) a partly owned red: 3 failures name src/View.cs (only T-002 changes it), 1 (the target\'s own test, broken by T-004) names no file: T-002 leaves at once (held, own-tests, "3 of 4 failing tests are owned by T-002 (3)"), the next run of the other three is judged again by itself: T-004 handed back for it, T-001 and T-003 land (fails before this change: no owner by the stack, the retry and search with all four)', () => [
      m.failed === 4 && m.unique === false && J(m.byOwner) === '{"T-002":3}' && /3 of 4 failing tests are owned by T-002 \(3\): they leave the batch.*the other 1 are judged by the next run/.test(x.rd[0]?.msg || '')
        && x.a.held?.join() === 'T-002' && x.runs[1]?.lanes?.join() === 'a,c,d' && sorted(x.a.dropped) === 'T-004' && sorted(x.a.landed) === 'T-001,T-003'
        && x.a.handed?.find((h) => h.task === 'T-002')?.cause === 'own-tests',
      J({ a: brief(x.a), runs: x.runs.map((r) => ({ lanes: r.lanes, code: r.code, fails: r.fails })), rd: x.rd.map((e) => ({ msg: e.msg, failed: e.meta.failed, byOwner: e.meta.byOwner })) })]);
  }

  try { fs.rmSync(S, { recursive: true, force: true, maxRetries: 8, retryDelay: 500 }); } catch { /* the sweep */ }
  try { fs.rmSync(T, { recursive: true, force: true, maxRetries: 8, retryDelay: 500 }); } catch { /* the sweep */ }
}
