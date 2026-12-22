/**
 * harness/routing.mjs — cheap-first routing and what each tier costs per landed change. studio/policy.json may say:
 *    "routing": { "cheapFirst": ["chore", "docs", "test"],
 *      "tiers": { "cheap": "<model>", "mid": "<model>", "top": "<model>" }, "models": ["<model>", …], "holdout": 0 }
 * A task whose type, track (task add --track) or role is listed starts on the cheapest tier with a listed model and
 * goes one tier up per red round, capped at the top. Only a model the policy lists is picked
 * (STUDIO_TIER_<TIER>_MODEL counts only then). The model never changes mid-task; --model on the launch wins. The
 * holdout (a seeded share sent to the default tier) defaults to 0.1 when routing is on; 0 turns it off. Each routed
 * start is a `model.routed` event. routingStats() gives sessions, tasks, landed, success rate and tokens per landed
 * change by type and tier.
 *    npm run autonomy -- routing [--days 14] [--json]
 */
import crypto from 'node:crypto';
import { readRecentEvents, REPO_ROOT } from './event.mjs';
import { tierOf, escalationFor } from './model-tiers.mjs';
import { readPolicy } from './policy-rules.mjs';
import { tsMs as ts } from './helpers.mjs';
import { tasksOf } from './landings.mjs';
import { refineRoute, readModelScores, scoreLines, pickModel, bucketKey, dataDrivenOn } from './model-score.mjs';
import { readRungs, rungLines } from './model-score.mjs';
import path from 'node:path';
import { STUDIO_STATE_DIR } from './event.mjs';
import { readJson } from './fsafe.mjs';
import { readModels } from './model-pools.mjs';
import { tierSettings, tierRoute, refineWithinTier, noteTierStart } from './task-tier.mjs';
import { modelFitsTool } from './task-tune.mjs';

export const TIER_ORDER = ['cheap', 'mid', 'top'];
export const HOLDOUT_NOTE = 'off (0): the owner deferred it until API credit is available, so cheap-first is not compared with the default tier on the same kind of task';
// 2.78.0: the owner deferred the holdout until API credit is available (it sends a share of cheap tasks to the default,
// dearer tier), so an unset holdout stays 0; set "routing.holdout" (0.1 is the suggested share) to turn it on.
export const DEFAULT_HOLDOUT = 0;
const DAY = 86400000;

/** The routing block in force: { on, cheapFirst, tiers, models, holdout, dataDriven, why } from a readPolicy() result. */
export function routingPolicy(policy) {
  const r = policy?.counts ? policy.effective?.routing : null;
  const dataDriven = dataDrivenOn(policy);
  if (!policy?.counts) return { on: false, cheapFirst: [], tiers: {}, models: [], holdout: 0, dataDriven, why: policy?.why || 'no studio policy counts' };
  if (!r || !r.cheapFirst.length) return { on: false, cheapFirst: [], tiers: r?.tiers || {}, models: r?.models || [], holdout: 0, dataDriven, why: 'the policy lists no "routing.cheapFirst"' };
  // 2.78.0 (PU-62): with routing on, an unset holdout is DEFAULT_HOLDOUT (0 while the owner defers it); an explicit value wins.
  const raw = policy.doc ? policy.doc.routing?.holdout : r.holdout;
  const unset = raw === undefined || raw === null || String(raw).trim() === '' || !Number.isFinite(Number(raw));
  return { on: true, ...r, holdout: unset ? DEFAULT_HOLDOUT : r.holdout, holdoutDefault: unset, dataDriven, why: '' };
}

/** The model for each tier: the policy's tiers, else STUDIO_TIER_<TIER>_MODEL when the policy lists that model. */
export function tierModels(rp, env = process.env) {
  const listed = new Set((rp.models || []).map((m) => m.toLowerCase()));
  const out = {};
  for (const t of TIER_ORDER) {
    const m = rp.tiers?.[t] || String(env[`STUDIO_TIER_${t.toUpperCase()}_MODEL`] || '').trim();
    if (m && listed.has(m.toLowerCase())) out[t] = m;
  }
  return out;
}

