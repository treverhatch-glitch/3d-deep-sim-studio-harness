/**
 * harness/visual-golden.mjs — the golden frames of each graphics preset and the queue of blesses that wait.
 * Goldens: <visual.goldenDir, default .studio/visual/golden>/<preset>/<frame>. A bless copies each new frame beside its
 * golden and renames it over it (one rename per file, never a half-written frame); the golden it replaces is kept as
 * <frame>.prev (one generation back) and bless.json lists what the bless changed, so unbless() restores it.
 * The queue (.studio/visual/bless-queue.json) holds blesses that wait for their landings to verify, with copies of
 * their frames (.studio/visual/bless-queue/<lane>/<preset>/), since the capture folder of a run is pruned.
 */
import path from 'node:path';
import { readJson } from './fsafe.mjs';

export const GOLDEN_DIR_DEFAULT = path.join('.studio', 'visual', 'golden');
const QUEUE_FILE = path.join('.studio', 'visual', 'bless-queue.json');
const safe = (s) => String(s || 'x').replace(/[^\w.-]+/g, '-').slice(0, 80) || 'x';

/** The golden folder of a preset. goldenDir: visual.goldenDir (studio root relative) or the default. */
export const presetDir = (root, preset, goldenDir = '') => path.join(path.resolve(root, goldenDir || GOLDEN_DIR_DEFAULT), safe(preset));

// ---- the queue ----

export function readQueue(root) {
  const j = readJson(path.join(root, QUEUE_FILE), null);
  return { items: Array.isArray(j?.items) ? j.items.filter((x) => x && x.lane && x.preset) : [] };
}
