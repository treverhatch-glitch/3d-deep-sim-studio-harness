/**
 * harness/stats/store-jsonl.mjs — the stats store's fallback backend for a Node without node:sqlite: one JSONL file per
 * table under `.studio/stats/`, plus meta.json, cursors.json and ids.json. Same interface as store-sqlite.mjs. Files are
 * read line by line in 64 KB chunks; rewrites (upsert, prune) go through a temp file and an atomic rename.
 */
import fs from 'node:fs';
import path from 'node:path';
import { StringDecoder } from 'node:string_decoder';
import { readJson, withFileLock, writeJson, writeAtomic } from '../fsafe.mjs';
import { TABLES, COMMON } from './schema.mjs';

// 64 KB reads: a decoded chunk stays a small string (a 1 MB one sits in the large-object heap until a full GC).
const CHUNK = 64 * 1024;

/** Every parsed row of a JSONL file, oldest first, read in 64 KB chunks. A line that does not parse is skipped. */
export function* jsonlRows(file) {
  let fd;
  try { fd = fs.openSync(file, 'r'); } catch { return; }
  try {
    const buf = Buffer.allocUnsafe(CHUNK);
    const dec = new StringDecoder('utf8');
    let rest = '';
    for (;;) {
      const n = fs.readSync(fd, buf, 0, CHUNK, null);
      if (n <= 0) break;
      const text = rest + dec.write(buf.subarray(0, n));
      const lines = text.split('\n');
      rest = lines.pop();
      for (const l of lines) { if (l.trim()) { try { yield JSON.parse(l); } catch { /* torn line */ } } }
    }
    rest += dec.end();
    if (rest.trim()) { try { yield JSON.parse(rest); } catch { /* torn line */ } }
  } finally { fs.closeSync(fd); }
}

// A filter is read once per query ({ pairs, since, until }), so matching a row makes no object.
const filterOf = ({ where = {}, since = null, until = null } = {}) => ({
  pairs: Object.entries(where || {}), since: since ? String(since) : null, until: until ? String(until) : null });
