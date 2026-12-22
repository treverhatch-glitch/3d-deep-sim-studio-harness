/**
 * harness/pipelines/audio/voice/script.mjs — the two files of the voice stage.
 *   the script (voice.manifest)     written by people: { characters: [{ characterId, localVoiceId, localTerms,
 *     elevenLabsVoiceId, elevenLabsTerms, pitchScale, speakingRate }], lines: [{ lineId, characterId, emotion, locale,
 *     text, systemLane }] }. The terms say under what licence a voice may be used in a game
 *   the bank (<voice.outDir>/bank.json)   made from it: { schema, lines: [the line + { wavPath, durationMs, subtitleCues,
 *     sha256, spoken, madeBy }] }. It is apart from the script since a lane copy may not write studio/*.json
 * `spoken` is a hash of all that is heard (text, voice, provider, rate, pitch): when it differs, the WAV is out of date.
 */
import fs from 'node:fs';
import path from 'node:path';
import { readJson } from '../../../fsafe.mjs';
import { isObj, sha256Hex } from '../../../helpers.mjs';
import { voiceConfig } from '../../../config-schemas/voice.mjs';

const TEXT_MAX = 1000;
const CUE_MAX = 84;
const NAME = /^[A-Za-z0-9][A-Za-z0-9_-]{0,79}$/;
const LOCALE = /^[A-Za-z]{2,3}(-[A-Za-z0-9]{2,8})*$/;
const text = (v) => (typeof v === 'string' ? v.trim() : '');
const list = (v) => (Array.isArray(v) ? v : []);

export const keyOf = (l) => `${l.locale}/${l.lineId}`;
/** Where a line's WAV is, from the bank's folder. */
export const wavPathOf = (l) => `${keyOf(l)}.wav`;

/** { config, root, scriptRel, bankRel, outDir } of a studio. */
export function voicePlaces(root) {
  const config = voiceConfig(readJson(path.join(root, 'studio', 'game.json'), null));
  return { config, root, scriptRel: config.manifest, outDir: config.outDir, bankRel: `${config.outDir}/bank.json` };
}

function characterProblems(c, seen, provider) {
  const at = `character ${text(c?.characterId) || '?'}`;
  if (!NAME.test(c?.characterId || '')) return [`${at}: characterId is letters, digits, - and _`];
  const out = seen.has(c.characterId) ? [`${at} is there twice`] : [];
  seen.add(c.characterId);
  for (const k of [provider.voiceKey, provider.termsKey]) {
    if (!/^[^-\s]/.test(text(c[k]))) out.push(`${at} has no ${k}, which ${provider.id} needs`);
  }
  for (const k of ['pitchScale', 'speakingRate']) {
    if (c[k] !== undefined && !(typeof c[k] === 'number' && c[k] >= 0.5 && c[k] <= 2)) out.push(`${at}: ${k} is a number from 0.5 to 2`);
  }
  return out;
}

function lineProblems(l, seen, characters) {
  const at = `line ${text(l?.locale) || '?'}/${text(l?.lineId) || '?'}`;
  if (!NAME.test(l?.lineId || '') || !LOCALE.test(l?.locale || '')) {
    return [`${at}: lineId is letters, digits, - and _ (at most 80); locale is a language tag like en or pt-BR`];
  }
  // Two names that differ only in case are one file on Windows.
  const key = keyOf(l).toLowerCase();
  const out = seen.has(key) ? [`${at} is there twice`] : [];
  seen.add(key);
  if (!characters.has(l.characterId)) out.push(`${at}: there is no character "${l.characterId}"`);
  if (!text(l.text)) out.push(`${at} has no text`);
  else if (l.text.length > TEXT_MAX) out.push(`${at}: its text is over ${TEXT_MAX} characters: split it`);
  for (const k of ['emotion', 'systemLane']) if (l[k] !== undefined && typeof l[k] !== 'string') out.push(`${at}: ${k} is a text`);
  return out;
}

/** What is wrong with a script for a provider, as sentences. */
export function scriptProblems(script, provider) {
  if (!isObj(script) || !Array.isArray(script.characters) || !Array.isArray(script.lines)) {
    return ['it needs a list "characters" and a list "lines"'];
  }
  const people = new Set();
  const lines = new Set();
  return [...script.characters.flatMap((c) => characterProblems(c, people, provider)),
    ...script.lines.flatMap((l) => lineProblems(l, lines, people))];
}

/** One JSON file: { json } (null when it is not there) or { why }. */
export function readFileJson(file) {
  try { return { json: JSON.parse(fs.readFileSync(file, 'utf8').replace(/^\uFEFF/, '')) }; } catch (err) {
    return err.code === 'ENOENT' ? { json: null } : { why: err.message };
  }
}

/** The script's character of a line, with the defaults in. */
export function speakerOf(script, line) {
  const c = script.characters.find((x) => x.characterId === line.characterId);
  return { ...c, pitchScale: c.pitchScale ?? 1, speakingRate: c.speakingRate ?? 1 };
}

export function spokenHash(script, line, provider) {
  const c = speakerOf(script, line);
  return sha256Hex(JSON.stringify([provider.id, c[provider.voiceKey], c.pitchScale, c.speakingRate, line.locale, text(line.emotion),
    line.text.trim()]));
}

/** Pieces of at most CUE_MAX characters: a sentence each, and a longer one cut after a comma, else a word. */
function pieces(words) {
  const out = [];
  let rest = words.trim().replace(/\s+/g, ' ');
  for (;;) {
    const head = rest.slice(0, CUE_MAX + 1);
    const long = rest.length > CUE_MAX ? [/^.+[,;:、，](?=\s?.)/, /^.+(?=\s)/, /^.{1,84}/] : [];
    const tries = [/^.{11,}?[.!?…。！？]["'”’)]*(?=\s)/, ...long];
    const cut = tries.map((re) => (re.exec(head) || [''])[0]).find((x) => x && x.length <= CUE_MAX);
    if (!cut || cut.length >= rest.length) return rest ? [...out, rest] : out;
    out.push(cut.trim());
    rest = rest.slice(cut.length).trim();
  }
}

/** Subtitles of a line: the pieces of its text, each on screen for its share of the sound by length. */
export function cuesOf(words, durationMs) {
  const parts = pieces(words);
  const total = parts.reduce((n, p) => n + p.length, 0);
  let done = 0;
  return parts.map((p) => {
    const startMs = Math.round((done / total) * durationMs);
    done += p.length;
    return { startMs, endMs: Math.round((done / total) * durationMs), text: p };
  });
}

/** What is wrong with a line's subtitles: they follow each other inside the sound and say the whole text. */
export function cueProblem(line, durationMs) {
  const cues = list(line.subtitleCues);
  if (!cues.length) return 'it has no subtitles';
  let at = 0;
  for (const c of cues) {
    const whole = Number.isInteger(c?.startMs) && Number.isInteger(c?.endMs);
    if (!whole || c.startMs < at || c.endMs <= c.startMs) return 'its subtitles overlap or are out of order';
    at = c.endMs;
  }
  if (at > durationMs + 1) return `its last subtitle ends at ${at} ms and the sound at ${durationMs} ms`;
  const flat = (s) => s.replace(/\s+/g, '');
  return flat(cues.map((c) => c.text).join('')) === flat(line.text) ? '' : 'its subtitles do not say the line\'s text';
}
