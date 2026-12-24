/** The rules of the neighbourhood: what helping, the night and the building do. No browser. */
import assert from 'node:assert/strict';
import test from 'node:test';
import rules, { FLOORS, placeAt, priceOf, type State } from '../../src/sim/index.ts';
import { NEEDS, PLACES, SOLID } from '../../src/sim/map.ts';
import tuning from '../../src/sim/tuning.json' with { type: 'json' };

const fresh = (seed = 1) => rules.create(seed, tuning);
const at = (s: State, id: string) => Object.assign(s, { x: PLACES.find((p) => p.id === id)?.x, z: PLACES.find((p) => p.id === id)?.z });
const act = (s: State, ticks: number) => {
  for (let i = 0; i < ticks; i += 1) rules.step(s, { x: 0, z: 0, act: true }, tuning);
};

test('the same seed is the same game, another seed is not', () => {
  const run = (seed: number) => {
    const s = fresh(seed);
    for (let i = 0; i < 3000; i += 1) rules.step(s, rules.policy(s, tuning), tuning);
    return JSON.stringify(s);
  };
  assert.equal(run(4), run(4));
  assert.notEqual(run(4), run(5));
});

test('help takes its time, costs energy and lifts one need', () => {
  const s = at(fresh(), 'food');
  const before = structuredClone(s);
  act(s, tuning.HelpTicks - 1);
  assert.equal(s.needs.food, before.needs.food);
  act(s, 1);
  assert.equal(s.needs.food, before.needs.food + tuning.HelpUp);
  assert.equal(s.energy, before.energy - tuning.HelpEnergy);
  assert.equal(s.needs.care, before.needs.care);
});

test('help left half way is not kept', () => {
  const s = at(fresh(), 'food');
  act(s, tuning.HelpTicks - 1);
  rules.step(s, rules.idle, tuning);
  act(s, 1);
  assert.equal(s.helped, 0);
});

test('nobody helps without energy, and is told so once', () => {
  const s = at(fresh(), 'food');
  s.energy = 0;
  act(s, tuning.HelpTicks * 2);
  assert.equal(s.helped, 0);
  assert.equal(s.news.filter((n) => n.what === 'tired').length, 1);
});

test('the night brings gifts, takes from every need and gives energy back', () => {
  const s = at(fresh(), 'site');
  const before = structuredClone(s);
  act(s, tuning.HelpTicks);
  assert.equal(s.day, 2);
  assert.equal(s.energy, tuning.Energy);
  for (const n of NEEDS) assert.ok(s.needs[n] < before.needs[n], n);
  assert.ok(s.news.some((n) => n.what === 'gift' && n.n > 0));
});

test('a floor is built when the fund can pay for it, and only one a night', () => {
  const s = at(fresh(), 'site');
  s.fund = 100000;
  act(s, tuning.HelpTicks);
  assert.equal(s.floor, 1);
  assert.ok(s.fund > 100000 - priceOf(1, tuning));
});

test('the last floor wins, an empty need loses, and nothing moves after the end', () => {
  const won = at(fresh(), 'site');
  Object.assign(won, { fund: 100000, floor: FLOORS - 1 });
  act(won, tuning.HelpTicks);
  assert.equal(rules.outcome(won), 'won');
  const end = JSON.stringify(won);
  act(won, 50);
  assert.equal(JSON.stringify(won), end);
  const lost = at(fresh(), 'site');
  lost.needs.care = 3;
  act(lost, tuning.HelpTicks);
  assert.equal(rules.outcome(lost), 'lost');
});

test('nobody stands in a wall, wherever they push', () => {
  const s = fresh();
  for (let i = 0; i < 4000; i += 1) {
    const turn = Math.floor(i / 130) % 4;
    rules.step(s, { x: [100, 0, -100, 60][turn] ?? 0, z: [30, -100, 0, 100][turn] ?? 0, act: false }, tuning);
    assert.deepEqual(rules.check(s, tuning), []);
  }
});

test('every place can be reached: no wall stands on it', () => {
  for (const p of PLACES) {
    assert.equal(placeAt(p, 1)?.id, p.id);
    assert.ok(!SOLID.some(([x, z, w, d]) => Math.abs(p.x - x) < w / 2 + 35 && Math.abs(p.z - z) < d / 2 + 35), p.id);
  }
});
