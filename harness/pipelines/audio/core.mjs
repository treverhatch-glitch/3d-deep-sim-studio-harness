/**
 * harness/pipelines/audio/core.mjs — the audio pipeline: the one order in which a task's changed sound files are judged.
 *   select (the lane's diff, else since the task's start commit) -> voice (voice/stage.mjs: the lines the change touched are
 *   what the script says) -> gate (audio-gate.mjs checkFiles: each file measured,
 *   judged, and its warnings made failures where studio/audio.json is strict) -> capture (the mix WAVs a build left)
 * audioAtDone is task done's call (harness/done-gates.mjs), synchronous. Nothing at task done makes a capture: with no WAV
 * that stage is a skip that says so. captureAtLanding is the same check for the landing that made them.
 * The record is .studio/records/audio/<task>.json.
 */
import { REPO_ROOT, emitEvent } from '../../event.mjs';
import { taskBase } from '../../done-check.mjs';
import { inLaneCopy, laneDiff } from '../../worktree.mjs';
import { recordGateRefusal } from '../../handback-facts.mjs';
import { auditCaptures, audioGateText, changedSoundFiles, checkFiles, isSoundFile } from '../../audio-gate.mjs';
import { definePipeline, runPipelineSync, waivePipelineSync } from '../run.mjs';
import { outputsStage } from '../outputs.mjs';
import { checkVoice, voiceText } from './voice/stage.mjs';

const said = (f, list) => list.map((x) => `${x.check} ${f.file}: ${x.why}`);
const heard = (c) => (c.list?.length ? true : 'no sound file in the change');

/** Which files changed: { files } from the lane's diff, else { base } for git. */
function changeOf(taskId) {
  try {
    const lane = inLaneCopy() ? laneDiff() : null;
    if (lane?.changed) return { files: lane.changed, base: lane.base };
  } catch (err) { console.error(`[audio] the lane's diff can't be read (${err.message}): using the task's start commit`); }
  return { base: taskBase(taskId) };
}

function gate(c) {
  c.res = checkFiles(c.root, c.list);
  const why = c.res.files.flatMap((f) => said(f, f.fails)).join('; ');
  return { ok: !why, why, warn: c.res.files.flatMap((f) => said(f, f.warnings)), data: { strict: c.res.strict, files: c.res.files } };
}

/** The gate's one call already judged the captured mix; this stage gives it its own line in the record. */
function captured(c) {
  if (heard(c) !== true) return heard(c);
  if (!c.res) return 'the gate did not finish';
  return c.res.captures.status === 'skipped' ? c.res.captures.why : true;
}

/** The voice lines the change touched. One that nobody could speak here is a skip with its reason, never a pass. */
function voiced(c) {
  c.voice = checkVoice(c.root, c.change);
  return ['none', 'skip'].includes(c.voice.status) ? c.voice.why : true;
}

const pipeline = definePipeline({ domain: 'audio', collect: true, stages: [
  { id: 'select', run: (c) => ({ ok: true, data: { files: c.list } }),
    applies: (c) => { c.list = changedSoundFiles(c.root, c.change); return heard(c); } },
  { id: 'voice', applies: voiced,
    run: ({ voice: v }) => ({ ok: v.status === 'pass', why: v.why, warn: v.warnings, data: v.lines }) },
  { id: 'gate', applies: heard, run: gate },
  { id: 'capture', applies: captured,
    run: ({ res: { captures: k } }) => ({ ok: k.status === 'pass', why: k.problems.join('; ') || k.why, data: k }) },
  outputsStage('audio', { needs: ['gate', 'capture'], pathsOf: (c) => (heard(c) === true ? c.list : []) }),
] });

/**
 * task done's audio gate: null = nothing blocks (printed when there was something to check), else the refusal.
 * waive (a forced done): { approval, ownerKeyEnforced, reason } for run.mjs waivePipelineSync; the checks run all the same.
 */
export function audioAtDone(target, { agent = null, checkOnly = false, waive = null, root = REPO_ROOT } = {}) {
  const who = agent || target.role || 'harness';
  const c = { task: target.id, root, change: changeOf(target.id) };
  const o = { key: target.id, by: who, checkOnly, root: root === REPO_ROOT ? null : root, ...waive };
  const r = waive ? waivePipelineSync(pipeline, c, o) : runPipelineSync(pipeline, c, o);
  if (r.verdict === 'skipped') {
    if (c.voice?.status === 'skip') console.log(voiceText(c.voice).join('\n'));
    return null;
  }
  const lines = [...(c.res ? [audioGateText(c.res)] : []), ...voiceText(c.voice),
    ...r.stages.filter((s) => s.status === 'error').map((s) => `[audio] FAIL ${s.why}`),
    ...(r.recordError ? [`[audio] note: the record was not written: ${r.recordError}`] : [])];
  const text = lines.join('\n');
  if (r.ok) { console.log(text); return null; }
  const names = r.failures.map((f) => f.why).join('; ');
  emitEvent({ type: 'task.not_done', agent: who, task: target.id, status: 'blocked',
    msg: `${target.id} not done yet: the audio gate failed (${names})`.slice(0, 400) });
  if (!checkOnly) recordGateRefusal(target.id, { gates: [{ id: 'audio', ok: false }], text: `${text}\n[gates] FAIL audio` });
  const fix = 'npm run audio -- fix <file> trims, fades and sets the level; a clipped take needs a new take';
  return { error: 'audio-gate', audio: c.res || null, message: `${target.id} is not done: the audio gate fails.\n${text}\n`
    + `Fix the file (${fix}), commit, and run task done again (npm run audio -- check <file> checks it alone).` };
}

/**
 * After a landing: the captured mix against its targets (audio-gate.mjs auditCaptures), with { ok, alert, changed }.
 * files: what the landing changed. Sound landed and no build left a WAV: an alert and not ok, since nobody heard the mix.
 */
export function captureAtLanding({ root = REPO_ROOT, files = [] } = {}) {
  const res = auditCaptures(root);
  const changed = files.filter(isSoundFile);
  const unheard = res.status === 'skipped' && changed.length > 0;
  return { ...res, changed, alert: unheard || res.status === 'fail', ok: res.status !== 'fail' && !unheard };
}
