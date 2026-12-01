/**
 * qa/selftest-330m.mjs — 3.30 (m): the measures the baseline lacked. engine.land names its train, round, mode and the
 * stages it skipped; a hand-back says its cause and the lane's head; a stand-in's act carries actor, onBehalfOf and one
 * act id; an upgrade under a running train needs --why and records it; scripts/baseline.py is the frozen file and
 * runs; the event names it reads are still emitted. Scaffolding as qa/selftest-320h.mjs and 296e.mjs.
 */
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { spawn, spawnSync } from 'node:child_process';
import { eventsOf as eventsFileOf, fileUrlOf as fileUrlRelSOf, fwd, gEnvOf, gitUserCrlfOf, guardCap3000Of, out, pinnedMachine, queueUnityOf, writeIn as write } from './kit.mjs';

export async function selftest330M({ dir, report, tmpRoot }) {
  const ident = { GIT_AUTHOR_NAME: 't', GIT_AUTHOR_EMAIL: 't@example.invalid', GIT_COMMITTER_NAME: 't', GIT_COMMITTER_EMAIL: 't@example.invalid' };
  const g = gitUserCrlfOf(gEnvOf(ident));
  const guard = guardCap3000Of(report);
  const T = path.join(tmpRoot, `s330m-${process.pid}`);
  fs.mkdirSync(T, { recursive: true });
  const clean = {};
  if (process.platform === 'win32') for (const k of Object.keys(process.env)) if (/^(SystemRoot|windir|SystemDrive|ComSpec|PATHEXT|PATH|TEMP|TMP|USERPROFILE|APPDATA|LOCALAPPDATA|ProgramData|ALLUSERSPROFILE|PUBLIC|ProgramFiles|ProgramFiles\(x86\)|ProgramW6432|CommonProgramFiles|CommonProgramW6432|PSModulePath|PROCESSOR_ARCHITECTURE|NUMBER_OF_PROCESSORS|OS|COMPUTERNAME|HOMEDRIVE|HOMEPATH|USERNAME)$/i.test(k)) clean[k] = process.env[k];
  for (const k of Object.keys(process.env)) if (/^(CLAUDE|CODEX|CURSOR|AIDER|GEMINI|STUDIO_|AGENT_|AI_AGENT|ANTHROPIC|OPENAI)/i.test(k)) clean[k] = '';
  const base = {
    ...clean, ...ident, ...pinnedMachine(), STUDIO_REFILL_WAKE: 'off', STUDIO_TASK_BUDGET: 'off', STUDIO_GATE_SLOTS: '0', STUDIO_WATCHDOG: 'off', STUDIO_VERIFY_DETACH: 'off', STUDIO_HOOKS_CHECK: 'off',
    STUDIO_MACHINE_SCAN: 'off', STUDIO_RAM_FLOOR_GB: '0', STUDIO_UNITY_MIN_FREE_GB: '0', STUDIO_HEAVY_POLL_MS: '100', STUDIO_HEAVY_WAIT_MIN: '0.5', STUDIO_HEAVY_PROGRAMS: 'off', STUDIO_CPU_PROBE: 'off',
    STUDIO_HEAVY_SLOTS: '1', STUDIO_UNITY_TRAIN_RETRIES: '0', STUDIO_UNITY_TRAIN_RETRY_MIN: '0', STUDIO_VISUAL_GATE: 'off', STUDIO_REACHABILITY: 'off',
    STUDIO_ENGINE_KILLED_RETRY_SEC: '0', STUDIO_UNITY_EDITMODE_PLAN: 'off', STUDIO_ENGINE_FULL_LAND_HOURS: 'off',
    STUDIO_OWNER_KEY: path.join(tmpRoot, `no-owner-key-330m-${process.pid}.pem`), CI: '', GITHUB_ACTIONS: '', NODE_OPTIONS: '', npm_lifecycle_event: '',
  };
  const S = path.join(tmpRoot, `330m-studio-${process.pid}`);
  fs.cpSync(dir, S, { recursive: true, filter: (src) => !/[\\/](\.git|\.lanes|node_modules)$/.test(src) });
  for (const x of ['.studio', 'studio/beta.json', 'studio/task-holds.json', 'studio/engine', 'studio/game.json', 'studio/mode.json']) fs.rmSync(path.join(S, x), { recursive: true, force: true });
  fs.mkdirSync(path.join(S, '.studio'), { recursive: true });
  const setEngines = (engines) => write(S, 'studio/game.json', `${JSON.stringify({ engines }, null, 2)}\n`);
  setEngines({});
  g(S, 'init', '-q', '-b', 'main'); g(S, 'add', '-A'); g(S, 'commit', '-qm', 'studio', '--no-verify');
  const evFile = path.join(S, '.studio', 'events-330m.jsonl');
  const envOf = (extra = {}) => ({ ...base, AGENT_EVENTS_FILE: evFile, STUDIO_MAIN_ROOT: S, ...extra });
  const evs = (re) => eventsFileOf(evFile)().filter((e) => re.test(e.type));
  const u = fileUrlRelSOf(S);
  let pn = 0;
  const probe = (code, extra = {}) => {
    const f = path.join(S, `.probe-330m-${++pn}.mjs`);
    fs.writeFileSync(f, code);
    const r = spawnSync(process.execPath, [f], { windowsHide: true, cwd: S, env: envOf(extra), encoding: 'utf8', timeout: 300000 });
    try { fs.rmSync(f, { force: true }); } catch { /* left for the sweep */ }
    const l = String(r.stdout || '').split('\n').filter((x) => x.startsWith('{')).pop();
    try { return JSON.parse(l); } catch { return { _raw: out(r).slice(-2500) }; }
  };
  const resetState = () => { for (const x of ['train', 'engine', 'comm', 'gates', 'tmp', 'locks']) fs.rmSync(path.join(S, '.studio', x), { recursive: true, force: true, maxRetries: 8, retryDelay: 500 }); fs.writeFileSync(evFile, ''); };
  const boardFile = path.join(S, '.studio', 'board-330m.json');
  fs.writeFileSync(boardFile, JSON.stringify({ inProgress: [], backlog: [], done: [] }));
  const J = (x) => JSON.stringify(x).slice(0, 2800);
  let rn = 0;
  const engineRepo = (lanes, { moveTarget = null } = {}) => {
    const R = path.join(T, `repo-${++rn}`);
    const GW = path.join(T, `gate-${rn}`);
    fs.mkdirSync(R, { recursive: true });
    g(R, 'init', '-q', '-b', 'port/main');
    write(R, 'base.txt', 'b\n');
    g(R, 'add', '-A'); g(R, 'commit', '-qm', 'start');
    g(R, 'checkout', '-q', '-b', 'dev');
    const heads = {};
    for (const [br, files] of Object.entries(lanes)) {
      g(R, 'checkout', '-q', '-B', br, 'port/main');
      for (const [f, t] of Object.entries(files)) write(R, f, t);
      g(R, 'add', '-A'); g(R, 'commit', '-qm', `${br} work`, '--allow-empty');
      heads[br] = g(R, 'rev-parse', br).stdout.trim();
      g(R, 'checkout', '-q', 'dev');
    }
    if (moveTarget) { g(R, 'checkout', '-q', 'port/main'); for (const [f, t] of Object.entries(moveTarget)) write(R, f, t); g(R, 'add', '-A'); g(R, 'commit', '-qm', 'target moves'); g(R, 'checkout', '-q', 'dev'); }
    g(R, 'worktree', 'add', '-q', GW, 'port/main');
    return { R, GW, heads };
  };
  // Merges each branch given; a branch that has a file bad.txt with BAD in it makes the run red (exit 1) before it merges.
  const landStub = path.join(T, 'land-stub.mjs');
  fs.writeFileSync(landStub, `import { spawnSync } from 'node:child_process';
const [gw, ...srcs] = process.argv.slice(2);
const git = (cwd, ...a) => spawnSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@example.invalid', ...a], { cwd, encoding: 'utf8', windowsHide: true });
if (srcs.some((s) => (git(gw, 'show', 'refs/heads/' + s + ':bad.txt').stdout || '').includes('BAD'))) { console.log('  Failed Game.Tests.Bad.Works [3 ms]'); process.exit(1); }
for (const s of srcs) git(gw, 'merge', '--no-ff', '-m', 'land ' + s, 'refs/heads/' + s);
console.log('landed ' + srcs.join(' '));
`);
  const rulesStub = path.join(T, 'rules-stub.mjs');
  fs.writeFileSync(rulesStub, `import fs from 'node:fs';
const s = fs.existsSync('rules-bad.txt') ? fs.readFileSync('rules-bad.txt', 'utf8') : '';
if (s.includes('BAD')) { console.log('  Failed Game.Tests.Rules.Works [3 ms]'); console.log('  Error Message:'); console.log('   wrong'); process.exit(1); }
console.log('  Passed Game.Tests.Rules.Works [1 ms]');
`);
  const cfgFor = (E, extra = {}) => ({ land: `node "${fwd(landStub)}" "${fwd(E.GW)}" {branch}`, target: 'port/main', cwd: fwd(E.R), gateWorktree: fwd(E.GW), timeoutMin: 5, rules: false, ...extra });
  const queue = queueUnityOf(S);
  const TRAIN = `import fs from 'node:fs'; import { runUnityTrain } from ${u('harness/unity-train.mjs')};
const deps = { board: () => JSON.parse(fs.readFileSync(${JSON.stringify(boardFile)}, 'utf8')), handBack: () => {} };
const logs = [];
const r = await runUnityTrain({ root: process.cwd(), log: (m) => logs.push(String(m)), deps });
console.log(JSON.stringify({ id: r.id, landed: r.landed, dropped: r.dropped, logs: logs.slice(-3).map((l) => l.slice(0, 160)) }));`;
  const holders = [];
  const holder = () => { const k = spawn(process.execPath, ['-e', 'setTimeout(() => {}, 600000)'], { windowsHide: true, stdio: 'ignore' }); holders.push(k); return k.pid; };
  const task = (args, extra = {}) => spawnSync(process.execPath, ['harness/task.mjs', ...args], { windowsHide: true, cwd: S, env: envOf(extra), encoding: 'utf8', timeout: 120000 });

  try {
    // ================= m1: engine.land meta =================
    {
      resetState();
      const E = engineRepo({ 'port/a': { 'a.txt': 'a\n' }, 'port/b': { 'b.txt': 'b\n' } });
      setEngines({ unity: cfgFor(E) });
      queue(E, [['T-11', 'port/a'], ['T-12', 'port/b']]);
      const r = probe(TRAIN);
      const land = evs(/^engine\.land$/)[0]?.meta || {};
      const alone = probe(`import { runUnityGate } from ${u('harness/unity-gate.mjs')};
const r = await runUnityGate({ engine: 'unity', task: 'T-31', branch: 'port/a', landMeta: { train: 'TR-1', round: 2, mode: 'by-name', tests: 'skipped:play' } });
const t = await runUnityGate({ engine: 'unity', task: 'T-32', branch: 'port/a', landMeta: { train: 'TR-1', round: 3, mode: 'target', tests: 'all' } });
console.log(JSON.stringify({ a: r.status, b: t.status }));`);
      const byName = evs(/^engine\.land$/).find((e) => e.meta?.mode === 'by-name')?.meta || {};
      const target = evs(/^engine\.land$/).find((e) => e.meta?.mode === 'target')?.meta || {};
      await guard('3.30 (m1) engine.land names its train, round, mode and skipped stages: a batch land run has the train id, round 1, mode batch and tests all; a by-name run says by-name and skipped:play; a target run says target (fails before the change: no train, round, mode or tests in the event)', () => [
        r.landed?.join() === 'T-11,T-12' && land.train === r.id && Boolean(r.id) && land.round === 1 && land.mode === 'batch' && land.tests === 'all'
          && byName.train === 'TR-1' && byName.round === 2 && byName.tests === 'skipped:play' && target.mode === 'target' && target.round === 3, J({ r, land, alone, byName, target })]);
    }
    // ================= m2: cause and head on a hand-back =================
    {
      const causes = {};
      const heads = {};
      const run = (name, lanes, { moveTarget = null, cfg = {} } = {}) => {
        resetState();
        const E = engineRepo(lanes, { moveTarget });
        setEngines({ unity: cfgFor(E, cfg) });
        queue(E, Object.keys(lanes).map((b, i) => [`T-${20 + i}`, b]));
        const r = probe(TRAIN);
        const d = evs(/^task\.train\.unity\.dropped$/);
        causes[name] = d.map((e) => e.meta?.cause).join();
        heads[name] = d.map((e) => e.meta?.head === E.heads[Object.keys(lanes)[Number(String(e.task).slice(2)) - 20]]).join();
        return r;
      };
      run('conflict', { 'port/c': { 'base.txt': 'lane\n' } }, { moveTarget: { 'base.txt': 'target\n' } });
      run('empty', { 'port/e': {} });
      run('land-red', { 'port/r': { 'bad.txt': 'BAD\n' } });
      run('rules', { 'port/u': { 'rules-bad.txt': 'BAD\n' } }, { cfg: { rules: { test: `node "${fwd(rulesStub)}"`, ignore: [] } } });
      await guard('3.30 (m2) every hand-back event has meta.cause in the fixed words and meta.head, the lane\'s head: a lane that conflicts with the target (conflict), a lane with no change (empty), a red land run (land-red) and a red rules check (rules) (fails before the change: no cause on a conflict or a red land run, no head)', () => [
        causes.conflict === 'conflict' && causes.empty === 'empty' && causes['land-red'] === 'land-red' && causes.rules === 'rules' && Object.values(heads).every((h) => h === 'true'), J({ causes, heads })]);
    }
    // ================= m3: a stand-in's cancel =================
    {
      resetState();
      write(S, 'studio/beta.json', `${JSON.stringify({ on: true, by: 'Owner Name', at: new Date().toISOString(), agents: ['stand-in-a'], why: 'a test' }, null, 2)}\n`);
      g(S, 'add', '-A'); g(S, 'commit', '-qm', 'beta on', '--no-verify');
      const E = engineRepo({});
      setEngines({ unity: cfgFor(E) });
      write(S, '.studio/locks/unity-train.lock', JSON.stringify({ id: 'TR-330', pid: holder(), at: Date.now(), lanes: [], targetAt: null }));
      const c = task(['train', 'cancel', '--engine', 'unity', '--by', 'stand-in-a', '--why', 'a test'], { STUDIO_LOCK_OWNER: 'stand-in-a' });
      const cx = evs(/^task\.train\.unity\.cancelled$/)[0];
      const use = evs(/^beta\.use$/)[0];
      await guard('3.30 (m3) a train cancelled by the owner\'s stand-in: the cancelled event says actor stand-in-a and onBehalfOf the owner, the beta.use event of the same act carries the same actor, onBehalfOf and one act id; the top-level agent is as before (fails before the change: no actor, onBehalfOf or act)', () => [
        c.status === 0 && cx?.meta?.actor === 'stand-in-a' && cx.meta.onBehalfOf === 'Owner Name' && cx.agent === 'stand-in-a' && Boolean(cx.meta.act) && cx.meta.act === use?.meta?.act && use.meta.actor === 'stand-in-a' && use.meta.onBehalfOf === 'Owner Name', J({ out: out(c).slice(-400), cx, use })]);
      resetState();
      write(S, '.studio/locks/unity-train.lock', JSON.stringify({ id: 'TR-331', pid: holder(), at: Date.now(), lanes: [], targetAt: null }));
      const c2 = task(['train', 'cancel', '--engine', 'unity', '--by', 'person-a', '--why', 'a test']);
      const cx2 = evs(/^task\.train\.unity\.cancelled$/)[0];
      await guard('3.30 (m3b) the same cancel by a person in their own shell: actor is the person, onBehalfOf null, no act id', () => [
        c2.status === 0 && cx2?.meta?.actor === 'person-a' && cx2.meta.onBehalfOf === null && !cx2.meta.act, J({ c2: out(c2).slice(-300), cx2 })]);
    }
    // ================= m4: an upgrade under a running train =================
    {
      const U = path.join(T, 'up');
      fs.cpSync(dir, U, { recursive: true, filter: (src) => !/[\\/](\.git|\.lanes|node_modules)$/.test(src) });
      fs.rmSync(path.join(U, '.studio'), { recursive: true, force: true });
      fs.writeFileSync(path.join(U, '.env'), '');
      write(U, '.studio/events-330m.jsonl', '');
      g(U, 'init', '-q', '-b', 'main'); g(U, 'config', 'core.autocrlf', 'false'); g(U, 'add', '-A'); g(U, 'commit', '-qm', 'studio', '--no-verify');
      g(U, 'checkout', '-q', '-b', 'release');
      fs.writeFileSync(path.join(U, 'harness', 'zz-330m-update.mjs'), 'export const updated = true;\n');
      const pkg = JSON.parse(fs.readFileSync(path.join(U, 'package.json'), 'utf8'));
      fs.writeFileSync(path.join(U, 'package.json'), `${JSON.stringify({ ...pkg, version: '9.9.9' }, null, 2)}\n`);
      g(U, 'add', '-A'); g(U, 'commit', '-qm', 'release 9.9.9', '--no-verify');
      const bare = path.join(T, 'up-remote');
      g(T, 'init', '-q', '--bare', '-b', 'main', bare);
      g(U, 'remote', 'add', 'origin', bare); g(U, 'push', '-q', 'origin', 'release:main');
      g(U, 'checkout', '-q', 'main');
      write(U, '.studio/locks/unity-train.lock', JSON.stringify({ id: '20260101-130000-77', pid: holder(), at: Date.now(), by: 'train-daemon' }));
      const upEv = path.join(U, '.studio', 'events-330m.jsonl');
      const upgrade = (args) => spawnSync(process.execPath, ['harness/upgrade-guard.mjs', ...args], { windowsHide: true, cwd: U, encoding: 'utf8', env: { ...base, AGENT_EVENTS_FILE: upEv, STUDIO_UPGRADE_REFRESH: 'off', STUDIO_MAIN_ROOT: '' }, timeout: 240000 });
      const h0 = g(U, 'rev-parse', 'HEAD').stdout.trim();
      const none = upgrade(['--merge', 'origin/main', '--by', 'Dana']);
      const noWhy = upgrade(['--merge', 'origin/main', '--by', 'Dana', '--during-train']);
      const untouched = g(U, 'rev-parse', 'HEAD').stdout.trim() === h0;
      const over = upgrade(['--merge', 'origin/main', '--by', 'Dana', '--during-train', '--why', 'the train is stuck on a dead disk']);
      const merged = eventsFileOf(upEv)().find((e) => e.type === 'upgrade.merged');
      await guard('3.30 (m4) an upgrade under a running train is refused naming the train and when it started; --during-train without --why is refused too; with --by and --why it merges and the upgrade.merged event records the reason and the train (fails before the change: --during-train needed no reason and recorded nothing)', () => [
        none.status === 1 && /an? unity train is running \(train 20260101-130000-77, pid \d+, since \d{4}-\d\d-\d\d \d\d:\d\d UTC\)/.test(out(none)) && noWhy.status === 1 && /--why/.test(out(noWhy)) && untouched
          && over.status === 0 && merged?.meta?.duringTrain?.why === 'the train is stuck on a dead disk' && merged.meta.duringTrain.trains?.[0]?.id === '20260101-130000-77' && merged.meta.duringTrain.trains[0].kind === 'unity', J({ none: out(none).slice(-300), noWhy: out(noWhy).slice(-300), over: out(over).slice(-300), meta: merged?.meta })]);
    }
    // ================= m5: the frozen script =================
    {
      let sha = '';
      try { sha = crypto.createHash('sha256').update(fs.readFileSync(path.join(dir, 'scripts', 'baseline.py'))).digest('hex'); } catch { /* the check says it is missing */ }
      const F = path.join(T, 'tiny');
      fs.mkdirSync(F, { recursive: true });
      fs.writeFileSync(path.join(F, 'events.jsonl'), `${JSON.stringify({ ts: '2026-01-01T00:00:00Z', type: 'task.added', task: 'T-1', agent: 'a' })}\n`);
      const r = spawnSync(process.execPath, ['scripts/baseline-run.mjs', F], { windowsHide: true, cwd: dir, encoding: 'utf8', timeout: 120000 });
      const py = spawnSync('python3', ['--version'], { windowsHide: true, encoding: 'utf8' });
      let j = null; try { j = JSON.parse(r.stdout); } catch { /* shown below */ }
      const none = spawnSync(process.execPath, ['scripts/baseline-run.mjs', F], { windowsHide: true, cwd: dir, encoding: 'utf8', env: { ...process.env, PATH: path.join(T, 'no-python') }, timeout: 120000 });
      await guard('3.30 (m5) scripts/baseline.py is byte for byte the frozen file (SHA-256 663db319...e9076); npm run baseline runs it on a tiny events file (one event read, its own hash printed) and says plainly when Python is missing (fails before the change: no such file or command)', () => [
        sha === '663db319d3a78d08ba4e6d528ee34d330ce29d7389ee07cd5c1d39b5675e9076' && (py.error ? true : r.status === 0 && j?.events === 1 && j.script_sha256 === sha) && none.status === 2 && /Python 3 is not installed/.test(out(none)), J({ sha, status: r.status, j: j && { events: j.events }, none: out(none).slice(-200) })]);
    }
    // ================= m6: the event names the script reads =================
    {
      const C = path.join(T, 'names');
      fs.mkdirSync(path.join(C, 'harness'), { recursive: true });
      fs.cpSync(path.join(dir, 'harness'), path.join(C, 'harness'), { recursive: true });
      const check = () => spawnSync(process.execPath, ['scripts/check-event-names.mjs', '--root', C], { windowsHide: true, cwd: dir, encoding: 'utf8', timeout: 120000 });
      const ok = check();
      const f = path.join(C, 'harness', 'approve.mjs');
      fs.writeFileSync(f, fs.readFileSync(f, 'utf8').replaceAll("'approval.force'", "'approval.forced'"));
      const bad = check();
      await guard('3.30 (m6) the event-name check passes on the tree and fails (exit 1, naming it) when a name baseline.py reads is no longer emitted: approval.force renamed in a temp copy (fails before the change: no such check)', () => [
        ok.status === 0 && bad.status === 1 && /approval\.force is read by scripts\/baseline\.py/.test(out(bad)), J({ ok: out(ok).slice(-200), bad: out(bad).slice(-300) })]);
    }
  } finally {
    for (const k of holders) { try { k.kill(); } catch { /* gone */ } }
    try { fs.rmSync(T, { recursive: true, force: true, maxRetries: 8, retryDelay: 500 }); } catch { /* the sweep */ }
    try { fs.rmSync(S, { recursive: true, force: true, maxRetries: 8, retryDelay: 500 }); } catch { /* the sweep */ }
  }
}
