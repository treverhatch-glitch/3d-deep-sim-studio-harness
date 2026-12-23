/**
 * harness/job-queue.mjs — one-off heavy jobs that run inside the program, not in a session's background shell (a
 * session's low-memory reaper ends those). Kinds come only from studio/game.json `jobs.<kind>` = { cmd, needGb,
 * timeoutMin, engine?, after? } (`jobs: false` turns jobs off). The daemon's tick (jobsTick) starts one job at a time,
 * detached from every session, once no engine train runs, the machine:heavy lock is free and MEASURED free RAM and
 * commit headroom cover needGb plus the reserve; an unknown figure waits, its reason recorded. The started runner
 * (`node harness/job-queue.mjs run <id>`) takes the machine:heavy slot like a land run, then runs the command.
 * State: .studio/jobs/queue.json (written atomically under a lock), <id>.log, <id>.exit.json (the runner's exit code).
 * A live pid is still running; a dead pid with no exit record is failed and never started again; a job past its
 * timeout is stopped by its process id only.
 */
import fs from 'node:fs';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { isMain } from './is-main.mjs';
import { REPO_ROOT, emitEvent } from './event.mjs';
import { readJson, withFileLock, writeJson } from './fsafe.mjs';
import { quoteArg as q } from './helpers.mjs';
import { pidAlive, spawnedIdentity } from './proc-identity.mjs';
import { engineNames } from './engine-tracks.mjs';
import { heavyHolders, describeHolder, trainBusy, killHolderTree, acquireHeavy } from './heavy.mjs';
import { machineHeadroom, defaultProbe, HEADROOM, memoryCovers } from './machine-headroom.mjs';
import { signal as sendSignal } from './signals.mjs';

const KIND_RE = /^[a-z][a-z0-9-]{0,31}$/;
const RESERVED = new Set(['list', 'cancel', 'run', 'tick', 'help']);
const START_LOST_MS = 60000;
export const jobsDir = (root) => path.join(root, '.studio', 'jobs');
const queueFile = (root) => path.join(jobsDir(root), 'queue.json');
const exitFile = (root, id) => path.join(jobsDir(root), `${id}.exit.json`);
export const jobLog = (root, id) => path.join(jobsDir(root), `${id}.log`);
const SELF = fileURLToPath(import.meta.url);

/** The media kind's default command when it names no cmd: the harness's media sequence for its engine. */
const mediaCmd = (root, engine) => [process.execPath, path.join(root, 'harness', 'media-job.mjs'), '--engine', engine].map(q).join(' ');

/** One kind checked: { cfg } or { why }. */
function checkKind(root, name, k, game) {
  const at = `jobs.${name}`;
  if (!KIND_RE.test(name) || RESERVED.has(name)) return { why: `${at}: "${name}" is not a usable kind name` };
  if (!k || typeof k !== 'object' || Array.isArray(k)) return { why: `${at} is not an object like { "cmd", "needGb", "timeoutMin" }` };
  if (!(Number(k.needGb) > 0)) return { why: `${at}.needGb is missing: the GB of RAM the job needs (unknown is never "enough")` };
  if (!(Number(k.timeoutMin) > 0)) return { why: `${at}.timeoutMin is missing: the minutes after which the job is stopped` };
  const engine = typeof k.engine === 'string' && k.engine.trim() ? k.engine.trim() : null;
  if (engine && !game?.engines?.[engine]) return { why: `${at}.engine "${engine}" is not in studio/game.json engines` };
  let cmd = typeof k.cmd === 'string' && k.cmd.trim() ? k.cmd.trim() : null;
  if (!cmd && name === 'media' && engine && game?.engines?.[engine]?.media) cmd = mediaCmd(root, engine);
  if (!cmd) return { why: `${at}.cmd is missing (a media kind may leave it out when engines.<engine>.media is set)` };
  const after = (Array.isArray(k.after) ? k.after : k.after ? [k.after] : []).map(String);
  return { cfg: { kind: name, cmd, needGb: Number(k.needGb), timeoutMin: Number(k.timeoutMin), engine, after } };
}

