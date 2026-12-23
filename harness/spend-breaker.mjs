/**
 * harness/spend-breaker.mjs — the overnight spend circuit breaker (W4.b, no model call). Before a model dispatch the start
 * gate asks it: rolling 1-hour and 24-hour spend (dollars, and tokens for tools that report no cost) from
 * spend-budget.mjs's own records, against studio/game.json "budget": { hourlyUsdCap, dailyUsdCap,
 * hourlyTokenCap, dailyTokenCap, softCapRatio: 0.8, criticalRoles: [] } ("budget.breaker": false turns it off; a cap of
 * 0 or none leaves that window uncapped). Under the soft cap: normal. Soft cap to 99%: a routine start moves to the policy's
 * cheapest tier. At 100%: new non-critical
 * starts pause, one `budget_breaker` alert per breach (.studio/spend-breaker.json), until the window clears. Caps with no cost
 * row: normal, MISSING TELEMETRY, one warning a day. Critical: P0, a fix the train filed, or a listed role; a start by
 * hand is never paused (it is told the state).
 */
import path from 'node:path';
import { emitEvent, readRecentEvents, REPO_ROOT } from './event.mjs';
import { readJson, writeJson } from './fsafe.mjs';
import { queueNotice } from './comm-notice.mjs';
import { spendTotal } from './spend-budget.mjs';
import { routingPolicy } from './routing.mjs';
import { readPolicy } from './policy-rules.mjs';
import { configuredPacingMode, logAdvisoryPass, provenanceOf } from './pacing-mode.mjs';

/** What it says when no session in reach has a cost: never read as zero. */
export const MISSING = 'MISSING TELEMETRY';
export const SOFT_CAP_RATIO = 0.8;
export const ALERT = 'budget_breaker';
const HOUR = 3600000;
const WIN = { '1h': HOUR, '24h': 24 * HOUR };
const pos = (x) => (Number.isFinite(Number(x)) && Number(x) > 0 ? Number(x) : 0);
const pct = (r) => `${Math.round(r * 100)}%`;
const ms = (x) => (typeof x === 'number' ? x : Date.parse(x) || 0);

/** The breaker's settings from a studio/game.json object: { on, capped, caps, softCapRatio, criticalRoles }. */
export function breakerConfig(game = {}) {
  const b = game && typeof game.budget === 'object' && game.budget ? game.budget : {};
  const caps = { hourlyUsdCap: pos(b.hourlyUsdCap), dailyUsdCap: pos(b.dailyUsdCap), hourlyTokenCap: pos(b.hourlyTokenCap),
    dailyTokenCap: pos(b.dailyTokenCap) };
  const soft = Number(b.softCapRatio);
  const pacingMode = configuredPacingMode(null, b.pacingMode ?? null);
  return { on: b.breaker !== false, capped: Object.values(caps).some((c) => c > 0), ...caps, pacingMode,
    softCapRatio: Number.isFinite(soft) && soft > 0 && soft < 1 ? soft : SOFT_CAP_RATIO,
    criticalRoles: (Array.isArray(b.criticalRoles) ? b.criticalRoles : []).map((r) => String(r).toLowerCase()) };
}

/** When the breached window falls back under its cap: the oldest records age out one by one. null when unknown. */
function resumeAtOf(entries, { window, kind, cap, now }) {
  const w = WIN[window];
  const list = (entries || []).filter((e) => ms(e.ts) > now - w && ms(e.ts) <= now).sort((a, b) => ms(a.ts) - ms(b.ts));
  let sum = list.reduce((s, e) => s + (Number(e[kind]) || 0), 0);
  for (const e of list) {
    sum -= Number(e[kind]) || 0;
    if (sum < cap) return new Date(ms(e.ts) + w).toISOString();
  }
  return null;
}

/**
 * The verdict for these sums: { action: 'normal'|'downgrade_cheapest'|'pause'|'advisory', emitAlert, reason, window, resumeAt }.
 * A sum of null is unknown (no cost row): it is never read as zero. alerted: this breach already has its alert.
 */
