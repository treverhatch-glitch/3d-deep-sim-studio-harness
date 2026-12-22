#!/usr/bin/env node
/**
 * harness/self-watchdog.mjs — the watch over the supervisor itself, the one process harness/watchdog.mjs cannot look
 * after (it runs inside it). `npm run studio:boot` starts it, and it starts the supervisor as its own child:
 *   node harness/self-watchdog.mjs run [supervisor options]   |   status
 * Each look reads supervisor.json. The child ended without saying so: started again. The child is there but its loop
 * has been silent for autonomy.selfWatch.silentMin: its last words are kept in .studio/self-watch/, it is ended by the
 * pid and start time on record, and started again. More than maxRestarts in windowMin: one question to a person, and it
 * stops. A supervisor it did not start is only watched, never ended. A stop somebody asked for ends the watch.
 * Agent sessions and trains are processes of their own and are never touched. State: .studio/self-watch.json.
 */
import fs from 'node:fs';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { emitEvent, boardRoot } from './event.mjs';
import { readJson, writeJson } from './fsafe.mjs';
import { agoText, mtimeMs, readTextOrNull, waitSync } from './helpers.mjs';
import { liveAs, pidAlive, selfIdentity, spawnedIdentity } from './proc-identity.mjs';
import { queueNotice } from './comm-notice.mjs';
import { askOwner, decide } from './decision-policy.mjs';
import { finishRecovery, noteWake } from './boot-recovery.mjs';
import { autonomyOf } from './config-schemas/autonomy.mjs';

const MIN = 60000;
const BY = 'self-watchdog';
const HANDOVER_MIN = 15; // a supervisor changing to new harness code hands over in at most this long
const TAIL = 64 * 1024;
const studio = (root, ...p) => path.join(root, '.studio', ...p);
const watchStateFile = (root) => studio(root, 'self-watch.json');
const watchConf = (root) => autonomyOf(readJson(path.join(root, 'studio', 'game.json'), {})).selfWatch;

/**
 * Does the process on record still run? On Linux one that ended keeps its number until its parent collects it (for good,
 * in a container whose first process never does): pidAlive counts that as alive, this does not.
 */
function runs(pid, identity) {
  if (!pidAlive(pid, identity)) return false;
  const stat = process.platform === 'linux' ? readTextOrNull(`/proc/${pid}/stat`) : null;
  return !stat || !/^ [ZX]/.test(stat.slice(stat.lastIndexOf(')') + 1));
}
const iso = (ms) => new Date(ms).toISOString();

/** Did this supervisor end because it was asked to (its own record says so)? A record boot.mjs closed for a dead one does not. */
const endedWell = (s, child) => s?.status === 'stopped' && !/^its process is gone/.test(s.stopReason || '')
  && (!child || Number(s.pid) === Number(child.pid) || Date.parse(s.lastLoop || '') >= child.at);

/**
 * What one look asks for, from facts alone. f: { now, lastLook, status (supervisor.json), statusAlive, stopAsked, child
 * ({ pid, at }), childAlive, restarts ([ms]), cf (watchConf), quietFrom (silence counts from here at the earliest) }.
 * Returns { act: ok | wait | end | restart | give-up | ask, why, end (the child must be ended first), slept (ms) }.
 */
function lookOnce(f) {
  const { now, status: s, child, cf } = f;
  const gap = f.lastLook ? now - f.lastLook : 0;
  const slept = gap > Math.max(5 * MIN, 5 * cf.everySec * 1000) ? gap : 0;
  if (slept) return { act: 'wait', why: `nothing ran here for ${agoText(slept)}: the PC slept`, slept };
  if (f.stopAsked || endedWell(s, child)) return { act: 'end', why: s?.stopReason || 'a stop was asked for' };
  const mine = Boolean(child) && (Number(s?.pid) === Number(child.pid) || !f.statusAlive);
  const heard = Math.max(Date.parse(s?.lastLoop || '') || 0, child?.at || 0, f.quietFrom || 0);
  const silent = now - heard;
  if (s?.status === 'restarting' && silent < HANDOVER_MIN * MIN) return { act: 'wait', why: 'the supervisor is changing to new code' };
  const alive = mine ? f.childAlive : f.statusAlive;
  const tired = f.restarts.filter((t) => now - t < cf.windowMin * MIN).length >= cf.maxRestarts;
  if (alive && silent < cf.silentMin * MIN) return { act: 'ok', why: `heard ${agoText(silent)} ago` };
  const what = alive ? `its loop has said nothing for ${agoText(silent)}` : 'it ended without being asked to';
  if (alive && !mine) return { act: 'ask', why: `${what}, and it was not started from here, so it is left running` };
  if (tired) return { act: 'give-up', why: `${what}, after ${cf.maxRestarts} new starts in ${cf.windowMin} min` };
  return { act: 'restart', why: what, end: Boolean(alive) };
}