const matches = (row, f) => {
  for (let i = 0; i < f.pairs.length; i++) {
    const [k, v] = f.pairs[i];
    if (v === null || v === undefined) { if (row[k] !== null && row[k] !== undefined) return false; } else if (row[k] !== v) return false;
  }
  if (f.since && !(row.ts >= f.since)) return false;
  if (f.until && !(row.ts < f.until)) return false;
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

/** The rows of a loaded table (a Map by id) that a query asks for, as copies, in its order. */
function pick(t, { where, since, until, order = 'ts', desc = false, limit = 0 } = {}) {
  const f = filterOf({ where, since, until });
  const key = order || 'id';
  const before = (x, y) => { const c = cmp(x[key], y[key]) || x.id - y.id; return desc ? c > 0 : c < 0; };
  // One row asked for (the ingest's "latest" lookups): one pass, nothing collected and nothing sorted.
  if (Number(limit) === 1) {
    let best = null;
    t.forEach((r) => { if (matches(r, f) && (!best || before(r, best))) best = r; });
    return best ? [{ ...best }] : [];
  }
  const out = [];
  t.forEach((r) => { if (matches(r, f)) out.push(r); });
  out.sort((x, y) => (before(x, y) ? -1 : 1));
  return (Number(limit) > 0 ? out.slice(0, Math.floor(Number(limit))) : out).map((r) => ({ ...r }));
}

const ID_BLOCK = 256;

/**
 * Row ids from ids.json in blocks of 256, so an insert does not rewrite the file: take(table, n, maxOf) gives the first
 * of n new ids. The file holds the end of the block before any row is written, so a crash skips ids and never reuses
 * one; two processes take separate blocks. giveBack() (on close) returns the unused end of a block nobody took after.
 */
function idBlocks(idFile) {
  const mine = new Map();
  const lockOpts = { dir: path.dirname(idFile) };
  const reserve = (table, n, maxOf) => withFileLock('stats-ids', () => {
    const all = readJson(idFile, {}) || {};
    const from = Math.max(all[table] === undefined ? maxOf() : Number(all[table]) || 0, mine.get(table)?.top || 0);
    const b = { next: from + 1, top: from + Math.max(ID_BLOCK, n) };
    all[table] = b.top;
    writeJson(idFile, all);
    mine.set(table, b);
    return b;
  }, lockOpts);
  return {
    take(table, n, maxOf) {
      let b = mine.get(table);
      if (!b || b.next + n - 1 > b.top) b = reserve(table, n, maxOf);
      b.next += n;
      return b.next - n;
    },
    giveBack() {
      if (!mine.size) return;
      withFileLock('stats-ids', () => {
        const all = readJson(idFile, {}) || {};
        let changed = false;
        for (const [table, b] of mine) {
          if (Number(all[table]) === b.top && b.next - 1 < b.top) { all[table] = b.next - 1; changed = true; }
        }
        if (changed) writeJson(idFile, all);
      }, lockOpts);
      mine.clear();
    },
  };
}

const COLS = new Map();
const colsOf = (table) => { if (!COLS.has(table)) COLS.set(table, Object.keys({ ...COMMON, ...TABLES[table] })); return COLS.get(table); };
const known = (table, row) => { const out = {}; for (const c of colsOf(table)) out[c] = row[c] === undefined ? null : row[c]; return out; };

/**
 * Opens the JSONL store under `<stateDir>/stats`. A table is read once, on first use, and kept in memory for the life of
 * the store; an insert appends its rows and an update appends the row's new version (the last line of an id wins when
 * the file is read). A table only read for inserts is never loaded. Pruning rewrites a table that lost rows or holds
 * old versions.
 */
export function openJsonlBackend(stateDir) {
  const dir = path.join(stateDir, 'stats');
  fs.mkdirSync(dir, { recursive: true });
  const file = (t) => path.join(dir, `${t}.jsonl`);
  const ids = idBlocks(path.join(dir, 'ids.json'));
  const tables = new Map();
  const stale = new Map();
  const load = (t) => {
    if (!tables.has(t)) {
      const byId = new Map();
      let lines = 0;
      for (const r of jsonlRows(file(t))) if (r && Number.isFinite(r.id)) { lines++; byId.delete(r.id); byId.set(r.id, r); }
      tables.set(t, byId);
      stale.set(t, lines - byId.size);
    }
    return tables.get(t);
  };
  const append = (t, rows) => fs.appendFileSync(file(t), rows.map((r) => `${JSON.stringify(r)}\n`).join(''));
  const backend = {
    kind: 'jsonl',
    transaction(fn) { return fn(); },
    // An insert only appends: a table not read yet stays unread (its rows are not kept).
    insert(table, rows) {
      if (!rows.length) return;
      let next = ids.take(table, rows.length, () => { let m = 0; for (const k of load(table).keys()) if (k > m) m = k; return m; });
      const out = rows.map((r) => ({ id: next++, ...known(table, r) }));
      append(table, out);
      const t = tables.get(table);
      if (t) for (const r of out) t.set(r.id, r);
    },
    update(table, id, patch) {
      const t = load(table);
      const hit = t.get(id);
      if (!hit) return;
      const cols = { ...COMMON, ...TABLES[table] };
      for (const k of Object.keys(patch)) if (k !== 'id' && k in cols) hit[k] = patch[k] === undefined ? null : patch[k];
      append(table, [hit]);
      stale.set(table, (stale.get(table) || 0) + 1);
    },
    upsert(table, keys, row) {
      let hit = null;
      for (const r of load(table).values()) if (keys.every((k) => (r[k] ?? null) === (row[k] ?? null))) { hit = r; break; }
      if (!hit) return backend.insert(table, [row]);
      const patch = Object.fromEntries(Object.entries(row).filter(([k]) => !keys.includes(k)));
      return backend.update(table, hit.id, patch);
    },
    select(table, opts = {}) { return pick(load(table), opts); },
    count(table, filter = {}) {
      let n = 0;
      const f = filterOf(filter);
      for (const r of load(table).values()) if (matches(r, f)) n++;
      return n;
    },
    // Rewrites the file only when rows went or it holds old versions of a row: an untouched table costs no write.
    deleteBefore(table, cutoff) {
      const t = load(table);
      let dropped = 0;
      for (const [id, r] of t) if (r.ts && r.ts < cutoff) { t.delete(id); dropped++; }
      if (!dropped && !stale.get(table)) return;
      writeAtomic(file(table), [...t.values()].map((r) => `${JSON.stringify(r)}\n`).join(''));
      stale.set(table, 0);
    },
    ...smallFiles(dir),
    close() { ids.giveBack(); tables.clear(); stale.clear(); },
  };
  return backend;
}