/** The seeded holdout draw for a task: [0, 1). */
export const holdoutDraw = (task) => parseInt(crypto.createHash('sha256').update(`studio-holdout|${task}`).digest('hex').slice(0, 13), 16) / 2 ** 52;

/** Does the policy's cheapFirst list name this task (its type, track or role)? Returns the matching word or ''. */
export function cheapFirstMatch(rp, { type = '', track = '', role = '' } = {}) {
  const want = new Set(rp.cheapFirst || []);
  for (const w of [type, track, role].map((x) => String(x || '').toLowerCase()).filter(Boolean)) if (want.has(w)) return w;
  return '';
}

/**
 * The route for a session about to start on `task` ({ id, type, track, role }), or null (no routing applies).
 * { task, type, matched, arm, tier, model, failed, why } — model null means the launcher keeps its default.
 */
export function routeFor(task, { policy, events = readRecentEvents(20000), env = process.env, scores = null } = {}) {
  if (!task?.id) return null;
  const rp = routingPolicy(policy);
  if (!rp.on) return null;
  const matched = cheapFirstMatch(rp, task);
  if (!matched) return null;
  const models = tierModels(rp, env);
  const avail = TIER_ORDER.filter((t) => models[t]);
  const base = { task: task.id, type: task.type || null, matched };
  if (!avail.length) return { ...base, arm: 'none', tier: null, model: null, failed: 0, why: 'the policy lists no model for any tier: the default model starts it' };
  const mine = events.filter((e) => e.task === task.id);
  const lastDone = mine.filter((e) => e.type === 'task.done').pop();
  const since = lastDone ? mine.slice(mine.indexOf(lastDone) + 1) : mine;
  // Never mid-task: a task that already ran a session since its last landing without a route keeps its model.
  const routed = since.filter((e) => e.type === 'model.routed');
  const started = since.some((e) => e.type === 'agent.session.start' || e.type === 'task.start');
  if (started && !routed.length) return { ...base, arm: 'none', tier: null, model: null, failed: 0, why: 'it started before cheap-first applied: it keeps its model until it lands' };
  if (rp.holdout > 0 && holdoutDraw(task.id) < rp.holdout) return { ...base, arm: 'holdout', tier: 'default', model: null, failed: 0, why: `the seeded holdout (${Math.round(rp.holdout * 100)}%) sends it to the default tier` };
  const failed = escalationFor(task.id, { events, env: {} })?.failed || 0;
  const prev = routed.pop();
  if (prev && Number(prev.meta?.failed || 0) === failed && prev.meta?.model && avail.some((t) => models[t] === prev.meta.model)) return { ...base, arm: 'cheap-first', tier: prev.meta.tier, model: prev.meta.model, failed, sticky: true, why: `it started on ${prev.meta.model}; no red round since` };
  const idx = Math.min(avail.length - 1, failed);
  const tier = avail[idx];
  const route = { ...base, arm: 'cheap-first', tier, model: models[tier], failed, why: failed ? `${failed} red round(s): one tier up each, from ${avail[0]} to ${tier}` : `cheap-first (${matched}): the cheapest listed tier` };
  // W4: with "routing.dataDriven": true a routine first round moves to the cheapest model proven in its bucket (model-score.mjs).
  return refineRoute(route, { policy, rp, task, scores });
}

/**
 * The launcher's call (harness/agent.mjs startAgent, only when no --model was given): the route, or null. Never throws.
 * task: { id, type, track, role, tool? }. A cheap-first match of the policy goes first; else the task's tier (U-1217n,
 * task-tier.mjs) with its tier_model_picked signal. deps (tests): { policy, game, pools, routeRoles, lineStatus, signal }.
 */
