/**
 * harness/status-truth.mjs — facts the Studio Status post reads, counted the way the studio really runs.
 *   builderCount    every running builder session counts, whoever started it (the Line Producer or a person by hand);
 *                   a builder role is `builder` or any engine worker role (`engine-...`);
 *   withAllBuilders the Line Producer's status with its running count raised to the sessions really running;
 *   landedAgeText   when the last landing was, so a number that stands still reads as "no landing", not "stuck".
 *   restartReuseSaid what the last restarted train kept from the train it came from;
 *   activityAt      when a named agent last did anything: a board event, a chat reply or a tool call.
 * truthFacts bundles the facts for harness/studio-facts.mjs. Only activityAt reads a file.
 */
import path from 'node:path';
import { readJson } from './fsafe.mjs';
import { fileSafe, tsMs } from './helpers.mjs';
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

/**
 * Single top-level culprit verdict line for Studio Status (NGS-10, INV-10.2):
 * `Culprit Verdict: <lane | none> (<proof>, <confidence>)`.
 */
export function culpritVerdictLine(events = [], explicit = null) {
  if (explicit && typeof explicit === 'object') {
    const lane = explicit.lane || explicit.culprit || 'none';
    const proof = explicit.proof || 'none';
    const conf = explicit.confidence || (lane === 'none' ? 'n/a' : 'high');
    return `Culprit Verdict: ${lane} (${proof}, ${conf})`;
  }
  const all = Array.isArray(events) ? events : [];
  const list = all.some((e) => e?.type === 'culprit.verdict') ? all.filter((e) => e?.type === 'culprit.verdict') : all;
  for (let i = list.length - 1; i >= 0; i -= 1) {
    const e = list[i];
    if (!e || typeof e.type !== 'string') continue;
    if (e.type === 'culprit.verdict' || /^task\.train\.[a-z0-9-]+\.(blame|bisect)$/.test(e.type)) {
      const m = e.meta || {};
      const lane = m.culprit || (Array.isArray(m.culprits) && m.culprits.length === 1 ? m.culprits[0] : null) || 'none';
      const proof = m.proof || (
        m.rule === 'combination' ? 'combination' : m.capped ? 'bisect-capped' : m.byName ? 'bisect-by-name' : 'bisect'
      );
      const conf = m.confidence || (m.capped ? 'low' : lane === 'none' ? 'none' : 'high');
      return `Culprit Verdict: ${lane} (${proof}, ${conf})`;
    }
  }
  return 'Culprit Verdict: none (no active red, n/a)';
}

/** The [restart-reuse] line of the last 6 hours' newest restart (signal restart_reuse), or ''. */
export function restartReuseSaid(events, now) {
  const e = (events || []).findLast((x) => x?.type === 'signal.restart_reuse' && x.msg);
  return e && now - tsMs(e) <= 6 * 3600000 ? e.msg : '';
}

/**
 * The newest sign of life of `name` in ms (0: none): its board events, its chat replies, and its tool calls, which the
 * tool-call hook writes to .studio/heartbeat/activity-<name>.json. A time over a minute ahead of `now` does not count.
 */
export function activityAt({ root, name, boardEventAt = 0, discordReplyAt = 0, now = Date.now() }) {
  const tool = Date.parse(readJson(path.join(root, '.studio', 'heartbeat', `activity-${fileSafe(name)}.json`), null)?.at) || 0;
  return Math.max(...[boardEventAt, discordReplyAt, tool].map((t) => (Number(t) > 0 && t <= now + 60000 ? Number(t) : 0)));
}

/**
 * What commFacts adds, from the line status and its facts f ({ workers, events, now }):
 * { line, builders, landedAge, culpritVerdict, restartReuse }.
 */
export function truthFacts(line, f) {
  const builders = builderCount(f.workers);
  return {
    line: withAllBuilders(line, builders),
    builders,
    landedAge: landedAgeText(f.events, f.now),
    culpritVerdict: culpritVerdictLine(f.events, f.culprit || null),
    restartReuse: restartReuseSaid(f.events, f.now),
  };
}
