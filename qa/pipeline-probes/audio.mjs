/**
 * qa/pipeline-probes/audio.mjs — R9 of the audio row: a real `task done` in a temp studio with no audio settings. Bad: a
 * WAV with runs of samples at full scale (clipped). Good: a clean tone.
 */
import { closeWith, mediaStudio } from './asset.mjs';

/** A 16-bit mono WAV of a 440 Hz tone; gain over 1 clips it. */
export function tone(gain, seconds = 1, rate = 48000) {
  const n = Math.round(seconds * rate);
  const b = Buffer.alloc(44 + n * 2);
  b.write('RIFF', 0, 'latin1');
  b.writeUInt32LE(36 + n * 2, 4);
  b.write('WAVEfmt ', 8, 'latin1');
  b.writeUInt32LE(16, 16);
  b.writeUInt16LE(1, 20);
  b.writeUInt16LE(1, 22);
  b.writeUInt32LE(rate, 24);
  b.writeUInt32LE(rate * 2, 28);
  b.writeUInt16LE(2, 32);
  b.writeUInt16LE(16, 34);
  b.write('data', 36, 'latin1');
  b.writeUInt32LE(n * 2, 40);
  for (let i = 0; i < n; i++) {
    const v = Math.max(-1, Math.min(1, gain * Math.sin((2 * Math.PI * 440 * i) / rate)));
    b.writeInt16LE(Math.round(v * 32767), 44 + i * 2);
  }
  return b;
}

export async function probe({ root }) {
  const s = mediaStudio(root);
  try {
    const bad = closeWith(s, 'audio', 'probe-a', () => s.write('game/sfx/hit.wav', tone(4)));
    const good = closeWith(s, 'audio', 'probe-b', () => s.write('game/sfx/step.wav', tone(0.1)));
    return {
      bad: { ok: bad.out.code !== 0 && /FAIL clipped game\/sfx\/hit\.wav/.test(bad.out.text) && bad.verdict === 'fail', detail: bad.detail },
      good: { ok: good.out.code === 0 && good.verdict === 'pass', detail: good.detail },
    };
  } finally {
    s.end();
  }
}
