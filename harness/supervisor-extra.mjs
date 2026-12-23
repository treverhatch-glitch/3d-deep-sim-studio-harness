/**
 * harness/supervisor-extra.mjs: helpers of the supervisor pass, split out of harness/supervisor.mjs: the housekeeping
 * passes it runs every pass, the start gate step before a launch, the commit-headroom limit on the session cap.
 */
import { startGate, gatedTool } from './start-gate.mjs';
import { AUTOSTART_OFF } from './mode.mjs';
import { poolNames, apiTool } from './api-pool.mjs';
import { admissionDecision } from './pipelines/lane-hardware/core.mjs';
import { agentCap } from './hardware-profile.mjs';

export { gatedTool };

/** The upgrade watch, the lane reports, the engine lane cleanup and the janitor: each a help that never crashes the pass. */
let authorityAt = 0; // when this process last ran the dispatcher's authority pass

export async function housekeepingPasses(opts, now, why) {
  // The daemon's own watches: a hung run whose starter is gone is ended here (harness/daemon-watchers.mjs).
  if (!opts.dryRun && !opts.watcher) {
    const { REPO_ROOT: root } = await import('./event.mjs');
    // Each tick on its own: one that fails is said on the pass's line and the others still run.
    const ticks = [
      ['watches', async () => (await import('./daemon-watchers.mjs')).tickWatches(root, { now })],
      ['jobs', async () => (await import('./job-queue.mjs')).jobsTick({ root, now })],
    ];
    for (const [name, run] of ticks) {
      try { await run(); } catch (err) { why.push(`the ${name} tick failed: ${err.message}`); }
    }
  }
    // The upgrade watch (harness/upgrade-watch.mjs), every STUDIO_UPGRADE_WATCH_MIN (60) minutes.
  if (!opts.watcher) {
    try {
      const uw = await import('./upgrade-watch.mjs');
      const w = await uw.supervisorWatch({ now, dryRun: opts.dryRun });
      if (w?.line) why.push(w.line);
    } catch { /* a watch, never a crash */ }
  }
    // The janitor's stale-lane proposals (a dry run, never deletes) and the lane disk report, at most every STUDIO_JANITOR_LANES_MIN
    // (360) minutes, in a detached child (harness/lane-disk.mjs).
  if (!opts.watcher) {
    try {
      await (await import('./lane-disk.mjs')).lanesPass({ now, inline: Boolean(opts.deps?.lanesInline) });
    } catch { /* a report, never a crash */ }
    try { await (await import('./lane-disk.mjs')).shortPass({ now }); } catch { /* off unless disk.pruneUnderGb is set */ }
    // 2.86 (f): engine worktrees whose branch landed or whose task is done or dropped go (harness/engine-clean.mjs laneRemoval),
    // every 30 minutes in a detached child.
    try { (await import('./engine-clean.mjs')).engineLanesPass({ now }); } catch { /* a cleanup, never a crash */ }
    // The janitor's standing trigger (harness/janitor.mjs janitorPass): at most every 30 minutes, under the disk floor it removes.
    if (!opts.dryRun) { try { await (await import('./janitor.mjs')).janitorPass({ now }); } catch { /* a cleanup, never a crash */ } }
    // The dispatcher's standing authority (harness/dispatcher-authority.mjs), at most every ten minutes: proven
    // no-ops closed, in-lane folder splits accepted, a timed-out Producer ask requeued once.
    if (!opts.dryRun && now - authorityAt >= 600000) {
      authorityAt = now;
      try {
        const { REPO_ROOT: root } = await import('./event.mjs');
        await (await import('./dispatcher-authority.mjs')).authorityPass({ root, now });
      } catch { /* a tidy-up, never a crash */ }
    }
  }
}

/** The start gate for one launch: null when it may start, else { reason, stop } (stop: auto-start is off, so stop the pass). */
export function launchGate({ role, vx, kind, lr, tool, agent, now, st, task = null }) {
  const gateTool = vx ? 'vertex' : kind === 'api' ? apiTool(lr.tool || tool) : lr.tool || tool;
  const pool = poolNames().names.includes(agent);
  const gate = startGate({ role, tool: gateTool, caller: 'supervisor', byHand: false, pool, now, rows: st, task });
  return gate.allow ? null : { reason: gate.reasons[0], stop: gate.reasons[0] === AUTOSTART_OFF };
}

/**
 * The session cap while an engine land runs (pipelines/lane-hardware/land-builder.mjs besideLandCap), or the cap as given.
 * Here and in headroomCap the running sessions come from janitor.mjs: `agent fill` waits for both, so agent.mjs can't load.
 */
export async function besideLand(cap, configured, root) {
  const { landStageNow } = await import('./stage-reserve.mjs');
  const stage = landStageNow(root);
  if (!stage) return cap;
  const { besideLandCap } = await import('./pipelines/lane-hardware/land-builder.mjs');
  const { sessionRamGb } = await import('./heavy-budget.mjs');
  const running = (await import('./janitor.mjs')).runningSessions().length;
  return besideLandCap(cap, { root, configured, stage, running, sessionGb: sessionRamGb({ root }) });
}

/** No room for one more session (disk, RAM, commit headroom): the cap is the number running; none is stopped. all: no builder ceiling. */
export async function headroomCap(cap, all = false) {
  const { machineHeadroom } = await import('./machine-headroom.mjs');
  const gate = admissionDecision({ kind: 'session', key: 'cap', headroom: machineHeadroom(), deps: { launchGuard: null } });
  const most = all ? { max: null, why: '' } : agentCap({});
  if (gate.ok && (most.max === null || cap.cap <= most.max)) return cap;
  if (gate.ok) return { cap: most.max, why: `${cap.why ? `${cap.why}; ` : ''}${most.why}` };
  const running = (await import('./janitor.mjs')).runningSessions().length;
  return { cap: running, why: `${cap.why ? `${cap.why}; ` : ''}${gate.why}` };
}
