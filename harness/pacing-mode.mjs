/**
 * harness/pacing-mode.mjs: the provenance tag on every usage figure and the owner's pacing mode.
 * Provenance: "verified_api" (a fresh provider feed in .studio/verified-usage.json) or "estimated" (the launcher's own
 * counts). studio/game.json `budget.pacingMode`: "enforced" (the default: the weekly cap, the wind-down line, the spend
 * guard and the spend breaker block whatever the tag) or "advisory" (an explicit owner opt-in: those four only warn,
 * and every launch or pass the mode lets through is logged as a budget.pacing.advisory event). Provider quota marks
 * block in both modes. budget.mjs builds the rows; this module tags them and holds the mode.
 */
import path from 'node:path';
import { readJson } from './fsafe.mjs';
import { emitEvent } from './event.mjs';

export const VERIFIED_FRESHNESS_MS = 30 * 60000;
export const DEFAULT_PACING_MODE = 'enforced';
export const ADVISORY_EVENT = 'budget.pacing.advisory';

/** "verified_api" only for that exact source; every other source (missing, heuristic, logbook) is "estimated". */
export const provenanceOf = (source) => (String(source || '') === 'verified_api' ? 'verified_api' : 'estimated');

/** budget.pacingMode: "advisory" only when the owner wrote exactly that; anything else, missing or unreadable is "enforced". */
export function configuredPacingMode(root, override = undefined) {
  const file = () => (root ? readJson(path.join(root, 'studio', 'game.json'), null)?.budget?.pacingMode : undefined);
  const raw = override !== undefined ? override : file();
  return String(raw || '').trim().toLowerCase() === 'advisory' ? 'advisory' : DEFAULT_PACING_MODE;
}

/** A tool's record from .studio/verified-usage.json ({ source, lastSyncedAt, pct, used, weekly }), or null. */
export function readVerifiedFeed(stateDir, tool = null) {
  if (!stateDir) return null;
  const j = readJson(path.join(stateDir, 'verified-usage.json'), null);
  if (!j || typeof j !== 'object') return null;
  const num = (x) => (x !== null && x !== undefined && Number.isFinite(Number(x)) ? Number(x) : null);
  const t = tool && j.tools && typeof j.tools === 'object' ? j.tools[tool] : null;
  if (t) {
    return { source: provenanceOf(t.source || j.source), lastSyncedAt: t.lastSyncedAt || j.lastSyncedAt || null,
      pct: num(t.pct), used: num(t.used), weekly: num(t.weekly) };
  }
  if (!j.source && !j.lastSyncedAt) return null;
  return { source: provenanceOf(j.source), lastSyncedAt: j.lastSyncedAt || null, pct: null, used: null, weekly: null };
}

/** { mode, configuredMode, source, lastSyncedAt, fresh }: the mode is the owner's; the tag never changes it. */
export function resolvePacing({
  root = null, configuredMode = undefined, source = 'estimated', lastSyncedAt = null, now = Date.now(),
} = {}) {
  const mode = configuredPacingMode(root, configuredMode);
  const syncedMs = lastSyncedAt ? Date.parse(lastSyncedAt) : NaN;
  const fresh = Number.isFinite(syncedMs) && now >= syncedMs && (now - syncedMs) < VERIFIED_FRESHNESS_MS;
  return { mode, configuredMode: mode, source: provenanceOf(source), lastSyncedAt: lastSyncedAt || null, fresh };
}

/** The tag printed beside every budget percentage. */
export function provenanceTag(p = {}) {
  return `[source=${provenanceOf(p.source)}, lastSyncedAt=${p.lastSyncedAt || 'never'}, mode=${p.mode || DEFAULT_PACING_MODE}]`;
}

/** Logs one block the advisory mode let through (where: start-gate | spend-guard | spend-breaker). */
export function logAdvisoryPass({ where, tool = null, what, source = 'estimated', role = null }) {
  const msg = `advisory pacing (budget.pacingMode: advisory) lets ${where} through: ${String(what).slice(0, 240)}`;
  emitEvent({ type: ADVISORY_EVENT, agent: where, to: 'producer', status: 'warn', msg,
    meta: { where, tool, role, source: provenanceOf(source), mode: 'advisory' } });
  return msg;
}

/**
 * One budgetStatus() row with its tag: source, lastSyncedAt, mode, configuredMode and the tagged text. A fresh verified
 * figure is used only when it is higher than the estimate, so a feed can tighten a block but never lift one.
 */
export function decorateBudgetRow(row, { root, stateDir, now = Date.now(), events = [], configuredMode } = {}) {
  const feed = readVerifiedFeed(stateDir, row.tool);
  const lastEv = (events || []).filter((e) => e?.type === 'agent.session.end' && e.meta?.tool === row.tool).at(-1);
  const p = resolvePacing({ root, configuredMode, source: feed?.source, lastSyncedAt: feed?.lastSyncedAt || lastEv?.ts || null, now });
  const verified = feed?.source === 'verified_api' && p.fresh && feed.pct !== null;
  const source = verified ? 'verified_api' : 'estimated';
  const pct = verified && !(Number(row.pct) > feed.pct) ? feed.pct : row.pct;
  const tagged = { ...p, source };
  return { ...row, pct, source, lastSyncedAt: p.lastSyncedAt, mode: p.mode, configuredMode: p.configuredMode,
    text: `${row.text} ${provenanceTag(tagged)}` };
}
