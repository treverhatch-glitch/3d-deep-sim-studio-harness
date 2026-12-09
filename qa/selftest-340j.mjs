/**
 * qa/selftest-340j.mjs — 3.40 (j), two switches of the engine train, each off by default:
 *   STUDIO_RETRY_SAME_TREE  a by-name landing retry lands only the tree the last complete run of the train tested
 *   STUDIO_BASE_RED         the train's own holds for a test then found red on the target alone are lifted
 * Stand-in studio as qa/selftest-340a.mjs: a made-up repo, a land stub taking {branches}. A "test" is tests/<Class>.cs
 * declaring `class <Class>`; it fails when the file its "red-if:" names is in the tree, or (marked flaky-once) on the first
 * complete run while <ctl>-flaky exists. <ctl>-pause: a red complete run waits for <ctl>-go after it, so the test can
 * change the target, a lane or a hold between the complete run and the retry.
 */
import fs from 'node:fs';
import path from 'node:path';
import { spawn, spawnSync } from 'node:child_process';
import { eventsOf as eventsFileOf, fileUrlOf, fwd, gEnvOf, gitUserCrlfOf, guardCap3000Of, pinnedMachine, readRunsJsonl as runsOf, writeIn as write } from './kit.mjs';

export async function selftest340J({ dir, report, tmpRoot }) {
  const ident = { GIT_AUTHOR_NAME: 't', GIT_AUTHOR_EMAIL: 't@example.invalid', GIT_COMMITTER_NAME: 't', GIT_COMMITTER_EMAIL: 't@example.invalid' };
  const g = gitUserCrlfOf(gEnvOf(ident));
  const guard = guardCap3000Of(report);
  const T = path.join(tmpRoot, `s340j-${process.pid}`);
  fs.mkdirSync(T, { recursive: true });
  const clean = {};
  for (const k of Object.keys(process.env)) if (/^(CLAUDE|CODEX|CURSOR|AIDER|GEMINI|STUDIO_|AGENT_|AI_AGENT|ANTHROPIC|OPENAI)/i.test(k)) clean[k] = '';
  if (process.platform === 'win32') for (const k of Object.keys(process.env)) if (/^(SystemRoot|windir|SystemDrive|ComSpec|PATHEXT|PATH|TEMP|TMP|USERPROFILE|APPDATA|LOCALAPPDATA|ProgramData|ALLUSERSPROFILE|PUBLIC|ProgramFiles|ProgramFiles\(x86\)|ProgramW6432|CommonProgramFiles|CommonProgramW6432|PSModulePath|PROCESSOR_ARCHITECTURE|NUMBER_OF_PROCESSORS|OS|COMPUTERNAME|HOMEDRIVE|HOMEPATH|USERNAME)$/i.test(k)) clean[k] = process.env[k];
  const base = {
    ...clean, ...ident, ...pinnedMachine(), STUDIO_REFILL_WAKE: 'off', STUDIO_TASK_BUDGET: 'off', STUDIO_GATE_SLOTS: '0', STUDIO_WATCHDOG: 'off', STUDIO_VERIFY_DETACH: 'off', STUDIO_HOOKS_CHECK: 'off',
    STUDIO_MACHINE_SCAN: 'off', STUDIO_RAM_FLOOR_GB: '0', STUDIO_UNITY_MIN_FREE_GB: '0', STUDIO_HEAVY_POLL_MS: '100', STUDIO_HEAVY_WAIT_MIN: '1', STUDIO_HEAVY_PROGRAMS: 'off', STUDIO_CPU_PROBE: 'off',
    STUDIO_HEAVY_SLOTS: '1', STUDIO_ENGINE_SLOTS: '1', STUDIO_UNITY_TRAIN_RETRIES: '0', STUDIO_UNITY_TRAIN_RETRY_MIN: '0', STUDIO_VISUAL_GATE: 'off', STUDIO_REACHABILITY: 'off',
    STUDIO_ENGINE_KILLED_RETRY_SEC: '0', STUDIO_UNITY_EDITMODE_PLAN: 'off', STUDIO_ENGINE_FULL_LAND_HOURS: 'off', STUDIO_DISK_MIN_FREE_GB: '0',
    STUDIO_OWNER_KEY: path.join(tmpRoot, `no-owner-key-340j-${process.pid}.pem`), CI: '', GITHUB_ACTIONS: '', NODE_OPTIONS: '', npm_lifecycle_event: '',
  };
  const S = path.join(tmpRoot, `340j-studio-${process.pid}`);
  fs.cpSync(dir, S, { recursive: true, filter: (src) => !/[\\/](\.git|\.lanes|node_modules)$/.test(src) });
  for (const x of ['.studio', 'studio/beta.json', 'studio/task-holds.json', 'studio/engine', 'studio/game.json', 'studio/mode.json']) fs.rmSync(path.join(S, x), { recursive: true, force: true });
  fs.mkdirSync(path.join(S, '.studio'), { recursive: true });
  const setEngines = (engines) => write(S, 'studio/game.json', `${JSON.stringify({ engines }, null, 2)}\n`);
  setEngines({});
  g(S, 'init', '-q', '-b', 'main'); g(S, 'add', '-A'); g(S, 'commit', '-qm', 'studio', '--no-verify');
  const evFile = path.join(S, '.studio', 'events-340j.jsonl');
  const envOf = (extra = {}) => ({ ...base, AGENT_EVENTS_FILE: evFile, STUDIO_MAIN_ROOT: S, ...extra });
  const evs = (re) => eventsFileOf(evFile)().filter((e) => re.test(e.type));
  const u = fileUrlOf(S);
  const J = (x) => JSON.stringify(x).slice(0, 2800);
  const lastJson = (txt) => { const l = String(txt || '').split('\n').filter((x) => x.startsWith('{')).pop(); try { return JSON.parse(l); } catch { return { _raw: String(txt).slice(-2000) }; } };
  const readJ = (rel) => { try { return JSON.parse(fs.readFileSync(path.join(S, rel), 'utf8')); } catch { return null; } };
  const sleepA = (ms) => new Promise((r) => setTimeout(r, ms));
  const until = async (f, ms = 240000) => { for (const t0 = Date.now(); Date.now() - t0 < ms;) { if (f()) return true; await sleepA(200); } return false; };
  const reset = () => { for (const x of ['train', 'engine', 'gates', 'tmp', 'locks', 'heavy']) fs.rmSync(path.join(S, '.studio', x), { recursive: true, force: true }); fs.rmSync(path.join(S, 'studio', 'task-holds.json'), { force: true }); fs.writeFileSync(evFile, ''); };
  // The land stub: merges its branches, runs the tests of the tree (only the named ones on a retry), reports a "play" stage.
  const stub = path.join(T, 'land-stub.mjs');
  fs.writeFileSync(stub, `import fs from 'node:fs'; import { spawnSync } from 'node:child_process';
const tests = (files, read) => files.filter((f) => /^tests\\/[A-Za-z_]\\w*\\.cs$/.test(f)).map((f) => { const t = read(f); const r = /red-if:\\s*(\\S+)/.exec(t); return { name: 'Game.Tests.' + /class\\s+(\\w+)/.exec(t)[1] + '.Run', red: Boolean(r && files.includes(r[1])), flaky: /flaky-once/.test(t) }; });
const [gw, ctl, ...srcs] = process.argv.slice(2);
const E = process.env;
const git = (...a) => spawnSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@example.invalid', ...a], { cwd: gw, encoding: 'utf8', windowsHide: true });
const before = git('rev-parse', 'HEAD').stdout.trim();
const named = E.STUDIO_LAND_RETRY_TESTS ? E.STUDIO_LAND_RETRY_TESTS.split(';') : null;
const probe = E.STUDIO_LAND_PROBE === '1';
const heads = Object.fromEntries(srcs.map((s) => [s, git('rev-parse', 'refs/heads/' + s).stdout.trim()]));
const done = (code, extra = {}) => { fs.appendFileSync(ctl + '-runs.jsonl', JSON.stringify({ srcs, heads, probe, named, target: before, code, ...extra }) + '\\n'); process.exit(code); };
for (const s of srcs) if (git('merge', '-q', '--no-ff', '-m', 'land ' + s, 'refs/heads/' + s).status !== 0) { git('merge', '--abort'); git('reset', '-q', '--hard', before); done(2); }
if (probe) console.log('[land-probe] honoured');
const tree = git('rev-parse', 'HEAD^{tree}').stdout.trim();
const files = git('ls-tree', '-r', '--name-only', 'HEAD').stdout.split('\\n').map((x) => x.trim()).filter(Boolean);
const all = tests(files, (f) => git('show', 'HEAD:' + f).stdout).filter((t) => !named || named.includes(t.name));
const flakyNow = !named && !probe && fs.existsSync(ctl + '-flaky');
const fails = all.filter((t) => t.red || (t.flaky && flakyNow));
if (flakyNow && fails.some((t) => t.flaky)) fs.rmSync(ctl + '-flaky', { force: true });
if (E.STUDIO_LAND_RESULT) fs.writeFileSync(E.STUDIO_LAND_RESULT, JSON.stringify({ stages: [{ name: 'play', status: fails.length ? 'fail' : 'pass', seconds: 1, total: all.length }], ...(fs.existsSync(ctl + '-timeout') ? { timeouts: fails.filter((t) => t.flaky).map((t) => t.name) } : {}) }));
for (const t of fails) console.log('Failed : ' + t.name + '\\n  Expected: 1  But was: 2');
if (fails.length) console.log(fails.length + ' test(s) failed');
if (fails.length || probe) git('reset', '-q', '--hard', before);
if (fails.length && !named && !probe && fs.existsSync(ctl + '-pause')) {
  fs.rmSync(ctl + '-pause', { force: true }); fs.writeFileSync(ctl + '-paused', '1');
  for (const t0 = Date.now(); !fs.existsSync(ctl + '-go') && Date.now() - t0 < 240000;) Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 100);
}
done(fails.length ? 1 : 0, { tree, fails: fails.map((t) => t.name) });
`);
  const trainCode = `import { runUnityTrain } from ${u('harness/unity-train.mjs')};
const handed = []; const logs = [];
const r = await runUnityTrain({ root: process.cwd(), log: (m) => logs.push(String(m)), deps: { handBack: (lane, note, o) => handed.push({ task: lane.task, cause: o?.cause || null }) } });
console.log(JSON.stringify({ id: r.id, landed: r.landed, dropped: (r.dropped || []).map((d) => d.task), held: (r.held || []).map((h) => h.task), handed, logs }));`;
  let n = 0;
  const startTrain = (name, extra = {}) => {
    const f = path.join(S, `.probe-340j-${name}.mjs`);
    fs.writeFileSync(f, trainCode);
    const child = spawn(process.execPath, [f], { windowsHide: true, cwd: S, env: envOf(extra), stdio: ['ignore', 'pipe', 'pipe'] });
    const r = { so: '', ended: null };
    child.stdout.on('data', (d) => { r.so += d; });
    r.ended = new Promise((res) => child.on('close', res));
    return r;
  };
  // A world: the target holds `files`; each lane adds its own files; the queue holds `queued` (task -> branch).
  const world = ({ files, lanes, queued, cfg = {} }) => {
    reset();
    n += 1;
    const R = path.join(T, `repo-${n}`); const GW = path.join(T, `gate-${n}`); const ctl = path.join(T, `ctl-${n}`);
    fs.mkdirSync(R, { recursive: true });
    g(R, 'init', '-q', '-b', 'port/main');
    for (const [f, t] of Object.entries(files)) write(R, f, t);
    g(R, 'add', '-A'); g(R, 'commit', '-qm', 'start'); g(R, 'checkout', '-q', '-b', 'dev'); g(R, 'worktree', 'add', '-q', GW, 'port/main');
    const heads = {};
    for (const [br, fs0] of Object.entries(lanes)) { g(R, 'checkout', '-q', '-B', br, 'port/main'); for (const [f, t] of Object.entries(fs0)) write(R, f, t); g(R, 'add', '-A'); g(R, 'commit', '-qm', br); heads[br] = g(R, 'rev-parse', br).stdout.trim(); g(R, 'checkout', '-q', 'dev'); }
    setEngines({ unity: { land: `node "${fwd(stub)}" "${fwd(GW)}" "${fwd(ctl)}" {branches}`, target: 'port/main', cwd: fwd(R), gateWorktree: fwd(GW), timeoutMin: 5, rules: false, batchMax: 12, landProbe: true, board: false, ...cfg } });
    fs.mkdirSync(path.join(S, '.studio', 'train'), { recursive: true });
    fs.writeFileSync(path.join(S, '.studio', 'train', 'unity-queue.json'), JSON.stringify(Object.entries(queued).map(([task, br], i) => ({ task, agent: `porter-${i}`, branch: br, head: heads[br], at: new Date(Date.now() + i).toISOString() }))));
    return { R, GW, ctl, heads };
  };
  const holdsFile = path.join(S, 'studio', 'task-holds.json');
  const holds = () => readJ('studio/task-holds.json')?.tasks || {};
  const queue = () => readJ('.studio/train/unity-queue.json') || [];
  const qe = (t) => queue().find((e) => e.task === t) || null;
  const commitIn = (cwd, f, t) => { write(cwd, f, t); g(cwd, 'add', '-A'); g(cwd, 'commit', '-qm', `change ${f}`); };
  const said = (a) => ({ id: a.id, landed: a.landed, dropped: a.dropped, held: a.held, handed: a.handed, logs: (a.logs || []).filter((l) => /again|retry|complete|STUDIO_|alone|held|red on/i.test(l)).slice(-12).map((l) => l.slice(0, 300)) });

  // ================= K13: a by-name retry lands only the tree the last complete run tested =================
  const FLAKY = 'Game.Tests.FlakyTests.Run';
  const jWorld = (cfg = {}) => world({ files: { 'base.txt': 'base\n', 'tests/FlakyTests.cs': 'class FlakyTests {} // flaky-once\n' }, lanes: { 'feat/a': { 'a.txt': 'a\n' }, 'feat/b': { 'b.txt': 'b\n' }, 'feat/c': { 'c.txt': 'c\n' } }, queued: { 'T-001': 'feat/a', 'T-002': 'feat/b', 'T-003': 'feat/c' }, cfg });
  // One train: the first complete run is red on the flaky test; `change(w)` runs between it and what follows.
  const runJ = async (name, { cfg = {}, env = {}, change = null, timeout = false } = {}) => {
    const w = jWorld(cfg);
    fs.writeFileSync(`${w.ctl}-flaky`, '1');
    if (timeout) fs.writeFileSync(`${w.ctl}-timeout`, '1');
    if (change) fs.writeFileSync(`${w.ctl}-pause`, '1');
    const t = startTrain(name, env);
    let paused = true;
    if (change) { paused = await until(() => fs.existsSync(`${w.ctl}-paused`)); if (paused) change(w); fs.writeFileSync(`${w.ctl}-go`, '1'); }
    await t.ended;
    const a = lastJson(t.so);
    const runs = runsOf(w.ctl);
    return { w, a, runs, paused, namedLand: runs.filter((x) => x.named && !x.probe && x.code === 0), wholeLand: runs.filter((x) => !x.named && !x.probe && x.code === 0), rc: evs(/^task\.train\.unity\.retry_complete$/), green: readJ('.studio/train/unity-green.json') || [] };
  };
  const ON = { STUDIO_RETRY_SAME_TREE: 'on' };
  const all3 = (a) => (a.landed || []).slice().sort().join() === 'T-001,T-002,T-003';
  const sum = (x) => J({ paused: x.paused, a: said(x.a), runs: x.runs.map((r) => ({ srcs: r.srcs, named: r.named, probe: r.probe, code: r.code, target: String(r.target).slice(0, 8) })), rc: x.rc.map((e) => e.msg) });
  {
    const x = await runJ('j1', { env: ON });
    await guard('3.40 (j1) STUDIO_RETRY_SAME_TREE on, nothing changed between the red complete run and the retry: the by-name retry lands as today (one complete run red on the flaky test, one by-name landing, T-001..T-003 landed, no retry_complete event)', () => [
      x.runs.length === 2 && x.runs[0].code === 1 && !x.runs[0].named && x.namedLand.length === 1 && all3(x.a) && !x.rc.length, sum(x)]);
  }
  {
    const x = await runJ('j2', { env: ON, change: () => fs.writeFileSync(holdsFile, JSON.stringify({ tasks: { 'T-003': { trainHold: { by: 'a-person', why: 'held between the runs', at: new Date().toISOString(), engine: 'unity' } } } })) });
    await guard('3.40 (j2) on, a lane is held (dropped) between the complete run and the retry: no by-name landing; T-001 and T-002 land on a complete run, T-003 stays queued (passes before this change too: a hold set after the pick already restarts the round with a complete run)', () => [
      x.paused && !x.namedLand.length && x.wholeLand.length === 1 && x.wholeLand[0].srcs.join() === 'feat/a,feat/b' && (x.a.landed || []).slice().sort().join() === 'T-001,T-002' && Boolean(qe('T-003')), sum(x)]);
  }
  let j3 = null;
  {
    const x = await runJ('j3', { env: ON, change: (w) => commitIn(w.GW, 'records/run.txt', 'a record\n') });
    j3 = x;
    await guard('3.40 (j3) on, the target moved between the complete run and the retry: the retry is a complete land run (no by-name landing), it lands T-001..T-003, and one task.train.unity.retry_complete and the train log say why in one line (fails before this change: the by-name retry landed a tree no complete run tested)', () => [
      x.paused && !x.namedLand.length && x.wholeLand.length === 1 && x.wholeLand[0].target !== x.runs[0].target && all3(x.a) && x.rc.length === 1 && /moved/.test(x.rc[0].msg) && x.rc[0].meta?.step === 'retry'
        && x.a.logs.filter((l) => /STUDIO_RETRY_SAME_TREE/.test(l)).length === 1, sum(x)]);
  }
  let j4 = null;
  {
    const x = await runJ('j4', { env: ON, change: (w) => { g(w.R, 'checkout', '-q', 'feat/c'); commitIn(w.R, 'c2.txt', 'c2\n'); g(w.R, 'checkout', '-q', 'dev'); const q = queue(); for (const e of q) if (e.task === 'T-003') e.head = g(w.R, 'rev-parse', 'feat/c').stdout.trim(); fs.writeFileSync(path.join(S, '.studio', 'train', 'unity-queue.json'), JSON.stringify(q)); } });
    j4 = x;
    const newC = g(x.w.R, 'rev-parse', 'feat/c').stdout.trim();
    await guard('3.40 (j4) on, a lane queued again at a new head between the complete run and the retry: a complete land run instead (it merges the new head); no by-name landing (fails before this change: the by-name retry landed the new head untested)', () => [
      x.paused && !x.namedLand.length && x.wholeLand.length === 1 && x.wholeLand[0].heads['feat/c'] === newC && x.runs[0].heads['feat/c'] !== newC && all3(x.a) && x.rc.length === 1, sum(x)]);
  }
  {
    const x = await runJ('joff', { env: { STUDIO_RETRY_SAME_TREE: 'off' }, change: (w) => commitIn(w.GW, 'records/run.txt', 'a record\n') });
    await guard('3.40 (j-off) STUDIO_RETRY_SAME_TREE off, the target moved between the complete run and the retry (j3\'s scenario): the by-name retry lands, as today (the hole), and no retry_complete event', () => [
      x.paused && x.namedLand.length === 1 && x.namedLand[0].target !== x.runs[0].target && all3(x.a) && !x.rc.length && !x.a.logs.some((l) => /STUDIO_RETRY_SAME_TREE/.test(l)), sum(x)]);
  }
  {
    const m = await import(u('harness/engine-steps.mjs').slice(1, -1));
    const t1 = 'a'.repeat(40);
    const pure = typeof m.sameTree === 'function' && m.sameTree(t1, t1) && !m.sameTree('', '') && !m.sameTree(undefined, undefined) && !m.sameTree(null, t1) && !m.sameTree('not a tree', 'not a tree') && !m.sameTree(t1, 'b'.repeat(40));
    const ids = (s) => String(s || '').split(',').map((v) => v.split('@')[0]).join();
    const meta = j4?.rc?.[0]?.meta || {};
    const redTree = j3?.runs?.[0]?.tree;
    await guard('3.40 (j-i1) the comparison is on the tree: equal trees only; an empty, missing or unreadable recorded tree is "not the same"; in j4 the same task ids with one new head were "not the same"; the red complete run\'s tree is never written to the green record (fails before this change: no sameTree)', () => [
      pure && ids(meta.tested?.lanes) === 'T-001,T-002,T-003' && ids(meta.now?.lanes) === 'T-001,T-002,T-003' && meta.tested?.lanes !== meta.now?.lanes && Boolean(redTree) && !(j3?.green || []).some((e) => e.tree === redTree),
      J({ pure, meta, redTree, green: j3?.green })]);
  }
  {
    const move = (w) => commitIn(w.GW, 'records/run.txt', 'a record\n');
    const fl = await runJ('ji2f', { env: ON, cfg: { flakyTests: [FLAKY], retryStages: [] }, change: move });
    const tm = await runJ('ji2t', { env: ON, cfg: { retryStages: [] }, change: move, timeout: true });
    await guard('3.40 (j-i2) on, the target moved before the retry: the flaky retry (engines.<x>.flakyTests) and the quiet time-out retry each become a complete land run; no by-name result lands a tree, on these paths or the stage retry of j3 (fails before this change: both landed by name)', () => [
      fl.paused && tm.paused && !fl.namedLand.length && !tm.namedLand.length && fl.wholeLand.length === 1 && tm.wholeLand.length === 1 && all3(fl.a) && all3(tm.a) && fl.rc[0]?.meta?.step === 'retry' && tm.rc[0]?.meta?.step === 'retry' && /flaky|retry/.test(fl.rc[0]?.msg || '') && evs(/^task\.train\.unity\.timeout_retry$/).length === 1,
      J({ fl: JSON.parse(sum(fl)), tm: JSON.parse(sum(tm)) })]);
  }
  {
    // The time-out retry turned complete says so in its timeout-flake event; rules.ignore forgives only a move of the target.
    const move = (w) => commitIn(w.GW, 'records/run.txt', 'a record\n');
    const tm = await runJ('j7', { env: ON, cfg: { retryStages: [] }, change: move, timeout: true });
    const tf = evs(/^test\.timeout_flake$/);
    await guard('3.40 (j7) on, the quiet time-out retry became a complete land run: its test.timeout_flake event says it passed in a complete land run, not "by name" (fails before this change: "run again by name")', () => [
      tm.paused && tm.wholeLand.length === 1 && tf.length === 1 && /complete land run/.test(tf[0].msg) && !/by name/.test(tf[0].msg), J({ tf: tf.map((e) => e.msg), x: JSON.parse(sum(tm)) })]);
  }
  const rulesOk = path.join(T, 'rules-ok.mjs');
  fs.writeFileSync(rulesOk, "console.log('Passed!');\n");
  const IG = { rules: { test: `node "${fwd(rulesOk)}"`, timeoutMin: 5, ignore: ['records'] } };
  {
    const x = await runJ('j5', { env: ON, cfg: IG, change: (w) => commitIn(w.GW, 'records/run.txt', 'a record\n') });
    await guard('3.40 (j5) on, the target moved only under a rules.ignore path (records/) between the complete run and the retry: the by-name retry lands as today, no retry_complete event (fails before this change: a complete run)', () => [
      x.paused && x.namedLand.length === 1 && x.namedLand[0].target !== x.runs[0].target && all3(x.a) && !x.rc.length, sum(x)]);
  }
  {
    const x = await runJ('j6', { env: ON, cfg: IG, change: (w) => { commitIn(w.GW, 'records/run.txt', 'a record\n'); commitIn(w.GW, 'other.txt', 'other\n'); } });
    await guard('3.40 (j6) on, the target moved under rules.ignore AND in one other file: a complete land run, no by-name landing, retry_complete says the target moved', () => [
      x.paused && !x.namedLand.length && x.wholeLand.length === 1 && all3(x.a) && x.rc.length === 1 && /moved/.test(x.rc[0].msg), sum(x)]);
  }
  {
    const x = await runJ('ji3', { env: ON, cfg: IG, change: (w) => { g(w.R, 'checkout', '-q', 'feat/c'); commitIn(w.R, 'records/lane.txt', 'lane record\n'); g(w.R, 'checkout', '-q', 'dev'); } });
    await guard('3.40 (j-i3) on, a lane\'s own head moved, only under a rules.ignore path: never "the same" (rules.ignore forgives only a move of the target): a complete land run, retry_complete names the lanes', () => [
      x.paused && !x.namedLand.length && x.wholeLand.length === 1 && all3(x.a) && x.rc.length === 1 && /lanes changed/.test(x.rc[0].msg), sum(x)]);
  }

  // ================= K11: the train's own hold is lifted when the target alone is red on that test =================
  const BASE = 'Game.Tests.BaseTests.Run'; const OTHER = 'Game.Tests.OtherTests.Run'; const LANE = 'Game.Tests.LaneTests.Run';
  const held = ['T-011', 'T-012', 'T-013', 'T-014', 'T-015'];
  const bWorld = () => {
    const lanes = { 'feat/a': { 'a.txt': 'a\n' }, 'feat/b': { 'b.txt': 'b\n' }, 'feat/l': { 'l.txt': 'l\n', 'tests/LaneTests.cs': 'class LaneTests {} // red-if: tests/LaneTests.cs\n' } };
    const queued = { 'T-001': 'feat/a', 'T-002': 'feat/b', 'T-003': 'feat/l' };
    for (const [i, t] of [...held, 'T-016', 'T-017', 'T-018'].entries()) { lanes[`feat/h${i + 1}`] = { [`h${i + 1}.txt`]: `h${i + 1}\n` }; queued[t] = `feat/h${i + 1}`; }
    const w = world({ files: { 'base.txt': 'base\n', 'tests/BaseTests.cs': 'class BaseTests {} // red-if: base.txt\n', 'tests/OtherTests.cs': 'class OtherTests {} // red-if: other.txt\n' }, lanes, queued, cfg: { retryStages: [] } });
    // Seeded: five train holds for BaseTests, one for BaseTests and OtherTests, a person's hold with the same wording, one for OtherTests.
    const why = `its own test is red with the batch (${BASE})`;
    const at = new Date().toISOString();
    const trainHold = (t, tests) => ({ trainHold: { by: 'unity-train', why, at, engine: 'unity', ownRed: { head: w.heads[queued[t]], train: 'old-train', tests } } });
    const tasks = Object.fromEntries(held.map((t) => [t, trainHold(t, [BASE])]));
    tasks['T-016'] = trainHold('T-016', [BASE, OTHER]);
    tasks['T-017'] = { trainHold: { ...trainHold('T-017', [BASE]).trainHold, by: 'a-person' } };
    tasks['T-018'] = trainHold('T-018', [OTHER]);
    fs.writeFileSync(holdsFile, JSON.stringify({ tasks }));
    const q = queue(); for (const e of q) if (tasks[e.task]) e.alone = true; fs.writeFileSync(path.join(S, '.studio', 'train', 'unity-queue.json'), JSON.stringify(q));
    return w;
  };
  const rel = () => evs(/^task\.train\.release$/);
  const sumB = (a, w) => J({ a: said(a), rel: rel().map((e) => [e.task, e.msg.slice(0, 200)]), holds: Object.fromEntries(Object.entries(holds()).map(([t, h]) => [t, h.trainHold ? { by: h.trainHold.by, tests: h.trainHold.ownRed?.tests } : h])), q: queue().map((e) => [e.task, e.alone || false]), runs: runsOf(w.ctl).map((r) => ({ srcs: r.srcs, named: r.named, probe: r.probe, code: r.code })) });
  {
    const w = bWorld();
    const t = startTrain('b1', { STUDIO_BASE_RED: 'on' }); await t.ended;
    const a = lastJson(t.so);
    const h = holds();
    const r = rel();
    const liftedOk = held.every((x) => !h[x]?.trainHold && Boolean(qe(x)) && !qe(x).alone && r.filter((e) => e.task === x && new RegExp(`red on port/main alone \\(fix task (T-\\d+|not filed)\\)`).test(e.msg) && e.meta?.train === a.id).length === 1);
    await guard('3.40 (b1) STUDIO_BASE_RED on, five lanes held by the train for one test that this train finds red on the target alone: all five lifted in the same train, one task.train.release each saying "the test is red on port/main alone (fix task <id>)", still queued and no longer "alone" (fails before this change: they stayed held)', () => [
      liftedOk && r.filter((e) => e.meta?.cause === 'base-red').length === 5, sumB(a, w)]);
    await guard('3.40 (b2) a train hold with a second failing test that is green on the target alone (OtherTests) stays, and so does a hold for OtherTests alone', () => [
      Boolean(h['T-016']?.trainHold) && Boolean(h['T-018']?.trainHold) && qe('T-016')?.alone === true, sumB(a, w)]);
    await guard('3.40 (b3) a person\'s hold with the same wording and tests stays', () => [
      h['T-017']?.trainHold?.by === 'a-person' && !r.some((e) => e.task === 'T-017'), sumB(a, w)]);
    await guard('3.40 (b-i1) a lane held by this train because it broke its own test (LaneTests, green on the target alone) is never lifted: its hold records that test and stays (fails before this change: the hold recorded no tests)', () => [
      h['T-003']?.trainHold?.ownRed?.tests?.join() === LANE && !r.some((e) => e.task === 'T-003') && (a.held || []).includes('T-003'), sumB(a, w)]);
    const lifted = runsOf(w.ctl).filter((x) => x.srcs.some((s) => /^feat\/h[1-5]$/.test(s)));
    await guard('3.40 (b-i3) the lift lands nothing: no run of this train had a lifted lane in it and none of them is landed', () => [
      !lifted.length && !held.some((x) => (a.landed || []).includes(x)), sumB(a, w)]);
    // The target is fixed: the lifted lanes go through a whole train like any queued lane.
    commitIn(w.GW, 'tests/BaseTests.cs', 'class BaseTests {} // red-if: gone.txt\n');
    const n0 = runsOf(w.ctl).length;
    const t2 = startTrain('b1b', { STUDIO_BASE_RED: 'on' }); await t2.ended;
    const a2 = lastJson(t2.so);
    const runs2 = runsOf(w.ctl).slice(n0);
    const whole = runs2.filter((x) => !x.named && !x.probe && x.code === 0);
    await guard('3.40 (b-i3) the next train lands the lifted lanes on a complete land run of its own (all their tests ran), never on the lift', () => [
      held.every((x) => (a2.landed || []).includes(x)) && whole.length >= 1 && held.every((x, i) => whole.some((r) => r.srcs.includes(`feat/h${i + 1}`))) && !runs2.some((r) => r.named && !r.probe),
      J({ a2: said(a2), runs2: runs2.map((r) => ({ srcs: r.srcs, named: r.named, probe: r.probe, code: r.code })) })]);
  }
  {
    const w = bWorld();
    const t = startTrain('boff', { STUDIO_BASE_RED: 'off' }); await t.ended;
    const a = lastJson(t.so);
    const h = holds();
    await guard('3.40 (b-off) STUDIO_BASE_RED off, the same train: nothing is lifted (no release event), and the hold the train places records no tests (the holds file as today)', () => [
      [...held, 'T-016', 'T-017', 'T-018'].every((x) => Boolean(h[x]?.trainHold)) && !rel().length && Boolean(h['T-003']?.trainHold) && !('tests' in (h['T-003']?.trainHold?.ownRed || { tests: 1 })) && evs(/^engine\.red_on_target$/).length + evs(/waiting_target$/).length >= 1, sumB(a, w)]);
  }
  {
    // A lift asked with evidence from an older head (at != head) lifts nothing; the same at the head lifts.
    const w = bWorld();
    const tip = g(w.GW, 'rev-parse', 'HEAD').stdout.trim();
    const code = (at) => `import { liftBaseRed } from ${u('harness/unity-train.mjs')};
console.log(JSON.stringify(typeof liftBaseRed === 'function' ? liftBaseRed(process.cwd(), 'unity', { tests: [${JSON.stringify(BASE)}], at: ${JSON.stringify(at)}, head: ${JSON.stringify(tip)}, task: null, target: 'port/main', train: 't' }) : 'none'));`;
    const call = (name, at) => { const f = path.join(S, `.probe-340j-${name}.mjs`); fs.writeFileSync(f, code(at)); const r = spawnSync(process.execPath, [f], { windowsHide: true, cwd: S, env: envOf({ STUDIO_BASE_RED: 'on' }), encoding: 'utf8', timeout: 60000 }); try { return JSON.parse(String(r.stdout).trim().split('\n').pop()); } catch { return { _raw: String(r.stdout || r.stderr).slice(-600) }; } };
    const old = call('bi2a', 'f'.repeat(40));
    const heldOld = held.every((x) => Boolean(holds()[x]?.trainHold));
    const now = call('bi2b', tip);
    await guard('3.40 (b-i2) evidence from an older target head lifts nothing (liftBaseRed with at != the head: no lane lifted, every hold kept); the same evidence at the current head lifts the five (fails before this change: no liftBaseRed)', () => [
      Array.isArray(old) && !old.length && heldOld && Array.isArray(now) && now.slice().sort().join() === held.join(), J({ old, heldOld, now })]);
  }

  try { fs.rmSync(S, { recursive: true, force: true, maxRetries: 8, retryDelay: 500 }); } catch { /* the sweep */ }
  try { fs.rmSync(T, { recursive: true, force: true, maxRetries: 8, retryDelay: 500 }); } catch { /* the sweep */ }
}
