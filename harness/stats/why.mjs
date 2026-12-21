/**
 * harness/stats/why.mjs: the story of one train, task or agent as text (at most 60 lines): the train, its stages,
 * lane results, reds, job records, sessions and notes, in time order.
 */

export const WHY_MAX_LINES = 60;
const RANK = { train: 0, stage: 1, lane: 2, red: 3, job: 4, session: 5, note: 6 };
const v = (x) => (x === null || x === undefined ? '-' : String(x).replace(/\s+/g, ' '));
const all = (store, table, where) => Array.from(store.rows(table, { where, order: 'ts' }));

const FMT = {
  train: (r) => `train ${v(r.train_id)}: ${v(r.outcome)}, ${v(r.minutes)} min, lanes ${v(r.lanes_n)} `
    + `(landed ${v(r.landed_n)}, dropped ${v(r.dropped_n)}, deferred ${v(r.deferred_n)})`,
  stage: (r) => `stage ${v(r.stage)}: ${v(r.status)}, ${v(r.seconds)} s`,
  lane: (r) => `lane ${v(r.task)} by ${v(r.agent)}: ${v(r.outcome)}${r.cause ? ` (${v(r.cause)})` : ''}`,
  red: (r) => `red ${v(r.stage)} ${v(r.task)}: ${v(r.tests_n)} tests, ${v(r.fail_category)}; ${v(r.why)}`,
  job: (r) => `job ${v(r.agent)} ${v(r.task)}: ${v(r.verified_outcome)}; ${v(r.narrative)}`,
  session: (r) => `session ${v(r.agent)} ${v(r.role)} ${v(r.task)}: ${v(r.minutes)} min, exit ${v(r.exit_code)}`,
  note: (r) => `note [${v(r.tag)}] ${v(r.by)}: ${v(r.text)}`,
};

function entries(store, id) {
  const out = [];
  const seenRows = new Set();
  const add = (kind, r) => {
    const k = `${kind}|${r.id ?? JSON.stringify(r)}`;
    if (seenRows.has(k)) return;
    seenRows.add(k);
    out.push({ kind, ts: r.ts || '', text: FMT[kind](r) });
  };
  const addAll = (kind, table, where) => { for (const r of all(store, table, where)) add(kind, r); };
  addAll('train', 'trains', { train_id: id });
  addAll('stage', 'train_stages', { train_id: id });
  const lanes = ['train_id', 'task', 'agent'].flatMap((k) => all(store, 'lane_results', { [k]: id }));
  for (const r of lanes) add('lane', r);
  const tasks = [...new Set([id, ...lanes.map((l) => l.task).filter(Boolean)])];
  addAll('red', 'reds', { train_id: id });
  for (const t of tasks) addAll('red', 'reds', { task: t });
  addAll('job', 'job_records', { train_id: id });
  addAll('job', 'job_records', { agent: id });
  for (const t of tasks) addAll('job', 'job_records', { task: t });
  addAll('session', 'sessions', { agent: id });
  for (const t of tasks) addAll('session', 'sessions', { task: t });
  for (const t of tasks) addAll('note', 'annotations', { target_id: t });
  return out;
}

/** The story as text; "no rows" when the id is unknown. */
export function why(store, id) {
  const list = entries(store, String(id)).map((e, i) => ({ ...e, i }));
  list.sort((a, b) => (a.ts < b.ts ? -1 : a.ts > b.ts ? 1 : RANK[a.kind] - RANK[b.kind] || a.i - b.i));
  if (!list.length) return `no rows for ${id}`;
  const lines = list.map((e) => `${e.ts || '-'} ${e.text}`);
  if (lines.length <= WHY_MAX_LINES) return lines.join('\n');
  const keep = lines.slice(0, WHY_MAX_LINES - 1);
  keep.push(`(${lines.length - keep.length} more lines left out)`);
  return keep.join('\n');
}
