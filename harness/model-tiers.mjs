/**
 * harness/model-tiers.mjs — per-role model defaults, as a strong suggestion (2.29.2). Nothing is enforced.
 *
 * Test #4's overnight run put the top tier on every role: 104 of 104 sessions. The suggestion:
 * builders and the Producer on a mid tier, the planner, the Director and hard ports on the top tier,
 * summaries and check-ins on a cheap tier, and the reviewer from another model family.
 * If the game dev sets the top tier on every role anyway, the War Room shows a warning they accept
 * with one click (and `npm run models:check` prints it); the studio runs either way.
 * TIERS, at the end, is the Claude 5.6 ladder (model and effort): model-pools.mjs and task-tune.mjs read it.
 */
import fs from 'node:fs';
import path from 'node:path';
import { STUDIO_STATE_DIR, emitEvent, readRecentEvents } from './event.mjs';
import { modelFamily } from './families.mjs';
import { LIMIT_STOP } from './budget.mjs';
import { harnessCaused, personCaused, refreshCaused } from './busy.mjs';
import { roleKey } from './helpers.mjs';
import { CLAUDE_MODELS, modelRow } from './models.config.mjs';

export const ROLES_CHECKED = ['producer', 'director', 'planner', 'builder', 'reviewer', 'qa-playtester'];
export const SUGGESTED = {
  producer: 'mid', builder: 'mid', director: 'top', planner: 'top', 'engine-porter': 'top', reviewer: 'mid (another family)', 'qa-playtester': 'cheap', watch: 'cheap', summary: 'cheap',
};
export const TIER_EXAMPLES = { top: 'claude-opus-*, gpt-5*, gemini-*-pro, grok-4', mid: 'claude-sonnet-*, grok-*-fast, gpt-*-mini', cheap: 'claude-haiku-*, gemini-*-flash, glm-*, deepseek-*-flash' };
export const WARNING_TEXT = 'Overpowered models on every task may not be efficient and can weaken cross-family checks.';
const ACCEPT_FILE = path.join(STUDIO_STATE_DIR, 'model-warning.json');

/** top | mid | cheap | unknown, from the model's name. */
export function tierOf(model) {
  const m = String(model || '').toLowerCase();
  if (!m || m === 'unknown') return 'unknown';
  if (/haiku|flash|nano|lite|\bglm|small|\b\d+b\b|-\d+b\b|qwen2\.5-coder|llama/.test(m)) return 'cheap';
  if (/[-_]mini\b|sonnet|fast/.test(m)) return 'mid';
  if (/opus|fable|mythos|gemini-[\d.]+-pro|-pro\b|grok-4|gpt-5|\bo3\b|o3-/.test(m)) return 'top';
  return 'mid';
}


/** The model each role would start on (its STUDIO_<ROLE>_MODEL, else STUDIO_AGENT_MODEL), and models seen in the last day. */
export function roleModels(env = process.env, events = readRecentEvents(20000), now = Date.now()) {
  const configured = ROLES_CHECKED.map((role) => ({ role, model: env[`STUDIO_${roleKey(role)}_MODEL`] || env.STUDIO_AGENT_MODEL || null })).filter((r) => r.model);
  const seen = {};
  for (const e of events) if (e.type === 'agent.session.start' && Date.parse(e.ts) > now - 86400000 && e.model && e.model !== 'unknown') seen[e.meta?.role || 'agent'] = e.model;
  return { configured, seen: Object.entries(seen).map(([role, model]) => ({ role, model })) };
}

/**
 * The warning: shown when every role the studio is set to (or ran in the last day) is on the top tier,
 * and the game dev hasn't accepted this exact set of models.
 */
export function modelWarning(env = process.env, events = readRecentEvents(20000), now = Date.now()) {
  const { configured, seen } = roleModels(env, events, now);
  const rows = configured.length ? configured : seen;
  const roles = rows.map((r) => ({ ...r, tier: tierOf(r.model), family: modelFamily(r.model), suggested: SUGGESTED[r.role] || 'mid' }));
  const allTop = roles.length >= 2 && roles.every((r) => r.tier === 'top');
  const oneFamily = roles.length >= 2 && new Set(roles.map((r) => r.family)).size === 1;
  const signature = [...new Set(roles.map((r) => r.model))].sort().join(',');
  const accepted = readAccepted();
  const isAccepted = Boolean(accepted && accepted.signature === signature);
  return { show: allTop && !isAccepted, allTop, oneFamily, accepted: isAccepted ? accepted : null, signature, roles, text: WARNING_TEXT, source: configured.length ? 'config' : 'sessions' };
}

