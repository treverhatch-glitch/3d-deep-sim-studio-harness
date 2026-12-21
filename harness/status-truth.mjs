/**
 * harness/status-truth.mjs — facts the Studio Status post reads, counted the way the studio really runs.
 *   builderCount    every running builder session counts, whoever started it (the Line Producer or a person by hand);
 *                   a builder role is `builder` or any engine worker role (`engine-...`);
 *   withAllBuilders the Line Producer's status with its running count raised to the sessions really running;
 *   landedAgeText   when the last landing was, so a number that stands still reads as "no landing", not "stuck".
 * truthFacts bundles the three for harness/communicator.mjs. Pure: it reads nothing.
 */
import { landings, landedMeasure } from './landings.mjs';

const BUILDER_ROLE = /^(builder|engine-)/i;

/** How many of these sessions ([{ role }]) are builders. */
export const builderCount = (workers) => (Array.isArray(workers) ? workers : [])
  .filter((w) => BUILDER_ROLE.test(String(w?.role || ''))).length;

/** The line status ({ running, target, text, ... } or null) with `running` at least `n`; its "<a> of <b>" text follows. */
export function withAllBuilders(line, n) {
  if (!line || !Number.isFinite(line.running) || n <= line.running) return line;
  const text = typeof line.text === 'string' ? line.text.replace(new RegExp(`\\b${line.running} of `), `${n} of `) : line.text;
  return { ...line, running: n, text, handStarted: n - line.running };
}

const ago = (ms) => (ms >= 7200000 ? `${Math.round(ms / 3600000)} h` : ms >= 120000 ? `${Math.round(ms / 60000)} min` : 'under 2 min');

/** " (last one 2 h ago)" for the newest landing at or before `now`; " (no landing seen)" when there is none. */
export function landedAgeText(events, now) {
  const at = Math.max(0, ...landings(events || [], landedMeasure(events || [])).map((l) => l.at).filter((t) => t <= now));
  return at ? ` (last one ${ago(now - at)} ago)` : ' (no landing seen)';
}

/** What commFacts adds, from the line status and its facts f ({ workers, events, now }): { line, builders, landedAge }. */
export function truthFacts(line, f) {
  const builders = builderCount(f.workers);
  return { line: withAllBuilders(line, builders), builders, landedAge: landedAgeText(f.events, f.now) };
}
