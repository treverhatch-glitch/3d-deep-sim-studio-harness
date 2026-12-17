/**
 * harness/dispatcher-watch.mjs — the dispatcher watchdog. A dispatcher is a watched heartbeat name (studio/game.json
 * watch.heartbeats) that runs on a schedule: one with a `wake` (its period is wake.everyMin), or the one named in
 * dispatcher.name (its period is dispatcher.cronPeriodMin, default 30). Between its scheduled runs it is quiet, not
 * offline: heartbeat.mjs raises its "silent" alert only when dispatcherState says offline (the beat is older than twice
 * the period, or the run it started died before it beat). dispatcher.watchdog false: the old staleMin rule for all.
 */
import path from 'node:path';
import { readJson, pidAlive } from './fsafe.mjs';
import { fileSafe } from './helpers.mjs';

const MIN = 60000;

/**
 * ok | quiet | late | offline. activityAt: the dispatcher's newest act (see actedBy), counted as a beat. inProgress
 * (default: a pid is given): a run is recorded as running; its pid dead is offline at once.
 * Otherwise by the beat's age: up to one period ok (a live run) or quiet, up to two late, then offline.
 */
export function dispatcherState({ lastBeatAt: beatAt = 0, activityAt = 0, cronPeriodMs = 30 * MIN, pid = null, pidAlive: live = null,
  inProgress = null, now = Date.now() } = {}) {
  const lastBeatAt = Math.max(Number(beatAt) || 0, Number(activityAt) || 0);
  const p = Number(cronPeriodMs) > 0 ? Number(cronPeriodMs) : 30 * MIN;
  const running = inProgress === null ? Boolean(pid) : Boolean(inProgress);
  if (running && pid && live === false) return 'offline';
  if (!lastBeatAt) return 'quiet';
  const age = now - Number(lastBeatAt);
  if (age > 2 * p) return 'offline';
  if (age > p) return 'late';
  return running && live ? 'ok' : 'quiet';
}

/**
 * Did the watched name `me` (lower case) do this event? Its own event, one it signed (meta.by, meta.actor: a chat reply or a
 * train command), or a session it started by hand (meta.hiredBy). Each is a sign the dispatcher is there.
 */
export function actedBy(e, me) {
  const is = (v) => typeof v === 'string' && v.toLowerCase() === me;
  return is(e?.agent) || is(e?.meta?.by) || is(e?.meta?.actor) || is(e?.meta?.hiredBy);
}

/** The game.json dispatcher block: { name, cronPeriodMin, watchdog }. */
export function dispatcherConf(root) {
  const d = readJson(path.join(root, 'studio', 'game.json'), {})?.dispatcher || {};
  const cronPeriodMin = Number(d.cronPeriodMin) > 0 ? Number(d.cronPeriodMin) : 30;
  return { name: typeof d.name === 'string' ? d.name.trim() : '', cronPeriodMin, watchdog: d.watchdog !== false };
}

/** A watched entry's schedule period in ms when it is a dispatcher and the watchdog is on, else null. */
export function dispatcherPeriodMs(root, w, conf = dispatcherConf(root)) {
  if (!conf.watchdog || !w) return null;
  if (w.wake?.everyMin > 0) return w.wake.everyMin * MIN;
  return conf.name && conf.name.toLowerCase() === String(w.name).toLowerCase() ? conf.cronPeriodMin * MIN : null;
}

/**
 * Is watched entry w silent enough to alert, its last beat at `last`? Not a dispatcher (or the watchdog off): the old
 * rule, older than staleMin. A dispatcher: dispatcherState is offline. Its wake run (.studio/heartbeat/wake-<name>.json)
 * counts as in progress when it started after the last beat and has had minGapMin (5) to give its first beat.
 */
export function silentNow(root, w, last, now = Date.now(), { alive = pidAlive } = {}) {
  const period = dispatcherPeriodMs(root, w);
  if (!period) return now - last > w.staleMin * MIN;
  const st = readJson(path.join(root, '.studio', 'heartbeat', `wake-${fileSafe(w.name)}.json`), {}) || {};
  const gap = (w.wake?.minGapMin ?? 5) * MIN;
  const inProgress = Boolean(st.pid) && Number(st.at) > last && now - Number(st.at) >= gap;
  const pid = st.pid || null;
  const s = dispatcherState({ lastBeatAt: last, cronPeriodMs: period, pid, pidAlive: pid ? alive(pid) : null, inProgress, now });
  return s === 'offline';
}
