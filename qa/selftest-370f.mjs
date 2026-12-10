/**
 * qa/selftest-370f.mjs — 3.7.0 (f): a train that can always be cancelled on Windows (H-18), and rules-check parts sized
 * to the machine (U-12). f1 the process list fails ("Call cancelled"): the ladder goes on to the pid records, says each
 * step, and a recorded pid whose start differs is not killed. f2 children by image name end only when started after
 * the train began (a real run with a copied `sleep` off Windows; the Windows listing through a stand-in). f3 something
 * still alive after the ladder: named by pid and name, a non-zero result, the one command. f4 no splitMax: the number
 * at once from threads and free RAM; a set number wins. f5 longest first, no record first, ties by name. f6 a long
 * pole: the summary line, one event, a split proposal of about equal costs, `rules --plan`; the game's config unwritten.
 * Stand-ins: the process list, taskkill, PowerShell and kills are injected where Windows is needed; Linux runs them for real.
 */
import fs from 'node:fs';
import path from 'node:path';
import { spawn, spawnSync } from 'node:child_process';
import { pathToFileURL } from 'node:url';
import { eventsOf, fileUrlOf, fwd, gEnvOf, gitUserCrlfOf, guardCap3000Of, out, sleep as wait, writeIn as write } from './kit.mjs';

