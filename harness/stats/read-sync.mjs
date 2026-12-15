/**
 * harness/stats/read-sync.mjs — a synchronous, read-side view of the stats logbook for code that cannot await (the start
 * gate, the launcher's routing). It opens the store openStats would use (SQLite when node:sqlite loads and stats.db
 * exists, else the JSONL files), and gives null when the studio has no logbook yet or `"stats": false` is set: callers
 * treat null as missing telemetry, never as zero.
 */
import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';
import { statsStateDir } from './store.mjs';
import { statsOn } from './spool.mjs';
import { openSqliteBackend } from './store-sqlite.mjs';
import { openJsonlBackend } from './store-jsonl.mjs';

let sqliteMod;

/** node:sqlite loaded synchronously (its ExperimentalWarning held back as harness/stats/sqlite.mjs does), or null. */
function sqliteSync() {
  if (sqliteMod !== undefined) return sqliteMod;
  const real = process.emitWarning;
  process.emitWarning = function emitWarning(w, type, ...rest) {
    const name = typeof type === 'string' ? type : type?.type || w?.name || '';
    if (name === 'ExperimentalWarning' && /sqlite/i.test(String(w?.message || w))) return undefined;
    return real.call(process, w, type, ...rest);
  };
  try {
    const mod = createRequire(import.meta.url)('node:sqlite');
    sqliteMod = mod && typeof mod.DatabaseSync === 'function' ? mod : null;
  } catch { sqliteMod = null; } finally { process.emitWarning = real; }
  return sqliteMod;
}

/** { kind, rows(table, opts), meta(key), close() } over the logbook of `root`, or null (none yet, or stats off). */
export function openStatsReader(root) {
  try {
    if (!statsOn(root)) return null;
    const dir = statsStateDir(root);
    const sqlite = sqliteSync();
    let be = null;
    if (sqlite && fs.existsSync(path.join(dir, 'stats.db'))) be = openSqliteBackend(sqlite, dir);
    else if (!sqlite && fs.existsSync(path.join(dir, 'stats'))) be = openJsonlBackend(dir);
    if (!be) return null;
    return {
      kind: be.kind,
      rows: (table, opts = {}) => be.select(table, opts),
      meta: (key) => be.getMeta(key),
      close: () => be.close(),
    };
  } catch { return null; }
}
