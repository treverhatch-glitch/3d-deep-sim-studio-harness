#!/usr/bin/env node
/**
 * qa/verify-pb-07-waits.mjs — PB-07: minutes a land run waits for RAM do not count in its time limit, a run is never ended
 * under half its usual length, a waiting run names what holds the memory (train status, the Studio Status, one alert), and a
 * compile check that is importing gets time while one that runs out of it never turns compile-first off. Real wrappers, real
 * process lists and real engine trains; only the land command is a stand-in.
 *   node qa/verify-pb-07-waits.mjs [--root <checkout>]     (about four minutes: two compile checks pass their 1 min limit)
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { checker, imp, worldKit, write } from './verify-pb-02-eject.mjs';

const T = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'pb07-')));
for (const k of Object.keys(process.env)) if (/^(STUDIO_|AGENT_)/.test(k)) delete process.env[k];
process.env.AGENT_EVENTS_FILE = path.join(T, 'events.jsonl');
const { ok, end } = checker();
const J = JSON.stringify;
const MIN = 60000;
const fwd = (p) => p.split(path.sep).join('/');
const lines = (f) => (fs.existsSync(f) ? fs.readFileSync(f, 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l)) : []);
const W = await imp('harness/land-waits.mjs').catch((e) => ({ missing: e.message }));
const H = await imp('harness/ram-hogs.mjs').catch((e) => ({ missing: e.message }));
const { runLimitedSync } = await imp('harness/run-limited.mjs');

// ---------- the clock ----------
function clock() {
  const waits = (c, to, from = 0) => { for (let m = 1; m <= to; m += 1) c.line(`[land-wait] need=12 free=9.8 waited=${m}/180`, (from + m) * MIN); };
  {
    const c = W.runClock({ t0: 0, limitMs: 120 * MIN });
    waits(c, 120);
    c.line('Running tests', 120.2 * MIN);
    const at = [c.more(120 * MIN), c.more(145 * MIN), c.more(241 * MIN)];
    ok('PB07-1', 'a land that waits 120 min for RAM and runs 25 min has 95 of its 120 min left; it is ended only after 120 min of its own', at[0] > 100 * MIN && Math.round(at[1] / MIN) === 95 && at[2] === 0
      && c.state(145 * MIN).waitedMin === 120.2, { at, s: c.state(145 * MIN) });
  }
  {
    const c = W.runClock({ t0: 0, limitMs: 10 * MIN, expectedMin: 50 });
    ok('PB07-HALF', 'a run whose usual length is 50 min is never ended under 25 min, whatever its limit', c.more(24 * MIN) === MIN && c.more(26 * MIN) === 0, [c.more(24 * MIN), c.more(26 * MIN)]);
  }
  {
    const c = W.runClock({ t0: 0, limitMs: 60 * MIN });
    c.line('[land-wait] need=12 free=2 waited=500/90', 3 * MIN);
    c.line('ready', 3 * MIN + 1);
    waits(c, 5, 10); // a second wait, and the run died in it: no line for 40 min
    const over = W.runClock({ t0: 0, limitMs: 60 * MIN, cfg: { maxMin: 30, importIdleMin: 5, importMaxMin: 120 } });
    waits(over, 100);
    ok('PB07-BOUND', 'only time that really passed counts as waiting, a silent wait stops counting after two of its intervals, and train.landWait.maxMin caps it',
      Math.round(c.waitedMs(55 * MIN) / MIN) === 10 && over.more(89 * MIN) === MIN && over.more(91 * MIN) === 0, { two: c.waitedMs(55 * MIN) / MIN, over: over.more(91 * MIN) });
  }
  {
    const c = W.runClock({ t0: 0, limitMs: 10 * MIN, imports: true });
    for (let m = 1; m <= 10; m += 1) c.line(`Importing assets (${m * 100}/2000)`, m * MIN);
    const first = c.more(10 * MIN);
    c.line('Importing assets (1900/2000)', 19 * MIN);
    const near = c.more(10 * MIN + first);
    const idle = W.runClock({ t0: 0, limitMs: 10 * MIN, imports: true });
    idle.line('Start importing Assets/a.png', 2 * MIN);
    const land = W.runClock({ t0: 0, limitMs: 10 * MIN });
    land.line('Importing assets (1/2000)', 10 * MIN);
    const forever = W.runClock({ t0: 0, limitMs: 10 * MIN, imports: true });
    let t = 10 * MIN; let asked = 0;
    for (; asked < 500; asked += 1) { forever.line('Start importing Assets/a.png', t); const more = forever.more(t); if (!more) break; t += more; }
    ok('PB07-3-RATE', 'an import at 100 of 2000 a minute gets about 12 min more, then what is left; one that stopped, or a land run, gets none; one that never ends gets 120 min in all',
      Math.round(first / MIN) === 12 && near > 0 && near < 3 * MIN && idle.more(10 * MIN) === 0 && land.more(10 * MIN) === 0 && Math.round(t / MIN) === 130, { first: first / MIN, near: near / MIN, t: t / MIN, asked });
  }
}

// ---------- the wrapper ----------
const NODE = `"${process.execPath}"`;
function wrapper() {
  const root = path.join(T, 'wrap'); write(root, 'studio/game.json', '{}');
  const say = write(T, 'wait.mjs', `import fs from 'node:fs'; const [wait, run] = process.argv.slice(2).map(Number); const t0 = Date.now();
const nap = (ms) => Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
while (Date.now() - t0 < wait) { nap(500); fs.writeSync(1, '[land-wait] need=12 free=9.8 waited=' + ((Date.now() - t0) / 60000).toFixed(4) + '/90\\n'); }
fs.writeSync(1, 'tests\\n'); nap(run); fs.writeSync(1, 'done\\n');`);
  const go = (wait, run) => {
    const waits = W.landWaitsFor({ root, engine: 'unity', train: 'TR1', timeoutMin: 6000 / MIN });
    const t0 = Date.now();
    const r = runLimitedSync(`${NODE} "${fwd(say)}" ${wait} ${run}`, { timeoutMs: 6000, waits, encoding: 'utf8' });
    return { status: r.status, error: r.error?.code || null, s: Math.round((Date.now() - t0) / 1000), out: String(r.stdout || '').trim().split('\n').pop(), err: String(r.stderr || '').trim().slice(-200), file: fs.existsSync(waits.file) ? JSON.parse(fs.readFileSync(waits.file, 'utf8')) : null };
  };
  const read = (f) => { try { return f(); } catch (e) { return { threw: e.message }; } };
  const long = read(() => go(9000, 500));
  const late = read(() => go(0, 60000));
  ok('PB07-1-WRAPPER', 'the real wrapper with a 6 s limit: 9 s of waiting and a short run pass and the wait is written; a run with no wait line is ended at 6 s', long.status === 0 && long.out === 'done' && !long.error
    && long.file?.needGb === 12 && long.file.freeGb === 9.8 && long.file.maxMin === 90 && long.file.waiting === false && late.error === 'ETIMEDOUT' && late.s < 40, { long, late });
}

// ---------- what holds the memory ----------
async function hogs() {
  const GB = 1024 ** 3;
  const p = (pid, ppid, cmd, gb, start = 1000) => ({ pid, ppid, cmd, gb, start });
  const procs = [p(1, 0, 'init', 0.2), p(10, 1, 'node', 0.3), p(11, 10, 'editor', 9), p(20, 1, 'claude', 0.7), p(21, 20, 'node', 1.2), p(22, 20, 'powershell', 14.9, 2000),
    p(30, 999, 'powershell', 10, 3000), p(31, 1, 'browser', 3), p(32, 1, 'chat', 0.05), p(33, 20, 'reused', 2, 500)];
  const root = path.join(T, 'hogs');
  write(root, 'studio/game.json', '{}');
  write(root, '.studio/agents/bob.json', J({ status: 'running', pid: 20 }));
  const list = H.topHogs({ procs, land: [10], studio: H.studioPids(root) });
  ok('PB07-2-PICK', 'the largest three that are not the studio\'s: a 10 GB orphan is named; the land\'s own tree and small session children are not; a 15 GB child of a session is, with whose it is',
    J(list.map((x) => [x.name, x.pid, x.gb, x.from || ''])) === J([['powershell', 22, 14.9, 'session bob'], ['powershell', 30, 10, ''], ['browser', 31, 3, '']]), list);
  const file = W.waitFile(root, 'unity');
  const notices = path.join(root, '.studio', 'comm', 'notices.jsonl');
  let at = 1e12; const spawned = []; const note = (more = {}) => H.noteHogs({ file, root, pid: 10, deps: { procs: () => procs, now: at, ...more } });
  const w = W.startWaits({ ...W.landWaitsFor({ root, engine: 'unity', train: 'TR1', timeoutMin: 240 }) }, { t0: at, pid: 10, deps: { now: () => at, hogs: () => { spawned.push(at); note(); } } });
  const line = (waited) => { at = 1e12 + waited * MIN; w.onText(`[land-wait] need=12 free=9.8 waited=${waited}/90\n`); };
  line(1);
  const text = W.landWaitSaid(root, at).join();
  ok('PB07-2', 'the first wait line starts one look, and the status names the 10 GB process with its pid, size and start time', spawned.length === 1 && lines(notices).length === 0
    && /^unity: The land run waits for RAM: it needs 12 GB, 9\.8 GB free, waited 1 of 90 min \(not counted/.test(text) && /powershell \(pid 30\) 10 GB since 1970-01-01 00:00 UTC/.test(text), { text, spawned });
  for (let m = 2; m <= 14; m += 1) line(m);
  const before = lines(notices).length;
  for (let m = 15; m <= 40; m += 1) line(m);
  const told = lines(notices); const ev = lines(process.env.AGENT_EVENTS_FILE).filter((e) => e.type === 'engine.land.ram_wait');
  ok('PB07-2-ALERT', 'after 15 min one notice goes to the Studio Status, with one event, and none after it', before === 0 && told.length === 1 && ev.length === 1 && /has waited 1\d(\.\d)? min for RAM/.test(told[0].text) && /pid 30/.test(told[0].text)
    && /ends none of them/.test(told[0].text) && spawned.length <= 9, { before, told, ev: ev.length, spawned: spawned.length });
  w.onText('tests start\n');
  const gone = W.landWaitSaid(root, at);
  for (let m = 60; m <= 80; m += 1) { at = 1e12 + m * MIN; w.onText(`[land-wait] need=12 free=1 waited=${m - 59}/90\n`); }
  ok('PB07-2-AGAIN', 'the line goes when the run goes on; a new wait past 15 min is a new alert', !gone.length && lines(notices).length === 2, { gone, n: lines(notices).length });
  const blind = note({ procs: () => { throw new Error('no list'); } });
  ok('PB07-2-UNKNOWN', 'a process list that cannot be read is said as that, never as "nothing"', blind.hogs === null && /no list/.test(W.landWaitSaid(root, at).join()), { blind, said: W.landWaitSaid(root, at) });
  // The real list of this machine.
  const child = spawn(process.execPath, ['-e', 'const b = Buffer.alloc(300 * 1024 * 1024, 1); console.log("up"); setInterval(() => b[0], 1000);'], { stdio: ['ignore', 'pipe', 'ignore'], windowsHide: true });
  await new Promise((done) => { child.stdout.once('data', done); });
  const real = H.topHogs({ procs: H.processSizes(), land: [1e9], studio: new Map(), n: 1000 }).find((x) => x.pid === child.pid);
  child.kill();
  ok('PB07-2-REAL', 'a real process of 300 MB is in the real list with its size and its start', real?.gb >= 0.3 && real.gb < 0.6 && Math.abs(Date.now() - real.start) < 10 * MIN, real);
  const { winProcsFrom } = await imp('harness/proc-identity.mjs');
  const win = `self|900\r\n4|0||System\r\nws|4|151552\r\n16732|11|${Date.now() - 3600000}|powershell.exe\r\nws|16732|${Math.round(14.9 * GB)}\r\n900|1|${Date.now()}|powershell.exe\r\nws|900|9999\r\n`;
  const rows = H.withSizes(winProcsFrom(win), win);
  ok('PB07-2-WINDOWS', 'the Windows listing (a recorded shape; not run on Windows here) gives each process its working set', rows.length === 2 && Math.abs(rows.find((r) => r.pid === 16732).gb - 14.9) < 0.01, rows);
}

// ---------- real trains ----------
const LAND = `import fs from 'node:fs'; import { spawnSync } from 'node:child_process';
const [gw, ctl, ...srcs] = process.argv.slice(2); const E = process.env; const mode = fs.readFileSync(ctl + '.mode', 'utf8').trim();
const git = (...a) => spawnSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@example.invalid', ...a], { cwd: gw, encoding: 'utf8', windowsHide: true });
const nap = (ms) => Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms); const t0 = Date.now();
const say = (x) => fs.appendFileSync(ctl, JSON.stringify({ srcs, only: E.STUDIO_LAND_ONLY || '', ...x }) + '\\n');
fs.writeSync(1, '[land-contract] honours v1: STUDIO_LAND_ONLY\\n');
if (E.STUDIO_LAND_ONLY === 'compile') {
  for (let i = 1; i <= 68; i += 1) { nap(1000); if (mode === 'import') fs.writeSync(1, 'Importing assets (' + i + '/68)\\n'); }
  say({ s: Math.round((Date.now() - t0) / 1000) }); process.exit(0);
}
while (mode === 'wait' && Date.now() - t0 < 20000) { nap(500); fs.writeSync(1, '[land-wait] need=12 free=9.8 waited=' + ((Date.now() - t0) / 60000).toFixed(4) + '/90\\n'); }
git('checkout', '-q', '--detach', 'port/main');
for (const s of srcs) if (git('merge', '-q', '--no-ff', '-m', 'land ' + s, 'refs/heads/' + s).status !== 0) process.exit(2);
git('branch', '-f', 'port/main', 'HEAD'); say({ s: Math.round((Date.now() - t0) / 1000) }); process.exit(0);`;

async function trains() {
  const kit = worldKit('pb07');
  try {
    const stub = write(kit.T, 'wait-land.mjs', LAND);
    const run = (i, mode, cfg) => {
      const ctl = path.join(kit.T, `land-${i}.jsonl`); write(kit.T, `land-${i}.jsonl.mode`, mode);
      kit.world({ files: { 'base.txt': 'b\n' }, lanes: { [`T-40${i}`]: { 'a.txt': 'a\n' } }, cfg: { land: `node "${fwd(stub)}" "${fwd(path.join(kit.T, `gate-${i}`))}" "${fwd(ctl)}" {branches}`, ...cfg } });
      const a = kit.train();
      return { landed: a.landed, runs: lines(ctl), log: (a.logs || []).filter((l) => /compile|time|wait/.test(l)).slice(-8), compile: kit.events(/\.compile$/).map((e) => e.meta?.status), message: a.message || a.raw };
    };
    const wait = run(1, 'wait', { timeoutMin: 0.25 });
    ok('PB07-1-TRAIN', 'a real train with a 15 s land limit: the land waits 20 s for RAM and lands', wait.landed?.join() === 'T-401' && wait.runs[0]?.s >= 20, wait);
    const imports = run(2, 'import', { compileFirst: true, compileTimeoutMin: 1, timeoutMin: 5 });
    ok('PB07-3', 'a compile check over its 1 min limit that is still importing is extended and passes; compile-first stays on', imports.landed?.join() === 'T-402' && imports.runs[0]?.only === 'compile' && imports.runs[0].s >= 62
      && imports.compile.join() === 'pass', imports);
    const silent = run(3, 'silent', { compileFirst: true, compileTimeoutMin: 1, timeoutMin: 5 });
    ok('PB07-3-TIMEOUT', 'a compile check that runs out of time gives no answer: the lane lands, and the train does not say the script ignores compile-first', silent.landed?.join() === 'T-403' && !silent.compile.includes('ignored')
      && silent.log.some((l) => /ran out of time .*compile-first stays on/.test(l)), silent);
    // Train status and the Studio Status show a wait.
    write(kit.S, '.studio/locks/unity-train.lock', J({ engine: 'unity', id: 'TR7', pid: process.pid, at: Date.now(), lanes: ['T-403'], stage: { name: 'land', at: Date.now() - 20 * MIN } }));
    const since = Date.now() - 18 * MIN;
    write(kit.S, '.studio/engine/unity-land-wait.json', J({ engine: 'unity', train: 'TR7', at: Date.now(), waiting: true, since, waitedMin: 18, needGb: 12, freeGb: 1.1, maxMin: 90 }));
    write(kit.S, '.studio/engine/unity-land-hogs.json', J({ since, at: Date.now(), hogs: [{ name: 'powershell', pid: 16732, gb: 14.9, start: Date.now() - 3 * 3600000 }] }));
    const st = kit.status();
    ok('PB07-2-STATUS', 'train status says what the land waits for and names the process', /waits for RAM: it needs 12 GB, 1\.1 GB free, waited 18 of 90 min/.test(st) && /powershell \(pid 16732\) 14\.9 GB since/.test(st), st.slice(0, 1500));
    const c = kit.node([path.join(kit.S, 'harness', 'communicator.mjs'), 'preview']);
    ok('PB07-2-POST', 'and so does the Studio Status post', /unity: The land run waits for RAM/.test(c.stdout), `${c.stdout}${c.stderr}`.slice(0, 1800));
  } finally { kit.end(); }
}

try {
  if (W.missing || H.missing) ok('PB07-MODULES', 'harness/land-waits.mjs and harness/ram-hogs.mjs load', false, { W: W.missing, H: H.missing });
  else { clock(); wrapper(); await hogs(); }
  await trains();
} finally { fs.rmSync(T, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 }); }
end('PB-07');
