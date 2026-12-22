/**
 * harness/task-tune.mjs — a task's own effort and model (3.51 (e)), kept on the task.
 *   npm run task -- add "<title>" … --effort low|medium|high --model <id>
 *   npm run task -- set <ID> [--effort low|medium|high|none] [--model <id>|none] --by <name>
 * `add` keeps them in the task.added event; `set` keeps them in the task's hold (studio/task-holds.json), which wins.
 * The launcher passes the task's effort (no task effort: no effort flag, the model's own default) and the task's model
 * when it fits the tool the session runs on (its family: claude, codex, gemini on agy/vertex, grok, a NIM id on nim);
 * one agent.task_tune event says what was used. Who may set them: whoever may set a task's lane.
 * 3.70 (b): a claude task with no effort of its own gets one from its size (--size): 1 low, 2 and 3 medium, 4 and 5
 * high; studio/task-tune.json ({ "effortBySize": { "1": "low", … } }) changes the table. No size: no flag.
 * A session on a catalogued model takes the effort policy's level instead (model-tiers.mjs effortFor); Sonnet stops at medium.
 */
import fs from 'node:fs';
import path from 'node:path';
import { REPO_ROOT, emitEvent, readRecentEvents } from './event.mjs';
import { modelFamily } from './families.mjs';
import { isNimModelId } from './agent-env.mjs';
import { readHolds, setHold, laneRefusal } from './task-hold.mjs';
import { effortFor, escalationFor } from './model-tiers.mjs';
import { modelRow } from './models.config.mjs';

export const EFFORTS = Object.freeze(['low', 'medium', 'high']);
/** 3.70 (b): the effort for a task's size when it has none of its own. */
export const EFFORT_BY_SIZE = Object.freeze({ 1: 'low', 2: 'medium', 3: 'medium', 4: 'high', 5: 'high' });

/** studio/task-tune.json's own effortBySize: only its valid entries. */
function ownEfforts(root) {
  let own = {};
  try { own = JSON.parse(fs.readFileSync(path.join(root, 'studio', 'task-tune.json'), 'utf8'))?.effortBySize || {}; } catch { own = {}; }
  const ok = Object.entries(own && typeof own === 'object' ? own : {})
    .filter(([k, v]) => /^[1-5]$/.test(k) && EFFORTS.includes(v));
  return Object.fromEntries(ok);
}
/** The size table in force: EFFORT_BY_SIZE with the studio's own entries over it. */
export const effortTable = (root = REPO_ROOT) => ({ ...EFFORT_BY_SIZE, ...ownEfforts(root) });
const MODEL_ID = /^[\w.:/@[\]-]{2,80}$/;
const TOOL_FAMILY = { claude: 'anthropic', codex: 'openai', agy: 'google', vertex: 'google', gemini: 'google', grok: 'xai' };

/** Does `model` run on `tool`? Its family must be the tool's (a NIM id on nim); a tool of no known family: no. */
export function modelFitsTool(model, tool) {
  const t = String(tool || '').toLowerCase();
  if (t === 'nim') return isNimModelId(model);
  return Boolean(TOOL_FAMILY[t]) && modelFamily(model) === TOOL_FAMILY[t];
}

/** The checked --effort/--model of `task add`: { meta } to keep, or { error }. */
export function tuneMeta(flags = {}) {
  const meta = {};
  if (flags.effort !== undefined) {
    const e = String(flags.effort).toLowerCase();
    if (!EFFORTS.includes(e)) return { error: `--effort must be ${EFFORTS.join(', ')} (got ${String(flags.effort).slice(0, 20)})` };
    meta.effort = e;
  }
  if (typeof flags.model === 'string') {
    if (!MODEL_ID.test(flags.model)) return { error: '--model takes a model id such as claude-opus-5-5' };
    meta.model = flags.model;
  }
  return { meta };
}

/** A task's own { effort, model }: its hold's (task set) over its task.added event's. Nulls for none. */
export function taskTuneOf(task, { events = null, holds = null } = {}) {
  if (!task) return { effort: null, model: null, size: null };
  const h = (holds || readHolds())[task]?.tune || {};
  const added = (events || readRecentEvents(20000)).filter((e) => e.type === 'task.added' && e.task === task).pop()?.meta || {};
  const pick = (k) => (k in h ? h[k] : added[k]) || null;
  const size = Number(added.size);
  const effort = EFFORTS.includes(pick('effort')) ? pick('effort') : null;
  return { effort, model: pick('model'), size: size >= 1 && size <= 5 ? Math.round(size) : null };
}

/**
 * The effort policy's level for a claude session on `model`, or null for a model with no catalogued levels: { effort,
 * tier, why }. own: the task's { effort, size }. An effort the task or the studio's own size table names wins, except
 * that Sonnet never runs above medium. A task's failed tries since its last landing each count one tier up.
 */