export function evalSpendBreaker({ spend1hUsd = null, spend24hUsd = null, tokens1h = null, tokens24h = null, cfg = {},
  alerted = false, now = Date.now(), entries = [], source = undefined } = {}) {
  const c = cfg.capped === undefined ? breakerConfig({ budget: cfg }) : cfg;
  const none = { emitAlert: false, window: null, resumeAt: null };
  if (c.on === false) return { action: 'normal', reason: 'off (budget.breaker: false)', ...none };
  const all = [['1h', 'usd', spend1hUsd, c.hourlyUsdCap], ['24h', 'usd', spend24hUsd, c.dailyUsdCap],
    ['1h', 'tokens', tokens1h, c.hourlyTokenCap], ['24h', 'tokens', tokens24h, c.dailyTokenCap]].filter((x) => x[3] > 0);
  if (!all.length) return { action: 'normal', reason: 'no cap set', ...none };
  const known = all.filter((x) => x[2] !== null && x[2] !== undefined && Number.isFinite(Number(x[2])));
  if (!known.length) return { action: 'normal', reason: MISSING, telemetry: 'missing', ...none };
  const [window, kind, spent, cap] = known.map((x) => [...x, Number(x[2]) / x[3]]).sort((a, b) => b[4] - a[4])[0];
  const ratio = Number(spent) / cap;
  const what = `${window} ${kind === 'usd' ? `$${Math.round(spent * 100) / 100} of $${cap}` : `${spent} of ${cap} tokens`}`;
  const gap = known.length < all.length ? `; ${MISSING} for ${all.length - known.length} capped window(s)` : '';
  if (ratio >= 1) {
    const hard = `hard cap: ${what} (${pct(ratio)})${gap}`;
    if (c.pacingMode === 'advisory') {
      return { action: 'advisory', emitAlert: !alerted, reason: `advisory only (budget.pacingMode: advisory): ${hard}`, window, kind,
        resumeAt: null, source: provenanceOf(source) };
    }
    return { action: 'pause', emitAlert: !alerted, reason: hard, window, kind,
      resumeAt: resumeAtOf(entries, { window, kind, cap, now }), source: provenanceOf(source) };
  }
  if (ratio >= c.softCapRatio) {
    return { action: 'downgrade_cheapest', emitAlert: false, reason: `soft cap: ${what} (${pct(ratio)})${gap}`, window, kind,
      resumeAt: null };
  }
  return { action: 'normal', reason: `ok: ${what} (${pct(ratio)})${gap}`, ...none };
}

/**
 * Rolling 1-hour and 24-hour spend, from spend-budget.mjs's records (session ends, Vertex's live usage log): { h1, h24, entries }
 * with each window { usd, tokens, costRows, missing, entries }. usd is null when no session in reach has a cost.
 */
export function spendWindows({ now = Date.now(), events = null, usage = null } = {}) {
  const evs = events || readRecentEvents(20000);
  const windowOf = (w) => {
    const rec = spendTotal({ since: now - w + 1, until: now, events: evs, usage });
    // A tool that reports no cost still reports tokens: its sessions count for the token caps and make the dollars unknown.
    const bare = evs.filter((e) => e.type === 'agent.session.end' && ms(e.ts) > now - w && ms(e.ts) <= now
      && !Number.isFinite(Number(e.meta?.costUsd ?? NaN)))
      .map((e) => ({ ts: ms(e.ts), usd: 0, tokens: (Number(e.tokensIn) || 0) + (Number(e.tokensOut) || 0) }));
    return { usd: rec.entries.length ? rec.usd : null, tokens: rec.tokens + bare.reduce((n, e) => n + e.tokens, 0),
      tokenRows: rec.entries.length + bare.filter((e) => e.tokens).length, costRows: rec.entries.length, missing: bare.length,
      entries: [...rec.entries, ...bare] };
  };
  const [h1, h24] = [windowOf(WIN['1h']), windowOf(WIN['24h'])];
  // An hour with no session at all is $0 when the day has cost telemetry; an hour of cost-less sessions stays unknown.
  if (h1.usd === null && !h1.missing && h24.usd !== null) h1.usd = 0;
  return { h1, h24, entries: h24.entries };
}

/** Is this start critical? task: { id, priority, role, addedBy, meta } (or an id: its task.added event decides). */
export function isCritical(task, { cfg = breakerConfig({}), role = '', events = null } = {}) {
  let t = task && typeof task === 'object' ? task : null;
  if (!t && task) {
    const ev = (events || readRecentEvents(20000)).filter((e) => e.type === 'task.added' && e.task === task).at(-1);
    const m = String(ev?.msg || '').match(/\[(P\d)\] \(([^)]*)\)/);
    t = ev ? { id: task, priority: m?.[1], role: m?.[2], addedBy: ev.agent, meta: ev.meta || {} } : { id: task };
  }
  const r = String(t?.role || role || '').toLowerCase();
  if (String(t?.priority || '').toUpperCase() === 'P0') return true;
  if (/(^|-)train$/.test(String(t?.addedBy || '')) && (t?.meta?.type === 'bug' || /^fix\b/i.test(String(t?.title || '')))) return true;
  return Boolean(r && cfg.criticalRoles.includes(r));
}

const stateFile = (root) => path.join(root, '.studio', 'spend-breaker.json');

/**
 * Applies a verdict to the breach state: one alert when a breach opens, a resume note when it clears, one missing-
 * telemetry warning a day. Returns { state, emitted: [{ type, alert? }] } (the events it sent).
 */
