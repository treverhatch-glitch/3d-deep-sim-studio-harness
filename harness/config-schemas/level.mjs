/**
 * harness/config-schemas/level.mjs — studio/game.json `level` and `animation`, read by the level and animation rules
 * (harness/pipelines/unity-validation/adapters/unity-level.mjs, unity-anim.mjs) and their editor twins.
 *   level.view             'top-down' (a player walks on floor tiles) | 'side' (tiles are ground, the rest is air). Unset: top-down
 *                          where the project has no 2D gravity; else only walls block, and nothing is said about falling
 *   animation.sampleRate   the frame rate of every sprite clip. Unset: the clips of one controller share theirs
 *   animation.combatTags   the tags of characters that fight, so whose clips must move a hitbox ('Combat')
 *   animation.codePlayed   [controller path]: the game plays its states by names it builds, so none counts as unreachable
 */
export const COMBAT_TAGS = Object.freeze(['Combat']);
const isObj = (v) => Boolean(v) && typeof v === 'object' && !Array.isArray(v);
const said = (v) => String(JSON.stringify(v)).slice(0, 60);
const texts = (v) => Array.isArray(v) && v.every((x) => typeof x === 'string' && x.trim() !== '');
const RULES = {
  level: { view: [(v) => ['top-down', 'side'].includes(v), 'top-down or side'] },
  animation: { sampleRate: [(v) => typeof v === 'number' && v > 0 && v <= 240, 'a number of frames a second, up to 240'],
    combatTags: [texts, 'a list of tags'], codePlayed: [texts, 'a list of controller paths from the project folder'] },
};

export default {
  id: 'level',
  keys: ['level', 'animation'],
  starterDefaults: {},
  validate(cfg) {
    return Object.entries(RULES).flatMap(([top, rules]) => {
      if (cfg?.[top] === undefined) return [];
      if (!isObj(cfg[top])) return [`${top} ${said(cfg[top])} is not an object`];
      return Object.entries(cfg[top]).filter(([k]) => !k.startsWith('_')).flatMap(([k, v]) => {
        if (!rules[k]) return [`${top}.${k} is not a known key (${Object.keys(rules).join(', ')})`];
        return rules[k][0](v) ? [] : [`${top}.${k} ${said(v)} is not ${rules[k][1]}`];
      });
    });
  },
};
