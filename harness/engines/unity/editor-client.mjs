/**
 * harness/engines/unity/editor-client.mjs — talking to a warm editor that is already there (editor-service.mjs starts and serves them):
 * what the studio's settings say, the record and the heartbeat of an instance, one request and its answer, and a stop. It imports
 * no train and no gate, so the land and its validators can ask an editor without loading the studio.
 * Protocol: files in <project>/Temp/StudioService/ (never committed): requests/<id>.json, responses/<id>.json, heartbeat.json.
 */
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { mainRoot } from '../../worktree.mjs';
import { writeJson, readJson, withFileLock } from '../../fsafe.mjs';
import { pidAlive, liveAs } from '../../proc-identity.mjs';
import { isOff, num, sleep } from '../../helpers.mjs';
import { contractHonours } from '../../land-contract.mjs';
import { normalizeErrors } from './editor-errors.mjs';

export const KINDS = ['ping', 'refresh', 'compile', 'test', 'capture', 'validate-batch', 'quit'];
export const INSTANCES = ['check', 'land'];
/** The protocol's field names, as the C# side spells them too (qa/selftest-284s.mjs compares the two files). */
export const PROTOCOL_FIELDS = {
  request: ['id', 'kind', 'at', 'mode', 'filter', 'assemblyNames', 'resultsPath', 'scene', 'camera', 'width', 'height', 'out',
    'validators'],
  response: ['id', 'ok', 'kind', 'ms', 'errors', 'results', 'images', 'log', 'why'], error: ['file', 'line', 'code', 'message'],
  heartbeat: ['pid', 'at', 'busy', 'unityVersion', 'domainReloads'],
  args: ['-studioService', '-studioHeartbeatSec'],
};

export const safeName = (s) => String(s || 'x').replace(/[^A-Za-z0-9._-]/g, '_').slice(0, 80);
let seq = 0;

// ---- settings ----------------------------------------------------------------------------------------------

export const enginesOf = (root) => readJson(path.join(root, 'studio', 'game.json'))?.engines || {};

/** STUDIO_EDITOR_SERVICE=off: the master switch (every use off, whatever studio/game.json says). */
export const masterOff = (env = process.env) => isOff(env.STUDIO_EDITOR_SERVICE);

/**
 * engines.<engine>.service and .warm, with the defaults. warm: false | 'land' (true means 'land'). Not set: 'land' once the
 * engine's land script has said it honours STUDIO_EDITOR_SERVICE (land-contract.mjs: its "[land-contract] honours" line), so
 * the warm editor comes on by itself with the script that can use it, and never holds the project under one that cannot.
 * Times may be fractions (the self-test runs on a scale of seconds).
 */
export function serviceSettings(root = mainRoot(), engine = 'unity', env = process.env) {
  const cfg = enginesOf(root)[engine] || {};
  const s = cfg.service && typeof cfg.service === 'object' ? cfg.service : {};
  const heartbeatSec = Math.max(0.05, num(s.heartbeatSec, 5));
  return {
    engine,
    cfg,
    off: masterOff(env),
    check: s.check === true,
    warm: cfg.warm === true || cfg.warm === 'land'
      || (cfg.warm === undefined && contractHonours(root, engine, 'STUDIO_EDITOR_SERVICE')) ? 'land' : false,
    dir: typeof s.dir === 'string' && s.dir.trim() ? s.dir.trim() : null,
    heartbeatSec,
    // A heartbeat older than this, with no request in flight, is a hung editor. Twelve beats: an import or a domain reload
    // stops the editor's update loop for a while (tune heartbeatSec if it restarts too eagerly).
    staleSec: heartbeatSec * 12,
    requestTimeoutMin: Math.max(0.001, num(s.requestTimeoutMin, 30)),
    recycleAfter: Math.max(1, num(s.recycleAfter, 20)),
    recycleMin: Math.max(0.001, num(s.recycleMin, 240)),
    startTimeoutMin: Math.max(0.001, num(s.startTimeoutMin, 15)),
    graceSec: Math.max(0, num(s.graceSec, 30)),
  };
}

