/**
 * harness/pipelines/unity-validation/core.mjs — the checks of one lane's project text that need no editor, for every lane
 * and with no setting (harness/lane-checks.mjs runLaneChecks calls it before the engine's own preLand and laneChecks).
 * The compile search, the rules check and the land run come after it in the train. Engine-agnostic: an adapter says
 * which projects a lane touches and runs the checkers.
 *   validateLane({ repo, target, head, base, paths, task, root, scratch }, o)
 * Only what the lane changed blocks it: a problem in a file it changed, or one its merge base does not have. An older
 * problem is a warning. All stages run and every problem is reported in one pass.
 * -> { ok, why, warnings, record }, or { ok: true, skipped: why }, or { error } (a check could not run: nobody's red).
 */
import { definePipeline, runPipelineSync } from '../run.mjs';
import { groupsStage, withOutputs } from '../outputs.mjs';
import { pipelineAdapters } from '../../engines/pipelines.mjs';

/** Asked for when a lane is judged, not when this file loads: an adapter may be loading it. */
const adapters = () => Object.values(pipelineAdapters('validation'));
const SHOWN = 12;

/** One stage: `check` gives { problems, warnings } for each project the lane touches; `applies` says true, or why not. */
const stage = (id, check, applies = null) => ({ id, ...(applies ? { applies: (c) => {
  const not = c.projects.map((p) => c.adapter[applies](c, p)).filter((x) => x !== true);
  return not.length < c.projects.length || not.join('; ');
} } : {}), run: (c) => {
  const found = c.projects.map((p) => c.adapter[check](c, p));
  const problems = found.flatMap((f) => f.problems);
  const warn = found.flatMap((f) => f.warnings);
  const more = problems.length > SHOWN ? `\n  and ${problems.length - SHOWN} more` : '';
  return { ok: !problems.length, why: problems.slice(0, SHOWN).join('\n  ') + more, ...(warn.length ? { warn: warn.slice(0, SHOWN) } : {}),
    data: { problems: problems.length, warnings: warn.length,
      judgedBy: found.map((f) => f.judgedBy).filter(Boolean).join() || undefined } };
} });

const pipeline = definePipeline({ domain: 'unity-validation', collect: true,
  stages: withOutputs('unity-validation', [stage('static', 'staticStage'), stage('csharp', 'csharpText'),
    stage('system-lanes', 'systemLanes'), groupsStage(), stage('art-catalog', 'artCatalog'), stage('sound', 'sounds'),
    stage('play-statics', 'playStatics'), stage('text-assets', 'textAssets'),
    stage('saves', 'saves'), stage('l10n', 'l10n'), stage('release-text', 'releaseText'), stage('packages', 'packages'),
    stage('editor', 'editorValidators', 'editorApplies')], (c) => c.paths) });

/** o: { by, emit, checkOnly (a run by hand: no record, no event) }. */
export function validateLane(lane, { by = 'train', emit, checkOnly = false } = {}) {
  const found = adapters().map((adapter) => ({ adapter, ...adapter.projectsOf(lane) }));
  const hit = found.find((x) => x.projects?.length);
  if (found.some((x) => x.error)) return { error: found.find((x) => x.error).error };
  if (!hit) return { ok: true, skipped: found.map((x) => x.why).join('; ') };
  const ctx = { ...lane, adapter: hit.adapter, projects: hit.projects };
  try {
    const r = runPipelineSync(pipeline, ctx, { key: lane.task || 'lane', root: lane.root, by, checkOnly, ...(emit ? { emit } : {}) });
    const warnings = r.stages.flatMap((s) => s.warn || []);
    const red = r.stages.filter((s) => s.status === 'fail');
    const broke = r.stages.find((s) => s.status === 'error');
    if (!red.length && broke) return { error: `the built-in lane check could not run: ${broke.why}` };
    return { ok: !red.length, why: red.map((s) => s.why).join('\n  '), warnings, record: r.file };
  } finally {
    hit.adapter.cleanup(ctx);
  }
}