/** studio/game.json jobs: { off: true } or { kinds: { <kind>: cfg }, bad: { <kind>: why } }. */
export function jobsConfig(root = REPO_ROOT) {
  const game = readJson(path.join(root, 'studio', 'game.json'), {}) || {};
  if (game.jobs === false) return { off: true, kinds: {}, bad: {} };
  const raw = game.jobs && typeof game.jobs === 'object' && !Array.isArray(game.jobs) ? game.jobs : {};
  const kinds = {}; const bad = {};
  for (const [name, k] of Object.entries(raw)) {
    const r = checkKind(root, name, k, game);
    if (r.cfg) kinds[name] = r.cfg; else bad[name] = r.why;
  }
  return { off: false, kinds, bad };
}

/** The queue: [job], oldest first. */
export const readQueue = (root) => { const j = readJson(queueFile(root), null); return Array.isArray(j?.jobs) ? j.jobs : []; };
/** Change the queue under its lock; fn(jobs) returns what the caller gets. */
function withQueue(root, fn) {
  return withFileLock('jobs-queue', () => {
    const jobs = readQueue(root);
    const out = fn(jobs);
    writeJson(queueFile(root), { jobs: jobs.slice(-200) });
    return out;
  }, { dir: path.join(root, '.studio', 'locks') });
}

const say = (root, id, line, now) => {
  try { fs.appendFileSync(jobLog(root, id), `[jobs ${new Date(now).toISOString()}] ${line}\n`); } catch (e) {
    process.stderr.write(`[jobs] ${id}: could not write its log (${e.message}): ${line}\n`);
  }
};
const live = (j) => j.state === 'running' || j.state === 'starting';
const gb = (x) => Math.round(x * 10) / 10;

/**
 * Why `job` cannot start now, or '' when it may. Order: another job runs, an `after` kind is ahead, an engine train
 * runs, the machine:heavy lock is held, then the measured headroom (missing figures wait).
 */
export function waitWhy(root, job, jobs, { env = process.env, now = Date.now(), probe = defaultProbe } = {}) {
  const running = jobs.find(live);
  if (running && running.id !== job.id) return `behind job ${running.id} (${running.kind}), which runs now`;
  const ahead = jobs.slice(0, jobs.findIndex((j) => j.id === job.id)).filter((j) => j.state === 'queued');
  const first = ahead.find((j) => job.after.includes(j.kind));
  if (first) return `after ${first.kind}: job ${first.id} is queued ahead of it`;
  for (const e of job.engine ? [job.engine] : engineNames(root)) {
    const t = trainBusy(root, e);
    if (t.running) return `the ${e} train ${t.t?.id || ''} runs (its land lock is held): jobs go after it`.replace('  ', ' ');
  }
  const h = heavyHolders(root, { env });
  if (h.length) return `the machine:heavy lock is held by ${describeHolder(h[0])}`;
  // memoryCovers: RAM always, commit headroom where it is a measure (Windows); a missing figure waits.
  const need = gb(job.needGb + HEADROOM.reserveGb);
  const m = memoryCovers({ headroom: machineHeadroom({ probe, env, now }), needGb: need });
  if (m.missing.length) return `MISSING TELEMETRY: ${m.missing.join(', ')} unknown: the job waits (unknown is never "enough")`;
  return m.ok ? '' : `${m.why} (need ${job.needGb} + reserve ${HEADROOM.reserveGb})`;
}

/**
 * `npm run job -- <kind> [--note ..]`: queue one job. { ok, job, behind, why } or { ok: false, why }. Signals
 * media_job_queued (any kind) with what it waits behind and why.
 */
