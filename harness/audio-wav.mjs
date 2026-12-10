/**
 * harness/audio-wav.mjs — sound files in and out, with no library (npm run audio, docs/AUDIO-AND-NARRATIVE.md).
 * readWav: PCM 8/16/24/32-bit, 32/64-bit float, any channel count, the extensible header (0xFFFE). writeWav: 16 or
 * 24-bit PCM, or 32-bit float. readSound: a .wav directly; .ogg/.mp3/.flac/.m4a through ffmpeg (studio/audio.json
 * "ffmpeg", else on PATH) decoded to a WAV in a temp folder; without ffmpeg the file is "not judged".
 * A sound is { sampleRate, channels, bits, float, fullScale, frames, data: [Float32Array per channel] } in -1..1.
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { quoteArg } from './helpers.mjs';
import { programInstalled } from './asset-gate.mjs';

export const AUDIO_EXT = ['.wav', '.ogg', '.mp3', '.flac', '.m4a'];
const NOT_JUDGED = 'not judged: install ffmpeg or keep a WAV master beside it';

/** The fmt and data chunks of a RIFF/WAVE buffer (chunks are word-aligned; a data size past the end is clamped). */
function chunksOf(buf) {
  const tag = (o) => buf.toString('latin1', o, o + 4);
  if (buf.length < 12 || tag(0) !== 'RIFF' || tag(8) !== 'WAVE') throw new Error('not a RIFF/WAVE file');
  let fmt = null; let data = null;
  for (let o = 12; o + 8 <= buf.length;) {
    const id = buf.toString('latin1', o, o + 4);
    const size = buf.readUInt32LE(o + 4);
    const body = buf.subarray(o + 8, Math.min(buf.length, o + 8 + size));
    if (id === 'fmt ') fmt = body;
    else if (id === 'data') data = body;
    o += 8 + size + (size & 1);
  }
  if (!fmt || fmt.length < 16) throw new Error('no fmt chunk');
  if (!data) throw new Error('no data chunk');
  return { fmt, data };
}

/** Decode a WAV buffer to a sound (see the header). Throws on a layout it can't read, naming it. */
export function readWav(buf) {
  const { fmt, data } = chunksOf(buf);
  let tag = fmt.readUInt16LE(0);
  const channels = fmt.readUInt16LE(2);
  const sampleRate = fmt.readUInt32LE(4);
  const bits = fmt.readUInt16LE(14);
  if (tag === 0xfffe && fmt.length >= 26) tag = fmt.readUInt16LE(24);
  const float = tag === 3;
  if (!(tag === 1 || float)) throw new Error(`WAV format ${tag} is not PCM or float`);
  if (!channels || !sampleRate) throw new Error('WAV header has no channels or sample rate');
  const known = float ? [32, 64] : [8, 16, 24, 32];
  if (!known.includes(bits)) throw new Error(`${bits}-bit ${float ? 'float' : 'PCM'} is not supported`);
  const bps = bits / 8;
  const frames = Math.floor(data.length / (bps * channels));
  const out = Array.from({ length: channels }, () => new Float32Array(frames));
  const full = 2 ** (bits - 1);
  const rd = float ? (bits === 32 ? (o) => data.readFloatLE(o) : (o) => data.readDoubleLE(o))
    : bits === 8 ? (o) => (data[o] - 128) / 128 : bits === 16 ? (o) => data.readInt16LE(o) / full
      : bits === 24 ? (o) => data.readIntLE(o, 3) / full : (o) => data.readInt32LE(o) / full;
  for (let i = 0, o = 0; i < frames; i++) for (let c = 0; c < channels; c++, o += bps) out[c][i] = rd(o);
  return { sampleRate, channels, bits, float, fullScale: float ? 1 : (full - 1) / full, frames, data: out };
}

