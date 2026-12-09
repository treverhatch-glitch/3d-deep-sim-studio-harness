/**
 * qa/selftest-341b.mjs — 3.41 (b) STUDIO_GUILTY_LANE, on by default since 3.5.0: after a red, a lane leaves the batch only on a
 * run's proof (an owner red alone on the target), the others stay; lanes left land only on a complete green run; a red
 * no single lane reproduces is named `combination` or `flaky` by a written rule (docs/ENGINE-RED.md).
 * A stand-in train studio (as qa/selftest-340s2.mjs): a "test" is tests/<Class>.cs declaring `class <Class>`; it fails
 * when the file its "red-if:" names is in the tree and the file its "red-unless:" names is not; "red-once" fails in the
 * first complete run only. The land stub tests on a detached head and moves the target only when every test passed.
 */
import fs from 'node:fs';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { eventsOf as eventsFileOf, fileUrlOf, fwd, gEnvOf, gitUserCrlfOf, guardCap3000Of, pinnedMachine, readRunsJsonl as runsOf, writeIn as write } from './kit.mjs';

export async function selftest341B({ dir, report, tmpRoot }) {
  const ident = { GIT_AUTHOR_NAME: 't', GIT_AUTHOR_EMAIL: 't@example.invalid', GIT_COMMITTER_NAME: 't', GIT_COMMITTER_EMAIL: 't@example.invalid' };
  const g = gitUserCrlfOf(gEnvOf(ident));
  const guard = guardCap3000Of(report);
  const J = (x) => JSON.stringify(x).slice(0, 2800);
  const T = path.join(tmpRoot, `s341b-${process.pid}`);
  fs.mkdirSync(T, { recursive: true });
  const clean = {};
  for (const k of Object.keys(process.env)) if (/^(CLAUDE|CODEX|CURSOR|AIDER|GEMINI|STUDIO_|AGENT_|AI_AGENT|ANTHROPIC|OPENAI)/i.test(k)) clean[k] = '';
  if (process.platform === 'win32') for (const k of Object.keys(process.env)) if (/^(SystemRoot|windir|SystemDrive|ComSpec|PATHEXT|PATH|TEMP|TMP|USERPROFILE|APPDATA|LOCALAPPDATA|ProgramData|ALLUSERSPROFILE|PUBLIC|ProgramFiles|ProgramFiles\(x86\)|ProgramW6432|CommonProgramFiles|CommonProgramW6432|PSModulePath|PROCESSOR_ARCHITECTURE|NUMBER_OF_PROCESSORS|OS|COMPUTERNAME|HOMEDRIVE|HOMEPATH|USERNAME)$/i.test(k)) clean[k] = process.env[k];
  const base = {
    ...clean, ...ident, ...pinnedMachine(), STUDIO_REFILL_WAKE: 'off', STUDIO_TASK_BUDGET: 'off', STUDIO_GATE_SLOTS: '0', STUDIO_WATCHDOG: 'off', STUDIO_VERIFY_DETACH: 'off', STUDIO_HOOKS_CHECK: 'off',
    STUDIO_MACHINE_SCAN: 'off', STUDIO_RAM_FLOOR_GB: '0', STUDIO_UNITY_MIN_FREE_GB: '0', STUDIO_HEAVY_POLL_MS: '100', STUDIO_HEAVY_WAIT_MIN: '1', STUDIO_HEAVY_PROGRAMS: 'off', STUDIO_CPU_PROBE: 'off',
    STUDIO_HEAVY_SLOTS: '1', STUDIO_ENGINE_SLOTS: '1', STUDIO_UNITY_TRAIN_RETRIES: '0', STUDIO_UNITY_TRAIN_RETRY_MIN: '0', STUDIO_VISUAL_GATE: 'off', STUDIO_REACHABILITY: 'off', STUDIO_HEAVY_OOM_RETRY: 'off',
    STUDIO_ENGINE_KILLED_RETRY_SEC: '0', STUDIO_UNITY_EDITMODE_PLAN: 'off', STUDIO_ENGINE_FULL_LAND_HOURS: 'off', STUDIO_DISK_MIN_FREE_GB: '0', STUDIO_ENGINE_RETRY_STAGES: 'off',
    STUDIO_OWNER_KEY: path.join(tmpRoot, `no-owner-key-341b-${process.pid}.pem`), CI: '', GITHUB_ACTIONS: '', NODE_OPTIONS: '', npm_lifecycle_event: '',
  };
  const S = path.join(tmpRoot, `341b-studio-${process.pid}`);
  fs.cpSync(dir, S, { recursive: true, filter: (src) => !/[\\/](\.git|\.lanes|node_modules)$/.test(src) });
  for (const x of ['.studio', 'studio/beta.json', 'studio/task-holds.json', 'studio/engine', 'studio/game.json', 'studio/mode.json']) fs.rmSync(path.join(S, x), { recursive: true, force: true });
  fs.mkdirSync(path.join(S, '.studio'), { recursive: true });
  const setEngines = (engines) => write(S, 'studio/game.json', `${JSON.stringify({ engines }, null, 2)}\n`);
  setEngines({});
  g(S, 'init', '-q', '-b', 'main'); g(S, 'add', '-A'); g(S, 'commit', '-qm', 'studio', '--no-verify');
  const evFile = path.join(S, '.studio', 'events-341b.jsonl');
  const envOf = (extra = {}) => ({ ...base, AGENT_EVENTS_FILE: evFile, STUDIO_MAIN_ROOT: S, ...extra });
  const ON = { STUDIO_GUILTY_LANE: 'on' };
  const OFF = { STUDIO_GUILTY_LANE: 'off' };
  const evs = (re) => eventsFileOf(evFile)().filter((e) => re.test(e.type));
  const u = fileUrlOf(S);
  const lastJson = (txt) => { const l = String(txt || '').split('\n').filter((x) => x.startsWith('{')).pop(); try { return JSON.parse(l); } catch { return { _raw: String(txt).slice(-2000) }; } };
  const readJ = (rel) => { try { return JSON.parse(fs.readFileSync(path.join(S, rel), 'utf8')); } catch { return null; } };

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
const complete = !named && !probe;
const once = complete && !fs.existsSync(ctl + '-once');
const tests = files.filter((f) => /^tests\\/[A-Za-z_]\\w*\\.cs$/.test(f)).map((f) => { const t = git('show', 'HEAD:' + f).stdout; const r = /red-if:\\s*(\\S+)/.exec(t); const n = /red-unless:\\s*(\\S+)/.exec(t); const o = /red-once(?::\\s*(\\S+))?/.exec(t);
  return { name: 'Game.Tests.' + /class\\s+(\\w+)/.exec(t)[1] + '.Run', red: Boolean(r && files.includes(r[1]) && !(n && files.includes(n[1]))) || Boolean(o && once && !(o[1] && srcs.includes(o[1]))) }; });
const all = tests.filter((t) => !named || named.includes(t.name));
const fails = all.filter((t) => t.red);
if (once && tests.some((t) => t.red && /red-once/.test(git('show', 'HEAD:tests/' + t.name.split('.')[2] + '.cs').stdout))) fs.writeFileSync(ctl + '-once', '1');
if (E.STUDIO_LAND_RESULT) fs.writeFileSync(E.STUDIO_LAND_RESULT, JSON.stringify({ stages: [{ name: 'play', status: fails.length ? 'fail' : 'pass', seconds: 1, total: all.length }] }));
for (const t of fails) console.log('Failed : ' + t.name + '\\n  Expected: 1  But was: 2');
if (fails.length) console.log(fails.length + ' test(s) failed');
if (!fails.length && !probe) git('branch', '-f', target, 'HEAD');
git('checkout', '-q', '--detach', before);
done(fails.length ? 1 : 0, { tree, fails: fails.map((t) => t.name), moved: !fails.length && !probe });
`);
  const trainCode = `import { runUnityTrain } from ${u('harness/unity-train.mjs')};
const handed = []; const logs = [];
const r = await runUnityTrain({ root: process.cwd(), log: (m) => logs.push(String(m)), deps: { handBack: (lane, note, o) => handed.push({ task: lane.task, cause: o?.cause || null }) } });
console.log(JSON.stringify({ id: r.id, landed: r.landed, dropped: (r.dropped || []).map((d) => d.task), held: (r.held || []).map((h) => h.task), handed, logs }));`;
  const runTrain = async (name, extra = {}) => {
    const f = path.join(S, `.probe-341b-${name}.mjs`);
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
  const ownHolds = () => Object.entries(holds()).filter(([, h]) => h?.trainHold?.ownRed && !h.trainHold.ownRed.decided).map(([t]) => t).sort();
  const targetFiles = (R) => g(R, 'ls-tree', '-r', '--name-only', 'port/main').stdout.split('\n').map((x) => x.trim()).filter(Boolean);
  const own = (a) => (a.handed || []).filter((h) => h.cause === 'own-tests').map((h) => h.task).sort();
  const back = (a) => (a.handed || []).filter((h) => h.cause !== 'own-tests').map((h) => h.task).sort();
  const moves = (w) => runsOf(w.ctl).filter((r) => r.moved);
  const brief = (a, w) => ({ runs: runsOf(w.ctl).map((r) => `${r.srcs.map((x) => x.slice(5)).join('+')}:${r.code}${r.probe ? 'p' : ''}${r.named ? 'n' : ''}${r.moved ? 'M' : ''}`), landed: a.landed, handed: a.handed, dropped: a.dropped, held: a.held, raw: a._raw, ev: eventsFileOf(evFile)().filter((e) => /\.(red|blame|bisect|flaky|dropped|retry_complete|done)$/.test(e.type)).map((e) => `${e.type.split('.').pop()}:${e.meta?.rule || ''}:${e.msg.slice(0, 100)}`).slice(-6), logs: (a.logs || []).filter((l) => /hand|held|own|alone|blame|flaky|combination|GUILTY/i.test(l)).slice(-3).map((l) => l.slice(0, 160)) });
  const doneMeta = () => evs(/\.done$/).pop()?.meta || {};
  // b1: T-101 changes its own test Xtest (on the target, red when y-break.txt is in the tree); T-102 brings y-break.txt.
  const b1 = () => world({ files: { 'base.txt': 'b\n', 'tests/Xtest.cs': 'class Xtest {} // red-if: y-break.txt\n' }, lanes: { 'T-101': { 'tests/Xtest.cs': 'class Xtest {} // red-if: y-break.txt\n// a clearer message\n' }, 'T-102': { 'y-break.txt': 'x\n' }, 'T-103': { 'c.txt': 'c\n' } } });
  // b2: the fallout: T-201 breaks shared.txt; T-202 and T-203 each bring two tests that read it; the target has three.
  const red = (c) => `class ${c} {} // red-if: shared.txt\n`;
  const b2 = (extra = {}) => {
    const files = { 'base.txt': 'b\n', 'tests/Core1.cs': red('Core1'), 'tests/Core2.cs': red('Core2'), 'tests/Core3.cs': red('Core3'), ...(extra.files || {}) };
    const lanes = { 'T-201': { 'shared.txt': 'broken\n' }, 'T-202': { 'tests/LaneB1.cs': red('LaneB1'), 'tests/LaneB2.cs': red('LaneB2') }, 'T-203': { 'tests/LaneC1.cs': red('LaneC1'), 'tests/LaneC2.cs': red('LaneC2') }, 'T-204': { 'd.txt': 'd\n' }, 'T-205': { 'e.txt': 'e\n' } };
    return world({ files, lanes, cfg: extra.cfg || {} });
  };
  const FOUR = ['T-202', 'T-203', 'T-204', 'T-205'];

  try {
    {
      const w = b1();
      const a = await runTrain('b1', ON);
      const dm = doneMeta();
      await guard('3.41 (b1) on: a red on T-101\'s own test that T-102 broke: T-101 is not held (no own-test hold, no own-tests hand-back), the by-name runs show T-102 red with it alone, T-102 is handed back, T-101 and T-103 land; the target never holds y-break.txt (fails before: T-101 was held on ownership)', () => [
        !ownHolds().length && !own(a).length && back(a).join() === 'T-102' && ['T-101', 'T-103'].every((t) => (a.landed || []).includes(t)) && !(a.landed || []).includes('T-102') && !targetFiles(w.R).includes('y-break.txt')
          && runsOf(w.ctl).some((r) => r.probe && r.srcs.length === 1 && r.srcs[0] === 'feat/t-102' && r.code === 1), J(brief(a, w))]);
      await guard('3.41 (b7) on: the train\'s done event carries blame { proven: 1, suspected: 0, byNameRuns: the by-name runs the stub saw } (fails before: no blame field)', () => [
        dm.blame?.proven === 1 && dm.blame?.suspected === 0 && dm.blame?.byNameRuns === runsOf(w.ctl).filter((r) => r.named).length && dm.blame.byNameRuns > 0, J({ blame: dm.blame, named: runsOf(w.ctl).filter((r) => r.named).length, ...brief(a, w), logs: (a.logs || []).filter((l) => /by name|alone|bisect|without|confirm|reus|kept/i.test(l)).map((l) => l.slice(30, 200)) })]);
      const w2 = b1();
      const o = await runTrain('b1off', OFF);
      await guard('3.41 (b-off) STUDIO_GUILTY_LANE off, b1\'s train: T-101 is held on ownership (own-tests hand-back), as today; no owner-alone run, no rule on any event, no blame on the done event', () => [
        ownHolds().join() === 'T-101' && own(o).join() === 'T-101' && !('blame' in doneMeta()) && !eventsFileOf(evFile)().some((e) => e.meta && 'rule' in e.meta && /combination|flaky|capped|no-names/.test(String(e.meta.rule)))
          && /they leave the batch, held off trains/.test(evs(/\.red$/)[0]?.msg || ''), J(brief(o, w2))]);
    }
    {
      const w = b2();
      const a = await runTrain('b2', ON);
      const fourRun = runsOf(w.ctl).findIndex((r) => !r.probe && !r.named && r.srcs.length === 4 && FOUR.every((t) => r.srcs.includes(`feat/${t.toLowerCase()}`)));
      await guard('3.41 (b2) on: five lanes, T-201 guilty, its fallout red in T-202\'s and T-203\'s own tests: exactly one hand-back (T-201), no own-test hold, and the four are in the next complete run and land (fails before: T-202 and T-203 were held)', () => [
        (a.handed || []).length === 1 && back(a).join() === 'T-201' && !ownHolds().length && fourRun >= 0 && FOUR.every((t) => (a.landed || []).includes(t)) && !targetFiles(w.R).includes('shared.txt'), J(brief(a, w))]);
      const w2 = b2();
      const o = await runTrain('b2off', OFF);
      await guard('3.41 (b-off) off, b2\'s train: T-202 and T-203 are held on ownership (own-tests), as today; the done event has no blame', () => [
        ownHolds().join() === 'T-202,T-203' && own(o).join() === 'T-202,T-203' && !('blame' in doneMeta()), J(brief(o, w2))]);
    }
    for (const same of [false, true]) {
      // b3: T-301 breaks Core1; Flk is red once, in the first complete run without T-301 (a listed flaky test).
      const w = world({ files: { 'base.txt': 'b\n', 'tests/Core1.cs': 'class Core1 {} // red-if: brk.txt\n', 'tests/Flk.cs': 'class Flk {} // red-once: feat/t-301\n' }, lanes: { 'T-301': { 'brk.txt': 'x\n' }, 'T-302': { 'b.txt': 'b\n' }, 'T-303': { 'c.txt': 'c\n' }, 'T-304': { 'd.txt': 'd\n' }, 'T-305': { 'e.txt': 'e\n' } }, cfg: { flakyTests: ['Game.Tests.Flk.Run'] } });
      const a = await runTrain(`b3-${same}`, { ...ON, STUDIO_RETRY_SAME_TREE: same ? 'on' : 'off' });
      const runs = runsOf(w.ctl);
      const mv = moves(w);
      const firstMove = runs.findIndex((r) => r.moved);
      const greenFour = runs.findIndex((r) => !r.probe && !r.named && r.code === 0 && r.srcs.length === 4);
      await guard(`3.41 (b3${same ? '-same' : ''}) on${same ? ', STUDIO_RETRY_SAME_TREE on' : ''}: after T-301 is handed back, the four land only on a complete green run of the four-lane tree (the flaky test's retry is a complete run, not by name); every run that moved the target was complete (fails before: the retry by name landed them)`, () => [
        back(a).join() === 'T-301' && ['T-302', 'T-303', 'T-304', 'T-305'].every((t) => (a.landed || []).includes(t)) && mv.length >= 1 && mv.every((r) => !r.named && !r.probe) && greenFour >= 0 && greenFour <= firstMove, J(brief(a, w))]);
    }
    {
      // b4 / b-i2: T-401 brings a new test Newt (red when y.txt is in the tree), T-402 brings y.txt: red together only.
      const w = world({ files: { 'base.txt': 'b\n' }, lanes: { 'T-401': { 'tests/Newt.cs': 'class Newt {} // red-if: y.txt\n' }, 'T-402': { 'y.txt': 'y\n' }, 'T-403': { 'c.txt': 'c\n' } } });
      const a = await runTrain('b4', ON);
      const comb = evs(/\.blame$/).filter((e) => e.meta?.rule === 'combination');
      await guard('3.41 (b4) on: a red that no single lane reproduces and that is red together again is a combination: T-402 (queued last in the smallest red set) is handed back, a blame event with rule "combination" names T-401 and T-402 and the test; T-401 and T-403 go on and land (fails before: T-401 was held, T-402 landed)', () => [
        back(a).join() === 'T-402' && !own(a).length && comb.length === 1 && ['T-401', 'T-402'].every((t) => comb[0].meta.lanes?.includes(t)) && comb[0].meta.tests?.includes('Game.Tests.Newt.Run') && ['T-401', 'T-403'].every((t) => (a.landed || []).includes(t)) && !(a.landed || []).includes('T-402'), J(brief(a, w))]);
      await guard('3.41 (b-i2) on: in that combination no lane landed without a complete green run: every run that moved the target was complete and had no failing test, and the target never holds Newt.cs and y.txt together', () => [
        moves(w).every((r) => !r.named && !r.probe && !(r.fails || []).length) && !(targetFiles(w.R).includes('y.txt') && targetFiles(w.R).includes('tests/Newt.cs')) && comb.length === 1, J(brief(a, w))]);
    }
    {
      // b5: Flaky is red in the first complete run only; nobody's change breaks it.
      const w = world({ files: { 'base.txt': 'b\n', 'tests/Flaky.cs': 'class Flaky {} // red-once\n' }, lanes: { 'T-501': { 'a.txt': 'a\n' }, 'T-502': { 'b.txt': 'b\n' }, 'T-503': { 'c.txt': 'c\n' } } });
      const a = await runTrain('b5', ON);
      const fl = evs(/\.flaky$/).filter((e) => e.meta?.rule === 'flaky');
      await guard('3.41 (b5) on: red together once, green on the repeat: a flaky event with rule "flaky" names the test and the lanes, nobody is handed back, and the three land only on a complete green run (fails before: no flaky event, no rule)', () => [
        fl.length === 1 && fl[0].meta.tests?.includes('Game.Tests.Flaky.Run') && ['T-501', 'T-502', 'T-503'].every((t) => fl[0].meta.lanes?.includes(t)) && !(a.handed || []).length && ['T-501', 'T-502', 'T-503'].every((t) => (a.landed || []).includes(t)) && moves(w).every((r) => !r.named && !r.probe), J(brief(a, w))]);
    }
    {
      // b6: two owners (T-601, T-602 each change their own test on the target), T-603 breaks both; cap 1.
      const w = world({ files: { 'base.txt': 'b\n', 'tests/Pone.cs': 'class Pone {} // red-if: z.txt\n', 'tests/Ptwo.cs': 'class Ptwo {} // red-if: z.txt\n' }, lanes: { 'T-601': { 'tests/Pone.cs': 'class Pone {} // red-if: z.txt\n// one\n' }, 'T-602': { 'tests/Ptwo.cs': 'class Ptwo {} // red-if: z.txt\n// two\n' }, 'T-603': { 'z.txt': 'z\n' } } });
      const a = await runTrain('b6', { ...ON, STUDIO_ENGINE_BISECT_MAX: '1' });
      const cap = evs(/\.blame$/).filter((e) => e.meta?.rule === 'capped');
      await guard('3.41 (b6) on, STUDIO_ENGINE_BISECT_MAX 1, two owners: today\'s behaviour (both held on ownership, no owner-alone run) and a blame event with rule "capped" says the cap was reached; the done event counts them as suspected (fails before: no such event)', () => [
        own(a).join() === 'T-601,T-602' && cap.length === 1 && /STUDIO_ENGINE_BISECT_MAX/.test(cap[0].msg) && !runsOf(w.ctl).some((r) => r.probe && r.srcs.length === 1 && r.srcs[0] !== 'feat/t-603' && /t-60[12]/.test(r.srcs[0])) && doneMeta().blame?.suspected === 2, J({ ...brief(a, w), blame: doneMeta().blame })]);
    }
    {
      // b-i1: T-701 breaks Core1; T-702 breaks Ot, which shows only once brk.txt is gone (no by-name run ever runs Ot).
      const w = world({ files: { 'base.txt': 'b\n', 'tests/Core1.cs': 'class Core1 {} // red-if: brk.txt\n', 'tests/Ot.cs': 'class Ot {} // red-if: z.txt red-unless: brk.txt\n' }, lanes: { 'T-701': { 'brk.txt': 'x\n' }, 'T-702': { 'z.txt': 'z\n' }, 'T-703': { 'c.txt': 'c\n' }, 'T-704': { 'd.txt': 'd\n' } } });
      const a = await runTrain('bi1', ON);
      await guard('3.41 (b-i1) on: T-701 is dropped; T-702\'s failure sits in a test the by-name runs never ran: the lanes left do not land until a complete run is green; T-702\'s failure is found and T-702 does not land; every run that moved the target was complete with no failing test', () => [
        !(a.landed || []).some((t) => ['T-701', 'T-702'].includes(t)) && ['T-703', 'T-704'].every((t) => (a.landed || []).includes(t)) && !targetFiles(w.R).includes('z.txt') && !targetFiles(w.R).includes('brk.txt') && moves(w).every((r) => !r.named && !r.probe && !(r.fails || []).length), J(brief(a, w))]);
    }
    {
      // b-i3: the suspicion (owner T-802, the only lane changing Xtest) points away from the guilty T-801, queued first.
      const w = world({ files: { 'base.txt': 'b\n', 'tests/Xtest.cs': 'class Xtest {} // red-if: y-break.txt\n' }, lanes: { 'T-801': { 'y-break.txt': 'x\n' }, 'T-802': { 'tests/Xtest.cs': 'class Xtest {} // red-if: y-break.txt\n// clearer\n' }, 'T-803': { 'c.txt': 'c\n' } } });
      const a = await runTrain('bi3', ON);
      await guard('3.41 (b-i3) on: a lane proven guilty by a run never stays because the suspicion pointed at another: T-801 is handed back and never lands, the target never holds y-break.txt, the suspect T-802 is not held and lands', () => [
        back(a).join() === 'T-801' && !(a.landed || []).includes('T-801') && !targetFiles(w.R).includes('y-break.txt') && !ownHolds().length && (a.landed || []).includes('T-802'), J(brief(a, w))]);
    }
  } catch (e) { report?.('3.41 (b) the unit crashed', false, String(e?.stack || e).slice(0, 1500)); }

  try { fs.rmSync(S, { recursive: true, force: true, maxRetries: 8, retryDelay: 500 }); } catch { /* the sweep */ }
  try { fs.rmSync(T, { recursive: true, force: true, maxRetries: 8, retryDelay: 500 }); } catch { /* the sweep */ }
}
