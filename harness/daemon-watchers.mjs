/**
 * harness/daemon-watchers.mjs — watches the program's long-lived daemon (the supervisor loop) owns, and the clean-up
 * before a train boards. A process that starts a long run (a train's land run) records it here with registerWatch; the
 * supervisor's pass calls tickWatches, which looks at each run (its deadline, and land-hang.mjs's stall rule on its
 * log) and ends a hung run's tree once the process that registered it is gone. While that process lives, its own
 * in-process watch is in charge (the daemon only acts past deadline + grace). reclaimBeforeBoarding removes lock files
 * whose recorded pid is dead and ends processes the harness started for a train that no longer exists (its pid records
 * and watch records; identity-checked, never by name). studio/game.json: daemon.watchers / daemon.reclaim false: off.
 * Records: .studio/daemon-watch/<kind>-<id>.json. Events: daemon.watch.ended, daemon.reclaim.lock, daemon.reclaim.process.
 */
import fs from 'node:fs';
import path from 'node:path';
import { readJson, writeAtomic, moveAside } from './fsafe.mjs';
import { pidAlive, recordAlive, selfIdentity, readStarts, sameProcess, listProcesses } from './proc-identity.mjs';
import { hangLook, hangStart } from './land-hang.mjs';
import { fileSafe } from './helpers.mjs';

const MIN = 60000;
const BY = 'daemon-watch';
const GRACE_MS = 10 * MIN;
const MAX_READ = 4 * 1024 * 1024;
export const WATCH_DIR = (root) => path.join(root, '.studio', 'daemon-watch');
const fileOf = (root, kind, id) => path.join(WATCH_DIR(root), `${fileSafe(kind)}-${fileSafe(id)}.json`);

/** studio/game.json switches: { watchers, reclaim } (on unless exactly false). */
export function daemonKeys(root) {
  const d = readJson(path.join(root, 'studio', 'game.json'), {})?.daemon || {};
  return { watchers: d.watchers !== false, reclaim: d.reclaim !== false };
}

/** The folder that holds a `.studio` folder a file sits in (the studio's root), or null. */
export function rootOfStudioFile(file) {
  let d = path.dirname(path.resolve(String(file || '.')));
  for (let i = 0; i < 12; i += 1) {
    if (path.basename(d) === '.studio') return path.dirname(d);
    const up = path.dirname(d);
    if (up === d) return null;
    d = up;
  }
  return null;
}

const identityNow = (pid) => {
  try {
    const c = readStarts([pid]).get(Number(pid));
    return c && !c.error ? { start: c.start, ...(c.proc ? { proc: c.proc } : {}) } : null;
  } catch { return null; }
};

/** The daemon that owns the watches (a running supervisor), or null. deps.daemon(root) stands in (tests). */
async function daemonOf(root, deps) {
  if (deps.daemon) return deps.daemon(root);
  try { const s = (await import('./boot.mjs')).runningSupervisor(root); return s ? { pid: s.pid } : null; } catch { return null; }
}

/**
 * Record a run for the daemon to watch. w: { kind, id, pid, identity?, deadlineAt?, log?, hang?, engine?, train?,
 * owner? (default this process), graceMs? }. Returns { ok, file, daemon } or { ok: false, skipped } (switch off, no pid).
 * With no daemon running the record says so (daemon null): the registering process's own watch is the only one.
 */
export async function registerWatch(root, w = {}, { now = Date.now(), deps = {} } = {}) {
  if (!daemonKeys(root).watchers) return { ok: false, skipped: 'daemon.watchers is false' };
  if (!(Number(w.pid) > 0)) return { ok: false, skipped: 'no pid' };
  const kind = String(w.kind || 'land');
  const id = String(w.id || w.pid);
  const daemon = await daemonOf(root, deps);
  const rec = {
    kind, id, pid: Number(w.pid), identity: w.identity || identityNow(w.pid), engine: w.engine || null, train: w.train || null,
    owner: { pid: Number(w.owner?.pid || process.pid), identity: w.owner ? w.owner.identity || null : selfIdentity() },
    deadlineAt: Number(w.deadlineAt) > 0 ? Number(w.deadlineAt) : null, graceMs: Number(w.graceMs) >= 0 ? Number(w.graceMs) : GRACE_MS,
    log: typeof w.log === 'string' && w.log ? w.log : null, hang: w.hang && typeof w.hang === 'object' ? w.hang : null,
    look: hangStart(now), at: now, daemon,
    note: daemon ? `watched by the daemon (pid ${daemon.pid}) once its owner is gone` : 'no daemon is running: only the owner\'s own watch',
  };
  const file = fileOf(root, kind, id);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  writeAtomic(file, `${JSON.stringify(rec, null, 2)}\n`, { fsync: false });
  return { ok: true, file, daemon };
}

