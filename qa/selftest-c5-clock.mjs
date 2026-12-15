// qa/selftest-c5-clock.mjs — checks harness/game-clock.mjs: game-time waits, lockstep traces, dev speed, hints.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

export async function selftestC5Clock({ dir, report, tmpRoot }) {
  const modPath = path.join(dir, 'harness', 'game-clock.mjs');
  const { createClock, clockHints, waitPattern } = await import(pathToFileURL(modPath).href);
  const src = fs.readFileSync(modPath, 'utf8');

  async function check(name, body) {
    try {
      await body();
      report(`C5 clock: ${name}`, true);
    } catch (err) {
      report(`C5 clock: ${name}`, false, err && err.stack ? err.stack : String(err));
    }
  }

  // Same scripted fixture for any seed: callbacks at several times, nested scheduling, random draws, waitUntil.
  async function fixture(seed) {
    const clock = createClock({ tickHz: 60, seed });
    await clock.run(async (c) => {
      let flag = false;
      c.after(0.5, () => c.mark(`early ${c.randomInt(1000)}`));
      c.after(1, () => {
        c.mark(`one ${c.random().toFixed(6)}`);
        c.after(0.25, () => c.mark(`nested ${c.randomInt(50)}`));
      });
      c.after(2, () => {
        flag = true;
        c.mark('flag set');
      });
      const hit = await c.waitUntil(() => flag, { timeoutGameSeconds: 5 });
      c.mark(`hit ${hit.ok}`);
      const miss = await c.waitUntil(() => false, { timeoutGameSeconds: 1 });
      c.mark(`miss ${miss.timedOut}`);
      await c.waitGame(2);
      c.mark(`end ${c.random().toFixed(6)}`);
    });
    return clock;
  }

  await check('waitGame(300) in game time, under 2 s of real time, module reads no clock', async () => {
    const clock = createClock();
    const t0 = process.hrtime.bigint();
    await clock.run(async (c) => {
      await c.waitGame(300);
    });
    const ms = Number(process.hrtime.bigint() - t0) / 1e6;
    assert.ok(clock.gameSeconds >= 300, `gameSeconds ${clock.gameSeconds} < 300`);
    assert.ok(ms < 2000, `took ${ms.toFixed(1)} ms of real time`);
    for (const word of ['setTimeout', 'setInterval', 'Date.now', 'performance.now', 'Atomics.wait']) {
      assert.ok(!src.includes(word), `module source contains ${word}`);
    }
  });

  await check('same seed gives identical trace() and traceHash(); another seed differs', async () => {
    const a = await fixture(7);
    const b = await fixture(7);
    const d = await fixture(8);
    assert.deepEqual(a.trace(), b.trace());
    assert.equal(a.traceHash(), b.traceHash());
    assert.notEqual(a.traceHash(), d.traceHash());
    const events = a.trace().map((r) => r.event);
    assert.ok(events.includes('until:ok') && events.includes('until:timeout'), events.join(', '));
    assert.ok(events.some((e) => e.startsWith('wait:')), events.join(', '));
  });

  await check('callbacks run in due order, then scheduling order; a cancelled one never runs', async () => {
    const clock = createClock();
    const log = [];
    clock.after(2, () => log.push('A'));
    clock.after(1, () => log.push('B'));
    clock.after(1, () => log.push('C'));
    clock.after(0, () => log.push('D'));
    const dead = clock.after(1.5, () => log.push('X'));
    assert.equal(clock.cancel(dead), true);
    clock.advance(3);
    assert.deepEqual(log, ['D', 'B', 'C', 'A']);
    assert.equal(clock.cancel(dead), false);
  });

  await check('advance(1) at 60 Hz is 60 ticks and exactly 1 game second; advance(0) and (-1) do nothing', async () => {
    const clock = createClock({ tickHz: 60 });
    clock.advance(1);
    assert.equal(clock.tick, 60);
    assert.equal(clock.gameSeconds, 1);
    clock.advance(0);
    clock.advance(-1);
    assert.equal(clock.tick, 60);
  });

  await check('waitUntil resolves ok when the predicate turns true, and times out in game time', async () => {
    const clock = createClock();
    let flag = false;
    clock.after(2, () => {
      flag = true;
    });
    let r1;
    let r2;
    await clock.run(async (c) => {
      r1 = await c.waitUntil(() => flag, { timeoutGameSeconds: 10 });
      r2 = await c.waitUntil(() => false, { timeoutGameSeconds: 3 });
    });
    assert.deepEqual(r1, { ok: true, gameSeconds: 2 });
    assert.deepEqual(r2, { ok: false, timedOut: true });
    assert.equal(clock.gameSeconds, 5);
  });

  await check('run rejects when the body waits past maxTicks', async () => {
    let msg = '';
    try {
      await createClock().run(
        async (c) => {
          await c.waitGame(100);
        },
        { maxTicks: 600 },
      );
    } catch (err) {
      msg = err.message;
    }
    assert.match(msg, /longer than 600 ticks/);
  });

  await check('dev speed: realSecondsFor(60) at speed 4 is 15; a game minute is 3600 ticks at any speed', async () => {
    const fast = createClock({ speed: 4 });
    const slow = createClock({ speed: 0.5 });
    assert.equal(fast.realSecondsFor(60), 15);
    assert.equal(slow.realSecondsFor(60), 120);
    fast.advance(60);
    slow.advance(60);
    assert.equal(fast.tick, 3600);
    assert.equal(slow.tick, 3600);
  });

  await check('bad tickHz (0, 1.5, 2000) and bad speed (0, -1) throw RangeError', async () => {
    for (const bad of [0, 1.5, 2000]) {
      assert.throws(() => createClock({ tickHz: bad }), RangeError);
    }
    assert.throws(() => createClock({ tickHz: 1.5 }), (e) => e instanceof RangeError && e.message.includes('1.5'));
    for (const bad of [0, -1]) {
      assert.throws(() => createClock({ speed: bad }), RangeError);
    }
  });

  await check('clockHints gives the lockstep key of the run hints: tick, speed and seed', async () => {
    assert.deepEqual(clockHints(), { lockstep: { tickHz: 60, speed: 1, seed: 1 } });
    assert.deepEqual(clockHints({ tickHz: 30, speed: 2, seed: 'abc' }), { lockstep: { tickHz: 30, speed: 2, seed: 'abc' } });
    assert.throws(() => clockHints({ tickHz: 0 }), RangeError);
  });

  await check('waitPattern gives text for seconds, until and frames, and empty text otherwise', async () => {
    for (const kind of ['seconds', 'until', 'frames']) {
      assert.equal(typeof waitPattern(kind), 'string');
      assert.ok(waitPattern(kind).length > 0, kind);
    }
    assert.ok(waitPattern('seconds').includes('game seconds'));
    assert.equal(waitPattern('sleep'), '');
    assert.equal(waitPattern('toString'), '');
  });

  await check('random() is in [0,1); the first 5 draws for seed 1 match another seed-1 clock', async () => {
    const x = createClock({ seed: 1 });
    const y = createClock({ seed: 1 });
    const xs = [];
    const ys = [];
    for (let i = 0; i < 5; i += 1) {
      xs.push(x.random());
      ys.push(y.random());
    }
    assert.deepEqual(xs, ys);
    const z = createClock({ seed: 1 });
    for (let i = 0; i < 1000; i += 1) {
      const v = z.random();
      assert.ok(v >= 0 && v < 1, `draw ${v} out of range`);
      const k = z.randomInt(10);
      assert.ok(Number.isInteger(k) && k >= 0 && k < 10, `randomInt ${k} out of range`);
    }
  });

  return { tmpRoot };
}
