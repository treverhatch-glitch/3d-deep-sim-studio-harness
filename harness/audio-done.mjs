/**
 * harness/audio-done.mjs — the audio gate at task done (harness/task.mjs calls audioGateAtDone next to the asset gate).
 * The sound files the task added or changed (the lane's diff, else since the task's start commit, plus untracked) are
 * checked (harness/audio-gate.mjs); a task with none is a skip. A failure refuses task done with the [audio] FAIL
 * lines; warnings are printed and never refuse. --check runs it the same way.
 */
import { REPO_ROOT, emitEvent } from './event.mjs';
import { taskBase } from './done-check.mjs';
import { inLaneCopy, laneDiff } from './worktree.mjs';
import { recordGateRefusal } from './handback-facts.mjs';
import { audioGateText, changedSoundFiles, checkFiles } from './audio-gate.mjs';

/** null = nothing blocks (printed when there was something to check); else task done's refusal. */
export function audioGateAtDone(target, agent = null, checkOnly = false, root = REPO_ROOT) {
  let files = null;
  try { if (inLaneCopy()) files = laneDiff()?.changed || null; } catch { /* git below */ }
  const base = files ? null : taskBase(target.id);
  const list = changedSoundFiles(root, { files, base });
  if (!list.length) return null;
  const res = checkFiles(root, list);
  const text = audioGateText(res);
  const failed = res.files.filter((f) => f.verdict === 'fail');
  const names = failed.map((f) => f.file).join(', ');
  if (!checkOnly) {
    emitEvent({ type: 'audio.gate', agent: agent || target.role, task: target.id, status: res.ok ? 'ok' : 'blocked',
      msg: `${target.id} audio gate: ${res.status} (${list.length} file(s)${failed.length ? `; ${names}` : ''})`.slice(0, 500),
      meta: { status: res.status, files: list, failures: failed.map((f) => ({ file: f.file, checks: f.fails.map((x) => x.check) })) } });
  }
  if (res.ok) { console.log(text); return null; }
  emitEvent({ type: 'task.not_done', agent: agent || target.role, task: target.id, status: 'blocked',
    msg: `${target.id} not done yet: the audio gate failed (${names})`.slice(0, 400) });
  if (!checkOnly) recordGateRefusal(target.id, { gates: [{ id: 'audio', ok: false }], text: `${text}\n[gates] FAIL audio` });
  const fix = 'npm run audio -- fix <file> trims, fades and sets the level; a clipped take needs a new take';
  return { error: 'audio-gate', audio: res, message: `${target.id} is not done: the audio gate fails.\n${text}\n`
    + `Fix the file (${fix}), commit, and run task done again (npm run audio -- check <file> checks it alone).` };
}
