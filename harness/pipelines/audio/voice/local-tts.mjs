/**
 * harness/pipelines/audio/voice/local-tts.mjs — speech programs that run on this machine and cost nothing. A provider is
 *   { id, voiceKey, termsKey (the character's fields it reads), available({ config, env, freeRamGb }) -> { ok, why },
 *     synth({ text, voice, rate, locale, out, config, env }) -> { ok, why } (or a promise): it writes a WAV to out }
 * The text goes in on stdin, never on the command line. Pitch is not asked of a provider: ./make.mjs sets it for all.
 */
import fs from 'node:fs';
import { spawnSync } from 'node:child_process';
import { programInstalled } from '../../../asset-gate.mjs';
import { freeRamGb as liveFreeRamGb } from '../../../machine.mjs';

const TIMEOUT_MS = 180000;
/** RAM left for the rest of the machine while a model is loaded. */
const RESERVE_GB = 2;

function run(program, args, input, env) {
  const own = /\.mjs$/i.test(program);
  const r = spawnSync(own ? process.execPath : program, own ? [program, ...args] : args, { input, env, encoding: 'utf8',
    windowsHide: true, timeout: TIMEOUT_MS, maxBuffer: 16 * 1024 * 1024 });
  if (r.error) return { ok: false, why: `${program} could not run: ${r.error.message}` };
  if (r.status !== 0) return { ok: false, why: `${program} failed (${r.status}): ${String(r.stderr).trim().slice(-200)}` };
  return { ok: true };
}

function localProvider({ id, program, ramGb, argsOf }) {
  const programOf = (config) => config.command || program;
  return Object.freeze({ id, voiceKey: 'localVoiceId', termsKey: 'localTerms',
    available({ config, env = process.env, freeRamGb = liveFreeRamGb }) {
      const p = programOf(config);
      if (!programInstalled(`"${p}"`, env).ok) {
        return { ok: false, why: `${p} is not installed here (${id}: put it on PATH, or its path in voice.command of studio/game.json)` };
      }
      const free = freeRamGb();
      const need = ramGb + RESERVE_GB;
      if (free !== null && free >= need) return { ok: true };
      const has = free === null ? 'free RAM is not known' : `${free.toFixed(1)} GB of RAM is free`;
      return { ok: false, why: `${has}, and ${id} needs ${need} GB` };
    },
    synth({ text, voice, rate, out, config, env = process.env }) {
      const r = run(programOf(config), argsOf({ voice, rate, out }), `${text.trim().replace(/\s+/g, ' ')}\n`, env);
      return r.ok && !fs.existsSync(out) ? { ok: false, why: `${programOf(config)} ended well and wrote no file` } : r;
    } });
}

/** Piper: the voice is a model's path or name. Its length scale is how long the speech gets, so the rate turned over. */
const piper = localProvider({ id: 'local-piper', program: 'piper', ramGb: 1,
  argsOf: ({ voice, rate, out }) => ['--model', voice, '--output_file', out, '--length_scale', (1 / rate).toFixed(4)] });

/** Kokoro: the voice is a name like af_heart, whose first letter is its language. */
const kokoro = localProvider({ id: 'local-kokoro', program: 'kokoro', ramGb: 3,
  argsOf: ({ voice, rate, out }) => ['--voice', voice, '--output-file', out, '--speed', rate.toFixed(4)] });

export const localVoices = () => [piper, kokoro];
