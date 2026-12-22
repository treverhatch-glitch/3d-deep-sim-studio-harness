/** harness/audio-done.mjs — the old name of task done's audio gate, which is harness/pipelines/audio/core.mjs. */
import { audioAtDone } from './pipelines/audio/core.mjs';

export function audioGateAtDone(target, agent, checkOnly, root) {
  console.error('[audio-done] deprecated: call audioAtDone of harness/pipelines/audio/core.mjs');
  return audioAtDone(target, { agent, checkOnly, root });
}