export function launchRoute(task, { events = null, env = process.env, root = undefined, deps = {} } = {}) {
  try {
    const policy = deps.policy || readPolicy(root ? { root } : {});
    const evs = events || readRecentEvents(20000);
    let scores = null;
    // D5: the logbook's scores are read, and move a route, only when the studio's policy turns data-driven routing on.
    try {
      if (dataDrivenOn(policy)) scores = deps.scores !== undefined ? deps.scores : readModelScores(root || REPO_ROOT, { events: evs });
    } catch (err) {
      console.error(`[routing] model scores unreadable (${err.message}): the route stays unrefined`);
    }
    const listed = policy.counts && policy.effective?.routing?.cheapFirst?.length;
    const cheap = listed ? routeFor(task, { policy, events: evs, env, scores }) : null;
    if (cheap && cheap.arm !== 'none') return cheap;
    const tr = tierLaunch(task, { policy, events: evs, root: root || REPO_ROOT, scores, deps });
    return tr || cheap;
  } catch (err) {
    console.error(`[routing] no route for ${task?.id || 'a task'} (${err.message}): the launcher's default model`);
    return null;
  }
}

/** The tier route at launch (task-tier.mjs tierRoute) with its signal, or null when the tier does not apply. */
function tierLaunch(task, { policy, events, root, scores, deps }) {
  const cfg = deps.pools ? { pools: deps.pools, routeRoles: deps.routeRoles || ['builder', 'engine-porter'] } : readModels({ root });
  const game = deps.game || readJson(path.join(root, 'studio', 'game.json'), {}) || {};
  const settings = tierSettings(game, cfg.pools);
  const meta = events.filter((e) => e.type === 'task.added' && e.task === task.id).pop()?.meta || {};
  const ls = deps.lineStatus !== undefined ? deps.lineStatus : lineStatusNow();
  const chainBreaker = (ls?.chainBreakers || []).some((c) => c.task === task.id);
  const failed = escalationFor(task.id, { events, env: {} })?.failed || 0;
  const candidates = [...Object.values(cfg.pools || {}).map((p) => p?.model).filter(Boolean), ...(routingPolicy(policy).models || [])];
  const engine = (String(task.track || meta.track || '').match(/^engine:(.+)$/) || [])[1] || scores?.engine || null;
  const pick = (models, tier) => pickModel({ bucket: bucketKey(tier, engine), scores, policy: models, routine: true });
  const refine = scores && dataDrivenOn(policy) ? (r) => refineWithinTier(r, { candidates, pick: (m) => pick(m, r.tier) }) : null;
  const r = tierRoute({ ...task, meta }, { chainBreaker, failed, settings, routeRoles: cfg.routeRoles || [], fits: modelFitsTool, refine });
  if (r.skip) return null;
  noteTierStart({ ...r, chainBreaker }, { meta, signal: deps.signal });
  return r;
}

/** The Line Producer's last status (its chain-breakers), or null; an unreadable one is said. */
function lineStatusNow() {
  try { return readJson(path.join(STUDIO_STATE_DIR, 'line', 'status.json'), null); } catch (err) {
    console.error(`[routing] the line status is unreadable (${err.message}): no chain-breaker is known`);
    return null;
  }
}

/**
 * Per task type and tier, from session ends: { days, holdout, note, rows: [{ type, tier, sessions, tasks, landed,
 * successRate, tokens, tokensPerLanded }] }. typeOfTask(id) -> type (defaults to 'change').
 */
