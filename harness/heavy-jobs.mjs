/**
 * harness/heavy-jobs.mjs — what the one door adds for a studio's own job kinds (heavy-kinds.mjs): the holds that
 * come after the budget (disk, the engine train goes first, 3.20: a land run going on still grows), sampling a run's
 * peak memory, the `jobs` listing, and 3.20 (a) detached jobs: `heavy start` runs `heavy run` in a process of its own
 * (.studio/heavy/jobs/<id>.json, its output in .studio/heavy/logs/<id>.log), `heavy wait <id>`, `heavy stop <id>`.
 * heavy.mjs does the admitting.
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { heavyDir, floorFree, trainBusy, heavyHolders, stopHeavy, stopRefusal, killHolderTree } from './heavy.mjs';
import { claimOf, JOB_KINDS, totalRamGb, reserveGb, scanFreeGb, rigEngineSlots, rigLive, capGroup, capSet } from './heavy-budget.mjs';
import { studioKinds, recordPeak } from './heavy-kinds.mjs';
import { engineNames, engineFloor, expectedMinutes, engineTarget } from './engine-tracks.mjs';
import { gateCopies } from './engine-gates.mjs';
import { diskBudget } from './machine.mjs';
import { machineCfg, readRun, summarize, liveRuns, foldRuns, kindCost, landP90, landNeed } from './run-cost.mjs';
import { floorGbOf } from './rules-parts.mjs';
import { trainStageGb } from './stage-reserve.mjs';
import { startSampler } from './run-sampler.mjs';
import { pidAlive, spawnedIdentity } from './proc-identity.mjs';
import { readJson, withFileLock, writeJson } from './fsafe.mjs';
import { emitEvent } from './event.mjs';
import { num, r1, sleep, relPosix } from './helpers.mjs';

/** A kind's whileLand: its own, else "wait" when its need is over a quarter of the machine's memory, else "run". */
export const whileLand = (studio, profile = null) => studio.whileLand || (studio.ramGb > (totalRamGb(profile) ?? os.totalmem() / 1024 ** 3) / 4 ? 'wait' : 'run');

/** Engine land runs going on now (their samples): what each still may grow by (measured peak less now) and the minutes left. */
export function landRunsNow(root, { env = process.env, now = Date.now() } = {}) {
  return liveRuns(root, now).filter((r) => /^land\b/.test(String(r.kind))).map((r) => {
    const c = kindCost(foldRuns(root, r.engine, { now }), r.kind);
    const peakGb = c?.measured ? c.peakGb : engineFloor(r.engine, { root, env, kind: r.kind }).gb;
    const mins = c?.minutes || expectedMinutes(r.engine, { root }).minutes;
    return { engine: r.engine, kind: r.kind, nowGb: r.nowGb, peakGb, measured: Boolean(c?.measured), growGb: r1(Math.max(0, peakGb - r.nowGb)), minLeft: mins ? Math.max(1, Math.round(mins - (now - r.at) / 60000)) : null };
  });
}

/**
 * 3.40: the RAM an engine land HOLDS for other heavy work: the p90 peak of its kind (5+ runs), at least the floor, at most
 * the machine's RAM less the reserve; fewer runs: the floor. { gb, from, measured }. The land's own wait stays the floor.
 */
export function engineHold(engine, { root, env = process.env, kind = null, profile = null } = {}) {
  const f = engineFloor(engine, { root, env, kind });
  const m = f.gb > 0 ? landP90(engine, kind, { root }) : null;
  if (!m || !(m.gb > f.gb)) return { gb: f.gb, from: f.from, measured: false };
  const cap = r1((totalRamGb(profile) ?? os.totalmem() / 1024 ** 3) - reserveGb(profile, env));
  const gb = Math.max(f.gb, Math.min(m.gb, cap));
  return { gb, measured: true, from: `${m.gb} GB measured, p90 of ${m.n} runs of ${m.kind}${gb < m.gb ? `, capped at the ${cap} GB the machine has beside its reserve` : ''}; floor ${f.gb} GB` };
}

