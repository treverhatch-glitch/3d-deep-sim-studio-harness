/**
 * harness/land-peaks.mjs — what a running land stage may still take, from measured peaks. run-cost.mjs samples every land
 * run, rules part and compile check and keeps the peak of each kind of run (.studio/engine-ram.json); this module sets the
 * peak of the kinds running now against what their process trees hold now. Free RAM is measured with those trees in it, so
 * only the rest of the way to the peak has to stay free. A kind with no passed measured run, a sample that is old or
 * missing, or a run above its own peak gives null: the caller keeps the full reserve.
 */
import { readJson } from './fsafe.mjs';
import { ramFile } from './engine-ram.mjs';
import { kindCost, liveRuns } from './run-cost.mjs';
import { r1 } from './helpers.mjs';

const isLand = (kind) => /^land\b/.test(String(kind));

/** The largest measured need of the engine's land kinds (peak and a margin), or null when none has a passed run. */
function landPeak(entry) {
  const all = Object.keys(entry?.kinds || {}).filter(isLand).map((k) => kindCost(entry, k)).filter((c) => c?.measured);
  return all.length ? Math.max(...all.map((c) => c.needGb)) : null;
}

/**
 * { stage, peakGb, heldGb, reserveGb } of the engine's land stage now, or null (not measured). fullRun: a full land run
 * goes through every part, so its peak is the largest of the engine's land kinds. With no run going on (the train is
 * between two of them) nothing is held and the next one may be the largest. deps: { live, entry }.
 */
export function landNeedNow(root, engine, { fullRun = false, now = Date.now(), deps = {} } = {}) {
  const entry = deps.entry || (readJson(ramFile(root), {}) || {})[engine];
  const live = (deps.live || liveRuns(root, now)).filter((r) => r.engine === engine && /^(land|compile)\b/.test(String(r.kind)));
  const top = landPeak(entry);
  if (!live.length) return top === null ? null : { stage: 'between runs', peakGb: top, heldGb: 0, reserveGb: top };
  let peakGb = 0; let heldGb = 0;
  for (const r of live) {
    const c = kindCost(entry, r.kind);
    const old = !r.sample || r.ageMs > Math.max(3 * (r.everyMs || 10000), 60000);
    if (!c?.measured || old || !(r.nowGb <= c.needGb)) return null;
    // After a compile check comes the land run; a full run goes on to its largest part.
    peakGb += (fullRun || !isLand(r.kind)) && top !== null ? Math.max(top, c.needGb) : c.needGb;
    heldGb += r.nowGb;
  }
  const stage = live.map((r) => r.kind).join(' + ');
  return { stage, peakGb: r1(peakGb), heldGb: r1(heldGb), reserveGb: r1(Math.max(0, peakGb - heldGb)) };
}
