/**
 * harness/task-tier.mjs — a task's difficulty tier (small | normal | hard) and the model that tier starts on.
 * The tier is the task's own (`task add --tier <t>`, kept as meta.taskTier on its task.added event) or derived from what
 * the board knows: a chain-breaker is hard; else the size class (size 1-2 small, 3 normal, 4-5 hard; no size: chore,
 * docs and test small, else normal). Every task has one. pickTieredModel: small -> the cheap model; normal -> the cheap
 * model on the first try, the strong one on a retry; hard -> the strong one (as a small one's
 * third try). Names: studio/game.json "routing.tiers"
 * { small, normal, normalRetry, hard } over the model-pools.mjs pools' Claude models (claude-sonnet cheap, claude-opus
 * strong). "routing.tiers": false turns tiers off: every route is today's. An explicit --model always wins. The tier is
 * one more input of the two existing routers: pickPool (model-pools.mjs) heads a Claude-first list with it, and launchRoute
 * (routing.mjs) uses tierRoute at an agent start without --model. Pure, except noteTierStart (one signal).
 */
import { signal as signalImpl } from './signals.mjs';
import { tuneMeta } from './task-tune.mjs';
import { tierOf } from './model-tiers.mjs';

export const TASK_TIERS = Object.freeze(['small', 'normal', 'hard']);
/** The pools (harness/model-pools.mjs DEFAULT_MODELS) whose models are a tier map's cheap and strong defaults. */
export const CHEAP_POOL = 'claude-sonnet';
export const STRONG_POOL = 'claude-opus';
const str = (x) => (typeof x === 'string' && x.trim() ? x.trim() : null);
export const validTier = (t) => (TASK_TIERS.includes(String(t || '').toLowerCase()) ? String(t).toLowerCase() : null);

/** small | normal | hard from a task's flag tier, size (1-2, 3, 4-5) or, with none, its type. A chain-breaker is hard. */
export function sizeClass(meta = {}, type = '', { chainBreaker = false } = {}) {
  if (chainBreaker) return 'hard';
  const own = validTier(meta?.taskTier);
  if (own) return own;
  const s = Number(meta?.size);
  if (Number.isFinite(s) && s > 0) return s <= 2 ? 'small' : s >= 4 ? 'hard' : 'normal';
  return ['chore', 'docs', 'test'].includes(String(type || '').toLowerCase()) ? 'small' : 'normal';
}

/** { tier, source: 'flag'|'derived', why } of one task. meta: its task.added meta; type: its type word. */
export function taskTierOf({ meta = {}, type = '', chainBreaker = false } = {}) {
  const tier = sizeClass(meta, type, { chainBreaker });
  if (chainBreaker) return { tier, source: 'derived', why: 'a chain-breaker' };
  if (validTier(meta?.taskTier)) return { tier, source: 'flag', why: `its own tier (task add --tier ${tier})` };
  const s = Number(meta?.size);
  return { tier, source: 'derived', why: Number.isFinite(s) && s > 0 ? `size ${s}` : `no size: type ${type || 'change'}` };
}

/**
 * The tier map in force: { on, map: { small, normal, normalRetry, hard }, why }. game: studio/game.json; pools: the pools
 * of readModels() (or DEFAULT_MODELS.pools). A tier with no model name keeps today's route.
 */
export function tierSettings(game = {}, pools = {}) {
  const t = game?.routing?.tiers;
  if (t === false) return { on: false, map: {}, why: 'studio/game.json "routing.tiers" is false: today\'s routes' };
  const own = t && typeof t === 'object' ? t : {};
  const cheap = str(pools?.[CHEAP_POOL]?.model);
  const strong = str(pools?.[STRONG_POOL]?.model);
  const map = { small: str(own.small) || cheap, normal: str(own.normal) || cheap, normalRetry: str(own.normalRetry) || strong,
    hard: str(own.hard) || strong };
  return { on: true, map, why: Object.keys(own).length ? 'studio/game.json "routing.tiers"' : 'the pools\' Claude models' };
}

/** The tier's model: { model, reason }. explicitModel (a --model) always wins; model null: no name for that tier. */
export function pickTieredModel({ tier = 'normal', attempt = 1, explicitModel = null, map = {} } = {}) {
  if (str(explicitModel)) return { model: str(explicitModel), reason: 'explicit_flag' };
  const t = validTier(tier) || 'normal';
  const [key, reason] = t === 'small' && Number(attempt) > 2 ? ['normalRetry', 'tier_small_third_try_escalate']
    : t === 'small' ? ['small', 'tier_small'] : t === 'hard' ? ['hard', 'tier_hard']
    : Number(attempt) > 1 ? ['normalRetry', 'tier_normal_retry_escalate'] : ['normal', 'tier_normal_first_try'];
  const model = str(map?.[key]);
  return model ? { model, reason } : { model: null, reason: `tier_no_model:${key}` };
}