export const stateDir = (root) => path.join(root, '.studio', 'editor-service');
export const stateFile = (root, engine) => path.join(stateDir(root), `${safeName(engine)}.json`);
export const queueFile = (root) => path.join(stateDir(root), 'queue.json');
export const outDir = (root, lane, head) => path.join(stateDir(root), 'out', safeName(lane), String(head || 'unknown').slice(0, 8));
/** The service folder inside an editor's project (Temp/ is the editor's own scratch space: never committed). */
export const serviceFolder = (project) => path.join(project, 'Temp', 'StudioService');
export const lockOpts = (root) => ({ dir: path.join(root, '.studio', 'locks') });

export function readInstance(root, engine, instance) {
  return readJson(stateFile(root, engine))?.instances?.[instance] || null;
}
export function patchInstance(root, engine, instance, patch) {
  return withFileLock(`editor-service-${safeName(engine)}`, () => {
    const f = stateFile(root, engine);
    const st = readJson(f) || { engine, instances: {} };
    st.instances ||= {};
    if (patch === null) delete st.instances[instance];
    else st.instances[instance] = { ...(st.instances[instance] || {}), ...patch };
    writeJson(f, st);
    return st.instances[instance] || null;
  }, lockOpts(root));
}

/** The heartbeat, read leniently: { pid, at (ms), busy (id or null), unityVersion, domainReloads } or null. */
export function readHeartbeat(folder) {
  const hb = readJson(path.join(folder, 'heartbeat.json'));
  if (!hb || typeof hb !== 'object') return null;
  const at = typeof hb.at === 'number' ? hb.at : Date.parse(hb.at);
  return { ...hb, at: Number.isFinite(at) ? at : 0, busy: hb.busy ? String(hb.busy) : null };
}

/** Unity's own lock: Temp/UnityLockfile exists while an editor has the project open (and after one crashed). */
export const unityLockFile = (project) => path.join(project, 'Temp', 'UnityLockfile');

/**
 * healthy(engine): { ok, why, rec, hb }. Ok: the recorded editor is alive (pid and its start identity), its heartbeat
 * is fresh (under staleSec), and it is not busy with one request for longer than the request timeout.
 */
export function healthy(engine = 'unity', { root = mainRoot(), instance = 'check', env = process.env, now = Date.now() } = {}) {
  const s = serviceSettings(root, engine, env);
  const rec = readInstance(root, engine, instance);
  if (!rec?.pid) return { ok: false, why: 'no editor is running', rec, hb: null };
  if (!editorAlive(rec)) return { ok: false, why: `the editor (pid ${rec.pid}) is gone`, rec, hb: null, dead: true };
  const hb = readHeartbeat(rec.folder);
  if (!hb) return { ok: false, why: 'no heartbeat yet', rec, hb };
  const age = now - hb.at;
  if (hb.busy) {
    const req = readJson(path.join(rec.folder, 'requests', `${hb.busy}.json`));
    const since = Date.parse(req?.at || '') || rec.lastSentAt || hb.at;
    if (now - since > s.requestTimeoutMin * 60000) {
      return { ok: false, why: `busy with ${hb.busy} for ${Math.round((now - since) / 1000)} s (over requestTimeoutMin)`, rec, hb };
    }
    return { ok: true, why: `busy with ${hb.busy}`, rec, hb };
  }
  if (age > s.staleSec * 1000) return { ok: false, why: `heartbeat ${Math.round(age / 1000)} s old (over ${s.staleSec} s)`, rec, hb };
  return { ok: true, why: 'alive', rec, hb };
}

/** Why the instance should be restarted before its next request, or null (recycleAfter requests, recycleMin minutes, a timeout). */
export function recycleDue(rec, s, now = Date.now()) {
  if (!rec) return null;
  if (rec.recycle) return rec.recycle;
  if (Number(rec.requests || 0) >= s.recycleAfter) return `${rec.requests} request(s) served (recycleAfter ${s.recycleAfter})`;
  if (rec.startedAt && now - rec.startedAt >= s.recycleMin * 60000) {
    return `open ${Math.round((now - rec.startedAt) / 60000)} min (recycleMin ${s.recycleMin})`;
  }
  return null;
}

// ---- the editor process --------------------------------------------------------------------------------------

/**
 * Is the recorded editor alive? pidAlive (the pid and, on Linux, its /proc start), and on Linux not a zombie: an editor
 * whose starting process has exited is reparented, and one killed there can stay a zombie that still answers kill(pid, 0).
 */
