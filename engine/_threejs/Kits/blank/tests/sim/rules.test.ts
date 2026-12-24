/** The rules of the new game. */
import assert from 'node:assert/strict';
import test from 'node:test';
import rules, { FIELD } from '../../src/sim/index.ts';
import tuning from '../../src/sim/tuning.json' with { type: 'json' };

test('the plain player finds every light', () => {
  const s = rules.create(1, tuning);
  while (!rules.outcome(s)) rules.step(s, rules.policy(s, tuning), tuning);
  assert.equal(rules.outcome(s), 'won');
  assert.equal(s.found, tuning.Lights);
});
test('doing nothing loses when the time is up', () => {
  const s = rules.create(1, tuning);
  while (!rules.outcome(s)) rules.step(s, rules.idle, tuning);
  assert.equal(rules.outcome(s), 'lost');
  assert.equal(s.tick, tuning.Time);
});
test('the field has an edge', () => {
  const s = rules.create(1, tuning);
  for (let i = 0; i < 500; i += 1) rules.step(s, { x: 100, z: 100 }, tuning);
  assert.ok(s.x <= FIELD && s.z <= FIELD);
});
