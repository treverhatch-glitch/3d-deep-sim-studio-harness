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
import { REPO_ROOT, emitEvent, readRecentEvents } from './event.mjs';
import { autostartOn, AUTOSTART_OFF } from './mode.mjs';
import { budgetStatus, exhaustedUntil, readBudget } from './budget.mjs';
import { readWinddown, winddownOver, winddownPct, usageFigure } from './winddown.mjs';
import { breakerVerdict } from './spend-breaker.mjs';
import { launchGuardNow } from './stage-reserve.mjs';
import { builderRamGuard, diskFloorGuard } from './machine-headroom.mjs';
import { floorGbOf } from './rules-parts.mjs';
import { sessionRamGb } from './heavy-budget.mjs';
import { queuedRefusal } from './dispatch-guard.mjs';
import { preflightMainTip } from './train-invariants.mjs';
import { configuredPacingMode, logAdvisoryPass, provenanceOf } from './pacing-mode.mjs';
import { bibleGateCheck } from './bible-v2.mjs';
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

/**
 * The weekly cap, the wind-down line and the quota mark for tool t: refusals go to `reasons`. budget.pacingMode advisory
 * (the owner's opt-in) turns the first two into `warnings`; the figure's provenance never does. A quota mark always refuses.
 */
function checkToolBudget({ t, tool, st, root, now, env, byHand, overBudget, why, d, reasons, warnings }) {
  const row = (st || []).find((x) => x.tool === t) || null;
  const pct = pctOf(st, t);
  const line = gatePct(env);
  const advisory = configuredPacingMode(root, row?.configuredMode) === 'advisory';
  const say = (text) => (advisory ? warnings.push(`${text} [source=${provenanceOf(row?.source)}, mode=advisory]`) : reasons.push(text));
  if (pct !== null && pct >= 100) {
    if (!(byHand && overBudget && String(why).trim())) {
      const hint = byHand ? ' (a start by hand needs --over-budget --why "<text>")' : '';
      say(`${t} is at ${Math.round(pct)}% of its weekly budget${hint}`);
    }
  } else if (!byHand && pct !== null && line !== null && pct >= line) {
    say(`${t} is at ${Math.round(pct)}% of its week, at or over the wind-down line of ${line}% (STUDIO_USAGE_WINDDOWN_PCT)`);
  }
  const out = d.exhaustedUntil(t, now) || (tool !== t ? d.exhaustedUntil(tool, now) : null);
  if (out) reasons.push(`${t} is marked out of quota until ${out}`);
}

/** The task with the facts the preproduction guards judge: callers pass an id, so its task.added meta is read. */
function taskFacts(task, role, d) {
  if (!task || typeof task === 'object') return task;
  const ev = d.events ? d.events() : readRecentEvents(50000);
  const added = ev.filter((e) => e?.type === 'task.added' && e.task === task).pop();
  return { ...(added?.meta || {}), id: task, role: role || added?.meta?.role || '' };
}

/** The preproduction locks (the signed Bible v2, the style lock), then the lane's own failing tests on main's tip. */
function preproduction({ d, root, task, role, reasons, extra }) {
  const t = taskFacts(task, role, d);
  const bg = d.bibleGuard ? d.bibleGuard({ root, task: t, role, bible: d.bible }) : null;
  if (bg && !bg.ok) { reasons.push(bg.why || 'bible_unsigned_or_incomplete'); extra.exitCode = 1; }
  const sl = d.styleLockGuard ? d.styleLockGuard({ root, task: t, role, enforce: d.enforceStyleLock }) : null;
  if (sl && !sl.ok) reasons.push(sl.why || 'style_lock_missing');
  if (Array.isArray(t?.failingTests) && t.failingTests.length) {
    const pf = d.preflightMainTip || preflightMainTip;
    extra.preflight = pf({ root, tests: t.failingTests, cache: t.preflightCache, runTest: t.runMainTipTest });
  }
}

/** What the machine has now, measured at every start: free disk, free RAM, and room beside a running land stage. */
function machineRoom({ d, root, env, role, reasons }) {
  const disk = d.diskGuard ? d.diskGuard({ root, env, statfs: d.statfs, profile: d.diskProfile }) : null;
  if (disk && !disk.ok) reasons.push(disk.why || 'disk_below_hard_floor');
  const ram = d.ramGuard ? d.ramGuard({ env, sessionGb: sessionRamGb({ env, root }), floorGb: floorGbOf(env) }) : null;
  if (ram && !ram.ok) reasons.push(ram.why);
  const mem = d.launchGuard({ root, env, role, activeBuilders: d.activeBuilders });
  if (mem && !mem.ok) reasons.push(mem.why);
}

export function startGate({
  role = '', tool = '', model = '', caller = '', byHand = false, pool = false, now = Date.now(), env = process.env,
  rows = null, overBudget = false, why = '', task = null, root = REPO_ROOT, deps = {},
} = {}) {
  const d = {
    autostartOn, readWinddown, budgetStatus, exhaustedUntil, spendBreaker: breakerVerdict,
    launchGuard: launchGuardNow, diskGuard: diskFloorGuard, ramGuard: builderRamGuard, bibleGuard: bibleGateCheck,
    styleLockGuard: styleLockGateCheck, ...deps,
  };
  const reasons = [];
  if (!byHand && !d.autostartOn()) reasons.push(AUTOSTART_OFF);
  let br = null;
  try { br = d.spendBreaker({ task, role, byHand, now }); } catch (e) {
    process.stderr.write(`[start-gate] the spend breaker could not be read (${e.message}): it holds nothing this time\n`);
  }
  if (br?.deny) reasons.push(`the spend breaker is paused (${br.reason}): only critical work starts until the window clears`);
  const extra = { ...(br?.model ? { model: br.model } : {}), ...(br && br.action !== 'normal' ? { breaker: br } : {}) };
  preproduction({ d, root, task, role, reasons, extra });
  const taskId = task && typeof task === 'object' ? task.id : task;
  const queued = taskId ? (d.queuedRefusal || queuedRefusal)({ task: taskId, agent: caller || null }) : null;
  if (queued) reasons.push(queued.why);
  machineRoom({ d, root, env, role, reasons });
  if (pool) return { allow: reasons.length === 0, reasons, ...extra };
  const st = (rows ||= d.budgetStatus(now));
  if (!byHand) {
    const wd = d.readWinddown();
    if (wd && !winddownOver(wd, { env, now, figure: usageFigure(st, now) })) {
      reasons.push(`the studio is winding down (${String(wd.why || 'usage').slice(0, 160)}): running sessions finish, nothing new starts`);
    }
  }
  const t = baseTool(tool);
  const warnings = [];
  if (t) checkToolBudget({ t, tool, st, root, now, env, byHand, overBudget, why, d, reasons, warnings });
  if (warnings.length) extra.pacingWarnings = warnings;
  const allow = reasons.length === 0;
  if (allow && role) for (const w of warnings) logAdvisoryPass({ where: 'start-gate', tool: t, role, what: w });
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
  // Which tool, not whether to start: the start itself passes the preproduction and machine checks.
  const toolOnly = { bibleGuard: null, styleLockGuard: null, diskGuard: null, ramGuard: null, ...deps };
  const ok = (t) => t && startGate({ tool: t, byHand: true, overBudget: false, now, env, rows: st, deps: toolOnly }).allow
    && (pctOf(st, t) ?? 0) < (gatePct(env) ?? 100);
  const order = [...new Set([picked, preferred, ...((deps.readBudget || readBudget)().order || [])].filter(Boolean))];
  return order.find(ok) || picked || preferred;
}
