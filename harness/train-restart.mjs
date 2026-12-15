/**
 * harness/train-restart.mjs — the lanes a restarted train takes. `train decide --hold <lane> --restart` ends the running
 * train and starts one new train; that train takes exactly the running batch minus the held lanes, in the same order,
 * so an older queued lane that was not in the batch cannot ride in its place. Lanes no longer queued are left out.
 */

/** The task ids to pin on the new train: running (in batch order) minus held, still queued. [] pins nothing. */
export function restartBatch({ running = [], held = [], queued = [] } = {}) {
  const out = new Set(held);
  const q = new Set(queued);
  return [...new Set(running)].filter((t) => !out.has(t) && q.has(t));
}
