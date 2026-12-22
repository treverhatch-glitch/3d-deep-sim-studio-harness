/**
 * harness/train-pause.mjs — `train pause --after-land` and `train resume`: thin calls into the automatic start's one
 * switch (engine-train-control.mjs setEngineAuto, `train auto off|on`). A pause turns the automatic start off for
 * --max-hours (default 4) at once: a train that runs lands as usual, and the next one does not start, whether or not
 * anything landed.
 */
import fs from 'node:fs';
import path from 'node:path';
import { readJson } from './fsafe.mjs';
import { autoFile, engineAutoState, setEngineAuto } from './engine-train-control.mjs';

export const DEFAULT_PAUSE_MAX_HOURS = 4;
const OLD_FILE_MAX_MS = 7 * 24 * 3600000;

/** The record an older version kept beside the switch: still honoured, never written. */
export const pauseAfterLandFile = (root, engine = 'unity') => path.join(root, '.studio', 'engine', `${engine}-pause-after-land.json`);

/** An older version's pause record: { paused, record }. Armed or paused, it holds until its end (armed: maxHours after it was set). */
export function pauseAfterLandState(root, engine = 'unity', { now = Date.now() } = {}) {
  const rec = readJson(pauseAfterLandFile(root, engine), null);
  if (!rec || !['armed', 'paused'].includes(rec.state)) return { paused: false, record: null };
  const hours = Number(rec.maxHours) > 0 ? Number(rec.maxHours) : DEFAULT_PAUSE_MAX_HOURS;
  const from = Date.parse(rec.pausedAt || rec.armedAt || '');
  const end = Date.parse(rec.until || '') || (Number.isFinite(from) ? from + Math.min(hours * 3600000, OLD_FILE_MAX_MS) : NaN);
  if (!Number.isFinite(end) || now >= end) return { paused: false, record: rec };
  return { paused: true, record: { ...rec, pausedAt: rec.pausedAt || rec.armedAt, until: new Date(end).toISOString() } };
}

/** Turns the automatic start off for maxHours. An off that already lasts as long (or has no end) stays as it is. */
export async function setPauseAfterLand(root, opts = {}) {
  const { engine = 'unity', by = '', why = '', maxHours = DEFAULT_PAUSE_MAX_HOURS, env = process.env, now = Date.now(), emit } = opts;
  const hours = Number(maxHours);
  if (!Number.isFinite(hours) || hours <= 0 || hours > 24 * 7) {
    return { ok: false, message: '--max-hours must be a number above 0 and at most 168.' };
  }
  const cur = engineAutoState(root, engine, { env, now });
  if (!cur.on && cur.source === 'file' && !(Date.parse(cur.until || '') < now + hours * 3600000)) {
    const end = cur.until ? `until ${cur.until}` : 'with no end';
    const message = `The ${engine} train's automatic start is off already (by ${cur.by}, ${end}): nothing changed.`;
    return { ok: true, kept: true, message };
  }
  const reason = `paused after land${why ? `: ${String(why).trim()}` : ''}`;
  return setEngineAuto(root, { engine, on: false, by, why: reason, hours, env, now, ...(emit ? { emit } : {}) });
}

/** Turns the automatic start on again, and drops an older version's record. */
export async function resumePauseAfterLand(root, opts = {}) {
  const { engine = 'unity', by = '', env = process.env, now = Date.now(), emit } = opts;
  const cleared = fs.existsSync(autoFile(root, engine)) || fs.existsSync(pauseAfterLandFile(root, engine));
  const r = await setEngineAuto(root, { engine, on: true, by, env, now, ...(emit ? { emit } : {}) });
  if (r.ok) fs.rmSync(pauseAfterLandFile(root, engine), { force: true });
  return { ...r, cleared: r.ok && cleared };
}


/** CLI entry for `task train pause --after-land` and `task train resume`. Returns process exit code. */
export async function trainPauseCli(root, subcmd, flags = {}) {
  const str = (v) => (typeof v === 'string' ? v : '');
  const o = { engine: str(flags.engine) || 'unity', by: str(flags.by), why: str(flags.why) };
  if (subcmd === 'pause' && !flags['after-land']) {
    console.error(`Usage: npm run task -- train pause --after-land --engine ${o.engine} --by <name> [--why "<text>"] [--max-hours 4]`);
    return 1;
  }
  const maxHours = flags['max-hours'] !== undefined ? Number(flags['max-hours']) : DEFAULT_PAUSE_MAX_HOURS;
  const r = subcmd === 'pause' ? await setPauseAfterLand(root, { ...o, maxHours }) : await resumePauseAfterLand(root, o);
  (r.ok ? console.log : console.error)(r.message);
  return r.ok ? 0 : 1;
}
