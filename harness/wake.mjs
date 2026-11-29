/**
 * harness/wake.mjs — the supervisor wakes a named agent (the dispatcher) when something happened, not on its own timer.
 * studio/game.json: "watch": { "heartbeats": [ { "name": "overseer", "wake": { "run": "<command: {state} {reason}>",
 * "on": ["landed","red","alert","ask","stale","message"], "everyMin": 20, "minGapMin": 5 } } ] }.
 * heartbeat.mjs calls wakePass in the supervisor's watch pass. A listed event since the last wake, or everyMin with
 * nothing, starts `run` detached; never within minGapMin, never while the last one still runs. {state} is a file with
 * the catch-up text, {reason} one word such as landed+red or timer. No `wake`: nothing happens. docs/HEARTBEAT.md.
 */
import fs from 'node:fs';
import path from 'node:path';
import { emitEvent } from './event.mjs';
import { readJson, writeAtomic, pidAlive } from './fsafe.mjs';
import { landings, landedMeasure } from './landings.mjs';
import { hhmm, tsMs, minutesOf as mins } from './helpers.mjs';
import { fill, startDetached } from './studio-cmd.mjs';

const MIN = 60000;
const KINDS = ['landed', 'red', 'alert', 'ask', 'stale', 'message'];
const TYPES = { red: /^task\.train\.(?:[a-z][a-z0-9-]*\.)?(?:red|red_main)$|^task\.paused$/, alert: /^(?:watch\.alert|engine\.afterland\.drop|engine\.hang|machine\.disk_low|machine\.ram\.short|disk\.short|outside\.silent|upgrade\.trial\.failed)$/, ask: /^agent\.ask$/, message: /^inbound\.message$/ };
const MAX_RUN_MIN = 12 * 60;

/** A watch entry's wake setting: { run, on, everyMin, minGapMin } or null. */
export function wakeOf(w) {
  if (!w || typeof w.run !== 'string' || !w.run.trim()) return null;
  const on = (Array.isArray(w.on) ? w.on : KINDS).filter((k) => KINDS.includes(k));
  return { run: w.run, on, everyMin: Number(w.everyMin) > 0 ? Number(w.everyMin) : 20, minGapMin: w.minGapMin != null && w.minGapMin !== '' && Number(w.minGapMin) >= 0 ? Number(w.minGapMin) : 5 };
}

const dir = (root) => path.join(root, '.studio', 'heartbeat');
const safe = (name) => String(name).replace(/[^A-Za-z0-9._-]/g, '_');
const stateOf = (root, name) => path.join(dir(root), `wake-${safe(name)}.json`);
const save = (root, name, st) => { fs.mkdirSync(dir(root), { recursive: true }); writeAtomic(stateOf(root, name), `${JSON.stringify(st, null, 2)}\n`, { fsync: false }); };
const running = (st, now) => Boolean(st.pid && pidAlive(st.pid) && now - st.at < MAX_RUN_MIN * MIN);

/** The kinds of event that happened after `since` (ms): subset of KINDS. */
function kindsSince(events, since, now, stale) {
  const win = events.filter((e) => tsMs(e) > since && tsMs(e) <= now + MIN);
  const hit = new Set();
  if (landings(win, landedMeasure(events), { after: since }).length) hit.add('landed');
  if (stale) hit.add('stale');
  for (const e of win) for (const [k, re] of Object.entries(TYPES)) if (re.test(String(e.type || ''))) hit.add(k);
  return KINDS.filter((k) => hit.has(k));
}

/**
 * One look for one watched name with a wake setting. Returns a plain line when it started or failed, else ''. Never throws.
 * `stale`: this pass just raised the name's stale notice. catchUp(sinceMs): the state text. deps (tests): { spawn, emit }.
 */
export function wakePass({ name, wake, now = Date.now(), root, events = [], stale = false, catchUp, deps = {} }) {
  try {
    const emit = deps.emit || emitEvent;
    const st = readJson(stateOf(root, name), {}) || {};
    if (!st.at) { save(root, name, { at: now, reason: 'first look' }); return ''; }
    if (running(st, now) || now - st.at < wake.minGapMin * MIN) return '';
    const hit = kindsSince(events, st.at, now, stale).filter((k) => wake.on.includes(k));
    if (!hit.length && now - st.at < wake.everyMin * MIN) return '';
    const reason = hit.length ? hit.join('+') : 'timer';
    const why = hit.length ? `${hit.join(', ')}` : `nothing happened for ${mins(now - st.at)} min`;
    const stateFile = path.join(dir(root), `wake-${safe(name)}.txt`);
    const say = (type, status, msg, meta) => { try { emit({ type, agent: 'heartbeat', to: status === 'ok' ? undefined : 'producer', status, msg, ts: new Date(now).toISOString(), meta: { name, reason, ...meta } }); } catch { /* the line stands */ } return msg; };
    try {
      fs.mkdirSync(dir(root), { recursive: true });
      fs.writeFileSync(stateFile, `${catchUp(st.at)}\n`);
      const pid = startDetached({ cmd: fill(wake.run, { state: stateFile, reason }), cwd: root, logFile: path.join(dir(root), `wake-${safe(name)}.log`), deps, onError: (e) => say('studio.heartbeat.wake_failed', 'warn', `The wake command for ${name} could not run: ${e.message}`, {}) });
      save(root, name, { at: now, reason, why, pid });
      return say('studio.heartbeat.wake', 'ok', `Woke ${name} (${why}); command started, pid ${pid}`, { pid });
    } catch (e) {
      save(root, name, { at: now, reason, why, failed: String(e.message || e) });
      return say('studio.heartbeat.wake_failed', 'warn', `The wake command for ${name} could not start: ${e.message || e}. The command is wake.run in studio/game.json`, {});
    }
  } catch (e) { return `wake pass failed: ${e.message}`; }
}

/** One line for `heartbeat status`: the last wake of `name`. */
export function wakeLine({ name, root, now = Date.now() }) {
  const st = readJson(stateOf(root, name), null);
  if (!st?.at) return `${name}: wake set, not woken yet`;
  const how = st.failed ? `could not start (${st.failed})` : `pid ${st.pid}, ${running(st, now) ? 'still running' : 'ended'}`;
  return `${name}: last wake ${hhmm(st.at)} (${mins(now - st.at)} min ago), ${st.why}; ${how}`;
}
