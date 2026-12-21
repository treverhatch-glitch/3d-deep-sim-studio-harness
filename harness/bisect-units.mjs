/**
 * harness/bisect-units.mjs — the units a post-land bisect searches, and where each red test is pinned.
 * A landing whose lane commits were told apart gives one unit per lane; one that was not gives ONE atomic unit (its
 * whole from..to), and the search goes on around it. Commits between two recorded landings are a "gap" unit, and the
 * target before the oldest unverified landing is the "base" (a red already there is no landing's). Each red test is
 * bisected on its own: test t at position k is red iff k >= its culprit. Pure, apart from the unit list's base slot.
 */
import { short8 as short } from './helpers.mjs';
export { estimateBisectMin, bisectBudgetDecision, maxBlockingBisectMinOf } from './bisect-budget.mjs';

const ANY = '*';
// The verify loop's runs per tick (two-phase-post.mjs verifyLoop guard) must stay above this.
const MAX_RUNS = 20;
export const DEFAULT_BISECT_MAX_PROBES = 6;

/** Configured bisect probe cap (engines.<x>.bisect.maxProbes, default 6). */
export function bisectMaxProbes(cfg = {}) {
  const n = Number(cfg?.bisect?.maxProbes);
  return Number.isInteger(n) && n >= 1 ? n : DEFAULT_BISECT_MAX_PROBES;
}

