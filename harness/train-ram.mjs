/**
 * harness/train-ram.mjs — 3.5.1 (f1): whether a running engine train holds its land's RAM right now.
 * A live train (its lock's process, checked by its recorded start: proc-identity.mjs liveAs) holds it in the stages
 * that run an editor or are about to (RAM_STAGES), and while its lock names no stage yet. Boarding and the rules
 * check hold none: each rules part claims its own measured RAM. One answer for both callers: the session cap's
 * train reserve (heavy-budget.mjs engineTrainReserve) and the Line Producer's land hold (engine-ram.mjs).
 */
import path from 'node:path';
import { readJson } from './fsafe.mjs';
import { num } from './helpers.mjs';
import { liveAs } from './proc-identity.mjs';

/** The train stages (unity-train.mjs update({ stage })) in which the land's RAM is held. */
export const RAM_STAGES = ['compile', 'land', 'full rules run', 'deciding', 'overseer window', 'waiting'];
export const trainLockFile = (root, engine) => path.join(root, '.studio', 'locks', `${engine}-train.lock`);

/** A train lock's record: { live, stage, holds }. A lock older than STUDIO_UNITY_TRAIN_STALE_MIN (1440) is not live. */
export function trainRam(h, { env = process.env, now = Date.now(), alive = liveAs } = {}) {
  const stage = h?.stage && typeof h.stage === 'object' ? h.stage.name || null : h?.stage || null;
  const fresh = !(now - Number(h?.at || 0) > num(env.STUDIO_UNITY_TRAIN_STALE_MIN, 1440) * 60000);
  const live = Boolean(h?.pid) && fresh && alive(Number(h.pid), h.identity);
  return { live, stage, holds: live && (!stage || RAM_STAGES.includes(String(stage).toLowerCase())) };
}

/** trainRam for `engine`'s lock under root/.studio/locks. */
export const engineTrainRam = (root, engine, opts = {}) => trainRam(readJson(trainLockFile(root, engine), null), opts);
