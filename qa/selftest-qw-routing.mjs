/**
 * qa/selftest-qw-routing.mjs — Quick Wins v2, U-1217n (difficulty-tiered models) and U-1217a (the stats tick).
 * U-1217n: small -> the cheap model, normal -> cheap then strong on attempt 2, hard -> strong, with dataDriven false;
 * an explicit model wins; a task filed without a tier gets a derived one; "routing.tiers": false restores today's pick,
 * in the launcher's route (routing.mjs launchRoute) and in the pool route (model-pools.mjs pickPool).
 * U-1217a: one tick over a cut of the studio PC's real spools and events (studio/handoff/replay/stats-spool-1217.json)
 * fills the core tables, a red with lane_own included; a second tick adds nothing; a tick over budget stops and the
 * next one goes on; a broken spool line is counted and reported.
 */
import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

const load = (dir, rel) => import(pathToFileURL(path.join(dir, 'harness', ...rel.split('/'))).href);
const NOW = Date.parse('2026-12-17T10:00:00.000Z');
const POLICY_OFF = { counts: true, doc: { routing: { dataDriven: false } }, effective: { routing: { cheapFirst: [], tiers: {}, models: [] } } };

function fixture(root) {
  const f = path.join(root || process.env.UNIT_ROOT || '', 'studio', 'handoff', 'replay', 'stats-spool-1217.json');
  return JSON.parse(fs.readFileSync(f, 'utf8'));
}

/** A studio folder with the fixture's events and spools (as the PC wrote them: one JSON a line). */
function makeStudio(tmpRoot, name, fx, game = {}) {
  const root = path.join(tmpRoot, name);
  fs.mkdirSync(path.join(root, '.studio', 'stats'), { recursive: true });
  fs.mkdirSync(path.join(root, 'studio'), { recursive: true });
  fs.writeFileSync(path.join(root, 'studio', 'game.json'), JSON.stringify(game));
  fs.writeFileSync(path.join(root, 'package.json'), '{"version":"0.0.1"}');
  fs.writeFileSync(path.join(root, '.studio', 'events.jsonl'), fx.events.map((e) => JSON.stringify(e)).join('\n') + '\n');
  for (const [k, rows] of Object.entries(fx.spools)) {
    fs.writeFileSync(path.join(root, '.studio', 'stats', `spool-${k}.jsonl`), rows.map((r) => JSON.stringify(r)).join('\n') + '\n');
  }
  return root;
}

