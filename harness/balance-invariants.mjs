/**
 * harness/balance-invariants.mjs — what a balance sweep (scripts/balance-sweep.mjs) holds every run against. Pure: the
 * same cartridge, seeds and limits give the same report, byte for byte.
 *   nonfinite     a NaN or an Infinity anywhere in the state
 *   invariant     the cartridge's own invariants() found something, or step() threw
 *   no-progress   nothing but the clock changed for noProgressTicks ticks and the game is not over (a deadlock)
 *   resource      a resource went over maxResource: an economy that grows without bound
 *   never-ends    no outcome after maxTicks
 *   choice-share  one declared strategy takes more than maxChoiceShare of all wins (an exploit)
 * A cartridge may export `balance` from qa.mjs or index.mjs (qa.mjs wins): strategies { name: policy(state, tick) }, one
 * per way to play; progress(state), what counts as progress; resources(state), the amounts to watch.
 */
import { runScenario } from './cartridge.mjs';
import { isObj, median } from './helpers.mjs';

export const REPORT_SCHEMA = 1;
/** Fewer wins than this say nothing about who takes them. */
const MIN_WINS = 5;
/** The state's own clock and dice, which change on every tick of a stuck game too. */
const CLOCK = new Set(['tick', 'ticks', 'frame', 'time', 'elapsed', 'rng', 'rngState', 'seed', 'tuning']);
const round4 = (x) => Math.round(x * 1e4) / 1e4;

const playable = (state) => Object.fromEntries(Object.entries(state).filter(([k]) => !CLOCK.has(k)));
const progressKey = (state, hooks) => JSON.stringify(hooks.progress ? hooks.progress(state) : playable(state));

/** The first resource over the limit, as text, or null. Resources: the hook's, else state.resources, else the state's numbers. */
function overLimit(state, hooks, limit) {
  const all = hooks.resources ? hooks.resources(state) : isObj(state.resources) ? state.resources : playable(state);
  const hit = Object.entries(all).find(([, v]) => typeof v === 'number' && Math.abs(v) > limit);
  return hit ? `${hit[0]} is ${hit[1]} (limit ${limit})` : null;
}

/** Watches the states of one run; seen(state, tick) takes each one while the game is on. */
function watcher(hooks, limits) {
  let key = null;
  let since = 0;
  const faults = [];
  const add = (rule, tick, what) => { if (!faults.some((f) => f.rule === rule)) faults.push({ rule, tick, what }); };
  const resource = (state, tick) => {
    const over = limits.maxResource ? overLimit(state, hooks, limits.maxResource) : null;
    if (over) add('resource', tick, over);
  };
  const progress = (state, tick) => {
    if (!limits.noProgressTicks) return;
    const now = progressKey(state, hooks);
    if (now !== key) { key = now; since = tick; }
    if (tick - since >= limits.noProgressTicks) {
      add('no-progress', since + 1, `nothing changes for ${limits.noProgressTicks} ticks and the game is not over`);
    }
  };
  return { faults, add, resource, progress };
}

/** One run of a scenario object: { seed, outcome, ticks, sha256, actions, faults: [{ rule, tick, what }] }. */
function playJudged(cart, scenario, { seed, tuning, limits, hooks = {} }) {
  const w = watcher(hooks, limits);
  const policy = (state, t) => {
    w.resource(state, t - 1);
    w.progress(state, t - 1);
    return scenario.policy ? scenario.policy(state, t) : null;
  };
  const maxTicks = limits.maxTicks || scenario.maxTicks || 1000;
  const r = runScenario(cart, { ...scenario, maxTicks, policy }, { seed, tuning });
  for (const f of r.findings) {
    if (f.id === 'NONFINITE') w.add('nonfinite', r.failingTick, f.summary);
    else w.add('invariant', r.failingTick, `${f.id}: ${f.summary}`);
  }
  if (!r.findings.length) {
    w.resource(r.state, r.ticksRun);
    if (!r.outcome) w.progress(r.state, r.ticksRun);
    const endless = !r.outcome && !w.faults.length && limits.maxTicks !== 0;
    if (endless) w.add('never-ends', r.ticksRun, `no outcome after ${maxTicks} ticks`);
  }
  return { seed, outcome: r.outcome, ticks: r.ticksRun, sha256: r.sha256, actions: r.actions, faults: w.faults };
}

/** The runs' faults as one failure per rule: every failing seed with its first tick, and the first one ready to replay. */
function grouped(cart, runs, { value, choice, tuning }) {
  const byRule = new Map();
  for (const run of runs) {
    for (const f of run.faults) {
      if (!byRule.has(f.rule)) byRule.set(f.rule, []);
      byRule.get(f.rule).push({ ...f, run });
    }
  }
  return [...byRule].map(([rule, hits]) => ({
    rule, value, choice, what: hits[0].what, at: hits.map((h) => ({ seed: h.run.seed, tick: h.tick })),
    replay: replayOf(cart, hits[0].run, hits[0].tick, tuning),
  }));
}

/** The trace `node harness/replay.mjs --trace` plays. */
const replayOf = (cart, run, tick, tuning) => ({
  cartridge: cart.name, seed: run.seed, tick, tuning: tuning || {}, actions: run.actions.filter((a) => a.tick <= tick),
});

