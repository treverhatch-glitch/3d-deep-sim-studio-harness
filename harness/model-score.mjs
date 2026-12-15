/**
 * harness/model-score.mjs — fair model scores from the stats logbook, per bucket of identical (task_tier, engine), over a
 * rolling 14 days. A lane that landed or a PROVEN no-op (0 changed files and the no-op close done-check accepted) is a
 * success; a dropped lane counts against its model only with a `lane_own` red (or cause); every other red, a deferred
 * lane and a claim that expired while its lane was queued for a train are neutral. Score: dollars per landed size point
 * (per landed lane when size points are missing, said in `unit`); no cost row means cost NULL, MISSING TELEMETRY, ranked
 * by land share only. A model is eligible in a bucket at a land share >= 75% over at least minLanes (5) judged lanes.
 * pickModel / refineRoute: harness/routing.mjs routeFor asks it for routine tasks; "routing.dataDriven": false in
 * studio/policy.json turns it off. No model call, no estimate.
 */
import fs from 'node:fs';
import path from 'node:path';
import { tierOf } from './model-tiers.mjs';
import { openStatsReader } from './stats/read-sync.mjs';
import { statsStateDir } from './stats/store.mjs';

export const LAND_FLOOR = 0.75;
export const DEFAULT_MIN_LANES = 5;
export const SCORE_DAYS = 14;
export const MISSING = 'MISSING TELEMETRY';
const DAY = 86400000;
const FAIL_LABELS = new Set(['claim-expired', 'hand-back']);
const ms = (x) => (typeof x === 'number' ? x : Date.parse(x) || 0);
const low = (s) => String(s || '').toLowerCase();

/** The bucket key of a (task_tier, engine) pair; an unknown part is 'any'. */
export const bucketKey = (tier, engine) => `${tier || 'any'}|${engine || 'any'}`;

/** Is the data-driven refinement on? Off only with "routing.dataDriven": false in the policy doc. */
export const dataDrivenOn = (policy) => policy?.doc?.routing?.dataDriven !== false;

/** task -> its sessions sorted by start; modelOf(task, t) is the model of the last one started at or before t. */
function sessionIndex(sessions) {
  const by = new Map();
  for (const s of sessions) {
    if (!s.task) continue;
    if (!by.has(s.task)) by.set(s.task, []);
    by.get(s.task).push({ ...s, start: ms(s.started_at || s.ts) });
  }
  for (const list of by.values()) list.sort((a, b) => a.start - b.start);
  const modelOf = (task, t) => {
    const list = by.get(task) || [];
    const before = list.filter((s) => s.start <= t && s.model);
    return (before.at(-1) || list.filter((s) => s.model).at(-1))?.model || null;
  };
  return { by, modelOf };
}

/** One judged-or-neutral record per lane, attempt and no-op: { task, model, bucket, verdict, points, ts }. */
function judge({ lanes, reds, attempts, noops, modelOf }) {
  const ownRed = new Set(reds.filter((r) => r.fail_category === 'lane_own').map((r) => `${r.task}|${r.train_id ?? ''}`));
  const bucketOfTask = new Map();
  for (const l of lanes) bucketOfTask.set(l.task, bucketKey(l.task_tier, l.engine));
  const bucketFor = (x) => (x.task_tier || x.engine ? bucketKey(x.task_tier, x.engine) : bucketOfTask.get(x.task) || bucketKey());
  const out = [];
  for (const l of lanes) {
    const own = l.cause === 'lane_own' || ownRed.has(`${l.task}|${l.train_id ?? ''}`);
    const verdict = l.outcome === 'landed' ? 'success' : l.outcome === 'dropped' && own ? 'fail' : 'neutral';
    const pts = l.size_points === null || l.size_points === undefined ? null : Number(l.size_points);
    out.push({ task: l.task, model: l.model || modelOf(l.task, ms(l.ts)), bucket: bucketFor(l), verdict, points: pts });
  }
  for (const a of attempts) {
    if (!FAIL_LABELS.has(a.endLabel)) continue;
    const verdict = a.endLabel === 'claim-expired' && a.queued ? 'neutral' : 'fail';
    out.push({ task: a.task, model: a.model || modelOf(a.task, ms(a.at)), bucket: bucketFor(a), verdict, points: null });
  }
  for (const n of noops) {
    const proven = Number(n.changedFiles) === 0 && n.changedFiles !== null && Boolean(n.proof);
    out.push({ task: n.task, model: n.model || modelOf(n.task, ms(n.ts)), bucket: bucketFor(n), verdict: proven ? 'success' : 'fail',
      points: null, noop: true });
  }
  return { records: out.filter((r) => r.model), bucketOfTask };
}

/** Cost of a model's sessions on the bucket's tasks: { cost (null without a cost row), costRows }. */
function costOf(byTask, tasks, model) {
  let cost = 0;
  let rows = 0;
  for (const t of tasks) {
    for (const s of byTask.get(t) || []) {
      if (low(s.model) !== low(model) || s.cost_usd === null || s.cost_usd === undefined) continue;
      cost += Number(s.cost_usd) || 0;
      rows += 1;
    }
  }
  return { cost: rows ? Math.round(cost * 10000) / 10000 : null, costRows: rows };
}

