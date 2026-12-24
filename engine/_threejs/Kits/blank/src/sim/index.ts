/**
 * The smallest whole game: walk to the lights before the time is up. Replace it with yours, and keep the shape (src/sim/rules.ts): a state
 * of plain data, one input a tick, a plain player that wins, and a list of what may never be true.
 */
import { clamp } from './math.ts';
import { between } from './rng.ts';
import type { Rules } from './rules.ts';

export interface State {
  tick: number;
  rng: number;
  /** Whole centimetres. */
  x: number;
  z: number;
  lights: { x: number; z: number }[];
  found: number;
  left: number;
}
export interface Input {
  x: number;
  z: number;
}
export const FIELD = 1200;
const REACH = 110;

export const rules: Rules<State, Input> = {
  ticksPerSecond: 30,
  scenarioTicks: 6000,
  idle: { x: 0, z: 0 },
  create(seed, t) {
    const s: State = { tick: 0, rng: seed | 0, x: 0, z: 0, lights: [], found: 0, left: t.Time ?? 0 };
    for (let i = 0; i < (t.Lights ?? 0); i += 1) s.lights.push({ x: between(s, -FIELD, FIELD), z: between(s, -FIELD, FIELD) });
    return s;
  },
  step(s, input, t) {
    s.tick += 1;
    s.left -= 1;
    s.x = clamp(s.x + Math.round((clamp(input.x, -100, 100) * (t.WalkSpeed ?? 0)) / 100), -FIELD, FIELD);
    s.z = clamp(s.z + Math.round((clamp(input.z, -100, 100) * (t.WalkSpeed ?? 0)) / 100), -FIELD, FIELD);
    const near = s.lights.findIndex((l) => (l.x - s.x) ** 2 + (l.z - s.z) ** 2 < REACH * REACH);
    if (near < 0) return;
    s.lights.splice(near, 1);
    s.found += 1;
  },
  outcome: (s) => (!s.lights.length ? 'won' : s.left <= 0 ? 'lost' : ''),
  check: (s) => (Math.abs(s.x) > FIELD || Math.abs(s.z) > FIELD ? [`the player is outside the field at ${s.x}, ${s.z}`] : []),
  policy(s) {
    const to = s.lights[0] ?? { x: 0, z: 0 };
    const way = (d: number) => (Math.abs(d) < 40 ? 0 : d > 0 ? 100 : -100);
    return { x: way(to.x - s.x), z: way(to.z - s.z) };
  },
};
export default rules;
