/**
 * harness/train-hold.mjs — 3.20 (h): hold a queued lane off trains without stopping its builders.
 *   npm run task -- train hold <ID> --why "…" [--until <ISO | 2h | 30m>] --by <name> [--engine <x>]
 *   npm run task -- train release <ID> --by <name>
 * The hold is holds[<ID>].trainHold in studio/task-holds.json. Every pick reads it (holdWhy): the lane keeps its place
 * in the queue and takes no seat. A time block (`task block --until <time>`) keeps a queued lane off trains the same way.
 * Events: task.train.hold, task.train.release, task.train.hold_lifted (--until passed). After a person's cancel the
 * automatic start of an engine train waits engines.<x>.cancelGapMin (default 2) minutes (cancelGap).
 */
import fs from 'node:fs';
import path from 'node:path';
import { emitEvent } from './event.mjs';
import { hhmmUtc, readJsonOrNull as readJ } from './helpers.mjs';

const holdsAt = (root) => readJ(path.join(root, 'studio', 'task-holds.json'))?.tasks || {};
const clock = (iso) => `${hhmmUtc(Date.parse(iso))} UTC`;

/** Why a task's hold record keeps its queued lane off trains ('' when it does not): a train hold or a time block. */
export function holdWhy(h, now = Date.now()) {
  const t = h?.trainHold;
  if (t && !(t.until && Date.parse(t.until) <= now)) return `train hold by ${t.by}${t.why ? `: ${t.why}` : ''}${t.until ? ` (until ${clock(t.until)})` : ''}`;
  if (h?.until && Date.parse(h.until) > now) return `blocked until ${clock(h.until)}${h.why ? `: ${h.why}` : ''}`;
  return '';
}
export const heldAt = (root, task, now = Date.now()) => holdWhy(holdsAt(root)[task], now);

/** `2h`, `30m` (from now) or a time in the future: an ISO string, else null. */
export function parseUntil(v, now = Date.now()) {
  const m = /^(\d+(?:\.\d+)?)\s*([mh])$/i.exec(String(v ?? '').trim());
  const t = m ? now + Number(m[1]) * (m[2].toLowerCase() === 'h' ? 3600000 : 60000) : Date.parse(String(v ?? ''));
  return Number.isFinite(t) && t > now && Number(m?.[1] ?? 1) > 0 ? new Date(t).toISOString() : null;
}

/** Where the task is queued: 'web' or an engine name (the one asked for, else the first queue that has it). */
function queuedOn(root, task, engine) {
  const dir = path.join(root, '.studio', 'train');
  const has = (f) => { const q = readJ(path.join(dir, f)); return Array.isArray(q) && q.some((e) => e?.task === task); };
  if (engine) return has(`${engine}-queue.json`) ? engine : null;
  let names = [];
  try { names = fs.readdirSync(dir).sort(); } catch { /* none */ }
  if (has('queue.json')) return 'web';
  return names.map((n) => /^([a-z][a-z0-9-]{1,30})-queue\.json$/.exec(n)?.[1]).find((e) => e && has(`${e}-queue.json`)) || null;
}

async function mayHold(by, env) {
  const { holdRefusal } = await import('./task-hold.mjs');
  const r = holdRefusal(by, env);
  return r ? r.replace('hold a lane', 'hold a lane off trains').replace('holds lanes', 'holds lanes off trains') : '';
}

