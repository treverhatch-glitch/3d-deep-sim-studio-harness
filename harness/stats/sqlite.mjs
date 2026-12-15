/**
 * harness/stats/sqlite.mjs — loads Node's built-in SQLite module (node:sqlite) for the stats logbook, or gives null
 * when this Node has none. While it loads, only Node's ExperimentalWarning about SQLite is held back: process.emitWarning
 * is wrapped for the duration of the import and restored after, so every other warning still reaches stderr.
 */
let cached;

const isSqliteWarning = (warning, type) => {
  const name = typeof type === 'string' ? type : type?.type || warning?.name || '';
  const text = typeof warning === 'string' ? warning : warning?.message || '';
  return name === 'ExperimentalWarning' && /sqlite/i.test(text);
};

/** The node:sqlite module, or null. The result is kept for the life of the process. */
export async function loadSqlite() {
  if (cached !== undefined) return cached;
  const real = process.emitWarning;
  process.emitWarning = function emitWarning(warning, type, ...rest) {
    if (isSqliteWarning(warning, type)) return undefined;
    return real.call(process, warning, type, ...rest);
  };
  try {
    const mod = await import('node:sqlite');
    cached = mod && typeof mod.DatabaseSync === 'function' ? mod : null;
  } catch {
    cached = null;
  } finally {
    process.emitWarning = real;
  }
  return cached;
}
