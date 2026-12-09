/**
 * qa/selftest-331a.mjs — 3.31 (a): a lane owns what ITS commits change (merge base to head), not what the target
 * gained since it branched. Stand-in repos only: a test is tests/<Class>.cs declaring `class <Class>`, named
 * Game.Tests.<Class>.Run. a1 to a4 call the engine-rules functions the train calls; a5 and a6 run real trains in a stand-in
 * studio (as qa/selftest-330t.mjs), with a land stub that is red on Game.XTests.Fails whenever Tests/XTests.cs is in the tree.
 */
import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { spawnSync } from 'node:child_process';
import { eventsOf as eventsFileOf, eventTypesOf, fileUrlOf, fwd, gEnvOf, gitUserCrlfOf, guardCap3000Of, out, readRunsJsonl as runsOf, writeIn as write } from './kit.mjs';

export async function selftest331A({ dir, report, tmpRoot }) {
  const ident = { GIT_AUTHOR_NAME: 't', GIT_AUTHOR_EMAIL: 't@example.invalid', GIT_COMMITTER_NAME: 't', GIT_COMMITTER_EMAIL: 't@example.invalid' };
  const g = gitUserCrlfOf(gEnvOf(ident));
  const guard = guardCap3000Of(report);
  const T = path.join(tmpRoot, `s331a-${process.pid}`);
  fs.mkdirSync(T, { recursive: true });
  const R = await import(pathToFileURL(path.join(dir, 'harness', 'engine-rules.mjs')).href);
  const { nextStep, ownVerdict } = await import(pathToFileURL(path.join(dir, 'harness', 'engine-steps.mjs')).href);
  let n = 0;
  const mk = () => { const r = path.join(T, `r${++n}`); fs.mkdirSync(r, { recursive: true }); g(r, 'init', '-q', '-b', 'main'); return r; };
  const commit = (r, msg, files) => { for (const [f, t] of Object.entries(files)) write(r, f, t); g(r, 'add', '-A'); g(r, 'commit', '-qm', msg); return g(r, 'rev-parse', 'HEAD').stdout.trim(); };
  const many = (prefix, k) => Object.fromEntries(Array.from({ length: k }, (_, i) => [`${prefix}/f${String(i).padStart(4, '0')}.txt`, `${i}\n`]));
  const lane = (r, task, from, files, merge = null) => { g(r, 'checkout', '-q', '-B', task, from); if (merge) g(r, 'merge', '-q', '--no-edit', merge); const head = commit(r, task, files); g(r, 'checkout', '-q', 'main'); return { task, head }; };
  const cls = (c) => `class ${c} {}\n`;

  // ---- a1: the studio's case in small ----
  const r1 = mk();
  const m0 = commit(r1, 'm0', { 'base.txt': 'b\n' });
  const A = lane(r1, 'A', m0, { 'a.txt': 'a\n' });
  const B = lane(r1, 'B', m0, { 'tests/BTests.cs': cls('BTests'), 'b.txt': 'b\n' });
  const m1 = commit(r1, 'm1', many('aaa', 100));
  const m2 = commit(r1, 'm2', many('aab', 250));
  const C = lane(r1, 'C', B.head, { 'c.txt': 'c\n' }, m1);
  const D = lane(r1, 'D', B.head, { 'd.txt': 'd\n' }, m1);
  const fail1 = ['Game.Tests.BTests.Run'];
  const ow1 = R.testOwners({ repo: r1, tip: m2, lanes: [A, B, C, D], failures: fail1 });
  const v1 = ownVerdict({ tests: fail1, owners: ow1, lanes: ['A', 'B', 'C', 'D'] });
  const st1 = nextStep({ lanes: ['A', 'B', 'C', 'D'], results: [{ kind: 'land', group: ['A', 'B', 'C', 'D'], status: 'red', failures: fail1 }], ownTestsRed: 'hold', owners: ow1, byNameOk: true, targetCheck: true });
  await guard('3.31 (a1) lane B adds a test and is 350 files behind the target; C and D are built on B (250 files behind); A is unrelated: the red on B\'s test is owned by B, C and D, all three leave and A is the next round (fails before this change: only C and D owned it and B stayed in the batch)', () => [
    ow1[fail1[0]].join() === 'B,C,D' && v1.unique && v1.lanes.join() === 'B,C,D' && st1.step === 'own' && st1.lanes.join() === 'B,C,D' && st1.rounds[0].join() === 'A',
    JSON.stringify({ ow1, st1 })]);

  // ---- a2: a stale lane that does not change the file, while the target changed it ----
  const r2 = mk();
  const n0 = commit(r2, 'n0', { 'tests/BTests.cs': cls('BTests'), 'base.txt': 'b\n' });
  const E = lane(r2, 'E', n0, { 'e.txt': 'e\n' });
  const n1 = commit(r2, 'n1', { 'tests/BTests.cs': `${cls('BTests')}// changed on the target\n`, ...many('zzz', 350) });
  const ow2 = R.testOwners({ repo: r2, tip: n1, lanes: [E], failures: fail1 });
  await guard('3.31 (a2) lane E is far behind the target and does not change the test\'s file, which the target itself changed in between: E is not named (fails before this change: E "changed" it by the two-dot measure)', () => [
    ow2[fail1[0]].length === 0 && !ownVerdict({ tests: fail1, owners: ow2, lanes: ['E'] }).unique, JSON.stringify(ow2)]);

  // ---- a3: a lane whose own change is over the cap ----
  const r3 = mk();
  const p0 = commit(r3, 'p0', { 'base.txt': 'b\n' });
  const G = lane(r3, 'G', p0, { 'tests/GTests.cs': cls('GTests'), ...many('big', 305) });
  const H = lane(r3, 'H', p0, { 'tests/HTests.cs': cls('HTests') });
  const fail3 = ['Game.Tests.HTests.Run'];
  const ow3 = R.testOwners({ repo: r3, tip: p0, lanes: [G, H], failures: fail3 });
  const v3 = ownVerdict({ tests: fail3, owners: ow3, lanes: ['G', 'H'] });
  const v3b = ownVerdict({ tests: fail3, owners: { [fail3[0]]: ['H'] }, lanes: ['G', 'H'] });
  await guard('3.31 (a3) lane G\'s own change is 306 files (over the 300 cap): the owners say capped [G] and the verdict is not unique even though H owns the test; the same owners without the cap are unique (fails before this change: no capped, unique true)', () => [
    JSON.stringify(ow3.capped) === '["G"]' && ow3[fail3[0]].join() === 'H' && v3.unique === false && v3b.unique === true,
    JSON.stringify({ capped: ow3.capped, v3, v3b })]);

  // ---- a4: a stale lane is no longer tied to a file only the target changed ----
  const r4 = mk();
  const q0 = commit(r4, 'q0', { 'src/zorp.txt': 'z\n', 'base.txt': 'b\n' });
  const F = lane(r4, 'F', q0, { 'f.txt': 'f\n' });
  const q1 = commit(r4, 'q1', { 'src/zorp.txt': 'z2\n' });
  const K = lane(r4, 'K', q1, { 'src/zorp2.txt': 'k\n', 'mod/glim.txt': 'g\n' });
  const blame = [{ re: /Game\.Tests\.ZTests/, touches: ['src/zorp.txt', 'src/zorp2.txt'], say: '' }];
  const bs = R.blameSuspect({ repo: r4, tip: q1, lanes: [F, K], failures: ['Game.Tests.ZTests.Run'], blame });
  const os = R.ownSuspects ? R.ownSuspects({ repo: r4, tip: q1, lanes: [F, K], text: 'zorp is wrong' }) : null;
  const op = R.ownPaths ? R.ownPaths(r4, q1, F.head) : null;
  await guard('3.31 (a4) F is behind a target that changed src/zorp.txt: the blame ties (2.90), the failure\'s own words (2.97) and the lane\'s own paths name only the lane that changes the file, never F (fails before this change: F was tied to the target\'s file)', () => [
    bs?.lane?.task === 'K' && os === null && Array.isArray(op) && op.join() === 'f.txt', JSON.stringify({ bs: bs?.lane?.task || bs?.tied?.map((l) => l.task), os: os?.map((h) => h.lane.task), op })]);

  // ================= a5, a6: real trains in a stand-in studio =================
  const clean = {};
  for (const k of Object.keys(process.env)) if (/^(CLAUDE|CODEX|CURSOR|AIDER|GEMINI|STUDIO_|AGENT_|AI_AGENT|ANTHROPIC|OPENAI)/i.test(k)) clean[k] = '';
  if (process.platform === 'win32') for (const k of Object.keys(process.env)) if (/^(SystemRoot|windir|SystemDrive|ComSpec|PATHEXT|PATH|TEMP|TMP|USERPROFILE|APPDATA|LOCALAPPDATA|ProgramData|ALLUSERSPROFILE|PUBLIC|ProgramFiles|ProgramFiles\(x86\)|ProgramW6432|CommonProgramFiles|CommonProgramW6432|PSModulePath|PROCESSOR_ARCHITECTURE|NUMBER_OF_PROCESSORS|OS|COMPUTERNAME|HOMEDRIVE|HOMEPATH|USERNAME)$/i.test(k)) clean[k] = process.env[k];
  const base = {
    // 3.50 (c): STUDIO_GUILTY_LANE off: this unit tests the one-red-event owner hold before the switch (unit 341b covers it on).
    ...clean, ...ident, STUDIO_GUILTY_LANE: 'off', STUDIO_REFILL_WAKE: 'off', STUDIO_TASK_BUDGET: 'off', STUDIO_GATE_SLOTS: '0', STUDIO_WATCHDOG: 'off', STUDIO_VERIFY_DETACH: 'off', STUDIO_HOOKS_CHECK: 'off',
    STUDIO_MACHINE_SCAN: 'off', STUDIO_RAM_FLOOR_GB: '0', STUDIO_UNITY_MIN_FREE_GB: '0', STUDIO_HEAVY_POLL_MS: '100', STUDIO_HEAVY_WAIT_MIN: '1', STUDIO_HEAVY_PROGRAMS: 'off', STUDIO_CPU_PROBE: 'off',
    STUDIO_HEAVY_SLOTS: '1', STUDIO_ENGINE_SLOTS: '1', STUDIO_UNITY_TRAIN_RETRIES: '0', STUDIO_UNITY_TRAIN_RETRY_MIN: '0', STUDIO_VISUAL_GATE: 'off', STUDIO_REACHABILITY: 'off',
    STUDIO_ENGINE_KILLED_RETRY_SEC: '0', STUDIO_UNITY_EDITMODE_PLAN: 'off', STUDIO_ENGINE_FULL_LAND_HOURS: 'off', STUDIO_DISK_MIN_FREE_GB: '0',
    STUDIO_OWNER_KEY: path.join(tmpRoot, `no-owner-key-331a-${process.pid}.pem`), CI: '', GITHUB_ACTIONS: '', NODE_OPTIONS: '', npm_lifecycle_event: '',
  };
  const S = path.join(tmpRoot, `331a-studio-${process.pid}`);
  fs.cpSync(dir, S, { recursive: true, filter: (src) => !/[\\/](\.git|\.lanes|node_modules)$/.test(src) });
  for (const x of ['.studio', 'studio/beta.json', 'studio/task-holds.json', 'studio/engine', 'studio/game.json', 'studio/mode.json']) fs.rmSync(path.join(S, x), { recursive: true, force: true });
  fs.mkdirSync(path.join(S, '.studio'), { recursive: true });
  write(S, 'studio/game.json', '{ "engines": {} }\n');
  g(S, 'init', '-q', '-b', 'main'); g(S, 'add', '-A'); g(S, 'commit', '-qm', 'studio', '--no-verify');
  const evFile = path.join(S, '.studio', 'events-331a.jsonl');
  const env = { ...base, AGENT_EVENTS_FILE: evFile, STUDIO_MAIN_ROOT: S };
  const evs = eventTypesOf(eventsFileOf(evFile));
  const trainFile = path.join(S, '.probe-331a.mjs');
  fs.writeFileSync(trainFile, `import { runUnityTrain } from ${fileUrlOf(S)('harness/unity-train.mjs')};
const handed = []; const logs = [];
const r = await runUnityTrain({ root: process.cwd(), log: (m) => logs.push(String(m)), deps: { handBack: (lane, note, o) => handed.push({ task: lane.task, cause: o?.cause || null }) } });
console.log(JSON.stringify({ landed: r.landed, dropped: (r.dropped || []).map((d) => d.task), held: (r.held || []).filter((h) => h.at === 'own').map((h) => h.task), handed, logs }));`);
  const train = () => { const r = spawnSync(process.execPath, [trainFile], { windowsHide: true, cwd: S, env, encoding: 'utf8', timeout: 300000 }); const l = String(r.stdout || '').split('\n').filter((x) => x.startsWith('{')).pop(); try { return JSON.parse(l); } catch { return { _raw: out(r).slice(-2000) }; } };
  const stub = path.join(T, 'land-stub.mjs');
  fs.writeFileSync(stub, `import fs from 'node:fs'; import { spawnSync } from 'node:child_process';
const [gw, ctl, ...srcs] = process.argv.slice(2);
const git = (...a) => spawnSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@example.invalid', ...a], { cwd: gw, encoding: 'utf8', windowsHide: true });
const before = git('rev-parse', 'HEAD').stdout.trim();
const done = (code) => { fs.appendFileSync(ctl + '-runs.jsonl', JSON.stringify({ srcs, probe: process.env.STUDIO_LAND_PROBE ?? null, code }) + '\\n'); process.exit(code); };
for (const s of srcs) if (git('merge', '-q', '--no-ff', '-m', 'land ' + s, 'refs/heads/' + s).status !== 0) { git('merge', '--abort'); git('reset', '-q', '--hard', before); done(2); }
if (process.env.STUDIO_LAND_RESULT) fs.writeFileSync(process.env.STUDIO_LAND_RESULT, JSON.stringify({ gates: { tests: { status: 'pass', seconds: 1 } } }));
const red = fs.existsSync(gw + '/Tests/XTests.cs');
if (red) console.log('Failed : Game.XTests.Fails\\n  Expected: 1  But was: 2\\n1 test(s) failed');
if (red || process.env.STUDIO_LAND_PROBE === '1') git('reset', '-q', '--hard', before);
done(red ? 1 : 0);
`);
  // The target (port/main) gains `gain` files after the lanes in `early` were cut; `late` lanes are cut from its new tip;
  // `onLane` lanes are cut from another lane's head.
  const studioRepo = ({ early, gain, late = {}, onLane = {} }) => {
    const R = path.join(T, `st-${++n}`); const GW = path.join(T, `gw-${n}`);
    fs.mkdirSync(R, { recursive: true });
    g(R, 'init', '-q', '-b', 'port/main'); commit(R, 'm0', { 'base.txt': 'b\n' });
    g(R, 'checkout', '-q', '-b', 'dev');
    const heads = {};
    const cut = (br, from, files) => { g(R, 'checkout', '-q', '-B', br, from); heads[br] = commit(R, br, files); g(R, 'checkout', '-q', 'dev'); };
    for (const [br, files] of Object.entries(early)) cut(br, 'port/main', files);
    g(R, 'checkout', '-q', 'port/main'); commit(R, 'target moves on', gain); g(R, 'checkout', '-q', 'dev');
    for (const [br, files] of Object.entries(late)) cut(br, 'port/main', files);
    for (const [br, [from, files]] of Object.entries(onLane)) cut(br, from, files);
    g(R, 'worktree', 'add', '-q', GW, 'port/main');
    return { R, GW, heads };
  };
  const evOf = (re) => evs(re);
  const holds = () => { try { return JSON.parse(fs.readFileSync(path.join(S, 'studio', 'task-holds.json'), 'utf8')).tasks || {}; } catch { return {}; } };
  const queue = () => { try { return JSON.parse(fs.readFileSync(path.join(S, '.studio', 'train', 'unity-queue.json'), 'utf8')); } catch { return []; } };
  let ctlN = 0;
  const go = (E, lanes, { stack = {} } = {}) => {
    for (const x of ['train', 'engine', 'gates', 'tmp', 'locks', 'heavy']) fs.rmSync(path.join(S, '.studio', x), { recursive: true, force: true });
    fs.rmSync(path.join(S, 'studio', 'task-holds.json'), { force: true }); fs.writeFileSync(evFile, '');
    const ctl = path.join(T, `ctl-${++ctlN}`);
    write(S, 'studio/game.json', `${JSON.stringify({ engines: { unity: { land: `node "${fwd(stub)}" "${fwd(E.GW)}" "${fwd(ctl)}" {branch}`, target: 'port/main', cwd: fwd(E.R), gateWorktree: fwd(E.GW), timeoutMin: 5, rules: false, batchMax: 12, landProbe: true, board: false } } }, null, 2)}\n`);
    fs.mkdirSync(path.join(S, '.studio', 'train'), { recursive: true });
    fs.writeFileSync(path.join(S, '.studio', 'train', 'unity-queue.json'), JSON.stringify(lanes.map(([task, branch], i) => ({ task, agent: `porter-${i}`, branch, head: E.heads[branch], at: new Date(Date.now() + i).toISOString() }))));
    if (Object.keys(stack).length) write(S, 'studio/task-holds.json', `${JSON.stringify({ tasks: Object.fromEntries(Object.entries(stack).map(([t, b]) => [t, { after: [b], stackedOn: { task: b, engine: 'unity', branch: lanes.find((l) => l[0] === b)[1], head: E.heads[lanes.find((l) => l[0] === b)[1]], depth: 1, at: new Date().toISOString() } }])) })}\n`);
    const a = train();
    return { a, runs: runsOf(ctl), rd: evOf(/^task\.train\.unity\.red$/), other: evOf(/^task\.train\.unity\.(retry|probe|bisect|target_check)$/) };
  };
  const XT = { 'Tests/XTests.cs': 'class XTests {}\n' };
  const E5 = studioRepo({ early: { 'feat/b': { ...XT, 'b.txt': 'b\n' } }, gain: many('Aaa', 350), late: { 'feat/a': { 'a.txt': 'a\n' } }, onLane: { 'feat/c': ['feat/b', { 'c.txt': 'c\n' }], 'feat/d': ['feat/b', { 'd.txt': 'd\n' }] } });
  const q5 = [['T-A', 'feat/a'], ['T-B', 'feat/b'], ['T-C', 'feat/c'], ['T-D', 'feat/d']];
  const r5 = go(E5, q5, { stack: { 'T-C': 'T-B', 'T-D': 'T-B' } });
  const h5 = holds();
  const o5 = r5.rd[0]?.meta?.owners?.['Game.XTests.Fails'];
  await guard('3.31 (a5) the studio\'s fault as a train: the target moved on by 350 files after lane B (adds Tests/XTests.cs) was cut; C and D are cut from B\'s head and add a file each; A is cut from the tip; the land stub is red on Game.XTests.Fails whenever B\'s file is in the tree: ONE red event names B, C and D as the owners (not A), unique, no capped; B, C and D are handed back with cause own-tests, held and still queued, A lands on the second and last land run, no retry, probe or bisect (fails before this change: B was past the 300-file cut, only the lanes that were not named left or nobody did, and the train searched)', () => [
    r5.rd.length === 1 && o5?.slice().sort().join() === 'T-B,T-C,T-D' && r5.rd[0].meta.unique === true && !r5.rd[0].meta.capped?.length
      && r5.a.landed?.join() === 'T-A' && r5.a.handed?.map((x) => `${x.task}:${x.cause}`).sort().join() === 'T-B:own-tests,T-C:own-tests,T-D:own-tests' && !r5.a.dropped?.length
      && ['T-B', 'T-C', 'T-D'].every((t) => h5[t]?.trainHold) && queue().map((e) => e.task).sort().join() === 'T-B,T-C,T-D'
      && r5.runs.length === 2 && r5.runs[0].code === 1 && r5.runs[1].code === 0 && !r5.other.length,
    JSON.stringify({ a: { landed: r5.a.landed, handed: r5.a.handed, dropped: r5.a.dropped, raw: r5.a._raw, logs: (r5.a.logs || []).filter((l) => /red in|owner|held/.test(l)).slice(-4) }, rd: r5.rd.map((e) => e.meta), runs: r5.runs.length, other: r5.other.map((e) => e.type), q: queue().map((e) => e.task), h: Object.keys(h5) }).slice(0, 2800)]);
  const why5 = h5['T-C']?.trainHold?.why || '';
  await guard('3.31 (a5b) C and D are recorded as built on B (task-holds stackedOn and after, as the harness reads them): C\'s hold reason says it is built on T-B (fails before this change: the hold reason did not name the lane)', () => [/built on T-B/.test(why5), why5]);

  // a6: a lane too large to read, in a batch red on another lane's own test.
  const E6 = studioRepo({ early: {}, gain: { 'g.txt': 'g\n' }, late: { 'feat/y': { ...XT, 'y.txt': 'y\n' }, 'feat/z': many('big', 301), 'feat/a': { 'a.txt': 'a\n' } } });
  const r6 = go(E6, [['T-A', 'feat/a'], ['T-Y', 'feat/y'], ['T-Z', 'feat/z']]);
  await guard('3.31 (a6) a lane whose own change is 301 files (and declares nothing) in a batch red on another lane\'s own test: the red event carries capped [T-Z] and unique false, and nobody is handed back with cause own-tests (the search goes on as before) (fails before this change: no capped; the owner left at once on a verdict that an unread lane could overturn)', () => [
    r6.rd.length >= 1 && r6.rd[0].meta.capped?.join() === 'T-Z' && r6.rd[0].meta.unique === false && !r6.a.handed?.some((x) => x.cause === 'own-tests') && !r6.a.held?.length,
    JSON.stringify({ rd: r6.rd.map((e) => e.meta), a: { landed: r6.a.landed, handed: r6.a.handed, held: r6.a.held, raw: r6.a._raw } }).slice(0, 2800)]);

  try { fs.rmSync(S, { recursive: true, force: true, maxRetries: 8, retryDelay: 500 }); } catch { /* the sweep */ }
  try { fs.rmSync(T, { recursive: true, force: true, maxRetries: 8, retryDelay: 500 }); } catch { /* the sweep */ }
}
