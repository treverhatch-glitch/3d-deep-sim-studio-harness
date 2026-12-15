/**
 * harness/test-recycle.mjs: when a long-lived test process is restarted so that its memory creep cannot exhaust the
 * machine, as pure functions (no file, process or network):
 *   recycleDefaults  K (groups) and the RSS cap (GB) from a recorded per-group RAM trace, or from the machine headroom
 *   recycleStep      after one group: recycle now (K groups, RSS cap or commit charge) or keep going
 *   recycleRun       a replay of recycleStep over ordered groups: the order run, the recycles, every result kept
 *   recycleHint      the two settings a runner outside the harness is told (the recycle hint*)
 * For the owner of the test runs: a recycled process is never a red. The group's result is kept and the run resumes at
 * the next group. qa/selftest-c4-plans.mjs checks these functions directly.
 */

const isNum = (x) => typeof x === 'number' && Number.isFinite(x);
const round1 = (x) => Math.round(x * 10) / 10;

/** The median of a list of numbers (0 for an empty list). */
function median(xs) {
  if (!xs.length) return 0;
  const s = [...xs].sort((a, b) => a - b);
  const m = Math.floor(s.length / 2);
  return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2;
}

/**
 * K and the RSS cap from a recorded trace [{ group, rssGb }] in run order. A trace of fewer than 4 usable rows is
 * missing: K 25 and a cap of half the available RAM (12 GB without headroom). `from` says which one was used.
 */
export function recycleDefaults({ trace, totalRamGb, headroom } = {}) {
  const rows = (Array.isArray(trace) ? trace : []).filter((r) => isNum(r?.rssGb));
  if (rows.length < 4) {
    const capGb = headroom?.availRamGb ? round1(0.5 * headroom.availRamGb) : 12;
    return { k: 25, capGb, from: 'headroom', missing: true };
  }
  const diffs = rows.slice(1).map((r, i) => r.rssGb - rows[i].rssGb).filter((d) => d > 0);
  const growth = median(diffs);
  const baseGb = rows[0].rssGb;
  const ceiling = isNum(totalRamGb) ? Math.min(0.6 * totalRamGb, baseGb + 8) : baseGb + 8;
  const capGb = round1(ceiling);
  let k = growth > 0 ? Math.ceil((capGb - baseGb) / growth - 1e-9) : 200;
  k = Math.min(200, Math.max(5, k));
  return { k, capGb, from: 'trace', missing: false };
}

/**
 * Called after each group. `sinceRecycle` counts the groups run since the last restart (this one included).
 * Recycles on K groups, on the RSS cap (a missing RSS never does), or when the commit headroom is below the floor.
 */
export function recycleStep({ done, sinceRecycle, rssGb, commitHeadroomGb, k, capGb, commitFloorGb = 8 } = {}) {
  if (isNum(sinceRecycle) && isNum(k) && sinceRecycle >= k) return { recycle: true, why: 'k groups' };
  if (isNum(rssGb) && isNum(capGb) && rssGb >= capGb) return { recycle: true, why: 'rss cap' };
  if (isNum(commitHeadroomGb) && commitHeadroomGb < commitFloorGb) return { recycle: true, why: 'commit charge' };
  return { recycle: false, why: `kept after ${done} groups` };
}

/**
 * A pure replay for tests and reports. `rssAfter(group, sinceRecycle)` and the optional `commitAfter` give the state
 * after a group. Every group is run once, in order, and its result is kept, also when the process is recycled after it.
 */
export function recycleRun({ groups, rssAfter, k, capGb, commitAfter } = {}) {
  const names = Array.isArray(groups) ? groups : [];
  const order = [];
  const recycles = [];
  const results = {};
  let since = 0;
  names.forEach((group, i) => {
    since += 1;
    order.push(group);
    results[group] = 'kept';
    const rssGb = typeof rssAfter === 'function' ? rssAfter(group, since) : undefined;
    const commitHeadroomGb = typeof commitAfter === 'function' ? commitAfter(group, since) : undefined;
    const step = recycleStep({ done: i + 1, sinceRecycle: since, rssGb, commitHeadroomGb, k, capGb });
    if (step.recycle) {
      recycles.push({ after: group, why: step.why });
      since = 0;
    }
  });
  return { order, recycles, results };
}

/** What a runner outside the harness is told (the "recycle" key of the run hints): restart after K groups, or at the RSS cap. */
export function recycleHint({ k, capGb } = {}) {
  return { recycle: { after: k, rssGb: capGb } };
}
