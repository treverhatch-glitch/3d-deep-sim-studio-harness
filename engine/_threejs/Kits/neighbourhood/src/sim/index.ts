/**
 * The rules of a neighbourhood that raises a building. You walk a street and help where it is needed: every kind of help costs energy and
 * time. At night gifts arrive (more when people think well of you), needs fall, and the building grows when there is enough for the next
 * floor. It is won when the building opens, and lost when one need reaches nothing or the last day is over. From The Blue Building.
 */
import { clamp } from './math.ts';
import { between, next, oneOf } from './rng.ts';
import type { Rules, Tuning } from './rules.ts';
import { EDGE, NEEDS, type Need, PLACES, SOLID } from './map.ts';

export type Weather = 'clear' | 'heat' | 'rain' | 'market';
export interface State {
  tick: number;
  rng: number;
  day: number;
  /** Ticks left of this day. */
  clock: number;
  x: number;
  z: number;
  energy: number;
  needs: Record<Need, number>;
  fund: number;
  /** What people think of you, in tenths. */
  name: number;
  floor: number;
  weather: Weather;
  /** What you are doing now: where, and for how many ticks. */
  work: { at: string; done: number };
  helped: number;
  gifts: { x: number; z: number }[];
  /** What happened, newest last: the picture reads the ones it has not seen. */
  news: { id: number; what: string; n: number }[];
  over: '' | 'won' | 'lost';
}
export interface Input {
  x: number;
  z: number;
  /** Help here: held down. */
  act: boolean;
}
export const FLOORS = 5;
const BODY = 35;
const NEWS_KEPT = 12;

const tell = (s: State, what: string, n = 0) => {
  s.news.push({ id: (s.news.at(-1)?.id ?? 0) + 1, what, n });
  if (s.news.length > NEWS_KEPT) s.news.shift();
};
const blocked = (x: number, z: number) =>
  Math.abs(x) > EDGE.x || Math.abs(z) > EDGE.z ||
  SOLID.some(([bx, bz, w, d]) => Math.abs(x - bx) < w / 2 + BODY && Math.abs(z - bz) < d / 2 + BODY);
/** The place in reach, or null. */
export const placeAt = (s: { x: number; z: number }, reach: number) =>
  PLACES.find((p) => (p.x - s.x) ** 2 + (p.z - s.z) ** 2 <= reach * reach) ?? null;
export const priceOf = (floor: number, t: Tuning): number => (t.FloorPrice ?? 0) * (floor + 1);

function morning(s: State, t: Tuning) {
  s.clock = t.DayTicks ?? 0;
  s.energy = t.Energy ?? 0;
  s.gifts = [];
  for (let i = 0; i < (t.Gifts ?? 0); i += 1) {
    const x = between(s, -44, 44) * 100;
    const z = between(s, -6, 6) * 100;
    if (!blocked(x, z)) s.gifts.push({ x, z });
  }
}

function night(s: State, t: Tuning) {
  const good = NEEDS.every((n) => s.needs[n] >= 35);
  const gift = Math.round((t.NightGift ?? 0) + ((t.NameGift ?? 0) + (good ? 6 : 0)) * (s.name / 10)) + (s.weather === 'market' ? 300 : 0);
  s.fund += gift;
  tell(s, 'gift', gift);
  for (const n of NEEDS) {
    const worse = (s.weather === 'heat' && n === 'care') || (s.weather === 'rain' && (n === 'home' || n === 'clean')) ? 8 : 0;
    s.needs[n] = clamp(s.needs[n] - (t.Fall ?? 0) - worse - between(s, 0, 4) + s.floor, 0, 100);
  }
  const price = priceOf(s.floor, t);
  if (s.fund >= price) {
    s.fund -= price;
    s.floor += 1;
    tell(s, 'floor', s.floor);
  }
  s.day += 1;
  if (s.floor >= FLOORS) s.over = 'won';
  else if (NEEDS.some((n) => s.needs[n] <= 0) || s.day > (t.LastDay ?? 0)) s.over = 'lost';
  s.weather = next(s) < 0.35 ? oneOf(s, ['heat', 'rain', 'market'] as const) : 'clear';
  morning(s, t);
  tell(s, 'day', s.day);
}

