/**
 * harness/config-schemas/audio.mjs — studio/game.json `audio`: voiceBudget (voices that may play at once, 1 to 512) and
 * captureDir (the folder holding default.wav, duck.wav and paused.wav, relative to the studio; read by harness/audio-gate.mjs).
 */
const isObj = (v) => Boolean(v) && typeof v === 'object' && !Array.isArray(v);
const said = (v) => String(JSON.stringify(v)).slice(0, 60);
const inside = (p) => typeof p === 'string' && p.trim() !== '' && !/^([\\/]|[A-Za-z]:)/.test(p) && !p.split(/[\\/]/).includes('..');
const RULES = {
  voiceBudget: [(v) => Number.isInteger(v) && v >= 1 && v <= 512, 'a whole number from 1 to 512'],
  captureDir: [inside, 'a folder inside the studio, as a relative path'],
};

export default {
  id: 'audio',
  keys: ['audio'],
  starterDefaults: {},
  validate(cfg) {
    const a = cfg?.audio;
    if (a === undefined) return [];
    if (!isObj(a)) return [`audio ${said(a)} is not an object`];
    return Object.entries(a).filter(([k]) => !k.startsWith('_')).flatMap(([k, v]) => {
      if (!RULES[k]) return [`audio.${k} is not a known key (${Object.keys(RULES).join(', ')})`];
      return RULES[k][0](v) ? [] : [`audio.${k} ${said(v)} is not ${RULES[k][1]}`];
    });
  },
};
