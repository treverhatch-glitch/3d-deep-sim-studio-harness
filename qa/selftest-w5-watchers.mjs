/**
 * qa/selftest-w5-watchers.mjs: watches the daemon owns (harness/daemon-watchers.mjs), the clean-up before a train boards,
 * and the dispatcher watchdog (harness/dispatcher-watch.mjs, routed through heartbeat.mjs). Stand-in processes are
 * process.execPath with a .mjs the test writes; every one is ended in a finally block. Time is injected.
 */
import fs from 'node:fs';
import path from 'node:path';
import { spawn, spawnSync } from 'node:child_process';
import { pathToFileURL } from 'node:url';

const J = (x) => JSON.stringify(x);
const MIN = 60000;

function sleeper(tmp) {
  const f = path.join(tmp, 'sleep.mjs');
  if (!fs.existsSync(f)) fs.writeFileSync(f, 'setTimeout(() => {}, 120000);\n');
  const c = spawn(process.execPath, [f], { stdio: 'ignore', windowsHide: true });
  c.at = Date.now();
  c.gone = new Promise((r) => c.on('exit', () => r(true)));
  return c;
}
const ended = (c, ms = 4000) => Promise.race([c.gone, new Promise((r) => setTimeout(() => r(false), ms))]);
const stop = (c) => { try { if (c && c.exitCode === null && c.signalCode === null) c.kill('SIGKILL'); } catch { /* gone */ } };
const scratch = (tmpRoot, name, game = {}) => {
  const r = path.join(tmpRoot, `w5w-${name}-${process.pid}`);
  fs.rmSync(r, { recursive: true, force: true });
  fs.mkdirSync(path.join(r, 'studio'), { recursive: true });
  fs.mkdirSync(path.join(r, '.studio', 'locks'), { recursive: true });
  fs.writeFileSync(path.join(r, 'studio', 'game.json'), J(game));
  return r;
};

async function deadShell({ dw, dir, tmpRoot, report }) {
  const root = scratch(tmpRoot, 'shell');
  const hung = sleeper(tmpRoot);
  try {
    const reg = path.join(tmpRoot, 'w5w-register.mjs');
    const url = pathToFileURL(path.join(dir, 'harness', 'daemon-watchers.mjs')).href;
    fs.writeFileSync(reg, `const m = await import(${J(url)});\nconst [root, pid, at] = process.argv.slice(2);\n`
      + 'const r = await m.registerWatch(root, { kind: "land", id: "t1", pid: Number(pid), deadlineAt: Number(at) + 600000 }, { deps: { daemon: () => null } });\n'
      + 'process.stderr.write(JSON.stringify(r));\n');
    const t0 = Date.now();
    const r = spawnSync(process.execPath, [reg, root, String(hung.pid), String(t0)], { encoding: 'utf8', windowsHide: true, timeout: 20000 });
    const recs = dw.listWatches(root);
    const events = [];
    const deps = { emit: (e) => events.push(e) };
    const before = await dw.tickWatches(root, { now: t0 + 5 * MIN, deps });
    const aliveBefore = hung.exitCode === null && hung.signalCode === null;
    const after = await dw.tickWatches(root, { now: t0 + 11 * MIN, deps });
    const gone = await ended(hung);
    report('W5-5: a run registered by a process that then exited is ended by tickWatches past its deadline, with one event; the record goes',
      r.status === 0 && recs.length === 1 && gone && after.ended.length === 1 && events.length === 1 && events[0].type === 'daemon.watch.ended' && !dw.listWatches(root).length,
      J({ status: r.status, err: String(r.stderr).slice(-300), recs: recs.length, after, events: events.length }));
    report('W5-5: before the deadline tickWatches does nothing (the run keeps running, no event)',
      before.ended.length === 0 && aliveBefore && before.looked === 1, J(before));
    report('W5-5: with no daemon running the record notes that no daemon owns the watch', recs[0]?.daemon === null && /no daemon/.test(recs[0]?.note || ''), J(recs[0]));
    const offRoot = scratch(tmpRoot, 'off', { daemon: { watchers: false } });
    const off = await dw.registerWatch(offRoot, { kind: 'land', id: 'x', pid: process.pid, deadlineAt: t0 + MIN }, { deps: { daemon: () => null } });
    report('W5-5: with daemon.watchers false the registry stays empty', off.ok === false && !fs.existsSync(dw.WATCH_DIR(offRoot)), J(off));
  } finally { stop(hung); }
}

