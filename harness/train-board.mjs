/**
 * harness/train-board.mjs — 3.00 (j): late boarding of an engine train and who rides when. A leaf module (no harness imports).
 *   boardSettings  engines.<x>.board (on unless false), boardRounds (3), boardMaxMin (10)
 *   boardCost      what a rules plan of the bigger tree (engine-rules.mjs rulesPlan) says boarding adds: shards to run, minutes
 *   rideLine       one `train status` line: for each waiting lane, which train it rides and how long it has waited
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

const ago = (at, now) => {
  const m = Math.max(0, Math.round((now - (Date.parse(at || '') || now)) / 60000));
  return m < 120 ? `${m} min` : `${Math.round(m / 60)} h`;
};

/**
 * queue: the waiting lanes (not in the running train, not held), oldest first. waits: lanes waiting for the target.
 * cap: the batch cap (0: none). Untagged lanes fill trains of `cap` in turn; a tagged lane rides its tag's train.
 */
export function rideLine(queue = [], { waits = new Set(), cap = 0, now = Date.now() } = {}) {
  let i = 0;
  const say = (e) => {
    if (waits.has(e.task)) return 'when the target moves';
    if (e.tag) return `its tag's train (tag ${e.tag})`;
    const k = cap > 0 ? Math.floor(i / cap) : 0;
    i += 1;
    return k === 0 ? 'next' : k === 1 ? `the one after (cap ${cap})` : `in ${k + 1} trains (cap ${cap})`;
  };
  const parts = queue.map((e) => `${e.task} ${say(e)} (waited ${ago(e.at, now)})`);
  return parts.length ? `Who rides when: ${parts.join(', ')}` : '';
}
