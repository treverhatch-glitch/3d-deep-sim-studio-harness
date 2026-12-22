/**
 * harness/stats/ingest-map.mjs — which harness events become which stats rows. EVENT_MAP is declarative: each entry
 * has a `type` pattern and either `rows(ev)` (plain rows put into `table`), `upsert: [keys]` with `rows`, or `apply(ev,
 * cx)` for a row that must find an earlier one (a session's end, a job stamp). A later section adds an entry here and
 * touches no ingest logic. What the harness does not measure stays NULL. A task's tier and size points come from its
 * task.added (task-tier.mjs); a lane the train hands back gives its red's final category (infra-red-log.mjs).
 */
import { sizeClass } from '../task-tier.mjs';
import { dropCategory } from '../infra-red-log.mjs';

const GB = 1024 ** 3;
const num = (x) => (x === null || x === undefined || x === '' || !Number.isFinite(Number(x)) ? null : Number(x));
const arr = (x) => (Array.isArray(x) ? x : []);
const r1 = (x) => (x === null ? null : Math.round(x * 1000) / 1000);
const engineOf = (ev) => ev.meta?.engine || (String(ev.type).match(/^task\.train\.([\w-]+)\./) || [])[1] || null;
const base = (ev) => ({ ts: ev.ts, engine: engineOf(ev), trace_id: ev.meta?.train || null });
const train = (ev) => (ev.meta?.train ? String(ev.meta.train) : null);
const PERSON_TRAIN_ACTS = new RegExp('^task\\.train\\.(hold|release)$|^task\\.train\\.[\\w-]+\\.'
  + '(auto_on|auto_off|parallel_on|parallel_off|probe_on|speed|slice_marked|cancelled)$');
const TRAIN = (x) => new RegExp(`^task\\.train\\.[\\w-]+\\.${x}$`);

/** The note after "<verb> <task>: " in a hand-back or close message, or null ("no note"). */
export function noteOf(msg) {
  const m = String(msg || '').match(/^(?:Handed back|Completed) [^:]+:\s*([\s\S]*)$/);
  const t = m ? m[1].trim() : '';
  return t && t !== 'no note' ? t.slice(0, 280) : null;
}

function trainDone(ev) {
  const m = ev.meta || {};
  const minutes = num(m.minutes?.total ?? m.minutes);
  const landed = arr(m.landed).length;
  const outcome = m.cancelled ? 'cancelled' : m.killed ? 'killed' : m.refused ? 'refused' : m.notRun ? 'not_run'
    : landed ? 'landed' : arr(m.dropped).length ? 'dropped' : 'none';
  const started = minutes === null ? null : new Date(Date.parse(ev.ts) - minutes * 60000).toISOString();
  return { ...base(ev), train_id: train(ev), ended_at: ev.ts, minutes, landed_n: landed, dropped_n: arr(m.dropped).length,
    deferred_n: arr(m.deferred).length, outcome, rounds: num(m.runs), land_runs: num(m.landRuns), by: ev.agent || null,
    ...(started ? { started_at_guess: started } : {}) };
}

/** A task's tier (its own or derived) and size points, as its task.added meta gives them. */
export function factsOf(meta = {}) {
  const m = meta && typeof meta === 'object' ? meta : {};
  return { task_tier: sizeClass(m, m.type || ''), size_points: num(m.size) };
}

/** A person's train command (not the train's own automatic acts). */
const personActs = (ev) => !/(^|-)train$|^harness$|^janitor$|^supervisor$/.test(String(ev.agent || ''))
  && !ev.meta?.expired && !ev.meta?.reminder;