// ---- 3.41 (c) STUDIO_RIG_LIVE: a running Play Mode stage kept whole, and the engine line by what fits ----
const playing = (root, env) => landRunsNow(root, { env }).filter((l) => /\splay-/.test(l.kind));
/** What running Play Mode land runs still grow by, GB (their measured peak, else their floor, less what they hold now). */
export const playGrowGb = (root, { env = process.env } = {}) => r1(playing(root, env).reduce((a, l) => a + l.growGb, 0));
/**
 * A new heavy job beside a running Play Mode land run starts only if the headroom (live, else the scan) less its need
 * still holds the reserve plus what that run has yet to grow by: { area: 'land', why } or null.
 */
export function playHold(root, needGb, { env = process.env, profile = null, reserve = reserveGb(profile, env) } = {}) {
  const lands = playing(root, env);
  const head = scanFreeGb(profile);
  if (!lands.length || !Number.isFinite(head)) return null;
  const grow = r1(lands.reduce((a, l) => a + l.growGb, 0));
  const left = r1(head - (Number(needGb) || 0));
  if (left >= reserve + grow) return null;
  const l = [...lands].sort((a, b) => b.growGb - a.growGb)[0];
  return { area: 'land', why: `waiting for RAM: the ${l.engine} land run in its Play Mode stage (${l.kind}) holds ${l.nowGb} GB and its ${l.measured ? 'measured peak' : 'floor'} is ${l.peakGb} GB, ${grow} GB still to come; this job (${r1(Number(needGb) || 0)} GB) would leave ${left} GB of ${r1(head)} GB, under the ${r1(reserve)} GB reserve plus that (STUDIO_RIG_LIVE)` };
}
/**
 * The one-editor cap for an engine's land runs (the "unity" group) under STUDIO_RIG_LIVE: its gate copies, each its own
 * project folder; null (the kind's cap stands) with the switch off, another group, or a cap someone set.
 */
export function landCap(root, engine, kind, { env = process.env } = {}) {
  if (!rigLive(env) || capGroup(kind) !== 'unity' || capSet(kind, { root, env }) || capSet('unity', { root, env })) return null;
  return gateCopies(engineTarget(engine, { root })?.cfg || {});
}
/** Engine land runs at once (heavy-budget.mjs rigEngineSlots): headroom, one run's need (a floor set to 0 still has a measure), gate copies. */
export function landFit(root, engine, { env = process.env, profile = null } = {}) {
  const t = engineTarget(engine, { root });
  const needGb = engineHold(engine, { root, env, profile }).gb || landNeed(engine, null, { root, env })?.gb || t?.rig?.ramGb || 0;
  return rigEngineSlots({ headroomGb: scanFreeGb(profile), reserveGb: reserveGb(profile, env), needGb, gates: gateCopies(t?.cfg || {}) });
}

/** A hold that comes after the budget fits, for one studio job: { area, why } or null. */
export function studioHold(root, studio, { env = process.env, holders = [], freemem = undefined, profile = null } = {}) {
  if (studio.diskGb > 0) {
    const d = diskBudget({ root, env, profile });
    if (Number.isFinite(d.freeGb) && d.freeGb < studio.diskGb + (d.minGb || 0)) return { area: 'disk', why: `waiting for disk: needs ${studio.diskGb} GB over the ${d.minGb} GB disk floor (STUDIO_DISK_MIN_FREE_GB), ${d.freeGb} GB free` };
  }
  // 3.20 (a): a land run going on still grows to its measured peak; a whileLand "wait" kind that would leave less than the
  // heavy floor once it does waits for it (it is not started and then starved).
  const lands = whileLand(studio, profile) === 'wait' ? landRunsNow(root, { env }) : [];
  if (lands.length) {
    const free = floorFree(0.1, { env, freemem, profile }).freeGb;
    const floorGb = num(env.STUDIO_HEAVY_RAM_FLOOR_GB, floorGbOf(env));
    const left = r1(free - lands.reduce((a, l) => a + l.growGb, 0) - (studio.ramGb || 0));
    const l = [...lands].sort((a, b) => b.growGb - a.growGb)[0];
    if (Number.isFinite(free) && left < floorGb) return { area: 'land', why: `the ${l.engine} land run, about ${l.minLeft ?? '?'} min: it holds ${l.nowGb} GB now and its ${l.measured ? 'measured peak' : 'floor'} is ${l.peakGb} GB; this job (${studio.ramGb || 0} GB) would leave ${left} GB of ${free} GB free, under the ${floorGb} GB floor (machine.kinds.${studio.kind}.whileLand "run" starts it beside)` };
  }
  if (!(studio.ramGb > 0)) return null;
  // The train goes first (2.99, heavy.mjs trainFirst): while an engine's train runs or lanes wait for it, a job that
  // would leave less free memory than that engine's land run needs waits. A land run already running has its memory.
  let free = null;
  for (const engine of engineNames(root)) {
    const b = trainBusy(root, engine);
    if (!b.running && !b.n) continue;
    if (holders.some((h) => claimOf(h).engine === engine)) continue;
    const hold = engineHold(engine, { root, env, profile });
    // A running train holds only its running stage's reserve (stage-reserve.mjs); waiting lanes, the full figure.
    const land = b.running && b.t ? trainStageGb(root, engine, b.t, hold.gb) : hold.gb;
    if (!(land > 0)) continue;
    if (free === null) free = floorFree(0.1, { env, freemem, profile }).freeGb;
    if (Number.isFinite(free) && free - studio.ramGb < land) return { area: 'train', why: `the ${engine} train goes first: ${b.running ? `train ${b.t?.id || ''} runs` : `${b.n} lane(s) wait for it`} and its land run needs ${land} GB free (${hold.from}); this job (${studio.ramGb} GB) would leave ${r1(free - studio.ramGb)} GB` };
  }
  return null;
}

