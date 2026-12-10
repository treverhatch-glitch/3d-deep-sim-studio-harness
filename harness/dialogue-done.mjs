/**
 * harness/dialogue-done.mjs — the dialogue check at task done (3.8.0, part b): for the dialogue files the task
 * changed, the way the asset gate runs for asset files. Kept apart from harness/dialogue.mjs so the command stays light.
 */
import { REPO_ROOT } from './event.mjs';
import { inLaneCopy, laneDiff } from './worktree.mjs';
import { taskBase } from './done-check.mjs';
import { checkDialogue } from './dialogue-check.mjs';
import { changedDialogueFiles, resultText } from './dialogue.mjs';

/**
 * null = nothing blocks (or the task changed no dialogue file). Warnings and notes print; a FAIL refuses with the
 * lines that name the node.
 */
export function dialogueAtDone(target) {
  let files = null;
  try { if (inLaneCopy()) files = laneDiff()?.changed || null; } catch { /* git below */ }
  const base = files ? null : taskBase(target.id);
  const changed = changedDialogueFiles(REPO_ROOT, { files, base });
  if (!changed.length) return null;
  const r = checkDialogue(REPO_ROOT, { files: changed });
  const text = resultText(r);
  if (!r.findings.some((f) => f.level === 'FAIL')) { if (text) console.log(text); return null; }
  const again = `node harness/dialogue.mjs check ${changed.join(' ')}`;
  const head = `${target.id} is not done: the dialogue check fails.`;
  return { error: 'dialogue', message: `${head}\n${text}\nFix the story file (${again} runs it again).` };
}
