/**
 * harness/audio-capture.mjs — evaluate headless Unity WAV captures and snapshot ducking deltas (PR-08B).
 * Uses harness/audio-wav.mjs + harness/audio-measure.mjs (ITU-R BS.1770-5 LUFS and 4x true peak).
 */
import fs from 'node:fs';
import { readWav } from './audio-wav.mjs';
import { measureSound } from './audio-measure.mjs';

const r2 = (x) => (x === null || x === undefined ? null : Math.round(x * 100) / 100);

/** Measure one captured WAV file: { ok, file, lufs, truePeakDb, silent, seconds, sampleRate, channels, problems }. */
export function measureCaptureWav(file, { truePeakMaxDb = -1.0, requireNonSilent = true } = {}) {
  const problems = [];
  if (!fs.existsSync(file)) return { ok: false, file, problems: [`missing capture WAV: ${file}`] };
  let sound;
  try { sound = readWav(fs.readFileSync(file)); } catch (err) {
    return { ok: false, file, problems: [`${file}: unreadable capture WAV (${err.message})`] };
  }
  const m = measureSound(sound);
  if (requireNonSilent && (m.silent || m.lufs === null)) problems.push(`${file}: captured audio is silent`);
  if (m.truePeakDb !== null && m.truePeakDb > truePeakMaxDb) {
    problems.push(`${file}: true peak ${m.truePeakDb} dBTP exceeds ${truePeakMaxDb} dBTP`);
  }
  return {
    ok: problems.length === 0, file, lufs: m.lufs, truePeakDb: m.truePeakDb,
    silent: m.silent, seconds: m.seconds, sampleRate: m.sampleRate, channels: m.channels, problems,
  };
}

/**
 * Evaluate Default vs Duck vs Paused captured WAVs for non-silence, true-peak ceiling, and snapshot ducking deltas.
 * Returns { ok, default, duck, paused, duckDeltaDb, pausedDeltaDb, problems }.
 */
export function verifySnapshotDucking({ defaultWav, duckWav, pausedWav, minDuckDb = 4.0, minPausedDb = 12.0, truePeakMaxDb = -1.0 } = {}) {
  const def = measureCaptureWav(defaultWav, { truePeakMaxDb });
  const duck = duckWav ? measureCaptureWav(duckWav, { truePeakMaxDb }) : null;
  const paused = pausedWav ? measureCaptureWav(pausedWav, { truePeakMaxDb, requireNonSilent: false }) : null;
  const problems = [...def.problems, ...(duck?.problems || []), ...(paused?.problems || [])];
  const deltaTo = (x) => (Number.isFinite(def.lufs) && Number.isFinite(x?.lufs) ? r2(def.lufs - x.lufs) : null);
  const duckDeltaDb = deltaTo(duck);
  const pausedDeltaDb = deltaTo(paused);
  if (duck && (duckDeltaDb === null || duckDeltaDb < minDuckDb)) {
    problems.push(`Duck snapshot attenuation ${duckDeltaDb ?? 'n/a'} dB < required ${minDuckDb} dB`);
  }
  if (paused && Number.isFinite(paused.lufs) && (pausedDeltaDb === null || pausedDeltaDb < minPausedDb)) {
    problems.push(`Paused snapshot attenuation ${pausedDeltaDb ?? 'n/a'} dB < required ${minPausedDb} dB`);
  }
  return { ok: problems.length === 0, default: def, duck, paused, duckDeltaDb, pausedDeltaDb, problems };
}
