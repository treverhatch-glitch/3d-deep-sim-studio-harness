/**
 * harness/pacing-mode.mjs — NGS-11 (PR-04, INV-11.1..11.2): truthful spend reader provenance and advisory pacing.
 * studio/game.json `budget.pacingMode`: "advisory" (default) | "enforced".
 * Advisory mode logs pacing warnings but never emits quota blocks or holds builders.
 * Enforced mode is permitted only when source === "verified_api" and lastSyncedAt is fresh (< 30 min);
 * otherwise it degrades automatically to "advisory" with an alert.
 */
import path from 'node:path';
import { readJson } from './fsafe.mjs';

export const VERIFIED_FRESHNESS_MS = 30 * 60000;
export const DEFAULT_PACING_MODE = 'advisory';

/** Configured budget.pacingMode from studio/game.json (default "advisory"). */
export function configuredPacingMode(root, override = undefined) {
  const raw = override !== undefined ? override : (root ? readJson(path.join(root, 'studio', 'game.json'))?.budget?.pacingMode : undefined);
  return String(raw || '').trim().toLowerCase() === 'enforced' ? 'enforced' : DEFAULT_PACING_MODE;
}

/** Read a tool's verified usage feed record from .studio/verified-usage.json, if present. */
export function readVerifiedFeed(stateDir, tool = null) {
  if (!stateDir) return null;
  const j = readJson(path.join(stateDir, 'verified-usage.json'), null);
  if (!j || typeof j !== 'object') return null;
  if (tool && j.tools && typeof j.tools === 'object' && j.tools[tool]) {
    const t = j.tools[tool];
    return {
      source: t.source || j.source || 'heuristic',
      lastSyncedAt: t.lastSyncedAt || j.lastSyncedAt || null,
      pct: Number.isFinite(Number(t.pct)) ? Number(t.pct) : null,
      used: Number.isFinite(Number(t.used)) ? Number(t.used) : null,
      weekly: Number.isFinite(Number(t.weekly)) ? Number(t.weekly) : null,
    };
  }
  if (j.source || j.lastSyncedAt) {
    return { source: j.source || 'heuristic', lastSyncedAt: j.lastSyncedAt || null, pct: null, used: null, weekly: null };
  }
  return null;
}

/**
 * Resolve effective pacing mode from configuredMode, source, and lastSyncedAt.
 * Returns { mode, configuredMode, source, lastSyncedAt, fresh, degraded, alert }.
 */
export function resolvePacing({
  root = null, configuredMode = undefined, source = 'heuristic', lastSyncedAt = null, now = Date.now(),
} = {}) {
  const want = configuredPacingMode(root, configuredMode);
  const src = String(source || 'heuristic');
  const syncedMs = lastSyncedAt ? Date.parse(lastSyncedAt) : NaN;
  const fresh = Number.isFinite(syncedMs) && now >= syncedMs && (now - syncedMs) < VERIFIED_FRESHNESS_MS;
  if (want === 'enforced') {
    if (src === 'verified_api' && fresh) {
      return { mode: 'enforced', configuredMode: want, source: src, lastSyncedAt, fresh: true, degraded: false, alert: null };
    }
    const why = src !== 'verified_api'
      ? `source="${src}" is not verified_api`
      : (!lastSyncedAt ? 'missing lastSyncedAt timestamp' : 'verified_api feed is stale (> 30 min)');
    return {
      mode: 'advisory', configuredMode: want, source: src, lastSyncedAt: lastSyncedAt || null,
      fresh: false, degraded: true, alert: `pacingMode=enforced degraded to advisory (${why})`,
    };
  }
  return {
    mode: 'advisory', configuredMode: want, source: src, lastSyncedAt: lastSyncedAt || null,
    fresh, degraded: false, alert: null,
  };
}

/** Compact provenance tag printed beside every budget percentage. */
export function provenanceTag(p = {}) {
  const src = p.source || 'heuristic';
  const synced = p.lastSyncedAt || 'never';
  const mode = p.mode || DEFAULT_PACING_MODE;
  return `[source=${src}, lastSyncedAt=${synced}, mode=${mode}${p.degraded ? ' (degraded)' : ''}]`;
}

/** Enrich one budgetStatus() row with source, lastSyncedAt, mode, degraded, alert, and provenance text. */
export function decorateBudgetRow(row, { root, stateDir, now = Date.now(), events = [], configuredMode } = {}) {
  const feed = readVerifiedFeed(stateDir, row.tool);
  const lastEv = (events || []).filter((e) => e?.type === 'agent.session.end' && e.meta?.tool === row.tool).at(-1);
  const source = feed?.source || 'heuristic';
  const lastSyncedAt = feed?.lastSyncedAt || lastEv?.ts || null;
  const p = resolvePacing({ root, configuredMode, source, lastSyncedAt, now });
  const tag = provenanceTag(p);
  const pct = feed?.source === 'verified_api' && p.fresh && feed.pct !== null ? feed.pct : row.pct;
  const text = `${row.text} ${tag}${p.alert ? ` [ALERT: ${p.alert}]` : ''}`;
  return {
    ...row, pct, source: p.source, lastSyncedAt: p.lastSyncedAt, mode: p.mode,
    configuredMode: p.configuredMode, degraded: p.degraded, alert: p.alert, text,
  };
}
