/** harness/engines/unity/editor.mjs — running Unity (and the .NET simulation beside it), for harness/engines/editor.mjs. */
import { craftConfig, liveEditorDrift, unityStaticStage } from './craft.mjs';
import { GATE_LIMIT_MIN } from './run.mjs';
import { build, dotnetBin, editModePlan, projectVersion, runSim, runUnityTests, simPurity, unityAllowEmpty } from './unity.mjs';
import { runValidatorBatchSync } from './validator-batch.mjs';
import { warmEditor } from './warm-tests.mjs';

export const editor = Object.freeze({
  version: projectVersion,
  dotnet: dotnetBin,
  sim: runSim,
  tests: { run: runUnityTests, plan: editModePlan, allowEmpty: unityAllowEmpty },
  build,
  statics: { stage: unityStaticStage, config: craftConfig, purity: simPurity, drift: liveEditorDrift },
  validators: runValidatorBatchSync,
  limitMin: GATE_LIMIT_MIN,
  service: () => import('./editor-service.mjs'),
  warm: warmEditor,
});
