/**
 * harness/train-board.mjs — 3.00 (j): late boarding of an engine train. A leaf module (no harness imports).
 *   boardSettings  engines.<x>.board (on unless false), boardRounds (3), boardMaxMin (10)
 *   boardCost      what a rules plan of the bigger tree (engine-rules.mjs rulesPlan) says boarding adds: shards to run, minutes
 */

const numOr = (v, def) => { const n = Number(v ?? def); return Number.isFinite(n) && n >= 0 ? n : def; };

/** { on, rounds, maxMin } from engines.<x>. */
export function boardSettings(cfg = {}) {
  const rounds = Math.floor(numOr(cfg?.boardRounds, 3));
  return { on: cfg?.board !== false && rounds > 0, rounds, maxMin: numOr(cfg?.boardMaxMin, 10) };
}

/**
 * From rulesPlan of the batch with its joiners: { n (runs: shards or parts without a kept green, or 1 for a whole run),
 * minutes (0 when nothing runs; null when something runs that has no recorded time) }.
 */
export function boardCost(plan) {
  const n = plan.perPart ? plan.parts.filter((p) => p.batch === 'runs').length
    : plan.shards ? plan.shards.list.filter((x) => x.batch === 'runs').length : Number(plan.runs) || 0;
  return { n, minutes: n ? plan.minutes : 0 };
}
