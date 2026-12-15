/**
 * harness/stats/store-sqlite.mjs — the stats store's SQLite backend (`.studio/stats.db`): WAL journal, a 5 s busy
 * timeout, tables made from schema.mjs and missing columns added in place. Serves the small backend interface that
 * store.mjs wraps into the public store API.
 */
import fs from 'node:fs';
import path from 'node:path';
import { ddl, TABLES, COMMON, quoteCol } from './schema.mjs';

/** WHERE text and values for a filter { where, since, until }. */
function whereSql({ where = {}, since = null, until = null } = {}) {
  const parts = [];
  const vals = [];
  for (const [k, v] of Object.entries(where || {})) {
    if (v === null || v === undefined) parts.push(`${quoteCol(k)} IS NULL`);
    else { parts.push(`${quoteCol(k)} = ?`); vals.push(v); }
  }
  if (since) { parts.push('ts >= ?'); vals.push(String(since)); }
  if (until) { parts.push('ts < ?'); vals.push(String(until)); }
  return { sql: parts.length ? ` WHERE ${parts.join(' AND ')}` : '', vals };
}

const setSql = (table, cols) => `UPDATE ${table} SET ${cols.map((c) => `${quoteCol(c)} = ?`).join(', ')} WHERE id = ?`;

/** Adds columns schema.mjs names that an older stats.db lacks. */
function addMissingColumns(db) {
  for (const [name, cols] of Object.entries(TABLES)) {
    const have = new Set(db.prepare(`PRAGMA table_info(${name})`).all().map((r) => r.name));
    for (const [c, ty] of Object.entries({ ...COMMON, ...cols })) {
      if (!have.has(c)) db.exec(`ALTER TABLE ${name} ADD COLUMN ${quoteCol(c)} ${ty}`);
    }
  }
}

/** Opens (or makes) the stats database under `stateDir` with the given node:sqlite module. */
export function openSqliteBackend(sqlite, stateDir) {
  fs.mkdirSync(stateDir, { recursive: true });
  const db = new sqlite.DatabaseSync(path.join(stateDir, 'stats.db'));
  db.exec('PRAGMA busy_timeout=5000');
  db.exec('PRAGMA journal_mode=WAL');
  for (const s of ddl()) db.exec(s);
  addMissingColumns(db);
  const stmts = new Map();
  const prep = (sql) => { if (!stmts.has(sql)) stmts.set(sql, db.prepare(sql)); return stmts.get(sql); };
  let depth = 0;
  const plain = (r) => (r ? { ...r } : r);
  const known = (table, row) => Object.keys(row).filter((k) => k !== 'id' && k in { ...COMMON, ...TABLES[table] });
  const insertOne = (table, row) => {
    const cols = known(table, row);
    if (!cols.length) return;
    prep(`INSERT INTO ${table} (${cols.map(quoteCol).join(', ')}) VALUES (${cols.map(() => '?').join(', ')})`)
      .run(...cols.map((c) => row[c]));
  };
  const backend = {
    kind: 'sqlite',
    transaction(fn) {
      if (depth > 0) return fn();
      depth++;
      db.exec('BEGIN IMMEDIATE');
      try { const out = fn(); db.exec('COMMIT'); return out; } catch (e) {
        try { db.exec('ROLLBACK'); } catch { /* already gone */ }
        throw e;
      } finally { depth--; }
    },
    insert(table, rows) { backend.transaction(() => { for (const r of rows) insertOne(table, r); }); },
    upsert(table, keys, row) {
      backend.transaction(() => {
        const w = whereSql({ where: Object.fromEntries(keys.map((k) => [k, row[k] ?? null])) });
        const hit = prep(`SELECT id FROM ${table}${w.sql} ORDER BY id LIMIT 1`).get(...w.vals);
        if (!hit) return insertOne(table, row);
        const cols = known(table, row).filter((c) => !keys.includes(c));
        if (cols.length) prep(setSql(table, cols)).run(...cols.map((c) => row[c]), hit.id);
      });
    },
    update(table, id, patch) {
      const cols = known(table, patch);
      if (!cols.length) return;
      prep(setSql(table, cols)).run(...cols.map((c) => patch[c]), id);
    },
    select(table, { where, since, until, order = 'ts', desc = false, limit = 0 } = {}) {
      const w = whereSql({ where, since, until });
      const dir = desc ? 'DESC' : 'ASC';
      const ord = order && order in { id: 1, ...COMMON, ...TABLES[table] } ? `${quoteCol(order)} ${dir}, id ${dir}` : 'id';
      const lim = Number(limit) > 0 ? ` LIMIT ${Math.floor(Number(limit))}` : '';
      return prep(`SELECT * FROM ${table}${w.sql} ORDER BY ${ord}${lim}`).all(...w.vals).map(plain);
    },
    count(table, filter = {}) {
      const w = whereSql(filter);
      return Number(prep(`SELECT COUNT(*) AS n FROM ${table}${w.sql}`).get(...w.vals).n);
    },
    deleteBefore(table, cutoff) { prep(`DELETE FROM ${table} WHERE ts < ?`).run(cutoff); },
    getCursor(fileId) { return plain(prep('SELECT * FROM cursors WHERE file_id = ?').get(fileId)) || null; },
    setCursor(fileId, c) {
      prep('INSERT INTO cursors (file_id, name, "offset", size, updated_at) VALUES (?, ?, ?, ?, ?) ON CONFLICT(file_id) DO UPDATE SET '
        + 'name = excluded.name, "offset" = excluded."offset", size = excluded.size, updated_at = excluded.updated_at')
        .run(fileId, c.name ?? null, c.offset ?? 0, c.size ?? null, c.updated_at ?? null);
    },
    allCursors() { return prep('SELECT * FROM cursors').all().map(plain); },
    getMeta(key) { const r = prep('SELECT value FROM meta WHERE key = ?').get(String(key)); return r ? r.value : null; },
    setMeta(key, value) {
      const v = value === null || value === undefined ? null : String(value);
      prep('INSERT INTO meta (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value').run(String(key), v);
    },
    close() { stmts.clear(); try { db.close(); } catch { /* already closed */ } },
  };
  return backend;
}
