// The healthy farm, but no day is the last and the goal is never met: coins go up a little for ever.
import * as farm from '../healthy/index.mjs';

export const { TUNING, createInitialState } = farm;

export function step(prev, actions) {
  return { ...farm.step(prev, actions), won: false, lost: false };
}
