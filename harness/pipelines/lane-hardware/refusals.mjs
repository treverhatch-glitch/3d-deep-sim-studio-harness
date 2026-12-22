/**
 * harness/pipelines/lane-hardware/refusals.mjs — how a gate that is asked many times a minute reports. The session
 * admission (./core.mjs) and the kickoff guard (../config-kickoff/core.mjs) run their stages through judge(): an allow
 * writes nothing; a refusal writes its record and one event, and says nothing again while the same stage refuses for
 * the same reason within REPEAT_MS (a waiting job asks every two seconds, the supervisor every minute).
 */
import { REPO_ROOT } from '../../event.mjs';
import { definePipeline, readRecord, runPipelineSync } from '../run.mjs';

export const REPEAT_MS = 30 * 60000;
const told = new Map(); // what this process has said, so that a record that cannot be written is no flood of events

/** What was refused, without the figures: "low_ram: 2.1 GB of ..." and "low_ram: 2.3 GB of ..." are one refusal. */
const codeOf = (failures) => failures.map((f) => `${f.stage}|${String(f.why).split(':')[0].replace(/\d+(\.\d+)?/g, '#')}`).join(';');

/** The stages of a finished run as a pipeline that gives the same answers: the record is of the decision, not of a second reading. */
const replayOf = (pipeline, stages) => definePipeline({ domain: pipeline.domain, collect: pipeline.collect, stages: stages.map((s) => ({
  id: s.id,
  applies: () => (s.status === 'skip' ? s.why : true),
  run: () => ({ ok: s.status === 'pass', why: s.why, ...(s.warn ? { warn: s.warn } : {}), ...(s.data === undefined ? {} : { data: s.data }) }),
})) });

/**
 * Runs the pipeline now and reports a new refusal. o: { key, root, now, emit, silent (a dry run, or a wait that is no
 * refusal: true, or a function of the run) }. The run's result, as runPipelineSync gives it.
 */
export function judge(pipeline, ctx, { key, root = REPO_ROOT, now = Date.now(), emit, silent = false } = {}) {
  const at = { key, root: root === REPO_ROOT ? null : root };
  const r = runPipelineSync(pipeline, ctx, { ...at, checkOnly: true });
  if (r.ok || (typeof silent === 'function' ? silent(r) : silent)) return r;
  const id = `${root}|${pipeline.domain}|${key}`;
  const code = codeOf(r.failures);
  const kept = readRecord(pipeline.domain, key, at);
  const last = told.get(id) || (kept?.verdict === 'fail' ? { code: codeOf(kept.failures || []), at: Date.parse(kept.at) } : null);
  if (last?.code === code && now - last.at < REPEAT_MS && now >= last.at) return r;
  told.set(id, { code, at: now });
  return runPipelineSync(replayOf(pipeline, r.stages), { task: ctx.task }, { ...at, emit, now: () => now });
}

/** The first refusal of a run: { stage, why, data }, or null. */
export function refusalOf(r) {
  const s = r.stages.find((x) => x.status === 'fail' || x.status === 'error');
  return s ? { stage: s.id, why: s.why, data: s.data || {} } : null;
}
