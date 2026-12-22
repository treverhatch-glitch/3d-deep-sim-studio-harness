/**
 * qa/selftest-w4-routing.mjs: fair data-driven model routing (harness/model-score.mjs inside routing.mjs routeFor) and the
 * overnight spend breaker (harness/spend-breaker.mjs through start-gate.mjs). Pure: stand-in logbook rows, injected now.
 * W4-1  the cheapest model proven in the task's (task_tier, engine) bucket wins; below the 75% floor it does not; buckets
 *       do not leak.
 * W4-2  only lane_own reds count against a model.   W4-3  a claim expiry while queued for a train is neutral; a proven
 *       no-op is a success, an unproven one is not.  W4-4  no cost row: MISSING TELEMETRY, nothing estimated; the
 *       kill-switch gives today's route.  W4-5  soft cap downgrades routine starts, hard cap pauses non-critical ones
 *       with exactly one alert per breach, resumes by itself, and caps with no cost row stay normal (MISSING TELEMETRY).
 */
import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

export async function selftest({ dir, report, tmpRoot }) {
  const check = async (name, fn) => {
    try { const [ok, detail] = await fn(); report(name, Boolean(ok), detail || ''); } catch (e) { report(name, false, e.stack || String(e)); }
  };
  const mod = (f) => import(pathToFileURL(path.join(dir, 'harness', f)).href);
  let ms = {}; let rt = {}; let sb = {}; let sg = {}; let pr = {};
  try { ms = await mod('model-score.mjs'); } catch { /* old code: each check below fails */ }
  try { sb = await mod('spend-breaker.mjs'); } catch { /* as above */ }
  rt = await mod('routing.mjs');
  sg = await mod('start-gate.mjs');
  pr = await mod('policy-rules.mjs');
  const now = Date.parse('2026-12-10T12:00:00Z');
  const iso = (hAgo) => new Date(now - hAgo * 3600000).toISOString();
  const routingDoc = { cheapFirst: ['chore'], tiers: { cheap: 'model-c', top: 'model-b' }, models: ['model-a'] };
  const policyOf = (extra = {}) => {
    // owner decision D5 (22 Dec 2026): data-driven routing is off unless the policy says so; this unit tests it switched on.
    const doc = { routing: { ...routingDoc, dataDriven: true, ...extra } };
    return { counts: true, doc, effective: { routing: pr.routingOf(doc.routing) } };
  };
  const policy = policyOf();
  const task = { id: 'T-1', type: 'chore', task_tier: 'small', engine: 'unity' };

  // n lanes of `model` in (tier, engine): `landed` land, the rest drop with a red of `cat` (null: no category).
  let seq = 0;
  const fixture = (model, { tier = 'small', engine = 'unity', n = 10, landed = 10, cat = 'lane_own', cost = 0.1, points = 1 } = {}) => {
    const lanes = []; const reds = []; const sessions = [];
    for (let i = 0; i < n; i++) {
      const t = `T-${model}-${tier}-${seq++}`;
      const ok = i < landed;
      sessions.push({ ts: iso(30 + i), started_at: iso(30 + i), ended_at: iso(29 + i), task: t, model, cost_usd: cost });
      lanes.push({ ts: iso(28 + i), task: t, train_id: `tr${i}`, outcome: ok ? 'landed' : 'dropped', task_tier: tier, engine,
        size_points: points });
      if (!ok) reds.push({ ts: iso(28 + i), task: t, train_id: `tr${i}`, fail_category: cat });
    }
    return { lanes, reds, sessions };
  };
  const merge = (...fx) => ({ lanes: fx.flatMap((f) => f.lanes), reds: fx.flatMap((f) => f.reds), sessions: fx.flatMap((f) => f.sessions) });
  const score = (data, extra = {}) => ms.scoreModels({ ...data, now, ...extra });
  const route = (scores, pol = policy) => rt.routeFor(task, { policy: pol, events: [], env: {}, scores });
  const rowOf = (scores, model, bucket = 'small|unity') => scores.buckets[bucket]?.models?.[model];

  await check('W4-1: a routine task goes to the cheap model proven in its bucket (A 9/10 with one lane_own red over B 10/10)', () => {
    const s = score(merge(fixture('model-a', { landed: 9, cost: 0.1 }), fixture('model-b', { landed: 10, cost: 1 })));
    const r = route(s);
    return [r?.model === 'model-a' && /cheapest proven/.test(r.dataDriven?.reason || ''), JSON.stringify({ r, a: rowOf(s, 'model-a') })];
  });
  await check('W4-1: with A at 6/10 landed (under the 75% floor) the routine task goes to B', () => {
    const s = score(merge(fixture('model-a', { landed: 6, cost: 0.1 }), fixture('model-b', { landed: 10, cost: 1 })));
    const r = route(s);
    return [r?.model === 'model-b' && rowOf(s, 'model-a').status === 'below floor', JSON.stringify(r)];
  });
  await check('W4-1: buckets do not leak (A at 0/10 on another tier does not count against it on this one)', () => {
    const s = score(merge(fixture('model-a', { landed: 9 }), fixture('model-a', { tier: 'large', landed: 0 }),
      fixture('model-b', { landed: 10, cost: 1 })));
    const r = route(s);
    return [r?.model === 'model-a' && rowOf(s, 'model-a').lanes === 10 && rowOf(s, 'model-a', 'large|unity').landShare === 0,
      JSON.stringify({ r, a: rowOf(s, 'model-a') })];
  });

  await check('W4-2: reds categorised infra_testhost, main_red, flaky or none leave the score as it is; lane_own lowers it', () => {
    const shares = {};
    for (const cat of ['infra_testhost', 'main_red', 'flaky', null, 'lane_own']) {
      shares[String(cat)] = rowOf(score(fixture('model-a', { n: 10, landed: 8, cat })), 'model-a').landShare;
    }
    const neutral = ['infra_testhost', 'main_red', 'flaky', 'null'].every((k) => shares[k] === 1);
    return [neutral && shares.lane_own === 0.8, JSON.stringify(shares)];
  });

  const base = fixture('model-a', { n: 8, landed: 6 });
  await check('W4-3: a claim that expired while its lane was queued for a train is neutral (score unchanged)', () => {
    const before = rowOf(score(base), 'model-a');
    const att = [{ task: 'T-x', model: 'model-a', task_tier: 'small', engine: 'unity', endLabel: 'claim-expired', at: iso(5), queued: true }];
    const after = rowOf(score(base, { attempts: att }), 'model-a');
    const unq = rowOf(score(base, { attempts: [{ ...att[0], queued: false }] }), 'model-a');
    return [after.landShare === before.landShare && after.lanes === before.lanes && unq.lanes === before.lanes + 1,
      JSON.stringify({ before, after, unq })];
  });
  await check('W4-3: the reader marks a ledger claim expiry queued from the train queue events (neutral)', () => {
    const root = path.join(tmpRoot, 'w4-reader');
    fs.mkdirSync(path.join(root, '.studio', 'attempts'), { recursive: true });
    fs.writeFileSync(path.join(root, '.studio', 'attempts', 'T-q.json'), JSON.stringify({ task: 'T-q', attempts: [
      { n: 1, at: iso(3), agent: 'b1', endLabel: 'claim-expired' }] }));
    const data = merge(base, { lanes: [], reds: [], sessions: [{ ts: iso(6), started_at: iso(6), task: 'T-q', model: 'model-a', cost_usd: 0.1 }] });
    data.lanes.push({ ts: iso(2), task: 'T-q', outcome: 'deferred', task_tier: 'small', engine: 'unity' });
    const store = { rows: (t) => ({ lane_results: data.lanes, reds: data.reds, sessions: data.sessions })[t] || [], meta: () => null, close() {} };
    const q = ms.readModelScores(root, { now, store, events: [{ ts: iso(4), type: 'task.train.unity.queued', task: 'T-q' }] });
    const nq = ms.readModelScores(root, { now, store, events: [] });
    return [rowOf(q, 'model-a').lanes === 8 && rowOf(nq, 'model-a').lanes === 9, JSON.stringify({ q: rowOf(q, 'model-a'), nq: rowOf(nq, 'model-a') })];
  });
  await check('W4-3: a proven no-op (0 changed files and the accepted close) is a success; an unproven one is not', () => {
    const before = rowOf(score(base), 'model-a');
    const n = { task: 'T-n', model: 'model-a', task_tier: 'small', engine: 'unity', ts: iso(4), changedFiles: 0 };
    const proven = rowOf(score(base, { noops: [{ ...n, proof: true }] }), 'model-a');
    const unproven = rowOf(score(base, { noops: [{ ...n, proof: false }] }), 'model-a');
    return [proven.landed === before.landed + 1 && unproven.landed === before.landed && unproven.lanes === before.lanes + 1,
      JSON.stringify({ before, proven, unproven })];
  });

  await check('W4-4: no cost row gives cost NULL and MISSING TELEMETRY, ranked by land share, nothing estimated', () => {
    const s = score(merge(fixture('model-a', { landed: 8, cost: null }), fixture('model-b', { landed: 10, cost: null })));
    const a = rowOf(s, 'model-a');
    const r = route(s);
    return [a.cost === null && a.costPer === null && a.telemetry === 'MISSING TELEMETRY' && r?.model === 'model-b'
      && /MISSING TELEMETRY/.test(r.dataDriven.reason), JSON.stringify({ a, r })];
  });
  await check('W4-4: routing.dataDriven false gives exactly today\'s routeFor answer', () => {
    const s = score(merge(fixture('model-a', { landed: 9 }), fixture('model-b', { landed: 10, cost: 1 })));
    const off = policyOf({ dataDriven: false });
    const today = rt.routeFor(task, { policy: off, events: [], env: {} });
    const got = route(s, off);
    return [JSON.stringify(got) === JSON.stringify(today) && got.model === 'model-c', JSON.stringify({ got, today })];
  });

  // ---- W4-5: the spend breaker ----
  let scores = null;
  try { scores = score(merge(fixture('model-a', { landed: 9 }), fixture('model-b', { landed: 10, cost: 1 }))); } catch { /* old code */ }
  const rp = rt.routingPolicy(policy);
  const sim = (game) => {
    const st = { state: {}, events: [], rows: [] };
    const deps = () => ({ game, store: { rows: () => st.rows }, events: [], usage: [], emit: (e) => st.events.push(e), notice: () => {},
      readState: () => st.state, writeState: (s) => { st.state = s; }, scores, rp });
    st.at = (t, o = {}) => sb.breakerVerdict({ root: tmpRoot, now: t, deps: deps(), ...o });
    st.spend = (t, usd) => st.rows.push({ ts: new Date(t - 60000).toISOString(), ended_at: new Date(t - 1000).toISOString(), cost_usd: usd, total_tokens: 100 });
    st.alerts = () => st.events.filter((e) => e.meta?.alert === 'budget_breaker').length;
    return st;
  };
  const routine = { id: 'T-r', priority: 'P1', role: 'builder', task_tier: 'small', engine: 'unity' };
  const critical = { id: 'T-c', priority: 'P0', role: 'builder' };
  await check('W4-5: at 85% of the cap a routine start moves to the cheapest qualified model; a critical one keeps its route', () => {
    const st = sim({ budget: { hourlyUsdCap: 10 } });
    st.spend(now, 8.5);
    const r = st.at(now, { task: routine }); const c = st.at(now, { task: critical });
    return [r.action === 'downgrade_cheapest' && r.model === 'model-a' && !r.deny && c.model === null && !c.deny && c.critical === true,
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
    st.rows.push({ ts: iso(1), ended_at: iso(0.5), cost_usd: null, total_tokens: null });
    const a = st.at(now, { task: routine }); const b = st.at(now + 60000, { task: routine });
    const warns = st.events.filter((e) => e.meta?.telemetry === 'missing').length;
    return [a.action === 'normal' && a.reason === 'MISSING TELEMETRY' && b.reason === 'MISSING TELEMETRY' && warns === 1,
      JSON.stringify({ a, warns })];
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
