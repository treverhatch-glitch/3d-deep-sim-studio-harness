/**
 * harness/stale-lane.mjs: a lane queued for more than staleLaneHours (24) is merged with the engine's main branch and
 * compile-checked before it joins a train; a merge that conflicts is handed back with the conflict list.
 *   staleLanePlan     pure: which queued lanes are old enough to merge ({ merge: [{ task, ageH, ... }], keep: [task], off })
 *   staleLaneHoursOf  engines.<x>.staleLaneHours: 24 by default; false or 0 is off
 *   runStaleLane      one lane, in its own worktree, through injected deps ({ git, compileCheck, signal })
 * The runner never works in the main checkout, never pushes, and undoes its merge when the compile is red.
 */
import { spawnSync } from 'node:child_process';
import { signal as emitSignal } from './signals.mjs';
import { samePath as same } from './engine-tracks.mjs';

const HOUR = 3600000;
export const STALE_LANE_HOURS = 24;

/** engines.<x>.staleLaneHours: a number of hours above 0; false or 0 returns 0 (off); unset returns 24. */
export function staleLaneHoursOf(cfg = {}) {
  const v = cfg?.staleLaneHours;
  if (v === false || v === 0 || v === '0') return 0;
  return Number(v) > 0 ? Number(v) : STALE_LANE_HOURS;
}

/** queued: [{ task, at, branch, head }]; a lane with no readable queue time is kept. maxAgeH 0 or false: off. */
export function staleLanePlan({ queued = [], now = Date.now(), maxAgeH = STALE_LANE_HOURS } = {}) {
  const max = Number(maxAgeH);
  if (!(max > 0)) return { merge: [], keep: (queued || []).filter((e) => e?.task).map((e) => e.task), off: true };
  const merge = [];
  const keep = [];
  for (const e of Array.isArray(queued) ? queued : []) {
    if (!e?.task) continue;
    const t = typeof e.at === 'number' ? e.at : Date.parse(e.at || '');
    const ageH = Number.isFinite(t) ? Math.round(((now - t) / HOUR) * 10) / 10 : null;
    if (ageH !== null && ageH > max) merge.push({ task: e.task, ageH, at: e.at ?? null, branch: e.branch || null, head: e.head || null });
    else keep.push(e.task);
  }
  return { merge, keep, off: false };
}

// The train's merge is the launcher's: a machine with no git identity, or with merge.ff set, merges the same.
const LAUNCHER = ['-c', 'user.name=launcher', '-c', 'user.email=launcher@studio.local', '-c', 'merge.ff=true'];
/** The default git dep: (cwd, ...args) -> { status, stdout, stderr }. */
export const gitDep = (cwd, ...args) => {
  const r = spawnSync('git', [...LAUNCHER, ...args], { cwd, encoding: 'utf8', windowsHide: true, maxBuffer: 64 * 1024 * 1024 });
  return { status: r.status ?? 1, stdout: r.stdout || '', stderr: r.stderr || '' };
};


/**
 * lane: { task, worktree, at (when it was queued) }; target: the engine's main branch; mainRoot: the main checkout (refused).
 * deps.git(cwd, ...args), deps.compileCheck(worktree) -> { ok, why? }, deps.signal. Returns
 * { ok, merged, conflicts, result: 'merged' | 'conflict' | 'compile-red' | 'refused', why?, upToDate? }.
 */
export function runStaleLane({ lane, target, mainRoot, engine = null }, deps = {}) {
  const git = deps.git || gitDep;
  const say = deps.signal || emitSignal;
  const wt = lane?.worktree;
  const done = (r) => {
    // since, not an age: an age moves with the clock, and two runs of one batch must write the same facts.
    const meta = { engine, task: lane.task, since: lane.at ?? null, result: r.result, conflicts: r.conflicts };
    if (r.result !== 'refused') say('stale_lane_rebased', meta, { task: lane.task });
    return r;
  };
  const refuse = (why) => ({ ok: false, merged: false, conflicts: [], result: 'refused', why });
  if (!wt || !target || !lane?.task) return refuse('a lane worktree, a task and a target are needed');
  if (mainRoot && same(wt, mainRoot)) return refuse('the main checkout is never merged into: the lane works in its own worktree');
  const dirty = git(wt, 'status', '--porcelain');
  if (dirty.status !== 0) return refuse(`git status failed in the lane worktree: ${dirty.stderr.trim().slice(0, 200)}`);
  if (dirty.stdout.trim()) return refuse('the lane worktree has uncommitted changes: not merged');
  const before = git(wt, 'rev-parse', 'HEAD').stdout.trim();
  const m = git(wt, 'merge', '--no-edit', target);
  if (m.status !== 0) {
    const list = git(wt, 'diff', '--name-only', '--diff-filter=U').stdout.split('\n').map((x) => x.trim()).filter(Boolean);
    const ab = git(wt, 'merge', '--abort');
    if (ab.status !== 0 && !list.length) return refuse(`the merge failed: ${m.stderr.trim().slice(-200)}`);
    if (ab.status !== 0) return refuse(`the merge conflicted and could not be aborted: ${ab.stderr.trim().slice(0, 200)}`);
    return done({ ok: false, merged: false, conflicts: list, result: 'conflict', why: `${list.length} file(s) conflict with ${target}` });
  }
  const upToDate = git(wt, 'rev-parse', 'HEAD').stdout.trim() === before;
  if (upToDate) return done({ ok: true, merged: true, conflicts: [], result: 'merged', upToDate: true });
  const c = deps.compileCheck ? deps.compileCheck(wt) : { ok: false, why: 'no compile check was given' };
  if (!c?.ok) {
    const back = git(wt, 'reset', '--hard', before);
    const why = `the merged tree does not compile: ${String(c?.why || 'compile red').slice(0, 300)}`;
    const said = back.status === 0 ? why : `${why}; the merge could not be undone`;
    return done({ ok: false, merged: false, conflicts: [], result: 'compile-red', why: said });
  }
  return done({ ok: true, merged: true, conflicts: [], result: 'merged' });
}
