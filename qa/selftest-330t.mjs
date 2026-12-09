/**
 * qa/selftest-330t.mjs — 3.30 (t): a red on a lane's own new tests ends in minutes. The pure step (engine-steps.mjs
 * ownVerdict, nextStep 'owners' / 'own') is checked directly; a stand-in studio (a made-up repo, a land stub and a
 * rules stub) drives real trains. A "test" is tests/<Class>.cs declaring `class <Class>`; its name is
 * Game.Tests.<Class>.Run, and it fails when the file its "red-if:" names is in the tree.
 */
import fs from 'node:fs';
import path from 'node:path';
import { spawn, spawnSync } from 'node:child_process';
import { pathToFileURL } from 'node:url';
import { eventsOf as eventsFileOf, eventTypesOf, fileUrlOf, fwd, gEnvOf, gitUserCrlfOf, guardCap3000Of, out, readRunsJsonl as runsOf, writeIn as write } from './kit.mjs';

export async function selftest330T({ dir, report, tmpRoot }) {
  const ident = { GIT_AUTHOR_NAME: 't', GIT_AUTHOR_EMAIL: 't@example.invalid', GIT_COMMITTER_NAME: 't', GIT_COMMITTER_EMAIL: 't@example.invalid' };
  const g = gitUserCrlfOf(gEnvOf(ident));
  const guard = guardCap3000Of(report);
  const T = path.join(tmpRoot, `s330t-${process.pid}`);
  fs.mkdirSync(T, { recursive: true });

  // ================= t7: the pure step =================
  const { nextStep, ownVerdict, bisectPlan } = await import(pathToFileURL(path.join(dir, 'harness', 'engine-steps.mjs')).href);
  const L4 = ['A', 'B', 'C', 'D'];
  const red = (failures, extra = {}) => ({ kind: 'land', group: L4, status: 'red', failures, ...extra });
  const own = { X: ['B'], Y: ['D'] };
  const p = {
    ask: nextStep({ lanes: L4, results: [red(['X', 'Y'])], ownTestsRed: 'hold', byNameOk: true, targetCheck: true }),
    hold: nextStep({ lanes: L4, results: [red(['X', 'Y'])], ownTestsRed: 'hold', owners: own, ties: null, byNameOk: true, targetCheck: true }),
    part: nextStep({ lanes: L4, results: [red(['X', 'Z'])], ownTestsRed: 'hold', owners: { X: ['B'], Z: [] }, ties: null, byNameOk: true, targetCheck: true }),
    decided: nextStep({ lanes: L4, results: [red(['X', 'Z'])], ownTestsRed: 'hold', owners: { X: ['B'], Z: [] }, hold: ['C', 'Q'], ties: null, byNameOk: true }),
    one: nextStep({ lanes: ['A'], results: [{ kind: 'land', group: ['A'], status: 'red', failures: ['X'] }], ownTestsRed: 'hold', owners: { X: ['A'] }, byNameOk: true }),
    compile: nextStep({ lanes: L4, results: [red(['X'], { compileOnly: true })], ownTestsRed: 'hold', byNameOk: true }),
    later: nextStep({ lanes: L4, results: [red(['X']), { kind: 'probe', group: [], status: 'pass', failures: [], check: true, byName: true }], ownTestsRed: 'hold', ties: null, byNameOk: true, targetCheck: true }),
    off: nextStep({ lanes: L4, results: [red(['X', 'Y'])], ties: null, byNameOk: true, targetCheck: true }),
    v: ownVerdict({ tests: ['X', 'Y'], owners: { X: ['B', 'Q'], Y: ['D'] }, lanes: L4 }),
  };
  await guard('3.30 (t7) nextStep with ownTestsRed: a round\'s opening red asks for its owners first; every failing test owned and "hold": "own" (those lanes leave, the rest are the next round, no retry, no check, no search); 3.31: a partly owned red lets its owners leave too (B for X; Z, owned by nobody, is judged by the next run of A, C, D); one lane, a compile red or a later step go on as before; a person\'s hold takes the lanes it names in the round; unset: unchanged (fails before this change: no such step)', () => [
    p.ask.step === 'owners' && p.ask.tests.join() === 'X,Y' && p.hold.step === 'own' && p.hold.lanes.join() === 'B,D' && p.hold.rounds[0].join() === 'A,C' && !p.hold.decided
      && p.part.step === 'own' && p.part.lanes.join() === 'B' && p.part.rounds[0].join() === 'A,C,D' && p.decided.step === 'own' && p.decided.lanes.join() === 'C' && p.decided.decided && p.decided.rounds[0].join() === 'A,B,D'
      && p.one.step !== 'own' && p.one.step !== 'owners' && p.compile.step !== 'owners' && p.later.step !== 'owners' && p.off.step === 'probe'
      && p.v.unique && p.v.lanes.join() === 'B,D' && !ownVerdict({ tests: [], owners: {}, lanes: L4 }).unique,
    JSON.stringify(p)]);
  // t6 (pure): "hunt" with owners known is today's step for every case; bisectPlan does not know the setting.
  const cases = [[red(['X', 'Y'])], [red(['X'])], [red(['X', 'Y']), { kind: 'probe', group: [], status: 'pass', failures: [], check: true, byName: true }]];
  const same = cases.every((rs) => ['A', 'B', null].every((sus) => {
    const ties = sus ? { suspect: sus, tied: [sus], untied: L4.filter((x) => x !== sus) } : null;
    return JSON.stringify(nextStep({ lanes: L4, results: rs, ownTestsRed: 'hunt', owners: own, ties, byNameOk: true, targetCheck: true })) === JSON.stringify(nextStep({ lanes: L4, results: rs, ties, byNameOk: true, targetCheck: true }));
  }));
  const plan = bisectPlan({ lanes: L4, red: ['B'], targetCheck: true }).map((x) => x.step).join();

  // ================= a stand-in studio =================
  const clean = {};
  for (const k of Object.keys(process.env)) if (/^(CLAUDE|CODEX|CURSOR|AIDER|GEMINI|STUDIO_|AGENT_|AI_AGENT|ANTHROPIC|OPENAI)/i.test(k)) clean[k] = '';
  if (process.platform === 'win32') for (const k of Object.keys(process.env)) if (/^(SystemRoot|windir|SystemDrive|ComSpec|PATHEXT|PATH|TEMP|TMP|USERPROFILE|APPDATA|LOCALAPPDATA|ProgramData|ALLUSERSPROFILE|PUBLIC|ProgramFiles|ProgramFiles\(x86\)|ProgramW6432|CommonProgramFiles|CommonProgramW6432|PSModulePath|PROCESSOR_ARCHITECTURE|NUMBER_OF_PROCESSORS|OS|COMPUTERNAME|HOMEDRIVE|HOMEPATH|USERNAME)$/i.test(k)) clean[k] = process.env[k];
  const base = {
    ...clean, ...ident, STUDIO_REFILL_WAKE: 'off', STUDIO_TASK_BUDGET: 'off', STUDIO_GATE_SLOTS: '0', STUDIO_WATCHDOG: 'off', STUDIO_VERIFY_DETACH: 'off', STUDIO_HOOKS_CHECK: 'off',
    STUDIO_MACHINE_SCAN: 'off', STUDIO_RAM_FLOOR_GB: '0', STUDIO_UNITY_MIN_FREE_GB: '0', STUDIO_HEAVY_POLL_MS: '100', STUDIO_HEAVY_WAIT_MIN: '1', STUDIO_HEAVY_PROGRAMS: 'off', STUDIO_CPU_PROBE: 'off',
    STUDIO_HEAVY_SLOTS: '1', STUDIO_ENGINE_SLOTS: '1', STUDIO_UNITY_TRAIN_RETRIES: '0', STUDIO_UNITY_TRAIN_RETRY_MIN: '0', STUDIO_VISUAL_GATE: 'off', STUDIO_REACHABILITY: 'off',
    STUDIO_ENGINE_KILLED_RETRY_SEC: '0', STUDIO_UNITY_EDITMODE_PLAN: 'off', STUDIO_GUILTY_LANE: 'off', STUDIO_ENGINE_FULL_LAND_HOURS: 'off', STUDIO_DISK_MIN_FREE_GB: '0',
    STUDIO_OWNER_KEY: path.join(tmpRoot, `no-owner-key-330t-${process.pid}.pem`), CI: '', GITHUB_ACTIONS: '', NODE_OPTIONS: '', npm_lifecycle_event: '',
  };
  const S = path.join(tmpRoot, `330t-studio-${process.pid}`);
  fs.cpSync(dir, S, { recursive: true, filter: (src) => !/[\\/](\.git|\.lanes|node_modules)$/.test(src) });
  for (const x of ['.studio', 'studio/beta.json', 'studio/task-holds.json', 'studio/engine', 'studio/game.json', 'studio/mode.json']) fs.rmSync(path.join(S, x), { recursive: true, force: true });
  fs.mkdirSync(path.join(S, '.studio'), { recursive: true });
  const setEngines = (engines) => write(S, 'studio/game.json', `${JSON.stringify({ engines }, null, 2)}\n`);
  setEngines({});
  g(S, 'init', '-q', '-b', 'main'); g(S, 'add', '-A'); g(S, 'commit', '-qm', 'studio', '--no-verify');
  const evFile = path.join(S, '.studio', 'events-330t.jsonl');
  const envOf = (extra = {}) => ({ ...base, AGENT_EVENTS_FILE: evFile, STUDIO_MAIN_ROOT: S, ...extra });
  const evs = eventTypesOf(eventsFileOf(evFile));
  const u = fileUrlOf(S);
  const trainFile = path.join(S, '.probe-330t.mjs');
  fs.writeFileSync(trainFile, `import { runUnityTrain } from ${u('harness/unity-train.mjs')};
const handed = []; const logs = [];
const r = await runUnityTrain({ root: process.cwd(), log: (m) => logs.push(String(m)), deps: { handBack: (lane, note, o) => handed.push({ task: lane.task, cause: o?.cause || null }) } });
console.log(JSON.stringify({ ok: r.ok, landed: r.landed, dropped: (r.dropped || []).map((d) => d.task), held: (r.held || []).filter((h) => h.at === 'own').map((h) => h.task), handed, logs }));`);
  const parse = (txt) => { const l = String(txt || '').split('\n').filter((x) => x.startsWith('{')).pop(); try { return JSON.parse(l); } catch { return { _raw: String(txt).slice(-2500) }; } };
  const brief = (a) => ({ landed: a?.landed, dropped: a?.dropped, held: a?.held, handed: a?.handed, logs: (a?.logs || []).filter((l) => /owner|decision|red in|window|leave|held/.test(l)).slice(-6).map((l) => l.slice(0, 300)) });
  const train = (env = {}) => { const r = spawnSync(process.execPath, [trainFile], { windowsHide: true, cwd: S, env: envOf(env), encoding: 'utf8', timeout: 300000 }); return parse(r.stdout) || { _raw: out(r) }; };
  const cli = (...a) => spawnSync(process.execPath, [path.join(S, 'harness', 'task.mjs'), ...a], { windowsHide: true, cwd: S, env: envOf(), encoding: 'utf8', timeout: 120000 });
  const reset = () => { for (const x of ['train', 'engine', 'gates', 'tmp', 'locks', 'heavy']) fs.rmSync(path.join(S, '.studio', x), { recursive: true, force: true }); fs.rmSync(path.join(S, 'studio', 'task-holds.json'), { force: true }); fs.writeFileSync(evFile, ''); };
  const readJ = (rel) => { try { return JSON.parse(fs.readFileSync(path.join(S, rel), 'utf8')); } catch { return null; } };
  const queue = () => readJ('.studio/train/unity-queue.json') || [];
  const holds = () => readJ('studio/task-holds.json')?.tasks || {};

  const testsOf = `const tests = (files, read) => files.filter((f) => /^tests\\/[A-Za-z_]\\w*\\.cs$/.test(f)).map((f) => { const t = read(f); const r = /red-if:\\s*(\\S+)/.exec(t); return { name: 'Game.Tests.' + /class\\s+(\\w+)/.exec(t)[1] + '.Run', red: Boolean(r && files.includes(r[1])) }; });`;
  const stub = path.join(T, 'land-stub.mjs');
  fs.writeFileSync(stub, `import fs from 'node:fs'; import { spawnSync } from 'node:child_process';
${testsOf}
const [gw, ctl, ...srcs] = process.argv.slice(2);
const E = process.env;
const git = (...a) => spawnSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@example.invalid', ...a], { cwd: gw, encoding: 'utf8', windowsHide: true });
const before = git('rev-parse', 'HEAD').stdout.trim();
const rec = { srcs, probe: E.STUDIO_LAND_PROBE ?? null, named: E.STUDIO_LAND_RETRY_TESTS || null, retry: E.STUDIO_LAND_RETRY || null };
const done = (code) => { fs.appendFileSync(ctl + '-runs.jsonl', JSON.stringify({ ...rec, code }) + '\\n'); if (code === 2) process.exit(2); process.exitCode = code; }; // a pipe: exit() would drop the lines still queued
for (const s of srcs) if (git('merge', '-q', '--no-ff', '-m', 'land ' + s, 'refs/heads/' + s).status !== 0) { git('merge', '--abort'); git('reset', '-q', '--hard', before); done(2); }
if (E.STUDIO_LAND_RESULT) fs.writeFileSync(E.STUDIO_LAND_RESULT, JSON.stringify({ gates: { tests: { status: 'pass', seconds: 1 } } }));
const named = E.STUDIO_LAND_RETRY_TESTS ? E.STUDIO_LAND_RETRY_TESTS.split(';') : null;
if (E.STUDIO_LAND_PROBE === '1') console.log('[land-probe] honoured');
const files = git('ls-tree', '-r', '--name-only', 'HEAD').stdout.split('\\n').map((x) => x.trim()).filter(Boolean);
const fails = tests(files, (f) => git('show', 'HEAD:' + f).stdout).filter((t) => t.red && (!named || named.includes(t.name)));
rec.fails = fails.map((t) => t.name); rec.files = files.length;
for (const t of fails) console.log('Failed : ' + t.name + '\\n  Expected: 1  But was: 2');
if (fails.length) console.log(fails.length + ' test(s) failed');
if (fails.length || E.STUDIO_LAND_PROBE === '1') git('reset', '-q', '--hard', before);
done(fails.length ? 1 : 0);
`);
  const rstub = path.join(T, 'rules-stub.mjs');
  fs.writeFileSync(rstub, `import fs from 'node:fs'; import path from 'node:path';
${testsOf}
const walk = (d, p = '') => fs.readdirSync(d, { withFileTypes: true }).flatMap((e) => e.name === '.git' ? [] : e.isDirectory() ? walk(path.join(d, e.name), p + e.name + '/') : [p + e.name]);
const files = walk(process.cwd());
const fails = tests(files, (f) => fs.readFileSync(f, 'utf8')).filter((t) => t.red);
fs.appendFileSync(process.argv[2], JSON.stringify({ files: files.filter((f) => f.startsWith('src/')).length, fails: fails.map((t) => t.name) }) + '\\n');
for (const t of fails) console.log('Failed : ' + t.name);
if (fails.length) { console.log(fails.length + ' test(s) failed'); process.exit(1); }
console.log('Passed!');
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
  const id3 = (i) => `T-${String(i).padStart(3, '0')}`;
  // Twelve lanes; T-003 and T-007 each add a test that is red only when the other's is in the tree.
  const twelve = () => {
    const o = {};
    for (let i = 1; i <= 12; i += 1) o[`feat/l${i}`] = { [`src/f${i}.txt`]: `${i}\n` };
    o['feat/l3']['tests/PairATests.cs'] = 'class PairATests {} // red-if: tests/PairBTests.cs\n';
    o['feat/l7']['tests/PairBTests.cs'] = 'class PairBTests {} // red-if: tests/PairATests.cs\n';
    return repo(o);
  };
  const Q12 = Array.from({ length: 12 }, (_, i) => [id3(i + 1), `feat/l${i + 1}`]);
  const putQueue = (E, lanes) => { fs.mkdirSync(path.join(S, '.studio', 'train'), { recursive: true }); fs.writeFileSync(path.join(S, '.studio', 'train', 'unity-queue.json'), JSON.stringify(lanes.map(([task, branch], i) => ({ task, agent: `porter-${i}`, branch, head: E.heads[branch], at: new Date(Date.now() + i).toISOString() })))); };
  const cfgOf = (E, ctl, extra = {}) => ({ land: `node "${fwd(stub)}" "${fwd(E.GW)}" "${fwd(ctl)}" {branch}`, target: 'port/main', cwd: fwd(E.R), gateWorktree: fwd(E.GW), timeoutMin: 5, rules: false, batchMax: 12, landProbe: true, board: false, ...extra });
  const probes = (ctl) => runsOf(ctl).filter((x) => x.probe === '1' && x.srcs.length === 1 && /-target$/.test(x.srcs[0]));
  const PAIR = { 'Game.Tests.PairATests.Run': ['T-003'], 'Game.Tests.PairBTests.Run': ['T-007'] };
  const ownersOk = (o) => JSON.stringify(o) === JSON.stringify(PAIR);
  const others = Q12.map(([t]) => t).filter((t) => !['T-003', 'T-007'].includes(t)).join();

  // ---- t1: the overseer's acceptance test, in the land run ----
  let E1; const ctl1 = path.join(T, 'ctl-t1');
  {
    reset();
    E1 = twelve();
    setEngines({ unity: cfgOf(E1, ctl1) });
    putQueue(E1, Q12);
    const a = train();
    const runs = runsOf(ctl1);
    const rd = evs(/^task\.train\.unity\.red$/);
    const q = queue();
    const h = holds();
    await guard('3.30 (t1) 12 lanes, two of which each add a test that is red only with the other: one red land run, then T-003 and T-007 leave at once (held off trains with "its own test is red with the batch", marked alone, still queued, handed back with cause own-tests); no retry, no check of the target, no search; the other 10 land on one more land run; nobody is dropped; one task.train.unity.red event (stage, tests, owners, unique true) (fails before this change: the target was checked and the lanes were searched)', () => [
      a.landed?.slice().sort().join() === others && a.held?.join() === 'T-003,T-007' && !a.dropped?.length && runs.length === 2 && runs[0].code === 1 && runs[1].code === 0 && !probes(ctl1).length
        && a.handed?.length === 2 && a.handed.every((x) => x.cause === 'own-tests') && q.map((e) => e.task).join() === 'T-003,T-007' && q.every((e) => e.alone === true)
        && h['T-003']?.trainHold?.ownRed?.head === E1.heads['feat/l3'] && /its own test is red with the batch/.test(h['T-007']?.trainHold?.why || '')
        && rd.length === 1 && rd[0].meta.unique === true && ownersOk(rd[0].meta.owners) && rd[0].meta.tests.length === 2 && Boolean(rd[0].meta.stage)
        && !evs(/^task\.train\.unity\.(retry|target_check|probe|bisect|blame|evidence)$/).length,
      JSON.stringify({ a: brief(a), runs, rd, q, h }).slice(0, 3000)]);
    // The hand-back is not counted: the watchdog's loop, the circuit breaker, the merge train's cap.
    const ck = path.join(S, '.probe-330t-count.mjs');
    const ev = (task, cause, i) => ({ ts: new Date(Date.now() - (5 - i) * 60000).toISOString(), type: 'task.paused', agent: 'unity-train', task, msg: `Handed back ${task}: Not landed by Unity train X: its own test is red with the batch (Game.Tests.PairATests.Run)`, meta: { reasonKey: 'not landed by unity train x its own test is red with the batch game tests pairatests run', handBackCause: cause } });
    const cf = path.join(S, '.studio', 'events-330t-count.jsonl');
    fs.writeFileSync(cf, [0, 1, 2].flatMap((i) => [ev('T-901', 'own-tests', i), ev('T-902', 'red', i)]).map((x) => JSON.stringify(x)).join('\n') + '\n');
    fs.writeFileSync(ck, `import { readRecentEvents } from ${u('harness/event.mjs')}; import { handBackKind } from ${u('harness/handback-kind.mjs')}; import { loopHandBacks } from ${u('harness/busy.mjs')}; import { checkBreaker } from ${u('harness/breaker.mjs')}; import { handBackCount } from ${u('harness/train.mjs')};
const all = readRecentEvents(1000); const note = all[all.length - 1].msg.replace(/^Handed back [^:]+: /, '');
const of = (t) => ({ kind: handBackKind(all.filter((e) => e.task === t).pop(), all), loop: loopHandBacks(t, all).length, breaker: Boolean(checkBreaker(t, note)), cap: handBackCount(t) });
console.log(JSON.stringify({ own: of('T-901'), red: of('T-902') }));`);
    const c = parse(spawnSync(process.execPath, [ck], { windowsHide: true, cwd: S, env: envOf({ AGENT_EVENTS_FILE: cf, STUDIO_BREAKER: '' }), encoding: 'utf8', timeout: 60000 }).stdout);
    await guard('3.30 (t1b) a hand-back with cause own-tests is not counted: its kind is "own-tests", the watchdog\'s loop counts 0 of 3, the circuit breaker does not park it, the merge train\'s cap counts 0; the same three with cause red: kind real, 3 counted, the breaker parks (fails before this change: own-tests hand-backs were real ones)', () => [
      c.own?.kind === 'own-tests' && c.own.loop === 0 && !c.own.breaker && c.own.cap === 0 && c.red?.kind === 'real' && c.red.loop === 3 && c.red.breaker && c.red.cap === 3,
      JSON.stringify(c)]);
  }
  // ---- t4: a held lane handed in again at a new head is released and lands alone ----
  {
    fs.writeFileSync(evFile, '');
    const qf = path.join(S, '.probe-330t-queue.mjs');
    fs.writeFileSync(qf, `import { queueUnityTask } from ${u('harness/unity-train.mjs')}; const [task, branch] = process.argv.slice(2); const r = queueUnityTask(process.cwd(), { engine: 'unity', task, branch, agent: 'porter' }); console.log(JSON.stringify({ ok: r.ok, alone: Boolean(r.entry?.alone), m: String(r.message || '').slice(0, 300) }));`);
    const requeue = (task, br) => parse(spawnSync(process.execPath, [qf, task, br], { windowsHide: true, cwd: S, env: envOf(), encoding: 'utf8', timeout: 120000 }).stdout);
    const same = requeue('T-007', 'feat/l7');
    const still = Boolean(holds()['T-007']?.trainHold);
    g(E1.R, 'checkout', '-q', 'feat/l3'); write(E1.R, 'tests/PairATests.cs', 'class PairATests {}\n'); g(E1.R, 'commit', '-qam', 'fix'); g(E1.R, 'checkout', '-q', 'dev');
    const back = requeue('T-003', 'feat/l3');
    const freed = !holds()['T-003']?.trainHold;
    const n0 = runsOf(ctl1).length;
    const a = train();
    const runs = runsOf(ctl1).slice(n0);
    await guard('3.30 (t4) T-007 handed in again at the same head stays held; T-003 handed in again with a new head: its hold is lifted (one task.train.release event), it is still marked alone, the next train lands it in a run of its own (T-007 still held, untouched), and once landed it is out of the queue with its alone mark (fails before this change: no own-test hold to lift)', () => [
      same.ok && still && back.ok && back.alone && freed && evs(/^task\.train\.release$/).filter((e) => e.task === 'T-003').length === 1
        && a.landed?.join() === 'T-003' && runs.length === 1 && runs[0].code === 0 && queue().map((e) => e.task).join() === 'T-007' && !queue().some((e) => e.task === 'T-003') && Boolean(holds()['T-007']?.trainHold),
      JSON.stringify({ same, still, back, freed, a: brief(a), runs, q: queue() }).slice(0, 3000)]);
  }
  // ---- t6: ownTestsRed "hunt" is today's train ----
  {
    reset();
    const E = twelve();
    const ctl = path.join(T, 'ctl-t6');
    setEngines({ unity: cfgOf(E, ctl, { ownTestsRed: 'hunt' }) });
    putQueue(E, Q12);
    const a = train();
    const rd = evs(/^task\.train\.unity\.red$/);
    await guard('3.30 (t6) engines.unity.ownTestsRed "hunt": nextStep with owners known is step for step what it was without the setting (3 reds x 3 tie shapes), and the train holds nobody: the red event still names the owners (unique true), then the target is checked and the search runs as before (fails before this change: no such setting, no red event)', () => [
      same && plan.startsWith('land,probe') && !a.held?.length && !a.handed?.some((x) => x.cause === 'own-tests') && probes(ctl).length >= 1 && runsOf(ctl).length > 2
        && rd.length >= 1 && rd[0].meta.unique === true && ownersOk(rd[0].meta.owners) && !Object.keys(holds()).length,
      JSON.stringify({ same, plan, a: brief(a), runs: runsOf(ctl).length, rd: rd.map((e) => e.meta) }).slice(0, 3000)]);
  }
  // ---- t2: the same red in the rules check ----
  {
    reset();
    const E = twelve();
    const ctl = path.join(T, 'ctl-t2');
    const calls = path.join(T, 'rules-calls-t2.jsonl');
    setEngines({ unity: cfgOf(E, ctl, { rules: { test: `node "${fwd(rstub)}" "${fwd(calls)}"`, timeoutMin: 5 } }) });
    putQueue(E, Q12);
    const a = train();
    const rcalls = (() => { try { return fs.readFileSync(calls, 'utf8').trim().split('\n').map((l) => JSON.parse(l)); } catch { return []; } })();
    const rd = evs(/^task\.train\.unity\.red$/);
    await guard('3.30 (t2) the same red in the rules check: the batch\'s rules run is red on the two tests, the owners leave at once (held, alone, handed back own-tests), and ONE whole rules run of the 10 left is green: two rules runs in all, no run on the target, no narrowing; the 10 land on one land run; the red event says stage rules, unique true (fails before this change: the rules check asked the target and narrowed the batch)', () => [
      rcalls.length === 2 && rcalls[0].fails.length === 2 && rcalls[0].files === 12 && rcalls[1].files === 10 && !rcalls[1].fails.length
        && a.landed?.slice().sort().join() === others && a.held?.join() === 'T-003,T-007' && !a.dropped?.length && runsOf(ctl).length === 1
        && a.handed?.every((x) => x.cause === 'own-tests') && rd.length === 1 && rd[0].meta.stage === 'rules' && rd[0].meta.unique === true && ownersOk(rd[0].meta.owners),
      JSON.stringify({ rcalls, a: brief(a), rd: rd.map((e) => e.meta) }).slice(0, 3000)]);
  }
  // ---- t3: a failing test no lane owns: today's train ----
  const four = (onTarget = { 'tests/OldTests.cs': 'class OldTests {} // red-if: src/break.txt\n' }) => repo({ 'feat/a': { 'a.txt': 'a\n' }, 'feat/b': { 'b.txt': 'b\n', 'src/break.txt': 'x\n' }, 'feat/c': { 'c.txt': 'c\n' }, 'feat/d': { 'd.txt': 'd\n' } }, onTarget);
  const Q4 = [['T-001', 'feat/a'], ['T-002', 'feat/b'], ['T-003', 'feat/c'], ['T-004', 'feat/d']];
  {
    reset();
    const E = four();
    const ctl = path.join(T, 'ctl-t3');
    setEngines({ unity: cfgOf(E, ctl) });
    putQueue(E, Q4);
    const a = train();
    const rd = evs(/^task\.train\.unity\.red$/);
    await guard('3.30 (t3) a red on a test no lane of the batch owns (the target\'s own test, broken by T-002\'s source file): the red event says unique false (owners empty), then today\'s train: the check of the target (green), the search, T-002 handed back (cause as before), the other three land, nobody held (fails before this change: no red event)', () => [
      rd.length >= 1 && rd[0].meta.unique === false && JSON.stringify(rd[0].meta.owners) === '{"Game.Tests.OldTests.Run":[]}' && probes(ctl).length === 1
        && a.dropped?.join() === 'T-002' && a.handed?.map((x) => `${x.task}:${x.cause}`).join() === 'T-002:null' && a.landed?.slice().sort().join() === 'T-001,T-003,T-004' && !a.held?.length,
      JSON.stringify({ a: brief(a), probes: probes(ctl).length, rd: rd.map((e) => e.meta) }).slice(0, 3000)]);
  }
  // ---- t5: the overseer's window ----
  {
    reset();
    const E = four();
    const ctl = path.join(T, 'ctl-t5');
    setEngines({ unity: cfgOf(E, ctl, { overseerWindowMin: 5 }) });
    putQueue(E, Q4);
    const child = spawn(process.execPath, [trainFile], { windowsHide: true, cwd: S, env: envOf(), stdio: ['ignore', 'pipe', 'pipe'] });
    let so = '';
    child.stdout.on('data', (d) => { so += d; });
    const ended = new Promise((r) => child.on('close', r));
    let rdEv = null;
    for (const t0 = Date.now(); !rdEv && Date.now() - t0 < 240000;) { rdEv = evs(/^task\.train\.unity\.red$/)[0] || null; if (!rdEv) await new Promise((r) => setTimeout(r, 200)); }
    // The train must be inside its window (its status says so) before the decision is written.
    const inWindow = () => { try { return fs.readdirSync(path.join(S, '.studio', 'locks')).some((f) => /overseer window/.test(fs.readFileSync(path.join(S, '.studio', 'locks', f), 'utf8'))); } catch { return false; } };
    for (const t0 = Date.now(); rdEv && Date.now() - t0 < 60000 && !inWindow();) await new Promise((r) => setTimeout(r, 200));
    const tDecide = Date.now();
    const d = cli('train', 'decide', rdEv?.meta?.train || 'none', '--hold', 'T-002', '--by', 'owner', '--why', 'its source breaks the old test', '--engine', 'unity');
    await ended;
    const tookMs = Date.now() - tDecide;
    const a = parse(so);
    const dec = evs(/^decision$/).filter((e) => e.meta?.action === 'train decide');
    const st = out(cli('train', 'status', '--engine', 'unity'));
    await guard('3.30 (t5) engines.unity.overseerWindowMin 5, ownership not unique: after the red event the train waits; `train decide <train> --hold T-002 --by owner --why …` ends the wait within seconds (not 5 min): T-002 is held (not handed back as red), the other three land on one more land run with no check of the target and no search; one `decision` event; train status shows the decision as taken (fails before this change: no window, no train decide)', () => [
      Boolean(rdEv) && d.status === 0 && tookMs < 90000 && a.held?.join() === 'T-002' && a.handed?.map((x) => `${x.task}:${x.cause}`).join() === 'T-002:own-tests' && !a.dropped?.length
        && a.landed?.slice().sort().join() === 'T-001,T-003,T-004' && !probes(ctl).length && runsOf(ctl).length === 2 && dec.length === 1
        && a.logs?.some((l) => /owner's decision after \d+ s: hold T-002/.test(l)) && /Overseer decision on train \S+ \([^)]*by owner\): hold T-002: its source breaks the old test; taken at/.test(st),
      JSON.stringify({ d: out(d).slice(0, 400), tookMs, a: brief(a), dec: dec.length, rdEv: rdEv?.meta, st: st.slice(-600) }).slice(0, 3000)]);
    reset();
    const E2 = four();
    const ctl2 = path.join(T, 'ctl-t5b');
    setEngines({ unity: cfgOf(E2, ctl2, { overseerWindowMin: 0.05 }) });
    putQueue(E2, Q4);
    const b = train();
    await guard('3.30 (t5b) with a window and no decision in it: after the window the train goes on as today (the check of the target, the search, T-002 handed back as before, three land) and the log says no decision came (fails before this change: no window)', () => [
      b.logs?.some((l) => /no decision in 0\.05 min: as before/.test(l)) && probes(ctl2).length === 1 && b.handed?.map((x) => `${x.task}:${x.cause}`).join() === 'T-002:null' && b.landed?.slice().sort().join() === 'T-001,T-003,T-004',
      JSON.stringify({ b: brief(b) }).slice(0, 3000)]);
  }

  try { fs.rmSync(S, { recursive: true, force: true, maxRetries: 8, retryDelay: 500 }); } catch { /* the sweep */ }
  try { fs.rmSync(T, { recursive: true, force: true, maxRetries: 8, retryDelay: 500 }); } catch { /* the sweep */ }
}