/** Sample a run through the door: { file, stop(code) } (stop keeps the peak per kind), or null (machine.sample false). */
export function sampleJob(root, kind, label, rootPid) {
  try {
    const cfg = machineCfg(root);
    if (!cfg.sample) return null;
    const file = path.join(root, '.studio', 'heavy-jobs', `${process.pid}-${Date.now()}.csv`);
    fs.mkdirSync(path.dirname(file), { recursive: true });
    const s = startSampler({ file, meta: { kind, label, engine: 'studio' }, rootPid, everyMs: cfg.everyMs });
    return {
      file,
      stop(code) {
        s.stop({ code });
        const run = readRun(file);
        if (run?.rows.length) recordPeak(root, kind, summarize(run).peakGb, code);
        try { fs.rmSync(file, { force: true }); } catch { /* swept next time */ }
      },
    };
  } catch { return null; }
}

/** The notice for `run --kind <kind>` with no need given (not a harness kind, not a studio kind), or ''. The job still runs. */
export function unknownKind(root, kind, given) {
  if (JOB_KINDS[kind] || studioKinds(root)[kind] || given) return '';
  const own = Object.keys(JOB_KINDS).join(', ');
  const mine = Object.keys(studioKinds(root)).join(', ');
  return `[heavy] kind "${kind}" is not known and no need was given: it runs as a plain heavy job. Harness kinds: ${own}. Studio kinds (studio/game.json machine.kinds): ${mine || 'none'}. Add the kind there to give it a need, or pass --ram-gb <N>.`;
}

// ---- 3.20 (a): detached jobs ----
const jobsDir = (root) => path.join(root, '.studio', 'heavy', 'jobs');
export const JOB_ID_RE = /^hj-[a-z0-9]{4,24}$/;
const jobFile = (root, id) => path.join(jobsDir(root), `${id}.json`);
export const readJob = (root, id) => (JOB_ID_RE.test(String(id || '')) ? readJson(jobFile(root, id), null) : null);
const patchJob = (root, id, fn) => withFileLock(`heavy-job-${id}`, () => {
  const cur = readJson(jobFile(root, id), null) || {};
  const next = fn(cur);
  writeJson(jobFile(root, id), next);
  return next;
}, { dir: heavyDir(root) });
const startedJobs = (root) => { try { return fs.readdirSync(jobsDir(root)).filter((n) => n.endsWith('.json')).map((n) => readJob(root, n.slice(0, -5))).filter(Boolean); } catch { return []; } };

/**
 * `heavy start`: run `heavy run <pre> -- <cmd>` in a process of its own (POSIX: its own session; Windows: no console tie),
 * its output into the log, and return at once: { id, pid, log }. It waits at the door like `run` and outlives its starter.
 */
