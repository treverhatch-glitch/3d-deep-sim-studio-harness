/**
 * qa/selftest-330f.mjs — 3.30 (f): the daily full land run never jumps a waiting queue. With a lane waiting it does not
 * start, however overdue; on an empty queue it starts once nothing was handed in for 30 minutes (or inside the quiet window
 * engines.<x>.fullLandWhen names, in the studio's zone); a hand-in while it runs waits behind it and `train status` says when
 * it should end. The clock is injected (now), nothing waits. The train's page and the lane-only run are 291a's and 286b's.
 */
import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { guardCap3000Of } from './kit.mjs';

export async function selftest330F({ dir, report, tmpRoot }) {
  const guard = guardCap3000Of(report);
  const R = path.join(tmpRoot, `s330f-${process.pid}`);
  fs.mkdirSync(path.join(R, '.studio', 'engine'), { recursive: true });
  const T = await import(pathToFileURL(path.join(dir, 'harness', 'unity-train.mjs')).href);
  const { selfIdentity } = await import(pathToFileURL(path.join(dir, 'harness', 'proc-identity.mjs')).href);
  const now = Date.parse('2026-12-01T20:00:00Z');
  const hAgo = (h) => new Date(now - h * 3600000).toISOString();
  const rec = (o) => fs.writeFileSync(path.join(R, '.studio', 'engine', 'unity-full-land.json'), JSON.stringify(o));
  const env = { STUDIO_TZ: 'Asia/Bangkok' };
  const go = (cfg, lanes = 0) => T.fullLandNow(R, 'unity', cfg, { lanes, env, now });

  rec({ at: hAgo(60), id: 'old' });
  const f1 = go({}, 3);
  await guard('3.30 (f1) the full run is overdue (60 h, past 2 x 24) with 3 lanes waiting: it does not start (fails before this change: it ran at the end of the train)', () => [
    f1.due.overdue === true && f1.run === false, JSON.stringify(f1)]);

  rec({ at: hAgo(30), id: 'old', handedAt: hAgo(0.2) });
  const busy = go({});
  rec({ at: hAgo(30), id: 'old', handedAt: hAgo(0.7) });
  const quiet = go({});
  await guard('3.30 (f2) empty queue, due: no start 12 min after a hand-in, a start 42 min after it (default "idle", 30 min)', () => [
    busy.run === false && /handed in/.test(busy.why) && quiet.run === true && quiet.parts.length === 1, JSON.stringify({ busy, quiet })]);

  // 20:00 UTC is 03:00 in Bangkok, 10:00 UTC is 17:00.
  rec({ at: '2026-11-25T00:00:00Z', id: 'old', minutes: 90, handedAt: '2026-12-01T19:55:00Z' });
  const at = (iso, cfg, lanes = 0) => T.fullLandNow(R, 'unity', cfg, { lanes, env, now: Date.parse(iso) });
  const win = { fullLandWhen: '01:00-05:00' };
  const wrap = { fullLandWhen: '22:00-06:00' };
  const inWin = at('2026-12-01T20:00:00Z', win, 3);
  await guard('3.30 (f3a) quiet window 01:00-05:00 in Asia/Bangkok, 03:00 local, due, 3 lanes waiting, the usual 90 min fit before 05:00: it starts; a window across midnight (22:00-06:00) too (fails before this change: a window needed an empty queue)', () => [
    inWin.run === true && at('2026-12-01T20:00:00Z', wrap, 3).run === true, JSON.stringify(inWin)]);
  rec({ at: '2026-11-25T00:00:00Z', id: 'old', minutes: 228 });
  const nofit = at('2026-12-01T20:00:00Z', win, 3);
  const out3 = at('2026-12-01T10:00:00Z', win, 3);
  const outIdle = at('2026-12-01T10:00:00Z', win, 0);
  await guard('3.30 (f3b) the usual 228 min do not fit before 05:00 (03:00 local): no start and it says why; outside the window (17:00 local) with 3 lanes: no start; outside it with an empty queue and nothing handed in: the idle rule starts it', () => [
    nofit.run === false && nofit.noFit === true && /the usual 228 min do not fit before 05:00/.test(nofit.why) && out3.run === false && outIdle.run === true, JSON.stringify({ nofit, out3, outIdle })]);

  // A train is running its full run; a lane is handed in: it is queued, and the status line says when the run ends.
  fs.mkdirSync(path.join(R, '.studio', 'locks'), { recursive: true });
  fs.mkdirSync(path.join(R, '.studio', 'train'), { recursive: true });
  const t0 = Date.now() - 5 * 60000;
  fs.writeFileSync(path.join(R, '.studio', 'locks', 'unity-train.lock'), JSON.stringify({ id: 'T1', pid: process.pid, identity: selfIdentity(), at: t0, by: 'x', lanes: [], now: 'the daily full run', stage: { name: 'land', at: t0 }, full: { why: 'due', minutes: 228 } }));
  fs.writeFileSync(path.join(R, '.studio', 'train', 'unity-queue.json'), JSON.stringify([{ task: 'T-1', agent: 'a', branch: 'feat/a', head: 'abcdef0123456789', at: new Date().toISOString() }]));
  const text = T.unityStatusText(R, { engine: 'unity', held: new Map() });
  const endAt = new Date(t0 + 228 * 60000).toISOString().slice(11, 16);
  await guard('3.30 (f4) a lane handed in during a full run: queued, the run keeps going, and train status says "1 lane(s) wait behind it" and when it should end (fails before this change: no word on the end)', () => [
    /T-1/.test(text) && text.includes(`1 lane(s) wait behind it, and it is expected to end about ${endAt} UTC`), text.slice(0, 1500)]);
  fs.rmSync(R, { recursive: true, force: true });
}
