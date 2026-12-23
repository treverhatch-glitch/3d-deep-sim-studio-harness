/**
 * qa/selftest-w4-routing.mjs: the overnight spend breaker (harness/spend-breaker.mjs through start-gate.mjs) on made-up session ends
 * with an injected clock. W4-5: the soft cap moves routine starts to the policy's cheapest tier, the hard cap pauses non-critical ones
 * with exactly one alert a breach and resumes by itself, and caps with no cost on record stay normal (MISSING TELEMETRY).
 */
import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

export async function selftest({ dir, report, tmpRoot }) {
  const check = async (name, fn) => {
    try { const [ok, detail] = await fn(); report(name, Boolean(ok), detail || ''); } catch (e) { report(name, false, e.stack || String(e)); }
  };
  const mod = (f) => import(pathToFileURL(path.join(dir, 'harness', f)).href);
  let rt = {}; let sb = {}; let sg = {}; let pr = {};
  try { sb = await mod('spend-breaker.mjs'); } catch { /* as above */ }
  rt = await mod('routing.mjs');
  sg = await mod('start-gate.mjs');
  pr = await mod('policy-rules.mjs');
  const now = Date.parse('2026-12-10T12:00:00Z');
  const iso = (hAgo) => new Date(now - hAgo * 3600000).toISOString();
  const routingDoc = { cheapFirst: ['chore'], tiers: { cheap: 'model-c', top: 'model-b' }, models: ['model-a'] };
  const policyOf = (extra = {}) => {
    const doc = { routing: { ...routingDoc, ...extra } };
    return { counts: true, doc, effective: { routing: pr.routingOf(doc.routing) } };
  };
  const policy = policyOf();
  // ---- W4-5: the spend breaker ----
  const rp = rt.routingPolicy(policy);
  const sim = (game) => {
    const st = { state: {}, events: [], rows: [] };
    const deps = () => ({ game, events: st.rows, usage: [], emit: (e) => st.events.push(e), notice: () => {},
      readState: () => st.state, writeState: (s) => { st.state = s; }, rp });
    st.at = (t, o = {}) => sb.breakerVerdict({ root: tmpRoot, now: t, deps: deps(), ...o });
    st.spend = (t, usd, tokensIn = 100) => st.rows.push({ type: 'agent.session.end', ts: new Date(t - 1000).toISOString(), tokensIn, meta: usd === null ? {} : { costUsd: usd } });
    st.alerts = () => st.events.filter((e) => e.meta?.alert === 'budget_breaker').length;
    return st;
  };
  const routine = { id: 'T-r', priority: 'P1', role: 'builder', task_tier: 'small', engine: 'unity' };
  const critical = { id: 'T-c', priority: 'P0', role: 'builder' };
  await check('W4-5: at 85% of the cap a routine start moves to the cheapest tier of the policy; a critical one keeps its route', () => {
    const st = sim({ budget: { hourlyUsdCap: 10 } });
    st.spend(now, 8.5);
    const r = st.at(now, { task: routine }); const c = st.at(now, { task: critical });
    return [r.action === 'downgrade_cheapest' && r.model === 'model-c' && !r.deny && c.model === null && !c.deny && c.critical === true,
      JSON.stringify({ r, c })];
  });
  await check('W4-5: at 100% a non-critical start pauses; a critical one and a start by hand go through (startGate)', () => {
    const st = sim({ budget: { hourlyUsdCap: 10 } });
    st.spend(now, 10);
    const gate = (o) => sg.startGate({ role: 'builder', tool: 'alpha', now, env: {}, ...o, deps: { autostartOn: () => true,
      readWinddown: () => null, budgetStatus: () => [], exhaustedUntil: () => null, spendBreaker: (a) => st.at(now, a) } });
    const a = gate({ task: routine }); const b = gate({ task: critical }); const c = gate({ task: routine, byHand: true });
    return [!a.allow && /spend breaker/.test(a.reasons[0]) && b.allow && c.allow && c.breaker?.action === 'pause',
      JSON.stringify({ a, b, c })];
  });
  await check('W4-5: repeated checks in one breach emit exactly ONE budget_breaker alert; clearing resumes; a new breach alerts again', () => {
    const st = sim({ budget: { hourlyUsdCap: 10 } });
    st.spend(now, 12);
    const v = [st.at(now, { task: routine }), st.at(now + 60000, { task: routine }), st.at(now + 120000, { task: routine })];
    const one = st.alerts() === 1 && v.every((x) => x.deny) && v[0].resumeAt;
    const later = now + 2 * 3600000;
    const cleared = st.at(later, { task: routine });
    const resumed = cleared.action === 'normal' && !cleared.deny && st.alerts() === 1 && st.state.breach === null;
    st.spend(later + 60000, 11);
    st.at(later + 60000, { task: routine }); st.at(later + 120000, { task: routine });
    return [one && resumed && st.alerts() === 2, JSON.stringify({ alerts: st.alerts(), v0: v[0], cleared, state: st.state })];
  });
  await check('W4-5: budget.breaker false turns it off', () => {
    const st = sim({ budget: { hourlyUsdCap: 10, breaker: false } });
    st.spend(now, 50);
    const r = st.at(now, { task: routine });
    return [r.action === 'normal' && !r.deny && st.events.length === 0, JSON.stringify(r)];
  });
  await check('W4-5: caps with no cost row give normal with MISSING TELEMETRY and one warning a day', () => {
    const st = sim({ budget: { hourlyUsdCap: 10, dailyUsdCap: 50 } });
    st.spend(now, null, 0);
    const a = st.at(now, { task: routine }); const b = st.at(now + 60000, { task: routine });
    const warns = st.events.filter((e) => e.meta?.telemetry === 'missing').length;
    return [a.action === 'normal' && a.reason === 'MISSING TELEMETRY' && b.reason === 'MISSING TELEMETRY' && warns === 1,
      JSON.stringify({ a, warns })];
  });
  await check('W4-5: a tool that reports tokens and no cost still counts against a token cap', () => {
    const st = sim({ budget: { hourlyTokenCap: 1000 } });
    st.spend(now, null, 1200);
    const r = st.at(now, { task: routine });
    return [r.action === 'pause' && r.deny && /1200 of 1000 tokens/.test(r.reason), JSON.stringify(r)];
  });
  await check('a Claude model at an effort gives its rung; one with none gives none', () => {
    const got = [rt.rungOf('claude-opus-5-6', 'high'), rt.rungOf('model-x', 'high'), rt.rungOf('claude-opus-5-6', null)];
    return [/^T[1-5]$/.test(got[0]) && got[1] === null && got[2] === null, JSON.stringify(got)];
  });
  await check('W4-5: the pure verdict: 85% downgrades, 100% pauses with one alert, an unset cap is not capped', () => {
    const cfg = sb.breakerConfig({ budget: { hourlyUsdCap: 10, dailyUsdCap: 0 } });
    const s = sb.evalSpendBreaker({ spend1hUsd: 8.5, spend24hUsd: 999, cfg, now });
    const p1 = sb.evalSpendBreaker({ spend1hUsd: 10, cfg, now });
    const p2 = sb.evalSpendBreaker({ spend1hUsd: 10, cfg, now, alerted: true });
    return [s.action === 'downgrade_cheapest' && p1.action === 'pause' && p1.emitAlert && p2.action === 'pause' && !p2.emitAlert,
      JSON.stringify({ s, p1, p2 })];
  });
}
