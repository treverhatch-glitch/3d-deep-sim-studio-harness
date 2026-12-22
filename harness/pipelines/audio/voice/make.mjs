/**
 * harness/pipelines/audio/voice/make.mjs — the maker of the voice stage: each line of the script that has no WAV, or one
 * that is out of date, is spoken by the provider, brought to 48 kHz 16-bit mono at the voice category's loudness, judged
 * by the audio gate with its warnings as failures, and written with its bank entry. Only then does an old WAV go.
 *   makeVoice({ root, only, force, env, options, record }) -> { ok, skipped, why, made, kept, failed: [{ line, why }], removed }
 * options go to the provider (a paid one's `send`). record(rel, line, credit) puts a file in the asset ledger.
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { audioConfig, categoryOf, judge } from '../../../audio-gate.mjs';
import { fixSound } from '../../../audio-fix.mjs';
import { measureSound } from '../../../audio-measure.mjs';
import { readWav, writeWav } from '../../../audio-wav.mjs';
import { tempPath, renameWithRetry, writeJson } from '../../../fsafe.mjs';
import { sha256File, sha256Hex } from '../../../helpers.mjs';
import { providerOf } from './providers.mjs';
import { cuesOf, keyOf, readFileJson, scriptProblems, speakerOf, spokenHash, voicePlaces, wavPathOf } from './script.mjs';

export const VOICE_RATE = 48000;
const LOBES = 16;

/** One channel at a new rate, by a windowed sinc. pitch 1.2 plays it 1.2 times as fast, so as much higher. */
export function resample(x, from, to, pitch = 1) {
  const step = (from * pitch) / to;
  if (Math.abs(step - 1) < 1e-9) return Float32Array.from(x);
  const cut = Math.min(1, 1 / step);
  const half = LOBES / cut;
  return Float32Array.from({ length: Math.floor(x.length / step) }, (_, i) => {
    const at = i * step;
    let sum = 0;
    let weight = 0;
    for (let k = Math.max(0, Math.ceil(at - half)); k <= Math.min(x.length - 1, at + half); k += 1) {
      const t = (k - at) * cut;
      const w = (t === 0 ? 1 : Math.sin(Math.PI * t) / (Math.PI * t)) * (0.5 + 0.5 * Math.cos((Math.PI * t) / LOBES));
      sum += x[k] * w;
      weight += w;
    }
    return weight ? sum / weight : 0;
  });
}

/** What a provider wrote, as every voice file of the studio is: mono, 48 kHz, at the category's level. */
function normalise(sound, pitch, cat, cfg) {
  const n = sound.data.length;
  const mono = n === 1 ? sound.data[0] : sound.data[0].map((_, i) => sound.data.reduce((s, c) => s + c[i], 0) / n);
  const data = [resample(mono, sound.sampleRate, VOICE_RATE, pitch)];
  const at48 = { sampleRate: VOICE_RATE, channels: 1, bits: 16, float: false, fullScale: 1, frames: data[0].length, data };
  return fixSound(at48, { target: cat.lufs ?? null, ceiling: cat.truePeak, silenceDb: cfg.silenceDb }).sound;
}

/** The audio gate's verdict on a voice file's sound, with every warning a failure: { numbers, why }. */
export function judgeVoice(rel, sound, cfg) {
  const numbers = measureSound(sound, { silenceDb: cfg.silenceDb });
  const { fails } = judge(rel, numbers, { ...cfg, strict: true }, categoryOf(rel, cfg, 'voice'));
  return { numbers, why: fails.map((f) => `${f.check}: ${f.why}`).join('; ') };
}

