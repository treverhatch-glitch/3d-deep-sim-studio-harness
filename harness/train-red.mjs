/**
 * harness/train-red.mjs — a target branch that is red by itself: no lane is blamed, nothing lands, and it is written down here until
 * the branch moves.
 */
import path from 'node:path';
import { readJson, writeJson } from './fsafe.mjs';
import { landerOf, tipOf } from './train-land.mjs';
import { TRAIN_DIR } from './train-queue.mjs';

const file = (root, track) => path.join(root, TRAIN_DIR, `${track}-red.json`);
/** r: { tip, why, at }. */
export const noteRed = (root, track, r) => writeJson(file(root, track), r);

/** Of these tracks, the targets that are red by themselves and have not moved since: [{ track, target, why, at }]. */
export const redTargets = (root, tracks) =>
  tracks.flatMap((track) => {
    const r = readJson(file(root, track), null);
    const l = r?.tip ? landerOf(root, track) : null;
    return l && !l.error && tipOf(l.repo, l.target) === r.tip ? [{ track, target: l.target, why: r.why, at: r.at }] : [];
  });

/** Why another train would only say the same again, or ''. A machine's fault gets another try, and work handed in since may mend it. */
export function sameRed(root, track, waiting) {
  const [r] = redTargets(root, [track]);
  if (!r || Date.now() - r.at > 30 * 60000 || waiting.some((e) => Date.parse(e.at) > r.at)) return '';
  return `${r.target} is red by itself (${r.why}); a train starts when it changes`;
}
