/**
 * cartridges/hatchfield-replay — the harness's handle on Hatchfield's real simulation (game/hatchfield/src).
 *
 * Named hatchfield-replay, never hatchfield: a cartridge with the studio game's own name switches off the game's
 * own checks (harness/game-gates.mjs studioGame).
 *
 * The sim is TypeScript that only Vite can bundle, so this file is a thin shim: the loader
 * (game/hatchfield/tools/replay/cartridge-loader.mjs) builds the sim once per source change into
 * .studio/cache/hatchfield-sim/ and this file drives it. A failed build throws HATCHFIELD_BUILD_FAILED.
 *
 * The harness state is a small JSON envelope: { v, seed, tick, tuning, digest, won, lost, refused }. The digest is
 * integers and ids only (tools/replay/cartridge-entry.ts digest(), built on the replays' checkpoint()). The live
 * game object rides along as a hidden, non-enumerable handle: never hashed, never serialized, never compared.
 * States are single-use: step() mutates that game, so stepping an old state again throws.
 *
 * One tick is one 3 s sim step (60 ticks to a game day), the step the replays in game/hatchfield/replays/ use.
 */
import { loadHatchfieldSim } from '../../game/hatchfield/tools/replay/cartridge-loader.mjs';

const { sim, key } = await loadHatchfieldSim();

/** The source key of the bundle this cartridge runs (metadata for goldens; never part of the hashed state). */
export const RULES_KEY = key;

export const TUNING = Object.freeze({
  /**
   * 'city-start': the replays' opening (city plot, starter kit, Northline, three hires); 'kit-standard': the true
   * default new game (Standard, city plot, starter kit, nothing injected; difficulty defaults to 'standard');
   * 'career-start': the T-173 career new game (Standard, city plot, the lean field, nothing injected); 'bare': an empty field.
   */
  opening: 'city-start',
  difficulty: 'easy',
  /** Sim seconds per harness tick. */
  stepSec: 3,
  /** A replay autopilot run after every step (the replays use 'city-start'); null for none. */
  autopilot: null,
  /** Auto-pause stays off, as in Vitest: with it on, 0 of 3 recorded replays match (the clock stops at letters). */
  autoPauseContract: false,
  autoPauseEmergency: false,
  /** The cartridge's own goal, not one of the game's rules: serve this many passengers... */
  winPaxServed: 300,
  /** ...within this many game days; bankruptcy, or the deadline passing first, is a loss. */
  maxDays: 10,
});

const DAY_TICKS = (t) => Math.round(180 / t.stepSec);

function tuningOf(t) {
  const out = { ...TUNING, ...(t || {}) };
  if (!['city-start', 'kit-standard', 'career-start', 'bare'].includes(out.opening)) throw new Error(`hatchfield-replay: unknown opening "${out.opening}"`);
  if ((out.opening === 'kit-standard' || out.opening === 'career-start') && !(t && 'difficulty' in t)) out.difficulty = 'standard';
  if (!(out.stepSec > 0)) throw new Error('hatchfield-replay: stepSec must be positive');
  return out;
}

function envelope(run, seed, tuning, refused) {
  const digest = sim.digest(run);
  const lost = digest.bankrupt === 1 || (digest.checkpoint.paxServed < tuning.winPaxServed && run.ticks >= tuning.maxDays * DAY_TICKS(tuning));
  const won = !lost && digest.checkpoint.paxServed >= tuning.winPaxServed;
  const state = { v: digest.v, seed, tick: run.ticks, tuning, digest, won, lost, refused };
  Object.defineProperty(state, 'run', { value: run, enumerable: false, writable: false, configurable: false });
  return state;
}

export function createInitialState(seed, tuning) {
  const t = tuningOf(tuning);
  const s = Number(seed) >>> 0;
  return envelope(sim.createRun(s, t), s, t, 0);
}

export function step(state, actions) {
  const run = state && state.run;
  if (!run) throw new Error('hatchfield-replay: this state has no game attached (states come from createInitialState or step, and a JSON copy has none)');
  if (run.ticks !== state.tick) throw new Error(`stale Hatchfield state: states are single-use (this one is tick ${state.tick}, its game is at tick ${run.ticks})`);
  let refused = state.refused;
  for (const a of actions || []) if (!sim.applyAction(run, a)) refused += 1;
  sim.stepRun(run);
  return envelope(run, state.seed, state.tuning, refused);
}

export function invariants(state) {
  const run = state && state.run;
  if (!run) return [];
  return sim.check(run);
}

export function outcome(state) {
  return state.won ? 'won' : state.lost ? 'lost' : null;
}
