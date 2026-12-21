#!/usr/bin/env node
/**
 * harness/spend-guard.mjs — a spend guard hands over to the next tool exactly like a quota error.
 *
 * Any tool in the order (studio/budget.json `order`; quota marks in .studio/tool-quota.json) can carry a guard:
 *   STUDIO_SPEND_GUARD_TOKENS_<TOOL>=n         tokens this budget week (the launcher's own counts)
 *   .studio/credit.json { "<tool>": { "used": n, "guard": n } }   any meter's numbers (its own units)
 * At 0.95 of a guard the tool gets a quota mark for 24 hours, so
 * pickTool() moves the next session to the next tool and a tool.takeover event goes out. Other tools join the order
 * with STUDIO_TOOL_<TOOL>_CMD (with {kickoff}, {agent}, {model}, {role}, {task}).
 *   node harness/spend-guard.mjs [status|pass]
 */
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { STUDIO_STATE_DIR, REPO_ROOT, emitEvent, readRecentEvents } from './event.mjs';
import { readBudget, markExhausted, quotaMark, pickTool, usedSince, weekStart } from './budget.mjs';
import { registeredTool } from './tool-registry.mjs';
import { roleKey as key } from './helpers.mjs';
import { readJson as read } from './fsafe.mjs';
import { provenanceTag, readVerifiedFeed, resolvePacing } from './pacing-mode.mjs';

/**
 * A tool's own launch command: STUDIO_TOOL_<TOOL>_CMD (as before), else 2.79.1 (a) an owner-defined tool's command
 * (studio/tools.json as it counts, harness/tool-registry.mjs). The built-in vertex tool takes none: it runs aider on the
 * studio's Vertex proxy (STUDIO_TOOL_VERTEX_CMD was the crew's local stand-in for it; the launcher says it is ignored).
 */
export const toolCmd = (tool, env = process.env) => {
  if (String(tool || '').toLowerCase() === 'vertex') return null;
  const own = env[`STUDIO_TOOL_${key(tool)}_CMD`];
  if (own) return own;
  try { return registeredTool(tool)?.command || null; } catch { return null; }
};

/** Share of each tool's guard used (null when nothing guards it). */
export function guardShare(tool, { env = process.env, now = Date.now(), events, stateDir = STUDIO_STATE_DIR } = {}) {
  const c = read(path.join(stateDir, 'credit.json'), {})[tool];
  const shares = [];
  if (c && Number(c.guard) > 0) shares.push({ share: Number(c.used) / Number(c.guard), by: 'credit meter' });
  const cap = Number(env[`STUDIO_SPEND_GUARD_TOKENS_${key(tool)}`] || 0);
  if (cap > 0) {
    const cfg = readBudget().tools?.[tool] || {};
    shares.push({ share: usedSince(tool, weekStart(cfg, now), events || readRecentEvents(50000)) / cap, by: 'token guard' });
  }
  return shares.sort((a, b) => b.share - a.share)[0] || null;
}

/** Mark every guarded tool at its guard (enforced + verified_api only; advisory logs warnings without blocking). */
export function spendGuardPass({ env = process.env, now = Date.now(), events, root = REPO_ROOT, stateDir = STUDIO_STATE_DIR, pacingMode } = {}) {
  const at = 0.95;
  const order = [...new Set(readBudget().order || [])];
  const extra = Object.keys(read(path.join(stateDir, 'credit.json'), {}));
  const out = [];
  for (const tool of [...new Set([...order, ...extra])]) {
    const g = guardShare(tool, { env, now, events, stateDir });
    if (!g || g.share < at) continue;
    const feed = readVerifiedFeed(stateDir, tool);
    const p = resolvePacing({
      root, configuredMode: pacingMode, source: feed?.source || 'heuristic',
      lastSyncedAt: feed?.lastSyncedAt || null, now,
    });
    const pctText = `${Math.round(g.share * 100)}% ${provenanceTag(p)}`;
    if (p.mode !== 'enforced') {
      const msg = `Advisory pacing warning: ${tool} at ${pctText} of its ${g.by}${p.alert ? ` (${p.alert})` : ''}; no quota block emitted`;
      emitEvent({
        type: 'budget.pacing.advisory', agent: 'watchdog', to: 'producer', status: 'warn', msg,
        meta: { tool, by: g.by, ...p },
      });
      out.push({ from: tool, to: null, advisory: true, degraded: p.degraded, mode: p.mode, alert: p.alert, msg });
      continue;
    }
    const mark = quotaMark(tool);
    if (mark && Date.parse(mark.until) > now) continue;
    const hours = 24;
    markExhausted(tool, `spend guard: ${tool} at ${pctText} of its ${g.by} (resets in ${hours} h)`, now, { hours, flag: 'guard' });
    const next = pickTool(tool, now);
    const msg = `${tool} reached ${pctText} of its ${g.by}: ${next ? `${next} takes over new sessions` : 'no tool left in the order (npm run budget -- order ...)'}`;
    emitEvent({ type: 'tool.takeover', agent: 'watchdog', to: 'human', status: next ? 'warn' : 'blocked', msg, meta: { from: tool, to: next, by: g.by, ...p } });
    out.push({ from: tool, to: next, advisory: false, mode: p.mode, msg });
  }
  return out;
}

if (import.meta.url === pathToFileURL(process.argv[1] || '').href) {
  if (process.argv[2] === 'pass') { const r = spendGuardPass(); console.log(r.length ? r.map((x) => x.msg).join('\n') : 'No tool at its guard.'); }
  else for (const t of readBudget().order || []) { const g = guardShare(t); console.log(`${t}: ${g ? `${Math.round(g.share * 100)}% of its ${g.by}` : 'no guard'}${quotaMark(t) ? ` (marked out until ${quotaMark(t).until})` : ''}${toolCmd(t) ? ' [launch command set]' : ''}`); }
}
