#!/usr/bin/env node
/**
 * harness/engine-quarantine.mjs — an engine test that fails now and then, left out of the land runs for a while so its red judges
 * nobody's work: studio/game.json engines.<x>.quarantine [{ test, by, why, at, until, task }]. It comes back by itself when its time
 * is up (quarantineMaxDays, 7 at most) or its task is done, and quarantineMax (10) may be out at once.
 *   npm run engine -- quarantine                 what is out, and until when
 *   npm run engine -- quarantine add --test <full name> --why "…" [--until <time or 12h>] [--task <ID>] --by <name>
 *   npm run engine -- quarantine lift --test <full name> --by <name>
 * Adding is a protected decision (permission.mjs mayDecide), never a worker's; a stand-in for the owner has narrower limits.
 */
import path from 'node:path';
import { parseNextQueue } from './board.mjs';
import { gameEngine } from './engines/contract.mjs';
import { projectOf } from './engines/project.mjs';
import { emitEvent } from './event.mjs';
import { readJson, withFileLock, writeJson } from './fsafe.mjs';
import { agoText, flagOf, numPos } from './helpers.mjs';
import { isMain } from './is-main.mjs';
import { STAND_IN_QUARANTINE, standInNeverQuarantine, standInNeverWhy } from './owner-acts.mjs';
import { actorOf, mayDecide, WORKER_NAME } from './permission.mjs';
import { mainRoot } from './main-root.mjs';

const HOUR = 3600000;
const gameFile = (root) => path.join(root, 'studio', 'game.json');
const cfgOf = (root, engine) => readJson(gameFile(root), {})?.engines?.[engine] || {};
const listOf = (cfg) => (Array.isArray(cfg.quarantine) ? cfg.quarantine : []).filter((e) => String(e?.test || '').trim());
const maxHours = (cfg) => (numPos(cfg.quarantineMaxDays, 7) || 7) * 24;
/** Change the list under the lock of studio/game.json. fn gives the new list, or null for no change. */
export const editQuarantine = (root, engine, fn) =>
  withFileLock(
    'game-json',
    () => {
      const j = readJson(gameFile(root), {});
      const next = fn(listOf(j.engines?.[engine] || {}));
      if (next) writeJson(gameFile(root), { ...j, engines: { ...j.engines, [engine]: { ...j.engines?.[engine], quarantine: next } } });
    },
    { dir: path.join(root, '.studio', 'locks') },
  );

/** Why an entry is over, or ''. */
function overWhy(e, cfg, now) {
  const until = Math.min(Date.parse(e.until) || Infinity, (Date.parse(e.at) || now) + maxHours(cfg) * HOUR);
  if (now >= until) return `its time is up (${new Date(until).toISOString().slice(0, 16)})`;
  return e.task && parseNextQueue().done.some((t) => t.id === e.task) ? `its task ${e.task} is done` : '';
}
export const activeQuarantine = (root, engine, now = Date.now()) => {
  const cfg = cfgOf(root, engine);
  return listOf(cfg).filter((e) => !overWhy(e, cfg, now));
};
/** What a land run is told, so that its test runs leave these out. */
export const quarantineEnv = (root, engine) => {
  const names = activeQuarantine(root, engine).map((e) => e.test);
  return names.length ? projectOf(engine).quarantine.env(names) : {};
};

const back = (engine, test, why, by) =>
  emitEvent({
    type: 'engine.quarantine.lifted',
    agent: by,
    to: 'producer',
    track: `engine:${engine}`,
    msg: `${test} counts again: ${why}`,
    meta: { test },
  });
