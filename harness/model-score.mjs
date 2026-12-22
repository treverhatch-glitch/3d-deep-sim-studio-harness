/**
 * harness/model-score.mjs — fair model scores from the stats logbook, per bucket of identical (task_tier, engine), over a
 * rolling 14 days. A lane that landed or a PROVEN no-op (0 changed files and the no-op close done-check accepted) is a
 * success; a dropped lane counts against its model only with a `lane_own` red (or cause); every other red, a deferred
 * lane and a claim that expired while its lane was queued for a train are neutral. Score: dollars per landed size point
 * (per landed lane when size points are missing, said in `unit`); no cost row means cost NULL, MISSING TELEMETRY, ranked
 * by land share only. A model is eligible in a bucket at a land share >= 75% over at least minLanes (5) judged lanes.
 * pickModel / refineRoute: harness/routing.mjs asks for routine tasks, only with "routing.dataDriven": true in a policy
 * that counts. byStartRung: what each rung (model and effort) costs per landed task. No model call, no estimate.
 */
import fs from 'node:fs';
import path from 'node:path';
import { tierOf, TIERS } from './model-tiers.mjs';
import { modelRow } from './models.config.mjs';
import { openStatsReader } from './stats/read-sync.mjs';
import { statsStateDir } from './stats/store.mjs';

export const LAND_FLOOR = 0.75;
export const DEFAULT_MIN_LANES = 5;
export const SCORE_DAYS = 14;
/** Tasks a rung needs in a bucket before its figures count. */
export const RUNG_MIN = 20;
/** Days read before the window, so a chain that lands early in it still has its first session. */
const CHAIN_DAYS = 14;
export const MISSING = 'MISSING TELEMETRY';
const DAY = 86400000;
const FAIL_LABELS = new Set(['claim-expired', 'hand-back']);
const ms = (x) => (typeof x === 'number' ? x : Date.parse(x) || 0);
const low = (s) => String(s || '').toLowerCase();

/** The bucket key of a (task_tier, engine) pair; an unknown part is 'any'. */
export const bucketKey = (tier, engine) => `${tier || 'any'}|${engine || 'any'}`;

/** Is the data-driven refinement on? Only with an explicit "routing.dataDriven": true in a studio policy that counts. */
export const dataDrivenOn = (policy) => Boolean(policy?.counts) && policy.doc?.routing?.dataDriven === true;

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
 * anything else, or a policy that does not turn it on, returns `route` unchanged. The choice and reason go in route.dataDriven.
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

/** The ladder rung (T1 to T5) of a Claude model at an effort, or null when the pair is on none. */
export function rungOf(model, effort) {
  const row = modelRow(model);
  if (!row?.effort || !effort) return null;
  return Object.values(TIERS).find((t) => modelRow(t.model).family === row.family && t.effort === effort)?.id || null;
}

const known = (x) => x !== null && x !== undefined;
const r4 = (x) => Math.round(x * 10000) / 10000;
const perLanded = (sum, landed) => (landed ? r4(sum / landed) : null);

/** A task's chains: each is what came after its last landing, up to its next one, or up to now with none. */
function chainsOf(lanes, now) {
  const out = [];
  let cur = { from: -Infinity, drops: [] };
  for (const l of [...lanes].sort((a, b) => ms(a.ts) - ms(b.ts))) {
    if (l.outcome === 'dropped') { cur.drops.push(l); continue; }
    out.push({ ...cur, to: ms(l.ts), end: ms(l.ts), lane: l, landed: true });
    cur = { from: ms(l.ts), drops: [] };
  }
  if (cur.drops.length) out.push({ ...cur, to: now, end: ms(cur.drops.at(-1).ts), lane: cur.drops.at(-1), landed: false });
  return out;
}

/** The sum of a session column over a chain: null when a build session has none, so a part is never read as the whole. */
const chainSum = (list, builds, col) => (builds.some((s) => !known(s[col])) ? null
  : list.reduce((n, s) => n + (Number(s[col]) || 0), 0));