const normPath = (p) => String(p || '').replace(/\\/g, '/').replace(/^\.\//, '').toLowerCase();

/**
 * Rank suspect lanes by overlap between touched files and failing tests' declared read sets.
 * Returns { ranked: [{ index, task, overlap, hits }], uniqueTop }.
 */
export function rankSuspectsByReadSet(lanes = [], failingTests = [], readSets = {}) {
  const readPaths = new Set();
  for (const t of failingTests || []) {
    const rs = readSets?.[t];
    for (const p of Array.isArray(rs) ? rs : []) { const np = normPath(p); if (np) readPaths.add(np); }
  }
  const rsArr = [...readPaths];
  const ranked = (lanes || []).map((l, index) => {
    const files = (l?.files || []).map(normPath).filter(Boolean);
    const hits = files.filter((f) => rsArr.some((r) => f === r || f.startsWith(`${r}/`) || r.startsWith(`${f}/`)));
    return { index, task: l?.task || null, overlap: hits.length, hits };
  }).sort((a, b) => (b.overlap - a.overlap) || (a.index - b.index));
  const top = ranked[0];
  const uniqueTop = top && top.overlap > 0 && (ranked.length === 1 || top.overlap > ranked[1].overlap) ? top : null;
  return { ranked, uniqueTop };
}

/** The tasks a unit stands for (a lane: one; a landing: all its lanes; a gap or the base: none). */
export const tasksOf = (u) => (Array.isArray(u?.tasks) ? u.tasks : u?.task ? [u.task] : []);

/** A unit as one short name for logs and signals. */
export function unitLabel(u) {
  if (!u) return 'unknown';
  if (u.kind === 'base') return `base ${short(u.prefix)}`;
  if (u.kind === 'gap') return `gap ${short(u.before)}..${short(u.prefix)}`;
  if (u.kind === 'landing') return `landing ${u.train} (${tasksOf(u).join(', ')})`;
  return u.task || 'lane';
}

/** The lane records a unit came from, as a state entry keeps them (gaps and the base give none). */
export function laneRecordsOf(u) {
  if (u?.kind === 'landing') return (u.lanes || []).map((l) => ({ ...l }));
  if (u?.kind === 'gap' || u?.kind === 'base') return [];
  const { train, kind, tasks, separable, unit, ...l } = u || {};
  return [l];
}

function landingUnit(e) {
  const lanes = (e.lanes || []).map(({ prefix, before, ...l }) => l);
  return {
    kind: 'landing', unit: `landing:${e.train}`, train: e.train, task: lanes[0]?.task || null, tasks: lanes.map((l) => l.task),
    lanes, prefix: e.to, before: e.from, separable: false, reason: e.bisectWhy || 'its lane commits were not told apart',
  };
}

/**
 * The units of a post-land stack, oldest first. { units, gaps, landings, why }; units null (why) when the stack cannot
 * be cut: a revert's entry (its base is a red tip) or an entry without from/to.
 */
export function buildBisectUnits(entries = []) {
  const units = [];
  let gaps = 0;
  let landings = 0;
  let prevTo = null;
  for (const e of entries) {
    if (e.afterRevert) return { units: null, gaps, landings, why: `the stack holds the revert of ${e.afterRevert}` };
    if (!e.from || !e.to) return { units: null, gaps, landings, why: `landing ${e.train} has no from/to commits recorded` };
    if (prevTo && prevTo !== e.from) {
      const unit = `gap:${short(prevTo)}..${short(e.from)}`;
      units.push({ kind: 'gap', unit, task: null, prefix: e.from, before: prevTo, separable: false });
      gaps += 1;
    }
    const lanes = e.lanes || [];
    const told = e.bisect !== false && lanes.length > 0 && lanes.every((l) => l.prefix && l.before);
    if (told) for (const l of lanes) units.push({ ...l, kind: 'lane', unit: `lane:${l.task}`, train: e.train, separable: true });
    else { units.push(landingUnit(e)); landings += 1; }
    prevTo = e.to;
  }
  return { units, gaps, landings, why: '' };
}

/**
 * What the post-land check bisects: { lanes, bisectOk, why }. lanes are the units (the list verifyRun and revertLane
 * index); lanes[-1] holds the base unit, so position -1 runs the target before the stack. bisectOk { base } turns on the
 * base check in verifyStep (engines.<x>.twoPhase.baseCheck false: off); false when the stack cannot be cut (the lanes
 * are then the unverified lanes, as recorded).
 */
export function bisectPlan(st, cfg = {}) {
  const entries = st?.entries || [];
  const baseCheck = cfg?.twoPhase?.baseCheck !== false;
  const b = buildBisectUnits(entries);
  if (!b.units || !b.units.length) {
    const lanes = entries.flatMap((e) => (e.lanes || []).map((l) => ({ ...l, train: e.train })));
    return { lanes, bisectOk: false, why: b.why || 'nothing to bisect' };
  }
  const lanes = b.units;
  const base = baseCheck && entries[0]?.from;
  // A named slot at -1: arrays ignore it in length, map and join, and lanes[k].prefix works for k = -1 too.
  if (base) lanes[-1] = { kind: 'base', unit: `base:${short(base)}`, task: null, prefix: base, before: null, separable: false };
  return { lanes, bisectOk: base ? { base: true } : true, why: '', gaps: b.gaps, landings: b.landings };
}

/** The tests a check tracks: the first red tip's failures, its red stages, else one "any red" test. */
export function trackedTests(results, n) {
  const first = results.find((x) => x.k === n && x.status === 'red');
  if (!first) return [];
  if (first.failures?.length) return [...new Set(first.failures)];
  if (first.redStages?.length) return [`stage:${first.redStages.join('+')}`];
  return [ANY];
}

function redAt(r, t) {
  if (r.status === 'pass') return false;
  if (t === ANY || t.startsWith('stage:')) return true;
  if (!r.failures?.length) return (r.redStages || []).includes('build') ? null : true;
  return r.failures.includes(t);
}

/** Per tracked test, its interval: { test, lo, hi } (lo: last position seen green, hi: first seen red). */
export function intervals({ n, results = [], base = false }) {
  const lo0 = base ? -2 : -1;
  return trackedTests(results, n).map((test) => {
    let lo = lo0;
    let hi = n;
    for (const r of results) {
      if (r.k <= lo || r.k >= hi || r.status === 'infra') continue;
      const v = redAt(r, test);
      if (v === null) continue;
      if (v) hi = r.k; else lo = r.k;
    }
    return { test, lo, hi };
  });
}

/** The pins once every tracked test is resolved: [{ test, k }] (k = n: red only on the tip; -1: the base). */
export function pinsOf({ n, results = [], base = false }) {
  const iv = intervals({ n, results, base });
  if (!iv.length || iv.some((x) => x.hi - x.lo > 1)) return [];
  return iv.map((x) => ({ test: x.test, k: x.hi }));
}

/** The bisect's run cap: log2 of the positions per test in doubt (at most three tests), plus one. */
export function runCap(n, tests, base) {
  const one = Math.ceil(Math.log2(n + 1 + (base ? 1 : 0))) + 1;
  if (tests <= 1) return one;
  return Math.min(MAX_RUNS, (one - 1) * Math.min(3, tests) + 1);
}

/**
 * The bisect half of verifyStep (two-phase-state.mjs), once the tip is red and bisectable. Every tracked test keeps its
 * own interval; the widest one in doubt is halved. All resolved: guilty at the earliest pin below the tip (with `pins`),
 * else the tip runs once more, then outside. { step, k, why, pins, after } | { step: 'capped', lo, hi }.
 */
export function unitStep({ n, results, max = 0, base = false, tips = 1, lanes = null, failingTests = null, readSets = null, cfg = null }) {
  const iv = intervals({ n, results, base });
  const open = iv.filter((x) => x.hi - x.lo > 1).sort((a, b) => (b.hi - b.lo) - (a.hi - a.lo) || a.lo - b.lo);
  if (!open.length) {
    const pins = iv.map((x) => ({ test: x.test, k: x.hi }));
    const inside = pins.filter((p) => p.k < n).sort((a, b) => a.k - b.k);
    if (inside.length) {
      const first = iv.find((x) => x.test === inside[0].test);
      return { step: 'guilty', k: inside[0].k, after: first.lo, pins };
    }
    return tips < 2 ? { step: 'run', k: n, why: 'every lane passed together: the tip runs once more' } : { step: 'outside', pins };
  }
  const runs = results.filter((x) => x.k !== n).length;
  const cap = max > 0 ? max : (cfg ? bisectMaxProbes(cfg) : runCap(n, iv.length, base));
  const { lo, hi } = open[0];
  if (runs >= cap) {
    return {
      step: 'capped', lo, hi, needsDecision: true, maxProbes: cap,
      why: `bisect reached maxProbes (${cap}): pause and request decision`,
    };
  }
  if (runs === 0 && Array.isArray(lanes) && readSets) {
    const tests = failingTests?.length ? failingTests : iv.map((x) => x.test);
    const { uniqueTop } = rankSuspectsByReadSet(lanes, tests, readSets);
    if (uniqueTop && uniqueTop.index > lo && uniqueTop.index < hi) {
      return {
        step: 'run', k: uniqueTop.index, preRanked: true, suspect: uniqueTop.task,
        why: `bisect: read-set pre-rank probes ${uniqueTop.task || `lane ${uniqueTop.index}`} first (${uniqueTop.overlap} overlap)`,
      };
    }
  }
  const k = Math.floor((lo + hi) / 2);
  const which = iv.length > 1 ? ` (${open.length} of ${iv.length} red tests in doubt)` : '';
  const at = lo < -1 ? 'the target before them' : `lanes ${lo + 2}..${Math.min(hi + 1, n)}`;
  return { step: 'run', k, why: `bisect: ${at} of ${n} in doubt${which}` };
}

/**
 * The unit a revert takes for a guilty step: the earliest pin on a lane or landing. A pin on the base or a gap is no
 * landing's: { k, unit } of a revertable pin, or { k: null, held } naming every pin when none can be reverted.
 */
export function revertTarget(lanes, pins, k) {
  const at = (i) => (i === -1 ? lanes[-1] : lanes[i]);
  const ok = (i) => i >= 0 && i < lanes.length && !['gap', 'base'].includes(at(i)?.kind);
  if (ok(k)) return { k, unit: at(k) };
  const next = [...pins].filter((p) => ok(p.k)).sort((a, b) => a.k - b.k)[0];
  if (next) return { k: next.k, unit: at(next.k) };
  return { k: null, held: pins.map((p) => ({ test: p.test, unit: unitLabel(at(p.k)), kind: at(p.k)?.kind || 'tip' })) };
}
