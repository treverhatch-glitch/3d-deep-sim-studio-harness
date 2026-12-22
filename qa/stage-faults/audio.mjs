/**
 * qa/stage-faults/audio.mjs — one planted fault for each stage of the audio pipeline: task done's audioAtDone, run by node
 * in a temp studio with a copy of the harness, for a started task whose sound files are not committed yet.
 */
import crypto from 'node:crypto';
import { cuesOf, keyOf, spokenHash, wavPathOf } from '../../harness/pipelines/audio/voice/script.mjs';
import { providerOf } from '../../harness/pipelines/audio/voice/providers.mjs';
import { VOICE_DEFAULTS } from '../../harness/config-schemas/voice.mjs';
import { mediaStudio } from '../pipeline-probes/asset.mjs';
import { tone } from '../pipeline-probes/audio.mjs';

/** The stage rows of the record audioAtDone leaves for a task whose change is `files`. */
function rows(root, files) {
  const s = mediaStudio(root);
  try {
    const id = s.add('audio fault', 'fault-a');
    for (const [rel, body] of Object.entries(files)) s.write(rel, Buffer.isBuffer(body) ? body : JSON.stringify(body));
    const code = `const { audioAtDone } = await import('./harness/pipelines/audio/core.mjs');
      audioAtDone({ id: ${JSON.stringify(id)}, role: 'builder' }, { agent: 'fault-a' });`;
    const run = s.node(['--input-type=module', '-e', code]);
    const record = s.record('audio', id);
    if (run.code !== 0 || !record) throw new Error(`no audio record (exit ${run.code}): ${run.text.slice(-600)}`);
    return record.stages;
  } finally {
    s.end();
  }
}

/** A voiced line as the maker leaves it: the script, the bank and the WAV. played: the bytes that are in the WAV now. */
function voiceFiles(played) {
  const made = tone(0.09);
  const provider = providerOf(VOICE_DEFAULTS.provider);
  const character = { characterId: 'guide', [provider.voiceKey]: 'en-voice', [provider.termsKey]: 'own work' };
  const line = { lineId: 'hello', characterId: 'guide', emotion: '', locale: 'en', text: 'Hello there.', systemLane: '' };
  const script = { characters: [character], lines: [line] };
  const entry = { ...line, wavPath: wavPathOf(line), durationMs: 1000, subtitleCues: cuesOf(line.text, 1000),
    sha256: crypto.createHash('sha256').update(made).digest('hex'), spoken: spokenHash(script, line, provider),
    madeBy: { provider: provider.id } };
  const out = VOICE_DEFAULTS.outDir;
  return { [VOICE_DEFAULTS.manifest]: script, [`${out}/bank.json`]: { schema: 1, lines: [entry] },
    [`${out}/${keyOf(line)}.wav`]: played || made };
}

/** A change of one sound with the captured mix beside it; duck: how loud the music is in the Duck snapshot. */
const mix = (duck) => ({
  'game/sfx/step.wav': tone(0.1),
  'studio/audio/bus-targets.json': { truePeakMaxDb: -1,
    snapshots: { Duck: { musicDropMinDb: 4 }, Paused: { gameplayDropMinDb: 12 } } },
  '.studio/audio-captures/default.wav': tone(0.5, 3),
  '.studio/audio-captures/duck.wav': tone(duck, 3),
});

export function faults({ root }) {
  return [
    { stage: 'voice', what: 'a line whose WAV is not the one that was made', says: /is not the file that was made/,
      bad: () => rows(root, voiceFiles(tone(0.09, 1.2))), good: () => rows(root, voiceFiles()) },
    { stage: 'gate', what: 'a clipped sound', says: /clipped game\/sfx\/hit\.wav/,
      bad: () => rows(root, { 'game/sfx/hit.wav': tone(4) }), good: () => rows(root, { 'game/sfx/hit.wav': tone(0.1) }) },
    { stage: 'capture', what: 'a captured mix whose music does not duck', says: /Duck snapshot attenuation/,
      bad: () => rows(root, mix(0.5)), good: () => rows(root, mix(0.1)) },
  ];
}
