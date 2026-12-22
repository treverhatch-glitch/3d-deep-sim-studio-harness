/**
 * harness/config-schemas/balance.mjs — studio/game.json `balance`, read by scripts/balance-sweep.mjs. A game that has the
 * block gets its own cartridge swept by the advisory `balance` check; without it only studio/balance/sweep.json is swept.
 *   balance.seeds   how many seeds a value is played with (50 plays seeds 1 to 50), or the list of seeds
 *   balance.invariants, each 0 for a rule that is off:
 *     maxChoiceShare   the most of all wins one declared strategy may take (0.6)
 *     maxResource      the largest a resource may get (1e9, which is under the range of a 32-bit integer)
 *     maxTicks         a run with no outcome after this many ticks never ends. Unset: the scenario's own maxTicks
 *     noProgressTicks  this many ticks in a row that change nothing, with the game not over, are a deadlock (200)
 */
import { isObj } from '../helpers.mjs';

const SEEDS_DEFAULT = 50;
const MOST_SEEDS = 10000;
const INVARIANT_DEFAULTS = Object.freeze({ maxChoiceShare: 0.6, maxResource: 1e9, noProgressTicks: 200 });
const said = (v) => String(JSON.stringify(v)).slice(0, 60);
const whole = (v) => Number.isInteger(v) && v >= 0;
const RULES = {
  maxChoiceShare: [(v) => typeof v === 'number' && v >= 0 && v <= 1, 'a share from 0 to 1'],
  maxResource: [(v) => typeof v === 'number' && Number.isFinite(v) && v >= 0, 'a number of 0 or more'],
  maxTicks: [whole, 'a whole number of 0 or more'],
  noProgressTicks: [whole, 'a whole number of 0 or more'],
};
const isSeed = (v) => whole(v) && v <= 0xffffffff;
const seedsOk = (v) => (Array.isArray(v) ? v.length > 0 && v.length <= MOST_SEEDS && v.every(isSeed) && new Set(v).size === v.length
  : Number.isInteger(v) && v >= 1 && v <= MOST_SEEDS);

/** The fixed list a `seeds` setting stands for: 3 is [1, 2, 3], a list is itself; null when it is neither. */
export const seedList = (v) => (!seedsOk(v) ? null : Array.isArray(v) ? [...v] : Array.from({ length: v }, (_, i) => i + 1));

const fragment = {
  id: 'balance',
  keys: ['balance'],
  starterDefaults: { balance: { seeds: SEEDS_DEFAULT, invariants: { ...INVARIANT_DEFAULTS } } },
  validate(cfg) {
    const b = cfg?.balance;
    if (b === undefined) return [];
    if (!isObj(b)) return [`balance ${said(b)} is not an object`];
    const known = (o, names, at) => Object.keys(o).filter((k) => !k.startsWith('_') && !names.includes(k))
      .map((k) => `${at}.${k} is not a setting (${names.join(', ')})`);
    const out = known(b, ['seeds', 'invariants'], 'balance');
    if (b.seeds !== undefined && !seedsOk(b.seeds)) {
      out.push(`balance.seeds ${said(b.seeds)} is not a count from 1 to ${MOST_SEEDS} or a list of different whole seeds`);
    }
    if (b.invariants === undefined) return out;
    if (!isObj(b.invariants)) return [...out, `balance.invariants ${said(b.invariants)} is not an object`];
    out.push(...known(b.invariants, Object.keys(RULES), 'balance.invariants'));
    for (const [k, [good, want]] of Object.entries(RULES)) {
      const v = b.invariants[k];
      if (v !== undefined && !good(v)) out.push(`balance.invariants.${k} ${said(v)} is not ${want}`);
    }
    return out;
  },
};
export default fragment;

/**
 * The settings in force: { on, seeds, limits }. `on` is whether the game has the block, `seeds` its own list or null,
 * `limits` the invariants with the defaults under them (maxTicks null when unset). Throws on a setting that is wrong.
 */
export function balanceSettings(cfg) {
  const problems = fragment.validate(cfg);
  if (problems.length) throw new Error(`studio/game.json: ${problems.join('; ')}`);
  const b = cfg?.balance;
  const { maxChoiceShare, maxResource, maxTicks = null, noProgressTicks } = { ...INVARIANT_DEFAULTS, ...b?.invariants };
  return { on: b !== undefined, seeds: seedList(b?.seeds), limits: { maxChoiceShare, maxResource, maxTicks, noProgressTicks } };
}
export const DEFAULT_SEEDS = Object.freeze(seedList(SEEDS_DEFAULT));
