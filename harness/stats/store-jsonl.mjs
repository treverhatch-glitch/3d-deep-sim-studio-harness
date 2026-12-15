/**
 * harness/stats/store-jsonl.mjs — the stats store's fallback backend for a Node without node:sqlite: one JSONL file per
 * table under `.studio/stats/`, plus meta.json, cursors.json and ids.json. Same interface as store-sqlite.mjs. Files are
 * read line by line in 64 KB chunks; rewrites (upsert, prune) go through a temp file and an atomic rename.
 */
import fs from 'node:fs';
import path from 'node:path';
import { readJson, writeJson, writeAtomic } from '../fsafe.mjs';
import { TABLES, COMMON } from './schema.mjs';

// 64 KB reads: a decoded chunk stays a small string (a 1 MB one sits in the large-object heap until a full GC).
const CHUNK = 64 * 1024;

/** Every parsed row of a JSONL file, oldest first, read in 64 KB chunks. A line that does not parse is skipped. */
export function* jsonlRows(file) {
  let fd;
  try { fd = fs.openSync(file, 'r'); } catch { return; }
  try {
    const buf = Buffer.allocUnsafe(CHUNK);
    let rest = '';
    for (;;) {
      const n = fs.readSync(fd, buf, 0, CHUNK, null);
      if (n <= 0) break;
      const text = rest + buf.toString('utf8', 0, n);
      const lines = text.split('\n');
      rest = lines.pop();
      for (const l of lines) { if (l.trim()) { try { yield JSON.parse(l); } catch { /* torn line */ } } }
    }
    if (rest.trim()) { try { yield JSON.parse(rest); } catch { /* torn line */ } }
  } finally { fs.closeSync(fd); }
}

const matches = (row, { where = {}, since = null, until = null } = {}) => {
  for (const [k, v] of Object.entries(where || {})) {
    if (v === null || v === undefined) { if (row[k] !== null && row[k] !== undefined) return false; } else if (row[k] !== v) return false;
  }
  if (since && !(row.ts >= String(since))) return false;
  if (until && !(row.ts < String(until))) return false;
  return true;
};

const cmp = (a, b) => (a === b ? 0 : a === null || a === undefined ? -1 : b === null || b === undefined ? 1 : a < b ? -1 : 1);

/** Cursors and meta as two small JSON files (cursors.json, meta.json), written atomically. */
function smallFiles(dir) {
  const metaFile = path.join(dir, 'meta.json');
  const cursorFile = path.join(dir, 'cursors.json');
  return {
    getCursor(fileId) { const c = (readJson(cursorFile, {}) || {})[fileId]; return c ? { file_id: fileId, ...c } : null; },
    setCursor(fileId, c) {
      const all = readJson(cursorFile, {}) || {};
      all[fileId] = { name: c.name ?? null, offset: c.offset ?? 0, size: c.size ?? null, updated_at: c.updated_at ?? null };
      writeJson(cursorFile, all);
    },
    allCursors() { return Object.entries(readJson(cursorFile, {}) || {}).map(([file_id, c]) => ({ file_id, ...c })); },
    getMeta(key) { const v = (readJson(metaFile, {}) || {})[String(key)]; return v === undefined ? null : v; },
    setMeta(key, value) {
      const all = readJson(metaFile, {}) || {};
      all[String(key)] = value === null || value === undefined ? null : String(value);
      writeJson(metaFile, all);
    },
  };
}

/**
 * Opens the JSONL store under `<stateDir>/stats`. A table is read once, on first use, and kept in memory for the life of
 * the store; an insert appends its rows and an update appends the row's new version (the last line of an id wins when
 * the file is read). Pruning rewrites a table compactly.
 */
export function openJsonlBackend(stateDir) {
  const dir = path.join(stateDir, 'stats');
  fs.mkdirSync(dir, { recursive: true });
  const file = (t) => path.join(dir, `${t}.jsonl`);
  const idFile = path.join(dir, 'ids.json');
  const tables = new Map();
  const load = (t) => {
    if (!tables.has(t)) {
      const byId = new Map();
      for (const r of jsonlRows(file(t))) if (r && Number.isFinite(r.id)) { byId.delete(r.id); byId.set(r.id, r); }
      tables.set(t, byId);
    }
    return tables.get(t);
  };
  const known = (table, row) => {
    const out = {};
    for (const c of Object.keys({ ...COMMON, ...TABLES[table] })) out[c] = row[c] === undefined ? null : row[c];
    return out;
  };
  const append = (t, rows) => fs.appendFileSync(file(t), rows.map((r) => `${JSON.stringify(r)}\n`).join(''));
  const backend = {
    kind: 'jsonl',
    transaction(fn) { return fn(); },
    insert(table, rows) {
      if (!rows.length) return;
      const t = load(table);
      const ids = readJson(idFile, {}) || {};
      let next = Number(ids[table] || 0);
      for (const k of t.keys()) if (k > next) next = k;
      const out = rows.map((r) => ({ id: ++next, ...known(table, r) }));
      append(table, out);
      for (const r of out) t.set(r.id, r);
      ids[table] = next;
      writeJson(idFile, ids);
    },
    update(table, id, patch) {
      const t = load(table);
      const hit = t.get(id);
      if (!hit) return;
      const cols = { ...COMMON, ...TABLES[table] };
      for (const k of Object.keys(patch)) if (k !== 'id' && k in cols) hit[k] = patch[k] === undefined ? null : patch[k];
      append(table, [hit]);
    },
    upsert(table, keys, row) {
      let hit = null;
      for (const r of load(table).values()) if (keys.every((k) => (r[k] ?? null) === (row[k] ?? null))) { hit = r; break; }
      if (!hit) return backend.insert(table, [row]);
      const patch = Object.fromEntries(Object.entries(row).filter(([k]) => !keys.includes(k)));
      return backend.update(table, hit.id, patch);
    },
    select(table, { where, since, until, order = 'ts', desc = false, limit = 0 } = {}) {
      const out = [];
      for (const r of load(table).values()) if (matches(r, { where, since, until })) out.push({ ...r });
      const key = order || 'id';
      out.sort((a, b) => cmp(a[key], b[key]) || a.id - b.id);
      if (desc) out.reverse();
      return Number(limit) > 0 ? out.slice(0, Math.floor(Number(limit))) : out;
    },
    count(table, filter = {}) {
      let n = 0;
      for (const r of load(table).values()) if (matches(r, filter)) n++;
      return n;
    },
    deleteBefore(table, cutoff) {
      const t = load(table);
      let dropped = 0;
      for (const [id, r] of t) if (r.ts && r.ts < cutoff) { t.delete(id); dropped++; }
      if (dropped || fs.existsSync(file(table))) writeAtomic(file(table), [...t.values()].map((r) => `${JSON.stringify(r)}\n`).join(''));
    },
    ...smallFiles(dir),
    close() { tables.clear(); },
  };
  return backend;
}
