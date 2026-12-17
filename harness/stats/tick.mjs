/**
 * harness/stats/tick.mjs — the daemon's stats tick: each supervisor pass drains a bounded slice of the event log and the
 * spools into the logbook (ingest.mjs), so stats.db fills as the studio runs. Bounded: at most `maxMs` of work and
 * `maxRows` rows written per tick; the rest waits for the next tick (cursors keep the place, so nothing is read twice).
 * Never while a land run holds its land lock (.studio/locks/land.lock: the final rebase, fast-forward and board write).
 * A failure is said on stderr and returned; the next tick tries again. Rollups and pruning run when the backlog is
 * drained, at most every `rollupMin` minutes. One stats_tick_rows signal per tick that wrote rows.
 * studio/game.json: "stats": false turns the logbook off; "statsTick": false turns only this tick off;
 * "statsTick": { "maxMs": 1500, "maxRows": 4000, "rollupMin": 10 } sets the budgets.
 */
import fs from 'node:fs';
import path from 'node:path';
import { readJson } from '../fsafe.mjs';
import { signal as signalImpl } from '../signals.mjs';
import { openStats } from './store.mjs';
import { ingest } from './ingest.mjs';
import { eventFiles, fileIdentity } from './cursor.mjs';
import { spoolFiles } from './spool.mjs';

export const TICK_DEFAULTS = Object.freeze({ maxMs: 1500, maxRows: 4000, rollupMin: 10 });
const LAND_LOCK_STALE_MS = 120000;
const WRITES = ['put', 'putMany', 'upsert', 'update'];

/** The tick's settings from a studio/game.json object: { on, maxMs, maxRows, rollupMin, why }. */
export function tickConfig(game = {}) {
  if (game?.stats === false) return { on: false, why: 'studio/game.json "stats" is false' };
  const t = game?.statsTick;
  if (t === false) return { on: false, why: 'studio/game.json "statsTick" is false' };
  const own = t && typeof t === 'object' ? t : {};
  const pos = (v, d) => (Number.isFinite(Number(v)) && Number(v) > 0 ? Math.round(Number(v)) : d);
  return { on: true, maxMs: pos(own.maxMs, TICK_DEFAULTS.maxMs), maxRows: pos(own.maxRows, TICK_DEFAULTS.maxRows),
    rollupMin: pos(own.rollupMin, TICK_DEFAULTS.rollupMin), why: '' };
}

/** Is a land run in its critical section? Its land lock exists and is fresh (a stale one is a crashed run's). */
export function landBusy(root, now = Date.now()) {
  try {
    const st = fs.statSync(path.join(root, '.studio', 'locks', 'land.lock'));
    return now - st.mtimeMs < LAND_LOCK_STALE_MS;
  } catch (err) {
    if (err.code === 'ENOENT') return false;
    throw err;
  }
}

/** The store with its writes counted per table: { store, rows }. */
export function countingStore(store) {
  const rows = {};
  const add = (t, n) => { rows[t] = (rows[t] || 0) + n; };
  const wrapped = Object.create(store);
  for (const k of WRITES) {
    wrapped[k] = (table, ...a) => {
      add(table, k === 'putMany' ? [...(a[0] || [])].length : 1);
      return store[k](table, ...a);
    };
  }
  return { store: wrapped, rows, total: () => Object.values(rows).reduce((s, n) => s + n, 0) };
}

/** Lines not yet read, over the event files and spools of `root` (from each file's cursor to its end). */
export function backlogLines(root, store, { env = process.env, now = Date.now() } = {}) {
  let n = 0;
  const files = [...eventFiles(root, env), ...spoolFiles(root, { now }).map((s) => s.file)];
  for (const f of files) {
    const id = fileIdentity(f);
    if (!id) continue;
    n += newlinesFrom(f, store.cursor(id));
  }
  return n;
}

function newlinesFrom(file, from) {
  const fd = fs.openSync(file, 'r');
  try {
    const buf = Buffer.allocUnsafe(256 * 1024);
    let pos = from;
    let n = 0;
    for (;;) {
      const got = fs.readSync(fd, buf, 0, buf.length, pos);
      if (got <= 0) return n;
      for (let i = buf.indexOf(10, 0); i !== -1 && i < got; i = buf.indexOf(10, i + 1)) n += 1;
      pos += got;
    }
  } finally { fs.closeSync(fd); }
}

/**
 * One tick: { ok, ran, rows, ms, backlogLines, backend, stopped, bad, why }. ok false: it failed (said, retried next
 * tick). deps (tests): { game, clock() -> ms, signal, warn, backend, landBusy }.
 */
export async function statsTick(root, { now = Date.now(), env = process.env, deps = {} } = {}) {
  const warn = deps.warn || ((m) => console.error(m));
  const cfg = tickConfig(deps.game || readJson(path.join(root, 'studio', 'game.json'), {}) || {});
  if (!cfg.on) return { ok: true, ran: false, why: cfg.why };
  const clock = deps.clock || (() => Date.now());
  let store = null;
  try {
    if ((deps.landBusy || landBusy)(root, now)) return { ok: true, ran: false, why: 'a land run holds the land lock: next tick' };
    const t0 = clock();
    store = await openStats(root, { backend: deps.backend });
    const c = countingStore(store);
    const stop = () => c.total() >= cfg.maxRows || clock() - t0 >= cfg.maxMs;
    const last = Number(store.meta('tick.rollup_at')) || 0;
    const rollup = now - last >= cfg.rollupMin * 60000;
    const r = await ingest(root, { now, env, store: c.store, stop, rollup });
    if (rollup && !r.stopped) store.setMeta('tick.rollup_at', String(now));
    const out = { ok: true, ran: true, rows: c.rows, ms: Math.max(0, clock() - t0), backlogLines: backlogLines(root, store, { env, now }),
      backend: store.kind, stopped: Boolean(r.stopped), bad: r.bad || {} };
    const badN = Object.values(out.bad).reduce((s, n) => s + n, 0);
    if (badN) warn(`[stats] tick: ${badN} line(s) did not parse and were skipped (${JSON.stringify(out.bad)})`);
    if (c.total() > 0) {
      (deps.signal || signalImpl)('stats_tick_rows', { rows: c.rows, ms: out.ms, backlogLines: out.backlogLines,
        backend: out.backend, stopped: out.stopped, bad: out.bad }, { agent: 'supervisor',
        msg: `stats tick: ${c.total()} row(s) in ${out.ms} ms, ${out.backlogLines} line(s) left` });
    }
    return out;
  } catch (err) {
    warn(`[stats] tick failed (${err.message}): the next tick tries again`);
    return { ok: false, ran: true, why: err.message };
  } finally {
    if (store) { try { store.close(); } catch (err) { warn(`[stats] closing the store failed: ${err.message}`); } }
  }
}
