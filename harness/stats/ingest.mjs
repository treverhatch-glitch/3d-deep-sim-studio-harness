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
  try { ev = JSON.parse(line); } catch { return; }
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
  try { row = JSON.parse(line); } catch { return; }
  if (!row || typeof row !== 'object') return;
  if (kind === 'job_stamps') cx.stamp(row);
  else if (TABLES[kind]) cx.add(kind, [row]);
}

/** Drains events and spools into the store, then rollups and pruning. Returns counts. */
export async function ingest(root, { now = Date.now(), store: given = null, backend, env = process.env } = {}) {
  if (!statsOn(root)) return { skipped: 'stats is off (studio/game.json "stats": false)' };
  const store = given || await openStats(root, { backend });
  try {
    if (!store.meta('studio_id')) {
      const g = readJson(path.join(root, 'studio', 'game.json'), {}) || {};
      if (g.cartridge) store.setMeta('studio_id', String(g.cartridge));
    }
    const cx = context(store);
    let events = 0;
    let spooled = 0;
    for (const f of eventFiles(root, env)) {
      events += drainFile(store, f, (lines) => { for (const l of lines) onEvent(l, cx, store); cx.flush(); }, { keep: mappedType }).lines;
    }
    for (const s of spoolFiles(root, { now })) {
      const r = drainFile(store, s.file, (lines) => { for (const l of lines) onSpool(s.kind, l, cx); cx.flush(); });
      spooled += r.lines;
      if (s.rolled) removeIfDrained(s.file, r, now);
    }
    const rollups = store.rollup({ now });
    store.prune({ now });
    return { events, spooled, rollups, backend: store.kind };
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
