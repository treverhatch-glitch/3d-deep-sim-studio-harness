/**
 * harness/stats/collect.mjs: reads the stats store into one plain data object for the brief and the CLI.
 * Medians and p90 are exact (sorted values, nearest rank) and computed here so every backend gives the same
 * numbers. A figure with no rows is null; nothing is estimated.
 */

const DAY_MS = 86400000;
const TOKEN_PARTS = ['client_base', 'tools', 'role', 'brief', 'task'];

/** Nearest-rank percentile of a list of numbers (p in 0..1); null for an empty list. */
export function percentile(values, p) {
  const v = values.filter((x) => typeof x === 'number' && Number.isFinite(x)).sort((a, b) => a - b);
  if (!v.length) return null;
  return v[Math.min(v.length - 1, Math.max(0, Math.ceil(p * v.length) - 1))];
}

export const median = (values) => percentile(values, 0.5);

const num = (x) => (x === null || x === undefined || x === '' ? null : Number.isFinite(Number(x)) ? Number(x) : null);
const nums = (rows, col) => rows.map((r) => num(r[col])).filter((x) => x !== null);
const round = (x, d = 2) => (x === null ? null : Math.round(x * 10 ** d) / 10 ** d);

function countBy(rows, keyOf) {
  const m = new Map();
  for (const r of rows) m.set(keyOf(r), (m.get(keyOf(r)) || 0) + 1);
  return m;
}

function trainFigures(rows, days) {
  if (!rows.length) return { count: 0, median_min: null, p90_min: null, per_day: null, lanes_per_day: null };
  const mins = nums(rows, 'minutes');
  const lanes = nums(rows, 'lanes_n');
  return {
    count: rows.length,
    median_min: median(mins),
    p90_min: percentile(mins, 0.9),
    per_day: round(rows.length / days),
    lanes_per_day: lanes.length ? round(lanes.reduce((a, b) => a + b, 0) / days) : null,
  };
}

function stageFigures(rows) {
  const by = new Map();
  for (const r of rows) {
    const s = num(r.seconds);
    if (s === null || !r.stage) continue;
    if (!by.has(r.stage)) by.set(r.stage, []);
    by.get(r.stage).push(s);
  }
  return [...by].map(([stage, v]) => ({ stage, median_s: median(v), n: v.length }))
    .sort((a, b) => b.median_s - a.median_s || (a.stage < b.stage ? -1 : 1));
}

function redFigures(rows) {
  const m = countBy(rows, (r) => r.fail_category || 'unclassified');
  const by = [...m].map(([category, n]) => ({ category, n }));
  return { total: rows.length, by: by.sort((a, b) => b.n - a.n || (a.category < b.category ? -1 : 1)) };
}

function idleMinutes(rows) {
  if (!rows.length) return null;
  return rows.filter((r) => num(r.builders_busy) !== null && num(r.slots) !== null && num(r.builders_busy) < num(r.slots)
    && Number(r.waiting_on_train) === 1).length;
}

function tokenSplit(rows) {
  const out = {};
  for (const p of TOKEN_PARTS) {
    const v = nums(rows, `tok_${p}`);
    out[p] = v.length ? median(v) : null;
  }
  return out;
}

function gateFigures(rows, known) {
  if (!rows.length) return { runs: null, zero: null, never_block: null };
  const by = new Map();
  for (const r of rows) {
    const g = by.get(r.gate) || { gate: r.gate, runs: 0, blocks: 0 };
    g.runs += 1;
    if (r.result === 'block') g.blocks += 1;
    by.set(r.gate, g);
  }
  const all = [...by.values()];
  return {
    runs: all.map(({ gate, runs }) => ({ gate, runs })).sort((a, b) => b.runs - a.runs || (a.gate < b.gate ? -1 : 1)),
    zero: [...new Set(known)].filter((g) => !by.has(g)).sort(),
    never_block: all.filter((g) => g.blocks === 0).map((g) => g.gate).sort(),
  };
}

/** The whole data object. `knownGates` is the list of gate ids that exist; `annotationsN` how many notes to keep. */
export function collect(store, { now = Date.now(), days = 7, knownGates = [], annotationsN = 3 } = {}) {
  const nowMs = new Date(now).getTime();
  const since = new Date(nowMs - days * DAY_MS).toISOString();
  const until = new Date(nowMs).toISOString();
  const get = (table, extra = {}) => Array.from(store.rows(table, { since, until, ...extra }));
  const resources = get('resources');
  const commit = nums(resources, 'commit_used_gb');
  const disk = nums(resources, 'disk_free_gb');
  const notes = Array.from(store.rows('annotations', { order: 'ts', desc: true, limit: annotationsN }));
  return {
    days,
    generated: until,
    trains: trainFigures(get('trains'), days),
    stages: stageFigures(get('train_stages')),
    reds: redFigures(get('reds')),
    builder_idle_waiting_on_train_min: idleMinutes(get('queue_health')),
    first_call_tokens: tokenSplit(get('sessions')),
    peak_commit_gb: commit.length ? Math.max(...commit) : null,
    disk_low_water_gb: disk.length ? Math.min(...disk) : null,
    gates: gateFigures(get('gate_usage'), knownGates),
    annotations: notes.map((n) => ({ ts: n.ts, target_kind: n.target_kind, target_id: n.target_id, tag: n.tag, text: n.text, by: n.by })),
  };
}
