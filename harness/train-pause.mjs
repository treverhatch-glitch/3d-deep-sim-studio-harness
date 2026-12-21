/**
 * harness/train-pause.mjs — U-1219d-3: one-shot maintenance pause between trains (`train pause --after-land`).
 * Writes .studio/engine/<x>-pause-after-land.json. An active train finishes landing normally; on land completion,
 * auto-start pauses (emitting `train.paused_after_land`) until `train resume` or auto-expiry (`maxHours`, default 4).
 */
import fs from 'node:fs';
import path from 'node:path';
import { readJson, writeJson } from './fsafe.mjs';
import { emitEvent } from './event.mjs';
import { mayControl, labelOf } from './engine-train-control.mjs';

export const DEFAULT_PAUSE_MAX_HOURS = 4;

/** Path to the one-shot pause-after-land state file: .studio/engine/<x>-pause-after-land.json. */
export const pauseAfterLandFile = (root, engine = 'unity') => (
  path.join(root, '.studio', 'engine', `${engine}-pause-after-land.json`)
);

/**
 * Current pause-after-land state: { active, armed, paused, expired, record }.
 * Active (blocking auto-start) only once armed pause has transitioned to `paused` and before `until`.
 */
export function pauseAfterLandState(root, engine = 'unity', { now = Date.now(), pruneExpired = false } = {}) {
  const file = pauseAfterLandFile(root, engine);
  const rec = readJson(file, null);
  if (!rec || typeof rec !== 'object') return { active: false, armed: false, paused: false, expired: false, record: null };
  if (rec.state === 'armed') {
    return { active: false, armed: true, paused: false, expired: false, record: rec };
  }
  if (rec.state === 'paused') {
    const untilMs = Date.parse(rec.until || '');
    if (Number.isFinite(untilMs) && now >= untilMs) {
      if (pruneExpired) { try { fs.rmSync(file, { force: true }); } catch {} }
      return { active: false, armed: false, paused: false, expired: true, record: rec };
    }
    return { active: true, armed: false, paused: true, expired: false, record: rec };
  }
  return { active: false, armed: false, paused: false, expired: false, record: rec };
}

/**
 * Arm one-shot maintenance pause: `npm run task -- train pause --after-land --engine <x> --by <who> [--why "<text>"]`.
 * An active train lands normally; on land completion auto-start pauses until `train resume` or `maxHours` expiry.
 */
export async function setPauseAfterLand(root, {
  engine = 'unity', by = '', why = '', maxHours = DEFAULT_PAUSE_MAX_HOURS,
  env = process.env, now = Date.now(), emit = emitEvent,
} = {}) {
  const L = labelOf(engine);
  const who = String(by || '').trim().slice(0, 60);
  if (!who) return { ok: false, message: `Say who pauses it: npm run task -- train pause --after-land --engine ${engine} --by <name>.` };
  const may = await mayControl({ by: who, env, root, what: `pause the ${L} train after land` });
  if (!may.ok) return { ok: false, message: `Pause-after-land was not set. ${may.why}` };
  const hrs = Number(maxHours);
  if (!Number.isFinite(hrs) || hrs <= 0 || hrs > 24 * 7) {
    return { ok: false, message: '--max-hours must be a positive number up to 168.' };
  }
  const reason = String(why || '').trim().slice(0, 300);
  const record = {
    engine, by: who, why: reason, maxHours: hrs, state: 'armed',
    armedAt: new Date(now).toISOString(), pausedAt: null, until: null,
  };
  const file = pauseAfterLandFile(root, engine);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  writeJson(file, record);
  try {
    emit({
      type: 'train.pause_after_land.armed', agent: who, to: 'producer', track: `engine:${engine}`, status: 'ok',
      msg: `${who} armed one-shot pause-after-land for ${L} (maxHours=${hrs}${reason ? `: ${reason}` : ''})`.slice(0, 600),
      meta: { engine, by: who, why: reason || null, maxHours: hrs },
    });
  } catch { /* state file stands */ }
  return {
    ok: true, file, record,
    message: `${L} train pause-after-land armed by ${who} (${hrs}h max): active train lands normally, then auto-start pauses.`,
  };
}

