/**
 * harness/auto-off-expiry.mjs — an automatic-start OFF switch cannot outlive its reason.
 * The record `train auto off` writes ({ off, by, at, why, until?, untilTask?, keep? }) expires when:
 *   until      its --hours ran out;
 *   task_done  it names tasks (--until-task, or task ids in its reason) and every one of them is done or dropped;
 *              a task only mentioned in the reason does not count when the switch was set with --keep;
 *   max_hours  it has no end and names no task the board knows, after engines.<x>.autoOffMaxHours (default 24;
 *              0 = never), unless it was set with --keep.
 * Turning the start back on stays a person's switch: this only removes a stale OFF. expireAutoOff removes the file and
 * writes the event, the log line and the signal auto_start_expired { engine, by, at, why, reason }.
 */
import fs from 'node:fs';
import path from 'node:path';
import { emitEvent } from './event.mjs';
import { signal as defaultSignal } from './signals.mjs';
import { boardStatus } from './engine-clean.mjs';

export const DEFAULT_MAX_HOURS = 24;
const TASK_ID = /\b[A-Z][A-Z0-9]{0,5}-\d{1,6}\b/g;

/** The task ids a record waits for: { ids, explicit } (explicit: given by --until-task). */
export function waitedTasks(record) {
  const given = [].concat(record?.untilTask ?? []).flatMap((x) => String(x).split(/[,\s]+/)).filter(Boolean);
  if (given.length) return { ids: [...new Set(given)], explicit: true };
  return { ids: [...new Set(String(record?.why || '').match(TASK_ID) || [])], explicit: false };
}

/** engines.<x>.autoOffMaxHours: a number of hours at 0 or above, else the default. */
export function maxHoursOf(cfg) {
  const n = Number(cfg?.autoOffMaxHours);
  return cfg?.autoOffMaxHours !== undefined && cfg?.autoOffMaxHours !== null && Number.isFinite(n) && n >= 0 ? n : DEFAULT_MAX_HOURS;
}

/**
 * Has this OFF record outlived its reason? status(id) -> 'done' | 'dropped' | 'open' | null (null: the board does not
 * know the task; unknown never expires a switch by task). Returns { expired, reason, why }.
 */
export function autoOffExpiry({ record, cfg = {}, now = Date.now(), status = () => null } = {}) {
  const live = { expired: false, reason: null, why: '' };
  if (!record || !record.off) return live;
  const until = Date.parse(record.until || '');
  if (Number.isFinite(until) && until <= now) {
    return { expired: true, reason: 'until', why: `its time ran out at ${String(record.until).slice(0, 16)} UTC` };
  }
  if (Number.isFinite(until)) return live;
  const w = waitedTasks(record);
  const states = w.ids.map((id) => [id, status(id)]);
  const known = states.filter(([, s]) => s);
  if (known.length && (w.explicit || !record.keep)) {
    const open = known.filter(([, s]) => s === 'open');
    if (!open.length && (!w.explicit || known.length === states.length)) {
      return { expired: true, reason: 'task_done', why: `${known.map(([id, s]) => `${id} is ${s}`).join(', ')}` };
    }
    return live;
  }
  const max = maxHoursOf(cfg);
  const at = Date.parse(record.at || '');
  if (record.keep || max <= 0 || !Number.isFinite(at)) return live;
  if (now - at < max * 3600000) return live;
  return { expired: true, reason: 'max_hours', why: `it had no end and no open task for ${max} h (autoOffMaxHours)` };
  return live;
}

/** The board's word on a task for a studio root, as autoOffExpiry's `status`. */
export const boardStatusOf = (root) => (id) => boardStatus(id, { root, events: [] });

/**
 * Removes the stale OFF and says so: one task.train.<engine>.auto_on event, one stderr line, the signal.
 * deps: { emit, signal, log, rm }. Returns { ok, why? }.
 */
export function expireAutoOff({ root, engine, label = engine, file, record, expiry, agent = 'harness' }, deps = {}) {
  const log = deps.log || ((m) => console.error(m));
  const target = file || path.join(root, '.studio', 'train', `${engine}-auto.json`);
  try { (deps.rm || ((f) => fs.rmSync(f, { force: true })))(target); } catch (e) {
    log(`[auto-off] could not remove ${target}: ${e.message}`);
    return { ok: false, why: e.message };
  }
  const meta = { engine, by: record?.by || null, at: record?.at || null, why: record?.why || null, reason: expiry.reason };
  const msg = `the ${label} train's automatic start is on again: the off by ${record?.by || '?'} expired (${expiry.reason}: ${expiry.why})`;
  log(`[auto-off] ${msg}`);
  (deps.emit || emitEvent)({ type: `task.train.${engine}.auto_on`, agent, to: 'producer', track: `engine:${engine}`,
    msg: msg.slice(0, 600), meta: { engine, expired: true, by: meta.by, reason: expiry.reason } });
  (deps.signal || defaultSignal)('auto_start_expired', meta, { msg: msg.slice(0, 200), emit: deps.emitSignal });
  return { ok: true };
}
