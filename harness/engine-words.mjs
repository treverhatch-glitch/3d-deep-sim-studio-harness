/**
 * harness/engine-words.mjs: the one wording of an engine pass's hand-in and of its target merge (pure strings; the
 * names are re-exported by harness/engine-tracks.mjs).
 */
/** The hand-in of an engine pass: the one wording the Claude note and an aider session's brief both use. */
export const engineHandIn = (task, agent = null) => `npm run task -- done ${task} --agent ${agent || '<you>'} --train`;
export const targetMergeCommand = (task) => `npm run engine -- merge ${task}`;
export const targetMergeMessage = (target, rec, task) => `Merge ${target} into ${rec?.branch || task} (engine pass ${task})`;