export function enqueue({ root = REPO_ROOT, kind, note = '', by = null, now = Date.now(), env = process.env, deps = {} } = {}) {
  const c = jobsConfig(root);
  if (c.off) return { ok: false, why: 'jobs are off (studio/game.json jobs: false)' };
  if (c.bad[kind]) return { ok: false, why: `the kind "${kind}" is not usable: ${c.bad[kind]}` };
  const cfg = c.kinds[kind];
  const known = Object.keys(c.kinds).join(', ') || 'none';
  if (!cfg) return { ok: false, why: `"${kind}" is not a configured job kind (studio/game.json jobs: ${known})` };
  const r = withQueue(root, (jobs) => {
    const id = `job-${now.toString(36)}-${jobs.length.toString(36)}`;
    const job = { id, ...cfg, note: String(note || '').slice(0, 200), by, state: 'queued', queuedAt: new Date(now).toISOString(),
      log: path.relative(root, jobLog(root, id)).split(path.sep).join('/'), waits: {} };
    jobs.push(job);
    const behind = jobs.filter((j) => j.id !== id && (live(j) || j.state === 'queued')).map((j) => j.id);
    return { job, behind, why: waitWhy(root, job, jobs, { env, now, probe: deps.probe }) || 'starts at the next daemon tick' };
  });
  fs.mkdirSync(jobsDir(root), { recursive: true });
  say(root, r.job.id, `queued ${kind} (needs ${cfg.needGb} GB, stops after ${cfg.timeoutMin} min): ${r.why}`, now);
  sendSignal('media_job_queued', { job: r.job.id, kind, needGb: cfg.needGb, behind: r.behind, why: r.why },
    { emit: deps.emit, agent: by || 'jobs', msg: `job ${r.job.id} (${kind}) queued: ${r.why}`.slice(0, 300) });
  return { ok: true, ...r };
}

/** The default start: the runner, detached from this process and every session, its output in the job's log. */
function defaultStart(root, job, env) {
  fs.mkdirSync(jobsDir(root), { recursive: true });
  const fd = fs.openSync(jobLog(root, job.id), 'a');
  let child;
  try {
    child = spawn(process.execPath, [SELF, 'run', job.id, '--root', root], { cwd: root, env, detached: true,
      stdio: ['ignore', fd, fd], windowsHide: true });
  } finally { fs.closeSync(fd); }
  child.unref();
  return { pid: child.pid || null, identity: spawnedIdentity(child.pid, 'node') };
}

/** Stop a pid's tree by its process id (never by name). */
const defaultKill = (pid, identity) => killHolderTree({ pid, identity,
  tree: { root: pid, groups: process.platform === 'win32' ? [] : [pid] } });

const emit = (deps, type, job, msg, status = 'info') => {
  const meta = { job: job.id, kind: job.kind, state: job.state, code: job.code ?? null, pid: job.pid || null, needGb: job.needGb,
    startedAt: job.startedAt || null, endedAt: job.endedAt || null, peakWait: job.peakWait || null };
  const ev = { type, agent: 'jobs', status, msg: msg.slice(0, 400), meta };
  try { (deps.emit || emitEvent)(ev); } catch (e) { process.stderr.write(`[jobs] ${type} not recorded: ${e.message}\n`); }
};