/** The scores row of one (bucket, model) from its records. */
function rowOf(model, recs, byTask, minLanes) {
  const landed = recs.filter((r) => r.verdict === 'success');
  const failed = recs.filter((r) => r.verdict === 'fail').length;
  const lanes = landed.length + failed;
  const share = lanes ? landed.length / lanes : null;
  const { cost, costRows } = costOf(byTask, new Set(recs.map((r) => r.task)), model);
  const pointsKnown = landed.length > 0 && landed.every((r) => r.points !== null || r.noop);
  const points = pointsKnown ? landed.reduce((s, r) => s + (r.points || 0), 0) : landed.length;
  const unit = pointsKnown ? 'size point' : 'landed lane';
  const costPer = cost !== null && points > 0 ? Math.round((cost / points) * 10000) / 10000 : null;
  const status = lanes < minLanes ? 'unproven' : share >= LAND_FLOOR ? 'eligible' : 'below floor';
  return { model, tier: tierOf(model), lanes, landed: landed.length, failed, neutral: recs.length - lanes,
    landShare: share === null ? null : Math.round(share * 1000) / 1000, cost, costRows, points, unit, costPer, status,
    eligible: status === 'eligible', telemetry: cost === null ? MISSING : 'ok',
    ...(pointsKnown ? {} : { note: 'size points missing: cost per landed lane' }) };
}

/**
 * The scores: { days, minLanes, floor, buckets: { key: { key, task_tier, engine, models: { model: row } } } }.
 * lanes: lane_results rows; reds: reds rows; sessions: sessions rows; attempts: [{ task, model?, endLabel, at, queued }];
 * noops: [{ task, model?, ts, changedFiles, proof }]. Rows outside the window are left out.
 */
export function scoreModels({ lanes = [], reds = [], sessions = [], attempts = [], noops = [], now = Date.now(),
  days = SCORE_DAYS, minLanes = DEFAULT_MIN_LANES } = {}) {
  const from = now - days * DAY;
  const inWin = (t) => t >= from && t <= now;
  const idx = sessionIndex(sessions);
  const { records } = judge({ lanes: lanes.filter((l) => inWin(ms(l.ts))), reds: reds.filter((r) => inWin(ms(r.ts))),
    attempts: attempts.filter((a) => inWin(ms(a.at))), noops: noops.filter((n) => inWin(ms(n.ts))), modelOf: idx.modelOf });
  const groups = new Map();
  for (const r of records) {
    const k = `${r.bucket}\t${low(r.model)}`;
    if (!groups.has(k)) groups.set(k, { bucket: r.bucket, model: r.model, recs: [] });
    groups.get(k).recs.push(r);
  }
  const buckets = {};
  for (const g of groups.values()) {
    const [tier, engine] = g.bucket.split('|');
    buckets[g.bucket] ||= { key: g.bucket, task_tier: tier, engine, models: {} };
    buckets[g.bucket].models[g.model] = rowOf(g.model, g.recs, idx.by, minLanes);
  }
  return { days, minLanes, floor: LAND_FLOOR, buckets };
}

/** Eligible rows ranked cheapest first: measured cost per unit, then (no cost) land share; ties by tier and name. */
export function rankRows(rows) {
  const tierN = (t) => ['cheap', 'mid', 'top'].indexOf(t);
  return [...rows].sort((a, b) => (a.costPer === null) - (b.costPer === null)
    || (a.costPer ?? 0) - (b.costPer ?? 0) || (b.landShare ?? 0) - (a.landShare ?? 0)
    || tierN(a.tier) - tierN(b.tier) || a.model.localeCompare(b.model));
}

/**
 * The model for a task in `bucket`: { model, reason, row } — the cheapest eligible model the policy lists, for a routine
 * task; model null (keep today's route) when the task is not routine or no listed model is proven there.
 * policy: a routingPolicy() result ({ models }) or a list of models.
 */
export function pickModel({ bucket, scores, policy, routine = true }) {
  if (!routine) return { model: null, reason: 'not a routine task: it keeps its route' };
  const listed = new Set((Array.isArray(policy) ? policy : policy?.models || []).map(low));
  const b = scores?.buckets?.[bucket];
  if (!b) return { model: null, reason: `no lanes in bucket ${bucket} yet: unproven, the tier default stands` };
  const rows = Object.values(b.models).filter((r) => listed.has(low(r.model)));
  const ok = rankRows(rows.filter((r) => r.eligible));
  const floor = `>= ${LAND_FLOOR * 100}% landed over ${scores.minLanes}+ lanes`;
  if (!ok.length) return { model: null, reason: `no listed model is proven in ${bucket} (${floor})` };
  const r = ok[0];
  const how = r.costPer === null ? `${MISSING}: ranked by land share ${Math.round(r.landShare * 100)}%`
    : `$${r.costPer} per ${r.unit}, ${Math.round(r.landShare * 100)}% landed`;
  return { model: r.model, reason: `cheapest proven model in ${bucket}: ${how} over ${r.lanes} lane(s)`, row: r };
}