export function startJob(root, { heavyPath, pre, cmd, kind = 'heavy', label = 'heavy command', name = null, env = process.env }) {
  const id = `hj-${Date.now().toString(36)}${process.pid.toString(36)}`;
  const log = path.join(root, '.studio', 'heavy', 'logs', `${id}.log`);
  fs.mkdirSync(path.dirname(log), { recursive: true });
  for (const j of startedJobs(root)) if (j.end && Date.now() - Date.parse(j.end.at) > 7 * 86400000) { try { fs.rmSync(jobFile(root, j.id), { force: true }); fs.rmSync(path.join(root, j.log), { force: true }); } catch { /* next time */ } }
  // 3.30 (o): one live copy per name, by the pid and its start identity (a job still starting, under 30 s, counts).
  const first = () => {
    const live = name && startedJobs(root).find((j) => j.name === name && !j.end && (j.pid ? pidAlive(j.pid, j.identity) : Date.now() - j.at < 30000));
    if (live) return live;
    patchJob(root, id, () => ({ id, kind, label, ...(name ? { name } : {}), command: cmd.join(' '), log: relPosix(root, log), at: Date.now(), by: env.STUDIO_LOCK_OWNER || null, starter: process.pid, pid: null }));
    return null;
  };
  const running = name ? withFileLock(`heavy-name-${name}`, first, { dir: heavyDir(root) }) : first();
  if (running) return { refused: `[heavy] a job named "${name}" is running: ${running.id}, pid ${running.pid}, since ${new Date(running.at).toISOString()} (stop it: npm run heavy -- stop ${running.id} --by <name>)`, id: running.id, pid: running.pid };
  // Its own slot: a hold of the starter's (STUDIO_HEAVY_HELD) ends with the starter, the job does not.
  const jenv = { ...env, STUDIO_HEAVY_JOB: id };
  for (const k of ['STUDIO_HEAVY_HELD', 'STUDIO_HEAVY_REEXEC']) delete jenv[k];
  const fd = fs.openSync(log, 'a');
  let child;
  try { child = spawn(process.execPath, [heavyPath, 'run', ...pre, '--', ...cmd], { cwd: process.cwd(), detached: true, stdio: ['ignore', fd, fd], windowsHide: true, env: jenv }); } finally { fs.closeSync(fd); }
  child.unref();
  const rec = patchJob(root, id, (x) => ({ ...x, pid: child.pid || null, identity: spawnedIdentity(child.pid, 'node') }));
  try { emitEvent({ type: 'heavy.started', agent: env.STUDIO_LOCK_OWNER || 'heavy', msg: `machine:heavy: job ${id} (${kind}) "${label}" started detached; log ${rec.log}`.slice(0, 400), meta: { id, kind, label, pid: child.pid || null, log: rec.log } }); } catch { /* the record stands */ }
  return { id, pid: child.pid || null, log: rec.log };
}

/** The detached run's own end (heavy.mjs run, on exit): its code, once. */
export function jobEnded(root, id, code) {
  try { patchJob(root, id, (x) => (x.end ? x : { ...x, end: { code, at: new Date().toISOString() } })); } catch { /* wait says it ended without a code */ }
}

/** `heavy wait <id>`: { code, line } once the job ends (its exit code), or 124 when timeoutMin passes first. */
export async function waitJob(root, id, { timeoutMin = null, pollMs = 500 } = {}) {
  const t0 = Date.now();
  for (let gone = 0; ; await sleep(pollMs)) {
    const j = readJob(root, id);
    if (!j) return { code: 2, line: `[heavy] no job ${id} (npm run heavy -- jobs)` };
    if (j.end) return { code: Number.isInteger(j.end.code) ? j.end.code : 1, line: `[heavy] job ${id} ended${j.end.stopped ? ` (stopped by ${j.stopped?.by || '?'})` : ''} with exit ${j.end.code ?? 'unknown'}; log ${j.log}` };
    // Its process gone with no end written (ended from outside): looked at twice, so a last write is not missed.
    gone = j.pid && !pidAlive(j.pid, j.identity) ? gone + 1 : 0;
    if (gone > 2) return { code: 1, line: `[heavy] job ${id} ended without an exit code (its process was ended from outside); log ${j.log}` };
    if (timeoutMin !== null && Date.now() - t0 >= timeoutMin * 60000) return { code: 124, line: `[heavy] job ${id} still runs after ${timeoutMin} min (exit 124; it goes on: npm run heavy -- wait ${id} again)` };
  }
}

