/**
 * harness/game-clock.mjs — a game-time clock for tests: pure, deterministic, and it never waits in real time.
 *   createClock   a clock at tick 0: step and advance move game time; after schedules callbacks; waitGame and
 *                 waitUntil resolve from inside a step; run drives an async test body through the clock's ticks
 *   clockHints    the environment a runner outside the harness is given: lockstep, tick rate, dev speed, seed
 *   waitPattern   the documented replacement text for a real-time wait in a test (for migration notes)
 * A test waits in game time: `await clock.waitGame(5)` finishes in microseconds of real time, and two runs with
 * the same seed give the same trace(). Dev speed changes only realSecondsFor(); it never changes the ticks.
 * Used by qa/selftest-c5-clock.mjs. Engine- and game-agnostic: it knows no game, task id or path.
 */
import { createHash } from 'node:crypto';

// Microtask turns given to a test body's promise chain between two fixed ticks.
const SETTLE_TURNS = 8;

const PATTERNS = {
  seconds: 'wait in game time: advance the simulation clock by N game seconds (N * tickHz fixed ticks) '
    + 'instead of sleeping N real seconds',
  until: 'poll the condition once per fixed tick with a timeout in game seconds',
  frames: 'step exactly N fixed ticks',
};

// mulberry32: a small seeded generator; the same seed gives the same numbers on every machine.
function mulberry32(seed) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

// A number seed is used as it is; a string seed is hashed (FNV-1a) to a 32-bit number.
function seedNumber(seed) {
  if (typeof seed === 'number' && Number.isFinite(seed)) return seed >>> 0;
  const s = String(seed);
  let h = 0x811c9dc5;
  for (let i = 0; i < s.length; i += 1) h = Math.imul(h ^ s.charCodeAt(i), 0x01000193) >>> 0;
  return h >>> 0;
}

function checkTickHz(v) {
  if (!Number.isInteger(v) || v < 1 || v > 1000) {
    throw new RangeError(`tickHz must be a whole number from 1 to 1000, got ${String(v)}`);
  }
}

function checkSpeed(v) {
  if (typeof v !== 'number' || !(v >= 0.01 && v <= 1000)) {
    throw new RangeError(`speed must be a number from 0.01 to 1000, got ${String(v)}`);
  }
}

function checkSeconds(v, name) {
  if (typeof v !== 'number' || !Number.isFinite(v)) {
    throw new RangeError(`${name} needs a finite number of game seconds, got ${String(v)}`);
  }
}

// The clock's mutable state; the module-level helpers below move it, createClock only exposes it.
const newState = (tickHz) => ({
  tickHz,
  tick: 0,
  nextId: 1,
  waiters: [],
  byTick: new Map(), // dueTick -> entries, in scheduling order
  byId: new Map(), // id -> after() entry that has not run or been cancelled
  rows: [], // { tick, event }
});

// Ticks from now for a game-time delay: at least one tick, never zero.
const dueIn = (st, gameSeconds) => st.tick + Math.max(1, Math.round(gameSeconds * st.tickHz));

function schedule(st, dueTick, kind, label, fn) {
  const id = st.nextId;
  st.nextId += 1;
  const entry = { id, dueTick, kind, event: label(id), fn, cancelled: false };
  if (!st.byTick.has(dueTick)) st.byTick.set(dueTick, []);
  st.byTick.get(dueTick).push(entry);
  if (kind === 'cb') st.byId.set(id, entry);
  return id;
}

function settleWaiters(st) {
  if (st.waiters.length === 0) return;
  const list = st.waiters;
  st.waiters = [];
  for (const w of list) {
    if (w.predicate()) {
      st.rows.push({ tick: st.tick, event: 'until:ok' });
      w.resolve({ ok: true, gameSeconds: st.tick / st.tickHz });
    } else if (st.tick >= w.deadline) {
      st.rows.push({ tick: st.tick, event: 'until:timeout' });
      w.resolve({ ok: false, timedOut: true });
    } else {
      st.waiters.push(w);
    }
  }
}

// One fixed tick: move the tick on, run what is due on it, then check the waiters.
function stepOnce(st, api) {
  st.tick += 1;
  const list = st.byTick.get(st.tick);
  let ran = 0;
  if (list) {
    st.byTick.delete(st.tick);
    for (const entry of list) {
      if (entry.cancelled) continue;
      st.byId.delete(entry.id);
      st.rows.push({ tick: st.tick, event: entry.event });
      if (entry.kind === 'cb') ran += 1;
      entry.fn(api);
    }
  }
  settleWaiters(st);
  return ran;
}

function stepN(st, api, n) {
  let ran = 0;
  for (let i = 0; i < n; i += 1) ran += stepOnce(st, api);
  return ran;
}

