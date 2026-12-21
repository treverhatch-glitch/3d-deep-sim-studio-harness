/**
 * harness/start-gate.mjs: the one gate every session start passes (startAgent calls it before any lock or spawn, so the
 * supervisor, the Line Producer's routes, the watcher, the Director flow and a wake are all covered).
 *   startGate({ role, tool, model, caller, byHand, task, now })  ->  { allow, reasons[] }. It denies when auto-start is
 * off and the start is not by hand (npm run mode -- autostart on|off); when a usage wind-down is active and the start is
 * not by hand (harness/winddown.mjs), or the tool's share of its week is at or over STUDIO_USAGE_WINDDOWN_PCT (unset:
 * WINDDOWN_DEFAULT_PCT; off: no such line); when the tool's weekly budget is used up (a start by hand may pass with
 * --over-budget --why "<text>"); when a quota mark is in force (it clears at its reset or after a clean session); or when
 * its task is queued for or riding in a train and is no hand-back (dispatch-guard.mjs, dispatch.refuseQueued). By hand:
 * `npm run agent -- start|hire` or a person's approved ask. pool: an API-key pool builder (harness/api-pool.mjs) bills
 * its own key: the plan's wind-down, week's share and quota mark do not hold it; auto-start off still does.
 */
import { emitEvent } from './event.mjs';
import { autostartOn, AUTOSTART_OFF } from './mode.mjs';
import { budgetStatus, exhaustedUntil, readBudget } from './budget.mjs';
import { readWinddown, winddownOver, winddownPct, usageFigure } from './winddown.mjs';
import { breakerVerdict } from './spend-breaker.mjs';
import { launchGuardNow } from './stage-reserve.mjs';
import { diskFloorGuard } from './machine-headroom.mjs';
import { queuedRefusal } from './dispatch-guard.mjs';
import { preflightMainTip } from './train-invariants.mjs';
import { resolvePacing } from './pacing-mode.mjs';
import { bibleGateCheck } from './kickoff-interview.mjs';
import { styleLockGateCheck } from './storyboard.mjs';

/** The share of a tool's week at which nothing new starts on it when STUDIO_USAGE_WINDDOWN_PCT is unset. */
export const WINDDOWN_DEFAULT_PCT = 90;
/** STUDIO_USAGE_WINDDOWN_PCT for the gate: a percent, WINDDOWN_DEFAULT_PCT when unset, null when turned off. */
export function gatePct(env = process.env) {
  return String(env.STUDIO_USAGE_WINDDOWN_PCT ?? '').trim() ? winddownPct(env) : WINDDOWN_DEFAULT_PCT;
}
const baseTool = (tool) => String(tool || '').split(':')[0];
const pctOf = (rows, tool) => {
  const r = (rows || []).find((x) => x.tool === baseTool(tool));
  return r && r.weekly && Number.isFinite(r.pct) ? r.pct * 100 : null;
};

function checkToolBudget({ t, tool, st, root, now, env, byHand, overBudget, why, d, reasons, pacingWarnings }) {
  const row = (st || []).find((x) => x.tool === t) || null;
  const pct = pctOf(st, t);
  const line = gatePct(env);
  const paced = row && (row.source !== undefined || row.mode !== undefined)
    ? resolvePacing({
      root, configuredMode: row.configuredMode || row.mode, source: row.source || 'heuristic',
      lastSyncedAt: row.lastSyncedAt || null, now,
    }) : null;
  const advisoryOnly = Boolean(paced && paced.mode !== 'enforced');
  if (pct !== null && pct >= 100) {
    if (advisoryOnly) {
      pacingWarnings.push(`${t} at ${Math.round(pct)}% (${paced.source}, mode=advisory${paced.alert ? `; ${paced.alert}` : ''})`);
    } else if (!(byHand && overBudget && String(why).trim())) {
      const hint = byHand ? ' (a start by hand needs --over-budget --why "<text>")' : '';
      reasons.push(`${t} is at ${Math.round(pct)}% of its weekly budget${hint}`);
    }
  } else if (!byHand && pct !== null && line !== null && pct >= line) {
    if (advisoryOnly) {
      pacingWarnings.push(`${t} at ${Math.round(pct)}% (${paced.source}, mode=advisory${paced.alert ? `; ${paced.alert}` : ''})`);
    } else {
      reasons.push(`${t} is at ${Math.round(pct)}% of its week, at or over the wind-down line of ${line}% (STUDIO_USAGE_WINDDOWN_PCT)`);
    }
  }
  const out = d.exhaustedUntil(t, now) || (tool !== t ? d.exhaustedUntil(tool, now) : null);
  if (out) reasons.push(`${t} is marked out of quota until ${out}`);
}

