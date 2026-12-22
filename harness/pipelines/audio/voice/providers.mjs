/** harness/pipelines/audio/voice/providers.mjs — who may speak a line, by the id in studio/game.json voice.provider. */
import { paidVoices } from './elevenlabs.mjs';
import { localVoices } from './local-tts.mjs';

/** The provider with this id; undefined for an id that is none (config-schemas/voice.mjs refuses it before). */
export function providerOf(id) {
  return [...localVoices(), ...paidVoices()].find((p) => p.id === id);
}
