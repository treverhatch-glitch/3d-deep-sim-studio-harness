/**
 * harness/pipelines/audio/voice/stage.mjs — the voice stage of the audio pipeline (../core.mjs), at task done: the bank and
 * the WAVs of the lines a change touched still are what the script says. It makes nothing and starts no program.
 *   checkVoice(root, { files, base }) -> { status: none | skip | pass | fail, why, warnings, lines }
 * A line is touched when its WAV or bank entry changed or, in a change that holds the script or the settings, its text or
 * its character did. What is wrong with another line is a warning. A touched line with no WAV is red where the provider
 * can speak it, and a skip that says why where it cannot: a line nobody has heard is never a pass.
 */
import fs from 'node:fs';
import path from 'node:path';
import { audioConfig } from '../../../audio-gate.mjs';
import { readWav } from '../../../audio-wav.mjs';
import { git, listCut, sha256Hex, slashRel } from '../../../helpers.mjs';
import { judgeVoice, VOICE_RATE } from './make.mjs';
import { providerOf } from './providers.mjs';
import { cueProblem, keyOf, readFileJson, scriptProblems, speakerOf, spokenHash, voicePlaces, wavPathOf } from './script.mjs';

const GAME_REL = 'studio/game.json';
const MAKE = 'node harness/voice-pipeline.mjs make';

function filesOf(root, { files = null, base = null }) {
  if (files) return files.map(slashRel);
  if (!base) return [];
  const runs = [git(root, 'diff', '--name-only', '--relative', '-z', base, 'HEAD'),
    git(root, 'ls-files', '--others', '--exclude-standard', '-z')];
  const bad = runs.find((r) => r.status !== 0);
  if (bad) throw new Error(`git does not say what changed since ${base}: ${String(bad.stderr).trim().slice(0, 200)}`);
  return runs.flatMap((r) => r.stdout.split('\0').filter(Boolean));
}

/** A JSON file as it was at the change's base; null: it was not there, or nobody can say, so all of it counts as new. */
function before(root, base, rel) {
  if (!base) return null;
  const r = git(root, 'show', `${base}:./${rel}`);
  if (r.status !== 0) return null;
  try { return JSON.parse(r.stdout.replace(/^\uFEFF/, '')); } catch { return null; }
}

/** Is a line touched? -> (key, line, entry) => boolean */
function touchedBy({ root, base, files, places, script }) {
  const has = (rel) => files.includes(rel);
  const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);
  const byKey = (x) => new Map((Array.isArray(x?.lines) ? x.lines : []).map((l) => [keyOf(l), l]));
  const oldScript = has(places.scriptRel) ? before(root, base, places.scriptRel) : script;
  const [wasLine, wasEntry] = [byKey(oldScript), has(places.bankRel) ? byKey(before(root, base, places.bankRel)) : null];
  const wasPeople = new Map((oldScript?.characters || []).map((c) => [c.characterId, c]));
  const settings = has(GAME_REL) && !same(before(root, base, GAME_REL)?.voice, places.game?.voice);
  return (key, line, entry) => settings || has(`${places.outDir}/${key}.wav`) || (wasEntry !== null && !same(wasEntry.get(key), entry))
    || Boolean(line && (!same(wasLine.get(key), line)
      || !same(wasPeople.get(line.characterId), script.characters.find((c) => c.characterId === line.characterId))));
}

/** What is wrong with a voiced line, or ''. judged: measure its sound too. */
function lineProblem(line, entry, { root, places, script, provider, cfg, judged }) {
  const rel = `${places.outDir}/${wavPathOf(line)}`;
  const file = path.join(root, rel);
  if (!fs.existsSync(file)) return `${rel} is gone`;
  if (!entry) return `${rel} is not in ${places.bankRel}`;
  if (entry.spoken !== spokenHash(script, line, provider)) {
    return `the script or the provider changed since it was made (${entry.madeBy?.provider || '?'}, now ${provider.id})`;
  }
  const bytes = fs.readFileSync(file);
  if (sha256Hex(bytes) !== entry.sha256) return `${rel} is not the file that was made (sha256)`;
  if (entry.wavPath !== wavPathOf(line) || entry.text !== line.text.trim()) return `its entry in ${places.bankRel} was changed by hand`;
  if (!judged) return '';
  const sound = readWav(bytes);
  if (sound.sampleRate !== VOICE_RATE || sound.channels !== 1 || sound.bits !== 16) return `${rel} is not 48 kHz 16-bit mono`;
  const { numbers, why } = judgeVoice(rel, sound, cfg);
  if (why) return why;
  const ms = Math.round(numbers.seconds * 1000);
  if (Math.abs(ms - entry.durationMs) > 10) return `it is ${ms} ms long and the bank says ${entry.durationMs}`;
  return cueProblem(entry, entry.durationMs);
}