/** What the supervisor last said, kept beside the record before it is ended: the file, or why there is none. */
function keepLastWords(root, { now, why, status }) {
  const file = studio(root, 'self-watch', `silent-${iso(now).replace(/[:.]/g, '-')}.json`);
  let log = '';
  try {
    const f = studio(root, 'logs', 'supervisor.log');
    const from = Math.max(0, fs.statSync(f).size - TAIL);
    log = fs.readFileSync(f).subarray(from).toString('utf8');
  } catch (e) { log = `no log: ${e.message}`; }
  try { writeJson(file, { at: iso(now), why, status, log }); return file; } catch (e) { return `not kept (${e.message})`; }
}

/**
 * End the child on record: that one process, only when the OS confirms the number still is it (its start time). A number
 * that is another program's now means the child is gone; one nobody can tell is left alone and said. Waits up to waitMs.
 * { ok (the child is gone), why }.
 */
export async function endChild(child, { alive = liveAs, kill = process.kill.bind(process), waitMs = 15000, sleep = null } = {}) {
  const note = {};
  if (!child?.pid || !runs(child.pid, child.identity)) return { ok: true, why: 'it was gone already' };
  if (!alive(child.pid, child.identity)) return { ok: true, why: `it is gone; pid ${child.pid} is another program's now` };
  if (!alive(child.pid, child.identity, { strict: true, note })) {
    return { ok: false, why: `pid ${child.pid} is not confirmed to be it (${note.why || 'its start time could not be compared'})` };
  }
  try { kill(child.pid, 'SIGKILL'); } catch (e) {
    if (e.code !== 'ESRCH') return { ok: false, why: `pid ${child.pid}: ${e.message}` };
  }
  const nap = sleep || ((ms) => new Promise((r) => { setTimeout(r, ms); }));
  for (let left = waitMs; left > 0; left -= 100) {
    if (!runs(child.pid, child.identity)) return { ok: true, why: `pid ${child.pid} was ended` };
    await nap(100);
  }
  return { ok: false, why: `pid ${child.pid} is still there after ${waitMs / 1000} s` };
}

/** Start the supervisor as this process's child, its output in .studio/logs/supervisor.log. { pid, identity, at }. */
export function startSupervisor(root, args, { now = Date.now(), env = process.env, script = null } = {}) {
  const file = script || path.join(root, 'harness', 'supervisor.mjs');
  fs.mkdirSync(studio(root, 'logs'), { recursive: true });
  const fd = fs.openSync(studio(root, 'logs', 'supervisor.log'), 'a');
  try {
    const stdio = ['ignore', fd, fd];
    const c = spawn(process.execPath, [file, ...args], { cwd: root, detached: true, stdio, env, windowsHide: true });
    c.on('error', (e) => console.error(`[${BY}] the supervisor did not start: ${e.message}`));
    c.unref();
    return { pid: c.pid || null, identity: spawnedIdentity(c.pid, process.execPath), at: now };
  } finally { fs.closeSync(fd); }
}

/** A stop file newer than the child: the supervisor clears an older one when it starts. */
const stopAsked = (root, child) => mtimeMs(studio(root, 'supervisor-stop')) > (child?.at || 0);
const save = (root, st) => writeJson(watchStateFile(root), st);
const event = (deps, type, status, msg, meta = {}) => {
  (deps.emit || emitEvent)({ type, agent: BY, to: 'producer', status, msg: msg.slice(0, 600), meta });
};

/** Started too often, or not this watch's to end: one question to a person, once. */
async function handOver(root, st, why, { now, deps }) {
  if (st.asked) return { failed: null };
  const text = `The supervisor needs a person: ${why}. Its log: .studio/logs/supervisor.log. Start it again: npm run studio:boot`;
  const q = await askOwner({ cls: 'restart-own-process', text, why: 'The harness stops trying here.' }, { root, now, deps });
  event(deps, 'selfwatch.handed_over', 'fail', `${text} (${q.asked || q.failed})`, { why, ask: q.asked || null });
  st.asked = q.asked || true;
  return q;
}

/** End the silent child when there is one to end, then start another: the act of a decision. Changes st. */
async function startAgain(root, st, look, args, { now, deps }) {
  if (look.end) {
    const e = await (deps.end || endChild)(st.child);
    if (!e.ok) return { ok: false, why: e.why };
  }
  st.child = (deps.start || startSupervisor)(root, args, { now });
  st.restarts = [...st.restarts, now].slice(-20);
  if (!st.child?.pid) return { ok: false, why: 'the new supervisor has no pid' };
  const { pid } = st.child;
  event(deps, 'selfwatch.restarted', 'warn', `Started the supervisor again (pid ${pid}): ${look.why}`, { pid, why: look.why });
  return { ok: true };
}

