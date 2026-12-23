/**
 * qa/selftest-qw-routing.mjs — Quick Wins v2, U-1217n (difficulty-tiered models).
 * U-1217n: small -> the cheap model, normal -> cheap then strong on attempt 2, hard -> strong, with dataDriven false;
 * an explicit model wins; a task filed without a tier gets a derived one; "routing.tiers": false restores today's pick,
 * in the launcher's route (routing.mjs launchRoute) and in the pool route (model-pools.mjs pickPool).
 */
import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

const load = (dir, rel) => import(pathToFileURL(path.join(dir, 'harness', ...rel.split('/'))).href);
const NOW = Date.parse('2026-12-17T10:00:00.000Z');
const POLICY_OFF = { counts: true, doc: { routing: {} }, effective: { routing: { cheapFirst: [], tiers: {}, models: [] } } };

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
  const deps = (game) => ({ policy: POLICY_OFF, game, pools, routeRoles: ['builder', 'engine-porter'], lineStatus: null,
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

export async function selftest(ctx) {
  await tierChecks(ctx);
}
