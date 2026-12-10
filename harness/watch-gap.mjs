/**
 * harness/watch-gap.mjs — 3.70 (g): a switch that is on but cannot act says so, where people look.
 * STUDIO_EARLY_RED and STUDIO_STORM_GUARD ride on engines.<x>.play.watch (with a "fail" regex). Without it they do
 * nothing. sayWatchGap: the log line (as before) and one engine.land.watch_missing event per train. needsLines: the
 * "needs:" line of `npm run settings -- why <NAME>` (the data is the `needs` map of scripts/settings-tiers.json).
 * statusGap: the one line `npm run status` adds.
 */
import path from 'node:path';
import { emitEvent } from './event.mjs';
import { earlyRedOn, stormGuardOn } from './helpers.mjs';
import { readJson } from './fsafe.mjs';

const told = new Set(); // engine:train pairs already given an event
const re = (s) => { try { return typeof s === 'string' && s ? new RegExp(s) : null; } catch { return null; } };
const fixOf = (watch) => (watch ? 'has no valid "fail" regex' : 'is not set');
const up = (t) => t.replace(/^./, (c) => c.toUpperCase());
const EARLY = 'STUDIO_EARLY_RED';
const STORM = 'STUDIO_STORM_GUARD';

/** Names of the switches that are on and cannot act under this `play` setting: [] when the watch has a valid fail regex. */
export function gapNames(play, env = process.env) {
  const w = play?.watch;
  if (w && typeof w === 'object' && typeof w.log === 'string' && w.log.trim() && re(w.fail)) return [];
  return [...(stormGuardOn(env) && play?.storm !== false ? [STORM] : []), ...(earlyRedOn(env) && play?.early !== false ? [EARLY] : [])];
}

const wordsOf = (names) => {
  if (names.length > 1) return 'early red and the storm guard are';
  return names[0] === EARLY ? 'early red is' : 'the storm guard is';
};
const msgOf = (engine, names, watch) => `${up(wordsOf(names))} on but cannot act: studio/game.json engines.${engine}.play.watch `
  + `${fixOf(watch)}. With it a red test ends the land run at once, not after the whole Play run. `
  + 'See docs/NATIVE-ENGINE.md ("A test that hangs", "Early red").';
const logLine = (name, engine, watch, what) => `[unity-gate] ${name} is on, but engines.${engine}.play.watch ${fixOf(watch)}: ${what}`;

/** The log lines of the land run (once per engine, as before) and the event (once per engine and train). */
export function sayWatchGap({ engine, cfg, storm, early, lw, said, log, train = null }) {
  const watch = cfg?.play?.watch;
  const names = [];
  if (storm && !lw?.storm) names.push(STORM);
  if (early && !lw?.fail) names.push(EARLY);
  if (names.includes(STORM) && !said.has(engine)) {
    said.add(engine);
    log(logLine(STORM, engine, watch, 'the storm rule is off (a lost run goes on to its end)'));
  }
  if (names.includes(EARLY) && !said.has(`early:${engine}`)) {
    said.add(`early:${engine}`);
    log(logLine(EARLY, engine, watch, 'the early stop is off (a red run goes on to its end)'));
  }
  const key = `${engine}:${train || ''}`;
  if (!names.length || told.has(key)) return;
  told.add(key);
  try {
    emitEvent({ type: 'engine.land.watch_missing', agent: `${engine}-train`, to: 'producer', status: 'warn', track: `engine:${engine}`,
      msg: msgOf(engine, names, watch), meta: { engine, train, switches: names } });
  } catch { /* the log line has it */ }
}

const enginesOf = (root) => {
  const e = readJson(path.join(root, 'studio', 'game.json'))?.engines;
  return e && typeof e === 'object' ? Object.entries(e).filter(([, v]) => v && typeof v === 'object') : [];
};

/** [{ engine, file, key, set }] for a name with a `needs` entry in the tiers (`<x>` stands for each engine of the studio). */
export function needsOf(root, tiers, name) {
  const n = tiers?.needs?.[name];
  if (!n || typeof n.file !== 'string' || typeof n.key !== 'string') return [];
  const doc = readJson(path.join(root, n.file));
  const list = enginesOf(root).map(([k]) => k);
  const get = (key) => key.split('.').reduce((o, k) => (o && typeof o === 'object' ? o[k] : undefined), doc);
  return (list.length ? list : ['<x>']).map((x) => {
    const key = n.key.replace('<x>', x);
    return { engine: x, file: n.file, key, set: Boolean(get(key)) };
  });
}

export const needsText = (rows) => rows.map((r) => `needs: ${r.file} ${r.key} (${r.set ? 'set' : 'NOT set'} here)`);

/** The status line: '' unless a switch is on and an engine's play.watch cannot serve it. */
export function statusGap(root, env = process.env) {
  const bad = enginesOf(root).map(([k, v]) => [k, gapNames(v.play, env)]).filter(([, n]) => n.length);
  if (!bad.length) return '';
  const [k, names] = bad[0];
  return `${up(wordsOf(names))} on but cannot act: engines.${k}.play.watch is not set (npm run settings -- why ${names[0]})`;
}