async function tierChecks({ dir, report }) {
  const tt = await load(dir, 'task-tier.mjs');
  const mp = await load(dir, 'model-pools.mjs');
  const rt = await load(dir, 'routing.mjs');
  const pools = mp.DEFAULT_MODELS.pools;
  const cheap = pools['claude-sonnet'].model;
  const strong = pools['claude-opus'].model;
  const on = tt.tierSettings({}, pools);
  const p = (tier, attempt = 1, explicitModel = null) => tt.pickTieredModel({ tier, attempt, explicitModel, map: on.map }).model;
  report('QW-U1217n: small -> the cheap model, normal -> cheap then strong on attempt 2, hard -> strong',
    p('small') === cheap && p('small', 2) === cheap && p('normal') === cheap && p('normal', 2) === strong && p('hard') === strong,
    JSON.stringify({ map: on.map }));
  report('QW-U1217n: an explicit model always wins', p('hard', 1, 'model-x') === 'model-x' && p('small', 3, 'model-y') === 'model-y');
  const flagged = tt.tuneAndTier({ tier: 'hard' });
  const bad = tt.tuneAndTier({ tier: 'huge' });
  const derived = [tt.taskTierOf({ meta: { size: 2 } }), tt.taskTierOf({ meta: {}, type: 'bug' }), tt.taskTierOf({ meta: { size: 1 }, chainBreaker: true })];
  report('QW-U1217n: task add --tier is kept (taskTier), a bad one is refused, and a task filed without one gets a derived tier',
    flagged.meta?.taskTier === 'hard' && /--tier must be/.test(bad.error || '') && tt.taskTierOf({ meta: flagged.meta }).source === 'flag'
      && derived.map((d) => `${d.tier}/${d.source}`).join() === 'small/derived,normal/derived,hard/derived', JSON.stringify({ flagged, bad, derived }));
  // The launcher: agent start without --model on a builder task, dataDriven false, no cheap-first policy.
  const events = [
    { type: 'task.added', task: 'T-1', ts: '2026-12-17T08:00:00Z', meta: { size: 1 } },
    { type: 'task.added', task: 'T-2', ts: '2026-12-17T08:00:00Z', meta: { size: 3 } },
    { type: 'task.added', task: 'T-3', ts: '2026-12-17T08:00:00Z', meta: { taskTier: 'hard' } },
    { type: 'task.added', task: 'T-4', ts: '2026-12-17T08:00:00Z', meta: { size: 3 } },
    { type: 'agent.session.start', task: 'T-4', ts: '2026-12-17T08:10:00Z', model: cheap },
    { type: 'task.paused', task: 'T-4', ts: '2026-12-17T08:40:00Z', agent: 'b', msg: 'Handed back T-4: the test is still red' },
  ];
  const seen = [];
  const deps = (game) => ({ policy: POLICY_OFF, game, pools, routeRoles: ['builder', 'engine-porter'], lineStatus: null, scores: null,
    signal: (name, meta) => { seen.push({ name, meta }); return meta; } });
  const route = (id, game = {}, role = 'builder') => rt.launchRoute({ id, type: 'change', role, tool: 'claude' }, { events, deps: deps(game) });
  const r = ['T-1', 'T-2', 'T-3', 'T-4'].map((id) => route(id));
  report('QW-U1217n: agent start without --model uses the tier with dataDriven false (small cheap, normal cheap, hard strong, normal retry strong)',
    r.map((x) => x?.model).join() === [cheap, cheap, strong, strong].join() && r[3].attempt === 2 && r[2].tierSource === 'flag',
    JSON.stringify(r.map((x) => x && { model: x.model, tier: x.tier, src: x.tierSource, attempt: x.attempt })));
  const sig = seen.filter((s) => s.name === 'tier_model_picked');
  report('QW-U1217n: every tiered start says tier_model_picked {task, tier, tierSource, attempt, model, reason}',
    sig.length === 4 && sig.every((s) => ['task', 'tier', 'tierSource', 'attempt', 'model', 'reason'].every((k) => s.meta[k] !== undefined)),
    JSON.stringify(sig));
  const off = route('T-1', { routing: { tiers: false } });
  const director = route('T-1', {}, 'director');
  report('QW-U1217n: the kill-switch routing.tiers false gives today\'s launcher pick (no route), and a director keeps its own model',
    off === null && director === null, JSON.stringify({ off, director }));
  // The pool route: the studio PC routes every size class to claude-opus (studio/models.json); the tier moves the cheap pool first.
  const cfg = { ...mp.readModels({ root: dir }), routes: { small: ['claude-opus'], normal: ['claude-opus'], hard: ['claude-opus'] } };
  const pick = (tiers, size, failed = 0) => mp.pickPool({ size, failed, lastFailedPool: failed ? 'claude-sonnet' : null },
    { cfg: { ...cfg, tiers }, state: mp.poolState(cfg, {}) });
  const tiered = [pick(on, 'small'), pick(on, 'normal'), pick(on, 'normal', 1), pick(on, 'hard')];
  report('QW-U1217n: the pool route takes the tier as one more input (small/normal cheap, normal retry and hard strong) and names it',
    tiered.map((x) => x.model).join() === [cheap, cheap, strong, strong].join() && tiered[0].tierPick?.reason === 'tier_small',
    JSON.stringify(tiered.map((x) => ({ model: x.model, why: x.why, tp: x.tierPick }))));
  const poolSig = [];
  const said = tt.notePoolTierStart('T-3', { model: tiered[3].model, tierPick: tiered[3].tierPick }, { events,
    signal: (n, m) => { poolSig.push({ n, m }); return m; } });
  const changed = tt.notePoolTierStart('T-3', { model: 'model-z', tierPick: tiered[3].tierPick }, { events, signal: () => 'no' });
  report('QW-U1217n: a start on a pool route the tier picked says tier_model_picked (tierSource from the task), a changed model does not',
    said && poolSig[0]?.n === 'tier_model_picked' && poolSig[0].m.tierSource === 'flag' && poolSig[0].m.model === strong && changed === null,
    JSON.stringify({ poolSig, changed }));
  // The built-in routes start small and normal work on another tool's pools: the tier leaves those lists, and a retry's list, as listed.
  const stock = JSON.parse(JSON.stringify(mp.DEFAULT_MODELS)); // the built-in routes, whatever studio/models.json this studio has
  const stockPick = (ctx) => mp.pickPool(ctx, { cfg: { ...stock, tiers: on }, state: mp.poolState(stock, {}) });
  const kept = [stockPick({ size: 'small' }), stockPick({ size: 'normal' }), stockPick({ size: 'normal', failed: 1, lastFailedPool: stock.routes.normal[0] }), stockPick({ size: 'hard' })];
  report('QW-U1217n: a list that starts on another tool\'s pool stays as listed (small, normal, and the first Claude try after that pool failed); hard still names its tier',
    kept[0].pool === stock.routes.small[0] && kept[1].pool === stock.routes.normal[0] && kept[2].pool === stock.escalate.normal[0]
      && kept.slice(0, 3).every((x) => !x.tierPick) && kept[3].tierPick?.reason === 'tier_hard' && stock.pools[stock.routes.small[0]].tool !== 'claude',
    JSON.stringify(kept.map((x) => ({ pool: x.pool, why: x.why, tp: x.tierPick }))));
  const today = [pick(tt.tierSettings({ routing: { tiers: false } }, pools), 'small'), pick(tt.tierSettings({ routing: { tiers: false } }, pools), 'normal')];
  report('QW-U1217n: with routing.tiers false the pool route is today\'s (claude-opus for every class here)',
    today.every((x) => x.model === strong && !x.tierPick), JSON.stringify(today.map((x) => x.why)));
}

