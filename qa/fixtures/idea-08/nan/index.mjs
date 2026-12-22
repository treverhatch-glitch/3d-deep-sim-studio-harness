// The healthy farm, but a price divides by the days left until day seed + 10: 0 / 0 on that day.
import * as farm from '../healthy/index.mjs';

export const { TUNING, createInitialState } = farm;

export function step(prev, actions) {
  const s = farm.step(prev, actions);
  const left = s.seed + 10 - s.tick;
  return left > 0 ? s : { ...s, market: { stalls: [{ price: left / left }] } };
}