export function editorAlive(rec) {
  if (!rec?.pid || !pidAlive(rec.pid, rec.identity)) return false;
  if (process.platform === 'linux') {
    try {
      const st = fs.readFileSync(`/proc/${rec.pid}/stat`, 'utf8');
      if (st.slice(st.lastIndexOf(')') + 2).startsWith('Z')) return false;
    } catch { /* unreadable: alive as far as known */ }
  }
  return true;
}

/**
 * Kill an editor this harness started (the recorded pid, only while it is still that process), with its tree.
 * 2.84: only a CONFIRMED identity is killed (liveAs strict: the OS's start of the pid matches the recorded one). A pid
 * whose start can't be read (on Windows a PowerShell that failed or timed out) is left alone: the old rule counted it
 * as ours and killed, with taskkill /T, whatever program had taken over the number.
 */
export function killOwn(rec) {
  // liveAs: the pid and its recorded start (one OS query on Windows and macOS, where pid numbers are reused).
  if (!rec?.pid || !editorAlive(rec) || !liveAs(rec.pid, rec.identity, { strict: true })) return false;
  if (process.platform === 'win32') spawnSync('taskkill', ['/PID', String(rec.pid), '/T', '/F'], { windowsHide: true });
  else {
    // Started detached, so it leads its own process group: the group is the editor and its workers.
    try { process.kill(-rec.pid, 'SIGKILL'); } catch { try { process.kill(rec.pid, 'SIGKILL'); } catch { /* gone */ } }
  }
  return true;
}

export async function waitGone(rec, ms) {
  const end = Date.now() + ms;
  while (Date.now() < end) { if (!editorAlive(rec)) return true; await sleep(100); }
  return !editorAlive(rec);
}

// A stopped instance keeps its project and folder (the next ensure() opens the same project again).
export const STOPPED = { pid: null, identity: null };

/**
 * A `quit` request, then (still alive after graceSec) a kill of the pid THIS harness started. Never another process.
 * Before anything is sent: recorded start differs or pid gone: another program, nothing sent or killed; start matches
 * (liveAs strict): ours, quit then kill; start unreadable (e.g. a failed PowerShell on Windows): the editor's own heartbeat
 * decides whether quit is sent. The kill still needs a confirmed start: an unconfirmed pid is reported, never killed.
 */
export async function stopEditor(engine = 'unity', opts = {}) {
  const { root = mainRoot(), instance = 'check', env = process.env, log = () => {}, why = 'stopped' } = opts;
  const s = serviceSettings(root, engine, env);
  const rec = readInstance(root, engine, instance);
  if (!rec?.pid) return { ok: true, running: false, why: 'no editor recorded' };
  const notOurs = () => {
    patchInstance(root, engine, instance, STOPPED);
    const gone = `pid ${rec.pid} is not the editor this harness started (gone or another program now): nothing killed`;
    return { ok: true, running: false, why: gone };
  };
  if (!editorAlive(rec) || !liveAs(rec.pid, rec.identity)) return notOurs();
  const note = {};
  const confirmed = liveAs(rec.pid, rec.identity, { strict: true, note });
  if (!confirmed) {
    const hb = readHeartbeat(rec.folder);
    const fresh = hb && Date.now() - hb.at <= s.staleSec * 1000;
    // The editor serving this folder is another pid: the record names a program that only has the number now.
    if (fresh && Number(hb.pid) !== Number(rec.pid)) return notOurs();
    if (!fresh || Number(hb.pid) !== Number(rec.pid)) {
      const unsure = `pid ${rec.pid} could not be confirmed as the editor this harness started (${note.why || 'start unreadable'}) `
        + 'and its heartbeat does not name it: nothing sent, nothing killed; the record is kept';
      return { ok: false, running: true, unconfirmed: true, pid: rec.pid, why: unsure };
    }
  }
  try { writeRequest(rec.folder, 'quit', {}); } catch { /* the kill below */ }
  let killed = false;
  if (!(await waitGone(rec, s.graceSec * 1000))) { killed = killOwn(rec); await waitGone(rec, 5000); }
  if (editorAlive(rec) && !killed) {
    const m = `editor pid ${rec.pid} did not quit within ${s.graceSec} s and was not killed: its start could not be confirmed `
        + `(${note.why || 'start unreadable'}); stop it by hand if it is the editor`;
    log(`[editor-service] ${engine}/${instance}: ${m}`);
    return { ok: false, running: true, killed: false, unconfirmed: true, pid: rec.pid, why: m };
  }
  patchInstance(root, engine, instance, STOPPED);
  log(`[editor-service] ${engine}/${instance}: editor pid ${rec.pid} ${killed ? 'killed after the grace period' : 'quit'} (${why})`);
  return { ok: true, running: true, killed, pid: rec.pid };
}