/** Remove a watch record (the run ended normally). Never throws. */
export function unregisterWatch(root, kind, id) {
  try { fs.rmSync(fileOf(root, String(kind), String(id)), { force: true }); return true; } catch { return false; }
}

/** Every watch record: [{ ...record, file }]. */
export function listWatches(root) {
  let names = [];
  try { names = fs.readdirSync(WATCH_DIR(root)).filter((n) => n.endsWith('.json')); } catch { return []; }
  return names.map((n) => ({ rec: readJson(path.join(WATCH_DIR(root), n)), file: path.join(WATCH_DIR(root), n) }))
    .filter((x) => x.rec && Number(x.rec.pid) > 0).map((x) => ({ ...x.rec, file: x.file }));
}

/** The process list row of `pid` when it is the recorded process (start matches), else null. */
function confirmed(pid, identity, procs) {
  const cur = (procs || []).find((p) => Number(p.pid) === Number(pid));
  if (!cur || cur.zombie || !identity) return null;
  return sameProcess(identity, cur) === true ? cur : null;
}

const defaultKill = async (h) => (await import('./heavy.mjs')).killHolderTree(h);

/** End a confirmed process's tree through the harness's one kill helper. { ended, survivors } */
async function endTree(rec, deps) {
  const kill = deps.kill || defaultKill;
  try {
    const k = await kill({ pid: rec.pid, identity: rec.identity, label: rec.what || rec.kind });
    return { ended: true, survivors: k?.survivors || [] };
  } catch (e) { return { ended: false, survivors: [], error: String(e?.message || e).slice(0, 120) }; }
}

