// The healthy farm, but a loan pays double interest every day and nobody has to win.
import * as farm from '../healthy/index.mjs';

export const { TUNING, createInitialState } = farm;

export function step(prev, actions) {
  const s = farm.step(prev, actions);
  return { ...s, won: false, lost: s.tick >= 90, resources: { ...s.resources, loan: 2 ** s.tick } };
}
