/**
 * harness/no-work-road.mjs — when sessions on one road (tool and model) never start their task.
 * retryRoad(): a task whose first STUDIO_NO_WORK_EXITS sessions all ended without claiming it, on one road, is tried once
 * on another free road before it is parked (supervisor.mjs picks it; session-outcome.mjs parkIfNoWork waits for it).
 * setAsideRoads(): a road whose sessions never claimed 3 different tasks within an hour (each under 3 minutes) is marked
 * out for 60 minutes like a quota mark (npm run budget -- clear <key>), with one alert. A studio with one road alerts only.
 */
import { readBudget, exhaustedUntil, markExhausted, quotaKeyFor } from './budget.mjs';
import { cutFor } from './spend-budget.mjs';
import { vertexReady, vertexShare, vertexPick } from './vertex.mjs';
import { emitEvent } from './event.mjs';
import { queueNotice } from './comm-notice.mjs';
import { noWorkLimit, noWorkInARow, oneRoadRun, roadName } from './session-outcome.mjs';

const HOUR = 3600000;
const SHORT_MS = 3 * 60000;
const TASKS_NEEDED = 3;

/**
 * The tools a session could run on instead of `avoid.tool`, now: in the builder order and not out, and Vertex when it is ready.
 * With `task`, Vertex is named only when the router's own test (vertexPick) would take that task: an engine-track task is not.
 */
export function freeRoads(avoid, { now = Date.now(), env = process.env, task = null } = {}) {
  const base = (t) => String(t).split(':')[0];
  const out = (t) => exhaustedUntil(t, now) || exhaustedUntil(base(t), now) || cutFor([base(t)]);
  const tools = [...new Set((readBudget().order || []).filter((t) => base(t) !== avoid.tool && base(t) !== 'vertex' && !out(t)).map(base))];
  if (avoid.tool !== 'vertex' && vertexShare(env) > 0 && !out('vertex') && !cutFor(['VERTEX_API_KEY']) && vertexReady({ env }).ok && !(task && vertexPick({ role: 'builder', taskId: task, high: true, ready: { ok: true }, env }).skip)) tools.push('vertex');
  return tools;
}

/** The road to keep a task off for its next start (its first sessions all never claimed it there), or null. */
export function retryRoad(task, events, { env = process.env } = {}) {
  const limit = noWorkLimit(env);
  const run = task && limit ? noWorkInARow(task, events) : null;
  return run && run.n === limit ? oneRoadRun(run, limit) : null;
}

/** Why a task starts on another road. */
export const retryWhy = (task, road, env = process.env) => `${noWorkLimit(env)} sessions on ${roadName(road)} ended without claiming ${task}`;

/** Roads with sessions that claimed nothing, under 3 minutes, on 3 different tasks within the last hour: [{ tool, model, tasks }]. */
export function weakRoads(events, now = Date.now()) {
  const by = new Map();
  for (const e of events) {
    const o = e.type === 'agent.session.end' ? e.meta?.outcome : null;
    if (!o?.counts || !o.noWork || o.claimed || !(o.ms < SHORT_MS) || !(Date.parse(e.ts) > now - HOUR)) continue;
    const tool = e.meta?.tool || 'unknown';
    const k = `${tool}\n${e.model || ''}`;
    if (!by.has(k)) by.set(k, { tool, model: e.model || '', tasks: new Set() });
    by.get(k).tasks.add(o.task);
  }
  return [...by.values()].filter((r) => r.tasks.size >= TASKS_NEEDED).map((r) => ({ ...r, tasks: [...r.tasks] }));
}

/**
 * Marks each weak road out for 60 minutes when another road is free, else alerts once an hour (state.noWorkAlerts).
 * Returns what it did: [{ key, marked, msg }].
 */
export function setAsideRoads({ events, now = Date.now(), state = {}, env = process.env, emit = emitEvent, notice = queueNotice } = {}) {
  const did = [];
  for (const r of weakRoads(events, now)) {
    const key = quotaKeyFor(r.tool, r.model, env);
    if (exhaustedUntil(key, now)) continue;
    const marked = freeRoads(r, { now, env }).length > 0;
    const sent = (state.noWorkAlerts ||= {});
    if (!marked && now - (sent[key] || 0) < HOUR) continue;
    const name = roadName(r);
    const msg = marked
      ? `${name} is set aside for 60 minutes: 3 tasks never started on it (${r.tasks.join(', ')}). Sessions there ended in under 3 minutes without claiming. Put it back sooner: npm run budget -- clear ${key}`
      : `${name} is failing to start tasks: 3 tasks never started on it (${r.tasks.join(', ')}). It is the only road, so it stays open. Check its model.`;
    if (marked) markExhausted(key, '3 tasks never started on it', now, { hours: 1, flag: 'noWork' });
    else sent[key] = now;
    emit({ type: 'road.set_aside', agent: 'supervisor', to: 'orchestrator', status: 'warn', msg, meta: { key, tasks: r.tasks, marked } });
    notice({ key: `road:${key}:${now}`, text: msg, kind: 'road' });
    did.push({ key, marked, msg });
  }
  return did;
}