/**
 * routeFor's refinement: a routine cheap-first route (first round, not sticky, not critical) moves to pickModel's model;
 * anything else, or the kill-switch, returns `route` unchanged. The choice and reason go in route.dataDriven.
 */
export function refineRoute(route, { policy, rp, task, scores }) {
  if (!route || !scores || !dataDrivenOn(policy)) return route;
  if (route.arm !== 'cheap-first' || route.failed || route.sticky || task?.critical) return route;
  const bucket = bucketKey(task?.task_tier || task?.tier, task?.engine || scores.engine);
  const p = pickModel({ bucket, scores, policy: rp, routine: true });
  const dataDriven = { bucket, model: p.model, reason: p.reason };
  if (!p.model || low(p.model) === low(route.model)) return { ...route, dataDriven };
  return { ...route, tier: p.row.tier, model: p.model, dataDriven, why: `data-driven: ${p.reason}` };
}

/** Was the task queued for a train at time t? From task.train[.<engine>].queued against its dequeue, land, drop. */
function queuedAt(events, task, t) {
  let queued = false;
  for (const e of events) {
    if (e.task !== task || ms(e.ts) > t) continue;
    if (/^task\.train\.([\w-]+\.)?queued$/.test(e.type)) queued = true;
    else if (/^task\.train\.([\w-]+\.)?(dequeued|not_queued|landed|dropped)$/.test(e.type)) queued = false;
  }
  return queued;
}

/** The ledger's claim-expired and hand-back attempts since `from`, each with `queued`. */
function readAttemptRows(root, events, from) {
  const dir = path.join(statsStateDir(root), 'attempts');
  const out = [];
  let files = [];
  try { files = fs.readdirSync(dir).filter((f) => f.endsWith('.json')); } catch { return out; }
  for (const f of files) {
    try {
      const j = JSON.parse(fs.readFileSync(path.join(dir, f), 'utf8'));
      for (const a of j.attempts || []) {
        if (!FAIL_LABELS.has(a.endLabel) || ms(a.at) < from) continue;
        out.push({ task: j.task, endLabel: a.endLabel, at: a.at, queued: queuedAt(events, j.task, ms(a.at)) });
      }
    } catch { /* an unreadable ledger file is skipped */ }
  }
  return out;
}

/** No-op closes since `from`: proof = a task.noop followed by its task.done; changedFiles from the logbook, else null. */
function noopRows(events, jobs, from) {
  const out = [];
  for (const e of events) {
    if (e.type !== 'task.noop' || ms(e.ts) < from) continue;
    const done = events.some((d) => d.type === 'task.done' && d.task === e.task && ms(d.ts) >= ms(e.ts));
    const job = jobs.filter((r) => r.task === e.task && r.files_changed !== null && r.files_changed !== undefined).at(-1);
    const changed = e.meta?.changedFiles ?? job?.files_changed ?? null;
    out.push({ task: e.task, ts: e.ts, proof: done, changedFiles: changed === null ? null : Number(changed) });
  }
  return out;
}

/** The scores from the logbook of `root` (sync), or null when there is no logbook. events: the recent event log. */
export function readModelScores(root, { now = Date.now(), days = SCORE_DAYS, minLanes = DEFAULT_MIN_LANES, events = [],
  store = null } = {}) {
  const st = store || openStatsReader(root);
  if (!st) return null;
  try {
    const since = new Date(now - days * DAY).toISOString();
    const rows = (t) => st.rows(t, { since });
    const jobs = rows('job_records');
    const scores = scoreModels({ lanes: rows('lane_results'), reds: rows('reds'), sessions: rows('sessions'),
      attempts: readAttemptRows(root, events, now - days * DAY), noops: noopRows(events, jobs, now - days * DAY),
      now, days, minLanes });
    return { ...scores, engine: (st.meta && st.meta('engine')) || null };
  } finally { if (!store) try { st.close(); } catch { /* read-only */ } }
}

/** The per-bucket lines `npm run autonomy -- routing` adds. */
export function scoreLines(scores) {
  if (!scores) return [`Data-driven routing: no stats logbook yet (${MISSING}): every model is unproven.`];
  const floor = `eligible at >= ${scores.floor * 100}% landed over ${scores.minLanes}+ lanes`;
  const L = [`Per (task_tier, engine) bucket, ${scores.days} days (${floor}):`];
  const keys = Object.keys(scores.buckets).sort();
  if (!keys.length) L.push('  no judged lane yet.');
  for (const k of keys) {
    for (const r of rankRows(Object.values(scores.buckets[k].models))) {
      const cost = r.costPer === null ? MISSING : `$${r.costPer} per ${r.unit}`;
      L.push(`  ${k} · ${r.model}: ${r.landed}/${r.lanes} landed (${r.neutral} neutral), ${cost}, ${r.status}.`);
    }
  }
  return L;
}
