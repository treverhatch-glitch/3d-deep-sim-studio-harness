const always = (type) => () => ({ type });

export const scenarios = {
  'start-to-win': { seed: 1, maxTicks: 200, policy: (state, tick) => ({ type: tick % 2 ? 'wheat' : 'berries' }), expect: 'won' },
};
export const balance = { strategies: { wheat: always('wheat'), berries: always('berries') } };