const untilOf = (v, now) => {
  const m = /^(\d+(?:\.\d+)?)\s*([hd])$/i.exec(v);
  return m ? now + Number(m[1]) * (m[2].toLowerCase() === 'h' ? 1 : 24) * HOUR : Date.parse(v);
};
export function addQuarantine(root, engine, { test, why, until = '', task = '', by, env = process.env, now = Date.now() }) {
  const no = (message) => ({ ok: false, message });
  if (!test || !why || !by) return no('quarantine add needs --test <full name>, --why "…" and --by <name>');
  if (WORKER_NAME.test(by) || WORKER_NAME.test(env.STUDIO_LOCK_OWNER || ''))
    return no('Refused: a worker never leaves a test out. Hand the task back with a note that names the test.');
  const actor = actorOf({ env, root });
  const may = mayDecide('protected', actor, { root });
  if (!may.ok) return no(`Refused: ${may.why}`);
  const cfg = cfgOf(root, engine);
  const live = activeQuarantine(root, engine, now).filter((e) => e.test !== test);
  const most = numPos(cfg.quarantineMax, 10);
  if (live.length >= most) return no(`Refused: ${live.length} tests are out already (engines.${engine}.quarantineMax ${most})`);
  const asked = until ? untilOf(until, now) : null;
  if (Number.isNaN(asked)) return no(`--until ${until}: a time, or a span such as 12h or 3d`);
  // Someone who acts for the owner may leave fewer tests out, and for less long, than the owner.
  const standIn = Boolean(env.STUDIO_LOCK_OWNER || env.STUDIO_ROLE) || actor.tier !== 'outside';
  const hours = standIn && !asked ? Math.min(maxHours(cfg), STAND_IN_QUARANTINE.hours) : maxHours(cfg);
  const end = new Date(Math.min(asked || Infinity, now + hours * HOUR)).toISOString();
  const over = standIn && standInNeverQuarantine({ count: live.length + 1, until: end, now });
  if (over) return no(`Refused: ${standInNeverWhy(over)}`);
  editQuarantine(root, engine, (list) => [
    ...list.filter((e) => e.test !== test),
    { test, by, why: String(why).slice(0, 300), at: new Date(now).toISOString(), until: end, ...(task ? { task } : {}) },
  ]);
  emitEvent({
    type: 'engine.quarantine.added',
    agent: by,
    to: 'producer',
    status: 'warn',
    track: `engine:${engine}`,
    msg: `${by} left ${test} out until ${end.slice(0, 16)}: ${why}`,
    meta: { test, until: end, task },
  });
  return { ok: true, message: `${test} is out of the land runs until ${end.slice(0, 16)} UTC${task ? ` or until ${task} is done` : ''}.` };
}
export function liftQuarantine(root, engine, { test, by }) {
  if (!test || !by) return { ok: false, message: 'quarantine lift needs --test <full name> and --by <name>' };
  let found = false;
  editQuarantine(root, engine, (list) => {
    found = list.some((e) => e.test === test);
    return found ? list.filter((e) => e.test !== test) : null;
  });
  if (found) back(engine, test, `lifted by ${by}`, by);
  return { ok: found, message: found ? `${test} counts again.` : `${test} is not in the ${engine} quarantine.` };
}
export const quarantineLines = (root, engine, now = Date.now()) =>
  activeQuarantine(root, engine, now).map(
    (e) =>
      `Left out: ${e.test} (${agoText(now - Date.parse(e.at))} ago by ${e.by}: ${e.why}; until ${String(e.until).slice(0, 16)}${e.task ? ` or ${e.task} is done` : ''})`,
  );

if (isMain(import.meta.url)) {
  const a = process.argv.slice(2);
  const f = flagOf(a);
  const root = mainRoot();
  const engine = f('engine') || gameEngine();
  const o = Object.fromEntries(['test', 'why', 'until', 'task', 'by'].map((k) => [k, f(k) || '']));
  const r =
    a[0] === 'add'
      ? addQuarantine(root, engine, o)
      : a[0] === 'lift'
        ? liftQuarantine(root, engine, o)
        : { ok: true, message: quarantineLines(root, engine).join('\n') || `Every ${engine} test counts.` };
  (r.ok ? console.log : console.error)(r.message);
  process.exitCode = r.ok ? 0 : 1;
}