/** Fold one running job forward: its exit record, its timeout, its dead pid. Returns 'ended' | 'requeued' | ''. */
function settle(root, j, { now, deps }) {
  const ex = readJson(exitFile(root, j.id), null);
  const end = (state, code, why) => Object.assign(j, { state, code, why, endedAt: new Date(now).toISOString() });
  if (ex?.requeue) {
    Object.assign(j, { state: 'queued', pid: null, identity: null, startedAt: null, requeued: (j.requeued || 0) + 1 });
    fs.rmSync(exitFile(root, j.id), { force: true });
    say(root, j.id, `back in the queue: ${ex.why || 'the runner could not take the machine:heavy slot'}`, now);
    return 'requeued';
  }
  if (ex) { end(ex.code === 0 ? 'done' : 'failed', ex.code ?? null, ex.why || ''); return 'ended'; }
  const alive = j.pid ? (deps.alive || pidAlive)(j.pid, j.identity) : false;
  if (alive && now - Date.parse(j.startedAt) > j.timeoutMin * 60000) {
    const k = (deps.kill || defaultKill)(j.pid, j.identity);
    end('failed', null, `ran over its ${j.timeoutMin} min limit: pid ${j.pid} was stopped`);
    if (k?.survivors?.length) j.why += `; still running: ${k.survivors.join(', ')}`;
    say(root, j.id, j.why, now);
    return 'ended';
  }
  if (alive) return '';
  if (j.state === 'starting' && !j.pid && now - Date.parse(j.startedAt) < START_LOST_MS) return '';
  const again = readJson(exitFile(root, j.id), null);
  if (again) { end(again.code === 0 ? 'done' : 'failed', again.code ?? null, again.why || ''); return 'ended'; }
  end('failed', null, j.pid ? `its process (pid ${j.pid}) ended with no exit record: failed, not started again`
    : 'it was lost while starting (no process id was recorded): failed, not started again');
  say(root, j.id, j.why, now);
  return 'ended';
}

/** Record why a queued job waits: the reason now, how many ticks each reason held, and the one that held longest. */
function noteWait(j, why, now) {
  const key = why.replace(/[\d.]+ GB/g, 'N GB').slice(0, 160);
  j.waits = { ...(j.waits || {}), [key]: ((j.waits || {})[key] || 0) + 1 };
  if (!j.wait || j.wait.why !== why) j.wait = { why, since: new Date(now).toISOString() };
  const [peak, ticks] = Object.entries(j.waits).sort((a, b) => b[1] - a[1])[0];
  j.peakWait = { why: peak, ticks };
}

/**
 * The daemon's tick: settle running jobs, then start the first queued job that may start. Never throws for one job.
 * { off?, ended: [ids], started: id | null, waiting: { id: why } }. deps: { probe, start, kill, alive, emit }.
 */
export function jobsTick({ root = REPO_ROOT, now = Date.now(), env = process.env, deps = {} } = {}) {
  if (jobsConfig(root).off) return { off: true, ended: [], started: null, waiting: {} };
  const ended = []; const waiting = {};
  const pick = withQueue(root, (jobs) => {
    for (const j of jobs.filter(live)) {
      const s = settle(root, j, { now, deps });
      if (s !== 'ended') continue;
      ended.push(j);
      const said = `job ${j.id} (${j.kind}) ${j.state}${j.why ? `: ${j.why}` : ` (exit ${j.code})`}`;
      emit(deps, 'jobs.ended', j, said, j.state === 'done' ? 'ok' : 'warn');
    }
    let chosen = null;
    for (const j of jobs.filter((x) => x.state === 'queued')) {
      const why = chosen ? `behind job ${chosen.id} (${chosen.kind}), which starts now`
        : waitWhy(root, j, jobs, { env, now, probe: deps.probe });
      if (!why && !chosen) {
        chosen = j;
        Object.assign(j, { state: 'starting', startedAt: new Date(now).toISOString(), wait: null });
        continue;
      }
      noteWait(j, why, now);
      waiting[j.id] = why;
    }
    return chosen ? { ...chosen } : null;
  });
  if (!pick) return { ended: ended.map((j) => j.id), started: null, waiting };
  let rec;
  try { rec = (deps.start || defaultStart)(root, pick, env); } catch (e) { rec = { error: e.message }; }
  const job = withQueue(root, (jobs) => {
    const j = jobs.find((x) => x.id === pick.id);
    const why = `it could not be started: ${rec.error || 'no process id'}`;
    if (rec.error || !rec.pid) Object.assign(j, { state: 'failed', code: null, why, endedAt: new Date(now).toISOString() });
    else Object.assign(j, { state: 'running', pid: rec.pid, identity: rec.identity || null });
    return { ...j };
  });
  say(root, job.id, job.state === 'running' ? `started detached as pid ${job.pid}: ${job.cmd}` : job.why, now);
  const up = job.state === 'running';
  const waited = job.peakWait ? `; it waited longest for: ${job.peakWait.why}` : '';
  const said = up ? `job ${job.id} (${job.kind}) started as pid ${job.pid}${waited}` : `job ${job.id} (${job.kind}) failed: ${job.why}`;
  emit(deps, up ? 'jobs.started' : 'jobs.ended', job, said, up ? 'ok' : 'warn');
  return { ended: ended.map((j) => j.id), started: job.state === 'running' ? job.id : null, waiting };
}