/** `task add`'s --effort/--model (task-tune.mjs) and --tier: { meta } to keep, or { error }. */
export function tuneAndTier(flags = {}) {
  const tuned = tuneMeta(flags);
  if (tuned.error || flags.tier === undefined) return tuned;
  const tier = validTier(flags.tier);
  if (!tier) return { error: `--tier must be ${TASK_TIERS.join(', ')} (got ${String(flags.tier).slice(0, 20)})` };
  return { meta: { ...tuned.meta, taskTier: tier } };
}

/**
 * The launcher's tier route for a task, or { skip } when the tier does not apply. task: { id, type, role, tool, meta };
 * o: { chainBreaker, failed, settings (tierSettings), routeRoles, fits(model, tool), refine(route) }.
 */
export function tierRoute(task, o = {}) {
  const { chainBreaker = false, failed = 0, settings = { on: false }, routeRoles = [], fits = null, refine = null } = o;
  if (!task?.id) return { skip: 'no task' };
  if (!settings.on) return { skip: settings.why || 'tiers are off' };
  if (!routeRoles.includes(String(task.role || ''))) return { skip: `the ${task.role || 'unknown'} role keeps its own model` };
  const tt = taskTierOf({ meta: task.meta || {}, type: task.type || '', chainBreaker });
  const attempt = Math.max(0, Number(failed) || 0) + 1;
  const p = pickTieredModel({ tier: tt.tier, attempt, map: settings.map });
  if (!p.model) return { skip: `${tt.tier} tier: ${p.reason}` };
  if (task.tool && fits && !fits(p.model, task.tool)) return { skip: `${p.model} does not run on ${task.tool}` };
  const route = { task: task.id, type: task.type || null, matched: `tier ${tt.tier}`, arm: 'tier', tier: tt.tier,
    tierSource: tt.source, attempt, model: p.model, reason: p.reason, failed: attempt - 1,
    why: `${tt.tier} task (${tt.source}: ${tt.why}), attempt ${attempt}: ${p.reason} -> ${p.model}` };
  return refine ? refine(route) : route;
}

/**
 * The data-driven refinement inside the tier's class: pick(models) -> { model, reason } | null (model-score.mjs
 * pickModel over the candidates). Only a candidate of the route model's class (model-tiers.mjs tierOf) may replace it.
 */
export function refineWithinTier(route, { candidates = [], pick = null } = {}) {
  if (!route?.model || typeof pick !== 'function') return route;
  const cls = tierOf(route.model);
  const same = [...new Set(candidates.map(String))].filter((m) => tierOf(m) === cls);
  const p = same.length ? pick(same) : null;
  const dataDriven = { class: cls, model: p?.model || null, reason: p?.reason || 'no candidate of the tier\'s class' };
  if (!p?.model || p.model.toLowerCase() === route.model.toLowerCase()) return { ...route, dataDriven };
  return { ...route, model: p.model, reason: `${route.reason}+data_driven`, dataDriven, why: `${route.why}; data-driven: ${p.reason}` };
}

/**
 * Says one tier_model_picked signal for a start that used the tier: route { task, tier, tierSource, attempt, model,
 * reason } (the launcher's tierRoute or a pool route's tierPick). tierSource missing: read from the task's meta.
 */
export function noteTierStart(route, { meta = null, agent = 'launcher', signal = signalImpl } = {}) {
  if (!route?.task || !route.tier || !route.model) return null;
  const tierSource = route.tierSource || (meta && validTier(meta.taskTier) && !route.chainBreaker ? 'flag' : 'derived');
  const m = { task: route.task, tier: route.tier, tierSource, attempt: Number(route.attempt) || 1, model: route.model,
    reason: route.reason || 'tier' };
  return signal('tier_model_picked', m, { task: route.task, agent,
    msg: `${route.task}: ${m.tier} tier (${tierSource}), attempt ${m.attempt}: starts on ${m.model} (${m.reason})` });
}

/**
 * The supervisor's call after a start on a Line Producer pool route: says tier_model_picked when the route's model is its
 * tier's pick (lr.tierPick from pickPool) and was not changed on the way. events: the recent log (the task's meta).
 */
export function notePoolTierStart(task, lr, { events = [], signal = signalImpl } = {}) {
  const tp = lr?.tierPick;
  if (!task || !tp?.model || lr.model !== tp.model) return null;
  const meta = events.filter((e) => e.type === 'task.added' && e.task === task).pop()?.meta || {};
  return noteTierStart({ ...tp, task }, { meta, agent: 'line-producer', signal });
}
