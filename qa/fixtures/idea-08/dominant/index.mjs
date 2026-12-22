// The healthy farm, but berries pay three times over: whoever plays them wins, and wheat never does.
import * as farm from '../healthy/index.mjs';

export const { TUNING, createInitialState } = farm;

export function step(prev, actions) {
  const berries = (actions || []).some((a) => a.type === 'berries');
  return farm.step(prev, berries ? [...actions, ...actions, ...actions] : actions?.map((a) => ({ ...a, type: 'weeds' })));
}
