// A small farm for qa/verify-idea-08-balance.mjs: wheat is steady, berries swing with the seed, and either can win.
export const TUNING = Object.freeze({ wheat: 5, berries: 9, goal: 300, days: 90 });

export function createInitialState(seed = 1, tuning = TUNING) {
  return { seed, rngState: seed >>> 0, tick: 0, resources: { coins: 0 }, tuning: { ...TUNING, ...tuning }, won: false, lost: false };
}

/** Mulberry32: the state holds the dice. */
function roll(state) {
  state.rngState = (state.rngState + 0x6d2b79f5) >>> 0;
  let t = state.rngState;
  t = Math.imul(t ^ (t >>> 15), t | 1);
  t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
  return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
}

export function step(prev, actions) {
  const s = structuredClone(prev);
  const luck = roll(s);
  s.tick += 1;
  for (const a of actions || []) {
    if (a.type === 'wheat') s.resources.coins += s.tuning.wheat;
    if (a.type === 'berries') s.resources.coins += Math.round(luck * s.tuning.berries * 100) / 100;
  }
  if (s.resources.coins >= s.tuning.goal) s.won = true;
  else if (s.tick >= s.tuning.days) s.lost = true;
  return s;
}