export function startGate({
  role = '', tool = '', model = '', caller = '', byHand = false, pool = false, now = Date.now(), env = process.env,
  rows = null, overBudget = false, why = '', task = null, root = undefined, deps = {},
} = {}) {
  const d = {
    autostartOn, readWinddown, budgetStatus, exhaustedUntil, spendBreaker: breakerVerdict,
    launchGuard: launchGuardNow, diskGuard: diskFloorGuard, bibleGuard: bibleGateCheck,
    styleLockGuard: styleLockGateCheck, ...deps,
  };
  const reasons = [];
  if (!byHand && !d.autostartOn()) reasons.push(AUTOSTART_OFF);
  let br = null;
  try { br = d.spendBreaker({ task, role, byHand, now }); } catch { br = null; }
  if (br?.deny) reasons.push(`the spend breaker is paused (${br.reason}): only critical work starts until the window clears`);
  const extra = { ...(br?.model ? { model: br.model } : {}), ...(br && br.action !== 'normal' ? { breaker: br } : {}) };
  // NGS-1 (PR-05, INV-1.1) & NGS-3 (PR-06, INV-3.1): preproduction locks before build/art tasks start.
  const bg = d.bibleGuard ? d.bibleGuard({ root, task, role, bible: d.bible }) : null;
  if (bg && !bg.ok) { reasons.push(bg.why || 'bible_unsigned_or_incomplete'); extra.exitCode = 1; }
  const sl = d.styleLockGuard ? d.styleLockGuard({ root, task, role, enforce: d.enforceStyleLock }) : null;
  if (sl && !sl.ok) reasons.push(sl.why || 'style_lock_missing');
  if (task && typeof task === 'object' && Array.isArray(task.failingTests) && task.failingTests.length) {
    const pf = d.preflightMainTip || preflightMainTip;
    extra.preflight = pf({ root, tests: task.failingTests, cache: task.preflightCache, runTest: task.runMainTipTest });
  }
  const queued = task ? (d.queuedRefusal || queuedRefusal)({ task, agent: caller || null }) : null;
  if (queued) reasons.push(queued.why);
  const disk = d.diskGuard ? d.diskGuard({ root, env, statfs: d.statfs, profile: d.diskProfile }) : null;
  if (disk && !disk.ok) reasons.push(disk.why || 'disk_below_hard_floor');
  const mem = d.launchGuard({ root, env, role, activeBuilders: d.activeBuilders });
  if (mem && !mem.ok) reasons.push(mem.why);
  if (pool) return { allow: reasons.length === 0, reasons, ...extra };
  const st = (rows ||= d.budgetStatus(now));
  if (!byHand) {
    const wd = d.readWinddown();
    if (wd && !winddownOver(wd, { env, now, figure: usageFigure(st, now) })) {
      reasons.push(`the studio is winding down (${String(wd.why || 'usage').slice(0, 160)}): running sessions finish, nothing new starts`);
    }
  }
  const t = baseTool(tool);
  const pacingWarnings = [];
  if (t) checkToolBudget({ t, tool, st, root, now, env, byHand, overBudget, why, d, reasons, pacingWarnings });
  if (pacingWarnings.length) extra.pacingWarnings = pacingWarnings;
  const allow = reasons.length === 0;
  if (allow && byHand && overBudget && t && (pctOf(st, t) ?? 0) >= 100) {
    emitEvent({
      type: 'agent.start.over_budget', agent: caller || 'launcher', to: 'producer', status: 'warn',
      msg: `${role || 'a session'} starts by hand on ${t} over its weekly budget: ${String(why).slice(0, 200)}`,
      meta: { role, tool: t, model, why: String(why).slice(0, 300) },
    });
  }
  return { allow, reasons, ...extra };
}

/**
 * The tool a start that is not by hand may use: `preferred` when the gate has nothing against it, else the first tool of the
 * budget order it allows, else `preferred` (the gate then says why nothing starts). `picked` is what pickTool already chose.
 */
export function gatedTool(preferred, { picked = preferred, now = Date.now(), env = process.env, rows = null, deps = {} } = {}) {
  const st = rows || (deps.budgetStatus || budgetStatus)(now);
  const ok = (t) => t && startGate({ tool: t, byHand: true, overBudget: false, now, env, rows: st, deps }).allow
    && (pctOf(st, t) ?? 0) < (gatePct(env) ?? 100);
  const order = [...new Set([picked, preferred, ...((deps.readBudget || readBudget)().order || [])].filter(Boolean))];
  return order.find(ok) || picked || preferred;
}