/** `heavy stop <id> --by <who>`: end the job's tree, running (its holder) or still waiting at the door. */
export function stopJob(root, id, { by = '', env = process.env } = {}) {
  const j = readJob(root, id);
  if (!j) return { code: 2, lines: [`[heavy] no job ${id} (npm run heavy -- jobs)`] };
  const refused = stopRefusal(env);
  if (refused) return { code: 3, lines: [`[heavy] stop refused: ${refused}`] };
  if (!String(by || '').trim()) return { code: 2, lines: ['[heavy] stop: say who stops it: --by <name>'] };
  if (j.end) return { code: 0, lines: [`[heavy] job ${id} already ended (exit ${j.end.code ?? 'unknown'})`] };
  let res = { code: 0, lines: [] };
  if (heavyHolders(root, { env }).some((h) => Number(h.pid) === Number(j.pid))) res = stopHeavy(root, { pid: j.pid, by, env });
  else if (j.pid && pidAlive(j.pid, j.identity)) {
    const k = killHolderTree({ pid: j.pid, identity: j.identity, tree: { root: j.pid, groups: process.platform === 'win32' ? [] : [j.pid] } });
    res = { code: k.survivors.length ? 1 : 0, lines: [`[heavy] stopped job ${id} while it waited at the door: ${k.killed.length} process(es) ended${k.survivors.length ? `; still running: ${k.survivors.join(', ')}` : ''}`] };
  }
  patchJob(root, id, (x) => ({ ...x, stopped: { by, at: new Date().toISOString() }, end: x.end || { code: null, at: new Date().toISOString(), stopped: true } }));
  return { code: res.code, lines: [...res.lines, `[heavy] job ${id} stopped by ${by}`] };
}

/** The last "total_cost_usd" in the last 64 KB of a stream-json log, or null. */
function lastCost(file) {
  try {
    const fd = fs.openSync(file, 'r');
    try {
      const n = Math.min(65536, fs.fstatSync(fd).size);
      const buf = Buffer.alloc(n);
      fs.readSync(fd, buf, 0, n, fs.fstatSync(fd).size - n);
      const all = [...buf.toString('utf8').matchAll(/"total_cost_usd"\s*:\s*([0-9.]+(?:e[+-]?\d+)?)/gi)];
      return all.length ? Number(all[all.length - 1][1]) : null;
    } finally { fs.closeSync(fd); }
  } catch { return null; }
}

const nowGb = (sample) => { const run = sample ? readRun(sample) : null; const last = run?.rows[run.rows.length - 1]; return last ? r1(last.treeGb) : null; };

/** Every job that went through the door: running (holders) and waiting (queue files). */
export function jobsList(root, holders) {
  const need = (c) => ({ ramGb: Number(c.ramGb) || 0, src: c.ramSrc || 'set' });
  const out = holders.filter((h) => h.pid).map((h) => { const c = claimOf(h); return { state: 'running', kind: c.kind, label: h.label || null, pid: h.pid, since: Number(h.at) || null, need: need(c), nowGb: nowGb(h.job?.sample), waitsFor: null }; });
  let names = [];
  try { names = fs.readdirSync(heavyDir(root)); } catch { /* none */ }
  for (const nm of names.filter((x) => /^machine-heavy-queue-\d+\.wait$/.test(x))) {
    const w = readJson(path.join(heavyDir(root), nm));
    if (!w?.pid || !pidAlive(w.pid, w.identity)) continue;
    out.push({ state: 'waiting', kind: w.kind || null, label: w.label || null, pid: w.pid, since: Number(w.at) || null, need: w.need || null, nowGb: null, waitsFor: w.why || 'the machine:heavy lock' });
  }
  // Detached jobs: an id and a log on the rows above; one still starting, or ended (the last day), is a row of its own.
  for (const j of startedJobs(root)) {
    const row = out.find((o) => j.pid && Number(o.pid) === Number(j.pid));
    if (row) { Object.assign(row, { id: j.id, log: j.log, name: j.name || null }); continue; }
    if (j.end && Date.now() - Date.parse(j.end.at) > 86400000) continue;
    const live = !j.end && j.pid && pidAlive(j.pid, j.identity);
    out.push({ state: j.end ? 'ended' : live ? 'starting' : 'lost', id: j.id, kind: j.kind, label: j.label, pid: j.pid, since: j.at, need: null, nowGb: null, waitsFor: null, code: j.end ? j.end.code : null, log: j.log, name: j.name || null, ...(j.end ? { costUsd: lastCost(path.join(root, j.log)) } : {}) });
  }
  return out;
}

