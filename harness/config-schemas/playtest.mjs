/**
 * harness/config-schemas/playtest.mjs — studio/game.json `engines.<x>.playtest.aiPlaytest`, the daily AI playtest of the
 * promoted build (harness/ai-playtest.mjs; it runs from the nightly tick when playtest.nightly is on):
 * enabled (true turns it on), durationMin (20), seed (1), persona 'red' | 'blue' (red), start (the first start mode of
 * studio/playthrough.json), script (a JSON list of { "cmd": ... } and { "waitSec": n } steps, played round and round;
 * unset: the run only looks), uploadDir (a folder the report and shots are copied to), and launch (unset: the launch of
 * studio/playthrough.json): it must hold {exe}, {box} and {log}. The Unity template's player takes
 *   {exe} -studioBridge {box} -studioBridgeMode red -studioBridgeStart {start} -logFile {log}
 */
const isObj = (v) => Boolean(v) && typeof v === 'object' && !Array.isArray(v);
const said = (v) => String(JSON.stringify(v)).slice(0, 60);
const text = (v) => typeof v === 'string' && v.trim() !== '';
const RULES = {
  enabled: [(v) => typeof v === 'boolean', 'true or false'],
  durationMin: [(v) => typeof v === 'number' && v > 0 && v <= 240, 'a number of minutes over 0, at most 240'],
  seed: [(v) => Number.isInteger(v) && v >= 0, 'a whole number of 0 or more'],
  persona: [(v) => v === 'red' || v === 'blue', "'red' or 'blue'"],
  start: [text, 'a start mode'],
  script: [text, 'the path of a JSON file'],
  uploadDir: [text, 'a folder'],
  launch: [(v) => text(v) && ['{exe}', '{box}', '{log}'].every((k) => v.includes(k)), 'a command with {exe}, {box} and {log}'],
};

/** What is wrong with one aiPlaytest block: [text]. */
export function aiPlaytestProblems(a) {
  if (a === undefined || a === null || a === false) return [];
  if (!isObj(a)) return [`aiPlaytest ${said(a)} is not an object`];
  return Object.entries(a).filter(([k]) => !k.startsWith('_')).flatMap(([k, v]) => {
    if (!RULES[k]) return [`aiPlaytest.${k} is not a known key (${Object.keys(RULES).join(', ')})`];
    return RULES[k][0](v) ? [] : [`aiPlaytest.${k} ${said(v)} is not ${RULES[k][1]}`];
  });
}

export default {
  id: 'playtest',
  keys: ['engines.*.playtest.aiPlaytest'],
  starterDefaults: {},
  validate(cfg) {
    return Object.entries(isObj(cfg?.engines) ? cfg.engines : {})
      .flatMap(([e, c]) => aiPlaytestProblems(c?.playtest?.aiPlaytest).map((p) => `engines.${e}.playtest.${p}`));
  },
};
