/**
 * harness/queue-core.mjs — 3.40 (s): the one queue core both trains will share, as pure functions: plain data in, plain
 * data out (no git, no spawn, no file, no clock, no setting read; the adapter passes the policy). This release it
 * decides nothing: harness/train-shadow.mjs asks it the live trains' questions and records whether it agrees.
 *   engineNext    the engine train's next step: nextStep itself (harness/engine-steps.mjs), its closures given as data
 *   studioAlone   the studio train's run-alone pick (who rides with a lane that runs alone)
 *   studioEnd     the studio train's outcome on an oracle (a set is red when it holds a blamed lane): landed,
 *                 handed back, deferred, and the checks it took
 */
import { nextStep } from './engine-steps.mjs';

/** nextStep with `flaky` as the names it holds true and `timeoutRetry` as { JSON of the failure list: answer }. */
export function engineNext({ flaky = [], timeoutOk = {}, ...args } = {}) {
  const fl = new Set(flaky);
  return nextStep({ ...args, flaky: (n) => fl.has(n), timeoutRetry: (F) => timeoutOk[JSON.stringify(F)] === true });
}

/** ready [{ task, own, alone }] in order: { group, out } (task ids). The caller's own lane decides, else the first. */
export function studioAlone(ready = []) {
  const own = ready.find((l) => l.own);
  let group = ready;
  if (own) group = own.alone ? [own] : ready.filter((l) => l === own || !l.alone);
  else if (ready.length > 1) group = ready[0].alone ? [ready[0]] : ready.filter((l) => !l.alone);
  return { group: group.map((l) => l.task), out: ready.filter((l) => !group.includes(l)).map((l) => l.task) };
}

/**
 * lanes: task ids in batch order; queued: the ones in the train queue; after { task: [lanes of this batch it waits
 * for] }; mode 'prefix' | 'alone'; landPrefix; oneLane (a task done's own lane alone); red: the blamed lanes.
 * { landed, back, deferred, left, checks } (left: lanes past the round cap).
 */
export function studioEnd({ lanes = [], queued = [], after = {}, mode = 'prefix', landPrefix = true, oneLane = false, red = [] } = {}) {
  const bad = new Set(red);
  const q = new Set(queued);
  const isRed = (g) => g.some((t) => bad.has(t));
  const o = { landed: [], back: [], deferred: [], left: [], checks: 0 };
  let set = lanes.slice();
  for (let round = 0; set.length && round <= lanes.length + 1; round += 1) {
    for (let k = set.findIndex((t) => (after[t] || []).some((d) => !set.includes(d))); k >= 0; k = set.findIndex((t) => (after[t] || []).some((d) => !set.includes(d)))) { o.deferred.push(set[k]); set.splice(k, 1); }
    if (!set.length) break;
    o.checks += 1;
    if (!isRed(set)) { o.landed.push(...set); set = []; break; }
    if (mode === 'prefix' && !(oneLane && set.length === 1)) {
      // main alone first (green: it holds no lane), then the first red prefix by halving; a whole set never red
      // in a re-check is confirmed once.
      o.checks += 1;
      let lo = 0; let hi = set.length; let seen = false;
      while (hi - lo > 1) { const mid = (lo + hi) >> 1; o.checks += 1; if (isRed(set.slice(0, mid))) { hi = mid; seen = true; } else lo = mid; }
      if (!seen) o.checks += 1;
      const k = hi - 1;
      o.back.push(set[k]);
      const rest = set.slice(k + 1);
      if (k > 0 && landPrefix && rest.every((t) => q.has(t))) { o.checks += 1; o.landed.push(...set.slice(0, k)); o.deferred.push(...rest); set = []; break; }
      set = set.filter((_, i) => i !== k);
      continue;
    }
    if (set.length === 1) { o.back.push(set[0]); set = []; break; }
    o.checks += set.length;
    const no = set.filter((t) => bad.has(t));
    if (no.length === set.length) o.checks += 1;
    o.back.push(...no);
    const good = set.filter((t) => !bad.has(t));
    if (!no.length && good.length > 1) o.deferred.push(good.pop());
    set = good;
  }
  o.left = set;
  return o;
}
