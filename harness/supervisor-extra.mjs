/**
 * harness/supervisor-extra.mjs: helpers of the supervisor pass, split out of harness/supervisor.mjs: the housekeeping
 * passes it runs every pass, the start gate step before a launch, and the commit-headroom limit on the session cap.
 */
import { startGate, gatedTool } from './start-gate.mjs';
import { AUTOSTART_OFF } from './mode.mjs';
import { poolNames, apiTool } from './api-pool.mjs';

export { gatedTool };

/** The upgrade watch, the lane reports, the engine lane cleanup and the janitor: each a help that never crashes the pass. */
export async function housekeepingPasses(opts, now, why) {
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
  }
}

/** The start gate for one launch: null when it may start, else { reason, stop } (stop: auto-start is off, so stop the pass). */
export function launchGate({ role, vx, kind, lr, tool, agent, now, st }) {
  const gateTool = vx ? 'vertex' : kind === 'api' ? apiTool(lr.tool || tool) : lr.tool || tool;
  const pool = poolNames().names.includes(agent);
  const gate = startGate({ role, tool: gateTool, caller: 'supervisor', byHand: false, pool, now, rows: st });
  return gate.allow ? null : { reason: gate.reasons[0], stop: gate.reasons[0] === AUTOSTART_OFF };
}

/** Low commit headroom: no new session (the cap is the number already running); nothing running is stopped. */
export async function headroomCap(cap) {
  const mh = await import('./machine-headroom.mjs');
  const gate = mh.sessionsAllowed({ headroom: mh.machineHeadroom() });
  if (gate.ok) return cap;
  const running = (await import('./agent.mjs')).sessions().filter((s) => s.running).length;
  return { cap: running, why: `${cap.why ? `${cap.why}; ` : ''}${gate.why}` };
}
