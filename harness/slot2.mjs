/**
 * harness/slot2.mjs — pipeline slot 2: the next batch's CPU-only work (the check ahead, harness/rules-ahead.mjs) beside
 * the land run, admitted and kept by the machine's commit headroom (machine-headroom.mjs canAdmitSlot2).
 *   slot2Begin  records the slot-2 child and starts its watcher (detached; one look every LOOK_MS)
 *   slot2Start  seeds the work copy's shared caches (worktree-cache.mjs), then asks for admission
 *   slot2Tick   one look: suspends the child's process tree below the floor (never kills it), resumes it after the
 *               headroom held for hysteresisMin, ends it after suspendMaxMin suspended (its work goes to the next train)
 * Suspension: POSIX SIGSTOP/SIGCONT to every pid of the tree; Windows runs pipeline.suspendCmd / resumeCmd ("{pid}"),
 * and with none configured ends the child instead (said once). Every refusal is a log line and a stats row (slot2).
 * studio/game.json `pipeline` (all optional): see PIPELINE_DEFAULTS; `pipeline.slot2: false` turns all of it off.
 *   node harness/slot2.mjs watch <root> <engine>   (the watcher; slot2Begin starts it)
 */
import fs from 'node:fs';
import path from 'node:path';
import { spawn, spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { isMain } from './is-main.mjs';
import { readJson, writeJson, appendLine } from './fsafe.mjs';
import { pidAlive, listProcesses } from './proc-identity.mjs';
import { machineHeadroom, canAdmitSlot2, heldFor, SLOT2 } from './machine-headroom.mjs';
import { heavyHolders, holderTree } from './heavy.mjs';
import { GPU_CLAIM, capGroup } from './heavy-budget.mjs';
import { seedWorktreeCache } from './worktree-cache.mjs';
import { spool } from './stats/spool.mjs';
import { percentile } from './stats/collect.mjs';

const SELF = fileURLToPath(import.meta.url);
const LOOK_MS = 15000;
const CMD_TIMEOUT_MS = 30000;
/** The stage whose logbook peaks size slot 2 (the train's own rules check runs the same work). */
export const SLOT2_STAGE = 'rules check';

export const PIPELINE_DEFAULTS = Object.freeze({
  slot2: true, ...SLOT2, resumeMarginGb: 2, suspendMaxMin: 20, suspendCmd: null, resumeCmd: null,
});

/** studio/game.json `pipeline` over the defaults; `given` (an object) replaces the file. slot2 false: off. */
export function pipelineCfg(root, given) {
  const raw = given !== undefined ? given : readJson(path.join(root, 'studio', 'game.json'))?.pipeline;
  const o = raw && typeof raw === 'object' ? raw : {};
  const out = { ...PIPELINE_DEFAULTS };
  for (const k of Object.keys(PIPELINE_DEFAULTS)) {
    if (k === 'slot2') out.slot2 = o.slot2 !== false && raw !== false;
    else if (k.endsWith('Cmd')) out[k] = Array.isArray(o[k]) && o[k].length ? o[k].map(String) : null;
    else if (Number.isFinite(Number(o[k])) && o[k] !== null && o[k] !== '') out[k] = Number(o[k]);
  }
  return out;
}

const stateFile = (root, engine) => path.join(root, '.studio', 'engine', `${engine}-slot2.json`);
const logFile = (root, engine) => path.join(root, '.studio', 'engine', `${engine}-slot2.log`);
export const slot2State = (root, engine) => readJson(stateFile(root, engine));
const save = (root, engine, st) => writeJson(stateFile(root, engine), st);
const fileLog = (root, engine) => (m) => {
  try { appendLine(logFile(root, engine), `${new Date().toISOString()} ${m}\n`); } catch { /* a log line */ }
};

/** One action said: one log line and one stats row (table slot2). */
function record(root, engine, log, action, why, figures = {}, now = Date.now()) {
  try { log(`slot 2 ${action}: ${why}`); } catch { /* a log line */ }
  spool(root, 'slot2', { engine, action, why: String(why).slice(0, 300), commit_free_gb: figures.commitFreeGb ?? null,
    vram_free_gb: figures.vramFreeGb ?? null, p95_peak_gb: figures.peakGb ?? null }, { now });
}

/**
 * The p95 of the commit rise during past runs of `stage` (train_stages windows over the per-minute resources samples),
 * or null when the logbook has no run with two samples. Never estimated.
 */
export function stagePeakGb(store, { stage = SLOT2_STAGE, engine = null } = {}) {
  const runs = store.rows('train_stages').filter((r) => r.stage === stage && (!engine || !r.engine || r.engine === engine));
  const samples = store.rows('resources').filter((r) => r.commit_used_gb !== null && r.commit_used_gb !== undefined)
    .map((r) => ({ t: Date.parse(r.ts), gb: Number(r.commit_used_gb) }))
    .filter((s) => Number.isFinite(s.t) && Number.isFinite(s.gb)).sort((a, b) => a.t - b.t);
  const rises = [];
  for (const r of runs) {
    const end = Date.parse(r.ts); const start = end - Number(r.seconds) * 1000;
    if (!Number.isFinite(start) || !(Number(r.seconds) > 0)) continue;
    const before = samples.filter((s) => s.t <= start).pop();
    const inside = samples.filter((s) => s.t > start && s.t <= end);
    const base = before || inside[0];
    if (!base || !inside.length || (inside.length < 2 && !before)) continue;
    rises.push(Math.max(0, Math.max(...inside.map((s) => s.gb)) - base.gb));
  }
  const p = percentile(rises, 0.95);
  return p === null ? null : Math.round(p * 10) / 10;
}

async function logbookPeak(root, engine, stage) {
  let store = null;
  try {
    store = await (await import('./stats/store.mjs')).openStats(root);
    return stagePeakGb(store, { stage, engine });
  } catch { return null; } finally { try { store?.close(); } catch { /* closed */ } }
}

/** Links the shared engine caches into a work copy (worktree-cache.mjs); a failure is a log line. */
function seed(root, worktree, log) {
  try { seedWorktreeCache({ root, worktree, log }); } catch (e) {
    try { log(`slot 2: the work copy's caches were not seeded (${e.message})`); } catch { /* a log line */ }
  }
}

/** The GPU lock (machine:gpu) is held by a live heavy holder. */
export const gpuHeld = (root) => heavyHolders(root).some((h) => capGroup(h.claim?.kind) === GPU_CLAIM);

/**
 * Admission now, through canAdmitSlot2, with the state kept in the slot-2 state file. deps: headroom (figures) or probe,
 * peak (GB or null: skips the logbook), gpuLocked, log. A refusal is recorded (log line + stats row).
 */
export async function slot2Admit({ root, engine, cfg, gpu = false, stage = SLOT2_STAGE, now = Date.now(), deps = {} }) {
  const c = pipelineCfg(root, cfg);
  const log = deps.log || fileLog(root, engine);
  const headroom = deps.headroom || machineHeadroom({ probe: deps.probe, now });
  const peak = deps.peak !== undefined ? deps.peak : await logbookPeak(root, engine, stage);
  const gpuLocked = gpu ? (deps.gpuLocked ?? gpuHeld(root)) : false;
  const st = slot2State(root, engine) || {};
  const r = canAdmitSlot2({ headroom, p95PeakGb: peak, gpu, gpuLocked, state: st.admit, now, floors: c });
  save(root, engine, { ...st, admit: r.state });
  if (!r.admit) record(root, engine, log, gpu ? 'refused (gpu editor)' : 'refused', r.why, r.figures, now);
  return r;
}

/**
 * Before slot 2's work copy is warmed: seed its shared caches (when it exists), then ask for admission.
 * { started, why, peakSource }; with pipeline.slot2 false: never started, nothing else done.
 */
export async function slot2Start({ root, engine, batch = [], worktree = null, log, cfg, gpu = false, now = Date.now(), deps = {} }) {
  const c = pipelineCfg(root, cfg);
  if (!c.slot2) return { started: false, why: 'pipeline.slot2 is false: slot 2 is off', off: true };
  const say = log || fileLog(root, engine);
  if (worktree && fs.existsSync(worktree)) {
    seed(root, worktree, say);
  }
  const r = await slot2Admit({ root, engine, cfg, gpu, now, deps: { log: say, ...deps } });
  if (r.admit) say(`slot 2 admitted${batch.length ? ` for ${batch.join(', ')}` : ''}: ${r.why}`);
  return { started: r.admit, why: r.why, peakSource: r.figures.peakSource, unmeasured: r.figures.commitFreeGb === null };
}

/** The pids of the child's process tree (its process group too), the child first. */
function treePids(pid, deps) {
  let procs = [];
  try { procs = (deps.listProcs || listProcesses)(); } catch { procs = []; }
  const t = holderTree({ pid, tree: { root: pid, groups: [pid] } }, procs);
  return [pid, ...t.members.filter((p) => p !== pid)];
}

/** Run a configured command with "{pid}" replaced; true when it exited 0. */
function runCmd(cmd, pid) {
  const a = cmd.map((x) => x.split('{pid}').join(String(pid)));
  const r = spawnSync(a[0], a.slice(1), { windowsHide: true, stdio: 'ignore', timeout: CMD_TIMEOUT_MS });
  return r.status === 0;
}

/** Suspend (stop true) or resume the tree. { ok, how }; how 'none' on Windows with no command configured. */
export function treeSignal({ pid, stop, cfg, deps = {} }) {
  const platform = deps.platform || process.platform;
  const cmd = stop ? cfg.suspendCmd : cfg.resumeCmd;
  if (platform === 'win32') return cmd ? { ok: runCmd(cmd, pid), how: 'command' } : { ok: false, how: 'none' };
  const kill = deps.signal || ((p, s) => process.kill(p, s));
  let n = 0;
  for (const p of treePids(pid, deps)) { try { kill(p, stop ? 'SIGSTOP' : 'SIGCONT'); n++; } catch { /* gone */ } }
  return { ok: n > 0, how: 'signal' };
}

/** Records the slot-2 child and starts its watcher; null with pipeline.slot2 false. Never throws into the caller. */
export function slot2Begin({ root, engine, pid, train = null, tasks = [], worktreePrefix = null, env = process.env }) {
  try {
    if (!pipelineCfg(root).slot2 || !pid) return null;
    save(root, engine, { pid, train, tasks, worktreePrefix, at: Date.now() });
    const w = spawn(process.execPath, [SELF, 'watch', root, engine],
      { cwd: root, env, detached: true, stdio: 'ignore', windowsHide: true });
    w.on('error', () => {}); w.unref();
    return w.pid;
  } catch { return null; }
}

/** The work copy the child made under .studio/tmp (name starts with worktreePrefix), once it exists. */
function workCopyOf(root, st) {
  if (!st.worktreePrefix) return null;
  const tmp = path.join(root, '.studio', 'tmp');
  let d = null;
  try { d = fs.readdirSync(tmp).find((n) => n.startsWith(st.worktreePrefix)); } catch { d = null; }
  return d ? path.join(tmp, d) : null;
}

/**
 * One look at the running slot 2. { action } is one of off, gone, started, unmeasured, running, suspended, waiting,
 * resumed, ended. deps: headroom or probe, peak, alive(pid), end(why) (default: rules-ahead's aheadEnd), platform,
 * signal, listProcs, log.
 */
export async function slot2Tick({ root, engine, cfg, now = Date.now(), deps = {} }) {
  const c = pipelineCfg(root, cfg);
  if (!c.slot2) return { action: 'off' };
  let st = slot2State(root, engine);
  const alive = deps.alive || ((p) => pidAlive(p));
  if (!st?.pid || st.ended || !alive(st.pid)) { if (st) fs.rmSync(stateFile(root, engine), { force: true }); return { action: 'gone' }; }
  const log = deps.log || fileLog(root, engine);
  const wc = st.seeded ? null : workCopyOf(root, st);
  if (!st.started) {
    const r = await slot2Start({ root, engine, batch: st.tasks || [], worktree: wc, log, cfg: c, now, deps: { ...deps, log } });
    st = { ...slot2State(root, engine), started: true, seeded: Boolean(wc) };
    save(root, engine, st);
    // Refused at its start on measured figures: held suspended (it waits for the land run anyway) until admission holds.
    // Unmeasured (no memory sensor): it runs as without slot 2, under its own free-RAM wait.
    if (r.started || r.unmeasured) return { action: r.started ? 'started' : 'unmeasured', why: r.why };
    return suspend(root, engine, st, c, log, now, deps, null);
  }
  if (wc) {
    seed(root, wc, log);
    st = { ...st, seeded: true };
    save(root, engine, st);
  }
  const headroom = deps.headroom || machineHeadroom({ probe: deps.probe, now });
  const free = headroom.commitHeadroomGb ?? headroom.availRamGb ?? null;
  const figures = { commitFreeGb: free };
  if (!st.suspended) {
    if (free === null || free >= c.commitFloorGb) return { action: 'running' };
    return suspend(root, engine, st, c, log, now, deps, `commit headroom ${free} GB is under the floor ${c.commitFloorGb} GB`, figures);
  }
  if (now - st.suspended.at >= c.suspendMaxMin * 60000) {
    const why = `suspended for ${c.suspendMaxMin} min: ended, its work is left to the next train`;
    if (st.suspended.how !== 'none') treeSignal({ pid: st.pid, stop: false, cfg: c, deps });
    return endSlot(root, engine, st, log, why, figures, now, deps);
  }
  const need = c.commitFloorGb + c.resumeMarginGb;
  const h = heldFor(st.admit, free !== null && free >= need, now, c.hysteresisMin * 60000);
  save(root, engine, { ...st, admit: h.state });
  if (!h.ok) {
    const held = h.waitMs === undefined ? 0 : Math.round((c.hysteresisMin * 60000 - h.waitMs) / 1000);
    return { action: 'waiting', why: held ? `${free} GB held over ${need} GB for ${held} s` : `${free} GB is under ${need} GB` };
  }
  const s = treeSignal({ pid: st.pid, stop: false, cfg: c, deps });
  if (!s.ok) return { action: 'resume_failed', why: 'resume command failed; keeping suspended state' };
  save(root, engine, { ...slot2State(root, engine), suspended: null });
  const partly = s.ok ? '' : ' (the resume did not reach every process)';
  try { log(`slot 2 resumed (pid ${st.pid}): ${free} GB held over ${need} GB for ${c.hysteresisMin} min${partly}`); } catch { /* a log */ }
  spool(root, 'slot2', { engine, action: 'resumed', why: `held over ${need} GB`, commit_free_gb: free }, { now });
  return { action: 'resumed' };
}

/** Suspend the child (why null: refused at its start, the refusal is recorded already). */
function suspend(root, engine, st, c, log, now, deps, why, figures = {}) {
  const s = treeSignal({ pid: st.pid, stop: true, cfg: c, deps });
  const cur = slot2State(root, engine) || st;
  const admit = heldFor(cur.admit, false, now, 0).state;
  if (s.how === 'none' && !why) {
    if (!cur.saidNoCmd) log('slot 2: Windows with no pipeline.suspendCmd: refused at its start, it runs under its own free-RAM wait');
    save(root, engine, { ...cur, admit, saidNoCmd: true });
    return { action: 'refused', why: 'no pipeline.suspendCmd' };
  }
  if (s.how === 'none') {
    const said = cur.saidNoCmd ? '' : ' (Windows with no pipeline.suspendCmd: slot 2 is ended instead of suspended)';
    save(root, engine, { ...cur, admit, saidNoCmd: true });
    return endSlot(root, engine, { ...cur, saidNoCmd: true }, log, `${why || 'refused at its start'}${said}`, figures, now, deps);
  }
  if (!s.ok) return endSlot(root, engine, { ...cur, admit }, log, `${why || 'refused'}: suspend command failed`, figures, now, deps);
  save(root, engine, { ...cur, admit, suspended: { at: now, how: s.how } });
  if (why) record(root, engine, log, 'suspended', `${why} (pid ${st.pid}, not killed)`, figures, now);
  return { action: 'suspended', ok: s.ok };
}

async function endSlot(root, engine, st, log, why, figures, now, deps) {
  record(root, engine, log, 'ended', why, figures, now);
  try {
    if (deps.end) await deps.end(why);
    else await (await import('./rules-ahead.mjs')).aheadEnd(root, engine, `slot 2: ${why}`);
  } catch (e) { try { log(`slot 2: the end failed (${e.message})`); } catch { /* a log line */ } }
  save(root, engine, { ...(slot2State(root, engine) || st), ended: true, suspended: null });
  return { action: 'ended', why };
}

async function watch(root, engine) {
  for (;;) {
    let r;
    try { r = await slot2Tick({ root, engine }); } catch { r = { action: 'running' }; }
    if (['off', 'gone', 'ended'].includes(r.action)) return 0;
    await new Promise((res) => { setTimeout(res, LOOK_MS); });
  }
}

if (isMain(import.meta.url) && process.argv[2] === 'watch') {
  watch(path.resolve(process.argv[3]), process.argv[4]).then(() => process.exit(0), () => process.exit(1));
}
