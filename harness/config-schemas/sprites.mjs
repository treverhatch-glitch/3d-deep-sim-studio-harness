/**
 * harness/config-schemas/sprites.mjs — studio/game.json `sprites`: how frames become one sheet
 * (harness/pipelines/asset/sprite-sheet.mjs).
 *   sprites.extrudePx    how many pixels each frame's edge is drawn outward (2): what smooth sampling reads past the edge
 *   sprites.paddingPx    clear pixels between one frame's drawn-out edge and the next one's (2)
 *   sprites.powerOfTwo   true: the sheet's sides are powers of two. Else they are multiples of 4, as block compression needs
 * A new value is used the next time a sheet is stamped; it makes no finished sheet stale.
 */
const isObj = (v) => Boolean(v) && typeof v === 'object' && !Array.isArray(v);
const said = (v) => String(JSON.stringify(v)).slice(0, 60);
const whole = (min, max) => [(v) => Number.isInteger(v) && v >= min && v <= max, `a whole number from ${min} to ${max}`];
const RULES = { extrudePx: whole(1, 16), paddingPx: whole(0, 64), powerOfTwo: [(v) => typeof v === 'boolean', 'true or false'] };
const DEFAULTS = Object.freeze({ extrudePx: 2, paddingPx: 2, powerOfTwo: false });

function problems(cfg) {
  const s = cfg?.sprites;
  if (s === undefined) return [];
  if (!isObj(s)) return [`sprites ${said(s)} is not an object`];
  return Object.entries(s).filter(([k]) => !k.startsWith('_')).flatMap(([k, v]) => {
    if (!Object.hasOwn(RULES, k)) return [`sprites.${k} is not a known key (${Object.keys(RULES).join(', ')})`];
    return RULES[k][0](v) ? [] : [`sprites.${k} ${said(v)} is not ${RULES[k][1]}`];
  });
}

/** The settings in force for a game: { extrudePx, paddingPx, powerOfTwo }. */
export const spriteSettings = (game) => Object.fromEntries(Object.keys(DEFAULTS).map((k) => [k, game?.sprites?.[k] ?? DEFAULTS[k]]));

export default { id: 'sprites', keys: ['sprites'], starterDefaults: { sprites: { ...DEFAULTS } }, validate: problems };