/** `train hold`: { ok, message }. */
export async function holdLane(root, { task, engine = null, why = '', until = null, by = '', env = process.env, now = Date.now() } = {}) {
  const who = String(by || '').trim().slice(0, 60);
  const reason = String(why || '').trim().slice(0, 300);
  if (!task || !who || !reason) return { ok: false, message: 'Usage: npm run task -- train hold <TASK_ID> --why "<text>" [--until <time | 2h | 30m>] --by <name> [--engine <x>].' };
  const refused = await mayHold(who, env);
  if (refused) return { ok: false, message: refused };
  const stamp = until === null || until === undefined || until === true ? null : parseUntil(until, now);
  if (until !== null && until !== undefined && !stamp) return { ok: false, message: '--until takes a time in the future (2026-10-22T09:00), or 2h or 30m from now; nothing was changed.' };
  const where = queuedOn(root, task, engine);
  if (!where) return { ok: false, message: `${task} is not queued for ${engine ? `the ${engine} train` : 'any train'}, so nothing was changed (npm run task -- train status lists the queue).` };
  const { setHold } = await import('./task-hold.mjs');
  setHold(task, { trainHold: { by: who, why: reason, at: new Date(now).toISOString(), engine: where, ...(stamp ? { until: stamp } : {}) } });
  const msg = `${who} held ${task} off the ${where} train${stamp ? ` until ${clock(stamp)}` : ''}: ${reason}`;
  try { emitEvent({ type: 'task.train.hold', agent: who, task, to: 'producer', status: 'warn', msg, meta: { engine: where, until: stamp, why: reason } }); } catch { /* the hold stands */ }
  return { ok: true, message: `${task} is held: every ${where} train leaves it out, it keeps its place in the queue and its builders may still work on it${stamp ? `; it lifts by itself at ${clock(stamp)}` : ''}. npm run task -- train release ${task} --by <name> lifts it.` };
}

/** True when the task carries a train hold (live or run out), for the `train release` command. */
export const hasHold = (root, task) => Boolean(holdsAt(root)[task]?.trainHold);

/** `train release`: { ok, message }. */
export async function releaseLane(root, { task, by = '', env = process.env } = {}) {
  const who = String(by || '').trim().slice(0, 60);
  if (!task || !who) return { ok: false, message: 'Usage: npm run task -- train release <TASK_ID> --by <name>.' };
  const refused = await mayHold(who, env);
  if (refused) return { ok: false, message: refused };
  const t = holdsAt(root)[task]?.trainHold;
  if (!t) return { ok: false, message: `${task} has no train hold, so nothing was changed.` };
  const { setHold } = await import('./task-hold.mjs');
  setHold(task, { trainHold: null });
  try { emitEvent({ type: 'task.train.release', agent: who, task, to: 'producer', status: 'ok', msg: `${who} released ${task} from its train hold (set by ${t.by}${t.why ? `: ${t.why}` : ''}): the next train takes it`, meta: { engine: t.engine || null } }); } catch { /* the release stands */ }
  return { ok: true, message: `${task} is released: the next train takes it.` };
}

/** Clear the holds whose --until has passed, one task.train.hold_lifted event each. Returns the tasks. */
export async function liftExpired(root, now = Date.now()) {
  const due = Object.entries(holdsAt(root)).filter(([, h]) => h?.trainHold?.until && Date.parse(h.trainHold.until) <= now);
  if (!due.length) return [];
  const { setHold } = await import('./task-hold.mjs');
  for (const [task, h] of due) {
    setHold(task, { trainHold: null });
    try { emitEvent({ type: 'task.train.hold_lifted', agent: 'train', task, to: 'producer', status: 'ok', msg: `${task}: the train hold by ${h.trainHold.by} ran out at ${clock(h.trainHold.until)}; the next train takes it`, meta: { engine: h.trainHold.engine || null } }); } catch { /* lifted */ }
  }
  return due.map(([t]) => t);
}

/** After a person's cancel, the automatic start waits cancelGapMin: { until, by } while it does, else null. */
export function cancelGap(root, engine, cfg = {}, now = Date.now()) {
  const c = readJ(path.join(root, '.studio', 'train', `${engine}-cancel.json`));
  const gap = Number(cfg?.cancelGapMin ?? 2);
  const at = Date.parse(c?.at || '');
  if (!Number.isFinite(at) || !Number.isFinite(gap) || gap <= 0 || at + gap * 60000 <= now) return null;
  return { until: new Date(at + gap * 60000).toISOString(), by: c.by || 'a person' };
}
export const cancelGapWhy = (g) => `auto-start waits until ${clock(g.until)} after the cancel by ${g.by}; a person's train start is not held`;