async function reclaim({ dw, tmpRoot, report }) {
  const root = scratch(tmpRoot, 'reclaim');
  const orphan = sleeper(tmpRoot);
  const other = sleeper(tmpRoot);
  try {
    const dead = spawnSync(process.execPath, ['-e', 'process.stdout.write(String(process.pid))'], { encoding: 'utf8', windowsHide: true }).stdout.trim();
    const locks = path.join(root, '.studio', 'locks');
    fs.writeFileSync(path.join(locks, 'dead.lock'), J({ pid: Number(dead), at: Date.now() }));
    fs.writeFileSync(path.join(locks, 'live.lock'), J({ pid: process.pid, at: Date.now() }));
    fs.writeFileSync(path.join(locks, 'claim.lock'), J({ key: 'task:x', owner: 'someone' }));
    fs.mkdirSync(path.join(root, '.studio', 'train'), { recursive: true });
    fs.writeFileSync(path.join(root, '.studio', 'train', 'eng-pids-gone1.jsonl'), `${J({ pid: orphan.pid, start: orphan.at, group: null })}\n`);
    // A check ahead of the next batch outlives the train that started it: while one is live its runs are no orphans.
    const kept = await dw.reclaimBeforeBoarding(root, { engine: 'eng', deps: { emit: () => {}, heavyRecords: null, aheadLive: () => true } });
    await new Promise((res) => setTimeout(res, 150));
    report('W5-reclaim: while a check ahead is live, the runs recorded for the train that started it are not ended',
      kept.ended.length === 0 && orphan.exitCode === null && orphan.signalCode === null, J(kept));
    fs.writeFileSync(path.join(locks, 'dead.lock'), J({ pid: Number(dead), at: Date.now() }));
    const events = [];
    const r = await dw.reclaimBeforeBoarding(root, { engine: 'eng', deps: { emit: (e) => events.push(e), heavyRecords: null } });
    const left = fs.readdirSync(locks).sort();
    report('W5-reclaim: a lock file with a dead pid is removed; one with a live pid, and a claim with no pid, stay; one event for the lock',
      J(left) === J(['claim.lock', 'live.lock']) && events.filter((e) => e.type === 'daemon.reclaim.lock').length === 1, J({ left, r }));
    const gone = await ended(orphan);
    await new Promise((res) => setTimeout(res, 200));
    report('W5-reclaim: a recorded harness-started process whose train is gone is ended (one event); an unrecorded process is never touched',
      gone && other.exitCode === null && other.signalCode === null && r.ended.length === 1 && events.filter((e) => e.type === 'daemon.reclaim.process').length === 1, J({ r, other: other.exitCode }));
    const offRoot = scratch(tmpRoot, 'reclaim-off', { daemon: { reclaim: false } });
    fs.writeFileSync(path.join(offRoot, '.studio', 'locks', 'dead.lock'), J({ pid: Number(dead) }));
    const off = await dw.reclaimBeforeBoarding(offRoot, { deps: { emit: () => {}, heavyRecords: null } });
    report('W5-reclaim: daemon.reclaim false removes nothing', Boolean(off.skipped) && fs.existsSync(path.join(offRoot, '.studio', 'locks', 'dead.lock')), J(off));
  } finally { stop(orphan); stop(other); }
}

async function dispatcher({ dir, tmpRoot, report }) {
  const dwm = await import(pathToFileURL(path.join(dir, 'harness', 'dispatcher-watch.mjs')).href);
  const hb = await import(pathToFileURL(path.join(dir, 'harness', 'heartbeat.mjs')).href);
  const P = 30 * MIN; const now = Date.now();
  const st = (k, more = {}) => dwm.dispatcherState({ lastBeatAt: now - k * P, cronPeriodMs: P, now, ...more });
  const got = { half: st(0.5), halfRun: st(0.5, { pid: 7, pidAlive: true }), late: st(1.5), off: st(2.5), dead: st(0.1, { pid: 7, pidAlive: false }) };
  report('W5-dispatcher: beat ages 0.5x, 1.5x, 2.5x the period give quiet (ok with a live run), late, offline; a dead pid with a run in progress is offline at once',
    got.half === 'quiet' && got.halfRun === 'ok' && got.late === 'late' && got.off === 'offline' && got.dead === 'offline', J(got));
  const root = scratch(tmpRoot, 'disp', { watch: { heartbeats: [{ name: 'dispatch', staleMin: 20, wake: { run: 'x', everyMin: 30 } }] } });
  const pass = (minAgo) => {
    fs.rmSync(path.join(root, '.studio', 'heartbeat'), { recursive: true, force: true });
    const emitted = [];
    const ev = [{ id: 'e', ts: new Date(now - minAgo * MIN).toISOString(), type: 'task.start', agent: 'dispatch', msg: '', meta: {} }];
    hb.heartbeatPass({ now, root, deps: { events: ev, emit: (e) => emitted.push(e), notice: () => {}, wake: { spawn: () => ({ pid: 0, unref() {} }) } } });
    return emitted.filter((e) => e.type === 'studio.heartbeat.stale').length;
  };
  const alerts = { late: pass(45), off: pass(75) };
  report('W5-dispatcher: in the heartbeat pass a dispatcher 45 min silent on a 30 min schedule raises no alert; 75 min raises one', alerts.late === 0 && alerts.off === 1, J(alerts));
  fs.writeFileSync(path.join(root, 'studio', 'game.json'), J({ dispatcher: { watchdog: false }, watch: { heartbeats: [{ name: 'dispatch', staleMin: 20, wake: { run: 'x', everyMin: 30 } }] } }));
  report('W5-dispatcher: dispatcher.watchdog false keeps the old staleMin rule (45 min silent: one alert)', pass(45) === 1, '');
}

export async function selftest({ dir, report, tmpRoot }) {
  let dw = null;
  try { dw = await import(pathToFileURL(path.join(dir, 'harness', 'daemon-watchers.mjs')).href); } catch (e) { report('W5-5: harness/daemon-watchers.mjs loads', false, e.message); }
  if (dw) {
    await deadShell({ dw, dir, tmpRoot, report });
    await reclaim({ dw, tmpRoot, report });
  }
  try { await dispatcher({ dir, tmpRoot, report }); } catch (e) { report('W5-dispatcher: harness/dispatcher-watch.mjs loads and runs', false, e.message); }
}