export function ladderTune(task, { model, role = null, own = {}, events = null, root = REPO_ROOT } = {}) {
  if (!modelRow(model)?.effort?.param.cli) return null;
  const evs = task ? events || readRecentEvents(20000) : [];
  const meta = evs.filter((e) => e.type === 'task.added' && e.task === task).pop()?.meta || {};
  const failed = task ? escalationFor(task, { events: evs, env: {} })?.failed || 0 : 0;
  const work = { taskSize: meta.taskTier || own.size, attempt: failed + 1, judge: role === 'judge' };
  const policy = effortFor({ model, role, ...work, channel: 'cli' });
  const said = own.effort || (own.size ? ownEfforts(root)[own.size] : null);
  if (!said) return policy;
  if (said === 'high' && modelRow(model).family === 'sonnet') {
    return { effort: 'medium', tier: 'T2', why: `effort ${said} asked: ${model} stops at medium (Opus at low is stronger and cheaper)` };
  }
  return { effort: said, tier: null, why: own.effort ? 'the task\'s own' : 'studio/task-tune.json' };
}

/**
 * What a launch on `task` uses: { effort, model } (model null: the launch keeps its own). One agent.task_tune event when
 * the task's effort or model is used; a model that does not fit the tool is named in it and not used.
 */
export function taskTune(task, o = {}) {
  const { tool, model, agent = null, role = null, emit = emitEvent, events = null, holds = null, root = REPO_ROOT } = o;
  let own = { effort: null, model: null, size: null };
  try { own = taskTuneOf(task, { events, holds }); } catch { /* the launch keeps its defaults */ }
  const fits = Boolean(own.model) && own.model !== model && modelFitsTool(own.model, tool);
  const lad = tool === 'claude' ? ladderTune(task, { model: fits ? own.model : model, role, own, events, root }) : null;
  const sized = tool === 'claude' && !own.effort && own.size ? effortTable(root)[own.size] || null : null;
  const effort = lad ? lad.effort : tool === 'claude' ? own.effort || sized : null;
  const out = { effort, model: fits ? own.model : null, ...(lad ? { why: lad.why } : {}) };
  if (effort || fits) {
    const skipped = own.model && !fits && own.model !== model ? `model ${own.model} not used: it is not a ${tool} model` : '';
    const why = lad ? ` (${lad.why})` : sized ? ` (its size ${own.size}: it has no effort of its own)` : ' (the task\'s own)';
    const said = [effort ? `effort ${effort}${why}` : '', fits ? `model ${own.model} (was ${model})` : '', skipped]
      .filter(Boolean).join('; ');
    const who = agent || 'launcher';
    const from = lad?.tier ? 'tier' : effort ? (sized ? 'size' : 'task') : undefined;
    const meta = { role, tool, effort, effortFrom: from, size: own.size ?? undefined, tier: lad?.tier || undefined,
      model: out.model, asked: own.model };
    const msg = `${who}${task ? ` on ${task}` : ''}: ${said}`.slice(0, 300);
    try { emit({ type: 'agent.task_tune', agent: who, task, msg, meta }); } catch (err) {
      console.error(`[task-tune] agent.task_tune was not written (${err.message})`);
    }
  }
  return out;
}

/** `task set <ID> --effort … --model … --by <name>`: { ok, message }. "none" clears one. */
export function setTune(id, flags = {}, env = process.env) {
  const by = typeof flags.by === 'string' ? flags.by.trim() : '';
  if (!/^T-\d+$/.test(String(id || '')) || !by || (flags.effort === undefined && flags.model === undefined)) {
    return { ok: false, message: 'Usage: npm run task -- set <ID> [--effort low|medium|high|none] [--model <id>|none] --by <name>' };
  }
  const no = laneRefusal(by, env, { task: id });
  if (no) return { ok: false, message: no.replace(/set a task's lane|sets lanes/g, 'set a task\'s effort and model') };
  const clear = (v) => /^none$/i.test(String(v));
  const asked = { ...(flags.effort !== undefined && !clear(flags.effort) ? { effort: flags.effort } : {}) };
  if (typeof flags.model === 'string' && !clear(flags.model)) asked.model = flags.model;
  const t = tuneMeta(asked);
  if (t.error) return { ok: false, message: t.error };
  const tune = { ...(readHolds()[id]?.tune || {}), ...t.meta };
  if (clear(flags.effort)) tune.effort = null;
  if (clear(flags.model)) tune.model = null;
  const words = `effort ${tune.effort || 'the model\'s own'}, model ${tune.model || 'the role\'s'}`;
  setHold(id, { tune }, { by, msg: `${by}: ${id} runs at ${words}` });
  return { ok: true, message: `${id}: ${words}.` };
}
