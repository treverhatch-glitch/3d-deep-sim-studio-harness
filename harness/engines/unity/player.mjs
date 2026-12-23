/** harness/engines/unity/player.mjs — a built Unity player: the smoke run and the pictures, for harness/engines/player.mjs. */
import { captureReportPath, loadShotList, runUnityCapture } from './capture.mjs';
import { canClip, clip, needsEditor } from './dev-player.mjs';
import { BUILD_INFO, runUnitySmoke } from './smoke.mjs';

export const player = Object.freeze({
  smoke: { run: runUnitySmoke, infoFile: BUILD_INFO },
  fast: { can: canClip, clip, needsEditor },
  capture: { run: runUnityCapture, shots: loadShotList, reportPath: captureReportPath },
});