/** The newest file the record's log names (a path, or a glob through unity-gate.mjs resultFiles): { file, size } or null. */
async function logFileOf(rec, deps) {
  if (deps.logFile) return deps.logFile(rec);
  if (!/[*?[]/.test(rec.log)) { try { return { file: rec.log, size: fs.statSync(rec.log).size }; } catch { return null; } }
  try {
    const f = (await import('./unity-gate.mjs')).resultFiles([rec.log], { sinceMs: rec.at, maxFiles: 1 })[0];
    return f ? { file: f.file, size: f.size } : null;
  } catch { return null; }
}

/** One look at the run's log with land-hang.mjs's rules; updates rec.look. Returns the hang hit or null. */
async function lookLog(rec, now, deps) {
  if (!rec.log || !rec.hang) return null;
  const f = await logFileOf(rec, deps);
  const st = { lastBytesAt: rec.look?.lastBytesAt ?? rec.at, lastProgressAt: rec.look?.lastProgressAt ?? rec.at };
  let added = 0; let text = '';
  if (f) {
    const from = f.file === rec.look?.file && f.size >= Number(rec.look?.size || 0) ? Number(rec.look?.size || 0) : 0;
    added = f.size - from;
    if (added > 0 && rec.hang.pattern) {
      try {
        const fd = fs.openSync(f.file, 'r');
        try {
          const n = Math.min(added, MAX_READ); const b = Buffer.alloc(n);
          fs.readSync(fd, b, 0, n, f.size - n); text = b.toString('utf8');
        } finally { fs.closeSync(fd); }
      } catch { text = ''; }
    }
  }
  let pattern = null;
  try { pattern = typeof rec.hang.pattern === 'string' && rec.hang.pattern ? new RegExp(rec.hang.pattern) : null; } catch { /* none */ }
  const r = hangLook(st, { now, added, text }, { stallMin: rec.hang.stallMin, quietMin: rec.hang.quietMin, pattern });
  rec.look = { ...r.state, file: f?.file || rec.look?.file || null, size: f ? f.size : Number(rec.look?.size || 0) };
  return r.hit;
}

const emitOf = async (deps) => deps.emit || (await import('./event.mjs')).emitEvent;
const save = (rec) => {
  const { file, ...body } = rec;
  try { writeAtomic(file, `${JSON.stringify(body, null, 2)}\n`, { fsync: false }); } catch { /* the next tick */ }
};

/** What a watch's run needs now: { act, why } (act false: leave it). */
function dueOf(rec, hit, ownerLive, now) {
  const late = rec.deadlineAt && now >= rec.deadlineAt;
  const at = rec.deadlineAt ? new Date(rec.deadlineAt).toISOString().slice(11, 16) : '';
  const why = late ? `past its deadline (${at} UTC)` : hit ? `${hit.rule}: ${hit.why}` : '';
  if (!why) return { act: false, why: '' };
  if (!ownerLive) return { act: true, why: `${why}; the process that started its watch (pid ${rec.owner?.pid}) is gone` };
  const backstop = late && now >= rec.deadlineAt + Number(rec.graceMs || 0);
  if (backstop) return { act: true, why: `${why}, and its owner (pid ${rec.owner?.pid}) has not ended it` };
  return { act: false, why };
}

/**
 * The daemon's step: each watch whose run still runs is looked at; a due one (deadline, or a hang hit) whose owner is
 * gone is ended with its tree, with one daemon.watch.ended event, and its record removed. A run that ended (or whose
 * pid is another program's now) loses its record. deps (tests): { procs(), kill(h), emit, ownerAlive(rec), logFile(rec) }.
 * Returns { looked, ended: [{ id, pid, why }], dropped: [id], skipped? }. Never throws.
 */
export async function tickWatches(root, { now = Date.now(), deps = {} } = {}) {
  const out = { looked: 0, ended: [], dropped: [] };
  try {
    if (!daemonKeys(root).watchers) return { ...out, skipped: 'daemon.watchers is false' };
    const recs = listWatches(root);
    if (!recs.length) return out;
    const procs = (deps.procs || listProcesses)();
    const emit = await emitOf(deps);
    for (const rec of recs) {
      out.looked += 1;
      if (!confirmed(rec.pid, rec.identity, procs)) { fs.rmSync(rec.file, { force: true }); out.dropped.push(rec.id); continue; }
      const ownerLive = deps.ownerAlive ? deps.ownerAlive(rec) : pidAlive(rec.owner?.pid, rec.owner?.identity);
      const hit = await lookLog(rec, now, deps);
      const d = dueOf(rec, hit, ownerLive, now);
      if (!d.act) { save(rec); continue; }
      const k = await endTree(rec, deps);
      const where = `pid ${rec.pid}${rec.engine ? `, ${rec.engine}` : ''}${rec.train ? `, train ${rec.train}` : ''}`;
      const msg = `daemon: ended the ${rec.kind} run ${rec.id} (${where}): ${d.why}`;
      const meta = { kind: rec.kind, id: rec.id, pid: rec.pid, engine: rec.engine, train: rec.train, why: d.why, survivors: k.survivors };
      try {
        const all = { ...meta, error: k.error || null };
        emit({ type: 'daemon.watch.ended', agent: BY, to: 'producer', status: 'warn', msg: msg.slice(0, 600), meta: all });
      } catch { /* the kill stands */ }
      fs.rmSync(rec.file, { force: true });
      out.ended.push({ id: rec.id, pid: rec.pid, why: d.why });
    }
  } catch (e) { out.error = String(e?.message || e).slice(0, 200); }
  return out;
}

/**
 * The wrapper's one call (harness/run-limited.mjs): record a land run it watches (lw: land-watch.mjs watchOf's object)
 * so the daemon can end it if the wrapper dies. Returns the unregister function (a no-op when nothing was recorded).
 */
export function watchLandRun({ lw, pid, ms = 0, t0 = Date.now(), cancel = null }) {
  const root = rootOfStudioFile(lw?.state) || (cancel?.[0] ? rootOfStudioFile(cancel[0]) : null);
  if (!root || !(pid > 0)) return () => {};
  const engine = lw?.state ? path.basename(lw.state).replace(/-land-watch\.json$/, '') : null;
  const train = cancel?.[1] || null;
  const id = `${engine || 'run'}-${train || 'own'}-${pid}`;
  const h = lw?.hang;
  const hang = h ? { stallMin: h.stallMin, quietMin: h.quietMin, pattern: typeof h.source === 'string' ? h.source : null } : null;
  let done = false;
  registerWatch(root, { kind: 'land', id, pid, engine, train, deadlineAt: ms > 0 ? t0 + ms : null, log: lw?.log, hang }, { now: t0 })
    .then(() => { if (done) unregisterWatch(root, 'land', id); }).catch(() => {});
  return () => { done = true; unregisterWatch(root, 'land', id); };
}

/** Is train `id` still running: some lock file in .studio/locks names it with a live pid. */
function trainLive(root, id) {
  const dir = path.join(root, '.studio', 'locks');
  let names = [];
  try { names = fs.readdirSync(dir).filter((n) => n.endsWith('.lock')); } catch { return false; }
  const want = fileSafe(id);
  const named = (h) => h?.id && (String(h.id) === String(id) || fileSafe(h.id) === want);
  return names.some((n) => { const h = readJson(path.join(dir, n)); return named(h) && recordAlive(h); });
}

/** What the harness started for trains that are gone: run-limited.mjs pid records, watch records, dead heavy slots' shells. */
function orphanRecords(root, engine) {
  const out = [];
  const tdir = path.join(root, '.studio', 'train');
  let names = [];
  const mine = (n) => /-pids-.+\.jsonl$/.test(n) && (!engine || n.startsWith(`${engine}-pids-`));
  try { names = fs.readdirSync(tdir).filter(mine); } catch { names = []; }
  for (const n of names) {
    const train = n.replace(/^.*?-pids-/, '').replace(/\.jsonl$/, '');
    if (trainLive(root, train)) continue;
    let lines = [];
    try { lines = fs.readFileSync(path.join(tdir, n), 'utf8').split('\n'); } catch { continue; }
    for (const l of lines) {
      let x = null; try { x = JSON.parse(l); } catch { continue; }
      if (x?.pid && x.start) out.push({ pid: Number(x.pid), identity: { start: Number(x.start) }, what: 'a run of a gone train', train });
      if (!x?.wrapper || !x.wrapperStart) continue;
      const identity = { start: Number(x.wrapperStart), self: true };
      out.push({ pid: Number(x.wrapper), identity, what: 'the wrapper of a gone train\'s run', train });
    }
  }
  for (const w of listWatches(root)) {
    if (engine && w.engine && w.engine !== engine) continue;
    if (pidAlive(w.owner?.pid, w.owner?.identity) || (w.train && trainLive(root, w.train))) continue;
    out.push({ pid: w.pid, identity: w.identity, what: `a ${w.kind} run whose watch owner is gone`, train: w.train, watch: w });
  }
  return out;
}

/**
 * A check or land run ahead of the next batch outlives the train that started it by design: while one is live, the
 * runs recorded for gone trains are not orphans. An unknown engine, or a reader that fails, counts as live.
 */
async function aheadLive(root, engine, deps) {
  if (deps.aheadLive) return deps.aheadLive(root, engine);
  if (!engine) return true;
  try {
    const rules = (await import('./rules-ahead.mjs')).aheadLine(root, engine);
    const land = (await import('./land-ahead.mjs')).landAheadLine(root, engine);
    return Boolean(rules || land);
  } catch { return true; }
}

/** Dead machine:heavy holders' recorded gate shells (heavy.mjs records tree.children with identities). */
async function heavyOrphans(root, deps) {
  if (deps.heavyRecords === null) return [];
  let recs = [];
  try { recs = deps.heavyRecords ? deps.heavyRecords(root) : (await import('./heavy.mjs')).heavyRecords(root); } catch { return []; }
  const out = [];
  for (const h of recs) {
    if (recordAlive({ pid: h.pid, identity: { pid: h.identity } })) continue;
    for (const [cp, id] of Object.entries(h.tree?.children || {})) {
      const what = `a gate shell of ${h.label || 'a heavy slot'} (its holder is gone)`;
      if (id) out.push({ pid: Number(cp), identity: id, what, train: null });
    }
  }
  return out;
}

/** Lock files (.studio/locks/*.lock) with a recorded pid that is dead: [{ file, raw, rec }]. No pid, or alive: left out. */
function deadLocks(root, deps) {
  const dir = path.join(root, '.studio', 'locks');
  let names = [];
  const isLock = (d) => d.isFile() && d.name.endsWith('.lock');
  try { names = fs.readdirSync(dir, { withFileTypes: true }).filter(isLock).map((d) => d.name); } catch { return []; }
  const alive = deps.alive || ((rec) => recordAlive({ pid: rec.pid, identity: { pid: rec.identity } }));
  const out = [];
  for (const n of names) {
    const file = path.join(dir, n);
    let raw = ''; let rec = null;
    try { raw = fs.readFileSync(file, 'utf8'); rec = JSON.parse(raw.replace(/^﻿/, '')); } catch { continue; }
    if (!rec || typeof rec !== 'object' || !(Number(rec.pid) > 0) || alive(rec)) continue;
    out.push({ file, raw, rec });
  }
  return out;
}

/**
 * Before a train boards: end processes the harness started for trains that no longer exist (each confirmed by its
 * recorded start time; an unrecorded process is never touched), then remove lock files whose recorded pid is dead.
 * One event per ended process (daemon.reclaim.process) and per removed lock (daemon.reclaim.lock).
 * deps (tests): { procs(), kill(h), emit, alive(rec), heavyRecords(root) | null }. Returns { ended, locks, skipped? }.
 */
export async function reclaimBeforeBoarding(root, { engine = null, now = Date.now(), deps = {}, log = () => {} } = {}) {
  const out = { ended: [], locks: [] };
  if (!daemonKeys(root).reclaim) return { ...out, skipped: 'daemon.reclaim is false' };
  try {
    const emit = await emitOf(deps);
    const runs = (await aheadLive(root, engine, deps)) ? [] : orphanRecords(root, engine);
    const cands = [...runs, ...(await heavyOrphans(root, deps))];
    const procs = cands.length ? (deps.procs || listProcesses)() : [];
    const seen = new Set();
    for (const c of cands) {
      if (seen.has(c.pid) || c.pid === process.pid || !confirmed(c.pid, c.identity, procs)) {
        if (c.watch && !seen.has(c.pid)) fs.rmSync(c.watch.file, { force: true });
        continue;
      }
      seen.add(c.pid);
      const k = await endTree(c, deps);
      if (c.watch) fs.rmSync(c.watch.file, { force: true });
      const more = `${c.train ? `, train ${c.train}` : ''})${k.error ? `; could not end it: ${k.error}` : ''}`;
      const msg = `before boarding: ended ${c.what} (pid ${c.pid}${more}`;
      log(`[daemon-watch] ${msg}`);
      const meta = { pid: c.pid, train: c.train, what: c.what, engine, survivors: k.survivors };
      const ts = new Date(now).toISOString();
      try { emit({ type: 'daemon.reclaim.process', agent: BY, to: 'producer', status: 'warn', msg, ts, meta }); } catch { /* kept */ }
      out.ended.push({ pid: c.pid, what: c.what, train: c.train });
    }
    for (const l of deadLocks(root, deps)) {
      if (!moveAside(l.file, null, l.raw)) continue;
      const msg = `before boarding: removed ${path.basename(l.file)} (its pid ${l.rec.pid} is gone)`;
      log(`[daemon-watch] ${msg}`);
      const meta = { file: path.basename(l.file), pid: l.rec.pid, id: l.rec.id || null, engine };
      const ts = new Date(now).toISOString();
      try { emit({ type: 'daemon.reclaim.lock', agent: BY, to: 'producer', status: 'warn', msg, ts, meta }); } catch { /* removed */ }
      out.locks.push(path.basename(l.file));
    }
  } catch (e) { out.error = String(e?.message || e).slice(0, 200); }
  return out;
}
