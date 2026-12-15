/**
 * cartridges/hatchfield-replay/qa.mjs — scenarios and the adapter for the Hatchfield cartridge.
 *
 * The goal (serve TUNING.winPaxServed passengers within TUNING.maxDays game days) belongs to this cartridge, not to
 * the game's rules: it is a yardstick for the harness's gates. `expect` is protected (studio/protected.json); never
 * change it to turn a loss into a win.
 */
import { createInitialState, step, TUNING } from './index.mjs';

/** The replays' autopilot written as a pure policy: answer every contract letter, keep two fuel loads. */
function steward(state) {
  const d = state.digest;
  const acts = [];
  if (d.offer) acts.push({ type: 'acceptOffer' });
  if (d.fuel[0] === 1 && d.fuel[1] < 2) acts.push({ type: 'buyFuel' });
  return acts.length ? acts : null;
}

/** T-173: New game -> Career start, before the first tick (cartridge action newCareer). */
const CAREER = { tick: 1, action: { type: 'newCareer' } };

export const scenarios = {
  // The city-start opening, then a player who signs every carrier that writes and keeps fuel stocked.
  'start-to-win': { seed: 1, maxTicks: TUNING.maxDays * 60, policy: (state) => steward(state), expect: 'won' },
  // The same opening, then nobody touches anything. Measured 2026-11-01 (seeds 1-3): this wins too, and sooner (seed 1:
  // 300 passengers at tick 170, against 193 for start-to-win; by day 10 idle had served 1,077 and the steward 908).
  // The opening decides this goal; answering every letter and buying fuel doesn't help within 10 days. scripts/fun-check.mjs
  // reports that; it's a design question for the game, not something to hide here by changing the goal.
  idle: { seed: 1, maxTicks: TUNING.maxDays * 60, expect: 'won' },
  // T-173 career start: at tick 1 the player starts a new game in career mode (Standard, the lean field: short strip,
  // two stands, small hall, one fire point), then signs every letter and keeps fuel. Measured 2026-11-05
  // (game/hatchfield/tools/replay/measure-career.mjs): seed 1 serves 180 by day 10 (lost); seeds 2 and 3 win at ticks
  // 192 and 202; never bankrupt. Harder than the dev kit (start-to-win wins seeds 1-3), as the career start means to be.
  // T-174 (tier-0 traffic only on the career start: commuter, charter, light GA, helicopter letters): the steward now
  // signs the tier-0 regional (air_regional_1) on every seed. Measured 2026-11-05 on the T-174 lane: seed 1 wins at
  // tick 279 (328 served), seeds 2 and 3 at 216 and 224 (later than on T-173); never bankrupt. Expect moved lost -> won
  // by opus-1 (beta mode, for the owner): the loss was the old letter mix, not a check being weakened; career-idle
  // below still loses, so the career start still asks the player to act.
  'career-start': { seed: 1, maxTicks: TUNING.maxDays * 60, actions: [CAREER], policy: (state) => steward(state), expect: 'won' },
  // The same lean field with nobody answering letters. Unlike the dev kit's idle win above, no carrier signs (seeds
  // 1-3: 38-40 walk-up passengers by day 10, never bankrupt). The career start asks the player to act.
  'career-idle': { seed: 1, maxTicks: TUNING.maxDays * 60, actions: [CAREER], expect: 'lost' },
  // T-662 weather temperature: the lean career field left alone for the full 10 days on another seed, so the weather
  // rolls every day and the cartridge's invariants (tools/replay/cartridge-entry.ts check(): TEMPERATURE_RANGE) check
  // the rolled °C on every tick. The outcome is the career-idle one (nobody signs); the scenario is here for the
  // ten daily rolls under the invariant, and its golden pins the run.
  'weather-temperature': { seed: 2, maxTicks: TUNING.maxDays * 60, actions: [CAREER], expect: 'lost' },
  // T-663 winter ops (de-ice pad queue, glycol stock and resupply): the city-start opening with the steward on seed 3,
  // the busiest jet traffic the cartridge has, under the GLYCOL_RANGE and DEICE_QUEUE_DUPES invariants
  // (tools/replay/cartridge-entry.ts check()) on every tick. Ten days from the start of the temperate year stay in
  // spring and nobody researches De-ice ops, so this run pins the warm side: no jet ices, no glycol is bought, no
  // `deiceOps` state appears, and the hashes match the runs from before winter ops. The cold side (a seeded winter day
  // queues two jets on one pad, the tank runs dry, a tanker lands) is the seeded test
  // src/game/systems/winterOps/winterOps.test.ts; the Game's icing gate is winterOps.game.test.ts.
  'winter-ops': { seed: 3, maxTicks: TUNING.maxDays * 60, policy: (state) => steward(state), expect: 'won' },
};

/**
 * The live game can't be copied as JSON, so serialize() keeps the inputs (seed, tuning, every action so far) and
 * deserialize() plays them again from the seed, then checks it reached the same digest. Honest, and O(ticks).
 */
export function createAdapter() {
  let seed = 1;
  let tuning;
  let inputs = [];
  let state = createInitialState(seed, tuning);
  const replayTo = (s, t, acts, ticks) => {
    let st = createInitialState(s, t);
    const byTick = new Map();
    for (const a of acts) byTick.set(a.tick, [...(byTick.get(a.tick) || []), a.action]);
    for (let i = 1; i <= ticks; i++) st = step(st, byTick.get(i) || null);
    return st;
  };
  return {
    name: 'hatchfield-replay',
    init(s = 1, t) {
      seed = Number(s) >>> 0;
      tuning = t;
      inputs = [];
      state = createInitialState(seed, tuning);
      return state;
    },
    step(ticks = 1, action = null) {
      const first = action == null ? null : Array.isArray(action) ? action : [action];
      for (let i = 0; i < ticks; i++) {
        const acts = i === 0 ? first : null;
        if (acts) for (const a of acts) inputs.push({ tick: state.tick + 1, action: a });
        state = step(state, acts);
      }
      return state;
    },
    getState: () => state,
    serialize: () => JSON.stringify({ envelope: state, inputs: { seed, tuning: tuning ?? null, actions: inputs } }),
    deserialize(raw) {
      const { envelope, inputs: inp } = JSON.parse(raw);
      const st = replayTo(inp.seed, inp.tuning ?? undefined, inp.actions || [], envelope.tick);
      if (JSON.stringify(st.digest) !== JSON.stringify(envelope.digest)) throw new Error(`hatchfield-replay: replaying the saved inputs reached a different state at tick ${envelope.tick}`);
      seed = inp.seed;
      tuning = inp.tuning ?? undefined;
      inputs = inp.actions || [];
      state = st;
      return state;
    },
  };
}