function verdict({ red, warn, unheard, ready, count }) {
  const lines = { ...count, unheard: unheard.length };
  if (unheard.length && ready.ok) red.push(`no voice yet for ${listCut(unheard)}: ${MAKE}`);
  if (red.length) return { status: 'fail', why: red.join('; '), warnings: warn, lines };
  if (unheard.length) {
    return { status: 'skip', why: `no voice yet for ${listCut(unheard)}, and none can be made here: ${ready.why}`, warnings: warn, lines };
  }
  return { status: 'pass', why: '', warnings: warn, lines };
}

export function checkVoice(root, change = {}, { env = process.env, options = {} } = {}) {
  const none = (why) => ({ status: 'none', why, warnings: [], lines: null });
  const red = (why) => ({ status: 'fail', why, warnings: [], lines: null });
  const places = { ...voicePlaces(root), game: readFileJson(path.join(root, GAME_REL)).json };
  const files = filesOf(root, change);
  const mine = (f) => f === places.scriptRel || f === GAME_REL || f.startsWith(`${places.outDir}/`);
  if (!files.some(mine)) return none('no voice line in the change');
  if (places.config.problems.length) return red(places.config.problems.join('; '));
  const [script, bank] = [places.scriptRel, places.bankRel].map((rel) => readFileJson(path.join(root, rel)));
  if (!script.json && !script.why && !bank.json && !bank.why) return none(`the game has no ${places.scriptRel}`);
  for (const [rel, x] of [[places.scriptRel, script], [places.bankRel, bank]]) if (x.why) return red(`${rel} can't be read: ${x.why}`);
  if (!script.json) return red(`${places.bankRel} has lines and there is no ${places.scriptRel}`);
  const provider = providerOf(places.config.provider);
  const wrong = scriptProblems(script.json, provider);
  if (wrong.length) return red(`${places.scriptRel}: ${wrong.join('; ')}`);
  const entries = new Map((bank.json?.lines || []).map((e) => [keyOf(e), e]));
  const lines = new Map(script.json.lines.map((l) => [keyOf(l), l]));
  const c = { root, places, script: script.json, provider, cfg: audioConfig(root) };
  const touched = touchedBy({ ...c, base: change.base || null, files });
  const out = { red: [], warn: [], unheard: [], count: { all: lines.size, touched: 0 } };
  for (const key of new Set([...lines.keys(), ...entries.keys()])) {
    const [line, entry] = [lines.get(key), entries.get(key)];
    const judged = touched(key, line, entry);
    if (judged) out.count.touched += 1;
    const silent = line && !entry && !fs.existsSync(path.join(root, places.outDir, wavPathOf(line)));
    if (silent) { (judged ? out.unheard : out.warn).push(judged ? key : `${key}: no voice yet`); continue; }
    const why = line ? lineProblem(line, entry, { ...c, judged }) : 'its line is no longer in the script';
    if (why) (judged ? out.red : out.warn).push(`${key}: ${why}${judged ? ` (${MAKE})` : ''}`);
  }
  if (!out.count.touched && !out.warn.length) return none('no voice line in the change');
  return verdict({ ...out, ready: out.unheard.length ? provider.available({ config: places.config, env, ...options }) : null });
}

/** The lines people read, for the audio gate's text. */
export function voiceText(v) {
  if (!v || v.status === 'none') return [];
  const said = v.warnings.map((w) => `[audio] note voice ${w}`);
  if (v.status === 'skip') return [...said, `[audio] SKIP voice: ${v.why}`];
  if (v.status === 'fail') return [...said, `[audio] FAIL voice: ${v.why}`];
  return [...said, `[audio] voice: PASS ${v.lines.touched} of ${v.lines.all} line(s) checked`];
}