export function readAccepted() {
  try {
    return JSON.parse(fs.readFileSync(ACCEPT_FILE, 'utf8'));
  } catch {
    return null;
  }
}

/** The game dev clicked "I accept": recorded with who, when and for which models; a different set asks again. */
export function acceptModelWarning(by = 'owner', env = process.env) {
  const w = modelWarning(env);
  const rec = { signature: w.signature, by: String(by).slice(0, 60), at: new Date().toISOString(), text: WARNING_TEXT };
  fs.mkdirSync(path.dirname(ACCEPT_FILE), { recursive: true });
  fs.writeFileSync(ACCEPT_FILE, `${JSON.stringify(rec, null, 2)}\n`);
  emitEvent({ type: 'models.warning.accepted', agent: rec.by, to: 'producer', msg: `${rec.by} accepted top-tier models on every role (${w.signature || 'none set'}): ${WARNING_TEXT}` });
  return { ok: true, accepted: rec };
}

/**
 * 2.30d (plan #3): after a failed hand-back, the next session on that task starts one tier up
 * (cheap → mid → top). The model for a tier comes from STUDIO_TIER_<TIER>_MODEL (e.g.
 * STUDIO_TIER_TOP_MODEL=claude-opus-4); with none set, it is only suggested (logged), never enforced.
 * A hand-back counts as failed when the task went back to the queue without being done since its last start.
 */
export const TIER_UP = { cheap: 'mid', mid: 'top', top: 'top', unknown: 'mid' };
export function escalationFor(taskId, { events = readRecentEvents(20000), env = process.env } = {}) {
  if (!taskId) return null;
  const mine = events.filter((e) => e.task === taskId);
  const lastDone = mine.filter((e) => e.type === 'task.done').pop();
  const after = lastDone ? mine.slice(mine.indexOf(lastDone) + 1) : mine;
  // PU-19: a session that stopped at its usage limit didn't fail the task; it isn't a reason to go a tier up.
  // 2.83: nor a refresh hand-off (a fresh session continues by design).
  // 2.58.3 (N1): nor a person's stop, nor a hand-back the harness caused (claim ran out, merge refused).
  const failed = after.filter((e) => e.type === 'task.paused' && !LIMIT_STOP.test(e.msg || '') && !harnessCaused(e) && !personCaused(e) && !refreshCaused(e)).length;
  if (!failed) return null;
  const lastModel = after.filter((e) => (e.type === 'task.start' || e.type === 'agent.session.start') && e.model && e.model !== 'unknown').pop()?.model || null;
  const from = tierOf(lastModel);
  // One tier per failed hand-back, capped at top.
  let tier = from === 'unknown' ? 'mid' : from;
  for (let i = 0; i < failed; i++) tier = TIER_UP[tier];
  const model = env[`STUDIO_TIER_${tier.toUpperCase()}_MODEL`] || null;
  return { task: taskId, failed, from, fromModel: lastModel, tier, model, applied: Boolean(model && tier !== from) };
}

const step = (id, name, model, effort, use) => Object.freeze({ id, name, model, effort, fallback: CLAUDE_MODELS[model].prev, use });
/** The Claude ladder: Sonnet stops at medium (above it, Opus at low scores higher for no more money); max is never used. */
export const TIERS = Object.freeze({
  T1: step('T1', 'light', 'claude-sonnet-5-6', 'low', 'scoped reading, search, docs, mechanical edits, lint and format fixes'),
  T2: step('T2', 'build', 'claude-sonnet-5-6', 'medium', 'well-specified build tasks and tests'),
  T3: step('T3', 'hard', 'claude-opus-5-6', 'low', 'a build task that failed T2 once, multi-file changes, debugging'),
  T4: step('T4', 'design', 'claude-opus-5-6', 'high', 'architecture, planning, cross-cutting changes, tricky bugs, security'),
  T5: step('T5', 'judge', 'claude-opus-5-6', 'xhigh', 'the final judge or release review, nothing else'),
});
const TYPE_WORDS = {
  T1: ['small', 'search', 'read', 'reading', 'docs', 'chore', 'mechanical', 'lint', 'format'],
  T2: ['normal', 'build', 'feature', 'change', 'test', 'tests'],
  T3: ['bug', 'debug', 'debugging', 'multi-file'],
  T4: ['hard', 'architecture', 'design', 'plan', 'planning', 'cross-cutting', 'tricky-bug', 'security'],
};
const ROLE_WORDS = {
  T1: ['scout', 'watch', 'summary', 'qa-playtester'], T2: ['builder', 'fixer', 'producer', 'reviewer'],
  T4: ['architect', 'director', 'planner', 'engine-porter'],
};
const tierWith = (words, w) => Object.keys(words).find((t) => words[t].includes(String(w || '').trim().toLowerCase())) || null;

