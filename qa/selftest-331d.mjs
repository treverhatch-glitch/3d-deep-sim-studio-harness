/**
 * qa/selftest-331d.mjs — 3.31 (d): `train decide` after the overseer's window closed holds the lanes at once (with --restart
 * it also cancels the train, by the cancel's permission, and starts one new train); the window is a record that is gone
 * when it closes, the status never reads "waiting" after it, and a window that opens pages the overseer once.
 * Stand-in studio as qa/selftest-330z.mjs; its land stub waits for a go file at the check of the target that follows the first red.
 */
import fs from 'node:fs';
import path from 'node:path';
import { spawn, spawnSync } from 'node:child_process';
import { eventsOf as eventsFileOf, fileUrlOf, fwd, gEnvOf, gitUserCrlfOf, guardCap3000Of, out, pinnedMachine, readRunsJsonl as runsOf, writeIn as write } from './kit.mjs';

export async function selftest331D({ dir, report, tmpRoot }) {
  const ident = { GIT_AUTHOR_NAME: 't', GIT_AUTHOR_EMAIL: 't@example.invalid', GIT_COMMITTER_NAME: 't', GIT_COMMITTER_EMAIL: 't@example.invalid' };
  const g = gitUserCrlfOf(gEnvOf(ident));
  const guard = guardCap3000Of(report);
  const T = path.join(tmpRoot, `s331d-${process.pid}`);
  fs.mkdirSync(T, { recursive: true });
  // ================= a stand-in studio =================
  const clean = {};
  for (const k of Object.keys(process.env)) if (/^(CLAUDE|CODEX|CURSOR|AIDER|GEMINI|STUDIO_|AGENT_|AI_AGENT|ANTHROPIC|OPENAI)/i.test(k)) clean[k] = '';
  if (process.platform === 'win32') for (const k of Object.keys(process.env)) if (/^(SystemRoot|windir|SystemDrive|ComSpec|PATHEXT|PATH|TEMP|TMP|USERPROFILE|APPDATA|LOCALAPPDATA|ProgramData|ALLUSERSPROFILE|PUBLIC|ProgramFiles|ProgramFiles\(x86\)|ProgramW6432|CommonProgramFiles|CommonProgramW6432|PSModulePath|PROCESSOR_ARCHITECTURE|NUMBER_OF_PROCESSORS|OS|COMPUTERNAME|HOMEDRIVE|HOMEPATH|USERNAME)$/i.test(k)) clean[k] = process.env[k];
  const base = {
    ...clean, ...ident, ...pinnedMachine(), STUDIO_REFILL_WAKE: 'off', STUDIO_TASK_BUDGET: 'off', STUDIO_GATE_SLOTS: '0', STUDIO_WATCHDOG: 'off', STUDIO_VERIFY_DETACH: 'off', STUDIO_HOOKS_CHECK: 'off',
    STUDIO_MACHINE_SCAN: 'off', STUDIO_RAM_FLOOR_GB: '0', STUDIO_UNITY_MIN_FREE_GB: '0', STUDIO_HEAVY_POLL_MS: '100', STUDIO_HEAVY_WAIT_MIN: '1', STUDIO_HEAVY_PROGRAMS: 'off', STUDIO_CPU_PROBE: 'off',
    STUDIO_HEAVY_SLOTS: '1', STUDIO_ENGINE_SLOTS: '1', STUDIO_UNITY_TRAIN_RETRIES: '0', STUDIO_UNITY_TRAIN_RETRY_MIN: '0', STUDIO_VISUAL_GATE: 'off', STUDIO_REACHABILITY: 'off',
    STUDIO_ENGINE_KILLED_RETRY_SEC: '0', STUDIO_UNITY_EDITMODE_PLAN: 'off', STUDIO_ENGINE_FULL_LAND_HOURS: 'off', STUDIO_DISK_MIN_FREE_GB: '0',
    STUDIO_OWNER_KEY: path.join(tmpRoot, `no-owner-key-331d-${process.pid}.pem`), CI: '', GITHUB_ACTIONS: '', NODE_OPTIONS: '', npm_lifecycle_event: '',
  };
  const S = path.join(tmpRoot, `331d-studio-${process.pid}`);
  fs.cpSync(dir, S, { recursive: true, filter: (src) => !/[\\/](\.git|\.lanes|node_modules)$/.test(src) });
  for (const x of ['.studio', 'studio/beta.json', 'studio/task-holds.json', 'studio/engine', 'studio/game.json', 'studio/mode.json']) fs.rmSync(path.join(S, x), { recursive: true, force: true });
  fs.mkdirSync(path.join(S, '.studio'), { recursive: true });
  const setEngines = (engines) => write(S, 'studio/game.json', `${JSON.stringify({ engines }, null, 2)}\n`);
  setEngines({});
  g(S, 'init', '-q', '-b', 'main'); g(S, 'add', '-A'); g(S, 'commit', '-qm', 'studio', '--no-verify');
  const evFile = path.join(S, '.studio', 'events-331d.jsonl');
  const envOf = (extra = {}) => ({ ...base, AGENT_EVENTS_FILE: evFile, STUDIO_MAIN_ROOT: S, ...extra });
  const evs = (re) => eventsFileOf(evFile)().filter((e) => re.test(e.type));
  const u = fileUrlOf(S);
  const J = (x) => JSON.stringify(x).slice(0, 2800);
  const lastJson = (txt) => { const l = String(txt || '').split('\n').filter((x) => x.startsWith('{')).pop(); try { return JSON.parse(l); } catch { return { _raw: String(txt).slice(-2000) }; } };
  const probeAt = (f, code, extra = {}) => { const p = path.join(S, f); fs.writeFileSync(p, code); const r = spawnSync(process.execPath, [p], { windowsHide: true, cwd: S, env: envOf(extra), encoding: 'utf8', timeout: 300000 }); try { fs.rmSync(p, { force: true }); } catch { /* swept */ } return lastJson(r.stdout || out(r)); };
  const reset = () => { for (const x of ['train', 'engine', 'gates', 'tmp', 'locks', 'heavy']) fs.rmSync(path.join(S, '.studio', x), { recursive: true, force: true }); fs.rmSync(path.join(S, 'studio', 'task-holds.json'), { force: true }); fs.writeFileSync(evFile, ''); };
  const readJ = (rel) => { try { return JSON.parse(fs.readFileSync(path.join(S, rel), 'utf8')); } catch { return null; } };
  const cli = (...a) => spawnSync(process.execPath, [path.join(S, 'harness', 'task.mjs'), ...a], { windowsHide: true, cwd: S, env: envOf(), encoding: 'utf8', timeout: 120000 });

  const sleepA = (ms) => new Promise((r) => setTimeout(r, ms));
  const until = async (f, ms = 240000) => { for (const t0 = Date.now(); Date.now() - t0 < ms;) { if (f()) return true; await sleepA(200); } return false; };
  const stub = path.join(T, 'land-stub.mjs');
  const testsOf = `const tests = (files, read) => files.filter((f) => /^tests\\/[A-Za-z_]\\w*\\.cs$/.test(f)).map((f) => { const t = read(f); const r = /red-if:\\s*(\\S+)/.exec(t); return { name: 'Game.Tests.' + /class\\s+(\\w+)/.exec(t)[1] + '.Run', red: Boolean(r && files.includes(r[1])) }; });`;
  fs.writeFileSync(stub, `import fs from 'node:fs'; import { spawnSync } from 'node:child_process';
${testsOf}
const [gw, ctl, ...srcs] = process.argv.slice(2);
const git = (...a) => spawnSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@example.invalid', ...a], { cwd: gw, encoding: 'utf8', windowsHide: true });
const before = git('rev-parse', 'HEAD').stdout.trim();
const done = (code, extra = {}) => { fs.appendFileSync(ctl + '-runs.jsonl', JSON.stringify({ srcs, code, ...extra }) + '\\n'); if (code === 2) process.exit(2); process.exitCode = code; }; // a pipe: exit() would drop the lines still queued
if (srcs.some((x) => /-target$/.test(x)) && fs.existsSync(ctl + '-runs.jsonl')) {
  fs.writeFileSync(ctl + '-held.txt', srcs.join());
  for (const t0 = Date.now(); !fs.existsSync(ctl + '-go.txt') && Date.now() - t0 < 240000;) Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 200);
}
for (const s of srcs) if (git('merge', '-q', '--no-ff', '-m', 'land ' + s, 'refs/heads/' + s).status !== 0) { git('merge', '--abort'); git('reset', '-q', '--hard', before); done(2); }
if (process.env.STUDIO_LAND_RESULT) fs.writeFileSync(process.env.STUDIO_LAND_RESULT, JSON.stringify({ gates: { tests: { status: 'pass', seconds: 1 } } }));
const files = git('ls-tree', '-r', '--name-only', 'HEAD').stdout.split('\\n').map((x) => x.trim()).filter(Boolean);
const fails = tests(files, (f) => git('show', 'HEAD:' + f).stdout).filter((t) => t.red);
for (const t of fails) console.log('Failed : ' + t.name + '\\n  Expected: 1  But was: 2');
if (fails.length) { console.log(fails.length + ' test(s) failed'); git('reset', '-q', '--hard', before); }
done(fails.length ? 1 : 0);
`);
  const trainCode = `import { runUnityTrain } from ${u('harness/unity-train.mjs')};
const handed = []; const logs = [];
const r = await runUnityTrain({ root: process.cwd(), log: (m) => logs.push(String(m)), deps: { handBack: (lane, note, o) => handed.push({ task: lane.task, cause: o?.cause || null }) } });
console.log(JSON.stringify({ id: r.id, first: r.first?.id || null, landed: r.landed, dropped: (r.dropped || []).map((d) => d.task), held: (r.held || []).map((h) => h.task), handed, logs }));`;
  // A studio with four queued lanes; T-002 (feat/b) makes an old test red. A train started in it stays in its search while the
  // check of the target waits for the go file (ctl-go.txt).
  const world = (name, win) => {
    reset();
    const R = path.join(T, `repo-${name}`); const GW = path.join(T, `gate-${name}`);
    fs.mkdirSync(R, { recursive: true });
    g(R, 'init', '-q', '-b', 'port/main'); write(R, 'base.txt', 'base\n'); write(R, 'tests/OldTests.cs', 'class OldTests {} // red-if: src/break.txt\n');
    g(R, 'add', '-A'); g(R, 'commit', '-qm', 'start'); g(R, 'checkout', '-q', '-b', 'dev'); g(R, 'worktree', 'add', '-q', GW, 'port/main');
    const lanes = { 'feat/a': { 'a.txt': 'a\n' }, 'feat/b': { 'b.txt': 'b\n', 'src/break.txt': 'x\n' }, 'feat/c': { 'c.txt': 'c\n' }, 'feat/d': { 'd.txt': 'd\n' } };
    const heads = {};
    for (const [br, files] of Object.entries(lanes)) { g(R, 'checkout', '-q', '-B', br, 'port/main'); for (const [f, t] of Object.entries(files)) write(R, f, t); g(R, 'add', '-A'); g(R, 'commit', '-qm', br); heads[br] = g(R, 'rev-parse', br).stdout.trim(); g(R, 'checkout', '-q', 'dev'); }
    const ctl = path.join(T, `ctl-${name}`);
    setEngines({ unity: { land: `node "${fwd(stub)}" "${fwd(GW)}" "${fwd(ctl)}" {branch}`, target: 'port/main', cwd: fwd(R), gateWorktree: fwd(GW), timeoutMin: 5, rules: false, batchMax: 12, landProbe: true, board: false, overseerWindowMin: win } });
    fs.mkdirSync(path.join(S, '.studio', 'train'), { recursive: true });
    fs.writeFileSync(path.join(S, '.studio', 'train', 'unity-queue.json'), JSON.stringify(Object.keys(lanes).map((br, i) => ({ task: `T-00${i + 1}`, agent: `porter-${i}`, branch: br, head: heads[br], at: new Date(Date.now() + i).toISOString() }))));
    return { ctl, held: `${ctl}-held.txt`, go: `${ctl}-go.txt` };
  };
  const startTrain = (name) => {
    const f = path.join(S, `.probe-331d-${name}.mjs`);
    fs.writeFileSync(f, trainCode);
    const child = spawn(process.execPath, [f], { windowsHide: true, cwd: S, env: envOf(), stdio: ['ignore', 'pipe', 'pipe'] });
    const r = { so: '', ended: null };
    child.stdout.on('data', (d) => { r.so += d; });
    r.ended = new Promise((res) => child.on('close', res));
    return r;
  };
  const decide = (train, ...more) => cli('train', 'decide', train, '--hold', 'T-002', '--by', 'owner', '--why', 'its source breaks the old test', '--engine', 'unity', ...more);
  const holds = () => readJ('studio/task-holds.json')?.tasks?.['T-002']?.trainHold || null;
  const queue = () => (readJ('.studio/train/unity-queue.json') || []);
  const windowRec = path.join(S, '.studio', 'train', 'unity-window.json');

  // ================= d1, d4, d5: after the window, without --restart =================
  {
    const w = world('d1', 0.05);
    const t = startTrain('d1');
    const sawHeld = await until(() => fs.existsSync(w.held));
    const rd = evs(/^task\.train\.unity\.red$/)[0];
    const train = rd?.meta?.train || 'none';
    const status = out(cli('train', 'status', '--engine', 'unity'));
    const gone = !fs.existsSync(windowRec);
    const d = decide(train);
    const q1 = queue().find((e) => e.task === 'T-002');
    const msg = out(d);
    fs.writeFileSync(w.go, 'go\n');
    await t.ended;
    const a = lastJson(t.so);
    const t2 = startTrain('d1b'); await t2.ended;
    const b = lastJson(t2.so);
    await guard('3.31 (d1) `train decide --hold T-002` after the window closed (the train is in its search): at once T-002 is held off trains and marked alone, the message says train ' + 'goes on with the lanes and that --restart ends it, never "takes it"; the next train leaves T-002 out (fails before this change: "takes it", nothing held)', () => [
      sawHeld && d.status === 0 && Boolean(holds()) && q1?.alone === true && /goes on with these lanes/.test(msg) && /--restart/.test(msg) && !/takes it/.test(msg) && !(b.landed || []).includes('T-002') && queue().some((e) => e.task === 'T-002'),
      J({ sawHeld, msg: msg.slice(0, 500), holds: holds(), q1, a: { landed: a.landed, held: a.held, dropped: a.dropped, logs: (a.logs || []).filter((l) => /decision|window|probe|search|red|run/i.test(l)).slice(-8) }, runs: runsOf(w.ctl), b: { landed: b.landed, held: b.held } })]);
    await guard('3.31 (d4) after the window closed with no decision: the window record is gone and the status line does not say it is waiting for a decision; a record whose until has passed counts as closed (fails before this change: the line kept "waiting up to")', () => {
      const r = probeAt('.probe-331d-win.mjs', `import { windowOpen } from ${u('harness/train-hold.mjs')};
const now = Date.now();
import fs from 'node:fs'; import path from 'node:path';
const f = path.join(process.cwd(), '.studio', 'train', 'unity-window.json');
fs.writeFileSync(f, JSON.stringify({ train: 'x', until: new Date(now - 1000).toISOString(), tests: [] }));
const past = windowOpen(process.cwd(), 'unity', 'x', now);
fs.writeFileSync(f, JSON.stringify({ train: 'x', until: new Date(now + 60000).toISOString(), tests: [] }));
const live = windowOpen(process.cwd(), 'unity', 'x', now); const other = windowOpen(process.cwd(), 'unity', 'y', now);
fs.rmSync(f, { force: true });
console.log(JSON.stringify({ past, live: Boolean(live), other }));`);
      return [gone && !/waiting up to|waiting for npm run task -- train decide/.test(status) && r.past === null && r.live === true && r.other === null, J({ gone, status: status.slice(-500), r })];
    });
    const win = rd?.meta?.window;
    const now = Date.now();
    const page = probeAt('.probe-331d-page.mjs', `import { commFacts, alertsNow } from ${u('harness/communicator.mjs')};
const rd = ${JSON.stringify(rd || {})}; const now = Date.now();
const mk = (until) => ({ ...rd, ts: new Date(now).toISOString(), meta: { ...rd.meta, window: { ...rd.meta.window, until: new Date(until).toISOString() } } });
const facts = async (events) => commFacts({ root: process.cwd(), deps: { events, needs: [], beta: { on: false }, delegated: false, stuck: null, inProgress: [], engines: [], machine: null } });
const open = alertsNow(await facts([mk(now + 180000), mk(now + 180000)])).filter((a) => /^train-window:/.test(a.key));
const shut = alertsNow(await facts([mk(now - 1000)])).filter((a) => /^train-window:/.test(a.key));
console.log(JSON.stringify({ open, shut: shut.length }));`);
    await guard('3.31 (d5) the red event of a window that opens carries the window (until, the train decide command) and the Studio Status alert list pages the overseer once for it, with the tests, the minutes left and the command; none after the window (fails before this change: no page)', () => [
      Boolean(win?.until) && /train decide \S+ --hold/.test(win.cmd || '') && /the overseer has 0\.05 min/.test(rd?.msg || '') && page.open?.length === 1 && /OldTests/.test(page.open[0].text) && /more: npm run task -- train decide/.test(page.open[0].text) && page.shut === 0,
      J({ win, msg: rd?.msg, page, now })]);
  }

  // ================= d2: after the window, with --restart =================
  {
    const w = world('d2', 0.05);
    const t = startTrain('d2');
    await until(() => fs.existsSync(w.held));
    const train = evs(/^task\.train\.unity\.red$/)[0]?.meta?.train || 'none';
    const d = decide(train, '--restart');
    const msg = out(d);
    await t.ended;
    const settled = await until(() => queue().map((e) => e.task).join() === 'T-002' && runsOf(w.ctl).some((r) => r.code === 0));
    const runs = runsOf(w.ctl);
    const mine = runs.filter((r) => r.code === 0 && !/-target$/.test(r.srcs[0]));
    const cx = evs(/^task\.train\.(unity\.)?cancelled$/);
    await guard('3.31 (d2) `train decide --hold T-002 --restart` after the window closed: the running train ends (one cancelled event), T-002 is held, and ONE new train lands the other three on one run without T-002 (fails before this change: nothing happened)', () => [
      d.status === 0 && /cancelled/.test(msg) && Boolean(holds()) && cx.length === 1 && settled && mine.length === 1 && queue().map((e) => e.task).join() === 'T-002',
      J({ msg: msg.slice(0, 500), holds: Boolean(holds()), cx: cx.length, settled, runs, q: queue().map((e) => e.task) })]);
  }

  // ================= d6: who may cancel =================
  {
    const w = world('d6', 0.05);
    const t = startTrain('d6');
    await until(() => fs.existsSync(w.held));
    const train = evs(/^task\.train\.unity\.red$/)[0]?.meta?.train || 'none';
    const as = (...a) => spawnSync(process.execPath, [path.join(S, 'harness', 'task.mjs'), ...a], { windowsHide: true, cwd: S, env: envOf({ STUDIO_LOCK_OWNER: 'builder-1' }), encoding: 'utf8', timeout: 120000 });
    const dr = as('train', 'decide', train, '--hold', 'T-002', '--restart', '--by', 'builder-1', '--why', 'a worker decides', '--engine', 'unity');
    const cr = as('train', 'cancel', '--engine', 'unity', '--by', 'builder-1');
    const alive = !fs.existsSync(path.join(S, '.studio', 'train', 'unity-cancel.json'));
    fs.writeFileSync(w.go, 'go\n');
    await t.ended;
    await guard('3.31 (d6) a worker caller who may not cancel a train may not `train decide --restart` after the window either: refused like `train cancel`, nothing held, no cancel file, the train goes on (fails before this change if decide skipped the check)', () => [
      dr.status !== 0 && cr.status !== 0 && !holds() && alive && queue().some((e) => e.task === 'T-002' && !e.alone),
      J({ dr: out(dr).slice(0, 300), cr: out(cr).slice(0, 300), holds: holds(), alive })]);
  }

  try { fs.rmSync(S, { recursive: true, force: true, maxRetries: 8, retryDelay: 500 }); } catch { /* the sweep */ }
  try { fs.rmSync(T, { recursive: true, force: true, maxRetries: 8, retryDelay: 500 }); } catch { /* the sweep */ }
}