export function routingStats(events, { now = Date.now(), days = 14, typeOfTask = null, weight = null, holdout = 0 } = {}) {
  const from = now - days * DAY;
  const w = typeof weight === 'function' ? weight : (e) => (Number(e.tokensIn) || 0) + (Number(e.tokensOut) || 0);
  const sorted = [...events].sort((a, b) => ts(a) - ts(b));
  const ends = sorted.filter((e) => e.type === 'agent.session.end' && (e.task || e.meta?.task) && ts(e) >= from && ts(e) <= now);
  const landings = new Map();
  for (const e of sorted) {
    // A session succeeds when its task lands or closes, as harness/model-pools.mjs counts it (same as 2.87).
    for (const t of tasksOf(e, ['web', 'closed'])) { if (!landings.has(t)) landings.set(t, []); landings.get(t).push(ts(e)); }
  }
  const arms = new Map();
  for (const e of sorted) if (e.type === 'model.routed' && e.task) arms.set(e.task, e.meta?.arm || 'cheap-first');
  const byTask = new Map();
  for (const e of ends) { const t = String(e.task || e.meta.task); if (!byTask.has(t)) byTask.set(t, []); byTask.get(t).push(e); }
  const rows = new Map();
  for (const [task, list] of byTask) {
    const type = String((typeof typeOfTask === 'function' && (() => { try { return typeOfTask(task); } catch { return null; } })()) || 'change');
    const lands = (landings.get(task) || []).filter((t) => t >= from && t <= now + DAY);
    const starts = list.map((e, i) => Date.parse(e.meta?.startedAt) || (i ? ts(list[i - 1]) : -Infinity));
    // Each landing is credited to the last session that started before it (a session is "landed" once at most).
    const credited = new Set();
    for (const L of lands) { let j = -1; for (let i = 0; i < list.length; i++) if (starts[i] <= L) j = i; if (j >= 0) credited.add(j); }
    list.forEach((e, i) => {
      const tier = tierOf(e.model);
      const key = `${type}\t${tier}`;
      if (!rows.has(key)) rows.set(key, { type, tier, sessions: 0, tasks: new Set(), landed: 0, tokens: 0, arms: {} });
      const r = rows.get(key);
      r.sessions += 1; r.tasks.add(task); r.tokens += w(e);
      const arm = arms.get(task) || 'default';
      r.arms[arm] = (r.arms[arm] || 0) + 1;
      if (credited.has(i)) r.landed += 1;
    });
  }
  const out = [...rows.values()].map((r) => ({ type: r.type, tier: r.tier, sessions: r.sessions, tasks: r.tasks.size, landed: r.landed, successRate: r.sessions ? Math.round((r.landed / r.sessions) * 1000) / 1000 : null, tokens: Math.round(r.tokens), tokensPerLanded: r.landed ? Math.round(r.tokens / r.landed) : null, arms: r.arms }));
  out.sort((a, b) => a.type.localeCompare(b.type) || TIER_ORDER.indexOf(a.tier) - TIER_ORDER.indexOf(b.tier));
  return { days, holdout, note: holdout > 0 ? `${Math.round(holdout * 100)}% of matching tasks go to the default tier (seeded by the task id)` : HOLDOUT_NOTE, rows: out };
}

/** The figures by starting rung (model-score.mjs byStartRung), or null: no logbook, or an unreadable one, which is said. */
function rungsOrNull() {
  try {
    return readRungs(REPO_ROOT, { events: readRecentEvents(20000), buildRoles: readModels({ root: REPO_ROOT }).routeRoles });
  } catch (err) {
    console.error(`[routing] no figures by rung (${err.message})`);
    return null;
  }
}

const scoresOrNull = () => { try { return readModelScores(REPO_ROOT, { events: readRecentEvents(20000) }); } catch { return null; } };

/** The CLI text for `npm run autonomy -- routing`: with the per-bucket model scores (W4) and the figures by starting rung. */
export function routingText(stats, rp, scores = scoresOrNull(), rungs = rungsOrNull()) {
  const L = [rp.on ? `Cheap-first routing: on for ${rp.cheapFirst.join(', ')} (studio/policy.json "routing"); tiers ${TIER_ORDER.filter((t) => rp.tiers?.[t]).map((t) => `${t} ${rp.tiers[t]}`).join(', ') || 'none listed'}; only models the policy lists.` : `Cheap-first routing: off (${rp.why}).`];
  L.push(`Holdout: ${stats.note}.`);
  L.push(`Per task type and tier, ${stats.days} days of session ends that name their task:`);
  if (!stats.rows.length) L.push('  no session end names a task yet.');
  for (const r of stats.rows) L.push(`  ${r.type} · ${r.tier}: ${r.sessions} session(s) on ${r.tasks} task(s), ${r.landed} landed (success ${r.successRate === null ? '-' : `${Math.round(r.successRate * 100)}%`}), ${r.tokensPerLanded === null ? 'no landing yet' : `${r.tokensPerLanded.toLocaleString()} tokens per landed change`}.`);
  L.push(...scoreLines(scores), ...rungLines(rungs));
  return L.join('\n');
}