/** A look that asks for a new start: the decision is written down first; what cannot be done goes to a person. */
async function restartStep(root, st, look, status, args, { now, deps }) {
  const kept = look.end ? ` (kept: ${path.basename(keepLastWords(root, { now, why: look.why, status }))})` : '';
  const r = await decide({ cls: 'restart-own-process', subject: 'supervisor', why: `started the supervisor again: ${look.why}`,
    evidence: `pid ${st.child?.pid || '?'}, last loop ${status?.lastLoop || 'unknown'}${kept}`,
    undo: { kind: 'policy', what: 'stop-supervisor' }, apply: () => startAgain(root, st, look, args, { now, deps }) }, { root, now, deps });
  if (r.done) return look;
  if (r.failed) await handOver(root, st, r.failed, { now, deps });
  return { act: 'give-up', why: r.failed || `the policy leaves a new start to a person (${r.asked})` };
}

/** One look and what follows from it. st is the state on file, changed and saved. Returns { act, why, over }. */
export async function watchTick(root, st, { args = ['--foreground'], now = Date.now(), deps = {}, cf = watchConf(root) } = {}) {
  const status = readJson(studio(root, 'supervisor.json'));
  const alive = deps.alive || runs;
  let look = lookOnce({ now, status, cf, lastLook: st.lastLook, child: st.child, restarts: st.restarts, quietFrom: st.quietFrom,
    stopAsked: stopAsked(root, st.child), childAlive: st.child ? alive(st.child.pid, st.child.identity) : null,
    statusAlive: Boolean(status?.pid) && status.status !== 'stopped' && alive(status.pid, status.identity) });
  st.lastLook = now;
  if (look.slept) { st.quietFrom = now; noteWake({ root, now, sleptMs: look.slept }); }
  if (look.act === 'ok') st.asked = null;
  if (look.act !== 'end') finishRecovery({ root, now, status, deps });
  if (look.act === 'ask' || look.act === 'give-up') await handOver(root, st, look.why, { now, deps });
  if (look.act === 'restart') look = await restartStep(root, st, look, status, args, { now, deps });
  save(root, st);
  return { act: look.act, why: look.why, over: ['end', 'give-up'].includes(look.act) };
}

/** The state to go on from: the restarts on file still count; another live watch keeps the studio. */
export function takeWatch(root, { now = Date.now(), alive = runs } = {}) {
  const was = readJson(watchStateFile(root), {}) || {};
  const w = was.watch;
  if (w?.pid && w.pid !== process.pid && !was.over && alive(w.pid, w.identity)) return { busy: w.pid };
  // After a hand-over a person has looked: the count starts again.
  const restarts = Array.isArray(was.restarts) && !was.over ? was.restarts : [];
  return { st: { watch: { pid: process.pid, identity: selfIdentity() }, at: iso(now), restarts, child: null } };
}

async function run(args) {
  const root = boardRoot();
  const t = takeWatch(root);
  if (t.busy) { console.error(`[${BY}] another watch runs (pid ${t.busy})`); return 1; }
  const { st } = t;
  st.child = startSupervisor(root, args);
  save(root, st);
  console.error(`[${BY}] started the supervisor (pid ${st.child.pid}) and watches it`);
  for (;;) {
    const cf = watchConf(root);
    await new Promise((r) => { setTimeout(r, cf.everySec * 1000); });
    let r;
    try { r = await watchTick(root, st, { args, cf }); } catch (e) { r = { act: 'error', why: e.message }; }
    if (r.act !== 'ok') console.error(`[${BY}] ${iso(Date.now())} ${r.act}: ${r.why}`);
    if (r.over) { st.over = r.why; save(root, st); return 0; }
  }
}

/**
 * The starter boot.mjs uses for the supervisor: `plain` as it is when autonomy.selfWatch.on is false, else this watch, which
 * starts it. Returns the supervisor's pid (the watch writes it within a moment), or the watch's own when it does not come.
 */
export const watchedStart = (plain, { waitMs = 10000 } = {}) => (root, script, args, log, env) => {
  if (!watchConf(root).on) return plain(root, script, args, log, env);
  const watch = plain(root, 'harness/self-watchdog.mjs', ['run', ...args], 'self-watchdog.log', env);
  let child = null;
  waitSync(() => {
    const s = readJson(watchStateFile(root));
    child = s?.watch?.pid === watch ? s.child?.pid : null;
    return Boolean(child);
  }, waitMs);
  return child || watch;
};

if (process.argv[1] && path.resolve(process.argv[1]) === path.resolve(fileURLToPath(import.meta.url))) {
  const [cmd, ...rest] = process.argv.slice(2);
  if (cmd === 'run') {
    run(rest).then((c) => process.exit(c)).catch((e) => { console.error(`[${BY}] ${e.stack || e}`); process.exit(1); });
  } else {
    const s = readJson(watchStateFile(boardRoot()));
    const on = s?.watch?.pid && !s.over && runs(s.watch.pid, s.watch.identity);
    const none = `No watch runs${s?.over ? ` (${s.over})` : ''}: npm run studio:boot starts one.`;
    console.log(on ? `Watching the supervisor (pid ${s.child?.pid}), ${s.restarts.length} new start(s) on record.` : none);
  }
}
