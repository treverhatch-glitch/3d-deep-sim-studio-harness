/**
 * harness/engine-facts.mjs: engine-specific facts the game-agnostic core asks for by engine name (never by naming one):
 *   corePaths    folders of an engine project whose change needs a reviewer from another model family (core-review.mjs)
 *   techProblems what a version 2 Bible's techProfile lacks for that engine (bible-v2.mjs)
 */
const none = () => [];

function unityTechProblems(tp) {
  const missing = [];
  if (tp.renderPipeline !== 'HDRP' && tp.renderPipeline !== 'URP') {
    missing.push('techProfile.renderPipeline must be exactly "HDRP" or "URP" (never both)');
  }
  if (tp.colorSpace !== 'Linear') missing.push('techProfile.colorSpace must be "Linear"');
  return missing;
}

export const ENGINE_FACTS = Object.freeze({
  godot: { corePaths: [], techProblems: none },
  unity: { corePaths: ['Assets/Core/', 'Assets/Sim/'], techProblems: unityTechProblems },
  unreal: { corePaths: [], techProblems: none },
});

/** Every engine's core folders. */
export const enginesCorePaths = () => Object.values(ENGINE_FACTS).flatMap((f) => f.corePaths);
