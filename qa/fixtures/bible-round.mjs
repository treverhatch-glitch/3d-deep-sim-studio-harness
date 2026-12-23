/** qa/fixtures/bible-round.mjs — a whole set of answers for the Game Bible's interview. */
export const ROUND = Object.freeze({
  checklist: {
    direction: 'A calm garden game',
    audience: 'Cozy players on a desktop PC',
    success: 'A demo ten people finish',
    visual: 'Soft low-poly, wet greens',
    feel: 'Slow and tidy',
    coreLoop: 'Plant, water, watch, place',
    playtime: 'Twenty minutes',
    progression: 'Three terraces, one festival',
    systemMap: 'Core and Garden',
    constraints: { reason: 'the budget is set after the demo' },
  },
  systemMap: [
    { id: 'Core', name: 'Game.Core', scope: 'M1', deps: [] },
    { id: 'Garden', name: 'Game.Garden', scope: 'M1', deps: ['Game.Core'] },
  ],
  techProfile: {
    engine: 'unity',
    unityVersion: '6000.0.1f1',
    renderPipeline: 'URP',
    colorSpace: 'Linear',
    targetPlatform: 'Windows Desktop',
    targetFps: 60,
    minSpecGpu: 'RTX 2060',
  },
  majorDecisions: ['audience', 'visual', 'systemMap'].map((item) => ({
    item,
    decision: `The ${item} as written`,
    alternatives: [{ option: 'a larger one', tradeoff: 'twice the work before the first playable' }],
  })),
});
