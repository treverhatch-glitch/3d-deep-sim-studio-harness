/**
 * harness/unity-craft.mjs — Unity single-pipeline lock (URP XOR HDRP), Linear color space, and Day-0 budget checks (PR-08).
 */
import fs from 'node:fs';
import path from 'node:path';

export const URP_PKG = 'com.unity.render-pipelines.universal';
export const HDRP_PKG = 'com.unity.render-pipelines.high-definition';
export const EXPECTED_RP_VERSION = '17.6.0';

export const DEFAULT_VISUAL_BUDGETS = Object.freeze({
  URP: Object.freeze({ p95FrameMs: 16.6, drawCalls: 1500, textureVramMB: 2048 }),
  HDRP: Object.freeze({ p95FrameMs: 16.6, drawCalls: 2500, textureVramMB: 4096 }),
});

const readText = (f) => { try { return fs.readFileSync(f, 'utf8'); } catch { return null; } };

/** Check Packages/manifest.json single-pipeline lock (URP ^ HDRP) and ProjectSettings.asset Linear color space. */
export function checkUnityManifestAndColorSpace(unityDir, { expectedPipeline = null } = {}) {
  const problems = [];
  const mfPath = path.join(unityDir, 'Packages', 'manifest.json');
  const mfText = readText(mfPath);
  let pipeline = 'none';
  if (!mfText) {
    problems.push('Packages/manifest.json is missing');
  } else {
    let deps = {};
    try { deps = JSON.parse(mfText)?.dependencies || {}; } catch {
      problems.push('Packages/manifest.json is not valid JSON');
    }
    const hasUrp = Boolean(deps[URP_PKG]);
    const hasHdrp = Boolean(deps[HDRP_PKG]);
    if (hasUrp && hasHdrp) {
      pipeline = 'both';
      problems.push(`Packages/manifest.json pins both ${URP_PKG} and ${HDRP_PKG} (single-pipeline lock violated)`);
    } else if (!hasUrp && !hasHdrp) {
      pipeline = 'none';
      problems.push(`Packages/manifest.json pins neither ${URP_PKG} nor ${HDRP_PKG} (single-pipeline lock violated)`);
    } else {
      pipeline = hasUrp ? 'URP' : 'HDRP';
    }
    if (expectedPipeline && pipeline !== 'none' && pipeline !== 'both'
        && String(expectedPipeline).toUpperCase() !== pipeline) {
      problems.push(`Packages/manifest.json pipeline (${pipeline}) disagrees with expected renderPipeline (${expectedPipeline})`);
    }
  }
  const psPath = path.join(unityDir, 'ProjectSettings', 'ProjectSettings.asset');
  const psText = readText(psPath);
  let colorSpace = 'unknown';
  if (!psText) {
    problems.push('ProjectSettings/ProjectSettings.asset is missing');
  } else {
    const m = psText.match(/^\s*m_ActiveColorSpace:\s*(\d+)/m);
    if (!m || Number(m[1]) !== 1) {
      colorSpace = m && Number(m[1]) === 0 ? 'Gamma' : 'unset (defaults to Gamma)';
      problems.push(`ProjectSettings/ProjectSettings.asset color space is ${colorSpace}: set m_ActiveColorSpace: 1 (Linear)`);
    } else {
      colorSpace = 'Linear';
    }
  }
  return { ok: problems.length === 0, pipeline, colorSpace, problems };
}