/** How the wins split between the strategies: { choices, failure, why }; `why` says what kept it from being judged. */
function choiceShares(cart, played, limits, { value, tuning }) {
  const total = played.reduce((n, p) => n + p.won.length, 0);
  const choices = played.map(({ name, runs, won }) => ({
    name, runs: runs.length, won: won.length, share: total ? round4(won.length / total) : 0,
  }));
  if (!limits.maxChoiceShare) return { choices, failure: null, why: 'maxChoiceShare is 0' };
  if (played.length < 2) return { choices, failure: null, why: 'the cartridge declares fewer than two balance.strategies' };
  if (total < MIN_WINS) return { choices, failure: null, why: `${total} wins in all are too few to say (${MIN_WINS} needed)` };
  const top = played.reduce((a, b) => (b.won.length > a.won.length ? b : a));
  const share = top.won.length / total;
  if (share <= limits.maxChoiceShare) return { choices, failure: null, why: null };
  const what = `"${top.name}" takes ${Math.round(share * 100)}% of ${total} wins (limit ${Math.round(limits.maxChoiceShare * 100)}%)`;
  const at = top.won.map((r) => ({ seed: r.seed, tick: r.ticks }));
  const replay = replayOf(cart, top.won[0], top.won[0].ticks, tuning);
  return { choices, failure: { rule: 'choice-share', value, choice: top.name, what, at, replay }, why: null };
}

function rowOf(value, runs, choices) {
  const ended = runs.filter((r) => !r.faults.some((f) => f.rule === 'nonfinite' || f.rule === 'invariant'));
  const wins = ended.filter((r) => r.outcome === 'won').map((r) => r.ticks);
  return {
    value, runs: runs.length, won: wins.length, lost: ended.filter((r) => r.outcome === 'lost').length,
    unfinished: ended.filter((r) => !r.outcome).length, broken: runs.length - ended.length,
    winRate: round4(wins.length / runs.length), medianTick: median(wins),
    minTick: wins.length ? Math.min(...wins) : null, maxTick: wins.length ? Math.max(...wins) : null, choices,
  };
}

/** One knob value (tuning null: as the game ships) over every seed: { row, failures, why, hashes }. */
export function judgeValue(cart, scenario, { value, tuning, seeds, limits, hooks = {} }) {
  const play = (sc) => seeds.map((seed) => playJudged(cart, sc, { seed, tuning: tuning || undefined, limits, hooks }));
  const runs = play(scenario);
  const failures = grouped(cart, runs, { value, choice: null, tuning });
  const played = Object.entries(hooks.strategies || {}).map(([name, policy]) => {
    const own = play({ maxTicks: scenario.maxTicks, policy });
    failures.push(...grouped(cart, own, { value, choice: name, tuning }));
    return { name, runs: own, won: own.filter((r) => r.outcome === 'won' && !r.faults.length) };
  });
  const { choices, failure, why } = choiceShares(cart, played, limits, { value, tuning });
  if (failure) failures.push(failure);
  return { row: rowOf(value, runs, choices), failures, why, hashes: runs.map((r) => r.sha256) };
}

/** What keeps a report from being read ([] = it can be): another program may have printed it. */
export function reportProblems(r) {
  if (!isObj(r)) return ['it is not a JSON object'];
  const out = r.schema === REPORT_SCHEMA ? [] : [`schema ${JSON.stringify(r.schema)} is not ${REPORT_SCHEMA}`];
  for (const k of ['seeds', 'rows', 'failures', 'notJudged']) if (!Array.isArray(r[k])) out.push(`${k} is not a list`);
  if (!isObj(r.invariants)) out.push('invariants is not an object');
  if (!out.length && r.failures.some((f) => !Array.isArray(f?.at) || !f.at.length)) out.push('a failure names no seed');
  const unnamed = !out.length && r.notJudged.some((n) => !Array.isArray(n?.values));
  if (unnamed) out.push('a rule not judged names no value');
  if (!out.length && r.ok !== !r.failures.length) out.push('ok does not agree with the failures');
  return out;
}

const seedsText = (at) => `${at.slice(0, 8).map((x) => x.seed).join(', ')}${at.length > 8 ? ` +${at.length - 8} more` : ''}`;

/** The report's invariants as a short Markdown table. */
export function invariantTable(report) {
  const { failures, notJudged, seeds, knob, rows: played } = report;
  const some = (n) => (knob && n.values.length < played.length ? ` at ${knob}=${n.values.join(', ')}` : '');
  const title = `Invariants, ${seeds.length} seeds a value: ${failures.length ? `${failures.length} FAILED` : 'all hold'}.`;
  const rows = failures.map((f) => `| ${[f.rule, knob ? `${knob}=${f.value}` : 'as shipped', f.choice ?? '–', seedsText(f.at),
    `seed ${f.at[0].seed}, tick ${f.at[0].tick}`, String(f.what).replace(/\|/g, '/')].join(' | ')} |`);
  const head = ['', '| rule | value | strategy | failing seeds | first | what |', '|---|---|---|---|---|---|'];
  const open = notJudged.map((n) => `Not judged: ${n.rule}${some(n)} (${n.why}).`);
  return [title, ...(rows.length ? [...head, ...rows] : []), ...open].join('\n');
}
