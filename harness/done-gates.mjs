/**
 * harness/done-gates.mjs — the file gates a task's close runs in one call, so one refusal tells all of them: the asset pipeline
 * and the audio pipeline, then the walk check of a level (harness/world-done.mjs). null: nothing blocks. A forced close runs them
 * too; a red is then waived only with the owner's approval (approve.mjs forceApproved), and the record says what was waived.
 */
import { forceApproved } from './approve.mjs';
import { audioAtDone } from './pipelines/audio/core.mjs';
import { lastAssetRun, waiveAssetRun } from './pipelines/asset/core.mjs';
import { walkableAtDone } from './world-done.mjs';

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
function both(asset, audio) {
  if (!asset || !audio) return asset || audio;
  const message = `${asset.message}\n\n${audio.message}`;
  return { ...asset, audio: audio.audio, message };
}

/** o: { agent, checkOnly, force, reason, asset (task-done.mjs's asset gate) }. */
export function gatesAtDone(target, { agent = null, checkOnly = false, force = false, reason = '', asset } = {}) {
  const waive = force ? waiverOf(target, { agent, reason }) : null;
  const audio = audioAtDone(target, { agent, checkOnly, waive });
  const red = both(assetAtDone(target, { asset, agent, checkOnly, waive }), audio);
  if (force) {
    const how = `the owner runs npm run approve -- force ${target.id} --reason "<why>", then the forced done is run again`;
    if (red) return { ...red, message: `${red.message}\nForcing it needs the owner's approval: ${how}. Nothing was closed.` };
  }
  return force ? null : red || walkableAtDone(target, { agent });
}
