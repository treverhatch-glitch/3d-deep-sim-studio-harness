/**
 * harness/config-schemas/train.mjs — the engine train's settings in studio/game.json: engines.<x>.twoPhase.*,
 * engines.<x>.rules.timedOutTtlMin and stall.*. A bad value is a config problem here, never a silent default.
 */
import { PRE_LAND_PLAY, REVERT_MODES, POST_PLAY, MAX_UNVERIFIED } from '../two-phase-state.mjs';

const isObj = (v) => Boolean(v) && typeof v === 'object' && !Array.isArray(v);
const said = (v) => String(JSON.stringify(v)).slice(0, 40);
const whole = (lo, hi) => (v) => (Number.isInteger(v) && v >= lo && v <= hi ? '' : `a whole number from ${lo} to ${hi}`);
const above = (min) => (v) => (typeof v === 'number' && Number.isFinite(v) && v > min ? '' : `a number above ${min}`);
const atLeast = (min) => (v) => (typeof v === 'number' && Number.isFinite(v) && v >= min ? '' : `a number of ${min} or more`);
const bool = (v) => (typeof v === 'boolean' ? '' : 'true or false');
const oneOf = (list) => (v) => (list.includes(v) ? '' : `one of ${list.join(', ')}`);
const ceiling = (v) => (v === true ? '' : whole(1, MAX_UNVERIFIED)(v));

const TWO_PHASE = {
  on: bool,
  preLandPlay: oneOf(PRE_LAND_PLAY),
  revert: oneOf(REVERT_MODES),
  postPlay: oneOf(POST_PLAY),
  buildOnRed: bool,
  maxUnverified: whole(1, MAX_UNVERIFIED),
  maxUnverifiedLandings: ceiling,
  maxBlockingBisectMin: above(0),
  medianStepMin: above(0),
};
const LADDER = {
  on: bool, step: whole(1, 10), cap: whole(1, MAX_UNVERIFIED), min: whole(1, MAX_UNVERIFIED), maxUnverifiedLandings: ceiling,
};

function check(at, obj, rules) {
  return Object.entries(rules).filter(([k]) => obj[k] !== undefined).flatMap(([k, rule]) => {
    const want = rule(obj[k]);
    return want ? [`${at}.${k} ${said(obj[k])} is not ${want}`] : [];
  });
}

function twoPhaseProblems(at, t) {
  if (t === undefined) return [];
  if (!isObj(t)) return [`${at} ${said(t)} is not an object`];
  const out = check(at, t, TWO_PHASE);
  if (t.ladder === undefined || t.ladder === false) return out;
  if (!isObj(t.ladder)) return [...out, `${at}.ladder ${said(t.ladder)} is not an object or false`];
  return [...out, ...check(`${at}.ladder`, t.ladder, LADDER)];
}

export default {
  id: 'train',
  keys: ['stall', 'engines.*.twoPhase', 'engines.*.rules.timedOutTtlMin'],
  starterDefaults: {},
  validate(cfg) {
    const out = [];
    for (const [x, e] of Object.entries(isObj(cfg?.engines) ? cfg.engines : {})) {
      if (!isObj(e)) continue;
      out.push(...twoPhaseProblems(`engines.${x}.twoPhase`, e.twoPhase));
      if (isObj(e.rules)) out.push(...check(`engines.${x}.rules`, e.rules, { timedOutTtlMin: atLeast(0) }));
    }
    if (cfg?.stall !== undefined && !isObj(cfg.stall)) out.push(`stall ${said(cfg.stall)} is not an object`);
    else if (cfg?.stall) out.push(...check('stall', cfg.stall, { testMaxMin: above(0) }));
    return out;
  },
};
