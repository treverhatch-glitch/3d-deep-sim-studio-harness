/**
 * qa/units/joined-scenes.mjs — the scenes and the studio settings of unit 360e: small stand-in games (qa/fixtures/playthrough-bridge.mjs),
 * each with one thing wrong, so a check has something to find.
 */
import path from 'node:path';

const B = (rect, extra = {}) => ({ rect, image: 'ok', ...extra });
const CAPS = ['ping', 'ui', 'shot', 'dump', 'press', 'click', 'wait', 'save', 'load', 'speed', 'burst', 'resize', 'quit'];
const cart = (extra = {}) => ({ id: 'cart', kind: 'cart', state: 'idle', pos: [2, 1, 0], ...extra });
const BASE = {
  caps: CAPS,
  counters: { money: 100, buildings: 0 },
  buttons: [{ name: 'go', ...B([4, 30, 16, 10]), on: { counters: { buildings: 1 } } }],
  entities: [cart()],
};
const popup = (name) => ({
  ...BASE,
  caps: [...CAPS, 'act', 'state'],
  buttons: [...BASE.buttons, { name: 'ok', ...B([40, 40, 10, 6]) }],
  popup: { afterAction: 1, name, button: 'ok' },
});
const miles = (name, counter, button = {}) => ({
  ...BASE,
  counters: { money: 100, [counter]: 0 },
  entities: [],
  buttons: [{ name: 'go', ...B([4, 30, 16, 10], button), on: { counters: { [counter]: 1 } } }],
  milestones: { [name]: { counter, atLeast: 1 } },
});

export const SCENES = {
  calm: BASE,
  fast: { ...BASE, entities: [cart({ state: 'moving', vel: [30, 0, 0] })] },
  low: { ...BASE, entities: [cart({ pos: [5, -3, 0] })] },
  outside: { ...BASE, entities: [cart({ pos: [100, 1, 0] })] },
  stuck: { ...BASE, entities: [cart({ state: 'moving', stuck: true, vel: [1, 0, 0] })] },
  overlap: { ...BASE, entities: [cart({ id: 'a' }), cart({ id: 'b', pos: [9, 1, 0] })], overlaps: [['a', 'b']] },
  slow: { ...BASE, fps: 5 },
  stall: { ...BASE, stall: true },
  nan: { ...BASE, entities: [cart({ pos: [1, null, 0] })] },
  bottom: {
    ...BASE,
    buttons: [
      { name: 'low', ...B([4, 60, 16, 12]), on: { counters: { buildings: 1 } } },
      { name: 'top', ...B([4, 0, 16, 10]) },
      { name: 'cutoff', ...B([100, 66, 16, 10]) },
    ],
  },
  wide: { ...BASE, buttons: [...BASE.buttons, { name: 'edge', ...B([2000, 4, 40, 10]) }] },
  nosweep: { ...BASE, caps: CAPS.filter((c) => c !== 'resize') },
  popup: popup('Welcome'),
  odd: popup('Odd'),
  alpha: miles('alpha', 'a'),
  beta: miles('beta', 'b', { image: 'missing' }),
  gamma: miles('gamma', 'g'),
  refused: { ...BASE, saveRefused: true },
};

export const CONFIG = (T) => ({
  box: '.studio/pt-box',
  project: '.',
  seed: 3,
  startModes: Object.keys(SCENES),
  launch: `node qa/fixtures/playthrough-bridge.mjs --box {box} --seed {seed} --start {start} --save {save} --scene ${JSON.stringify(path.join(T, 'scenes')).slice(1, -1)}/{start}.json`,
  milestones: [],
  world: { floor: 0, min: [-1, -1, -5], max: [60, 40, 5] },
  speedCap: 20,
  stuckTicks: 50,
  fpsFloor: 20,
  pausedMaxSteps: 2,
  saveEvery: 0,
  answerWaitSec: 20,
  pingWaitSec: 40,
  autoDismiss: [{ when: 'Welcome*', press: 'ok' }],
});
