/**
 * harness/stats/store-rollup.mjs — daily and weekly rollup rows (rollups: period, day, metric, value) from the raw
 * tables: trains, end-to-end minutes median and p90, lanes landed, reds by fail_category, builder idle minutes waiting
 * on a train, peak commit GB and the disk low-water GB. Only days (and weeks starting) on or after `from` are written,
 * so a period whose raw rows were already pruned keeps the figures it had. A metric with no rows gets no rollup row.
 */
const DAY_MS = 86400000;

/** The q-quantile (0..1) of numbers by nearest rank; null for none. */
export function quantile(values, q) {
  const v = values.filter((x) => typeof x === 'number' && Number.isFinite(x)).sort((a, b) => a - b);
  if (!v.length) return null;
  return v[Math.min(v.length - 1, Math.max(0, Math.ceil(q * v.length) - 1))];
}

const dayOf = (ts) => String(ts || '').slice(0, 10);
function weekOf(ts) {
  const d = new Date(`${dayOf(ts)}T00:00:00.000Z`);
  if (Number.isNaN(d.getTime())) return '';
  d.setUTCDate(d.getUTCDate() - ((d.getUTCDay() + 6) % 7));
  return d.toISOString().slice(0, 10);
}

/** metric -> { table, value(rows) } — one rollup figure per period from that table's rows in the period. */
const present = (rs, col) => rs.map((r) => r[col]).filter((x) => typeof x === 'number' && Number.isFinite(x));
const sumOf = (v) => (v.length ? v.reduce((a, b) => a + b, 0) : null);
const idleMinutes = (rs) => rs.filter((r) => r.builders_busy < r.slots && Number(r.waiting_on_train) === 1).length;
const METRICS = [
  ['trains', 'trains', (rs) => (rs.length ? rs.length : null)],
  ['e2e_minutes_median', 'trains', (rs) => quantile(rs.map((r) => r.minutes), 0.5)],
  ['e2e_minutes_p90', 'trains', (rs) => quantile(rs.map((r) => r.minutes), 0.9)],
  ['lanes_landed', 'trains', (rs) => sumOf(present(rs, 'landed_n'))],
  ['builder_idle_min', 'queue_health', (rs) => (rs.length ? idleMinutes(rs) : null)],
  ['peak_commit_gb', 'resources', (rs) => { const v = present(rs, 'commit_used_gb'); return v.length ? Math.max(...v) : null; }],
  ['disk_low_gb', 'resources', (rs) => { const v = present(rs, 'disk_free_gb'); return v.length ? Math.min(...v) : null; }],
];

function groupBy(rows, keyOf) {
  const m = new Map();
  for (const r of rows) { const k = keyOf(r.ts); if (!k) continue; if (!m.has(k)) m.set(k, []); m.get(k).push(r); }
  return m;
}

/** Writes the rollup rows of every day and week from `from` (ISO) to `now`. Returns the number of rows written. */
export function rollupInto(store, { now = Date.now(), from }) {
  const until = new Date(new Date(typeof now === 'number' ? now : Date.parse(now)).getTime() + DAY_MS).toISOString();
  const fromDay = dayOf(from);
  let n = 0;
  const write = (period, day, metric, value) => {
    if (value === null || value === undefined || day < fromDay) return;
    store.upsert('rollups', ['period', 'day', 'metric'], { ts: `${day}T00:00:00.000Z`, period, day, metric, value });
    n++;
  };
  const cache = new Map();
  const rowsOf = (t) => { if (!cache.has(t)) cache.set(t, store.rows(t, { since: from, until })); return cache.get(t); };
  store.transaction(() => {
    for (const [period, keyOf] of [['day', dayOf], ['week', weekOf]]) {
      for (const [metric, table, value] of METRICS) {
        for (const [day, rs] of groupBy(rowsOf(table), keyOf)) write(period, day, metric, value(rs));
      }
      for (const [day, rs] of groupBy(rowsOf('reds'), keyOf)) {
        const by = new Map();
        for (const r of rs) { const c = r.fail_category || 'unclassified'; by.set(c, (by.get(c) || 0) + 1); }
        for (const [c, k] of by) write(period, day, `reds.${c}`, k);
      }
    }
  });
  return n;
}