/** One chain's figures under the rung of its first build session, or { skip } with why it is not counted. */
function chainFacts(c, { sessions, reds, fails, buildRoles }) {
  const inside = (t) => t > c.from && t <= c.to;
  const list = sessions.filter((s) => inside(s.start));
  const builds = list.filter((s) => buildRoles.includes(low(s.role)));
  const own = new Set([...reds.filter((r) => r.fail_category === 'lane_own' && inside(ms(r.ts))),
    ...c.drops.filter((d) => d.cause === 'lane_own')].map((r) => r.train_id ?? r.ts));
  if (!c.landed && !own.size) return { skip: 'neutral' };
  if (!builds[0]?.rung) return { skip: 'noRung' };
  const end = c.landed ? c.end : Math.max(c.end, ...list.map((s) => ms(s.ended_at)));
  return { bucket: bucketKey(c.lane.task_tier, c.lane.engine), rung: builds[0].rung, model: builds[0].model, landed: c.landed,
    firstTry: c.landed && !own.size && !fails.some((a) => inside(ms(a.at))), redRounds: own.size, sessions: list.length,
    cost: chainSum(list, builds, 'cost_usd'), tokens: chainSum(list, builds, 'total_tokens'),
    uncosted: list.filter((s) => !builds.includes(s) && !known(s.cost_usd)).length, hours: (end - builds[0].start) / 3600000 };
}

/** One rung's row in a bucket. Dollars and tokens come only from the tasks that have them; `costed` says how many. */
function rungRow(rung, bucket, facts, min) {
  const [tier, engine] = bucket.split('|');
  const sum = (list, k) => list.reduce((n, f) => n + f[k], 0);
  const landedOf = (list) => list.filter((f) => f.landed).length;
  const costed = facts.filter((f) => f.cost !== null);
  const counted = facts.filter((f) => f.tokens !== null);
  return { rung, bucket, task_tier: tier, engine, models: [...new Set(facts.map((f) => f.model).filter(Boolean))].sort(),
    n: facts.length, landed: landedOf(facts), firstTry: facts.filter((f) => f.firstTry).length, redRounds: sum(facts, 'redRounds'),
    sessions: sum(facts, 'sessions'), costed: costed.length, cost: costed.length ? r4(sum(costed, 'cost')) : null,
    tokens: counted.length ? sum(counted, 'tokens') : null, hours: r4(sum(facts, 'hours')), uncosted: sum(facts, 'uncosted'),
    costPerLanded: perLanded(sum(costed, 'cost'), landedOf(costed)), hoursPerLanded: perLanded(sum(facts, 'hours'), landedOf(facts)),
    tokensPerLanded: perLanded(sum(counted, 'tokens'), landedOf(counted)), enough: facts.length >= min };
}

/**
 * What a task costs by the rung it started on: { days, min, rows, leftOut: { neutral, noRung } }. A task counts when it
 * landed, or was dropped by its own red, in the window; its whole chain up to the landing (every session, red round and
 * hour, higher rungs included) goes to the rung of its first build session. A task whose build session has no cost row
 * has cost null (missing), never 0. Rows: logbook rows, and attempts as scoreModels takes them.
 */
export function byStartRung({ lanes = [], reds = [], sessions = [], attempts = [], now = Date.now(), days = SCORE_DAYS,
  min = RUNG_MIN, buildRoles = ['builder', 'engine-porter'] } = {}) {
  const { by } = sessionIndex(sessions);
  const of = (list, task) => list.filter((x) => x.task === task);
  const judged = lanes.filter((l) => l.task && ['landed', 'dropped'].includes(l.outcome) && ms(l.ts) <= now);
  const fails = attempts.filter((a) => FAIL_LABELS.has(a.endLabel) && !(a.endLabel === 'claim-expired' && a.queued));
  const groups = new Map();
  const leftOut = { neutral: 0, noRung: 0 };
  for (const task of new Set(judged.map((l) => l.task))) {
    const mine = { sessions: by.get(task) || [], reds: of(reds, task), fails: of(fails, task), buildRoles };
    for (const c of chainsOf(of(judged, task), now)) {
      if (c.end < now - days * DAY) continue;
      const f = chainFacts(c, mine);
      if (f.skip) { leftOut[f.skip] += 1; continue; }
      const k = `${f.bucket}\t${f.rung}`;
      if (!groups.has(k)) groups.set(k, []);
      groups.get(k).push(f);
    }
  }
  const rows = [...groups.keys()].sort().map((k) => rungRow(k.split('\t')[1], k.split('\t')[0], groups.get(k), min));
  return { days, min, rows, leftOut };
}

