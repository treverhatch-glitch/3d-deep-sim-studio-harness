/**
 * harness/done-gates.mjs — every file gate a task's close runs, in one call: the asset pipeline
 * (harness/pipelines/asset/core.mjs, through task.mjs's assetGateAtDone) and the audio pipeline
 * (harness/pipelines/audio/core.mjs), both always, so one refusal tells both; then the dialogue check
 * (harness/dialogue-done.mjs), the walkable gate (harness/world-done.mjs) and last a build task's done report
 * (harness/done-report.mjs; reportClosed settles it at the close). null = nothing blocks.
 * A forced done runs both pipelines too (the asset one as a quick check: it files no review task and does no round trip).
 * A red is then waived only with the owner's force approval (approve.mjs forceApproved), and the task's record says
 * "bypassed" with what was waived. Where no owner key is enforced, who forced it and why stand in for the approval.
 */
import { forceApproved } from './approve.mjs';
import { dialogueAtDone } from './dialogue-done.mjs';
import { reportAtDone, settleReport } from './done-report.mjs';
import { engineTask } from './engine-tracks.mjs';
import { emitEvent } from './event.mjs';
import { recordGateRefusal } from './handback-facts.mjs';
import { audioAtDone } from './pipelines/audio/core.mjs';
import { lastAssetRun, waiveAssetRun } from './pipelines/asset/core.mjs';
import { walkableAtDone } from './world-done.mjs';
import { inLaneCopy, laneDiff } from './worktree.mjs';

const BUILDERS = ['builder', 'engine-porter'];
const BUILD_TYPES = ['change', 'chore', 'bug', 'system', 'balance', 'fun'];
const isBuild = (t, type) => BUILDERS.includes(t.role) && BUILD_TYPES.includes(type);
/** The files the task changed: the lane's diff, else its own commits and edits (the finished board is no task's). */
const changedBy = (own) => [...((inLaneCopy() ? laneDiff()?.changed : null) || own())].filter((f) => f !== 'studio/DONE.md').sort();

/** What run.mjs needs to waive a red: { approval, ownerKeyEnforced, reason }. An approval that can't be read is none. */
function waiverOf(target, { agent, reason }) {
  let a;
  try { a = forceApproved(target.id); } catch (err) {
    console.error(`[task done] the force approval of ${target.id} can't be read: ${err.message}`);
    a = { ok: false };
  }
  if (a) return { approval: a.ok ? a : null, ownerKeyEnforced: true, reason };
  const why = String(reason || '').trim() || 'forced with no reason passed to the gates (the task.forced event has the one given)';
  return { approval: { kind: 'unenforced', by: agent || target.role || 'unknown', reason: why }, ownerKeyEnforced: false, reason: why };
}

/** The asset gate's refusal or null. waive: its quick check is recorded, and a red in it waived or refused. */
function assetAtDone(target, { asset, agent, checkOnly, waive }) {
  const since = Date.now();
  const red = asset(target, { agent, checkOnly: checkOnly || Boolean(waive) });
  if (typeof red?.then === 'function') throw new TypeError('gatesAtDone: the asset gate returned a Promise');
  if (!waive) return red || null;
  const unread = red && { pipeline: { stages: [{ id: 'gate', status: 'fail', why: red.message || red.error }] } };
  const res = red?.asset || lastAssetRun(target.id, since) || unread;
  if (!res) return null;
  const r = waiveAssetRun(res, { ...waive, key: target.id, by: agent || target.role || 'harness', checkOnly });
  if (r.ok) return null;
  const why = r.failures.map((f) => `  ${f.stage}: ${f.why}`).join('\n');
  return red || { error: 'asset-review', message: `${target.id} is not done: the asset pipeline is red.\n${why}` };
}

/** Both refusals as one: the first one's error code, both texts, and one hand-back record that names both gates. */
function both(target, asset, audio, checkOnly) {
  if (!asset || !audio) return asset || audio;
  const message = `${asset.message}\n\n${audio.message}`;
  if (!checkOnly) recordGateRefusal(target.id, { gates: [{ id: 'asset', ok: false }, { id: 'audio', ok: false }], text: message });
  return { ...asset, audio: audio.audio, message };
}

/**
 * o: { agent, checkOnly, force, reason (why it is forced), asset (task.mjs's assetGateAtDone: it needs addTask, and this
 * file can't import task.mjs back), build ({ type, files } of the same kind: the task's type and () => its own changed files;
 * none = no done report is asked) }. Synchronous: task done reads the answer as "a refusal, or go on".
 */
export function gatesAtDone(target, { agent = null, checkOnly = false, force = false, reason = '', asset, build = null } = {}) {
  const waive = force ? waiverOf(target, { agent, reason }) : null;
  const audio = audioAtDone(target, { agent, checkOnly, waive });
  const red = both(target, assetAtDone(target, { asset, agent, checkOnly, waive }), audio, checkOnly);
  if (force) {
    const how = `the owner runs npm run approve -- force ${target.id} --reason "<why>", then the forced done is run again`;
    if (red) return { ...red, message: `${red.message}\nForcing it needs the owner's approval: ${how}. Nothing was closed.` };
  }
  const report = () => (isBuild(target, build?.type) ? reportAtDone(target, { agent, checkOnly, force, reason,
    files: () => changedBy(build.files), engine: engineTask(target.id)?.engine || null }) : null);
  return force ? report() : red || dialogueAtDone(target) || walkableAtDone(target, { agent }) || report();
}

/**
 * Every close calls it before its task.done event: the report's last state, the proof debt and the proposals. record: the
 * merge train's verify; type: the task's. It never stops a close: what went wrong is an event and a line on stderr.
 */
export function reportClosed(target, agent, { type, record = null } = {}) {
  try {
    settleReport(target, { agent, record, engine: engineTask(target.id)?.engine || null, held: isBuild(target, type) });
  } catch (err) {
    console.error(`[task done] ${target.id}: its done report was not settled: ${err.message}`);
    emitEvent({ type: 'done.report_failed', agent: agent || target.role || 'harness', task: target.id, to: 'producer', status: 'warn',
      msg: `${target.id} closed, and its done report was not settled (proof debt and proposals): ${err.message}`.slice(0, 400) });
  }
}