async function speak(line, { script, provider, places, cfg, tmp, env, options }) {
  const c = speakerOf(script, line);
  const out = path.join(tmp, 'spoken.wav');
  fs.rmSync(out, { force: true });
  // The pitch step plays the sound faster, so it is spoken slower by as much.
  const said = await provider.synth({ text: line.text, voice: c[provider.voiceKey], rate: c.speakingRate / c.pitchScale,
    locale: line.locale, out, config: places.config, env, ...options });
  if (!said.ok) return said;
  const rel = `${places.outDir}/${wavPathOf(line)}`;
  const bytes = writeWav(normalise(readWav(fs.readFileSync(out)), c.pitchScale, categoryOf(rel, cfg, 'voice'), cfg), { bits: 16 });
  const { numbers, why } = judgeVoice(rel, readWav(bytes), cfg);
  if (why) return { ok: false, why: `the audio gate refuses it: ${why}` };
  const file = path.join(places.root, rel);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const part = tempPath(file);
  fs.writeFileSync(part, bytes);
  renameWithRetry(part, file);
  const durationMs = Math.round(numbers.seconds * 1000);
  return { ok: true, rel, entry: { lineId: line.lineId, characterId: line.characterId, emotion: line.emotion || '', locale: line.locale,
    text: line.text.trim(), systemLane: line.systemLane || '', wavPath: wavPathOf(line), durationMs,
    subtitleCues: cuesOf(line.text, durationMs), sha256: sha256Hex(bytes), spoken: spokenHash(script, line, provider),
    madeBy: { provider: provider.id, voice: c[provider.voiceKey], terms: c[provider.termsKey] } } };
}

/** Bank lines whose script line is gone, with the files this stage made for them. */
function dropGone(bank, script, places) {
  const live = new Set(script.lines.map(keyOf));
  const gone = [...bank.values()].filter((e) => !live.has(keyOf(e)));
  for (const e of gone) {
    bank.delete(keyOf(e));
    const file = path.join(places.root, places.outDir, wavPathOf(e));
    if (fs.existsSync(file) && sha256File(file) === e.sha256) fs.rmSync(file);
  }
  return gone.map(keyOf);
}

const isCurrent = (e, line, { script, provider, places }) => {
  const file = path.join(places.root, places.outDir, wavPathOf(line));
  return Boolean(e) && e.spoken === spokenHash(script, line, provider) && fs.existsSync(file) && sha256File(file) === e.sha256;
};

export async function makeVoice({ root, only = [], force = false, env = process.env, options = {}, record = null }) {
  const no = (why, more = {}) => ({ ok: false, skipped: false, why, made: [], kept: [], failed: [], removed: [], ...more });
  const places = voicePlaces(root);
  if (places.config.problems.length) return no(places.config.problems.join('; '));
  const provider = providerOf(places.config.provider);
  const { json: script, why: broken } = readFileJson(path.join(root, places.scriptRel));
  if (!script) return no(broken ? `${places.scriptRel} can't be read: ${broken}` : `there is no ${places.scriptRel}`);
  const wrong = scriptProblems(script, provider);
  if (wrong.length) return no(`${places.scriptRel}: ${wrong.join('; ')}`);
  const old = readFileJson(path.join(root, places.bankRel));
  if (old.why) return no(`${places.bankRel} can't be read: ${old.why}`);
  const bank = new Map((old.json?.lines || []).map((e) => [keyOf(e), e]));
  const c = { script, provider, places, env, options, cfg: audioConfig(root) };
  const asked = script.lines.filter((l) => !only.length || only.includes(l.lineId) || only.includes(keyOf(l)));
  if (!asked.length) return no(only.length ? `the script has no line ${only.join(', ')}` : `${places.scriptRel} has no line`);
  const todo = asked.filter((l) => force || !isCurrent(bank.get(keyOf(l)), l, c));
  const kept = asked.filter((l) => !todo.includes(l)).map(keyOf);
  const ready = todo.length ? provider.available({ config: places.config, env, ...options }) : { ok: true };
  if (!ready.ok) return no(ready.why, { skipped: true, kept });
  const removed = dropGone(bank, script, places);
  const save = () => writeJson(path.join(root, places.bankRel), { schema: 1,
    lines: script.lines.map((l) => bank.get(keyOf(l))).filter(Boolean) });
  const [made, failed] = [[], []];
  c.tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'studio-voice-'));
  try {
    for (const line of todo) {
      let r;
      try { r = await speak(line, c); } catch (err) { r = { ok: false, why: err.message }; }
      if (!r.ok) { failed.push({ line: keyOf(line), why: r.why }); continue; }
      bank.set(keyOf(line), r.entry);
      save();
      if (record) await record(r.rel, r.entry);
      made.push(keyOf(line));
    }
    if (removed.length && !made.length) save();
  } finally { fs.rmSync(c.tmp, { recursive: true, force: true, maxRetries: 4, retryDelay: 100 }); }
  return { ok: !failed.length, skipped: false, why: failed.map((f) => `${f.line}: ${f.why}`).join('; '), made, kept, failed, removed };
}
