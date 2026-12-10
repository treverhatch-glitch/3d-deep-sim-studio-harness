/**
 * harness/speed-say.mjs — 3.70 (g): `npm run engine -- speed <n>` says when the speed starts. A land run reads the stored
 * speed when it starts, so a change takes effect at the next land run; a land run going on keeps its speed.
 */
import { heavyHolders } from './heavy.mjs';
import { readTrainStatus } from './train-status.mjs';

/** The lines to add after a speed was set: [{ text }]; the second names the land run going on, when one is. */
export function speedNotes(root, { engine = 'unity', n } = {}) {
  const lines = [`speed ${n} takes effect at the next land run`];
  let run = null;
  try { run = heavyHolders(root).find((h) => new RegExp(`^${engine} land\\b`).test(String(h.label || ''))) || null; } catch { run = null; }
  if (!run) return lines;
  let train = null;
  try { train = readTrainStatus(root); } catch { train = null; }
  const at = new Date(Number(run.at) || Date.now()).toISOString();
  lines.push(`the land run going on (train ${train?.train || '?'}, started ${at}) keeps its speed`);
  return lines;
}