export function recordBreaker(state, verdict, { now = Date.now(), emit = emitEvent, notice = () => {} } = {}) {
  const s = { breach: state?.breach || null, telemetryDay: state?.telemetryDay || null };
  const emitted = [];
  const send = (ev) => { emitted.push(ev); try { emit(ev); } catch { /* the verdict stands without its event */ } };
  if (verdict.action === 'pause' && !s.breach) {
    s.breach = { window: verdict.window, kind: verdict.kind, at: new Date(now).toISOString(), resumeAt: verdict.resumeAt };
    const until = verdict.resumeAt ? ` (about ${verdict.resumeAt.slice(0, 16)})` : '';
    const msg = `Spend breaker: ${verdict.reason}. New non-critical sessions pause until the ${verdict.window} window `
      + `clears${until}; critical work and starts by hand go on.`;
    send({ type: 'budget.breaker', agent: 'watchdog', to: 'orchestrator', status: 'blocked', msg,
      meta: { alert: ALERT, ...s.breach, cc: ['human'] } });
    try { notice({ key: `${ALERT}:${s.breach.window}:${s.breach.at}`, text: msg }); } catch { /* a notice is best effort */ }
  } else if (verdict.action !== 'pause' && s.breach) {
    const msg = `Spend breaker: the ${s.breach.window} window cleared (${verdict.reason}); new sessions start again.`;
    const meta = { resumed: true, window: s.breach.window };
    send({ type: 'budget.breaker', agent: 'watchdog', to: 'orchestrator', status: 'ok', msg, meta });
    s.breach = null;
  }
  const day = new Date(now).toISOString().slice(0, 10);
  if (verdict.reason === MISSING && s.telemetryDay !== day) {
    s.telemetryDay = day;
    const msg = `Spend breaker: caps are set but no session in reach has a cost (${MISSING}); it cannot judge spend.`;
    send({ type: 'budget.breaker', agent: 'watchdog', to: 'orchestrator', status: 'warn', msg, meta: { telemetry: 'missing' } });
  }
  return { state: s, emitted };
}

/** The model a routine start moves to under the soft cap: the policy's cheapest tier (routing.mjs routingPolicy). */
export function cheapestTier(rp) {
  const model = rp?.tiers?.cheap || null;
  return { model, why: model ? "the policy's cheapest tier" : 'the policy names no cheap tier, so it keeps its route' };
}

/**
 * The start gate's question: { action, reason, deny, model, critical, alerted, resumeAt }. deny: a pause holds this
 * start; model: the soft cap's model for a routine start (null keeps the route). deps inject game, events, usage,
 * emit, notice, readState, writeState, rp (tests); defaults read the studio at `root`.
 */
export function breakerVerdict({ root = REPO_ROOT, task = null, role = '', byHand = false, now = Date.now(), deps = {} } = {}) {
  const cfg = breakerConfig(deps.game || readJson(path.join(root, 'studio', 'game.json'), {}) || {});
  if (!cfg.on || !cfg.capped) return { action: 'normal', reason: cfg.on ? 'no cap set' : 'off', deny: false, model: null };
  const events = deps.events || null;
  const w = spendWindows({ now, events, usage: deps.usage || null });
  const read = deps.readState || (() => readJson(stateFile(root), {}) || {});
  const write = deps.writeState || ((s) => writeJson(stateFile(root), s));
  const before = read();
  const v = evalSpendBreaker({ spend1hUsd: w.h1.usd, spend24hUsd: w.h24.usd, tokens1h: w.h1.tokenRows ? w.h1.tokens : null,
    tokens24h: w.h24.tokenRows ? w.h24.tokens : null, cfg, alerted: Boolean(before.breach), now, entries: w.entries });
  const notice = deps.notice || ((a) => queueNotice({ ...a, kind: 'budget', root }));
  const rec = recordBreaker(before, v, { now, emit: deps.emit || emitEvent, notice });
  if (JSON.stringify(rec.state) !== JSON.stringify({ breach: before.breach || null, telemetryDay: before.telemetryDay || null })) {
    try { write(rec.state); } catch { /* the next check writes it */ }
  }
  const base = { action: v.action, reason: v.reason, resumeAt: v.resumeAt || rec.state.breach?.resumeAt || null,
    alerted: rec.emitted.some((e) => e.meta?.alert === ALERT), deny: false, model: null };
  if (v.action === 'advisory') logAdvisoryPass({ where: 'spend-breaker', what: v.reason, source: v.source, role });
  if (v.action === 'normal' || v.action === 'advisory' || byHand) return { ...base, critical: null };
  const critical = isCritical(task, { cfg, role, events });
  if (v.action === 'pause') return { ...base, critical, deny: !critical };
  if (critical) return { ...base, critical };
  const rp = deps.rp || routingPolicy(readPolicy({ root }));
  const pick = cheapestTier(rp);
  return { ...base, critical, model: pick.model, modelWhy: pick.why };
}
