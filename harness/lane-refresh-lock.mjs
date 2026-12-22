/**
 * harness/lane-refresh-lock.mjs — one refresh of a lane at a time, without losing a finished merge.
 * A refresh (merge, re-stamp, targeted tests) can run long, so its lock may only be broken after LIVE_MAX_MS. If the
 * lock is lost anyway, the refresh's result still stands (the merge happened): it is returned, with a warning event.
 */
import path from 'node:path';
import { emitEvent } from './event.mjs';
import { withFileLock } from './fsafe.mjs';

const LIVE_MAX_MS = 2 * 60 * 60 * 1000;

/**
 * Run `run()` (async, gives the refresh result) under the lane's lock. A refresh already running gives refuse(why);
 * a lock lost after the result was made gives the result and writes a lanes.refresh.lock_lost warning.
 */
export async function lockedRefresh(root, key, opts, run) {
  const { refuse, task = null, by = null, emit = emitEvent, liveMaxMs = LIVE_MAX_MS } = opts;
  let res = null;
  try {
    return await withFileLock(`lane-refresh-${key}`, async () => { res = await run(); return res; },
      { dir: path.join(root, '.studio', 'locks'), liveMaxMs, what: `the refresh of ${key}` });
  } catch (err) {
    if (err.code === 'ELOCKBUSY' && !res) return refuse(err.message);
    if (err.code !== 'ELOCKLOST' || !res) throw err;
    const msg = `the refresh lock of ${key} was taken over while it ran; its result stands: ${err.message}`.slice(0, 300);
    const agent = String(by || 'conductor').slice(0, 60);
    try { emit({ type: 'lanes.refresh.lock_lost', agent, task, to: 'producer', status: 'warn', msg }); }
    catch (e) { console.error(`[lanes] ${msg} (event not written: ${e.message})`); }
    return res;
  }
}
