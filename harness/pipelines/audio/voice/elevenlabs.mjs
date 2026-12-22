/**
 * harness/pipelines/audio/voice/elevenlabs.mjs — the paid provider, with the interface of ./local-tts.mjs. It is used only
 * when studio/game.json (the owner's) says voice.provider "elevenlabs", and this file opens no connection: whoever funds
 * it gives synth a `send`. Until then `available` says so, and the stage is a skip.
 *   send({ url, method, headers, body }) -> { ok, status, bytes (Buffer), why }      it adds the key; none is read here
 */
import fs from 'node:fs';
import { writeWav } from '../../../audio-wav.mjs';

const RATE = 24000;
const MODEL = 'eleven_multilingual_v2';

/** The request for one line. Its answer is 16-bit mono PCM without a header. */
function requestOf({ text, voice, rate }) {
  const url = `https://api.elevenlabs.io/v1/text-to-speech/${encodeURIComponent(voice)}?output_format=pcm_${RATE}`;
  return { url, method: 'POST', headers: { 'content-type': 'application/json' },
    // The service takes a speed from 0.7 to 1.2.
    body: JSON.stringify({ text: text.trim(), model_id: MODEL, voice_settings: { speed: Math.min(1.2, Math.max(0.7, rate)) } }) };
}

const elevenlabs = Object.freeze({ id: 'elevenlabs', voiceKey: 'elevenLabsVoiceId', termsKey: 'elevenLabsTerms',
  available: ({ send = null }) => (send ? { ok: true }
    : { ok: false, why: 'elevenlabs costs money for each line and no connection to it is set up in this studio' }),
  async synth({ text, voice, rate, out, send = null }) {
    if (!send) return { ok: false, why: 'no connection to elevenlabs is set up' };
    const r = await send(requestOf({ text, voice, rate }));
    if (!r?.ok || !r.bytes?.length) {
      return { ok: false, why: `elevenlabs answered ${r?.status ?? 'nothing'}: ${r?.why || 'no sound in it'}` };
    }
    const samples = Float32Array.from({ length: r.bytes.length >> 1 }, (_, i) => r.bytes.readInt16LE(i * 2) / 32768);
    fs.writeFileSync(out, writeWav({ sampleRate: RATE, data: [samples] }));
    return { ok: true };
  } });

export const paidVoices = () => [elevenlabs];
