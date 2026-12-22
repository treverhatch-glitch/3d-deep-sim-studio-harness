/**
 * harness/config-schemas/voice.mjs — studio/game.json `voice` (harness/pipelines/audio/voice/, docs/AUDIO-AND-NARRATIVE.md):
 *   provider   who speaks the lines: one of VOICE_PROVIDERS. Another one makes every line again under the same line ids
 *   command    the local speech program when it is not on PATH under its own name (a path; .mjs runs with this Node)
 *   manifest   the script: characters and lines
 *   outDir     where the WAVs and bank.json go. A game engine loads them from here, so it is inside the game's project
 */
export const VOICE_PROVIDERS = Object.freeze(['local-piper', 'local-kokoro', 'elevenlabs']);
export const VOICE_DEFAULTS = Object.freeze({ provider: 'local-piper', command: null, manifest: 'studio/voice-manifest.json',
  outDir: 'assets/voice' });

const isObj = (v) => Boolean(v) && typeof v === 'object' && !Array.isArray(v);
const said = (v) => String(JSON.stringify(v)).slice(0, 60);
const inside = (p) => typeof p === 'string' && /^[\w@. -]+(\/[\w@. -]+)*$/.test(p) && !p.split('/').some((x) => /^\.+$/.test(x));
const RULES = {
  provider: [(v) => VOICE_PROVIDERS.includes(v), `one of ${VOICE_PROVIDERS.join(', ')}`],
  command: [(v) => v === null || (typeof v === 'string' && v.trim() !== ''), 'a program'],
  manifest: [(v) => inside(v) && v.endsWith('.json'), 'a .json file inside the studio, as a relative path with forward slashes'],
  outDir: [inside, 'a folder inside the studio, as a relative path with forward slashes'],
};

/** The settings in force, with `problems`: a caller stops on any, so a value that breaks its rule is never used. */
export function voiceConfig(game) {
  const own = isObj(game?.voice) ? game.voice : {};
  return { ...VOICE_DEFAULTS, ...Object.fromEntries(Object.entries(own).filter(([k]) => RULES[k])), problems: problemsOf(game) };
}

function problemsOf(cfg) {
  const v = cfg?.voice;
  if (v === undefined) return [];
  if (!isObj(v)) return [`voice ${said(v)} is not an object`];
  return Object.entries(v).filter(([k]) => !k.startsWith('_')).flatMap(([k, x]) => {
    if (!RULES[k]) return [`voice.${k} is not a known key (${Object.keys(RULES).join(', ')})`];
    return RULES[k][0](x) ? [] : [`voice.${k} ${said(x)} is not ${RULES[k][1]}`];
  });
}

export default { id: 'voice', keys: ['voice'], starterDefaults: {}, validate: problemsOf };