export function jobsText(jobs, now = Date.now()) {
  if (!jobs.length) return 'no job is running or waiting at the door';
  return jobs.map((j) => {
    const mins = j.since ? Math.max(0, Math.round((now - j.since) / 60000)) : '?';
    const need = j.need ? `needs ${j.need.ramGb} GB (${j.need.src})` : 'need unknown';
    return `${j.state} ${j.kind || '?'} "${j.name || j.label || ''}"${j.id ? ` ${j.id}` : ''} pid ${j.pid}, since ${j.since ? new Date(j.since).toISOString().slice(11, 19) : '?'} UTC (${mins} min), ${need}${j.nowGb !== null ? `, now ${j.nowGb} GB` : ''}${j.waitsFor ? `; waits for: ${j.waitsFor}` : ''}${j.state === 'ended' ? `; exit ${j.code ?? 'unknown'}${j.costUsd != null ? `, cost $${j.costUsd}` : ''}` : ''}${j.log ? `; log ${j.log}` : ''}`;
  }).join('\n');
}

/** Running named jobs for studio:status: one line, or ''. */
export function namedJobsLine(root, holders, now = Date.now()) {
  const on = jobsList(root, holders).filter((j) => j.name && (j.state === 'running' || j.state === 'starting'));
  return on.length ? `Heavy jobs: ${on.map((j) => `${j.name} (${j.kind}, ${j.since ? Math.max(0, Math.round((now - j.since) / 60000)) : '?'} min)`).join(', ')}` : '';
}

/** Who holds the memory, by the budget's records: { text, gb }. Biggest claim, or the engine train's reserve. */
function memoryHolder(root, holders, ramCap, now) {
  const top = [...holders].sort((a, b) => (Number(claimOf(b).ramGb) || 0) - (Number(claimOf(a).ramGb) || 0))[0];
  const reserve = Number(ramCap.engineReserveGb) || 0;
  const gb = top ? Number(claimOf(top).ramGb) || 0 : 0;
  if (!top || reserve > gb) return { text: reserve ? 'the engine train\'s land reserve' : 'the memory budget (no heavy job holds it)', gb: reserve };
  const c = claimOf(top);
  const job = startedJobs(root).find((j) => j.pid && Number(j.pid) === Number(top.pid));
  const text = job?.name ? `the job "${job.name}"` : c.engine || top.landing || /\bland\b/.test(`${c.kind} ${top.label}`) ? `the ${c.engine || ''} land run`.replace('  ', ' ') : /rules/i.test(`${c.kind} ${top.label}`) ? 'the rules parts run' : `${c.kind} "${top.label || ''}"`;
  let left = null;
  try {
    const land = landRunsNow(root).find((l) => l.engine === c.engine);
    const typ = kindCost(foldRuns(root, c.engine || 'studio', { now }), c.kind)?.minutes;
    left = land ? land.minLeft : typ ? Math.max(1, Math.round(typ - (now - Number(top.at || now)) / 60000)) : null;
  } catch { /* the usual length is not known */ }
  return { text, gb, left };
}

/**
 * 3.30 (o): builders held under 2 by memory for over 30 min with tasks waiting: state.ramHeld = { since, line }, and one
 * supervisor.builders_held event per episode. Returns the line or null; the episode ends when the cap lifts or nothing waits.
 */
export function ramHeldPass(state, { ramCap, holders = [], waiting = 0, now = Date.now(), root, minMin = 30, emit = emitEvent }) {
  if (!ramCap?.why || !(ramCap.cap < 2) || !waiting) { delete state.ramHeld; return null; }
  const h = (state.ramHeld ||= { since: now });
  const mins = Math.round((now - h.since) / 60000);
  if (mins < minMin) return null;
  const w = memoryHolder(root, holders, ramCap, now);
  h.line = `Builders held at ${ramCap.cap} by memory for ${mins} min, ${waiting} task${waiting === 1 ? '' : 's'} waiting: ${w.text} holds ${w.gb} GB${w.left ? `, expected to end in about ${w.left} min` : ''}`;
  if (!h.said) { h.said = true; emit({ type: 'supervisor.builders_held', agent: 'supervisor', to: 'producer', status: 'warn', msg: h.line.slice(0, 400), meta: { cap: ramCap.cap, minutes: mins, waiting, holder: w.text, gb: w.gb, minLeft: w.left ?? null } }); }
  return h.line;
}