async function tickTo(st, root, o, n = 50) {
  const out = [];
  for (let i = 0; i < n; i++) { const r = await st.statsTick(root, o); out.push(r); if (!r.stopped) break; }
  return out;
}

async function statsChecks({ dir, report: say, tmpRoot: tmpBase, root: realRoot }, backend) {
  const report = (name, ok, detail) => say(name.replace(/^(QW-U1217a): /, `$1 [${backend}]: `), ok, detail);
  const tmpRoot = path.join(tmpBase, backend);
  const fx = fixture(realRoot);
  const st = await load(dir, 'stats/tick.mjs');
  const { openStats } = await load(dir, 'stats/store.mjs');
  const sigs = [];
  const warns = [];
  const base = { now: NOW, env: {}, deps: { backend: backend, signal: (n, m) => { sigs.push({ n, m }); return m; }, warn: (m) => warns.push(m), landBusy: () => false } };
  const root = makeStudio(tmpRoot, 'tick-a', fx);
  const t1 = await st.statsTick(root, base);
  const s = await openStats(root, { backend: backend });
  const count = (t, where) => s.count(t, where ? { where } : {});
  const e = fx.expect;
  const lane = s.rows('lane_results', { where: { task: e.landedTask } })[0] || {};
  const drop = s.rows('lane_results', { where: { task: e.droppedTask, outcome: 'dropped' } })[0] || {};
  const own = s.rows('reds', { where: { task: e.droppedTask, train_id: e.droppedTrain } });
  const sess = s.rows('sessions', { where: { agent: e.sessionAgent } })[0] || {};
  report('QW-U1217a: one daemon tick over the real spool cut fills the core tables (sessions, trains, lane_results, reds, job_records, resources, queue_health)',
    t1.ok && t1.ran && ['sessions', 'trains', 'lane_results', 'reds', 'job_records', 'resources', 'queue_health'].every((t) => count(t) > 0)
      && count('resources') === e.spoolLines.resources && count('queue_health') === e.spoolLines.queue_health,
    JSON.stringify({ t1, counts: Object.fromEntries(['sessions', 'trains', 'lane_results', 'reds', 'job_records', 'resources', 'queue_health'].map((t) => [t, count(t)])) }));
  report('QW-U1217a: the handed-back lane gives a red with lane_own (infra-red.mjs finalCategory) and lane rows carry task_tier and size_points',
    own.length === 1 && own[0].fail_category === 'lane_own' && lane.task_tier === e.landedTier && lane.size_points === e.landedSizePoints
      && drop.task_tier === e.droppedTier, JSON.stringify({ own, lane, drop }));
  report('QW-U1217a: the session row keeps its model and cost_usd from the session end',
    sess.model && Math.abs(Number(sess.cost_usd) - e.sessionCostUsd) < 1e-9, JSON.stringify(sess));
  const sig = sigs.filter((x) => x.n === 'stats_tick_rows');
  report('QW-U1217a: the tick says stats_tick_rows {rows: {table: n}, ms, backlogLines, backend}',
    sig.length === 1 && sig[0].m.rows.lane_results >= 2 && Number.isFinite(sig[0].m.ms) && sig[0].m.backlogLines === 0 && sig[0].m.backend === s.kind,
    JSON.stringify(sig));
  const totals = Object.fromEntries(Object.keys(t1.rows).map((t) => [t, count(t)]));
  s.close();
  const t2 = await st.statsTick(root, base);
  const s2 = await openStats(root, { backend: backend });
  const again = Object.fromEntries(Object.keys(t1.rows).map((t) => [t, s2.count(t)]));
  s2.close();
  report('QW-U1217a: a second tick adds nothing (no double count) and says no signal',
    t2.ok && JSON.stringify(t2.rows) === '{}' && JSON.stringify(again) === JSON.stringify(totals) && sigs.filter((x) => x.n === 'stats_tick_rows').length === 1,
    JSON.stringify({ t2, totals, again }));
  // Over budget: 7 rows a tick, then 1500 ms of a clock that moves 1000 ms per look.
  const rootB = makeStudio(tmpRoot, 'tick-b', fx, { statsTick: { maxRows: 7 } });
  const runs = await tickTo(st, rootB, { ...base, deps: { ...base.deps, signal: () => null } });
  const sb = await openStats(rootB, { backend: backend });
  const totB = Object.fromEntries(Object.keys(totals).map((t) => [t, sb.count(t)]));
  sb.close();
  report('QW-U1217a: a tick over its row budget stops, says what is left, and the next ticks go on to the same totals',
    runs.length > 2 && runs[0].stopped && runs[0].backlogLines > 0 && Object.values(runs[0].rows).reduce((a, b) => a + b, 0) <= 8
      && !runs.at(-1).stopped && JSON.stringify(totB) === JSON.stringify(totals), JSON.stringify({ n: runs.length, first: runs[0], totB, totals }));
  let t = 0;
  const rootC = makeStudio(tmpRoot, 'tick-c', fx, { statsTick: { maxMs: 1500 } });
  const slow = await st.statsTick(rootC, { ...base, deps: { ...base.deps, signal: () => null, clock: () => (t += 1000) } });
  report('QW-U1217a: a tick over its time budget stops early and leaves the rest for the next tick',
    slow.ok && slow.stopped && slow.backlogLines > 0, JSON.stringify(slow));
  // A torn line in a spool (as a crash mid-append leaves): counted, said, and the good lines still go in.
  const rootD = makeStudio(tmpRoot, 'tick-d', fx);
  fs.appendFileSync(path.join(rootD, '.studio', 'stats', 'spool-resources.jsonl'), '{"ts":"2026-12-16T02:00:00Z","ram_fr\n');
  const w0 = warns.length;
  const torn = await st.statsTick(rootD, base);
  const sd = await openStats(rootD, { backend: backend });
  const res = sd.count('resources');
  sd.close();
  report('QW-U1217a: a broken spool line is counted and reported, the rest goes in',
    torn.ok && torn.bad['spool-resources'] === 1 && res === e.spoolLines.resources && /did not parse/.test(warns.slice(w0).join('|')),
    JSON.stringify({ bad: torn.bad, res, warns: warns.slice(w0) }));
  const busy = await st.statsTick(rootD, { ...base, deps: { ...base.deps, landBusy: () => true } });
  const offR = await st.statsTick(makeStudio(tmpRoot, 'tick-e', fx, { stats: false }), base);
  report('QW-U1217a: no tick while a land run holds the land lock, and "stats": false turns it off',
    busy.ran === false && /land lock/.test(busy.why) && offR.ran === false && /"stats" is false/.test(offR.why), JSON.stringify({ busy, offR }));
  const fail = await st.statsTick(rootD, { ...base, deps: { ...base.deps, landBusy: () => { throw new Error('EACCES'); } } });
  report('QW-U1217a: a failing tick is said and returned (retried next tick), never swallowed',
    fail.ok === false && /EACCES/.test(fail.why) && warns.some((m) => /tick failed \(EACCES\)/.test(m)), JSON.stringify(fail));
}

export async function selftest(ctx) {
  await tierChecks(ctx);
  await statsChecks(ctx, 'sqlite');
  await statsChecks(ctx, 'jsonl');
}
