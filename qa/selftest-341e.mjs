/**
 * qa/selftest-341e.mjs — 3.41 (e) STUDIO_FULL_RED_LANES (off by default): a red full run names the lanes landed since
 * the last green full run (newest first; per failing test class, the ones tied to it), a test it found red with landings
 * since then is never "already red" (known red, base red) until a green full run, and a closed fix task makes the next
 * full run owed at once. Stand-in studio as qa/selftest-340j.mjs: a made-up repo and a land stub taking {branches}. A
 * "test" is any <Class>Tests.cs declaring `class <Class>Tests`; "red-if: <file>" makes it fail when that file is in the
 * tree; "slow" runs it only in a full run (STUDIO_LAND_FULL=1) or while <ctl>-fullmode exists. The stub leaves the names
 * in STUDIO_LAND_KNOWN_RED out of its verdict.
 */
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { eventsOf as eventsFileOf, fileUrlOf, fwd, gEnvOf, gitUserCrlfOf, guardCap3000Of, out, pinnedMachine, readRunsJsonl as runsOf, writeIn as write } from './kit.mjs';

export async function selftest341E({ dir, report, tmpRoot }) {
  const ident = { GIT_AUTHOR_NAME: 't', GIT_AUTHOR_EMAIL: 't@example.invalid', GIT_COMMITTER_NAME: 't', GIT_COMMITTER_EMAIL: 't@example.invalid' };
  const g = gitUserCrlfOf(gEnvOf(ident));
  const guard = guardCap3000Of(report);
  const T = path.join(tmpRoot, `s341e-${process.pid}`);
  fs.mkdirSync(T, { recursive: true });
  const clean = {};
  for (const k of Object.keys(process.env)) if (/^(CLAUDE|CODEX|CURSOR|AIDER|GEMINI|STUDIO_|AGENT_|AI_AGENT|ANTHROPIC|OPENAI)/i.test(k)) clean[k] = '';
  if (process.platform === 'win32') for (const k of Object.keys(process.env)) if (/^(SystemRoot|windir|SystemDrive|ComSpec|PATHEXT|PATH|TEMP|TMP|USERPROFILE|APPDATA|LOCALAPPDATA|ProgramData|ALLUSERSPROFILE|PUBLIC|ProgramFiles|ProgramFiles\(x86\)|ProgramW6432|CommonProgramFiles|CommonProgramW6432|PSModulePath|PROCESSOR_ARCHITECTURE|NUMBER_OF_PROCESSORS|OS|COMPUTERNAME|HOMEDRIVE|HOMEPATH|USERNAME)$/i.test(k)) clean[k] = process.env[k];
  const base = {
    ...clean, ...ident, ...pinnedMachine(), STUDIO_FULL_RED_LANES: 'off', STUDIO_REFILL_WAKE: 'off', STUDIO_TASK_BUDGET: 'off', STUDIO_GATE_SLOTS: '0', STUDIO_WATCHDOG: 'off', STUDIO_VERIFY_DETACH: 'off', STUDIO_HOOKS_CHECK: 'off',
    STUDIO_MACHINE_SCAN: 'off', STUDIO_RAM_FLOOR_GB: '0', STUDIO_UNITY_MIN_FREE_GB: '0', STUDIO_HEAVY_POLL_MS: '100', STUDIO_HEAVY_WAIT_MIN: '1', STUDIO_HEAVY_PROGRAMS: 'off', STUDIO_CPU_PROBE: 'off',
    STUDIO_HEAVY_SLOTS: '1', STUDIO_ENGINE_SLOTS: '1', STUDIO_UNITY_TRAIN_RETRIES: '0', STUDIO_UNITY_TRAIN_RETRY_MIN: '0', STUDIO_VISUAL_GATE: 'off', STUDIO_REACHABILITY: 'off',
    STUDIO_ENGINE_KILLED_RETRY_SEC: '0', STUDIO_UNITY_EDITMODE_PLAN: 'off', STUDIO_ENGINE_FULL_LAND_HOURS: 'off', STUDIO_DISK_MIN_FREE_GB: '0',
    STUDIO_OWNER_KEY: path.join(tmpRoot, `no-owner-key-341e-${process.pid}.pem`), CI: '', GITHUB_ACTIONS: '', NODE_OPTIONS: '', npm_lifecycle_event: '',
  };
  const S = path.join(tmpRoot, `341e-studio-${process.pid}`);
  fs.cpSync(dir, S, { recursive: true, filter: (src) => !/[\\/](\.git|\.lanes|node_modules)$/.test(src) });
  for (const x of ['.studio', 'studio/beta.json', 'studio/task-holds.json', 'studio/engine', 'studio/game.json', 'studio/mode.json', 'studio/handoffs']) fs.rmSync(path.join(S, x), { recursive: true, force: true });
  fs.mkdirSync(path.join(S, '.studio'), { recursive: true });
  const setEngines = (engines) => write(S, 'studio/game.json', `${JSON.stringify({ engines }, null, 2)}\n`);
  setEngines({});
  g(S, 'init', '-q', '-b', 'main'); g(S, 'add', '-A'); g(S, 'commit', '-qm', 'studio', '--no-verify');
  const evFile = path.join(S, '.studio', 'events-341e.jsonl');
  const envOf = (extra = {}) => ({ ...base, AGENT_EVENTS_FILE: evFile, STUDIO_MAIN_ROOT: S, ...extra });
  const evs = (re) => eventsFileOf(evFile)().filter((e) => re.test(e.type));
  const u = fileUrlOf(S);
  const J = (x) => JSON.stringify(x).slice(0, 2800);
  const readJ = (rel) => { try { return JSON.parse(fs.readFileSync(path.join(S, rel), 'utf8')); } catch { return null; } };
  const readT = (rel) => { try { return fs.readFileSync(path.join(S, rel), 'utf8'); } catch { return ''; } };
  let pn = 0;
  const probe = (code, env = {}) => {
    const f = path.join(S, `.probe-341e-${++pn}.mjs`);
    fs.writeFileSync(f, code);
    const r = spawnSync(process.execPath, [f], { windowsHide: true, cwd: S, env: envOf(env), encoding: 'utf8', timeout: 300000 });
    try { fs.rmSync(f, { force: true }); } catch { /* the sweep */ }
    const l = String(r.stdout || '').split('\n').filter((x) => x.startsWith('{')).pop();
    try { return JSON.parse(l); } catch { return { _raw: out(r).slice(-2000) }; }
  };
  const stub = path.join(T, 'land-stub.mjs');
  fs.writeFileSync(stub, `import fs from 'node:fs'; import { spawnSync } from 'node:child_process';
const [gw, ctl, ...srcs] = process.argv.slice(2);
const E = process.env;
const git = (...a) => spawnSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@example.invalid', ...a], { cwd: gw, encoding: 'utf8', windowsHide: true });
const before = git('rev-parse', 'HEAD').stdout.trim();
const named = E.STUDIO_LAND_RETRY_TESTS ? E.STUDIO_LAND_RETRY_TESTS.split(';') : null;
const probe = E.STUDIO_LAND_PROBE === '1';
const full = E.STUDIO_LAND_FULL === '1' || fs.existsSync(ctl + '-fullmode');
const known = E.STUDIO_LAND_KNOWN_RED ? E.STUDIO_LAND_KNOWN_RED.split(';') : [];
const done = (code, extra = {}) => { fs.appendFileSync(ctl + '-runs.jsonl', JSON.stringify({ srcs, probe, named, full, known, target: before, code, ...extra }) + '\\n'); process.exit(code); };
for (const s of srcs) if (git('merge', '-q', '--no-ff', '-m', 'land ' + s, 'refs/heads/' + s).status !== 0) { git('merge', '--abort'); git('reset', '-q', '--hard', before); done(2); }
if (probe) console.log('[land-probe] honoured');
const files = git('ls-tree', '-r', '--name-only', 'HEAD').stdout.split('\\n').map((x) => x.trim()).filter(Boolean);
const all = files.filter((f) => /Tests\\.cs$/.test(f)).map((f) => { const t = git('show', 'HEAD:' + f).stdout; const r = /red-if:\\s*(\\S+)/.exec(t); return { name: 'Game.Tests.' + /class\\s+(\\w+)/.exec(t)[1] + '.Run', red: Boolean(r && files.includes(r[1])), slow: /\\bslow\\b/.test(t) }; })
  .filter((t) => (!t.slow || full || named) && (!named || named.includes(t.name)));
const fails = all.filter((t) => t.red && !known.includes(t.name));
if (E.STUDIO_LAND_RESULT) fs.writeFileSync(E.STUDIO_LAND_RESULT, JSON.stringify({ stages: [{ name: 'play', status: fails.length ? 'fail' : 'pass', seconds: 1, total: all.length }] }));
for (const t of fails) console.log('Failed : ' + t.name + '\\n  Expected: 1  But was: 2');
if (fails.length) console.log(fails.length + ' test(s) failed');
if (fails.length || probe) git('reset', '-q', '--hard', before);
done(fails.length ? 1 : 0, { fails: fails.map((t) => t.name) });
`);
  const TRAIN = `import { runUnityTrain } from ${u('harness/unity-train.mjs')};
const r = await runUnityTrain({ root: process.cwd(), log: () => {}, deps: { handBack: () => {} } });
console.log(JSON.stringify({ id: r.id, landed: r.landed, dropped: (r.dropped || []).map((d) => d.task), full: r.full || null }));`;
  const train = (env = {}) => probe(TRAIN, env);
  const reset = () => { for (const x of ['train', 'engine', 'gates', 'tmp', 'locks', 'heavy', 'comm']) fs.rmSync(path.join(S, '.studio', x), { recursive: true, force: true }); fs.rmSync(path.join(S, 'studio', 'task-holds.json'), { force: true }); fs.writeFileSync(evFile, ''); };
  let n = 0;
  const SLOW = 'Game.Tests.SlowTests.Run'; const FAST = 'Game.Tests.FastTests.Run';
  // A world: the target holds a fast test and a slow one red when `redIf` is in the tree; lanes add their files.
  const world = ({ redIf, lanes, cfg = {} }) => {
    reset();
    for (const l of redTasks()) closeTask(idOf(l)); // the board takes one open task per title
    n += 1;
    const R = path.join(T, `repo-${n}`); const GW = path.join(T, `gate-${n}`); const ctl = path.join(T, `ctl-${n}`);
    fs.mkdirSync(R, { recursive: true });
    g(R, 'init', '-q', '-b', 'port/main');
    for (const [f, t] of Object.entries({ 'base.txt': 'base\n', 'fast/FastTests.cs': 'class FastTests {}\n', 'slow/SlowTests.cs': `class SlowTests {} // slow red-if: ${redIf}\n` })) write(R, f, t);
    g(R, 'add', '-A'); g(R, 'commit', '-qm', 'start'); g(R, 'checkout', '-q', '-b', 'dev'); g(R, 'worktree', 'add', '-q', GW, 'port/main');
    const heads = {};
    for (const [br, fs0] of Object.entries(lanes)) { g(R, 'checkout', '-q', '-B', br, 'port/main'); for (const [f, t] of Object.entries(fs0)) write(R, f, t); g(R, 'add', '-A'); g(R, 'commit', '-qm', br); heads[br] = g(R, 'rev-parse', br).stdout.trim(); g(R, 'checkout', '-q', 'dev'); }
    setEngines({ unity: { land: `node "${fwd(stub)}" "${fwd(GW)}" "${fwd(ctl)}" {branches}`, target: 'port/main', cwd: fwd(R), gateWorktree: fwd(GW), timeoutMin: 5, rules: false, batchMax: 12, landProbe: true, board: false, retryStages: [], ...cfg } });
    fs.mkdirSync(path.join(S, '.studio', 'train'), { recursive: true });
    const queue = (list) => fs.writeFileSync(path.join(S, '.studio', 'train', 'unity-queue.json'), JSON.stringify(list.map(([task, br, agent], i) => ({ task, agent: agent || `porter-${i}`, branch: br, head: heads[br], at: new Date(Date.now() + i).toISOString() }))));
    const tip = () => g(GW, 'rev-parse', 'HEAD').stdout.trim();
    return { R, GW, ctl, heads, queue, tip };
  };
  const fullFile = path.join(S, '.studio', 'engine', 'unity-full-land.json');
  const fullRec = () => readJ('.studio/engine/unity-full-land.json') || {};
  // The full run is due: the record's time goes back 60 h, every other field kept.
  const ageFull = () => { fs.mkdirSync(path.dirname(fullFile), { recursive: true }); fs.writeFileSync(fullFile, JSON.stringify({ ...fullRec(), at: new Date(Date.now() - 60 * 3600000).toISOString(), id: 'old' })); };
  const fullTrain = (env = {}) => { ageFull(); return train({ STUDIO_ENGINE_FULL_LAND_HOURS: '24', ...env }); };
  const nextFile = path.join(S, 'studio', 'NEXT.md');
  const board = () => fs.readFileSync(nextFile, 'utf8').replace(/\r\n/g, '\n');
  const redTasks = () => board().split('\n').filter((l) => /Fix: \S+ is red by itself/.test(l));
  const idOf = (line) => /\*\*([A-Z]+-\d+)\*\*/.exec(line || '')?.[1];
  const closeTask = (id) => { const line = board().split('\n').find((l) => idOf(l) === id); fs.writeFileSync(nextFile, board().split('\n').filter((l) => l !== line).join('\n')); fs.appendFileSync(path.join(S, 'studio', 'DONE.md'), `${String(line).replace('- [ ]', '- [x]')}\n`); };
  const handoff = (id) => readT(`studio/handoffs/${id}.md`);
  const holdsFile = path.join(S, 'studio', 'task-holds.json');
  const holds = () => readJ('studio/task-holds.json')?.tasks || {};
  const seedHolds = (spec) => fs.writeFileSync(holdsFile, JSON.stringify({ tasks: Object.fromEntries(Object.entries(spec).map(([t, tests]) => [t, { trainHold: { by: 'unity-train', why: `its own test is red with the batch (${tests[0]})`, at: new Date().toISOString(), engine: 'unity', ownRed: { head: 'f'.repeat(40), train: 'old-train', tests } } }])) }));
  const seedProbes = (tip, names) => fs.writeFileSync(path.join(S, '.studio', 'train', 'unity-flakes.json'), JSON.stringify({ tests: Object.fromEntries(names.map((x) => [x, { w: [[new Date().toISOString(), 1]], at: new Date().toISOString(), probeRed: { at: new Date().toISOString(), train: 'probe-train', target: tip } }])), told: {} }));
  const KR = { knownRedHours: 24, flakyTests: [SLOW, FAST] };
  const known = (env = {}) => probe(`import { knownRedOf } from ${u('harness/unity-train.mjs')};
console.log(JSON.stringify(knownRedOf(process.cwd(), 'unity', ${JSON.stringify(KR)})));`, env);
  const lift = (tip, env = {}) => probe(`import { liftBaseRed } from ${u('harness/unity-train.mjs')};
console.log(JSON.stringify({ lifted: liftBaseRed(process.cwd(), 'unity', { tests: [${JSON.stringify(SLOW)}, ${JSON.stringify(FAST)}], at: ${JSON.stringify(tip)}, head: ${JSON.stringify(tip)}, task: null, target: 'port/main', train: 't' }) }));`, { STUDIO_BASE_RED: 'on', ...env });
  const due = (env = {}) => probe(`import { fullLandDue } from ${u('harness/unity-train.mjs')};
console.log(JSON.stringify(fullLandDue(process.cwd(), 'unity', {}, process.env)));`, { STUDIO_ENGINE_FULL_LAND_HOURS: '24', ...env });
  const ON = { STUDIO_FULL_RED_LANES: 'on' };
  const keptEv = () => evs(/^task\.train\.unity\.full_red_kept$/);
  const order = (text, ids) => ids.every((x) => text.indexOf(x) >= 0) && ids.every((x, i) => i === 0 || text.indexOf(ids[i - 1]) < text.indexOf(x));

  try {
    // ================= e1, e3, e4, e5, e-i2, e2: one world, three lanes landed one by one =================
    const w = world({ redIf: 'slow/broken.txt', lanes: { 'feat/a': { 'a.txt': 'a\n' }, 'feat/b': { 'slow/broken.txt': 'broken\n' }, 'feat/c': { 'c.txt': 'c\n' }, 'feat/d': { 'slow/broken.txt': 'broken again\n' } } });
    const landedIn = [];
    for (const [t, br, ag] of [['T-001', 'feat/a', 'porter-a'], ['T-002', 'feat/b', 'porter-b'], ['T-003', 'feat/c', 'porter-c']]) { w.queue([[t, br, ag]]); landedIn.push(train(ON)); }
    const b0 = redTasks().length;
    const f1 = fullTrain(ON);
    const t1 = redTasks().slice(b0);
    const id1 = idOf(t1[0]);
    const h1 = handoff(id1);
    const ev1 = evs(/^task\.train\.unity\.target_red_task$/).filter((e) => e.task === id1);
    const fr1 = evs(/^engine\.full_red_on_target$/);
    const slowLine = h1.split('\n').find((l) => /SlowTests/.test(l) && /T-00\d/.test(l)) || '';
    await guard('3.41 (e1) on: three lanes land, the full run is red on a class one of them changed: the hand-off lists the three newest first with agent and head, says "no branch is blamed by this run", and ties SlowTests to T-002 only; the task event and engine.full_red_on_target list them newest first (fails before this change: no lane is named)', () => [
      landedIn.every((x) => x.landed?.length === 1) && t1.length === 1 && /No branch is blamed by this run/.test(h1) && order(h1, ['T-003', 'T-002', 'T-001']) && /porter-c/.test(h1) && h1.includes(w.heads['feat/c'].slice(0, 7)) === false && /SlowTests/.test(slowLine) && slowLine.includes('T-002') && !slowLine.includes('T-001') && !slowLine.includes('T-003')
        && ev1.length === 1 && (ev1[0].meta?.landed?.lanes || []).map((x) => x.task).join() === 'T-003,T-002,T-001' && (fr1.at(-1)?.meta?.lanes || []).join() === 'T-003,T-002,T-001',
      J({ landedIn: landedIn.map((x) => x.landed || x._raw), f1, t1, h1, ev1: ev1.map((e) => e.meta), fr: fr1.map((e) => e.meta?.lanes) })]);
    await guard('3.41 (e1) the landing head named is the target after the landing, not the lane\'s own head', () => [
      (ev1[0]?.meta?.landed?.lanes || []).length === 3 && ev1[0].meta.landed.lanes.every((x) => /^[0-9a-f]{7,40}$/.test(x.head) && x.head !== w.heads['feat/a'] && x.head !== w.heads['feat/b'] && x.head !== w.heads['feat/c'] && x.agent && x.at), J(ev1[0]?.meta)]);

    // e3, e4: the state the red full run left; probes found SLOW and FAST red on the target alone.
    const tipA = w.tip();
    seedProbes(tipA, [SLOW, FAST]);
    const k1 = known(ON);
    await guard('3.41 (e3) on: with knownRedHours on and both tests listed flaky, SLOW (found red by the full run with landings since the last green) is not known red; FAST (red on the target, not in that full run) is, as today (fails before this change: both)', () => [
      Array.isArray(k1.names) && k1.names.join() === FAST && (k1.kept || []).includes(SLOW), J(k1)]);
    seedHolds({ 'T-021': [SLOW], 'T-022': [FAST] });
    const l1 = lift(tipA, ON);
    const kev = keptEv();
    await guard('3.41 (e4) on: STUDIO_BASE_RED does not lift the hold on SLOW; it lifts the one on FAST; one task.train.unity.full_red_kept event names SLOW and says why (fails before this change: both lifted)', () => [
      (l1.lifted || []).join() === 'T-022' && Boolean(holds()['T-021']?.trainHold) && !holds()['T-022']?.trainHold && kev.length >= 1 && kev.at(-1).meta?.tests?.includes(SLOW) && /green full run/.test(kev.at(-1).msg),
      J({ l1, kev: kev.map((e) => e.msg), holds: holds() })]);
    // e-off: the same state, switch off: today's known-red list and lift.
    seedHolds({ 'T-021': [SLOW], 'T-022': [FAST] });
    const k0 = known();
    const l0 = lift(tipA);
    await guard('3.41 (e-off) off, e3\'s and e4\'s state: both tests are known red and both holds lift, as today; knownRedOf returns only names and probes', () => [
      (k0.names || []).slice().sort().join() === [FAST, SLOW].sort().join() && Object.keys(k0).sort().join() === 'names,probes' && (l0.lifted || []).slice().sort().join() === 'T-021,T-022', J({ k0, l0 })]);

    // e5 and e-i2: the fix task closes without a green full run.
    const d0 = due(ON);
    closeTask(id1);
    const d1 = due(ON);
    const dOff = due();
    seedHolds({ 'T-021': [SLOW] });
    const k2 = known(ON);
    const l2 = lift(tipA, ON);
    await guard('3.41 (e5) on: right after the red full run the next is not due (its clock is served); once the fix task is closed a full run is owed at once, saying why; off, it is not (fails before this change: it waited 24 h)', () => [
      !d0.why && Boolean(d1.why) && d1.why.includes(id1) && /closed/.test(d1.why) && !dOff.why, J({ d0, d1, dOff })]);
    await guard('3.41 (e-i2) closing the fix task without a green full run does not clear SLOW: still not known red, its hold still not lifted (fails before this change: no such rule)', () => [
      Array.isArray(k2.names) && !k2.names.includes(SLOW) && !(l2.lifted || []).length && Boolean(holds()['T-021']?.trainHold), J({ k2, l2 })]);

    // e2: the target is fixed; the owed full run is green; the list starts empty, and a later red names only the later lane.
    g(w.GW, 'rm', '-q', 'slow/broken.txt'); g(w.GW, 'commit', '-qm', 'fix');
    const f2 = train({ ...ON, STUDIO_ENGINE_FULL_LAND_HOURS: '24' });
    const rec2 = fullRec();
    const k3 = known(ON);
    await guard('3.41 (e2) the full run owed after the closed task runs and is green: no landing or red is kept in the full-land record; a test red on the target with no landing since then is known red again, as today (fails before this change: the full run was not owed)', () => [
      f2.full?.status === 'pass' && !(rec2.landed || []).length && !rec2.red && (k3.names || []).includes(SLOW), J({ f2, rec2, k3 })]);
    w.queue([['T-004', 'feat/d', 'porter-d']]);
    const l4 = train(ON);
    const b1 = redTasks().length;
    fullTrain(ON);
    const t2 = redTasks().slice(b1);
    const h2 = handoff(idOf(t2[0]));
    await guard('3.41 (e2) after the green full run the list starts empty: the next red names T-004 only (fails before this change: no list)', () => [
      l4.landed?.join() === 'T-004' && t2.length === 1 && h2.includes('T-004') && !/T-00[123]/.test(h2), J({ l4, t2, h2 })]);

    // ================= e1 with nothing to narrow: the class's folder is not touched =================
    const w2 = world({ redIf: 'z/zz.txt', lanes: { 'feat/a': { 'a.txt': 'a\n' }, 'feat/b': { 'z/zz.txt': 'z\n' }, 'feat/c': { 'c.txt': 'c\n' } } });
    for (const [t, br] of [['T-011', 'feat/a'], ['T-012', 'feat/b'], ['T-013', 'feat/c']]) { w2.queue([[t, br]]); train(ON); }
    const b2 = redTasks().length;
    fullTrain(ON);
    const t3 = redTasks().slice(b2);
    const h3 = handoff(idOf(t3[0]));
    await guard('3.41 (e1) on, no lane changed the class or its folder: all three are listed and the hand-off says nothing narrows it (fails before this change: no lane is named)', () => [
      t3.length === 1 && order(h3, ['T-013', 'T-012', 'T-011']) && /nothing narrows it/.test(h3) && /No branch is blamed by this run/.test(h3), J({ t3, h3 })]);

    // ================= e-off: the e1 scenario with the switch off =================
    const w3 = world({ redIf: 'z/zz.txt', lanes: { 'feat/a': { 'a.txt': 'a\n' }, 'feat/b': { 'z/zz.txt': 'z\n' } } });
    for (const [t, br] of [['T-041', 'feat/a'], ['T-042', 'feat/b']]) { w3.queue([[t, br]]); train(); }
    const keys0 = Object.keys(fullRec()).sort().join();
    const b3 = redTasks().length;
    fullTrain();
    const t4 = redTasks().slice(b3);
    const id4 = idOf(t4[0]);
    const h4 = handoff(id4);
    const ev4 = evs(/^task\.train\.unity\.target_red_task$/).filter((e) => e.task === id4);
    await guard('3.41 (e-off) off, the e1 scenario: today\'s hand-off ("No branch is blamed." and the failing tests, no lane), today\'s event fields, engine.full_red_on_target with lanes [], and the full-land record without landings', () => [
      t4.length === 1 && /No branch is blamed\. 1 failing test\(s\):/.test(h4) && !/T-04/.test(h4) && !/landed/.test(h4) && ev4.length === 1 && Object.keys(ev4[0].meta || {}).sort().join() === 'source,task,tests,train'
        && J(evs(/^engine\.full_red_on_target$/).at(-1)?.meta?.lanes) === '[]' && !('landed' in fullRec()) && !('red' in fullRec()) && keys0 === '',
      J({ t4, h4, ev4: ev4.map((e) => e.meta), keys0, rec: fullRec() })]);

    // ================= e-i1: a lane breaks a test the trains do not run; nothing lands past it =================
    const w4 = world({ redIf: 'slow/broken.txt', lanes: { 'feat/l1': { 'slow/broken.txt': 'broken\n' }, 'feat/l2': { 'l2.txt': 'l2\n' } }, cfg: { knownRedHours: 24, flakyTests: [SLOW] } });
    const BR = { ...ON, STUDIO_BASE_RED: 'on' };
    w4.queue([['T-031', 'feat/l1']]);
    const i1a = train(BR);
    seedHolds({ 'T-033': [SLOW] });
    const i1f = fullTrain(BR);
    const tipB = w4.tip();
    seedProbes(tipB, [SLOW]);
    fs.writeFileSync(`${w4.ctl}-fullmode`, '1');
    w4.queue([['T-032', 'feat/l2']]);
    const n0 = runsOf(w4.ctl).length;
    const i1b = train(BR);
    const runsB = runsOf(w4.ctl).slice(n0);
    await guard('3.41 (e-i1) a lane that broke a slow test lands; the full run is red; a later lane red on that test in a full-mode train is not let through: no run is told it is known red, nothing lands, the target does not move, the held lane stays held, and the event says why (fails before this change: STUDIO_LAND_KNOWN_RED let it land and the hold was lifted)', () => [
      i1a.landed?.join() === 'T-031' && i1f.full?.status === 'red' && !(i1b.landed || []).length && w4.tip() === tipB && runsB.length >= 1 && runsB.every((r) => !r.known.includes(SLOW)) && !runsB.some((r) => r.code === 0 && !r.probe)
        && Boolean(holds()['T-033']?.trainHold) && keptEv().length >= 1,
      J({ i1a, i1f, i1b, runsB, holds: holds(), kept: keptEv().map((e) => e.msg) })]);
  } finally {
    try { fs.rmSync(S, { recursive: true, force: true, maxRetries: 8, retryDelay: 500 }); } catch { /* the sweep */ }
    try { fs.rmSync(T, { recursive: true, force: true, maxRetries: 8, retryDelay: 500 }); } catch { /* the sweep */ }
  }
}
