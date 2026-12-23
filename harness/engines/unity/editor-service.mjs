#!/usr/bin/env node
/**
 * harness/engines/unity/editor-service.mjs — one harness-owned engine editor that stays open: warm for land runs, a service for agents.
 * Its checks use a stand-in editor (qa/fixtures/fake-editor.mjs). OFF by default; a failure falls back to cold.
 * WARM (engines.<x>.warm: true or "land"): the train keeps a "land" instance and only OFFERS it to the land script via
 * STUDIO_EDITOR_SERVICE=<folder> and STUDIO_EDITOR_SERVICE_CLI=<command line> (harness/unity-train.mjs); not healthy: unset.
 * SERVICE (engines.<x>.service.check: true): `npm run editor -- check` queues a compile (+ capture) of the caller's branch; the
 * supervisor's editorServicePass runs the oldest in the "check" instance's own checkout, writes errors and PNGs to
 * .studio/editor-service/out/<lane>/<head8>/, emits editor.check; never while that engine's train runs.
 * What a client needs (settings, requests, answers, the stop) is harness/engines/unity/editor-client.mjs.
 *   npm run editor -- start|status|stop|request <kind>|check|result|pass [--engine x] [--instance check|land] [--lane <agent>]
 * request exits 1 on ok:false, 3 when no healthy editor. STUDIO_EDITOR_SERVICE=off is the master switch; binary: STUDIO_UNITY.
 */
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { spawn, spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { isMain } from '../../is-main.mjs'; import { emitEvent } from '../../event.mjs';
import { mainRoot } from '../../worktree.mjs';
import { writeJson, readJson, withFileLock } from '../../fsafe.mjs';
import { spawnedIdentity } from '../../proc-identity.mjs';
import { unityBin } from './unity.mjs';
import { editorCommand as commandOf, editorMatch } from './run.mjs';
import { enginesOf, masterOff, serviceSettings, stateDir, queueFile, outDir, serviceFolder, lockOpts, readInstance,
  patchInstance, readHeartbeat, unityLockFile, healthy, recycleDue, editorAlive, killOwn, STOPPED, stopEditor, sendRequest,
  INSTANCES, safeName } from './editor-client.mjs';
import { runningUnityTrain, unityRepo } from '../../unity-repo.mjs';
import { safeRefName } from '../../unity-gate.mjs';
import { git, isOff, num, slash as fwd, stdoutOf as gitOut, sleep } from '../../helpers.mjs';
import { formatError, logErrors, normalizeErrors } from './editor-errors.mjs';
import { readyForCheckout } from './editor-checkout.mjs';
export { porterPlayAccess } from './porter-play.mjs';
const THIS_FILE = fileURLToPath(import.meta.url);
/** How to run the editor binary: [command, args before ours]. A .mjs/.js path is the stand-in editor, run with node. */
export const editorCommand = (bin = unityBin()) => commandOf(bin);

/**
 * Start the editor detached on `project` and wait for its first heartbeat. { ok, rec } or { ok: false, why, refused? }.
 * Refused when Unity's lock file shows another editor has the project open (a leftover of OUR dead editor is removed).
 */
export async function startEditor(engine = 'unity', { root = mainRoot(), instance = 'check', project, env = process.env, log = () => {} } = {}) {
  const s = serviceSettings(root, engine, env);
  if (s.off) return { ok: false, off: true, why: 'STUDIO_EDITOR_SERVICE=off' };
  if (!project || !fs.existsSync(project)) return { ok: false, why: `the project folder ${fwd(project) || '(none)'} does not exist` };
  project = path.resolve(project);
  const old = readInstance(root, engine, instance);
  if (editorAlive(old)) return { ok: true, already: true, rec: old };
  const lockF = unityLockFile(project);
  if (fs.existsSync(lockF)) {
    const ours = old && path.resolve(old.project || '') === project;
    if (!ours) return { ok: false, refused: true, why: `another editor has ${fwd(project)} open (Temp/UnityLockfile exists); Unity allows one editor per project. If none is open, delete that file.` };
    try { fs.rmSync(lockF, { force: true }); } catch { /* the editor reports it */ }
  }
  const folder = serviceFolder(project);
  // A request left from before (a hung one) must not be picked up by the new editor.
  for (const d of ['requests', 'responses']) { fs.rmSync(path.join(folder, d), { recursive: true, force: true }); fs.mkdirSync(path.join(folder, d), { recursive: true }); }
  fs.rmSync(path.join(folder, 'heartbeat.json'), { force: true });
  const logFile = path.join(stateDir(root), 'logs', `${safeName(engine)}-${instance}-${Date.now()}.log`);
  fs.mkdirSync(path.dirname(logFile), { recursive: true });
  const match = editorMatch(project, { bin: unityBin() });
  if (!match.ok) return { ok: false, refused: true, why: match.why };
  const [cmd, pre] = editorCommand();
  // -ignoreCompilerErrors: without it a batch editor quits on the script errors this service is there to report.
  const args = [...pre, '-batchmode', '-ignoreCompilerErrors', '-projectPath', project, '-studioService', folder, '-studioHeartbeatSec', String(s.heartbeatSec), '-logFile', logFile];
  const startedAt = Date.now();
  let child;
  try {
    child = spawn(cmd, args, { detached: true, stdio: 'ignore', windowsHide: true, cwd: project, env });
  } catch (e) { return { ok: false, why: `could not start the editor (${cmd}): ${e.message}` }; }
  let spawnError = null;
  child.on('error', (e) => { spawnError = e; });
  child.unref();
  if (!child.pid) { await sleep(50); return { ok: false, why: `could not start the editor (${cmd}): ${spawnError?.message || 'no process'}` }; }
  const rec = { instance, pid: child.pid, identity: spawnedIdentity(child.pid, cmd, startedAt), project, folder, logFile, startedAt, requests: 0, recycle: null, lastSentAt: null };
  patchInstance(root, engine, instance, { ...rec, recycle: null });
  log(`[editor-service] ${engine}/${instance}: started the editor (pid ${child.pid}) on ${fwd(project)}; waiting for its first heartbeat`);
  const end = startedAt + s.startTimeoutMin * 60000;
  while (Date.now() < end) {
    if (spawnError) break;
    const hb = readHeartbeat(folder);
    if (hb && hb.at >= startedAt - 1000) return { ok: true, rec: readInstance(root, engine, instance), hb };
    if (!editorAlive(rec)) { const l = logErrors(logFile, project); return { ok: false, rec, errors: l.errors,
      why: `the editor exited before its first heartbeat${l.said} (log: ${fwd(logFile)})` }; }
    await sleep(100);
  }
  killOwn(rec);
  return { ok: false, why: spawnError ? `could not start the editor (${cmd}): ${spawnError.message}` : `no heartbeat within ${s.startTimeoutMin} min (log: ${fwd(logFile)})`, rec };
}

/**
 * ensure(engine): a healthy editor for this instance, restarted ONCE when it is not healthy or is due a recycle.
 * A second failure (the restart) returns { ok: false, why } and leaves no editor of ours holding the project, so a
 * caller's cold path can open it.
 */
export async function ensure(engine = 'unity', { root = mainRoot(), instance = 'check', project = null, env = process.env, log = () => {} } = {}) {
  const s = serviceSettings(root, engine, env);
  if (s.off) return { ok: false, off: true, why: 'STUDIO_EDITOR_SERVICE=off' };
  const h = healthy(engine, { root, instance, env });
  const rec = h.rec;
  const proj = project ? path.resolve(project) : rec?.project || null;
  const moved = rec && proj && path.resolve(rec.project || '') !== proj;
  const due = recycleDue(rec, s);
  if (h.ok && !due && !moved) return { ok: true, rec, why: h.why };
  const reason = moved ? 'its project changed' : due ? `recycle: ${due}` : `not healthy: ${h.why}`;
  if (rec?.pid) await stopEditor(engine, { root, instance, env, log, why: reason });
  if (!proj) return { ok: false, why: 'no project folder to open' };
  const st = await startEditor(engine, { root, instance, project: proj, env, log });
  if (!st.ok) {
    const r = readInstance(root, engine, instance);
    if (r?.pid) { killOwn(r); patchInstance(root, engine, instance, STOPPED); }
    return { ok: false, refused: st.refused, why: `${reason}; the restart failed: ${st.why}` };
  }
  return { ok: true, rec: st.rec, restarted: Boolean(rec?.pid) || undefined, why: reason };
}

/** ensure, then send. */
export async function request(engine, kind, args = {}, opts = {}) {
  const e = await ensure(engine, opts);
  if (!e.ok) return { ok: false, kind, down: true, errors: [], why: e.why };
  return sendRequest(engine, kind, args, opts);
}

// ---- the warm editor for land runs -----------------------------------------------------------------------------

/** The land tree: the land script's gate worktree, else the track's folder, else engines.<x>.cwd (the first that exists). */
export function landTree(root, engine, cfg = {}) {
  for (const d of [cfg?.gateWorktree, cfg?.folder, cfg?.cwd]) {
    if (typeof d === 'string' && d.trim() && fs.existsSync(path.resolve(root, d))) return path.resolve(root, d);
  }
  return null;
}

/**
 * What the engine train adds to a land command's environment: { STUDIO_EDITOR_SERVICE, STUDIO_EDITOR_SERVICE_CLI } when
 * engines.<x>.warm is on and the "land" instance is (or is restarted) healthy on the land tree; else {} (the cold
 * path), with engine.warm.fallback saying why. warm off: {} and no event.
 */
export async function warmLandEnv({ root = mainRoot(), engine = 'unity', cfg = null, env = process.env, log = () => {}, emit = emitEvent } = {}) {
  const s = serviceSettings(root, engine, env);
  if (!s.warm) return {};
  const fallback = (why) => {
    log(`[editor-service] ${engine}: no warm editor for this land run (${why}); the land command starts its own`);
    try { emit({ type: 'engine.warm.fallback', agent: `${engine}-train`, status: 'warn', track: `engine:${engine}`, msg: `${engine} land run: no warm editor (${why}); cold path`.slice(0, 500), meta: { engine, why: String(why).slice(0, 300) } }); } catch { /* an event only */ }
    return {};
  };
  if (s.off) return fallback('STUDIO_EDITOR_SERVICE=off');
  const project = landTree(root, engine, cfg || s.cfg);
  if (!project) return fallback('no land tree (engines.<x>.gateWorktree or cwd)');
  const e = await ensure(engine, { root, instance: 'land', project, env, log });
  if (!e.ok) return fallback(e.why);
  return { STUDIO_EDITOR_SERVICE: e.rec.folder, STUDIO_EDITOR_SERVICE_CLI: `"${process.execPath}" "${THIS_FILE}" request --engine ${engine} --instance land` };
}

// ---- the agents' queue -------------------------------------------------------------------------------------------

export function readQueue(root = mainRoot()) {
  const q = readJson(queueFile(root));
  return Array.isArray(q?.requests) ? q.requests : [];
}
function withQueue(root, fn) {
  return withFileLock('editor-service-queue', () => {
    const q = readQueue(root);
    const out = fn(q);
    writeJson(queueFile(root), { requests: q });
    return out;
  }, lockOpts(root));
}

/** The engine whose queue a check goes to: --engine, else the only engine with service.check on, else unity. */
function defaultEngine(root, explicit) {
  if (explicit) return explicit;
  const on = Object.entries(enginesOf(root)).filter(([, c]) => c?.service?.check === true).map(([n]) => n);
  return on.length === 1 ? on[0] : 'unity';
}

/**
 * Queue a compile (+ capture) of a lane's branch. One waiting request per lane and engine: a newer one replaces it.
 * { ok, id, replaced } or { ok: false, why }.
 */
export function enqueueCheck(root = mainRoot(), { engine = 'unity', lane, branch, capture = null, by = null, env = process.env } = {}) {
  const s = serviceSettings(root, engine, env);
  if (s.off) return { ok: false, why: 'the editor service is off (STUDIO_EDITOR_SERVICE=off)' };
  if (!s.check) return { ok: false, why: `the editor service is off for ${engine} (studio/game.json engines.${engine}.service.check)` };
  if (!lane) return { ok: false, why: 'no lane: pass --lane <agent> (or run it from an agent session)' };
  if (!safeRefName(branch || '')) return { ok: false, why: `not a branch name: ${JSON.stringify(branch ?? null)} (pass --branch <b>)` };
  const repo = unityRepo(s.cfg, root, engine);
  let head = null;
  if (repo) {
    head = gitOut(git(repo, 'rev-parse', '--verify', '--quiet', `refs/heads/${branch}^{commit}`));
    if (!head) return { ok: false, why: `the ${engine} repo has no branch ${branch}` };
  }
  const entry = { id: `chk-${Date.now()}-${process.pid}-${crypto.randomBytes(3).toString('hex')}`, engine, lane: String(lane), branch, head, capture, by: by || lane, at: new Date().toISOString() };
  const replaced = withQueue(root, (q) => {
    let n = 0;
    for (let i = q.length - 1; i >= 0; i -= 1) if (q[i].engine === engine && q[i].lane === entry.lane && !q[i].startedAt) { q.splice(i, 1); n += 1; }
    q.push(entry);
    return n;
  });
  return { ok: true, id: entry.id, replaced, entry };
}

/** The service's own checkout for the "check" instance: engines.<x>.service.dir, else a git worktree under .studio/editor-service/. */
function checkTree(root, engine, s, repo, head) {
  if (s.dir) { const d = path.resolve(root, s.dir); return fs.existsSync(d) ? { dir: d } : { why: `engines.${engine}.service.dir ${fwd(s.dir)} does not exist` }; }
  const d = path.join(stateDir(root), `${safeName(engine)}-tree`);
  if (!fs.existsSync(path.join(d, '.git'))) {
    git(repo, 'worktree', 'prune');
    const r = git(repo, 'worktree', 'add', '--detach', d, head);
    if (r.status !== 0) return { why: `could not make the service's checkout: ${String(r.stderr || '').trim().split('\n')[0]}` };
  }
  return { dir: d };
}

const passing = new Set();
/** 2.86: a background pass of this process still runs (the supervisor restarts on new code only when none does). */
export const editorServiceBusy = () => passing.size > 0;

/**
 * One queue pass: the oldest waiting check request of each engine with service.check on. Skipped while that engine's
 * train runs. background: start the work and return at once (the supervisor never waits minutes for a compile).
 */
export function editorServicePass(opts = {}) {
  const root = opts.root || mainRoot();
  const env = opts.env || process.env;
  if (masterOff(env)) return opts.background ? { off: true } : Promise.resolve({ off: true });
  const engines = Object.entries(enginesOf(root)).filter(([, c]) => c?.service?.check === true).map(([n]) => n);
  if (!engines.length) return opts.background ? { off: true } : Promise.resolve({ off: true });
  if (passing.has(root)) return opts.background ? { busy: true } : Promise.resolve({ busy: true, why: 'a pass is running in this process' });
  passing.add(root);
  const work = (async () => {
    const results = [];
    try { for (const engine of engines) results.push(await passOne(root, engine, env, opts.log || (() => {}), opts.emit || emitEvent)); }
    finally { passing.delete(root); }
    return { engines: results };
  })();
  if (opts.background) { work.catch(() => {}); return { started: true }; }
  return work;
}

async function passOne(root, engine, env, log, emit) {
  const s = serviceSettings(root, engine, env);
  const waiting = readQueue(root).filter((e) => e.engine === engine && !e.startedAt);
  if (!waiting.length) return { engine, idle: true };
  const train = runningUnityTrain(root, engine);
  if (train) {
    const why = `the ${engine} train ${train.id || '?'} is running: the editor service waits so it does not fight the train for CPU and RAM`;
    log(`[editor-service] ${why}`);
    try { writeJson(path.join(stateDir(root), 'status.json'), { at: new Date().toISOString(), engine, skipped: why, waiting: waiting.length }); } catch { /* status only */ }
    return { engine, skipped: why };
  }
  const entry = waiting[0];
  withQueue(root, (q) => { const e = q.find((x) => x.id === entry.id); if (e) { e.startedAt = new Date().toISOString(); e.runner = process.pid; } });
  const t0 = Date.now();
  const repo = unityRepo(s.cfg, root, engine);
  const head = (repo && gitOut(git(repo, 'rev-parse', '--verify', '--quiet', `refs/heads/${entry.branch}^{commit}`))) || entry.head;
  const out = outDir(root, entry.lane, head);
  const result = { id: entry.id, engine, lane: entry.lane, branch: entry.branch, head, ok: false, errors: [], images: [], ms: 0, at: null };
  try {
    if (!repo || !head) throw new Error(!repo ? `the ${engine} repo was not found (engines.${engine}.gateWorktree or cwd)` : `branch ${entry.branch} not found`);
    const tree = checkTree(root, engine, s, repo, head);
    if (!tree.dir) throw new Error(tree.why);
    const sameHead = gitOut(git(tree.dir, 'rev-parse', 'HEAD')) === head && !gitOut(git(tree.dir, 'status', '--porcelain'));
    if (!sameHead) {
      await readyForCheckout(engine, { root, dir: tree.dir, env, log });
      const co = git(tree.dir, 'checkout', '-q', '-f', '--detach', head);
      if (co.status !== 0) throw new Error(`could not check out ${String(head).slice(0, 8)} in the service's checkout: ${String(co.stderr || '').trim().split('\n')[0]}`);
    }
    const opts = { root, instance: 'check', project: tree.dir, env, log };
    const c = await request(engine, 'compile', {}, opts);
    result.errors = c.errors || [];
    if (!c.ok && !result.errors.length) throw new Error(c.why || 'the compile request failed');
    if (c.ok && entry.capture?.scene) {
      fs.mkdirSync(out, { recursive: true });
      const png = path.join(out, `${safeName(path.basename(entry.capture.scene, path.extname(entry.capture.scene)))}.png`);
      const cap = await sendRequest(engine, 'capture', { scene: entry.capture.scene, camera: entry.capture.camera || '', width: 1280, height: 720, out: png }, opts);
      if (!cap.ok) result.why = `capture: ${cap.why || 'failed'}`;
      result.images = (cap.images?.length ? cap.images : fs.existsSync(png) ? [png] : []).map(fwd);
    }
    result.ok = c.ok && !result.errors.length && !result.why;
  } catch (e) { result.why = e.message; }
  result.ms = Date.now() - t0;
  result.at = new Date().toISOString();
  writeJson(path.join(out, 'result.json'), result);
  writeJson(path.join(stateDir(root), 'out', safeName(entry.lane), 'latest.json'), result);
  withQueue(root, (q) => { const i = q.findIndex((x) => x.id === entry.id); if (i >= 0) q.splice(i, 1); });
  try {
    emit({ type: 'editor.check', agent: 'editor-service', to: entry.lane, status: result.ok ? 'ok' : 'error', track: `engine:${engine}`, msg: `editor check of ${entry.lane} (${entry.branch} at ${String(head || '?').slice(0, 8)}): ${result.ok ? 'compiles' : result.errors.length ? `${result.errors.length} compiler error(s): ${formatError(result.errors[0])}` : result.why}${result.images.length ? `; ${result.images.length} image(s)` : ''}`.slice(0, 600), meta: { lane: entry.lane, head, errors: result.errors.length, images: result.images.length, ms: result.ms } });
  } catch { /* an event only */ }
  log(`[editor-service] ${engine}: checked ${entry.lane} (${entry.branch}): ${result.ok ? 'ok' : result.why || `${result.errors.length} error(s)`}`);
  return { engine, ran: entry.id, result };
}

/** The last result of a lane, as lines: a summary, `file(line): code message` per error, `image: <path>` per PNG. */
export function resultText(r) {
  if (!r) return 'No editor check result for this lane yet.';
  const lines = [`editor check ${r.ok ? 'OK' : 'ERROR'}: ${r.lane} ${r.branch} at ${String(r.head || '?').slice(0, 8)} (${Math.round((r.ms || 0) / 1000)} s)${r.why ? `: ${r.why}` : ''}`];
  for (const e of r.errors || []) lines.push(formatError(e));
  for (const i of r.images || []) lines.push(`image: ${fwd(i)}`);
  return lines.join('\n');
}
export const readResult = (root, lane) => readJson(path.join(stateDir(root), 'out', safeName(lane), 'latest.json'));

// ---- command line ---------------------------------------------------------------------------------------------------

function parseArgs(argv) {
  const o = { _: [] };
  for (let i = 0; i < argv.length; i += 1) {
    const a = argv[i];
    if (a.startsWith('--')) { const k = a.slice(2); const v = argv[i + 1]; if (v === undefined || v.startsWith('--')) o[k] = true; else { o[k] = v; i += 1; } }
    else o._.push(a);
  }
  return o;
}

async function main(argv = process.argv.slice(2)) {
  const o = parseArgs(argv);
  const cmd = o._[0] || 'status';
  const root = mainRoot();
  const engine = defaultEngine(root, typeof o.engine === 'string' ? o.engine : null);
  const instance = typeof o.instance === 'string' ? o.instance : 'check';
  const log = (m) => console.error(m);
  const print = (v) => console.log(JSON.stringify(v, null, 2));
  if (!INSTANCES.includes(instance)) { console.error(`[editor-service] --instance is one of ${INSTANCES.join(', ')}`); return 2; }
  if (cmd === 'start') {
    const s = serviceSettings(root, engine);
    const project = typeof o.project === 'string' ? path.resolve(o.project) : instance === 'land' ? landTree(root, engine, s.cfg) : s.dir ? path.resolve(root, s.dir) : null;
    if (!project) { console.error('[editor-service] which project? pass --project <dir> (or set engines.<x>.service.dir)'); return 2; }
    const r = await startEditor(engine, { root, instance, project, log });
    print({ ok: r.ok, already: r.already || undefined, refused: r.refused || undefined, why: r.why, pid: r.rec?.pid, folder: r.rec?.folder ? fwd(r.rec.folder) : undefined });
    return r.ok ? 0 : r.refused ? 3 : 1;
  }
  if (cmd === 'status') {
    const s = serviceSettings(root, engine);
    const rows = INSTANCES.map((i) => { const h = healthy(engine, { root, instance: i }); return { instance: i, healthy: h.ok, why: h.why, pid: h.rec?.pid || null, project: h.rec?.project ? fwd(h.rec.project) : null, requests: h.rec?.requests || 0, busy: h.hb?.busy || null }; });
    const st = { engine, off: s.off, check: s.check, warm: s.warm, instances: rows, queue: readQueue(root).filter((e) => e.engine === engine).length, last: readJson(path.join(stateDir(root), 'status.json')) };
    if (o.json) { print(st); return 0; }
    console.log(`Editor service (${engine}): ${s.off ? 'off (STUDIO_EDITOR_SERVICE=off)' : `queue ${s.check ? 'on' : 'off'}, warm land ${s.warm ? 'on' : 'off'}`}; ${st.queue} check request(s) waiting.`);
    for (const r of rows) console.log(`  ${r.instance}: ${r.healthy ? 'healthy' : 'not healthy'} (${r.why})${r.pid ? `, pid ${r.pid}, ${r.requests} request(s), ${r.project}` : ''}`);
    if (st.last?.skipped) console.log(`  last pass skipped: ${st.last.skipped}`);
    return 0;
  }
  if (cmd === 'stop') { print(await stopEditor(engine, { root, instance, log })); return 0; }
  if (cmd === 'request') {
    const kind = o._[1]; const args = {};
    if (kind === 'test') { args.mode = typeof o.mode === 'string' ? o.mode : 'EditMode'; if (typeof o.filter === 'string') args.filter = o.filter; if (typeof o.assemblies === 'string') args.assemblyNames = o.assemblies.split(';').filter(Boolean); args.resultsPath = path.resolve(typeof o.results === 'string' ? o.results : `TestResults-service-${Date.now()}.xml`); }
    if (kind === 'capture') { args.scene = o.scene || ''; args.camera = typeof o.camera === 'string' ? o.camera : ''; args.width = num(o.width, 1280); args.height = num(o.height, 720); args.out = path.resolve(typeof o.out === 'string' ? o.out : `capture-${Date.now()}.png`); }
    const h = healthy(engine, { root, instance });
    if (!h.ok) {
      if (h.rec?.pid) await stopEditor(engine, { root, instance, log, why: `not healthy: ${h.why}` });
      print({ ok: false, kind, down: true, why: `no healthy editor (${h.why}): fall back to the cold path` }); return 3;
    }
    const r = await sendRequest(engine, kind, args, { root, instance, log, timeoutMs: o['timeout-min'] ? num(o['timeout-min'], 30) * 60000 : null });
    print(r); return r.ok ? 0 : r.down || r.timedOut || r.died ? 3 : 1;
  }
  if (cmd === 'check') {
    const lane = typeof o.lane === 'string' ? o.lane : process.env.STUDIO_LOCK_OWNER || process.env.STUDIO_AGENT || '';
    let branch = typeof o.branch === 'string' ? o.branch : '';
    if (!branch) { const b = gitOut(git(process.cwd(), 'rev-parse', '--abbrev-ref', 'HEAD')); if (b && b !== 'HEAD') branch = b; }
    let capture = null;
    if (typeof o.capture === 'string') { const [scene, camera] = o.capture.split(':'); capture = { scene, camera: camera || null }; }
    const r = enqueueCheck(root, { engine, lane, branch, capture });
    if (!r.ok) { console.error(`[editor-service] not queued: ${r.why}`); return 1; }
    console.log(`[editor-service] queued ${r.id}: compile${capture ? ` + capture of ${capture.scene}` : ''} of ${branch} for ${lane}${r.replaced ? ` (replaced ${r.replaced} waiting request)` : ''}.`);
    if (!o.wait) { console.log('Read the result later: npm run editor -- result'); return 0; }
    const s = serviceSettings(root, engine);
    const end = Date.now() + num(o['timeout-min'], s.requestTimeoutMin * 2 + s.startTimeoutMin) * 60000;
    while (Date.now() < end) {
      const res = readResult(root, lane);
      if (res?.id === r.id) { console.log(resultText(res)); return res.ok ? 0 : 1; }
      await sleep(1000);
    }
    console.error('[editor-service] no result yet (the supervisor runs the queue): npm run editor -- result'); return 3;
  }
  if (cmd === 'result') {
    const lane = typeof o.lane === 'string' ? o.lane : process.env.STUDIO_LOCK_OWNER || process.env.STUDIO_AGENT || '';
    const res = readResult(root, lane); if (o.json) print(res); else console.log(resultText(res));
    return res ? (res.ok ? 0 : 1) : 3;
  }
  if (cmd === 'pass') { print(await editorServicePass({ root, log })); return 0; }
  console.error('usage: npm run editor -- start|status|stop|request <kind>|check|result|pass [--engine x] (docs/NATIVE-ENGINE.md)');
  return 2;
}
if (isMain(import.meta.url)) {
  main().then((c) => { process.exitCode = c; }, (e) => { console.error(`[editor-service] ${e?.stack || e}`); process.exitCode = 1; });
}