/**
 * Where one rung beat another on dollars and on hours per landed task, both with enough tasks and costs, in one bucket of
 * known size and engine: [{ bucket, from, to, why }]. Figures for a person to read; nothing acts on them.
 */
export function rungProposals({ rows = [], min = RUNG_MIN } = {}) {
  const fit = rows.filter((r) => r.enough && r.costed >= min && r.costPerLanded !== null && r.hoursPerLanded !== null
    && r.task_tier !== 'any' && r.engine !== 'any');
  const figures = (r) => `${r.rung} $${r.costPerLanded} and ${r.hoursPerLanded} h per landed task over ${r.n}`;
  const out = [];
  for (const b of fit) {
    const better = fit.filter((a) => a.bucket === b.bucket && a.costPerLanded < b.costPerLanded && a.hoursPerLanded < b.hoursPerLanded)
      .sort((x, y) => x.costPerLanded - y.costPerLanded)[0];
    if (better) out.push({ bucket: b.bucket, from: b.rung, to: better.rung, why: `${figures(better)}; ${figures(b)}` });
  }
  return out;
}

/** byStartRung from the logbook of `root` (sync, reads only), or null when there is no logbook. */
export function readRungs(root, { now = Date.now(), days = SCORE_DAYS, events = [], store = null, ...o } = {}) {
  const st = store || openStatsReader(root);
  if (!st) return null;
  try {
    const from = now - (days + CHAIN_DAYS) * DAY;
    const rows = (t) => st.rows(t, { since: new Date(from).toISOString() });
    return byStartRung({ lanes: rows('lane_results'), reds: rows('reds'), sessions: rows('sessions'),
      attempts: readAttemptRows(root, events, from), now, days, ...o });
  } finally { if (!store) st.close(); }
}

/** One rung's line. */
function rungLine(r, min) {
  const usd = !r.costed ? 'cost missing' : r.costPerLanded === null ? 'no landing with a cost' : `$${r.costPerLanded}`;
  const part = (r.costed && r.costed < r.n ? ` (cost known for ${r.costed} of ${r.n})` : '')
    + (r.uncosted ? ` (${r.uncosted} other session(s) gave no cost)` : '');
  const hours = r.hoursPerLanded === null ? 'no landing' : `${r.hoursPerLanded} h`;
  return `  ${r.bucket} · ${r.rung} (${r.models.join(', ') || 'model unknown'}): n ${r.n}, ${r.landed} landed, `
    + `${r.firstTry} on the first try, ${usd}${part} and ${hours} per landed task${r.enough ? '' : `: not enough (under ${min})`}.`;
}

/** The per-rung lines `npm run autonomy -- routing` adds, with its proposals. */
export function rungLines(rungs) {
  if (!rungs) return ['Per starting rung: no stats logbook yet.'];
  const L = [`Per starting rung (model and effort of a task's first build session; its whole chain to the landing), ${rungs.days} days:`];
  if (!rungs.rows.length) L.push('  no landed or dropped task started on a known rung yet.');
  for (const r of rungs.rows) L.push(rungLine(r, rungs.min));
  const { neutral, noRung } = rungs.leftOut;
  if (neutral || noRung) L.push(`  Left out: ${noRung} with no rung on a first build session, ${neutral} dropped by no red of their own.`);
  for (const p of rungProposals(rungs)) {
    L.push(`  Proposal for ${p.bucket}, nothing is changed: start on ${p.to}, not ${p.from} (${p.why}).`);
  }
  return L;
}
