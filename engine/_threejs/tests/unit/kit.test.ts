/** The ready-made parts that need no browser: saves, settings, words, picture levels, the clock, sticks, chunks of a world, exact curves. */
import assert from 'node:assert/strict';
import test from 'node:test';
import { direction } from '../../src/kit/input.ts';
import { due } from '../../src/kit/loop.ts';
import { judge } from '../../src/kit/quality.ts';
import { createSaves, memoryStore } from '../../src/kit/save.ts';
import { clean, USUAL } from '../../src/kit/settings.ts';
import { around, createStream } from '../../src/kit/stream.ts';
import { createText } from '../../src/kit/text.ts';
import { atan2, cos, sin } from '../../src/sim/math.ts';
import { between, next } from '../../src/sim/rng.ts';

const saves = (store = memoryStore(), version = 1, migrate = {}) => createSaves<{ gold: number }>({ game: 'x', version, migrate, store });

test('a save reads back as it was written', () => {
  const s = saves();
  assert.ok(s.write('a', { gold: 5 }, 77));
  assert.deepEqual(s.read('a'), { state: { gold: 5 }, at: 77, from: 'main' });
  s.remove('a');
  assert.equal(s.read('a'), null);
});
test('a damaged save gives the one before it, and two damaged ones give none', () => {
  const store = memoryStore();
  const s = saves(store);
  s.write('a', { gold: 1 });
  s.write('a', { gold: 2 });
  store.set('x/save/a', (store.get('x/save/a') ?? '').replace('"gold":2', '"gold":9'));
  assert.deepEqual([s.read('a')?.state, s.read('a')?.from], [{ gold: 1 }, 'backup']);
  s.write('a', { gold: 3 });
  store.set('x/save/a', 'half');
  assert.deepEqual(s.read('a')?.state, { gold: 1 }, 'a damaged save took the place of the good one');
  store.set('x/save/a.bak', '');
  assert.equal(s.read('a'), null);
});
test('an old save is brought up to date step by step, and a newer one is not opened', () => {
  const store = memoryStore();
  saves(store).write('a', { gold: 1 });
  const step = { 1: (x: { gold: number }) => ({ gold: x.gold * 10 }), 2: (x: { gold: number }) => ({ gold: x.gold + 1 }) };
  assert.deepEqual(saves(store, 3, step).read('a')?.state, { gold: 11 });
  assert.equal(saves(store, 3, { 1: step[1] }).read('a'), null);
  saves(store, 3, step).write('b', { gold: 4 });
  assert.equal(saves(store).read('b'), null);
});
test('a full store says so and keeps what was there', () => {
  const store = memoryStore();
  const s = saves(store);
  s.write('a', { gold: 1 });
  const set = store.set;
  store.set = () => {
    throw new Error('QuotaExceededError');
  };
  assert.equal(s.write('a', { gold: 2 }), false);
  store.set = set;
  assert.deepEqual(s.read('a')?.state, { gold: 1 });
});
test('a save code goes to another device, and a wrong one is refused', () => {
  const s = saves();
  assert.deepEqual(s.fromCode(` ${s.toCode({ gold: 42 })}\n`), { gold: 42 });
  assert.equal(s.fromCode('not a code'), null);
  assert.equal(s.fromCode(s.toCode({ gold: 42 }).slice(0, -6)), null);
});
test('settings a browser kept are only used when they are valid', () => {
  assert.deepEqual(clean(null), USUAL);
  assert.deepEqual(clean({ volume: 9, quality: 'ultra', language: '<b>', calm: 'yes', textSize: 40 }), USUAL);
  assert.equal(clean({ volume: 0.2 }).volume, 0.2);
});
test('words come in the player\'s language, else the first one, else as the key', () => {
  const t = createText({ en: { hi: 'Hello {name}', bye: 'Bye' }, th: { hi: 'สวัสดี {name}' } }, 'th-TH');
  assert.equal(t.language, 'th');
  assert.equal(t.t('hi', { name: 'Fah' }), 'สวัสดี Fah');
  assert.equal(t.t('bye'), 'Bye');
  assert.equal(t.t('nothing'), 'nothing');
  assert.equal(createText({ en: {} }, 'fr').language, 'en');
});
test('the picture gets simpler while it is slow, one step at a time, and never by itself better', () => {
  let at = { scale: 1, level: 'high' as 'low' | 'medium' | 'high' };
  assert.equal(judge(at, 16), at);
  const seen: string[] = [];
  for (let i = 0; i < 20; i += 1) {
    at = judge(at, 40);
    seen.push(at.level);
  }
  assert.deepEqual([...new Set(seen)], ['high', 'medium', 'low']);
  assert.ok(at.scale >= 0.6);
});
test('the clock gives whole ticks, keeps the rest, and forgets a long pause', () => {
  const tick = 1000 / 30;
  assert.equal(due(0, 16, tick).ticks, 0);
  assert.equal(due(due(0, 16, tick).left, 18, tick).ticks, 1);
  assert.ok(due(0, 60000, tick).ticks <= 6);
  let left = 0;
  let ticks = 0;
  for (let i = 0; i < 600; i += 1) {
    const d = due(left, 1000 / 144, tick);
    left = d.left;
    ticks += d.ticks;
  }
  assert.ok(Math.abs(ticks - 125) <= 1, `${ticks} ticks in 4.17 s`);
});
test('a stick and keys give the same whole numbers, no longer than 100', () => {
  assert.deepEqual(direction(0.1, 0.05), { x: 0, z: 0 });
  assert.deepEqual(direction(1, 0), { x: 100, z: 0 });
  assert.deepEqual(direction(1, 1), { x: 71, z: 71 });
});
test('a large world keeps only what is near, and makes the nearest first', () => {
  const live = new Set<string>();
  let most = 0;
  const w = createStream<string>({
    size: 10, radius: () => 25, perFrame: 2,
    make: (x, z) => {
      live.add(`${x},${z}`);
      return `${x},${z}`;
    },
    drop: (c) => void live.delete(c),
  });
  w.update(0, 0);
  assert.equal(live.size, 2);
  for (let x = 0; x < 1000; x += 2) {
    for (let i = 0; i < 4; i += 1) w.update(x, 5);
    most = Math.max(most, live.size);
  }
  assert.ok(most < 60, `${most} chunks at once`);
  assert.ok(live.has('99,0') && !live.has('0,0'));
  assert.deepEqual(around(5, 5, 10, 12)[0], [0, 0]);
  w.clear();
  assert.equal(live.size, 0);
});
test('the exact curves are close to the real ones everywhere', () => {
  for (let a = -20; a < 20; a += 0.013) {
    assert.ok(Math.abs(sin(a) - Math.sin(a)) < 1e-7, `sin ${a}`);
    assert.ok(Math.abs(cos(a) - Math.cos(a)) < 1e-7, `cos ${a}`);
    assert.ok(Math.abs(atan2(Math.sin(a), Math.cos(a)) - Math.atan2(Math.sin(a), Math.cos(a))) < 2e-5, `atan2 ${a}`);
  }
});
test('seeded chance goes on from a saved number and stays in its range', () => {
  const a = { rng: 7 };
  const first = [next(a), next(a)];
  const b = { ...a };
  assert.equal(next(a), next(b));
  assert.notEqual(first[0], first[1]);
  const seen = new Set(Array.from({ length: 500 }, () => between(a, 1, 6)));
  assert.deepEqual([...seen].sort(), [1, 2, 3, 4, 5, 6]);
});
