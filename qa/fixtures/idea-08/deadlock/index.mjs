// The healthy farm, but a farm with an even seed stops on day 20: only its clock and its dice move after that.
import * as farm from '../healthy/index.mjs';

export const { TUNING, createInitialState } = farm;

export function step(prev, actions) {
  if (prev.tick >= 20 && prev.seed % 2 === 0) return { ...prev, tick: prev.tick + 1, rngState: (prev.rngState + 1) >>> 0 };
  return farm.step(prev, actions);
}
