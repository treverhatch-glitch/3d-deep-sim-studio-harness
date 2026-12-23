/**
 * harness/config-schemas/visual.mjs — studio/game.json `visual`: goldenDir and presets (paths),
 *   styleDna "enforce" makes a finding against studio/style-dna.json a failure ("warn": a warning)
 *   smoke { press (buttons from the first screen into the game), keys, bootSec (30), timeoutSec (120) }   engines/unity/smoke.mjs
 * Only a value of the wrong kind is a problem: other features keep keys of their own under `visual`.
 */
const isObj = (v) => Boolean(v) && typeof v === 'object' && !Array.isArray(v);
const said = (v) => String(JSON.stringify(v)).slice(0, 60);
const text = [(v) => typeof v === 'string', 'a text'];
const object = [isObj, 'an object'];
const texts = [(v) => Array.isArray(v) && v.every((x) => typeof x === 'string' && x.trim()), 'a list of names'];
const between = (lo, hi) => [(v) => typeof v === 'number' && v >= lo && v <= hi, `a number from ${lo} to ${hi}`];
const RULES = { goldenDir: text, presets: text, smoke: object, styleDna: [(v) => v === 'warn' || v === 'enforce', '"warn" or "enforce"'] };
const SMOKE = { press: texts, keys: texts, bootSec: between(1, 600), timeoutSec: between(10, 1800) };

const wrong = (at, o, rules) => Object.entries(rules).filter(([k, [ok]]) => o[k] !== undefined && !ok(o[k]))
  .map(([k, [, want]]) => `${at}.${k} ${said(o[k])} is not ${want}`);
/** These two blocks belong to one reader each, so an unknown key is a typing error. */
const strict = (at, o, rules) => [...wrong(at, o, rules), ...Object.keys(o).filter((k) => !k.startsWith('_') && !rules[k])
  .map((k) => `${at}.${k} is not a known key (${Object.keys(rules).join(', ')})`)];

export default {
  id: 'visual',
  keys: ['visual'],
  starterDefaults: {},
  validate(cfg) {
    const v = cfg?.visual;
    if (v === undefined) return [];
    if (!isObj(v)) return [`visual ${said(v)} is not an object`];
    return [...wrong('visual', v, RULES), ...(isObj(v.smoke) ? strict('visual.smoke', v.smoke, SMOKE) : [])];
  },
};