// Drives a test body: its promise is awaited while the clock is stepped one tick at a time.
async function runBody(st, api, asyncFn, maxTicks) {
  let out = null;
  let p;
  try {
    p = Promise.resolve(asyncFn(api));
  } catch (err) {
    p = Promise.reject(err);
  }
  p.then((v) => { out = { ok: true, v }; }, (e) => { out = { ok: false, e }; });
  for (let ticks = 0; ; ticks += 1) {
    for (let k = 0; k < SETTLE_TURNS && out === null; k += 1) await Promise.resolve();
    if (out !== null) break;
    if (ticks >= maxTicks) {
      throw new Error(`clock.run: the body waited longer than ${maxTicks} ticks of game time`);
    }
    stepOnce(st, api);
  }
  if (!out.ok) throw out.e;
  return out.v;
}

// The predicate is checked after every tick. The timeout is in game seconds, counted from the call.
function waitUntilState(st, predicate, timeoutGameSeconds) {
  if (typeof predicate !== 'function') throw new TypeError('waitUntil needs a predicate function');
  checkSeconds(timeoutGameSeconds, 'waitUntil timeout');
  return new Promise((resolve) => {
    st.waiters.push({ predicate, deadline: dueIn(st, timeoutGameSeconds), resolve });
  });
}

// Only after() ids can be cancelled; a cancelled callback never runs. Returns false if it already ran.
function cancelAfter(st, id) {
  const entry = st.byId.get(id);
  if (!entry) return false;
  entry.cancelled = true;
  st.byId.delete(id);
  return true;
}

/**
 * createClock({ tickHz = 60, speed = 1, seed = 1 }) returns a clock.
 * Callbacks run in due tick, then scheduling order. A callback never runs before its due tick.
 * step() and advance() return the number of after() callbacks that ran (waits and waitUntil are not counted).
 */
export function createClock({ tickHz = 60, speed = 1, seed = 1 } = {}) {
  checkTickHz(tickHz);
  checkSpeed(speed);
  const rand = mulberry32(seedNumber(seed));
  const st = newState(tickHz);
  const api = {
    tickHz,
    speed,
    get tick() {
      return st.tick;
    },
    get gameSeconds() {
      return st.tick / tickHz;
    },
    step(n = 1) {
      if (!Number.isFinite(n)) throw new RangeError(`step needs a finite tick count, got ${String(n)}`);
      return stepN(st, api, Math.max(0, Math.floor(n)));
    },
    advance(gameSeconds) {
      checkSeconds(gameSeconds, 'advance');
      return gameSeconds > 0 ? stepN(st, api, Math.ceil(gameSeconds * tickHz)) : 0;
    },
    after(gameSeconds, fn) {
      checkSeconds(gameSeconds, 'after');
      if (typeof fn !== 'function') throw new TypeError('after needs a function');
      return schedule(st, dueIn(st, gameSeconds), 'cb', (id) => `cb:${id}`, fn);
    },
    cancel: (id) => cancelAfter(st, id),
    waitGame(gameSeconds) {
      checkSeconds(gameSeconds, 'waitGame');
      return new Promise((resolve) => {
        schedule(st, dueIn(st, gameSeconds), 'wait', () => `wait:${gameSeconds}`, () => resolve(st.tick / tickHz));
      });
    },
    waitUntil: (predicate, { timeoutGameSeconds = 60 } = {}) => waitUntilState(st, predicate, timeoutGameSeconds),
    run: (asyncFn, { maxTicks = 1e6 } = {}) => runBody(st, api, asyncFn, maxTicks),
    random: () => rand(),
    randomInt(n) {
      if (!Number.isInteger(n) || n < 1) throw new RangeError(`randomInt needs a whole number from 1 up, got ${n}`);
      return Math.floor(rand() * n);
    },
    // Real seconds a real-time runner at this dev speed would take. For reports only; it moves no tick.
    realSecondsFor(gameSeconds) {
      checkSeconds(gameSeconds, 'realSecondsFor');
      return gameSeconds / speed;
    },
    trace: () => st.rows.map((r) => ({ ...r })),
    mark(event) {
      st.rows.push({ tick: st.tick, event: String(event) });
    },
    traceHash: () => createHash('sha256').update(JSON.stringify(st.rows)).digest('hex'),
  };
  return api;
}

/** The environment a runner outside the harness is told: lockstep on, the tick rate, the dev speed and the seed. */
export function clockHints({ tickHz = 60, speed = 1, seed = 1 } = {}) {
  checkTickHz(tickHz);
  checkSpeed(speed);
  return { lockstep: { tickHz, speed, seed } };
}

/** Migration-note text for a real-time wait: 'seconds', 'until' or 'frames'. Any other kind gives ''. */
export function waitPattern(kind) {
  return Object.hasOwn(PATTERNS, kind) ? PATTERNS[kind] : '';
}
