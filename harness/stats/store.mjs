/**
 * harness/stats/store.mjs — the stats logbook's store: `openStats(root, { backend })` gives one API over SQLite
 * (`.studio/stats.db`, node:sqlite) or, when SQLite cannot be loaded or `backend: 'jsonl'` is asked, JSONL files under
 * `.studio/stats/`. Rows keep only the table's columns; a missing column is NULL. The common columns (studio_id, engine,
 * harness_version, schema_version, trace_id) come from the row, else from store meta, else package.json's version.
 * Deterministic and local: no model, no network, no child process (llmCalls is 0 by construction).
 */
import fs from 'node:fs';
import path from 'node:path';
import { boardRoot } from '../event.mjs';
import { loadSqlite } from './sqlite.mjs';
import { SCHEMA_VERSION, TABLES, COMMON, KEEP_FOREVER } from './schema.mjs';
import { openSqliteBackend } from './store-sqlite.mjs';
import { openJsonlBackend } from './store-jsonl.mjs';
import { rollupInto } from './store-rollup.mjs';

export const llmCalls = 0;

/** The `.studio` folder the stats of `root` live in (a lane copy's are the main checkout's). */
export const statsStateDir = (root) => path.join(boardRoot(root), '.studio');

function packageVersion(root) {
  try { return String(JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8')).version || '') || null; } catch { return null; }
}

/** A column value as the store keeps it: booleans as 1/0, objects as JSON text, non-finite numbers and undefined as NULL. */
function cell(v) {
  if (v === undefined || v === null) return null;
  if (typeof v === 'boolean') return v ? 1 : 0;
  if (typeof v === 'number') return Number.isFinite(v) ? v : null;
  if (typeof v === 'bigint') return Number(v);
  if (typeof v === 'object') return JSON.stringify(v);
  return v;
}

/** Opens the stats store of `root`. backend: undefined (SQLite when it loads, else JSONL), 'sqlite' or 'jsonl'. */
export async function openStats(root, { backend } = {}) {
  const stateDir = statsStateDir(root);
  let be = null;
  if (backend !== 'jsonl') {
    const sqlite = await loadSqlite();
    if (sqlite) be = openSqliteBackend(sqlite, stateDir);
    else if (backend === 'sqlite') throw new Error('stats: node:sqlite is not available in this Node');
  }
  if (!be) be = openJsonlBackend(stateDir);
  const version = packageVersion(root);
  const metaCache = new Map();
  const metaOf = (k) => { if (!metaCache.has(k)) metaCache.set(k, be.getMeta(k)); return metaCache.get(k); };
  const known = (table) => {
    if (!TABLES[table]) throw new Error(`stats: no table ${table}`);
    return { ...COMMON, ...TABLES[table] };
  };
  const normal = (table, row = {}) => {
    const cols = known(table);
    const out = {};
    for (const c of Object.keys(cols)) if (c in row) out[c] = cell(row[c]);
    out.ts = out.ts || new Date().toISOString();
    out.schema_version = SCHEMA_VERSION;
    out.harness_version = out.harness_version || metaOf('harness_version') || version;
    for (const c of ['studio_id', 'engine', 'trace_id']) out[c] = out[c] ?? metaOf(c) ?? null;
    return out;
  };
  const store = {
    kind: be.kind,
    put(table, row) { be.insert(table, [normal(table, row)]); },
    putMany(table, rows) { const list = [...(rows || [])].map((r) => normal(table, r)); if (list.length) be.insert(table, list); },
    upsert(table, keys, row) { be.upsert(table, keys, normal(table, row)); },
    update(table, id, patch) {
      const cols = known(table);
      const out = {};
      for (const [k, v] of Object.entries(patch || {})) if (k in cols) out[k] = cell(v);
      be.update(table, Number(id), out);
    },
    rows(table, opts = {}) { known(table); return be.select(table, opts); },
    count(table, opts = {}) { known(table); return be.count(table, opts); },
    cursor(fileId) { const c = be.getCursor(String(fileId)); return c ? Number(c.offset) || 0 : 0; },
    cursorInfo(fileId) { return be.getCursor(String(fileId)); },
    cursors() { return be.allCursors(); },
    setCursor(fileId, { name = null, offset = 0, size = null } = {}) {
      be.setCursor(String(fileId), { name, offset, size, updated_at: new Date().toISOString() });
    },
    meta(key) { return be.getMeta(key); },
    setMeta(key, value) { metaCache.delete(key); be.setMeta(key, value); },
    transaction(fn) { return be.transaction(fn); },
    prune({ now = Date.now(), rawDays = 30 } = {}) {
      const cutoff = pruneCutoff(now, rawDays);
      be.transaction(() => { for (const t of Object.keys(TABLES)) if (!KEEP_FOREVER.includes(t)) be.deleteBefore(t, cutoff); });
      return cutoff;
    },
    rollup({ now = Date.now(), rawDays = 30 } = {}) { return rollupInto(store, { now, from: pruneCutoff(now, rawDays) }); },
    close() { be.close(); },
  };
  return store;
}

/** The start (UTC midnight, ISO) of the oldest day whose raw rows are kept: whole days, `rawDays` back from `now`. */
export function pruneCutoff(now, rawDays = 30) {
  const d = new Date(typeof now === 'number' ? now : Date.parse(now));
  d.setUTCHours(0, 0, 0, 0);
  d.setUTCDate(d.getUTCDate() - Math.max(1, Number(rawDays) || 30) + 1);
  return d.toISOString();
}
