/**
 * qa/selftest-c3-hang.mjs: the train's own watcher catches a hung land run (harness/land-hang.mjs, wired into
 * harness/land-watch.mjs), and a hung run or a failed graphics device is the machine's, never a lane's (hangStep, engine-proof.mjs infraAbort).
 * Pure checks on both modules, plus one look on a real temp log file. Limits are minutes passed as numbers; nothing waits.
 */
import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

const MIN = 60000;

export async function selftestC3Hang({ dir, report, tmpRoot }) {
  const hang = await import(pathToFileURL(path.join(dir, 'harness', 'land-hang.mjs')).href);
  const proof = await import(pathToFileURL(path.join(dir, 'harness', 'engine-proof.mjs')).href);
  const lw = await import(pathToFileURL(path.join(dir, 'harness', 'land-watch.mjs')).href);
  const J = (x) => JSON.stringify(x);
  const t0 = 1_000_000_000_000;
  const limits = (over = {}) => ({ pattern: null, stallMin: 10, quietMin: 15, ...over });

  // 1. no new bytes for stallMin: stalled at 10 min, not at 9
  {
    const s = hang.hangStart(t0);
    const at10 = hang.hangLook(s, { now: t0 + 10 * MIN, added: 0, text: '' }, limits()).hit;
    const at9 = hang.hangLook(s, { now: t0 + 9 * MIN, added: 0, text: '' }, limits()).hit;
    report('C3 hang 1: a log with no new bytes for stallMin minutes is stalled at that minute, not one minute earlier',
      at10?.rule === 'stalled' && at9 === null, J({ at10, at9 }));
  }

  // 2. growing log, no matching line: no-progress at quietMin; a matching line resets it
  {
    const h = limits({ pattern: /PROGRESS/ });
    let s = hang.hangStart(t0);
    let r = null;
    for (let m = 1; m <= 14; m++) ({ state: s, hit: r } = hang.hangLook(s, { now: t0 + m * MIN, added: 10, text: 'noise' }, h));
    const before15 = r;
    ({ state: s, hit: r } = hang.hangLook(s, { now: t0 + 15 * MIN, added: 10, text: 'noise' }, h));
    const at15 = r;
    ({ state: s, hit: r } = hang.hangLook(s, { now: t0 + 16 * MIN, added: 10, text: 'PROGRESS 3/9' }, h));
    const reset16 = r;
    ({ state: s, hit: r } = hang.hangLook(s, { now: t0 + 31 * MIN, added: 10, text: 'noise' }, h));
    const at30 = r;
    report('C3 hang 2: a growing log whose new lines never match the pattern is no-progress at quietMin; a matching line resets it',
      before15 === null && at15?.rule === 'no-progress' && reset16 === null && at30?.rule === 'no-progress', J({ before15, at15, reset16, at30 }));
  }

  // 3. no pattern: a growing log is never no-progress; a silent one is stalled
  {
    let s = hang.hangStart(t0);
    let growingHit = null;
    for (let m = 1; m <= 60; m++) {
      const r = hang.hangLook(s, { now: t0 + m * MIN, added: 5, text: 'anything' }, limits());
      s = r.state; if (r.hit) growingHit = r.hit;
    }
    const silent = hang.hangLook(hang.hangStart(t0), { now: t0 + 10 * MIN, added: 0, text: '' }, limits()).hit;
    report('C3 hang 3: with no pattern a growing log never hits no-progress, and a silent one hits stalled',
      growingHit === null && silent?.rule === 'stalled', J({ growingHit, silent }));
  }

  // 4. scale 4 turns 12 min into 3 min; never under 1 min
  {
    const h12 = limits({ stallMin: 12 });
    const at3 = hang.hangLook(hang.hangStart(t0), { now: t0 + 3 * MIN, added: 0, text: '' }, { ...h12, scale: 4 }).hit;
    const at2 = hang.hangLook(hang.hangStart(t0), { now: t0 + 2 * MIN, added: 0, text: '' }, { ...h12, scale: 4 }).hit;
    const fast = hang.hangLook(hang.hangStart(t0), { now: t0 + 1 * MIN, added: 0, text: '' }, { ...h12, scale: 100 }).hit;
    const justUnder = hang.hangLook(hang.hangStart(t0), { now: t0 + 0.9 * MIN, added: 0, text: '' }, { ...h12, scale: 100 }).hit;
    report('C3 hang 4: scale 4 turns a 12-minute stall limit into 3 minutes, and never below 1 minute',
      at3?.rule === 'stalled' && at2 === null && fast?.rule === 'stalled' && justUnder === null, J({ at3, at2, fast, justUnder }));
  }

  // 5. hangOf defaults; an invalid regex source gives no pattern and does not throw
  {
    const d = hang.hangOf({});
    const bad = (() => { try { return hang.hangOf({ progress: { pattern: '([' } }); } catch (e) { return { threw: String(e) }; } })();
    const noObj = (() => { try { return hang.hangOf(undefined); } catch (e) { return { threw: String(e) }; } })();
    report('C3 hang 5: hangOf defaults are stallMin 10 and quietMin 15 with no pattern; an invalid pattern gives null without throwing',
      d.stallMin === 10 && d.quietMin === 15 && d.pattern === null && bad.pattern === null && !bad.threw && noObj.pattern === null && noObj.stallMin === 10,
      J({ d, bad, noObj }));
  }

  // 6. the graphics device failing is infrastructure (engine-proof.mjs infraAbort); a failing test in the results never is
  {
    const gpu = proof.infraAbort({ log: 'x\nFailed to evict enough memory for allocation\n', status: 1, results: null });
    const lost = proof.infraAbort({ log: 'd3d12: DXGI_ERROR_DEVICE_REMOVED\n', status: 1, results: null });
    const crash = proof.infraAbort({ log: 'Crash!!!\nSymInit: Symbol-SearchPath\n', status: 1, results: null });
    const crashWithResults = proof.infraAbort({ log: 'Crash!!!\n', status: 1, results: { failed: 0, total: 4 } });
    const work = proof.infraAbort({ log: 'Failed to evict enough memory for allocation\n', status: 1, results: { failed: 2 } });
    const plain = proof.infraAbort({ log: 'FAILED Game.Tests.Economy.Refund: expected 3 got 4\n', status: 1, results: { failed: 1 } });
    report('C3 infra 6: a graphics device out of memory or removed is infrastructure (kind gpu); with a failing test in the results it is the work\'s, never infrastructure',
      gpu?.kind === 'gpu' && lost?.kind === 'gpu' && work === null && plain === null && crash?.kind === 'crash' && crashWithResults?.kind !== 'crash', J({ gpu, lost, work, plain, crash, crashWithResults }));
  }

  // 7. hangStep: a hung run is started once more, a second hang stops; any other failure is not its business
  {
    const first = hang.hangStep({ kind: 'hung', retried: false });
    const second = hang.hangStep({ kind: 'hung', retried: true });
    const other = hang.hangStep({ kind: 'out-of-memory', retried: false });
    const none = hang.hangStep({ kind: null });
    report('C3 infra 7: hangStep starts a hung run once more, stops at a second hang, and leaves every other failure alone; isHang names only the two hang rules',
      first.step === 'retry' && second.step === 'stop' && second.label === 'infrastructure' && hang.hangStep({ kind: 'gpu' }).step === 'retry' && hang.hangStep({ kind: 'crash', retried: true }).label === 'infrastructure' && other.step === 'none' && none.step === 'none' && hang.isHang({ rule: 'stalled' }) && hang.isHang({ rule: 'no-progress' }) && !hang.isHang({ rule: 'test' }) && !hang.isHang(null),
      J({ first, second, other, none }));
  }

  // 7b. a watch with no progress key has no hang rule (an engine that did not ask is not cut at a default)
  {
    const base7 = path.join(tmpRoot, 'c3-hang-none');
    fs.mkdirSync(base7, { recursive: true });
    const w0 = lw.watchOf({ log: 'land.log' }, base7, '');
    const w1 = lw.watchOf({ log: 'land.log', test: '^Running (\\S+)', testMaxMin: 5 }, base7, '');
    report('C3 hang 7b: play.watch without progress gives no hang rule (no watch at all when nothing else is set)', w0 === null && w1 && !w1.hang, J({ w0, w1 }));
  }

  // 8. the watcher itself: a real temp log, one look with new lines, then a silent look past stallMin: stalled
  {
    const base = path.join(tmpRoot, 'c3-hang-look');
    fs.mkdirSync(base, { recursive: true });
    const log = path.join(base, 'land.log');
    const w = lw.watchOf({ log: 'land.log', progress: { stallMin: 10 } }, base, '');
    const t = Date.now();
    const look = lw.startLook(w, t - 2000);
    fs.writeFileSync(log, 'Running Game.Tests.A\nstep 1\n');
    const h1 = look.look(t);
    const h2 = look.look(t + 11 * MIN);
    report('C3 hang 8: a real log that stops growing is stalled at a look past stallMin (rule stalled; the look with new lines is not a hit)',
      h1 === null && h2?.rule === 'stalled' && typeof h2.why === 'string' && h2.why.length > 0, J({ h1, h2 }));
  }
}
