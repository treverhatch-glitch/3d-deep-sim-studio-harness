/**
 * harness/models.mjs — the models the studio names, and which one a session gets. A person's flag or the task's own model comes
 * first, then STUDIO_<ROLE>_MODEL, then this: planning, review and engine rules on the strong model, the rest on the fast one.
 */
import path from 'node:path';
import { REPO_ROOT } from './event.mjs';
import { readJson } from './fsafe.mjs';
import { roleKey } from './helpers.mjs';

export const STRONG = 'claude-opus-5-6';
export const FAST = 'claude-sonnet-5-6';
export const SMALL = 'claude-haiku-5-5';
const STRONG_ROLES = ['producer', 'director', 'planner', 'overseer', 'reviewer', 'engine-porter', 'architect'];

export const modelFor = (role, { model = '', effort = '' } = {}, env = process.env) => ({
  model: model || env[`STUDIO_${roleKey(role)}_MODEL`] || (STRONG_ROLES.includes(role) ? STRONG : FAST),
  effort: effort || env[`STUDIO_${roleKey(role)}_EFFORT`] || 'medium',
});

let prices = null;
/** What one paid picture costs (studio/prices.json models.<id>.perImage), or null. */
export const imagePrice = (model, root = REPO_ROOT) => {
  const p = readJson(path.join(root, 'studio', 'prices.json'), {}).models?.[model]?.perImage;
  return Number.isFinite(p) ? p : null;
};
/** USD for a session's tokens at studio/prices.json, or null when it has no price for the model. usage: { tokensIn, tokensOut, cacheRead }. */
export function costOf(usage, { model = '', tool = '' } = {}) {
  if (usage?.costUsd != null) return usage.costUsd;
  prices ||= readJson(path.join(REPO_ROOT, 'studio', 'prices.json'), {}).models || {};
  const row = prices[model] || prices[tool] || Object.entries(prices).find(([k]) => String(model).toLowerCase().includes(k))?.[1];
  if (!row || !usage) return null;
  // tokensIn holds the cache writes: a 5-minute one costs a quarter more than fresh input, an hour one twice as much.
  const hour = usage.cacheWrite1h || 0;
  const dear = ((usage.cacheWrite || 0) - hour) * 0.25 + hour;
  return (
    ((usage.tokensIn || 0) * row.in +
      dear * row.in +
      (usage.tokensOut || 0) * row.out +
      (usage.cacheRead || 0) * (row.cacheRead ?? row.in * 0.1)) /
    1e6
  );
}
