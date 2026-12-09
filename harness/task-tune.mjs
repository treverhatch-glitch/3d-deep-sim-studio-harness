/**
 * harness/task-tune.mjs — a task's own effort and model (3.51 (e)), kept on the task.
 *   npm run task -- add "<title>" … --effort low|medium|high --model <id>
 *   npm run task -- set <ID> [--effort low|medium|high|none] [--model <id>|none] --by <name>
 * `add` keeps them in the task.added event; `set` keeps them in the task's hold (studio/task-holds.json), which wins.
 * The launcher passes the task's effort (no task effort: no effort flag, the model's own default) and the task's model
 * when it fits the tool the session runs on (its family: claude, codex, gemini on agy/vertex, grok, a NIM id on nim);
 * one agent.task_tune event says what was used. Who may set them: whoever may set a task's lane.
 */
import { emitEvent, readRecentEvents } from './event.mjs';
import { modelFamily } from './families.mjs';
import { isNimModelId } from './agent-env.mjs';
import { readHolds, setHold, laneRefusal } from './task-hold.mjs';

export const EFFORTS = Object.freeze(['low', 'medium', 'high']);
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
  if (!task) return { effort: null, model: null };
  const h = (holds || readHolds())[task]?.tune || {};
  const added = (events || readRecentEvents(20000)).filter((e) => e.type === 'task.added' && e.task === task).pop()?.meta || {};
  const pick = (k) => (k in h ? h[k] : added[k]) || null;
  return { effort: EFFORTS.includes(pick('effort')) ? pick('effort') : null, model: pick('model') };
}

/**
 * What a launch on `task` uses: { effort, model } (model null: the launch keeps its own). One agent.task_tune event when
 * the task's effort or model is used; a model that does not fit the tool is named in it and not used.
 */
export function taskTune(task, { tool, model, agent = null, role = null, emit = emitEvent, events = null, holds = null } = {}) {
  let own = { effort: null, model: null };
  try { own = taskTuneOf(task, { events, holds }); } catch { /* the launch keeps its defaults */ }
  const fits = Boolean(own.model) && own.model !== model && modelFitsTool(own.model, tool);
  const effort = tool === 'claude' ? own.effort : null;
  const out = { effort, model: fits ? own.model : null };
  if (effort || fits) {
    const skipped = own.model && !fits && own.model !== model ? `model ${own.model} not used: it is not a ${tool} model` : '';
    const said = [effort ? `effort ${effort}` : '', fits ? `model ${own.model} (was ${model})` : '', skipped].filter(Boolean).join('; ');
    const who = agent || 'launcher';
    const meta = { role, tool, effort, model: out.model, asked: own.model };
    try { emit({ type: 'agent.task_tune', agent: who, task, msg: `${who} on ${task}: the task's ${said}`.slice(0, 300), meta }); } catch {}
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
