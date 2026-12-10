/**
 * harness/list-retry.mjs — 3.70 (g): the test runner's list call that crashed (exit non-zero, and no error of the
 * runner's own: empty output, or a crash dump ending in the "Node.js v<digits>" line) is run once more after a second.
 * The second result stands. A runner's own error (a config error) and a timeout are never retried.
 */
const NODE_LINE = /(?:^|\n)\s*Node\.js v\d+[^\n]*\s*$/;

/** A spawnSync result of a list call that failed the way a crash does. */
export function crashed(r) {
  if (!r || r.error || r.status === 0) return false;
  const text = `${r.stdout || ''}\n${r.stderr || ''}`.trim();
  return text === '' || NODE_LINE.test(text);
}

const pause = (ms) => Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);

/** Runs `run()` (a spawnSync); a crash runs it once more after waitMs. The result carries `tries` (1 or 2). */
export function spawnTwice(run, { waitMs = 1000 } = {}) {
  const first = run();
  if (!crashed(first)) return Object.assign(first, { tries: 1 });
  pause(waitMs);
  return Object.assign(run(), { tries: 2 });
}