/** `npm run job -- cancel <id>`: a queued job is dropped; a running one is stopped by its process id. */
export function cancelJob({ root = REPO_ROOT, id, by = null, now = Date.now(), deps = {} } = {}) {
  const r = withQueue(root, (jobs) => {
    const j = jobs.find((x) => x.id === id);
    if (!j) return { ok: false, why: `no job ${id} (npm run job -- list)` };
    if (!live(j) && j.state !== 'queued') return { ok: false, why: `job ${id} already ended (${j.state})` };
    let k = null;
    if (j.pid && (deps.alive || pidAlive)(j.pid, j.identity)) k = (deps.kill || defaultKill)(j.pid, j.identity);
    const why = `cancelled${by ? ` by ${by}` : ''}${j.pid ? `; pid ${j.pid} stopped` : ''}`;
    Object.assign(j, { state: 'cancelled', why, endedAt: new Date(now).toISOString() });
    if (k?.survivors?.length) j.why += `; still running: ${k.survivors.join(', ')}`;
    return { ok: true, job: { ...j } };
  });
  if (r.ok) { say(root, id, r.job.why, now); emit(deps, 'jobs.ended', r.job, `job ${id} (${r.job.kind}) ${r.job.why}`, 'warn'); }
  return r;
}

/** The runner's exit record, written once (atomically). */
const writeExit = (root, id, rec) => writeJson(exitFile(root, id), { ...rec, at: new Date().toISOString() });

/** `node harness/job-queue.mjs run <id>`: take the machine:heavy slot (as a land run does), run the command, write its exit. */
export function runJob(root, id) {
  const job = readQueue(root).find((j) => j.id === id);
  if (!job) { process.stderr.write(`[jobs] no job ${id} in the queue\n`); return 2; }
  let lk;
  try {
    const log = (m) => process.stderr.write(`${m}\n`);
    lk = acquireHeavy(root, `job ${job.kind} ${id}`, { owner: `job:${id}`, ramGb: job.needGb, waitMin: 10, log });
  } catch (e) {
    const busy = e.code === 'HEAVY_BUSY';
    writeExit(root, id, busy ? { requeue: true, why: `machine:heavy stayed busy: ${e.message}` } : { code: 1, why: e.message });
    return busy ? 75 : 1;
  }
  const child = spawn(job.cmd, { cwd: root, shell: true, stdio: 'inherit', windowsHide: true });
  child.on('error', (e) => {
    writeExit(root, id, { code: 127, why: `the command could not start: ${e.message}` });
    lk.release();
    process.exit(127);
  });
  child.on('exit', (code, sig) => {
    writeExit(root, id, { code: code ?? null, ...(sig ? { why: `ended by signal ${sig}` } : {}) });
    lk.release();
    process.exit(code ?? 1);
  });
  return null;
}

if (isMain(import.meta.url) && process.argv[2] === 'run') {
  const i = process.argv.indexOf('--root');
  const code = runJob(i > 0 ? path.resolve(process.argv[i + 1]) : REPO_ROOT, process.argv[3]);
  if (code !== null) process.exit(code);
}
