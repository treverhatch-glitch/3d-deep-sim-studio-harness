/**
 * harness/config-schemas/review.mjs — studio/game.json `review.maxParts`: how many requests one review of a task's diff
 * may take (harness/review-parts.mjs splits it by file, each request under the caller's size cap). A diff that needs more
 * is reviewed in part, and a review in part is no approval.
 */
export const MAX_PARTS_DEFAULT = 4;
const MOST = 12;
const good = (v) => Number.isInteger(v) && v >= 1 && v <= MOST;

export default {
  id: 'review',
  keys: ['review.maxParts'],
  starterDefaults: { review: { maxParts: MAX_PARTS_DEFAULT } },
  validate(cfg) {
    const v = cfg?.review?.maxParts;
    return v === undefined || good(v) ? []
      : [`review.maxParts ${String(JSON.stringify(v)).slice(0, 40)} is not a whole number from 1 to ${MOST}`];
  },
};
