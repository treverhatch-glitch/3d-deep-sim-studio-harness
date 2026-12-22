/**
 * harness/config-schemas/overseer.mjs — studio/game.json `overseer`.
 *   askAfterMin   an agent's ask to the Producer with no answer after this many minutes goes to the Studio Status, naming the
 *                 overseer (harness/ask-escalate.mjs)
 */
import path from 'node:path';
import { readJson } from '../fsafe.mjs';

export const OVERSEER_DEFAULTS = Object.freeze({ askAfterMin: 30 });
const RANGE = { askAfterMin: [5, 1440] };

const isObj = (v) => Boolean(v) && typeof v === 'object' && !Array.isArray(v);
const said = (v) => String(JSON.stringify(v)).slice(0, 40);
const fits = (v, [lo, hi]) => typeof v === 'number' && v >= lo && v <= hi;

/** overseer.* of a studio, laid over the defaults. A value out of range is a config error (validate) and is not used. */
export function overseerSettings(root) {
  const o = readJson(path.join(root, 'studio', 'game.json'), null)?.overseer;
  return Object.fromEntries(Object.entries(OVERSEER_DEFAULTS).map(([k, d]) => [k, isObj(o) && fits(o[k], RANGE[k]) ? o[k] : d]));
}

export default {
  id: 'overseer',
  keys: ['overseer'],
  starterDefaults: {},
  validate(cfg) {
    const o = cfg?.overseer;
    if (o === undefined) return [];
    if (!isObj(o)) return [`overseer ${said(o)} is not an object`];
    const odd = Object.keys(o).filter((k) => !k.startsWith('_') && !(k in RANGE));
    return [...odd.map((k) => `overseer.${k} is not a setting (${Object.keys(RANGE).join(', ')})`),
      ...Object.entries(RANGE).filter(([k, r]) => o[k] !== undefined && !fits(o[k], r))
        .map(([k, [lo, hi]]) => `overseer.${k} ${said(o[k])} is not a number from ${lo} to ${hi}`)];
  },
};
