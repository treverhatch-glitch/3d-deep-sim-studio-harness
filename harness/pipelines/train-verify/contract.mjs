/**
 * harness/pipelines/train-verify/contract.mjs — what a land script says about the quarantine hint, stage by stage. Pure.
 *   [land-contract] honours: quarantine=yes              every stage of the run
 *   [land-contract] v1 honours: quarantine=no stage=play one stage; the last line about a stage counts
 * The names are judged by the harness in any case (core.mjs); a "no" is a contract FAIL people are told of.
 */
const LINE = /^\[land-contract\][ \t]+(?:v\d+[ \t]+)?honours:[ \t]*(.*?)[ \t]*$/;

/** { <stage> | all: true | false } from a run's output, or null when no line names the quarantine. */
export function quarantineHonours(text) {
  const out = {};
  for (const l of String(text || '').split(/\r?\n/)) {
    const said = LINE.exec(l)?.[1];
    const q = /\bquarantine=(yes|no)\b/i.exec(said || '')?.[1];
    if (q) out[/\bstage=([\w-]+)/i.exec(said)?.[1]?.toLowerCase() || 'all'] = q.toLowerCase() === 'yes';
  }
  return Object.keys(out).length ? out : null;
}