/** One tier up: { from, to, moved, why }. It stops at T4; only a judge goes on to T5. */
export function escalate(tier, { judge = false } = {}) {
  const from = typeof tier === 'string' ? tier : tier?.id;
  if (!TIERS[from]) throw new RangeError(`no tier "${from}" (${Object.keys(TIERS).join(', ')})`);
  const top = judge ? 'T5' : 'T4';
  if (from >= top) return { from, to: from, moved: false, why: `${from} is the top tier${judge ? '' : ' without a judge'}` };
  const to = `T${Number(from.slice(1)) + 1}`;
  return { from, to, moved: true, why: `a failed try at ${from}: one tier up to ${to}` };
}

/**
 * The tier of a piece of work: the TIERS row with { why, steps }. A known taskType (a type word, or the board's small,
 * normal, hard) wins over the role; neither known is T2; `tier` names the start itself. Each failed try before `attempt`
 * moves it one tier up.
 */
export function tierFor({ role = '', taskType = '', attempt = 1, judge = false, tier = null } = {}) {
  if (judge) return { ...TIERS.T5, why: 'the final judge', steps: [] };
  const byType = tierWith(TYPE_WORDS, taskType);
  const byRole = byType ? null : tierWith(ROLE_WORDS, role);
  let id = (tier && TIERS[tier] ? tier : null) || byType || byRole || 'T2';
  if (id === 'T5') id = 'T4'; // only judge: true gives T5
  const start = tier && TIERS[tier] ? 'the tier asked for'
    : byType ? `${taskType} work` : byRole ? `the ${role} role` : 'no known type or role';
  const steps = [];
  for (let n = 1; n < (Number(attempt) || 1); n += 1) {
    const e = escalate(id);
    if (!e.moved) break;
    steps.push(e);
    id = e.to;
  }
  return { ...TIERS[id], why: [`${start}: ${steps[0]?.from || id}`, ...steps.map((e) => e.why)].join('; '), steps };
}

/**
 * The tier a session already on `model` runs at when its work wants tier `want`: the nearest tier at or above it on that
 * model, else that model's highest (Sonnet: T2). null for a model the ladder doesn't use. Only `want` T5 gives T5.
 */
export function tierOnModel(model, want) {
  const on = Object.values(TIERS).filter((t) => t.model === model && (t.id !== 'T5' || want === 'T5'));
  return on.find((t) => t.id >= want) || on.at(-1) || null;
}

/** The model a refused or unavailable one gives way to: the same family's one of the generation before, or null. */
export const fallbackOf = (model) => CLAUDE_MODELS[model]?.prev || null;
const REFUSED = /issue with the selected model|not_found_error.{0,80}\bmodel\b/i;
/** fallbackOf(model) when `text` (the end of a session's log) says the model itself was refused, else null. */
export const refusalFallback = (model, text) => (REFUSED.test(String(text || '')) ? fallbackOf(model) : null);
/** The launcher's fallback list for a claude session whose log end says its model was refused: ['claude:<prev>'] or []. */
export function refusalFallbackList(model, log) {
  const prev = refusalFallback(model, String(log || '').slice(-4000));
  return prev ? [`claude:${prev}`] : [];
}

/** A pool's model now, given its usage-limit marks: { model, until, why }. Only its own model marked: the fallback runs. */
export function markedModel(pool, marks) {
  const { tool, model } = pool;
  if (!tool) return { model, until: null, why: '' };
  const own = marks(`${tool}:${model}`);
  const until = own || marks(tool);
  const prev = own && !marks(tool) ? fallbackOf(model) : null;
  if (!prev || marks(`${tool}:${prev}`)) return { model, until, why: '' };
  return { model: prev, until: null, why: `${model} is marked out until ${String(own).slice(0, 16)}: its tier's ${prev}` };
}

const SIZE_WORD = { 1: 'small', 2: 'small', 3: 'normal', 4: 'hard', 5: 'hard' };
const FAMILY_MODEL = { sonnet: TIERS.T2.model, opus: TIERS.T4.model };
/** The level a tier means on a model outside the Claude ladder: its own higher level comes before another model. */
const PLAIN_LEVEL = { T1: 'low', T2: 'medium', T3: 'high', T4: 'high', T5: 'xhigh' };
const CLAUDE_WHY = {
  T1: 'light work: Sonnet at low is enough',
  T2: 'Sonnet stops at medium: above it, Opus at low is stronger and cheaper per task',
  T3: 'Opus at low: Opus at medium costs more for the same score',
  T4: 'design work: Opus at high',
  T5: 'the final judge: the only work that gets xhigh',
};

