/**
 * harness/stats/schema.mjs — the stats logbook's tables: names, ordered columns and SQLite types. Every data table
 * also has `id` (integer key) and the COMMON columns. cursors, meta and rollups are the store's own bookkeeping tables.
 * A value nothing measured is NULL, never estimated.
 */
export const SCHEMA_VERSION = 1;

export const COMMON = Object.freeze({
  ts: 'TEXT', studio_id: 'TEXT', engine: 'TEXT', harness_version: 'TEXT', schema_version: 'INTEGER', trace_id: 'TEXT',
});

const T = 'TEXT';
const I = 'INTEGER';
const R = 'REAL';

/** Data tables: name -> { column: type } in column order (COMMON columns are added by the store). */
export const TABLES = Object.freeze({
  trains: { train_id: T, started_at: T, ended_at: T, minutes: R, lanes_n: I, landed_n: I, dropped_n: I, deferred_n: I,
    outcome: T, rounds: I, land_runs: I, by: T },
  train_stages: { train_id: T, stage: T, status: T, seconds: R, total_seconds: R, source: T },
  lane_results: { train_id: T, task: T, agent: T, tool: T, model: T, outcome: T, cause: T, task_tier: T, size_points: R },
  reds: { train_id: T, task: T, stage: T, tests_n: I, first_test: T, fail_category: T, why: T },
  resources: { commit_used_gb: R, commit_limit_gb: R, ram_free_gb: R, ram_used_gb: R, ram_total_gb: R, vram_used_gb: R, vram_total_gb: R,
    disk_free_gb: R, source: T },
  sessions: { agent: T, role: T, tool: T, model: T, task: T, started_at: T, ended_at: T, minutes: R, exit_code: I,
    first_call_tokens: I, tok_client_base: I, tok_tools: I, tok_role: I, tok_brief: I, tok_task: I, role_chars: I,
    brief_chars: I, task_chars: I, total_tokens: I, cost_usd: R, effort: T, rung: T },
  human_actions: { who: T, action: T, target: T, why: T },
  tests: { train_id: T, name: T, outcome: T, seconds: R, stage: T },
  queue_health: { builders_busy: I, slots: I, queued_lanes: I, train_running: I, waiting_on_train: I },
  disk_janitor: { free_gb_before: R, free_gb_after: R, freed_gb: R, removed_n: I, trigger: T },
  gate_usage: { gate: T, result: T, ms: R, caller: T },
  slot2: { action: T, why: T, commit_free_gb: R, vram_free_gb: R, p95_peak_gb: R },
  asset_sanitize: { file: T, bytes_before: I, bytes_after: I, saved_mb: R, rule: T },
  job_records: { agent: T, task: T, role: T, narrative: T, verified_outcome: T, fail_category: T, files_changed: I, train_id: T },
  prompt_arms: { agent: T, task: T, role: T, canonical: T, packs: T, arm: T, chars_role: I, chars_brief: I, chars_task: I },
  annotations: { target_kind: T, target_id: T, tag: T, text: T, by: T },
  rollups: { period: T, day: T, metric: T, value: R },
});

/** Tables `prune` never thins: summaries and people's notes stay. */
export const KEEP_FOREVER = Object.freeze(['rollups', 'annotations']);

export const FAIL_CATEGORIES = Object.freeze(['lane_own', 'main_red', 'flaky', 'infra_vram', 'infra_testhost', 'infra_native',
  'infra_host', 'program_bug', 'cancelled']);
export const ANNOTATION_TAGS = Object.freeze(['external_infra', 'owner_override', 'root_cause', 'workaround', 'false_positive',
  'auto_bless']);

const quote = (c) => `"${c}"`;

/** CREATE statements for every table and the store's own cursors and meta tables. */
export function ddl() {
  const out = [];
  for (const [name, cols] of Object.entries(TABLES)) {
    const all = { ...COMMON, ...cols };
    const body = Object.entries(all).map(([c, ty]) => `${quote(c)} ${ty}`).join(', ');
    out.push(`CREATE TABLE IF NOT EXISTS ${name} (id INTEGER PRIMARY KEY, ${body})`);
    out.push(`CREATE INDEX IF NOT EXISTS ${name}_ts ON ${name} (ts)`);
  }
  out.push('CREATE UNIQUE INDEX IF NOT EXISTS rollups_key ON rollups (period, day, metric)');
  out.push('CREATE TABLE IF NOT EXISTS cursors (file_id TEXT PRIMARY KEY, name TEXT, "offset" INTEGER, size INTEGER, updated_at TEXT)');
  out.push('CREATE TABLE IF NOT EXISTS meta (key TEXT PRIMARY KEY, value TEXT)');
  return out;
}

export const quoteCol = quote;