/** Encode a sound: bits 16 or 24 (PCM, rounded, clamped) or float true (32-bit float). */
export function writeWav(sound, { bits = 16, float = false } = {}) {
  const b = float ? 32 : bits === 24 ? 24 : 16;
  const ch = sound.data.length; const n = sound.data[0]?.length || 0; const bps = b / 8;
  const buf = Buffer.alloc(44 + n * ch * bps);
  buf.write('RIFF', 0, 'latin1'); buf.writeUInt32LE(buf.length - 8, 4); buf.write('WAVE', 8, 'latin1');
  buf.write('fmt ', 12, 'latin1'); buf.writeUInt32LE(16, 16); buf.writeUInt16LE(float ? 3 : 1, 20); buf.writeUInt16LE(ch, 22);
  buf.writeUInt32LE(sound.sampleRate, 24); buf.writeUInt32LE(sound.sampleRate * ch * bps, 28); buf.writeUInt16LE(ch * bps, 32);
  buf.writeUInt16LE(b, 34); buf.write('data', 36, 'latin1'); buf.writeUInt32LE(n * ch * bps, 40);
  const full = 2 ** (b - 1);
  for (let i = 0, o = 44; i < n; i++) {
    for (let c = 0; c < ch; c++, o += bps) {
      const x = sound.data[c][i];
      if (float) { buf.writeFloatLE(x, o); continue; }
      const v = Math.max(-full, Math.min(full - 1, Math.round(x * full)));
      if (b === 16) buf.writeInt16LE(v, o); else buf.writeIntLE(v, o, 3);
    }
  }
  return buf;
}

/** The ffmpeg program: studio/audio.json "ffmpeg" when it exists, else "ffmpeg" when it is on PATH; null when neither. */
function ffmpegOf(cfg = {}, env = process.env) {
  const own = typeof cfg.ffmpeg === 'string' && cfg.ffmpeg.trim() ? cfg.ffmpeg.trim() : null;
  if (own && fs.existsSync(own)) return own;
  return programInstalled('ffmpeg', env).ok ? 'ffmpeg' : null;
}

/** Decode any other format through ffmpeg into a temp WAV (32-bit float). { ok, sound } | { ok: false, why }. */
function viaFfmpeg(abs, prog, env) {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'studio-audio-'));
  const wav = path.join(tmp, 'decoded.wav');
  const args = ['-nostdin', '-v', 'error', '-y', '-i', abs, '-c:a', 'pcm_f32le', wav];
  try {
    // A .cmd or .bat (Windows) runs through the shell only; everything else is started directly.
    const opts = { env, encoding: 'utf8', timeout: 120000 };
    const r = process.platform === 'win32'
      ? spawnSync([prog, ...args].map((a) => quoteArg(a)).join(' '), { ...opts, shell: true, windowsHide: true })
      : spawnSync(prog, args, { ...opts, windowsHide: true });
    const said = String(r.stderr || r.error?.message || `exit ${r.status}`).trim().slice(-200);
    if (r.status !== 0 || !fs.existsSync(wav)) return { ok: false, why: `ffmpeg could not decode it (${said})` };
    return { ok: true, sound: readWav(fs.readFileSync(wav)) };
  } catch (err) {
    return { ok: false, why: `the decoded file can't be read: ${err.message}` };
  } finally {
    try { fs.rmSync(tmp, { recursive: true, force: true }); } catch { /* the temp folder is the system's */ }
  }
}

/** Read any sound file: { ok, sound, decodedBy } | { ok: false, notJudged: true, why } | { ok: false, why } (unreadable). */
export function readSound(abs, cfg = {}, env = process.env) {
  const ext = path.extname(abs).toLowerCase();
  if (ext === '.wav') {
    try {
      return { ok: true, sound: readWav(fs.readFileSync(abs)), decodedBy: 'wav' };
    } catch (err) {
      return { ok: false, why: `unreadable WAV: ${err.message}` };
    }
  }
  const prog = ffmpegOf(cfg, env);
  if (!prog) return { ok: false, notJudged: true, why: NOT_JUDGED };
  const r = viaFfmpeg(abs, prog, env);
  return r.ok ? { ...r, decodedBy: 'ffmpeg' } : r;
}
