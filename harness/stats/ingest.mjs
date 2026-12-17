/**
 * harness/stats/ingest.mjs — `ingest(root, { now })` drains the studio's event files (rotated ones in name order, then the
 * live one) and the stats spools into the store, then writes the rollups and prunes raw rows older than 30 days. Each
 * file is read from its cursor in 1 MB chunks; a chunk's rows and the cursor move are one transaction, so running it
 * twice adds nothing. Which event gives which row is in ingest-map.mjs. With `"stats": false` it does nothing.
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { readJson } from '../fsafe.mjs';
import { openStats } from './store.mjs';
import { eventFiles, drainFile } from './cursor.mjs';
import { spoolFiles, statsOn } from './spool.mjs';
import { TABLES } from './schema.mjs';
import { EVENT_MAP, sessionEndRow, sessionStartRow } from './ingest-map.mjs';

const ROLLED_SPOOL_GRACE_MS = 60000;
const dropNulls = (o) => Object.fromEntries(Object.entries(o).filter(([, v]) => v !== null && v !== undefined));

/** The ingest context the map's apply() entries use: row buffers, and lookups of earlier rows. */
function context(store) {
  const buf = new Map();
  const flush = () => { for (const [t, rows] of buf) if (rows.length) store.putMany(t, rows); buf.clear(); };
  const latest = (table, where) => store.rows(table, { where, order: 'id', desc: true, limit: 1 })[0] || null;
  const cx = {
    add(table, rows) { if (!buf.has(table)) buf.set(table, []); buf.get(table).push(...rows); },
    flush,
    trainEnd(row) {
      flush();
      const { started_at_guess: guess, ...rest } = row;
      const had = latest('trains', { train_id: row.train_id });
      if (had) store.update('trains', had.id, { ...dropNulls(rest), ...(had.started_at || !guess ? {} : { started_at: guess }) });
      else store.put('trains', { ...rest, started_at: guess || null });
    },
    stamp({ ts, task, train_id = null, verified_outcome, fail_category = null }) {
      if (!task || !verified_outcome) return;
      flush();
      const open = latest('job_records', { task, verified_outcome: null });
      if (open) return store.update('job_records', open.id, { verified_outcome, fail_category, train_id: train_id ?? open.train_id });
      const last = latest('job_records', { task });
      if (last && last.verified_outcome === verified_outcome && (last.train_id ?? null) === (train_id ?? null)) return;
      store.put('job_records', { ts, task, train_id, verified_outcome, fail_category });
    },
    // A task's tier and size points (task.added), kept in store meta so a later tick's lane rows find them.
    taskFacts(task, facts) { if (task && facts?.task_tier) store.setMeta(`facts.${task}`, JSON.stringify(facts)); },
    factsOf(task) {
      let f = null;
      try { f = task ? JSON.parse(store.meta(`facts.${task}`) || 'null') : null; } catch (err) {
        cx.bad.facts = (cx.bad.facts || 0) + 1;
        void err;
      }
      return f && typeof f === 'object' ? dropNulls({ task_tier: f.task_tier, size_points: f.size_points }) : {};
    },
    // A handed-back lane's red: the train's uncategorised red row of that train (this task's or no task's) gets the
    // category and the task; with none, the drop is its own red row. A drop that is no red (category null) adds nothing.
    ownRed(row) {
      if (!row.fail_category || !row.task) return;
      flush();
      const open = store.rows('reds', { where: { train_id: row.train_id, fail_category: null }, order: 'id', desc: true })
        .find((r) => !r.task || r.task === row.task);
      if (open) store.update('reds', open.id, { fail_category: row.fail_category, task: row.task });
      else store.put('reds', row);
    },
    bad: {},
    sessionStart(ev) { flush(); store.put('sessions', sessionStartRow(ev)); },
    sessionEnd(ev) {
      flush();
      const end = sessionEndRow(ev);
      const open = end.agent ? latest('sessions', { agent: end.agent, ended_at: null }) : null;
      const started = open?.started_at || ev.meta?.startedAt || null;
      const minutes = started ? Math.round(((Date.parse(end.ended_at) - Date.parse(started)) / 60000) * 100) / 100 : null;
      const row = { ...end, minutes: Number.isFinite(minutes) ? minutes : null };
      if (open) store.update('sessions', open.id, dropNulls(row));
      else store.put('sessions', { ...row, started_at: started });
      const note = cx.takeNote(end.agent);
      store.put('job_records', { ts: ev.ts, agent: end.agent, task: end.task, role: end.role, narrative: note,
        verified_outcome: null, fail_category: null });
    },
    note(agent, text, ts) { if (agent && text) store.setMeta(`note.${agent}`, JSON.stringify({ text, ts })); },
    takeNote(agent) {
      if (!agent) return null;
      let n = null;
      try { n = JSON.parse(store.meta(`note.${agent}`) || 'null'); } catch { n = null; }
      if (n) store.setMeta(`note.${agent}`, null);
      return n?.text ? String(n.text).slice(0, 280) : null;
    },
  };
  return cx;
}

