/**
 * harness/play-tiers.mjs: which graphics tier a playthrough needs, from the paths a diff changes (pure). 'headless' (no
 * GPU rendering) when every changed path is pure simulation, economy, AI or save code; 'full' only when a path touches
 * shaders, lighting, materials, meshes, VFX or post-processing (or the caller asks for visual QA); 'dev' (stripped,
 * low-resolution, low-VRAM graphics) otherwise. The path classes are regex lists in engines.<x>.play.tiers { headless,
 * full }; what a tier means to the engine (flags, quality profile) is engines.<x>.playTiers, sent to the land script as the
 * run hint run.playTier. play.tiers false: no tier and no hint.
 */

/** The default `full` paths: shader, material, mesh, VFX and lighting file extensions of common engines and tools. */
export const DEFAULT_FULL = Object.freeze([
  '\\.(shader|hlsl|glsl|cginc|compute|shadergraph|shadersubgraph|gdshader|gdshaderinc|usf|ush|wgsl|frag|vert|fx)$',
  '\\.(mat|material|mtl)$',
  '\\.(fbx|obj|gltf|glb|blend|dae|3ds|mesh)$',
  '\\.(vfx|vfxgraph|particle)$',
  '\\.(lighting|lightmap)$',
]);
export const TIERS = Object.freeze(['headless', 'dev', 'full']);

const list = (v) => (Array.isArray(v) ? v : []).filter((x) => typeof x === 'string' && x.trim()).map((x) => x.trim());

/** engines.<x>.play.tiers, checked: null when switched off (false), else { headless, full, bad } as compiled regexes. */
export function tiersConfig(cfg = {}) {
  const t = cfg?.play && typeof cfg.play === 'object' ? cfg.play.tiers : undefined;
  if (t === false) return null;
  const o = t && typeof t === 'object' && !Array.isArray(t) ? t : {};
  const bad = [];
  const compile = (xs) => xs.map((s) => { try { return new RegExp(s, 'i'); } catch { bad.push(s); return null; } }).filter(Boolean);
  const full = compile(o.full === undefined ? [...DEFAULT_FULL] : list(o.full));
  const headless = compile(list(o.headless));
  return { headless, full, bad };
}

/**
 * The tier of a playthrough: { tier, why, bad? } or null with play.tiers false. changed: repo paths (null: not known);
 * visual: a visual-QA run asks for 'full'. A path in both lists is 'full'; with no headless list nothing is headless.
 */
export function playTier({ changed = [], cfg = {}, visual = false } = {}) {
  const t = tiersConfig(cfg);
  if (!t) return null;
  const more = t.bad.length ? { bad: t.bad } : {};
  if (visual) return { tier: 'full', why: 'a visual QA run asks for full graphics', ...more };
  if (!Array.isArray(changed)) return { tier: 'dev', why: 'the changed paths are not known: dev graphics', ...more };
  const paths = [...new Set(changed.map((p) => String(p || '').replace(/\\/g, '/')).filter(Boolean))];
  if (!paths.length) return { tier: 'dev', why: 'no changed path: dev graphics', ...more };
  const visualPaths = paths.filter((p) => t.full.some((re) => re.test(p)));
  if (visualPaths.length) {
    const say = `${visualPaths.slice(0, 3).join(', ')}${visualPaths.length > 3 ? ', ...' : ''}`;
    return { tier: 'full', why: `${visualPaths.length} changed path(s) touch rendering (play.tiers.full): ${say}`, ...more };
  }
  if (t.headless.length && paths.every((p) => t.headless.some((re) => re.test(p)))) {
    const why = `every changed path (${paths.length}) is simulation code (play.tiers.headless): no GPU rendering`;
    return { tier: 'headless', why, ...more };
  }
  const other = t.headless.length ? paths.filter((p) => !t.headless.some((re) => re.test(p))) : paths;
  return { tier: 'dev', why: `${other.length} changed path(s) are neither simulation-only nor rendering: dev graphics`, ...more };
}

/** A Play selection (engine-rules playSelection) with its tier added: { ...selection, tier, tierWhy }; unchanged when off. */
export function withTier(selection, { changed = [], cfg = {}, visual = false } = {}) {
  const t = playTier({ changed, cfg, visual });
  if (!t || !selection || typeof selection !== 'object') return selection;
  return { ...selection, tier: t.tier, tierWhy: t.why };
}

/**
 * The run hint for the land script: { playTier: { tier, why, ...engines.<x>.playTiers[tier] } }, or {} when play.tiers is
 * false or the selection has no tier. The engine's mapping (CLI flags, quality profile) is the studio's.
 */
export function tierRunHint(selection, cfg = {}) {
  if (!selection?.tier || !TIERS.includes(selection.tier) || tiersConfig(cfg) === null) return {};
  const map = cfg?.playTiers && typeof cfg.playTiers === 'object' ? cfg.playTiers[selection.tier] : null;
  const profile = map && typeof map === 'object' && !Array.isArray(map) ? map : {};
  return { playTier: { ...profile, tier: selection.tier, why: selection.tierWhy || '' } };
}
