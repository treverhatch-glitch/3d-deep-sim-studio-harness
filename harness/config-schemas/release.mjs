/**
 * harness/config-schemas/release.mjs — studio/game.json `release`, the store package (harness/release-package.mjs):
 *   maxSizeMb    the most the packaged game may weigh (4096)
 *   steam        { appId, depotId }: the numbers Steam gave the game; without them no Steam build script is written. For the
 *                preflight (steam-preflight.mjs): cloud { quotaMb, paths }, achievements [ids], liveAi "<guardrails>",
 *                gameplayCapture { file | link, date }
 *   itch         { target }: "user/game" for the itch.io page
 *   shotSize     [width, height] of the store pictures ([1920, 1080])
 *   packageLicences   { "<package id>": "<licence>" } for a code package whose own files do not say its licence
 */
export const RELEASE_DEFAULTS = Object.freeze({ maxSizeMb: 4096, shotSize: Object.freeze([1920, 1080]) });
const isObj = (v) => Boolean(v) && typeof v === 'object' && !Array.isArray(v);
const said = (v) => String(JSON.stringify(v)).slice(0, 60);
const whole = (v) => Number.isInteger(v) && v > 0;
const words = (v) => typeof v === 'string' && v.trim() !== '';
const only = (v, keys) => isObj(v) && Object.keys(v).every((k) => keys.includes(k));
const day = (v) => /^\d{4}-\d\d-\d\d$/.test(v) && !Number.isNaN(Date.parse(v));

/** Why these are not the two numbers Steam gave the game, or ''. */
export function idProblem(steam) {
  if (!whole(steam?.appId) || !whole(steam?.depotId)) return 'appId and depotId are each a whole number over 0';
  return steam.appId === steam.depotId ? `appId and depotId are both ${steam.appId}: a depot has a number of its own` : '';
}

/** The optional keys of release.steam. */
const STEAM = {
  cloud: [(v) => only(v, ['quotaMb', 'paths']) && v.quotaMb > 0 && Array.isArray(v.paths) && v.paths.length > 0 && v.paths.every(words),
    '{ "quotaMb": <number over 0>, "paths": ["<folder>/<pattern>"] }'],
  achievements: [(v) => Array.isArray(v) && v.every((x) => typeof x === 'string' && /^[\w.-]{1,128}$/.test(x)), 'a list of ids'],
  gameplayCapture: [(v) => only(v, ['file', 'link', 'date']) && day(v.date) && words(v.file) !== words(v.link)
    && (v.link === undefined || /^https:\/\/\S+$/.test(v.link)),
  '{ "file": "<path>" or "link": "<https address>", "date": "YYYY-MM-DD" }'],
  liveAi: [words, 'a text that says what guards the content the model makes'],
};

function steamProblems(v) {
  const shape = 'release.steam is { "appId": <number>, "depotId": <number> } and, if wanted, '
    + Object.keys(STEAM).join(', ');
  if (!isObj(v) || !whole(v.appId) || !whole(v.depotId)) return [`release.steam ${said(v)}: ${shape}`];
  if (idProblem(v)) return [`release.steam: ${idProblem(v)}`];
  return Object.entries(v).filter(([k]) => k !== 'appId' && k !== 'depotId').flatMap(([k, x]) => {
    if (!Object.hasOwn(STEAM, k)) return [`release.steam.${k} is not a setting: ${shape}`];
    return STEAM[k][0](x) ? [] : [`release.steam.${k} ${said(x)} is not ${STEAM[k][1]}`];
  });
}
const RULES = {
  maxSizeMb: [(v) => typeof v === 'number' && Number.isFinite(v) && v > 0, 'a number of MB over 0'],
  itch: [(v) => isObj(v) && /^[\w-]+\/[\w-]+$/.test(v.target || '') && Object.keys(v).length === 1, '{ "target": "user/game" }'],
  shotSize: [(v) => Array.isArray(v) && v.length === 2 && v.every((x) => whole(x) && x >= 640 && x <= 7680),
    '[width, height] from 640 to 7680'],
  packageLicences: [(v) => isObj(v) && Object.values(v).every((x) => typeof x === 'string' && x.trim() !== ''),
    '{ "<package id>": "<licence>" }'],
};

export default {
  id: 'release',
  keys: ['release'],
  starterDefaults: {},
  validate(cfg) {
    const r = cfg?.release;
    if (r === undefined) return [];
    if (!isObj(r)) return [`release ${said(r)} is not an object`];
    return Object.entries(r).filter(([k]) => !k.startsWith('_')).flatMap(([k, v]) => {
      if (k === 'steam') return steamProblems(v);
      if (!Object.hasOwn(RULES, k)) return [`release.${k} is not a setting (${Object.keys(RULES).join(', ')}, steam)`];
      return RULES[k][0](v) ? [] : [`release.${k} ${said(v)} is not ${RULES[k][1]}`];
    });
  },
};