// Verdicts by the bytes of a type already seen, so a line costs no string: hash -> [{ bytes, keep }].
const typeSeen = new Map();
const TYPE_KEY = Buffer.from('"type":"');

/** Picks an event line by its "type" before decoding it: only types some EVENT_MAP entry maps are read. */
function mappedType(buf, s, e) {
  const i = buf.indexOf(TYPE_KEY, s);
  if (i === -1 || i >= e) return false;
  const j = buf.indexOf(34, i + 8);
  if (j === -1 || j >= e) return false;
  let h = j - i;
  for (let k = i + 8; k < j; k++) h = (Math.imul(h, 31) + buf[k]) | 0;
  let hits = typeSeen.get(h &= 0x3fffffff);
  for (let k = 0; hits && k < hits.length; k++) {
    const x = hits[k];
    if (x.bytes.length === j - i - 8 && x.bytes.compare(buf, i + 8, j) === 0) return x.keep;
  }
  const type = buf.toString('latin1', i + 8, j);
  const keep = EVENT_MAP.some((m) => m.type.test(type));
  if (!hits) typeSeen.set(h, hits = []);
  if (typeSeen.size < 4096) hits.push({ bytes: Buffer.from(buf.subarray(i + 8, j)), keep });
  return keep;
}

/** Applies one event line through EVENT_MAP. */
function onEvent(line, cx, store) {
  let ev;
  try { ev = JSON.parse(line); } catch (err) { cx.bad.events = (cx.bad.events || 0) + 1; void err; return; }
  if (!ev || typeof ev.type !== 'string') return;
  for (const m of EVENT_MAP) {
    if (!m.type.test(ev.type)) continue;
    if (m.apply) { m.apply(ev, cx); continue; }
    const rows = m.rows(ev) || [];
    if (!rows.length) continue;
    if (m.upsert) { cx.flush(); for (const r of rows) store.upsert(m.table, m.upsert, r); } else cx.add(m.table, rows);
  }
}

/** Applies one spool line: a table row as written, or a job stamp. */
function onSpool(kind, line, cx) {
  let row;
  try { row = JSON.parse(line); } catch (err) { row = null; void err; }
  if (!row || typeof row !== 'object' || Array.isArray(row)) { cx.bad[`spool-${kind}`] = (cx.bad[`spool-${kind}`] || 0) + 1; return; }
  if (kind === 'job_stamps') cx.stamp(row);
  else if (TABLES[kind]) cx.add(kind, [row]);
}

/**
 * Drains spools and events into the store, then rollups and pruning. Returns counts. Spools go first, except job stamps
 * (they mark rows events make), so a train's red row is in before the drop that categorises it. stop(), when given,
 * ends the drain between lines (the rest waits for the next run; no rollup then); rollup: false skips the rollups.
 * bad: lines that did not parse, by source (counted, never applied).
 */
export async function ingest(root, { now = Date.now(), store: given = null, backend, env = process.env, stop = null, rollup = true } = {}) {
  if (!statsOn(root)) return { skipped: 'stats is off (studio/game.json "stats": false)' };
  const store = given || await openStats(root, { backend });
  try {
    if (!store.meta('studio_id')) {
      const g = readJson(path.join(root, 'studio', 'game.json'), {}) || {};
      if (g.cartridge) store.setMeta('studio_id', String(g.cartridge));
    }
    const cx = context(store);
    const out = { events: 0, spooled: 0, stopped: false };
    const spools = spoolFiles(root, { now });
    const drainSpool = (s) => {
      const r = drainFile(store, s.file, (lines) => { for (const l of lines) onSpool(s.kind, l, cx); cx.flush(); }, { stop });
      out.spooled += r.lines;
      if (s.rolled) removeIfDrained(s.file, r, now);
      return r.stopped;
    };
    const drainEvents = (f) => drainFile(store, f, (lines) => { for (const l of lines) onEvent(l, cx, store); cx.flush(); },
      { keep: mappedType, stop });
    out.stopped = spools.filter((s) => s.kind !== 'job_stamps').some(drainSpool);
    for (const f of out.stopped ? [] : eventFiles(root, env)) {
      const r = drainEvents(f);
      out.events += r.lines;
      if (r.stopped) { out.stopped = true; break; }
    }
    if (!out.stopped) out.stopped = spools.filter((s) => s.kind === 'job_stamps').some(drainSpool);
    const rollups = rollup && !out.stopped ? store.rollup({ now }) : null;
    if (rollup && !out.stopped) store.prune({ now });
    return { ...out, rollups, bad: cx.bad, backend: store.kind };
  } finally { if (!given) store.close(); }
}

/** A rolled spool read to its end and untouched for a minute is removed (late appenders get that minute). */
function removeIfDrained(file, r, now) {
  try {
    const st = fs.statSync(file);
    if (r.to >= st.size && now - st.mtimeMs > ROLLED_SPOOL_GRACE_MS) fs.rmSync(file, { force: true });
  } catch { /* gone already */ }
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  ingest(process.cwd()).then((r) => console.log(JSON.stringify(r)))
    .catch((e) => { console.error(`[stats] ingest failed: ${e.message}`); process.exitCode = 1; });
}