function help(s: State, need: Need, t: Tuning) {
  const before = s.needs[need];
  s.energy -= t.HelpEnergy ?? 0;
  s.needs[need] = clamp(before + (t.HelpUp ?? 0), 0, 100);
  // Help where it is worst is remembered longest.
  s.name += Math.round((t.HelpName ?? 0) * (1.5 - before / 100));
  s.helped += 1;
  tell(s, `help.${need}`, s.needs[need]);
}

function walk(s: State, input: Input, t: Tuning) {
  const speed = t.WalkSpeed ?? 0;
  const x = s.x + Math.round((clamp(input.x, -100, 100) * speed) / 100);
  const z = s.z + Math.round((clamp(input.z, -100, 100) * speed) / 100);
  if (!blocked(x, s.z)) s.x = x;
  if (!blocked(s.x, z)) s.z = z;
}

function work(s: State, input: Input, t: Tuning) {
  const at = input.act ? placeAt(s, t.Reach ?? 0) : null;
  const can = at && (at.id === 'site' || s.energy >= (t.HelpEnergy ?? 0));
  if (at && !can && s.work.at !== 'tired') tell(s, 'tired');
  if (!at || !can) {
    s.work = { at: at ? 'tired' : '', done: 0 };
    return;
  }
  if (s.work.at !== at.id) s.work = { at: at.id, done: 0 };
  s.work.done += 1;
  if (s.work.done < (t.HelpTicks ?? 0)) return;
  s.work = { at: '', done: 0 };
  if (at.id === 'site') night(s, t);
  else help(s, at.id, t);
}

export const rules: Rules<State, Input> = {
  ticksPerSecond: 30,
  scenarioTicks: 60000,
  idle: { x: 0, z: 0, act: false },
  create(seed, t) {
    const s: State = {
      tick: 0, rng: seed | 0, day: 1, clock: 0, x: 0, z: 200, energy: 0,
      needs: { food: 46, home: 58, care: 52, clean: 44, kids: 55 }, fund: t.StartFund ?? 0, name: 100, floor: 0, weather: 'clear',
      work: { at: '', done: 0 }, helped: 0, gifts: [], news: [], over: '',
    };
    morning(s, t);
    return s;
  },
  step(s, input, t) {
    if (s.over) return;
    s.tick += 1;
    walk(s, input, t);
    work(s, input, t);
    const near = s.gifts.findIndex((g) => (g.x - s.x) ** 2 + (g.z - s.z) ** 2 < 120 * 120);
    if (near >= 0) {
      s.gifts.splice(near, 1);
      s.fund += t.GiftWorth ?? 0;
      tell(s, 'found', t.GiftWorth ?? 0);
    }
    s.clock -= 1;
    if (s.clock <= 0) night(s, t);
  },
  outcome: (s) => s.over,
  check(s, t) {
    const out: string[] = [];
    if (blocked(s.x, s.z)) out.push(`the player stands in a wall at ${s.x}, ${s.z}`);
    for (const n of NEEDS) if (!(s.needs[n] >= 0 && s.needs[n] <= 100)) out.push(`${n} is ${s.needs[n]}`);
    if (s.fund < 0) out.push(`the fund is ${s.fund}`);
    if (s.energy < 0 || s.energy > (t.Energy ?? 0)) out.push(`the energy is ${s.energy}`);
    if (s.floor < 0 || s.floor > FLOORS) out.push(`floor ${s.floor}`);
    return out;
  },
  /** Helps where it is worst while there is energy, then sleeps. Walks to the middle of the street first: nothing stands there. */
  policy(s, t) {
    const tired = s.energy < (t.HelpEnergy ?? 0);
    const worst = NEEDS.reduce((a, b) => (s.needs[b] < s.needs[a] ? b : a));
    const to = PLACES.find((p) => p.id === (tired ? 'site' : worst)) as (typeof PLACES)[number];
    if (placeAt(s, (t.Reach ?? 0) - 60)?.id === to.id) return { x: 0, z: 0, act: true };
    const [dx, dz] = [to.x - s.x, to.z - s.z];
    if (Math.abs(dx) <= 40) return { x: 0, z: dz > 0 ? 100 : -100, act: false };
    if (Math.abs(s.z) > 300) return { x: 0, z: s.z > 0 ? -100 : 100, act: false };
    return { x: dx > 0 ? 100 : -100, z: 0, act: false };
  },
};
export default rules;