export const EVENT_MAP = [
  { type: TRAIN('start'), table: 'trains', upsert: ['train_id'],
    rows: (ev) => [{ ...base(ev), train_id: train(ev), started_at: ev.ts, lanes_n: arr(ev.meta?.lanes).length, by: ev.agent || null }] },
  { type: TRAIN('done'), table: 'trains', apply: (ev, cx) => cx.trainEnd(trainDone(ev)) },
  { type: /^task\.added$/, table: 'lane_results', apply: (ev, cx) => cx.taskFacts(ev.task, factsOf(ev.meta)) },
  { type: TRAIN('landed'), table: 'lane_results', apply: (ev, cx) => cx.add('lane_results',
    arr(ev.meta?.lanes).map((task) => ({ ...base(ev), train_id: train(ev), task, outcome: 'landed', ...cx.factsOf(task) }))) },
  { type: TRAIN('landed'), table: 'job_records',
    apply: (ev, cx) => arr(ev.meta?.lanes).forEach((task) => cx.stamp({ ts: ev.ts, task, train_id: train(ev),
      verified_outcome: 'landed' })) },
  { type: TRAIN('dropped'), table: 'lane_results', apply: (ev, cx) => cx.add('lane_results', [{ ...base(ev),
    train_id: train(ev), task: ev.task, agent: ev.to || null, outcome: 'dropped', cause: ev.meta?.cause || null,
    ...cx.factsOf(ev.task) }]) },
  { type: TRAIN('dropped'), table: 'reds', apply: (ev, cx) => cx.ownRed({ ...base(ev), train_id: train(ev), task: ev.task,
    stage: ev.meta?.cause || null, fail_category: dropCategory(ev.meta), why: String(ev.msg || '').slice(0, 300) || null }) },
  { type: TRAIN('dropped'), table: 'job_records',
    apply: (ev, cx) => cx.stamp({ ts: ev.ts, task: ev.task, train_id: train(ev), verified_outcome: 'handed_back' }) },
  { type: TRAIN('deferred'), table: 'lane_results',
    rows: (ev) => [{ ...base(ev), train_id: train(ev), task: ev.task, agent: ev.to || null, outcome: 'deferred' }] },
  { type: TRAIN('red'), table: 'reds', rows: (ev) => [{ ...base(ev), train_id: train(ev), task: ev.meta?.owner || null,
    stage: ev.meta?.stage || null, tests_n: num(ev.meta?.failed) ?? arr(ev.meta?.tests).length, first_test: arr(ev.meta?.tests)[0] || null,
    fail_category: null, why: String(ev.msg || '').slice(0, 300) || null }] },
  { type: TRAIN('red'), table: 'tests',
    rows: (ev) => arr(ev.meta?.tests).map((name) => ({ ...base(ev), train_id: train(ev), name, outcome: 'fail',
      stage: ev.meta?.stage || null })) },
  { type: TRAIN('flaky'), table: 'tests', rows: (ev) => arr(ev.meta?.tests).map((name) => ({ ...base(ev), train_id: train(ev), name,
    outcome: 'flaky', stage: ev.meta?.stage || null })) },
  { type: /^agent\.session\.start$/, table: 'sessions', apply: (ev, cx) => cx.sessionStart(ev) },
  { type: /^agent\.session\.end$/, table: 'sessions', apply: (ev, cx) => cx.sessionEnd(ev) },
  { type: /^task\.(paused|done)$/, table: 'job_records', apply: (ev, cx) => cx.note(ev.agent, noteOf(ev.msg), ev.ts) },
  { type: PERSON_TRAIN_ACTS,
    table: 'human_actions', rows: (ev) => (personActs(ev) ? [{ ts: ev.ts, engine: engineOf(ev), who: ev.agent || null,
      action: String(ev.type).replace(/^task\.train\.(?:[\w-]+\.)?/, 'train.'), target: ev.task || train(ev),
      why: String(ev.meta?.why || ev.msg || '').slice(0, 300) || null }] : []) },
  { type: /^studio\.janitor$/, table: 'disk_janitor', rows: (ev) => [{ ts: ev.ts, free_gb_before: num(ev.meta?.freeGbBefore),
    free_gb_after: num(ev.meta?.freeGbAfter), freed_gb: r1(num(ev.meta?.bytes) === null ? null : ev.meta.bytes / GB),
    removed_n: num(ev.meta?.removed), trigger: ev.meta?.pressure ? 'pressure' : 'routine' }] },
  { type: /^asset\.sanitized$/, table: 'asset_sanitize', rows: (ev) => [{ ts: ev.ts, file: ev.meta?.file || null,
    bytes_before: num(ev.meta?.bytes_before), bytes_after: num(ev.meta?.bytes_after), saved_mb: num(ev.meta?.saved_mb),
    rule: ev.meta?.rule || null }] },
  { type: /^janitor\.run$/, table: 'disk_janitor', rows: (ev) => (ev.meta?.dryRun ? [] : [{ ts: ev.ts,
    freed_gb: r1(num(ev.meta?.freedBytes) === null ? null : ev.meta.freedBytes / GB), removed_n: num(ev.meta?.deleted),
    trigger: ev.meta?.auto ? 'auto' : 'manual' }]) },
];

/** The session row an agent.session.end gives (without its start's figures). */
export function sessionEndRow(ev) {
  const m = ev.meta || {};
  const fc = m.firstCall || {};
  const tin = num(ev.tokensIn) || 0;
  const tout = num(ev.tokensOut) || 0;
  const measured = (tin || tout) && !m.tokensEstimated;
  return { ts: ev.ts, agent: ev.agent || null, role: m.role || null, tool: m.tool || null, model: ev.model || null,
    task: ev.task || null, ended_at: m.endedAt || ev.ts, exit_code: num(m.code), first_call_tokens: num(fc.total),
    tok_client_base: num(fc.clientBase ?? m.tok_client_base), tok_tools: num(fc.tools ?? m.tok_tools),
    tok_role: num(fc.role ?? m.tok_role), tok_brief: num(fc.brief ?? m.tok_brief), tok_task: num(fc.task ?? m.tok_task),
    total_tokens: measured ? tin + tout : null, cost_usd: m.costEstimated ? null : num(m.costUsd) };
}

/**
 * The session row an agent.session.start gives: when, the exact prompt sizes when the launcher measured them, and the effort
 * and rung (T1 to T5) it says it started at. A start that names no rung keeps it NULL.
 */
export function sessionStartRow(ev) {
  const m = ev.meta || {};
  const pc = m.promptChars || {};
  return { ts: ev.ts, agent: ev.agent || null, role: m.role || null, tool: m.tool || null, model: ev.model || null,
    task: ev.task || null, started_at: ev.ts, role_chars: num(pc.role), brief_chars: num(pc.brief), task_chars: num(pc.task),
    effort: m.effort || null, rung: /^T[1-5]$/.test(m.tier || '') ? m.tier : null };
}