/**
 * The one effort policy: { effort, tier, why } for a call to `model`. The work's tier comes from judge, tier, taskSize
 * (1-5, or small|normal|hard) or role, one tier up per failed try before `attempt`. effort null: nothing is sent (no
 * verified levels). channel 'cli' reads Claude Code's defaults, 'api' the API's. max is never returned.
 */
export function effortFor({ model, tier = null, attempt = 1, judge = false, taskSize = null, role = '', channel = 'api' } = {}) {
  const spec = modelRow(model);
  if (!spec?.effort) return { effort: null, tier: null, why: `${model || 'no model'}: no verified effort levels, so none is sent` };
  if (!spec.effort.param[channel]) return { effort: null, tier: null, why: `${model}: no known way to send an effort by ${channel}` };
  if (spec.optIn) {
    const own = channel === 'cli' ? spec.effort.cliDefault : spec.effort.default;
    return { effort: own, tier: null, why: `${model} runs only when the owner names it: its documented ${channel} default, ${own}` };
  }
  const want = tierFor({ role, tier, attempt, judge, taskType: SIZE_WORD[taskSize] || taskSize || '' });
  if (FAMILY_MODEL[spec.family]) {
    const t = tierOnModel(FAMILY_MODEL[spec.family], want.id);
    const moved = t.id === want.id ? '' : `; ${model} runs at ${t.id}`;
    return { effort: t.effort, tier: t.id, why: `tier ${t.id}, ${t.effort} (${CLAUDE_WHY[t.id]}); ${want.why}${moved}` };
  }
  const level = PLAIN_LEVEL[want.id];
  const sent = spec.effort.levels.includes(level) ? level : spec.effort.levels.at(-1);
  const less = sent === level ? '' : ` (${model} has no ${level})`;
  return { effort: sent, tier: want.id, why: `tier ${want.id}, ${sent}${less}; ${want.why}` };
}

/** The effort part of an API request body for `model`: {} when no level is given or its param is unknown. */
export function effortBody(model, level) {
  const at = level ? modelRow(model)?.effort?.param.api : null;
  if (!at) return {};
  return at.split('.').reverse().reduce((v, k) => ({ [k]: v }), level);
}

/** An OpenAI-compatible or Anthropic chat body: sampling is left out for a model that refuses it; effort as it takes it. */
export function chatBody(provider, { messages, temperature, maxTokens, effort = null }) {
  const { model } = provider;
  if (provider.protocol !== 'anthropic') {
    return { model, messages, temperature, max_tokens: maxTokens, ...effortBody(model, effort) };
  }
  const system = messages.filter((m) => m.role === 'system').map((m) => m.content).join('\n\n');
  const chat = messages.filter((m) => m.role !== 'system')
    .map((m) => ({ role: m.role === 'assistant' ? 'assistant' : 'user', content: String(m.content) }));
  // No temperature: every Claude model since 4.7 answers a non-default one with a 400.
  return { model, max_tokens: maxTokens, ...(system ? { system } : {}), messages: chat.length ? chat : [{ role: 'user', content: 'Hello' }],
    ...effortBody(model, effort) };
}

export const GENERATIONS = Object.freeze(['5.5', '5.6']);
/** studio/game.json "routing.claudeGeneration" "5.5": the default Claude pools go back to 5.5, no ladder. Returns cfg. */
export function applyGeneration(cfg, game) {
  cfg.ladder = game?.routing?.claudeGeneration !== '5.5';
  if (cfg.ladder) return cfg;
  for (const k of ['claude-sonnet', 'claude-opus']) cfg.pools[k].model = fallbackOf(cfg.pools[k].model) || cfg.pools[k].model;
  return cfg;
}

/** The pool a retry starts on under the ladder: { pool, why }, or null (the ladder is off, or no pool runs that model). */
export function ladderRetry(cfg, { size, failed }) {
  if (!cfg.ladder || !cfg.tiers?.on || !(failed > 0)) return null;
  const t = tierFor({ taskType: size, attempt: failed + 1 });
  const pool = Object.keys(cfg.pools || {}).find((k) => cfg.pools[k]?.model === t.model);
  return pool ? { pool, why: `${failed} red round(s): ${t.why}` } : null;
}