// ---- requests -------------------------------------------------------------------------------------------------

function writeRequest(folder, kind, args = {}) {
  const id = `${Date.now()}-${process.pid}-${(seq++).toString(36)}-${kind}`;
  const req = { ...args, id, kind, at: new Date().toISOString() };
  writeJson(path.join(folder, 'requests', `${id}.json`), req);
  return req;
}

/**
 * Send one request to a running instance and wait for its response (up to requestTimeoutMin, or timeoutMs).
 * A timed-out request recycles the editor at once (stopped now; the next ensure starts a fresh one).
 */
export async function sendRequest(engine = 'unity', kind = 'ping', args = {}, opts = {}) {
  const { root = mainRoot(), instance = 'check', env = process.env, timeoutMs = null, log = () => {} } = opts;
  if (!KINDS.includes(kind)) return { ok: false, kind, why: `unknown request kind ${kind} (${KINDS.join(', ')})` };
  const s = serviceSettings(root, engine, env);
  const rec = readInstance(root, engine, instance);
  if (!rec?.pid || !editorAlive(rec)) return { ok: false, kind, down: true, why: 'no editor is running for this instance' };
  const req = writeRequest(rec.folder, kind, args);
  patchInstance(root, engine, instance, { lastSentAt: Date.now() });
  const t0 = Date.now();
  const limit = timeoutMs ?? s.requestTimeoutMin * 60000;
  const respF = path.join(rec.folder, 'responses', `${req.id}.json`);
  while (Date.now() - t0 < limit) {
    const resp = fs.existsSync(respF) ? readJson(respF) : null;
    if (resp && resp.id === req.id) {
      try {
        fs.rmSync(respF, { force: true });
        fs.rmSync(path.join(rec.folder, 'requests', `${req.id}.json`), { force: true });
      } catch { /* left for the next start */ }
      const cur = readInstance(root, engine, instance);
      if (cur?.pid === rec.pid) patchInstance(root, engine, instance, { requests: Number(cur.requests || 0) + 1 });
      const images = (Array.isArray(resp.images) ? resp.images : []).filter(Boolean).map((p) => path.resolve(rec.project, p));
      const said = { results: resp.results || undefined, log: resp.log || undefined, why: resp.why || undefined };
      const ms = Number(resp.ms) || Date.now() - t0;
      const errors = normalizeErrors(resp.errors, rec.project);
      return { ...resp, ok: resp.ok === true, kind: resp.kind || kind, ms, errors, images, ...said };
    }
    if (kind === 'quit' && !editorAlive(rec)) {
      patchInstance(root, engine, instance, STOPPED);
      return { ok: true, kind, ms: Date.now() - t0, errors: [], why: 'the editor quit' };
    }
    if (!editorAlive(rec)) {
      patchInstance(root, engine, instance, { recycle: 'the editor ended during a request' });
      const why = `the editor (pid ${rec.pid}) ended during the ${kind} request`;
      return { ok: false, kind, died: true, ms: Date.now() - t0, errors: [], why };
    }
    await sleep(100);
  }
  patchInstance(root, engine, instance, { recycle: `a ${kind} request timed out` });
  log(`[editor-service] ${engine}/${instance}: the ${kind} request timed out after ${Math.round(limit / 1000)} s: recycling the editor`);
  await stopEditor(engine, { root, instance, env, log, why: `a ${kind} request timed out` });
  const why = `no answer within ${Math.round(limit / 1000)} s: the editor was recycled`;
  return { ok: false, kind, timedOut: true, ms: Date.now() - t0, errors: [], why };
}
