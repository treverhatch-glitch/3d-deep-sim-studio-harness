/**
 * harness/config-schemas/unity-craft.mjs — studio/game.json `dimension` ('2d' | '2.5d' | '3d'; unset is '3d') and
 * `renderPipeline` ('URP' | 'HDRP'; unset takes the one the project pins). Read by craftConfig (harness/engines/unity/craft.mjs).
 */
const DIMENSIONS = ['2d', '2.5d', '3d'];
const PIPELINES = ['URP', 'HDRP'];
const said = (v) => String(JSON.stringify(v)).slice(0, 40);

export default {
  id: 'unity-craft',
  keys: ['dimension', 'renderPipeline'],
  starterDefaults: {},
  validate(cfg) {
    const { dimension: d, renderPipeline: rp } = cfg || {};
    const out = [];
    if (d !== undefined && !DIMENSIONS.includes(d)) out.push(`dimension ${said(d)} is not one of ${DIMENSIONS.join(', ')}`);
    if (rp !== undefined && !PIPELINES.includes(rp)) out.push(`renderPipeline ${said(rp)} is not one of ${PIPELINES.join(', ')}`);
    if (rp === 'HDRP' && (d === '2d' || d === '2.5d')) out.push(`renderPipeline HDRP has no 2D renderer: a ${d} game needs URP`);
    return out;
  },
};
