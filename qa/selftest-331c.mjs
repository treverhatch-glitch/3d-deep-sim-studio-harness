/**
 * qa/selftest-331c.mjs — 3.31 (c): a lane marked "alone" does not cut the batch (it is skipped and is the next train by
 * itself), and `train cancel` ends the train on Windows when the process list cannot be read (taskkill /PID /T /F after an
 * identity check). Stand-ins: queues as plain arrays; a made-up lock held by a sleeping process, the list reader and
 * taskkill injected. The real taskkill is not run here.
 */
import fs from 'node:fs';
import path from 'node:path';
import { spawn, spawnSync } from 'node:child_process';
import { eventsOf as eventsFileOf, eventTypesOf, fileUrlOf as fileUrlRelSOf, fwd, gEnvOf, gitUserCrlfOf, guardCap3000Of, out, queueUnityOf, readJsonFile as readJson, sleep as wait, writeIn as write } from './kit.mjs';

export async function selftest331C({ dir, report, tmpRoot }) {
  const ident = { GIT_AUTHOR_NAME: 't', GIT_AUTHOR_EMAIL: 't@example.invalid', GIT_COMMITTER_NAME: 't', GIT_COMMITTER_EMAIL: 't@example.invalid' };
  const g = gitUserCrlfOf(gEnvOf(ident));
  const guard = guardCap3000Of(report);
  const J = (x) => JSON.stringify(x).slice(0, 2500);
  const { selectBatch } = await import(JSON.parse(fileUrlRelSOf(dir)('harness/engine-train-control.mjs')));
  const lane = (task, more = {}) => ({ task, branch: `feat/${task}`, head: 'h', ...more });
  const ids = (r) => (r.lanes || []).map((l) => l.task).join(',');
  const opts = { isVision: () => false };

  // c1: the studio's queue: 1 ordinary, 1 alone, 8 ordinary (cap 16)
  {
    const q = [lane('O1'), lane('A', { alone: true }), ...[2, 3, 4, 5, 6, 7, 8, 9].map((n) => lane(`O${n}`))];
    const r1 = selectBatch(q, { ...opts, batchMax: 16 });
    const q2 = [lane('A', { alone: true }), lane('N1')];
    const r2 = selectBatch(q2, { ...opts, batchMax: 16 });
    guard('3.31 (c1) an alone lane behind an ordinary one does not cut the batch: 1 ordinary, 1 alone, 8 ordinary (cap 16) is a batch of the 9 ordinary lanes, the batch text says the alone lane lands alone in the next train, and the next train (that lane first, a lane handed in meanwhile behind it) takes it by itself (fails before: the batch was one lane, "stops before")', () => [
      ids(r1) === 'O1,O2,O3,O4,O5,O6,O7,O8,O9' && /A lands alone in the next train/.test(r1.why) && !/stops before/.test(r1.why) && r1.waiting === 1 && ids(r2) === 'A' && r2.alone === 'A',
      J({ r1: [ids(r1), r1.why], r2: [ids(r2), r2.why] })]);
  }
  // c2: an alone lane at the head goes first, by itself
  {
    const r = selectBatch([lane('A', { alone: true }), lane('O1'), lane('O2')], opts);
    guard('3.31 (c2) an alone lane at the head of the queue is taken by itself, as before', () => [ids(r) === 'A' && r.alone === 'A' && r.waiting === 2 && /A lands alone/.test(r.why), J([ids(r), r.why])]);
  }
  // c3: two alone lanes are two trains in queue order; no ordinary lane passes either twice
  {
    let q = [lane('O1'), lane('A1', { alone: true }), lane('O2'), lane('A2', { alone: true }), lane('O3')];
    const trains = [];
    const passed = {};
    for (let i = 0; i < 5 && q.length; i += 1) {
      const r = selectBatch(q, { ...opts, batchMax: 2 });
      trains.push(ids(r));
      const took = new Set(r.lanes.map((l) => l.task));
      for (const l of q) if (l.alone && !took.has(l.task) && r.lanes.some((x) => !x.alone)) passed[l.task] = (passed[l.task] || 0) + 1;
      q = q.filter((l) => !took.has(l.task));
    }
    guard('3.31 (c3) two alone lanes are two trains, each by itself, in queue order, and a batch passes each of them at most once, also under a cap of 2 (queue O1 A1 O2 A2 O3: O1+O2, A1, A2, O3)', () => [
      trains.join(' | ') === 'O1,O2 | A1 | A2 | O3' && Object.values(passed).every((n) => n <= 1),
      J({ trains, passed })]);
  }

  // ---- c4..c6: train cancel when the process list cannot be read ----
  const T = path.join(tmpRoot, `s331c-${process.pid}`);
  fs.mkdirSync(T, { recursive: true });
  const clean = {};
  if (process.platform === 'win32') for (const k of Object.keys(process.env)) if (/^(SystemRoot|windir|SystemDrive|ComSpec|PATHEXT|PATH|TEMP|TMP|USERPROFILE|APPDATA|LOCALAPPDATA|ProgramData|PSModulePath|OS|COMPUTERNAME)$/i.test(k)) clean[k] = process.env[k];
  for (const k of Object.keys(process.env)) if (/^(CLAUDE|CODEX|CURSOR|AIDER|GEMINI|STUDIO_|AGENT_|AI_AGENT|ANTHROPIC|OPENAI)/i.test(k)) clean[k] = '';
  const S = path.join(T, 'studio');
  fs.cpSync(dir, S, { recursive: true, filter: (src) => !/[\\/](\.git|\.lanes)$/.test(src) });
  for (const x of ['.studio', 'studio/beta.json', 'studio/task-holds.json', 'studio/engine', 'studio/game.json', 'studio/mode.json']) fs.rmSync(path.join(S, x), { recursive: true, force: true });
  fs.mkdirSync(path.join(S, '.studio', 'locks'), { recursive: true });
  g(S, 'init', '-q', '-b', 'main'); g(S, 'add', '-A'); g(S, 'commit', '-qm', 'studio', '--no-verify');
  const env = { ...clean, ...ident, AGENT_EVENTS_FILE: path.join(S, '.studio', 'events-331c.jsonl'), STUDIO_MAIN_ROOT: S, STUDIO_MACHINE_SCAN: 'off', STUDIO_HOOKS_CHECK: 'off', STUDIO_OWNER_KEY: path.join(T, 'no-key.pem'), CI: '', NODE_OPTIONS: '' };
  const lockF = path.join(S, '.studio', 'locks', 'unity-train.lock');
  const u = fileUrlRelSOf(S);
  let n = 0;
  // mode: 'fail' (list reader throws), 'badid' (list reader throws, the recorded start is another process's), 'ok' (list readable).
  const run = async (mode) => {
    const sleeper = spawn(process.execPath, ['-e', 'setTimeout(() => {}, 120000)'], { windowsHide: true, stdio: 'ignore' });
    try {
      const code = `import fs from 'node:fs';
import { cancelEngineTrain, trainProcessLive } from ${u('harness/engine-train-control.mjs')};
import { readStarts, spawnedIdentity } from ${u('harness/proc-identity.mjs')};
const pid = ${sleeper.pid};
let id = null; for (let i = 0; i < 50 && !(id = spawnedIdentity(pid)); i += 1) await new Promise((r) => setTimeout(r, 100));
const mode = ${JSON.stringify(mode)};
if (mode === 'noid') id = { start: Number(id?.start || Date.now()) };
if (mode === 'badid') id = { start: Number(id?.start || Date.now()) + 3600000 };
fs.writeFileSync(${JSON.stringify(lockF)}, JSON.stringify({ id: 'tr-1', pid, identity: id, at: Date.now(), lanes: [] }));
const calls = [];
const real = (await import(${u('harness/proc-identity.mjs')})).listProcesses;
const reads = { n: 0 };
const killOpts = { platform: mode === 'ok' ? process.platform : 'win32', ...(mode === 'noid' ? { starts: (ps) => new Map(ps.map((p) => [p, { error: 'powershell exit 1' }])) } : {}), // 'ok' keeps the real exec: on Windows today's tree kill is itself a taskkill, and a stand-in exec would swallow it.
  ...(mode === 'ok' ? {} : { exec: (cmd, args) => { calls.push([cmd, ...args].join(' ')); if (mode === 'fail') { try { process.kill(pid); } catch {} } return { status: 0 }; } }),
  listProcs: () => { reads.n += 1; if (mode === 'ok') return real(); throw new Error('powershell exit 1: access denied'); } };
const r = await cancelEngineTrain(process.cwd(), { engine: 'unity', by: 'overseer', waitMs: 1500, killOpts });
const alive = trainProcessLive(pid, null);
console.log(JSON.stringify({ ok: r.ok, msg: String(r.message).slice(0, 700), calls, reads: reads.n, lock: fs.existsSync(${JSON.stringify(lockF)}), alive }));
`;
      const f = path.join(S, `.probe-331c-${++n}.mjs`);
      fs.writeFileSync(f, code);
      const r = spawnSync(process.execPath, [f], { windowsHide: true, cwd: S, env, encoding: 'utf8', timeout: 120000 });
      const l = String(r.stdout || '').split('\n').filter((x) => x.startsWith('{')).pop();
      try { return JSON.parse(l); } catch { return { raw: out(r).slice(-1500) }; }
    } finally { try { sleeper.kill(); } catch {} fs.rmSync(lockF, { force: true }); }
  };
  const c4 = await run('fail');
  guard('3.31 (c4) the process list cannot be read (twice): the cancel runs taskkill /PID <pid> /T /F for the train, the train ends, the lock is released and the message names the fallback (fails before: "did not end within 30 s ... the process list could not be read", lock kept, nothing killed)', () => [
    c4.ok === true && c4.calls?.length === 1 && /^taskkill \/PID \d+ \/T \/F$/.test(c4.calls[0]) && c4.reads === 2 && c4.lock === false && /taskkill/.test(c4.msg) && c4.alive === false, J(c4)]);
  const c5 = await run('badid');
  guard('3.31 (c5) the process list cannot be read and the pid\'s start does not match the train\'s record: nothing is killed, the lock stays, and the message gives the exact command for a person', () => [
    c5.ok === false && c5.calls?.length === 0 && c5.alive === true && c5.lock === true && /taskkill \/PID \d+ \/T \/F/.test(c5.msg) && /process list could not be read: powershell exit 1: access denied/.test(c5.msg), J(c5)]);
  const c7 = await run('noid');
  guard('3.31 (c7) the process list AND the start read both fail (PowerShell down): no identity is confirmed, so nothing is killed, the lock stays, and the message says the train reads the cancel file only between steps and ends itself when its step ends, with the manual command (fails before: "left as they are", no word on the cancel file\'s look)', () => [
    c7.ok === false && c7.calls?.length === 0 && c7.alive === true && c7.lock === true && /between steps/.test(c7.msg) && /ends itself when the step it is in ends/.test(c7.msg) && /taskkill \/PID \d+ \/T \/F/.test(c7.msg), J(c7)]);
  const c6 = await run('ok');
  guard('3.31 (c6) the process list is readable: today\'s path, unchanged (the tree is ended through the list, the message names no fallback, the lock released)', () => [
    c6.ok === true && c6.reads >= 1 && !/could not be read|fallback/.test(c6.msg) && c6.lock === false && c6.alive === false, J(c6)]);

  // ---- c8..c10: a cancel file ends the run the train waits for (land, rules); the outside killer is not needed ----
  {
    const S2 = path.join(T, 'train-studio');
    fs.cpSync(dir, S2, { recursive: true, filter: (src) => !/[\\/](\.git|\.lanes)$/.test(src) });
    for (const x of ['.studio', 'studio/beta.json', 'studio/task-holds.json', 'studio/engine', 'studio/game.json', 'studio/mode.json']) fs.rmSync(path.join(S2, x), { recursive: true, force: true });
    fs.mkdirSync(path.join(S2, '.studio'), { recursive: true });
    const setEngines = (engines) => write(S2, 'studio/game.json', `${JSON.stringify({ engines }, null, 2)}\n`);
    setEngines({});
    g(S2, 'init', '-q', '-b', 'main'); g(S2, 'add', '-A'); g(S2, 'commit', '-qm', 'studio', '--no-verify');
    const evFile = path.join(S2, '.studio', 'events-331c2.jsonl');
    const base = { ...env, STUDIO_REFILL_WAKE: 'off', STUDIO_TASK_BUDGET: 'off', STUDIO_GATE_SLOTS: '0', STUDIO_WATCHDOG: 'off', STUDIO_VERIFY_DETACH: 'off', STUDIO_RAM_FLOOR_GB: '0', STUDIO_UNITY_MIN_FREE_GB: '0', STUDIO_HEAVY_POLL_MS: '100', STUDIO_HEAVY_WAIT_MIN: '0.03', STUDIO_HEAVY_PROGRAMS: 'off', STUDIO_CPU_PROBE: 'off', STUDIO_HEAVY_SLOTS: '1', STUDIO_UNITY_TRAIN_RETRIES: '0', STUDIO_UNITY_TRAIN_RETRY_MIN: '0', STUDIO_VISUAL_GATE: 'off', STUDIO_REACHABILITY: 'off', STUDIO_TRAIN_DETACH: 'off', STUDIO_ENGINE_FULL_LAND_HOURS: 'off', AGENT_EVENTS_FILE: evFile, STUDIO_MAIN_ROOT: S2 };
    const evs = eventTypesOf(eventsFileOf(evFile));
    const u2 = fileUrlRelSOf(S2);
    let pn = 0;
    const probeFile = (code) => { const f = path.join(S2, `.probe-331c2-${++pn}.mjs`); fs.writeFileSync(f, code); return f; };
    let rn = 0;
    const engineRepo = (lanes, shared = {}) => {
      const R = path.join(T, `repo-${++rn}`); const GW = path.join(T, `gate-${rn}`);
      fs.mkdirSync(R, { recursive: true });
      g(R, 'init', '-q', '-b', 'port/main');
      for (const [f, t] of Object.entries(shared)) write(R, f, t);
      write(R, 'base.txt', 'base\n');
      g(R, 'add', '-A'); g(R, 'commit', '-qm', 'start'); g(R, 'checkout', '-q', '-b', 'dev'); g(R, 'worktree', 'add', '-q', GW, 'port/main');
      const heads = {};
      for (const [br, files] of Object.entries(lanes)) {
        g(R, 'checkout', '-q', '-B', br, 'port/main');
        for (const [f, t] of Object.entries(files)) write(R, f, t);
        g(R, 'add', '-A'); g(R, 'commit', '-qm', `${br} work`);
        heads[br] = g(R, 'rev-parse', br).stdout.trim();
        g(R, 'checkout', '-q', 'dev');
      }
      return { R, GW, heads };
    };
    // A command that runs until a stop file appears or 60 s pass, and says when it started (its first argument is that file).
    const waiter = path.join(T, 'waiter.mjs');
    fs.writeFileSync(waiter, `import fs from 'node:fs';
const [started, stop] = process.argv.slice(2);
fs.writeFileSync(started, String(process.pid));
const t0 = Date.now();
const iv = setInterval(() => { if (fs.existsSync(stop) || Date.now() - t0 > 60000) { clearInterval(iv); process.exit(0); } }, 200);
`);
    const landOk = path.join(T, 'land-ok.mjs');
    fs.writeFileSync(landOk, "console.log('landed');\n");
    const queue = queueUnityOf(S2);
    const QTASKS = () => (readJson(path.join(S2, '.studio', 'train', 'unity-queue.json')) || []).map((e) => e.task);
    const TRAIN = `import { runUnityTrain } from ${u2('harness/unity-train.mjs')};
const handed = [];
const r = await runUnityTrain({ root: process.cwd(), log: () => {}, deps: { handBack: (lane) => handed.push(lane.task) } });
console.log(JSON.stringify({ ok: r.ok, landed: r.landed, handed, message: String(r.message || "").slice(0, 400) }));`;
    const CANCEL = `import { cancelEngineTrain } from ${u2('harness/engine-train-control.mjs')};
let killerCalls = 0;
const t0 = Date.now();
const r = await cancelEngineTrain(process.cwd(), { engine: 'unity', by: 'overseer', why: 'test', waitMs: 40000, kill: async () => { killerCalls += 1; throw new Error('the outside killer could not run'); } });
console.log(JSON.stringify({ ok: r.ok, msg: String(r.message).slice(0, 500), killerCalls, ms: Date.now() - t0 }));`;
    const trainRun = async (name, cfgExtra, landWaits) => {
      for (const x of ['train', 'engine', 'comm', 'gates', 'tmp', 'locks']) fs.rmSync(path.join(S2, '.studio', x), { recursive: true, force: true });
      fs.writeFileSync(evFile, '');
      const E = engineRepo({ 'feat/a': { 'a.txt': 'a\n' }, 'feat/b': { 'b.txt': 'b\n' } }, { 'Assets/Tests/EditMode/Rules.Tests.asmdef': JSON.stringify({ name: 'Game.Rules.Tests', includePlatforms: ['Editor'], defineConstraints: ['UNITY_INCLUDE_TESTS'] }), 'Assets/Tests/EditMode/FeesTests.cs': 'class FeesTests {}\n', 'tools/SimTests/SimTests.csproj': '<Project Sdk="Microsoft.NET.Sdk"><ItemGroup><Compile Include="../../Assets/Tests/EditMode/**/*.cs" /></ItemGroup></Project>\n' });
      write(E.GW, 'Private~/key.txt', 'k\n');
      const ctl = path.join(T, `ctl-${name}`);
      const started = `${ctl}-started`; const stop = `${ctl}-stop`;
      const waitCmd = `node "${fwd(waiter)}" "${fwd(started)}" "${fwd(stop)}"`;
      setEngines({ unity: { land: landWaits ? `${waitCmd} {branch}` : `node "${fwd(landOk)}" {branch}`, target: 'port/main', cwd: fwd(E.R), gateWorktree: fwd(E.GW), timeoutMin: 5, ...cfgExtra(waitCmd) } });
      queue(E, [['T-1', 'feat/a'], ['T-2', 'feat/b']]);
      return { E, started, stop };
    };
    const startTrain = (extraEnv = {}) => spawn(process.execPath, [probeFile(TRAIN)], { windowsHide: true, cwd: S2, env: { ...base, ...extraEnv }, stdio: ['ignore', 'pipe', 'pipe'] });
    const finish = async (name, { started, stop }) => {
      const trainP = startTrain();
      let tout = ''; trainP.stdout.on('data', (d) => { tout += d; });
      let sp = null;
      for (let i = 0; i < 600 && !sp; i += 1) { try { sp = Number(fs.readFileSync(started, 'utf8')) || null; } catch { await wait(100); } }
      const cr = spawnSync(process.execPath, [probeFile(CANCEL)], { windowsHide: true, cwd: S2, env: base, encoding: 'utf8', timeout: 120000 });
      let cj = null; try { cj = JSON.parse(String(cr.stdout).split('\n').filter((x) => x.startsWith('{')).pop()); } catch { cj = { raw: out(cr).slice(-800) }; }
      for (let i = 0; i < 100 && trainP.exitCode === null; i += 1) await wait(100);
      const trainEnded = trainP.exitCode !== null;
      try { fs.writeFileSync(stop, 'x'); } catch {}
      try { if (!trainEnded) trainP.kill(); } catch {}
      const handedBack = (() => { try { return JSON.parse(tout.split('\n').filter((x) => x.startsWith('{')).pop()).handed; } catch { return null; } })();
      return { sp, cj, trainEnded, tout: tout.slice(-500), handedBack, cancelled: evs(/^task\.train\.unity\.cancelled$/).length, failed: evs(/cancel_failed/).length, queue: QTASKS(), lock: fs.existsSync(path.join(S2, '.studio', 'locks', 'unity-train.lock')) };
    };
    const c8 = await finish('land', await trainRun('land', () => ({ rules: false }), true));
    guard('3.31 (c8) a cancel file written while the land run runs: the train ends the run itself at its next look (the outside killer failed and was never needed), one cancelled event, nobody handed back, T-1 and T-2 still queued, the lock released (fails before: the cancel waited on the outside kill alone and, with that failing, the run lived on)', () => [
      c8.sp && c8.cj?.ok === true && c8.cj.killerCalls === 1 && !/did not end/.test(c8.cj.msg || '') && c8.trainEnded && c8.cancelled === 1 && c8.failed === 0 && (c8.handedBack || []).length === 0 && c8.queue.join() === 'T-1,T-2' && c8.lock === false, J(c8)]);
    const c9 = await finish('rules', await trainRun('rules', (cmd) => ({ rules: { test: cmd, inputs: ['Private~'] } }), false));
    guard('3.31 (c9) the same during a rules run: the rules command is ended by the cancel file, the rules check is "not judged" (no lane blamed), the lanes stay queued, one cancelled event, the lock released', () => [
      c9.sp && c9.cj?.ok === true && c9.trainEnded && c9.cancelled === 1 && (c9.handedBack || []).length === 0 && c9.queue.join() === 'T-1,T-2' && c9.lock === false, J(c9)]);
  }
  // c10: a run that reaches its own time limit with no cancel file is still a time-out
  {
    const was = process.env.STUDIO_TRAIN_CANCEL;
    const { runLimitedSync } = await import(JSON.parse(fileUrlRelSOf(dir)('harness/run-limited.mjs')));
    const sleeper = `node -e "setTimeout(() => {}, 60000)"`;
    try {
      process.env.STUDIO_TRAIN_CANCEL = `${path.join(T, 'no-such-cancel.json')}|tr-9`;
      const a = runLimitedSync(sleeper, { timeoutMs: 1500, encoding: 'utf8' });
      fs.writeFileSync(path.join(T, 'other-cancel.json'), JSON.stringify({ train: 'tr-other' }));
      process.env.STUDIO_TRAIN_CANCEL = `${path.join(T, 'other-cancel.json')}|tr-9`;
      const b = runLimitedSync(sleeper, { timeoutMs: 1500, encoding: 'utf8' });
      guard('3.31 (c10) a run that reaches its own time limit is a time-out (ETIMEDOUT, not cancelled) when there is no cancel file, and when the cancel file names another train', () => [
        a.error?.code === 'ETIMEDOUT' && !a.cancelled && b.error?.code === 'ETIMEDOUT' && !b.cancelled, J({ a: [a.status, a.error?.code, a.cancelled], b: [b.status, b.error?.code, b.cancelled] })]);
    } finally { if (was === undefined) delete process.env.STUDIO_TRAIN_CANCEL; else process.env.STUDIO_TRAIN_CANCEL = was; }
  }
  try { fs.rmSync(T, { recursive: true, force: true, maxRetries: 8, retryDelay: 500 }); } catch {}
}
