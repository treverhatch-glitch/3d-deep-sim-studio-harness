/**
 * qa/selftest-340x.mjs — 3.40 (x): `task done <ID> --train` on an engine task says each long queue-door step (the
 * compile with the queue, the lane's own tests with it) before it starts, so a caller whose shell ends early has seen why
 * nothing is queued yet; the verdicts, final line, exit code and queue file stay as they were. Scaffolding as
 * qa/selftest-330q.mjs; the compile and test stand-ins append a marker to the command's own output file when they start.
 */
import fs from 'node:fs';
import path from 'node:path';
import { spawn, spawnSync } from 'node:child_process';
import { eventsOf as eventsFileOf, fileUrlOf as fileUrlRelSOf, fwd, gEnvOf, gitUserCrlfOf, guardCap3000Of, out, writeIn as write } from './kit.mjs';

export async function selftest340X({ dir, report, tmpRoot }) {
  const ident = { GIT_AUTHOR_NAME: 't', GIT_AUTHOR_EMAIL: 't@example.invalid', GIT_COMMITTER_NAME: 't', GIT_COMMITTER_EMAIL: 't@example.invalid' };
  const g = gitUserCrlfOf(gEnvOf(ident));
  const guard = guardCap3000Of(report);
  const T = path.join(tmpRoot, `s340x-${process.pid}`);
  fs.mkdirSync(T, { recursive: true });
  const clean = {};
  for (const k of Object.keys(process.env)) if (/^(CLAUDE|CODEX|CURSOR|AIDER|GEMINI|STUDIO_|AGENT_|AI_AGENT|ANTHROPIC|OPENAI)/i.test(k)) clean[k] = '';
  if (process.platform === 'win32') for (const k of Object.keys(process.env)) if (/^(SystemRoot|windir|SystemDrive|ComSpec|PATHEXT|PATH|TEMP|TMP|USERPROFILE|APPDATA|LOCALAPPDATA|ProgramData|ALLUSERSPROFILE|PUBLIC|ProgramFiles|ProgramFiles\(x86\)|ProgramW6432|CommonProgramFiles|CommonProgramW6432|PSModulePath|PROCESSOR_ARCHITECTURE|NUMBER_OF_PROCESSORS|OS|COMPUTERNAME|HOMEDRIVE|HOMEPATH|USERNAME)$/i.test(k)) clean[k] = process.env[k];
  const S = path.join(tmpRoot, `340x-studio-${process.pid}`);
  const evFile = path.join(S, '.studio', 'events-340x.jsonl');
  const env = {
    // 3.50 (c): STUDIO_DOOR_V2 and STUDIO_PROVE_TEST off: the final line of a queued lane as before (units 340p, 340v2 and 350c cover them on).
    ...clean, ...ident, STUDIO_DOOR_V2: 'off', STUDIO_PROVE_TEST: 'off', STUDIO_REFILL_WAKE: 'off', STUDIO_TASK_BUDGET: 'off', STUDIO_GATE_SLOTS: '0', STUDIO_WATCHDOG: 'off', STUDIO_VERIFY_DETACH: 'off', STUDIO_HOOKS_CHECK: 'off',
    STUDIO_MACHINE_SCAN: 'off', STUDIO_RAM_FLOOR_GB: '0', STUDIO_UNITY_MIN_FREE_GB: '0', STUDIO_HEAVY_POLL_MS: '100', STUDIO_HEAVY_WAIT_MIN: '0.5', STUDIO_HEAVY_PROGRAMS: 'off', STUDIO_CPU_PROBE: 'off',
    STUDIO_HEAVY_SLOTS: '1', STUDIO_VISUAL_GATE: 'off', STUDIO_REACHABILITY: 'off', STUDIO_WORKTREES: 'off', STUDIO_DONE_NOOP: 'allow', STUDIO_LANDING_BUILD: 'off', STUDIO_TRAIN_AUTO: 'off', STUDIO_GAME: 'demo',
    STUDIO_OWNER_KEY: path.join(tmpRoot, `no-owner-key-340x-${process.pid}.pem`), STUDIO_VERIFY_KEY_DIR: path.join(tmpRoot, `verify-keys-340x-${process.pid}`),
    CI: '', GITHUB_ACTIONS: '', NODE_OPTIONS: '', npm_lifecycle_event: '', AGENT_EVENTS_FILE: evFile, STUDIO_MAIN_ROOT: S,
  };
  fs.cpSync(dir, S, { recursive: true, filter: (src) => !/[\\/](\.git|\.lanes|node_modules)$/.test(src) });
  for (const x of ['.studio', 'studio/beta.json', 'studio/task-holds.json', 'studio/engine', 'studio/game.json', 'studio/mode.json', 'studio/handoffs', 'studio/bible', 'studio/references/anchors.json']) fs.rmSync(path.join(S, x), { recursive: true, force: true });
  fs.mkdirSync(path.join(S, '.studio'), { recursive: true });
  const setEngines = (engines) => write(S, 'studio/game.json', `${JSON.stringify({ engines }, null, 2)}\n`);
  setEngines({});
  write(S, 'studio/gates.json', `${JSON.stringify({ gates: [{ id: 'secrets', command: 'node scripts/secret-scan.mjs', required: true, lite: true }] }, null, 2)}\n`);
  write(S, 'studio/NEXT.md', '# Studio Task Queue\n\n## IN_PROGRESS\n\n## BACKLOG\n\n## DONE\n');
  write(S, 'studio/DONE.md', '# Done\n');
  g(S, 'init', '-q', '-b', 'main'); g(S, 'add', '-A'); g(S, 'commit', '-qm', 'studio', '--no-verify');
  const evs = eventsFileOf(evFile);
  const u = fileUrlRelSOf(S);
  const task = (args) => spawnSync(process.execPath, [path.join(S, 'harness', 'task.mjs'), ...args], { windowsHide: true, cwd: S, env, encoding: 'utf8', timeout: 300000 });
  const queueFile = () => { try { return fs.readFileSync(path.join(S, '.studio', 'train', 'unity-queue.json'), 'utf8'); } catch { return '[]'; } };
  const queued = () => JSON.parse(queueFile()).map((e) => e.task).join();
  const J = (x) => JSON.stringify(x).slice(0, 2500);

  // ---- stand-ins: each appends "MARK <what> <cwd folder>" to the output file of the command being judged ----
  const markTo = path.join(T, 'mark-to.txt');
  const MARK = `import fs from 'node:fs'; import path from 'node:path';
const mark = (w) => { try { fs.appendFileSync(fs.readFileSync(${JSON.stringify(markTo)}, 'utf8'), 'MARK ' + w + ' ' + path.basename(process.cwd()) + '\\n'); } catch {} };
const nap = (ms) => Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
`;
  const compileStub = path.join(T, 'compile-stub.mjs');
  fs.writeFileSync(compileStub, `${MARK}mark('compile'); nap(fs.existsSync('Sim/Slow.cs') ? 4000 : 300);
if (fs.existsSync('Sim/UsesOld.cs') && !fs.existsSync('Sim/Old.cs')) { console.log('Sim/UsesOld.cs(1,1): error CS0246: The type or namespace name Old could not be found'); process.exit(1); }
console.log('Build succeeded.');\n`);
  const rulesStub = path.join(T, 'rules-stub.mjs');
  fs.writeFileSync(rulesStub, `${MARK}mark('tests'); nap(300);
const filter = process.argv[2] || 'ALL';
const all = fs.existsSync('Tests') ? fs.readdirSync('Tests').map((f) => fs.readFileSync(path.join('Tests', f), 'utf8')) : [];
const tests = all.map((t) => ({ name: 'Game.Tests.' + (/class\\s+(\\w+)/.exec(t) || [])[1] + '.Works', t }));
const sel = filter === 'ALL' ? tests : tests.filter((x) => filter.split('|').some((f) => { const m = /^\\s*FullyQualifiedName~(.+?)\\s*$/.exec(f); return m && x.name.includes(m[1]); }));
if (!sel.length) { console.log('No test matches the given testcase filter ' + filter); process.exit(0); }
let failed = 0;
for (const x of sel) {
  const m = /EXPECT (\\S+) (.+)/.exec(x.t);
  const ok = !m || (fs.existsSync(m[1]) && fs.readFileSync(m[1], 'utf8').includes(m[2].trim()));
  if (ok) console.log('  Passed ' + x.name + ' [1 ms]'); else { failed += 1; console.log('  Failed ' + x.name + ' [3 ms]'); console.log('  Error Message:'); console.log('   expected ' + m[2]); }
}
process.exit(failed ? 1 : 0);\n`);
  const landStub = path.join(T, 'land-stub.mjs');
  fs.writeFileSync(landStub, 'process.exit(1);\n');
  const rules = { test: `node "${fwd(rulesStub)}" ALL`, focus: { test: `node "${fwd(rulesStub)}" "{filter}"`, map: [{ match: '^Sim/(\\w+)/', filter: 'Category=$1' }], fullEveryHours: 0 }, byName: true, timeoutMin: 5 };
  const cfgFor = (R, extra = {}) => ({ land: `node "${fwd(landStub)}" {branch}`, target: 'port/main', folder: fwd(R), cwd: fwd(R), timeoutMin: 5, rules, quickCheck: `node "${fwd(compileStub)}"`, queueTests: 'edit', ...extra });
  const FEES = (want) => `class FeesTests {\n  // EXPECT Sim/Fees.cs ${want}\n}\n`;
  const LANES = {
    'feat/ahead': { 'Sim/Ahead.cs': 'class Ahead { }\n' },
    'feat/drop-old': { 'Sim/Old.cs': null },
    'feat/ok': { 'Tests/FeesTests.cs': FEES('rate 1') },
    'feat/own-red': { 'Tests/FeesTests.cs': FEES('rate 9') },
    'feat/uses-old': { 'Sim/UsesOld.cs': 'class UsesOld { Old o; }\n' },
    'feat/conflict': { 'x.txt': 'lane\n' },
    'feat/slow': { 'Sim/Slow.cs': 'class Slow { }\n' },
  };
  let rn = 0;
  const engineRepo = () => {
    const R = path.join(T, `repo-${++rn}`);
    fs.mkdirSync(R, { recursive: true });
    g(R, 'init', '-q', '-b', 'port/main');
    write(R, 'Sim/Fees.cs', 'class Fees { // rate 1\n}\n'); write(R, 'Sim/Old.cs', 'class Old { }\n'); write(R, 'x.txt', 'x\n');
    g(R, 'add', '-A'); g(R, 'commit', '-qm', 'start');
    for (const [br, files] of Object.entries(LANES)) {
      g(R, 'checkout', '-q', '-B', br, 'port/main');
      for (const [f, t] of Object.entries(files)) { if (t === null) fs.rmSync(path.join(R, f)); else write(R, f, t); }
      g(R, 'add', '-A'); g(R, 'commit', '-qm', `${br} work`);
    }
    g(R, 'checkout', '-q', 'port/main');
    write(R, 'x.txt', 'target moved\n'); g(R, 'commit', '-qam', 'the target moves on');
    return R;
  };
  const reset = (R, extra = {}) => {
    for (const x of ['train', 'comm', 'gates', 'tmp', 'locks']) fs.rmSync(path.join(S, '.studio', x), { recursive: true, force: true, maxRetries: 80, retryDelay: 500 });
    setEngines({ unity: cfgFor(R, extra) });
  };
  const ahead = (id, branch) => {
    const f = path.join(S, `.probe-340x-${id}.mjs`);
    fs.writeFileSync(f, `import { queueUnityTask } from ${u('harness/unity-train.mjs')};\nconsole.log(JSON.stringify(queueUnityTask(process.cwd(), { engine: 'unity', task: ${JSON.stringify(id)}, branch: ${JSON.stringify(branch)}, agent: 'porter-b' })));\n`);
    const r = spawnSync(process.execPath, [f], { windowsHide: true, cwd: S, env, encoding: 'utf8', timeout: 300000 });
    fs.rmSync(f, { force: true });
    return /"ok":true/.test(String(r.stdout)) || out(r).slice(-600);
  };
  let tn = 0;
  // An engine task on `branch`, claimed by porter-a; then task done --train, its stdout and stderr in one file (markers too).
  const handIn = (branch, { kill = false } = {}) => {
    const add = task(['add', `Tune the fees, step ${++tn}`, '--role', 'builder', '--track', 'engine:unity', '--branch', branch, '--lane', 'Sim']);
    const id = (out(add).match(/"id":\s*"(T-\d+)"/) || [])[1];
    task(['start', id, '--agent', 'porter-a']);
    const file = path.join(T, `done-${tn}.txt`);
    fs.writeFileSync(file, ''); fs.writeFileSync(markTo, file);
    const fd = fs.openSync(file, 'a');
    const args = [path.join(S, 'harness', 'task.mjs'), 'done', id, '--train', '--agent', 'porter-a'];
    if (!kill) {
      const r = spawnSync(process.execPath, args, { windowsHide: true, cwd: S, env, stdio: ['ignore', fd, fd], timeout: 300000 });
      fs.closeSync(fd);
      return { id, code: r.status, text: fs.readFileSync(file, 'utf8') };
    }
    return new Promise((resolve) => {
      const c = spawn(process.execPath, args, { windowsHide: true, cwd: S, env, stdio: ['ignore', fd, fd] });
      let killedAt = null;
      const iv = setInterval(() => { if (!killedAt && /do not end this command/.test(fs.readFileSync(file, 'utf8'))) { killedAt = queueFile(); c.kill(); } }, 50);
      c.on('exit', (code, signal) => { clearInterval(iv); fs.closeSync(fd); resolve({ id, code, signal, killedAt, text: fs.readFileSync(file, 'utf8') }); });
    });
  };
  const lines = (t) => t.split('\n').filter(Boolean);
  const at = (t, re) => lines(t).findIndex((l) => re.test(l));
  const last = (t) => lines(t).filter((l) => !/^MARK /.test(l)).pop() || '';
  const COMPILE = /\[task done\] T-\d+: checking that it compiles on port\/main and with the 1 lane\(s\) queued ahead \(up to 10 min, STUDIO_QUEUE_COMPILE_MIN; a clash search up to 10 min more, engines\.unity\.queueCompileMaxMin\) \.\.\. It is queued only when these checks end: do not end this command\.$/;
  const TESTS = /\[task done\] T-\d+: running its own tests \(1 class\(es\)\) with the 1 lane\(s\) queued ahead \(up to 10 min, engines\.unity\.queueCompileMaxMin; engines\.unity\.queueTests edit\) \.\.\.$/;
  const ANY = /^\[task done\] T-\d+: (checking that it compiles|running its own tests|running \d+ pre-queue)/;
  const door = (type, id) => evs().filter((e) => e.type === `task.train.unity.${type}` && e.task === id).map((e) => e.meta?.verdict);

  try {
    const R = engineRepo();
    // x1, x3 (queued): one lane ahead; the lane's own test is green with it.
    reset(R);
    const a1 = ahead('T-901', 'feat/ahead');
    const ok = handIn('feat/ok');
    const cMark = at(ok.text, /^MARK compile compile-queue-/);
    const tMark = at(ok.text, /^MARK tests /);
    await guard('3.40 (x1) task done --train on an engine task prints, before the compile with the queue starts, "checking that it compiles on port/main and with the 1 lane(s) queued ahead (up to 10 min, STUDIO_QUEUE_COMPILE_MIN; ...) ... It is queued only when these checks end: do not end this command.", and before its own tests start "running its own tests (1 class(es)) with the 1 lane(s) queued ahead (up to 10 min, ...)" (the stand-ins mark their start in the same output; fails before this change: no such line, the first thing a caller saw was the stand-ins working)', () => [
      a1 === true && cMark > 0 && tMark > 0 && at(ok.text, COMPILE) >= 0 && at(ok.text, COMPILE) < cMark && at(ok.text, TESTS) >= 0 && at(ok.text, TESTS) < tMark && at(ok.text, COMPILE) < at(ok.text, TESTS)
        && lines(ok.text).filter((l) => /do not end this command/.test(l)).length === 1,
      J({ a1, ok })]);
    await guard('3.40 (x3) the final line and exit code are as before: a queued lane says "... is queued for the next Unity train ..." after the announcements and ends with its tests\' line, exit 0, and it is in the queue (a guard of unchanged behaviour)', () => [
      ok.code === 0 && at(ok.text, /^T-\d+ is checked and its Unity branch feat\/ok \(at [0-9a-f]{8}, 1 commit\(s\) ahead of port\/main\) is queued for the next Unity train/) > at(ok.text, TESTS) && /own tests \(FeesTests\) are green with the 1 lane\(s\) queued ahead\.$/.test(last(ok.text)) && queued() === `T-901,${ok.id}`,
      J({ ok, q: queued() })]);

    // x2: no compile command and queueTests off: no door step is long, no line.
    reset(R, { quickCheck: '', queueTests: 'off' });
    ahead('T-911', 'feat/ahead');
    const quiet = handIn('feat/ok');
    await guard('3.40 (x2) a lane whose door has no long step (no compile command, queueTests off) prints no such line and is queued as before (a guard of unchanged behaviour)', () => [
      quiet.code === 0 && at(quiet.text, ANY) === -1 && !/do not end this command/.test(quiet.text) && queued() === `T-911,${quiet.id}`,
      J({ quiet })]);

    // x-i1: refusals with the announcements on: conflict with the target, a clash in the combined compile, its own red alone.
    reset(R);
    ahead('T-921', 'feat/ahead');
    const conflict = handIn('feat/conflict');
    reset(R);
    ahead('T-931', 'feat/drop-old');
    const clash = handIn('feat/uses-old');
    reset(R);
    ahead('T-941', 'feat/ahead');
    const own = handIn('feat/own-red');
    await guard('3.40 (x-i1) with the announcements on, a lane that conflicts with the target, a lane that breaks the combined compile and a lane whose own tests are red alone are each still refused as before: exit 1, "was not queued", the same queue_compile verdicts conflict and clash and queue_tests verdict own-red, and nothing of theirs in the queue file', () => [
      conflict.code === 1 && /^T-\d+ was not queued: /.test(last(conflict.text)) && door('queue_compile', conflict.id).join() === 'conflict'
        && clash.code === 1 && /was not queued: feat\/uses-old: it does not compile together with T-931/.test(clash.text) && door('queue_compile', clash.id).join() === 'clash'
        && own.code === 1 && /was not queued: its own tests are red on port\/main with feat\/own-red alone/.test(last(own.text)) && door('queue_tests', own.id).join() === 'own-red' && door('queue_compile', own.id).join() === 'pass'
        && queued() === 'T-941' && ![conflict, clash, own].some((x) => evs().some((e) => e.type === 'task.train.unity.queued' && e.task === x.id)),
      J({ conflict, clash, own, q: queued() })]);

    // x-i1b: killed right after the first announcement (during a slow compile): the queue file is unchanged.
    reset(R);
    ahead('T-951', 'feat/ahead');
    const before = queueFile();
    const killed = await handIn('feat/slow', { kill: true });
    await guard('3.40 (x-i1b) a task done --train ended right after its first announcement, while the compile runs: the queue file is exactly as before and no queued event is written', () => [
      killed.killedAt !== null && killed.code !== 0 && queueFile() === before && !evs().some((e) => e.type === 'task.train.unity.queued' && e.task === killed.id),
      J({ killed, before, after: queueFile() })]);
  } finally {
    try { fs.rmSync(T, { recursive: true, force: true, maxRetries: 8, retryDelay: 500 }); } catch { /* the runner's sweep */ }
    try { fs.rmSync(S, { recursive: true, force: true, maxRetries: 8, retryDelay: 500 }); } catch { /* the runner's sweep */ }
  }
}
