/** Seeded chance. The number is part of the state, so a saved game goes on exactly as it would have. */
export interface Chance {
  rng: number;
}

/** 0 to 1, without 1. */
export function next(s: Chance): number {
  s.rng = (s.rng + 0x6d2b79f5) | 0;
  let t = Math.imul(s.rng ^ (s.rng >>> 15), 1 | s.rng);
  t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
  return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
}
/** A whole number from `from` to `to`, both counted. */
export const between = (s: Chance, from: number, to: number): number => from + Math.floor(next(s) * (to - from + 1));
export const oneOf = <T>(s: Chance, list: readonly T[]): T => list[Math.floor(next(s) * list.length)] as T;
