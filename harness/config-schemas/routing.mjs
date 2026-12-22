/**
 * harness/config-schemas/routing.mjs — studio/game.json `routing.claudeGeneration`: the default Claude pools
 * (harness/model-pools.mjs) run the Claude 5.6 ladder of harness/model-tiers.mjs, unset or "5.6"; "5.5" puts them back
 * on the 5.5 models. A model that studio/models.json names itself always wins.
 */
import { GENERATIONS } from '../model-tiers.mjs';

export default {
  id: 'routing',
  keys: ['routing.claudeGeneration'],
  starterDefaults: { routing: { claudeGeneration: '5.6' } },
  validate(cfg) {
    const v = cfg?.routing?.claudeGeneration;
    if (v === undefined || GENERATIONS.includes(v)) return [];
    const said = String(JSON.stringify(v)).slice(0, 40);
    return [`routing.claudeGeneration ${said} is not one of ${GENERATIONS.map((g) => `"${g}"`).join(', ')}`];
  },
};
