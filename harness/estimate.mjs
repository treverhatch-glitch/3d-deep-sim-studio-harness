/**
 * harness/estimate.mjs — what something will cost, before it is started: every button that spends money shows it, with the most it
 * may cost.
 *   estimateTakes({ count, tool, model }) -> { usd, each, from, cap }   from the sessions this studio has seen, else from a plain guess
 *   estimatePaid(kind, n) -> { usd, service, why }                      from the price a person wrote down (studio/vault.json usdPerCall)
 *   acceptedTakes(root) -> { sets, landed, usd, each }                  what a take that a person kept has cost, with those they did not
 */
import path from 'node:path';
import { readRecentEvents } from './event.mjs';
import { readJson } from './fsafe.mjs';
import { targetConfig } from './asset-target.mjs';
import { mainRoot } from './main-root.mjs';
import { imagePrice } from './models.mjs';
import { allSets } from './takes.mjs';

/** What one session costs in a studio with no history: a small change to a kit, about 40 thousand tokens read afresh and 15 thousand
 * written. */
const GUESS_USD = 0.6;
const HISTORY = 12;
const SPARE = 2.5;
const cents = (n) => Math.round(n * 100) / 100;
const middle = (list) => list.sort((a, b) => a - b)[Math.floor(list.length / 2)];

export function estimateTakes({ count = 3, model = '', events = readRecentEvents(20000) } = {}) {
  const ended = events.filter((e) => e.type === 'agent.session.end' && Number(e.meta?.costUsd) > 0);
  const takes = ended.filter((e) => /^take-/.test(e.agent || ''));
  const list = (takes.length >= 3 ? takes : ended.filter((e) => !model || e.meta?.model === model))
    .slice(-HISTORY)
    .map((e) => Number(e.meta.costUsd));
  const known = list.length >= 3;
  const each = known ? middle(list) : GUESS_USD;
  return {
    each: cents(each),
    usd: cents(each * count),
    cap: Math.max(1, Math.ceil(each * count * SPARE)),
    from: known ? `the middle of the last ${list.length} sessions` : 'a guess: this studio has seen too few sessions',
  };
}

/** Which service makes a kind of thing, as harness/generators-paid.mjs chooses it. */
const SERVICE = { image: 'vertex', mesh: 'meshy', texture: 'meshy', sfx: 'elevenlabs', voice: 'elevenlabs', music: 'elevenlabs' };
export function estimatePaid(kind, n = 1, root = mainRoot()) {
  const service = SERVICE[kind] || kind;
  const vault = readJson(path.join(root, 'studio', 'vault.json'), {}) || {};
  const price = Number(
    service === 'vertex' ? (imagePrice(targetConfig(root).model, root) ?? undefined) : vault.generators?.[service]?.usdPerCall,
  );
  if (Number.isFinite(price)) return { usd: cents(price * n), service, why: '' };
  const where =
    service === 'vertex'
      ? `studio/prices.json models, perImage of ${targetConfig(root).model}`
      : `studio/vault.json generators.${service}.usdPerCall`;
  return { usd: null, service, why: `no price is written down for ${service} (${where})` };
}

export function acceptedTakes(root = mainRoot(), sets = allSets(root)) {
  const over = sets.filter((s) => ['landed', 'dropped', 'failed', 'ready', 'red'].includes(s.status));
  const usd = over.reduce((sum, s) => sum + s.takes.reduce((n, v) => n + (Number(v.costUsd) || 0), 0), 0);
  const landed = over.filter((s) => s.status === 'landed').length;
  return { sets: over.length, landed, usd: cents(usd), each: landed ? cents(usd / landed) : null };
}