/**
 * Triggered on train land completion: if pause-after-land is armed, transition to `paused` and emit `train.paused_after_land`.
 */
export function onTrainLandCompleted(root, engine = 'unity', { trainId = null, landed = [], now = Date.now(), emit = emitEvent } = {}) {
  const file = pauseAfterLandFile(root, engine);
  const rec = readJson(file, null);
  if (!rec || rec.state !== 'armed') return { paused: false, record: rec || null };
  const hrs = Number(rec.maxHours) > 0 ? Number(rec.maxHours) : DEFAULT_PAUSE_MAX_HOURS;
  const pausedAt = new Date(now).toISOString();
  const until = new Date(now + hrs * 3600000).toISOString();
  const next = { ...rec, state: 'paused', pausedAt, until, trainId: trainId || null, landed: (landed || []).slice(0, 20) };
  writeJson(file, next);
  try {
    const whyPart = rec.why ? `: ${rec.why}` : '';
    const msg = `${labelOf(engine)} train auto-start paused after land${trainId ? ` (${trainId})` : ''} per ${rec.by}${whyPart}; `
      + `auto-expires ${until.slice(0, 16)} UTC`;
    emit({
      type: 'train.paused_after_land', agent: `${engine}-train`, to: 'producer', track: `engine:${engine}`, status: 'warn',
      msg: msg.slice(0, 600),
      meta: { engine, by: rec.by, why: rec.why || null, trainId: trainId || null, until, maxHours: hrs },
    });
  } catch { /* state file stands */ }
  return { paused: true, record: next };
}

/** Resume auto-start by clearing `.studio/engine/<x>-pause-after-land.json`. */
export async function resumePauseAfterLand(root, opts = {}) {
  const { engine = 'unity', by = '', env = process.env, now = Date.now(), emit = emitEvent } = opts;
  const L = labelOf(engine);
  const who = String(by || '').trim().slice(0, 60);
  if (!who) return { ok: false, message: `Say who resumes it: npm run task -- train resume --engine ${engine} --by <name>.` };
  const may = await mayControl({ by: who, env, root, what: `resume the ${L} train` });
  if (!may.ok) return { ok: false, message: `Train was not resumed. ${may.why}` };
  const file = pauseAfterLandFile(root, engine);
  const had = readJson(file, null);
  try { fs.rmSync(file, { force: true }); } catch {}
  try {
    emit({
      type: 'train.resumed', agent: who, to: 'producer', track: `engine:${engine}`, status: 'ok',
      msg: `${who} resumed ${L} train auto-start${had ? ` (cleared ${had.state} pause-after-land)` : ''}`.slice(0, 600),
      meta: { engine, by: who, wasState: had?.state || null, at: new Date(now).toISOString() },
    });
  } catch { /* file cleared */ }
  const message = had
    ? `${L} train auto-start resumed by ${who} (pause-after-land cleared).`
    : `${L} train had no active pause-after-land; auto-start stays on.`;
  return { ok: true, cleared: Boolean(had), message };
}

/** CLI entry for `task train pause --after-land` and `task train resume`. Returns process exit code. */
export async function trainPauseCli(root, subcmd, flags = {}) {
  const engine = typeof flags.engine === 'string' ? flags.engine : 'unity';
  const by = typeof flags.by === 'string' ? flags.by : '';
  const why = typeof flags.why === 'string' ? flags.why : '';
  if (subcmd === 'pause') {
    if (!flags['after-land']) {
      console.error(`Usage: npm run task -- train pause --after-land --engine ${engine} --by <name> [--why "<text>"] [--max-hours 4]`);
      return 1;
    }
    const maxHours = flags['max-hours'] !== undefined ? Number(flags['max-hours']) : DEFAULT_PAUSE_MAX_HOURS;
    const r = await setPauseAfterLand(root, { engine, by, why, maxHours });
    (r.ok ? console.log : console.error)(r.message);
    return r.ok ? 0 : 1;
  }
  const r = await resumePauseAfterLand(root, { engine, by });
  (r.ok ? console.log : console.error)(r.message);
  return r.ok ? 0 : 1;
}