export async function selftest370F({ dir, report, tmpRoot }) {
  const guard = guardCap3000Of(report);
  const imp = (rel) => import(pathToFileURL(path.join(dir, rel)).href);
  const J = (x) => JSON.stringify(x).slice(0, 2800);
  const section = async (n, fn) => { try { await fn(); } catch (e) { report(`3.70 (${n}) setup`, false, String(e?.stack || e).slice(0, 1500)); } };
  const T = path.join(tmpRoot, `s370f-${process.pid}`);
  fs.mkdirSync(T, { recursive: true });
  const ident = { GIT_AUTHOR_NAME: 't', GIT_AUTHOR_EMAIL: 't@example.invalid', GIT_COMMITTER_NAME: 't', GIT_COMMITTER_EMAIL: 't@example.invalid' };
  const g = gitUserCrlfOf(gEnvOf(ident));
  const clean = {};
  for (const k of Object.keys(process.env)) if (/^(CLAUDE|CODEX|CURSOR|AIDER|GEMINI|STUDIO_|AGENT_|AI_AGENT|ANTHROPIC|OPENAI)/i.test(k)) clean[k] = '';
  let S = null;
  const studio = () => {
    if (S) return S;
    S = path.join(T, 'studio');
    fs.cpSync(dir, S, { recursive: true, filter: (src) => !/[\\/](\.git|\.lanes|node_modules)$/.test(src) });
    for (const x of ['.studio', 'studio/beta.json', 'studio/task-holds.json', 'studio/engine', 'studio/game.json', 'studio/mode.json']) fs.rmSync(path.join(S, x), { recursive: true, force: true });
    fs.mkdirSync(path.join(S, '.studio', 'locks'), { recursive: true });
    g(S, 'init', '-q', '-b', 'main'); g(S, 'add', '-A'); g(S, 'commit', '-qm', 'studio', '--no-verify');
    return S;
  };
  const evFile = () => path.join(studio(), '.studio', 'events-370f.jsonl');
  // The machine's own environment under the cleaned names: f3 reads a real start time, and on Windows that read needs it.
  const env = () => ({ ...process.env, ...clean, ...ident, AGENT_EVENTS_FILE: evFile(), STUDIO_MAIN_ROOT: studio(), STUDIO_MACHINE_SCAN: 'off', STUDIO_HOOKS_CHECK: 'off', STUDIO_OWNER_KEY: path.join(T, 'no-key.pem'), CI: '', NODE_OPTIONS: '' });
  let pn = 0;
  const probe = (code, more = {}) => {
    const f = path.join(studio(), `.probe-370f-${++pn}.mjs`);
    fs.writeFileSync(f, code);
    const r = spawnSync(process.execPath, [f], { windowsHide: true, cwd: studio(), env: { ...env(), ...more }, encoding: 'utf8', timeout: 120000 });
    const l = String(r.stdout || '').split('\n').filter((x) => x.startsWith('{')).pop();
    try { return JSON.parse(l); } catch { return { raw: out(r).slice(-1500) }; }
  };

  // ================= f1: the first listing way fails; the pid records end the train; a reused pid lives =================
  await section('f1', async () => {
    const ts = await imp('harness/train-stop.mjs');
    const rl = await imp('harness/run-limited.mjs');
    const R = path.join(T, 'f1');
    fs.mkdirSync(path.join(R, '.studio', 'train'), { recursive: true });
    const rec = rl.pidRecordFile(path.join(R, '.studio', 'train', 'unity-cancel.json'), 'tr-f1');
    fs.writeFileSync(rec, [{ pid: 102, start: 1000500, wrapper: 105, wrapperStart: 1000400, cmd: 'cmd.exe' }, { pid: 103, start: 1000600, cmd: 'cmd.exe' }].map((x) => JSON.stringify(x)).join('\n') + '\n');
    const alive = new Set([101, 102, 103, 105]);
    const startsNow = { 101: 1000000, 102: 1000500, 103: 9999999, 105: 1000400 };
    const calls = [];
    const r = await ts.stopTrainLadder(R, 'unity', { pid: 101, identity: { start: 1000000 }, id: 'tr-f1', at: 1000000 }, {
      platform: 'win32', graceMs: 50, self: 1,
      listProcs: () => { throw new Error('Get-CimInstance: Call cancelled'); },
      starts: (ps) => new Map(ps.filter((p) => alive.has(p)).map((p) => [p, { start: startsNow[p] }])),
      alive: (p) => alive.has(p),
      exec: (cmd, args) => {
        calls.push([cmd, ...args].join(' '));
        if (cmd === 'taskkill') return { status: 1, stderr: 'ERROR: Call cancelled' };
        const ids = String(args.join(' ').match(/-Id ([\d,]+)/)?.[1] || '').split(',').map(Number);
        for (const p of ids) alive.delete(p);
        return { status: 0 };
      },
      signal: (p, sig) => { calls.push(`signal ${p} ${sig}`); return false; },
      listByName: () => [],
    });
    const steps = (r.steps || []).join('\n');
    const touched103 = calls.some((c) => /(^|\D)103(\D|$)/.test(c));
    await guard('3.70 (f1) the process list fails ("Call cancelled"): the ladder goes on, ends the train\'s recorded pids (root, the run\'s shell and its wrapper) after taskkill fails, by Stop-Process, and says each step in one line; the recorded pid whose start no longer matches (a reused number) is never named in any kill (fails before: no ladder, "taskkill was not run")', () => [
      !alive.has(101) && !alive.has(102) && !alive.has(105) && alive.has(103) && !touched103
        && /Call cancelled/.test(steps) && /taskkill/.test(steps) && /Stop-Process/.test(steps) && /103/.test(steps) && /start/.test(steps)
        && (r.steps || []).length >= 5 && (r.left || []).length === 0,
      J({ r, calls, alive: [...alive] })]);
  });

  // ================= f2: by image name only when started after the train began =================
  await section('f2', async () => {
    const ts = await imp('harness/train-stop.mjs');
    const killed = [];
    const rows = ts.psProcsFrom('201|6000||testhost\r\n202|4000||testhost\r\n203|7000|999|testhost\r\n204|8000||notepad\r\n205|6500|101|testhost.exe\r\n');
    const w = ts.endByName({ names: ['testhost'], since: 5000, platform: 'win32', self: 1, known: new Set([101]), graceMs: 20,
      listByName: () => rows, parentAlive: (p) => p === 999 || p === 101, signal: (p) => { killed.push(p); return true; }, alive: (p) => !killed.includes(p) });
    await guard('3.70 (f2a) Windows (a stand-in for Get-Process): of four test hosts, the one started after the train began with no parent, and the one whose parent is the train\'s, are ended; one started before the train began and one whose live parent is not the train\'s survive; another image name is never touched', () => [
      killed.sort().join() === '201,205' && rows.length === 5 && /2 ended/.test(w.line || ''), J({ killed, rows, w })]);
    const S1 = studio();
    const before = ts.childNames(S1, 'unity');
    write(S1, 'studio/game.json', `${JSON.stringify({ engines: { unity: { children: ['testhost370f', 'bad name;rm'] } } }, null, 2)}\n`);
    const after = ts.childNames(S1, 'unity');
    fs.rmSync(path.join(S1, 'studio', 'game.json'), { force: true });
    await guard('3.70 (f2b) the names come from engines.<x>.children (a name that is not a plain program name is dropped); unset, from the engine kind (Unity: testhost)', () => [
      before.join() === 'testhost' && after.join() === 'testhost370f', J({ before, after })]);
    const linux = process.platform === 'linux';
    if (process.platform === 'win32' || (!linux && !fs.existsSync('/bin/sleep'))) { report('3.70 (f2c) skipped: a real run needs Linux or /bin/sleep (not on Windows)', true, ''); return; }
    const bin = path.join(T, 'testhost370f');
    // Linux: node under the test host's name (a copy of /bin/sleep is one many-tool program on newer systems, and exits under another name).
    const host = linux ? [process.execPath, ['-e', 'setTimeout(() => {}, 60000)'], { argv0: bin }] : [bin, ['60'], {}];
    if (!linux) { fs.copyFileSync('/bin/sleep', bin); fs.chmodSync(bin, 0o755); }
    const old = spawn(host[0], host[1], { stdio: 'ignore', windowsHide: true, ...host[2] });
    await wait(1500);
    const since = Date.now();
    await wait(300);
    const young = spawn(host[0], host[1], { stdio: 'ignore', windowsHide: true, ...host[2] });
    await wait(500);
    const gone = (c) => new Promise((res) => { if (c.exitCode !== null || c.signalCode) { res(true); return; } const t = setTimeout(() => res(false), 4000); c.once('exit', () => { clearTimeout(t); res(true); }); });
    const r = ts.endByName({ names: ['testhost370f'], since, platform: process.platform, known: new Set(), graceMs: 2000 });
    const youngGone = await gone(young);
    const oldAlive = old.exitCode === null && !old.signalCode;
    try { old.kill('SIGKILL'); young.kill('SIGKILL'); } catch {}
    await guard('3.70 (f2c) a real run (Linux): two copies of a program named as the engine\'s test host; the one started after the train began is ended, the older one of the same name survives', () => [
      youngGone && oldAlive && (r.killed || []).some((x) => x.pid === young.pid) && !(r.killed || []).some((x) => x.pid === old.pid), J({ r, young: young.pid, old: old.pid, youngGone, oldAlive })]);
  });

  // ================= f3: something still alive after the ladder =================
  await section('f3', async () => {
    const S1 = studio();
    const u = fileUrlOf(S1);
    const lockF = path.join(S1, '.studio', 'locks', 'unity-train.lock');
    const sleeper = spawn(process.execPath, ['-e', 'setTimeout(() => {}, 120000)'], { windowsHide: true, stdio: 'ignore' });
    try {
      const r = probe(`import fs from 'node:fs';
import { cancelEngineTrain } from ${u('harness/engine-train-control.mjs')};
import { spawnedIdentity } from ${u('harness/proc-identity.mjs')};
const pid = ${sleeper.pid};
let id = null; for (let i = 0; i < 50 && !(id = spawnedIdentity(pid)); i += 1) await new Promise((r) => setTimeout(r, 100));
fs.writeFileSync(${JSON.stringify(lockF)}, JSON.stringify({ id: 'tr-f3', pid, identity: id, at: Date.now() - 60000, lanes: [] }));
const calls = [];
// alive: running and not a zombie (where there is no /proc, as on Windows, running is enough).
const killOpts = { platform: 'win32', graceMs: 50,
  listProcs: () => { throw new Error('Get-CimInstance: Call cancelled'); },
  exec: (cmd, args) => { calls.push([cmd, ...args].join(' ')); if (cmd === 'taskkill' && args.includes(String(pid))) { try { process.kill(pid); } catch {} } return { status: 0 }; },
  listByName: () => [{ pid: 4242, start: Date.now(), ppid: null, cmd: 'testhost' }],
  signal: (p, sig) => { calls.push('signal ' + p + ' ' + sig); return false; },
  alive: (p) => { if (p === 4242) return true; try { process.kill(p, 0); } catch { return false; } try { return !/\\) [ZX] /.test(fs.readFileSync('/proc/' + p + '/stat', 'utf8')); } catch { return true; } } };
const r = await cancelEngineTrain(process.cwd(), { engine: 'unity', by: 'a-person', waitMs: 1500, killOpts });
console.log(JSON.stringify({ ok: r.ok, msg: String(r.message).slice(0, 1500), calls, lock: fs.existsSync(${JSON.stringify(lockF)}) }));
`);
      await guard('3.70 (f3) the train ends but one test host still runs after the ladder: the cancel is not ok (a non-zero exit), the message names it by pid and name and gives the one command a person can run (Stop-Process -Id 4242 -Force); the lock is released (fails before: "cancelled", ok, the test host never named)', () => [
        r.ok === false && /4242/.test(r.msg || '') && /testhost/.test(r.msg || '') && /Stop-Process -Id 4242 -Force/.test(r.msg || '') && r.lock === false && !(r.calls || []).some((c) => /signal \d+ /.test(c) && !/4242/.test(c)), J(r)]);
    } finally { try { sleeper.kill(); } catch {} fs.rmSync(lockF, { force: true }); }
  });

  // ================= f4, f5: parts at once from the machine; longest first =================
  await section('f4', async () => {
    const P = await imp('harness/rules-parts.mjs');
    const mem = { gb: 2, line: 'measured: 2 GB a part', list: null };
    const big = P.splitPlan({}, { env: {}, memory: mem, machine: { threads: 28, freeGb: 32 } });
    const auto = P.splitPlan({ splitMax: 'auto' }, { env: {}, memory: mem, machine: { threads: 28, freeGb: 32 } });
    const small = P.splitPlan({}, { env: {}, memory: mem, machine: { threads: 4, freeGb: 32 } });
    const low = P.splitPlan({}, { env: {}, memory: mem, machine: { threads: 28, freeGb: 3.5 } });
    const set = P.splitPlan({ splitMax: 6 }, { env: {}, memory: mem, machine: { threads: 28, freeGb: 32 } });
    const off = P.splitPlan({}, { env: { STUDIO_MACHINE_SCAN: 'off' }, memory: mem });
    await guard('3.70 (f4) no rules.focus.splitMax (or "auto"): 28 threads and 32 GB free with a 2 GB part gives the RAM-bound 14 ((32 - 3 GB floor) / 2); 4 threads gives 2 (threads - 2); too little RAM still gives 1; a set number (6) wins; with the machine not read (STUDIO_MACHINE_SCAN=off) it stays 1; the reason names threads and RAM (fails before: 1 whenever splitMax was unset)', () => [
      big.max === 14 && auto.max === 14 && small.max === 2 && low.max === 1 && set.max === 6 && off.max === 1 && /28 threads/.test(big.why) && /32 GB free/.test(big.why) && /rules\.focus\.splitMax/.test(set.why),
      J({ big, small, low, set: set.why, off: off.why })]);
    const starts = [];
    const parts = [{ filter: 'b' }, { filter: 'a' }, { filter: 'L', usual: 900 }, { filter: 'S', usual: 10 }, { filter: 'M', usual: 300 }];
    const r = await P.runParts({ parts, start: (p) => { starts.push(p.filter); return new Promise((res) => setTimeout(() => res({ status: 'pass', filter: p.filter }), 20)); }, max: big.max, gb: big.gb, floorGb: 0, freeGb: () => 100, pollMs: 5 });
    await guard('3.70 (f5) with the machine-sized number, parts start longest first by their usual time (L 900 s, M 300 s, S 10 s), the parts with no record first, ties by name (a before b); results stay in part order (fails before: one at a time, in list order)', () => [
      starts.join() === 'a,b,L,M,S' && r.results.map((x) => x?.filter).join() === 'b,a,L,S,M' && r.atOnce === 5, J({ starts, atOnce: r.atOnce })]);
  });

  // ================= f6: a long pole is named, with a proposed split =================
  await section('f6', async () => {
    const S1 = studio();
    const game = path.join(S1, 'studio', 'game.json');
    write(S1, 'studio/game.json', `${JSON.stringify({ engines: { unity: { target: 'port/main', rules: { test: 'x', focus: { test: 'x {filter}', map: [], split: true } } } } }, null, 2)}\n`);
    const gameBefore = fs.readFileSync(game, 'utf8');
    const mBefore = fs.statSync(game).mtimeMs;
    const classes = Array.from({ length: 12 }, (_, i) => [`Game.Long.C${String(i).padStart(2, '0')}.Test`, 100]);
    write(S1, '.studio/engine/unity-times.json', JSON.stringify({ runs: [{ at: new Date().toISOString(), train: 'x', command: 'Cat=Long', count: 12, seconds: 1200, tests: classes }] }));
    const nap = path.join(T, 'nap.mjs');
    fs.writeFileSync(nap, 'setTimeout(() => {}, Number(process.argv[2]));\n');
    const cmd = (ms) => `node "${fwd(nap)}" ${ms}`;
    fs.writeFileSync(evFile(), '');
    const job = { parts: [{ filter: 'Cat=Long', command: cmd(6000), usual: 6 }, { filter: 'Cat=A', command: cmd(10) }, { filter: 'Cat=B', command: cmd(10) }, { filter: 'Cat=C', command: cmd(10) }],
      root: S1, engine: 'unity', train: 'tr-f6', cwd: T, env: env(), timeoutMs: 120000, max: 4, gb: 1, floorGb: 0, freeGb: 100 };
    const w = spawnSync(process.execPath, [path.join(S1, 'harness', 'rules-parts.mjs')], { input: JSON.stringify(job), cwd: S1, env: env(), encoding: 'utf8', windowsHide: true, timeout: 120000 });
    let ran = null; try { ran = JSON.parse(String(w.stdout).trim().split('\n').pop()); } catch { ran = { raw: out(w).slice(-1500) }; }
    const said = (ran.decisions || []).join('\n');
    const ev = eventsOf(evFile())().filter((e) => e.type === 'engine.rules.long_pole');
    const pole = ev[0]?.meta?.poles?.[0];
    const costs = (pole?.proposal?.bins || []).map((b) => b.seconds);
    await guard('3.70 (f6a) a part over a third of the wall time: the check\'s summary line names it with its time and a proposed split; one engine.rules.long_pole event carries a split into N parts (2..4) of about equal cost built from the per-class times; the game\'s config file is not written (fails before: nothing named)', () => [
      /long pole/.test(said) && /Cat=Long/.test(said) && ev.length === 1 && pole?.filter === 'Cat=Long' && costs.length >= 2 && costs.length <= 4 && Math.max(...costs) <= 1.2 * Math.min(...costs)
        && fs.readFileSync(game, 'utf8') === gameBefore && fs.statSync(game).mtimeMs === mBefore, J({ said, ev, w: out(w).slice(-600) })]);
    const stats = { 'Cat=Long': { seconds: 1771, runs: [1771] }, 'Cat=Two': { seconds: 1469, runs: [1469] } };
    for (let i = 0; i < 10; i += 1) stats[`Cat=P${i}`] = { seconds: 200, runs: [200] };
    write(S1, '.studio/engine/unity-rules.json', JSON.stringify({ trees: {}, runs: [], partStats: stats }));
    const p = spawnSync(process.execPath, ['harness/engine.mjs', 'rules', '--plan', '--engine', 'unity'], { cwd: S1, env: env(), encoding: 'utf8', windowsHide: true, timeout: 120000 });
    const text = out(p);
    await guard('3.70 (f6b) npm run engine -- rules --plan: names the long part with its time and a proposed split from its per-class times; a long part with only per-part times says per-class times are needed and how to get them; the parts at once and why; the game\'s config file is not written', () => [
      p.status === 0 && /Cat=Long/.test(text) && /1771 s/.test(text) && /propos/i.test(text) && /Cat=Two/.test(text) && /per-class times are needed/.test(text) && /rules\.times/.test(text) && /at once/.test(text)
        && fs.readFileSync(game, 'utf8') === gameBefore && fs.statSync(game).mtimeMs === mBefore, text.slice(-2000)]);
  });
}
