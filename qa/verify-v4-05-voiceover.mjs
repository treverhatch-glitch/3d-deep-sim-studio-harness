#!/usr/bin/env node
/**
 * qa/verify-v4-05-voiceover.mjs — the voice stage on temp studios: a stand-in speech program (a .mjs run by this Node) speaks
 * a script, and the real maker, audio gate, bank, asset ledger, command and task-done gate judge what it made. Each bad
 * line is refused and the mended one passes. No speech program, network or key is used. "structure" ids read C# as text.
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { measureSound } from '../harness/audio-measure.mjs';
import { readWav } from '../harness/audio-wav.mjs';
import { loadFragments, validateConfig } from '../harness/config-registry.mjs';
import { VOICE_PROVIDERS, voiceConfig } from '../harness/config-schemas/voice.mjs';
import { sha256File } from '../harness/helpers.mjs';
import { makeVoice, resample } from '../harness/pipelines/audio/voice/make.mjs';
import { providerOf } from '../harness/pipelines/audio/voice/providers.mjs';
import { cueProblem, cuesOf, scriptProblems } from '../harness/pipelines/audio/voice/script.mjs';
import { checkVoice } from '../harness/pipelines/audio/voice/stage.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const T = fs.mkdtempSync(path.join(os.tmpdir(), 'verify-v405-'));
const KIT = path.join(T, 'kit');
let passed = 0;
let total = 0;
const ok = (id, good, detail = '') => {
  total += 1;
  if (good) passed += 1;
  console.log(good ? `PASS ${id}` : `FAIL ${id} -> ${typeof detail === 'string' ? detail : JSON.stringify(detail)}`.slice(0, 1800));
};
const read = (f) => fs.readFileSync(f, 'utf8');
const json = (f) => JSON.parse(read(f));
const write = (f, x) => { fs.mkdirSync(path.dirname(f), { recursive: true }); fs.writeFileSync(f, typeof x === 'string' ? x : JSON.stringify(x, null, 2)); };

const TTS = path.join(T, 'tools', 'speak.mjs');
/** Speaks a 200 Hz buzz of 60 ms a letter at 22.05 kHz, louder and softer like syllables; writes down how it was called. */
write(TTS, `import fs from 'node:fs';
const a = process.argv.slice(2);
const val = (k) => a[a.indexOf(k) + 1];
const text = fs.readFileSync(0, 'utf8').trim();
fs.appendFileSync(${JSON.stringify(path.join(T, 'calls.jsonl'))}, JSON.stringify({ a, text }) + '\\n');
if (/CRASH/.test(text)) { console.error('no such voice'); process.exit(3); }
const stretch = a.includes('--length_scale') ? Number(val('--length_scale')) : 1 / Number(val('--speed'));
const out = a.includes('--output_file') ? val('--output_file') : val('--output-file');
const sr = 22050; const n = Math.round(sr * 0.06 * text.length * stretch);
const b = Buffer.alloc(44 + n * 2);
b.write('RIFF', 0); b.writeUInt32LE(36 + n * 2, 4); b.write('WAVEfmt ', 8); b.writeUInt32LE(16, 16); b.writeUInt16LE(1, 20); b.writeUInt16LE(1, 22);
b.writeUInt32LE(sr, 24); b.writeUInt32LE(sr * 2, 28); b.writeUInt16LE(2, 32); b.writeUInt16LE(16, 34); b.write('data', 36); b.writeUInt32LE(n * 2, 40);
const loud = /SILENT/.test(text) ? 0 : 6000;
for (let i = 0; i < n; i++) b.writeInt16LE(Math.round(loud * (0.7 + 0.3 * Math.sin(2 * Math.PI * 4 * i / sr)) * Math.sin(2 * Math.PI * 200 * i / sr)), 44 + i * 2);
fs.writeFileSync(out, b);
`);
const calls = () => (fs.existsSync(path.join(T, 'calls.jsonl')) ? read(path.join(T, 'calls.jsonl')).trim().split('\n').map((l) => JSON.parse(l)) : []);

const GUARD = { characterId: 'guard', localVoiceId: 'voice-a', localTerms: 'CC0', elevenLabsVoiceId: 'el-1', elevenLabsTerms: 'paid plan' };
const line = (lineId, text, more = {}) => ({ lineId, characterId: 'guard', locale: 'en', text, ...more });
const LINES = [line('halt', 'Halt! Who goes there? State your business, and be quick about it, because the gate closes when the last bell has rung.', { emotion: 'stern', systemLane: 'dialogue' }),
  line('pass', 'You may pass.')];
const PLENTY = { freeRamGb: () => 16 };
const bankOf = (dir) => json(path.join(dir, 'assets/voice/bank.json'));
const wavOf = (dir, key) => path.join(dir, `assets/voice/${key}.wav`);
let n = 0;
/** A temp studio with a script. */
function studio(script = {}, voice = {}) {
  n += 1;
  const dir = path.join(T, `s${n}`);
  write(path.join(dir, 'studio/game.json'), { voice: { command: TTS, ...voice } });
  write(path.join(dir, 'studio/voice-manifest.json'), { characters: [GUARD], lines: LINES, ...script });
  return dir;
}
const make = (dir, o = {}) => makeVoice({ root: dir, options: PLENTY, ...o });

/** How often a sound crosses zero upwards in its middle half, as Hz. */
function pitchOf(file) {
  const { data: [x], sampleRate } = readWav(fs.readFileSync(file));
  const mid = x.subarray(x.length >> 2, (x.length * 3) >> 2);
  let up = 0;
  for (let i = 1; i < mid.length; i += 1) if (mid[i - 1] < 0 && mid[i] >= 0) up += 1;
  return (up * sampleRate) / mid.length;
}

async function maker() {
  const dir = studio();
  const r = await make(dir);
  const bank = bankOf(dir);
  const sounds = bank.lines.map((l) => ({ l, sound: readWav(fs.readFileSync(wavOf(dir, `${l.locale}/${l.lineId}`))) }));
  const levels = sounds.map(({ sound }) => measureSound(sound));
  ok('V405-01: script lines become 48 kHz 16-bit mono WAVs from a 22.05 kHz speaker', r.ok && r.made.join() === 'en/halt,en/pass'
    && sounds.every(({ sound: s }) => s.sampleRate === 48000 && s.bits === 16 && s.channels === 1), r);
  ok('V405-02: the files are at the voice level: -24 LUFS within 2, true peak at most -1 dBTP, no clip, no dead silence',
    levels.every((m) => Math.abs(m.lufs + 24) <= 2 && m.truePeakDb <= -1 && m.clipRuns === 0 && !m.silent && m.leadMs <= 200), levels);
  const first = bank.lines[0];
  ok('V405-03: subtitles follow each other from 0 to the end of the sound and say the whole text', first.subtitleCues.length >= 3 && first.subtitleCues[0].startMs === 0
    && first.subtitleCues.at(-1).endMs === first.durationMs && !cueProblem(first, first.durationMs) && first.subtitleCues.every((c) => c.text.length <= 84), first);
  ok('V405-04: the bank has each line\'s fields, its duration and the SHA-256 of its file\'s bytes', sounds.every(({ l, sound }) => l.sha256 === sha256File(wavOf(dir, `${l.locale}/${l.lineId}`))
    && Math.abs(l.durationMs - (sound.frames / 48000) * 1000) < 10) && first.systemLane === 'dialogue' && first.emotion === 'stern' && first.madeBy.terms === 'CC0', bank);
  const [a, text] = [calls()[0].a, calls()[0].text];
  ok('V405-05: the text reaches the speaker on stdin and never on its command line', text === LINES[0].text && !a.some((x) => /Halt/.test(x)) && a[a.indexOf('--model') + 1] === 'voice-a', a);
  const before = calls().length;
  const again = await make(dir);
  const script = json(path.join(dir, 'studio/voice-manifest.json'));
  script.lines[1].text = 'You may pass, friend.';
  write(path.join(dir, 'studio/voice-manifest.json'), script);
  const one = await make(dir);
  ok('V405-06: a second run speaks nothing, and a changed text only its own line', again.ok && !again.made.length && one.made.join() === 'en/pass' && calls().length === before + 1, [again, one]);
  script.lines.pop();
  write(path.join(dir, 'studio/voice-manifest.json'), script);
  const less = await make(dir);
  ok('V405-07: a line taken out of the script leaves the bank with its file', less.removed.join() === 'en/pass' && !fs.existsSync(wavOf(dir, 'en/pass')) && bankOf(dir).lines.length === 1, less);
}

async function voices() {
  const text = 'A long enough line to measure its pitch well.';
  const people = [GUARD, { ...GUARD, characterId: 'imp', pitchScale: 1.5 }, { ...GUARD, characterId: 'ogre', speakingRate: 0.5 }];
  const dir = studio({ characters: people, lines: people.map((p) => ({ ...line(p.characterId, text), characterId: p.characterId })) });
  const r = await make(dir);
  const [plain, high, slow] = people.map((p) => ({ hz: pitchOf(wavOf(dir, `en/${p.characterId}`)), ms: bankOf(dir).lines.find((l) => l.lineId === p.characterId)?.durationMs }));
  ok('V405-08: pitchScale 1.5 raises the pitch by half and keeps the length; speakingRate 0.5 doubles the length and keeps the pitch', r.ok && Math.abs(plain.hz - 200) < 4
    && Math.abs(high.hz - 300) < 6 && Math.abs(high.ms / plain.ms - 1) < 0.03 && Math.abs(slow.hz - 200) < 4 && Math.abs(slow.ms / plain.ms - 2) < 0.05, [plain, high, slow]);
  const tone = Float32Array.from({ length: 44100 }, (_, i) => 0.5 * Math.sin((2 * Math.PI * 15000 * i) / 44100));
  const down = resample(tone, 44100, 16000);
  ok('V405-09: a lower rate does not fold a high tone back into the voice', Math.max(...down.subarray(100, 15800).map(Math.abs)) < 0.02, Math.max(...down.subarray(100, 15800)));
}

async function refusals() {
  const dir = studio();
  await make(dir);
  const was = sha256File(wavOf(dir, 'en/pass'));
  const script = json(path.join(dir, 'studio/voice-manifest.json'));
  const say = async (text) => { script.lines[1].text = text; write(path.join(dir, 'studio/voice-manifest.json'), script); return make(dir); };
  const [silent, crash] = [await say('SILENT line.'), await say('CRASH line.')];
  ok('V405-10: a silent take is refused by the audio gate, and a speaker that fails says why; the old file stays', !silent.ok && /audio gate refuses it: silent/.test(silent.why)
    && !crash.ok && /failed \(3\): no such voice/.test(crash.why) && sha256File(wavOf(dir, 'en/pass')) === was, [silent, crash]);
  const absent = studio({}, { command: null });
  const none = await makeVoice({ root: absent, options: PLENTY, env: { ...process.env, PATH: path.join(T, 'empty'), Path: path.join(T, 'empty') } });
  ok('V405-11: with no speech program the maker is a skip with its reason, not ok, and writes nothing', none.skipped && !none.ok && /piper is not installed here/.test(none.why) && !fs.existsSync(path.join(absent, 'assets')), none);
  const [low, blind] = [await makeVoice({ root: studio(), options: { freeRamGb: () => 1.5 } }), await makeVoice({ root: studio(), options: { freeRamGb: () => null } })];
  ok('V405-12: too little free RAM, or a figure nobody can read, starts no speech model', low.skipped && /1\.5 GB of RAM is free, and local-piper needs 3 GB/.test(low.why) && blind.skipped && /not known/.test(blind.why), [low, blind]);
  const bad = scriptProblems({ characters: [{ characterId: 'x', localVoiceId: '-rf' }], lines: [line('a/../b', 'x'), line('A', 'x', { characterId: 'x' }), line('a', ' ', { characterId: 'x' }), line('c', 'x')] }, providerOf('local-piper')).join('\n');
  ok('V405-13: a script is refused for a line id that is a path, two names Windows sees as one, a line with no text or speaker, a voice that is an option, and a voice with no terms',
    [/lineId is letters/, /en\/a is there twice/, /has no text/, /no character "guard"/, /no localVoiceId/, /no localTerms/].every((re) => re.test(bad)), bad);
}

async function swap() {
  const dir = studio();
  await make(dir);
  const old = bankOf(dir);
  write(path.join(dir, 'studio/game.json'), { voice: { provider: 'elevenlabs' } });
  const files = ['studio/game.json'];
  const [stale, closed] = [checkVoice(dir, { files }), await make(dir)];
  ok('V405-14: after a change of provider the old files are out of date, and the paid one is a skip while no connection is set up',
    stale.status === 'fail' && /made \(local-piper, now elevenlabs\)/.test(stale.why) && closed.skipped && /costs money/.test(closed.why), [stale, closed]);
  const asked = [];
  const pcm = Buffer.alloc(24000 * 2 * 2);
  for (let i = 0; i < 48000; i += 1) pcm.writeInt16LE(Math.round(8000 * Math.sin((2 * Math.PI * 300 * i) / 24000)), i * 2);
  const send = async (q) => { asked.push(q); return { ok: true, status: 200, bytes: pcm }; };
  const r = await make(dir, { options: { send } });
  const now = bankOf(dir);
  const ids = (b) => b.lines.map((l) => `${l.locale}/${l.lineId}/${l.wavPath}/${l.text}`).join();
  ok('V405-15: the swap speaks every line again under the same line ids and file names, with no other file of the game changed', r.ok && r.made.length === 2 && ids(old) === ids(now)
    && now.lines.every((l, i) => l.sha256 !== old.lines[i].sha256 && l.madeBy.provider === 'elevenlabs') && checkVoice(dir, { files }).status === 'pass', now);
  ok('V405-16: the request names the voice and the text and holds no key', asked.length === 2 && /\/text-to-speech\/el-1\?/.test(asked[0].url) && JSON.parse(asked[0].body).text === LINES[0].text
    && !/key|authorization/i.test(JSON.stringify(asked[0].headers)), asked[0]);
  const refused = await make(dir, { force: true, options: { send: async () => ({ ok: false, status: 402, why: 'no credit' }) } });
  const shape = VOICE_PROVIDERS.map(providerOf).every((p) => p?.id && p.voiceKey && p.termsKey && typeof p.available === 'function' && typeof p.synth === 'function');
  ok('V405-17: every provider has the one interface, and a paid one that says no is a failure with its answer', shape && !refused.ok && /answered 402: no credit/.test(refused.why), refused);
  const k = studio({}, { provider: 'local-kokoro' });
  const spoken = await make(k);
  ok('V405-18: the second local provider makes the same bank with its own options', spoken.ok && ids(bankOf(k)) === ids(old) && calls().at(-1).a.join(' ').startsWith('--voice voice-a --output-file'), calls().at(-1));
}

const gitIn = (cwd) => (...a) => {
  const r = spawnSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@example.invalid', '-c', 'core.autocrlf=false', ...a], { cwd, encoding: 'utf8', windowsHide: true });
  if (r.status !== 0) throw new Error(`git ${a[0]}: ${r.stderr}`);
  return r.stdout.trim();
};

async function stage() {
  const dir = studio();
  const git = gitIn(dir);
  await make(dir);
  git('init', '-q', '-b', 'main');
  const commit = () => { git('add', '-A'); git('commit', '-qm', 'work'); return git('rev-parse', 'HEAD'); };
  const base = commit();
  const back = () => { git('reset', '-q', '--hard', base); git('clean', '-qfd'); };
  const judge = (o = { options: PLENTY }) => checkVoice(dir, { base }, o);
  const edit = (rel, fn) => { const x = json(path.join(dir, rel)); fn(x); write(path.join(dir, rel), x); };
  write(path.join(dir, 'notes.txt'), 'x');
  ok('V405-19: a change with no voice in it does not run the stage', judge().status === 'none', judge());
  const bytes = fs.readFileSync(wavOf(dir, 'en/pass'));
  bytes.writeInt16LE(77, 5000);
  fs.writeFileSync(wavOf(dir, 'en/pass'), bytes);
  commit();
  const cut = judge();
  ok('V405-20: a WAV that is not the one made is refused by its hash', cut.status === 'fail' && /en\/pass: .*not the file that was made/.test(cut.why) && !/halt/.test(cut.why), cut);
  back();
  edit('assets/voice/bank.json', (b) => { b.lines[0].subtitleCues[1].startMs = 0; });
  commit();
  const cues = judge();
  ok('V405-21: subtitles that overlap are refused', cues.status === 'fail' && /en\/halt: its subtitles overlap/.test(cues.why), cues);
  back();
  edit('studio/voice-manifest.json', (s) => { s.lines[1].text = 'You shall not pass.'; });
  commit();
  const late = judge();
  await make(dir);
  commit();
  const mended = judge();
  ok('V405-22: a text that changed after its voice was made is refused, and passes once it is spoken again', late.status === 'fail' && /en\/pass: the script or the provider changed/.test(late.why)
    && mended.status === 'pass' && mended.lines.touched === 1, [late, mended]);
  back();
  edit('studio/voice-manifest.json', (s) => { s.lines.push(line('new', 'Something new.')); });
  commit();
  const [can, cannot] = [judge(), judge({ options: { freeRamGb: () => null } })];
  ok('V405-23: a new line with no voice is refused where it can be spoken, and a skip with the reason where it cannot: never a pass', can.status === 'fail' && /no voice yet for en\/new/.test(can.why)
    && cannot.status === 'skip' && /none can be made here: free RAM is not known/.test(cannot.why), [can, cannot]);
  back();
  fs.rmSync(wavOf(dir, 'en/halt'));
  const older = commit();
  edit('studio/voice-manifest.json', (s) => { s.lines[1].text = 'Go on.'; });
  await make(dir, { only: ['pass'] });
  commit();
  const mine = checkVoice(dir, { base: older }, { options: PLENTY });
  ok('V405-24: what was wrong with another line before the change is a warning', mine.status === 'pass' && mine.warnings.some((w) => /en\/halt: .*is gone/.test(w)), mine);
}

/** The harness itself in a temp repo: its command, its ledger and the gate a task's close runs. */
async function gate() {
  for (const d of ['harness', 'scripts', 'qa', 'package.json']) fs.cpSync(path.join(ROOT, d), path.join(KIT, d), { recursive: true });
  write(path.join(KIT, 'studio/game.json'), { voice: { command: TTS } });
  write(path.join(KIT, 'studio/voice-manifest.json'), { characters: [GUARD], lines: [] });
  write(path.join(KIT, '.gitignore'), '.studio/\nnode_modules/\n');
  const git = gitIn(KIT);
  git('init', '-q', '-b', 'main');
  const commit = () => { git('add', '-A'); git('commit', '-qm', 'work'); return git('rev-parse', 'HEAD'); };
  const base = commit();
  const env = { ...process.env, AGENT_EVENTS_FILE: path.join(T, 'events.jsonl') };
  for (const k of Object.keys(env)) if (/^STUDIO_/.test(k)) delete env[k];
  env.STUDIO_TEST_LIVE_MEM = JSON.stringify({ freeGb: 16, commitUsedGb: 8, commitLimitGb: 32 });
  const node = (...a) => spawnSync(process.execPath, a, { cwd: KIT, encoding: 'utf8', windowsHide: true, timeout: 120000, env });
  const url = (rel) => JSON.stringify(pathToFileURL(path.join(KIT, rel)).href);
  const start = node('--input-type=module', '-e', `import { emitEvent } from ${url('harness/event.mjs')}; emitEvent({ type: 'task.start', agent: 't', task: 'T-1', msg: 'x', meta: { head: '${base}' } });`);
  const done = () => {
    const r = node('--input-type=module', '-e', `import { audioAtDone } from ${url('harness/pipelines/audio/core.mjs')}; const x = audioAtDone({ id: 'T-1' }, { agent: 't' }); console.log('OUT' + JSON.stringify(x));`);
    const at = r.stdout.lastIndexOf('OUT');
    if (at < 0) throw new Error(`the gate printed nothing: ${r.stderr.slice(-600)} ${start.stderr.slice(-300)}`);
    return { answer: JSON.parse(r.stdout.slice(at + 3)), text: r.stdout.slice(0, at) };
  };
  write(path.join(KIT, 'studio/voice-manifest.json'), { characters: [GUARD], lines: LINES });
  write(path.join(KIT, 'studio/game.json'), { voice: { command: path.join(T, 'nowhere', 'piper') } });
  commit();
  const mute = done();
  ok('V405-25 (wiring): task done says SKIP and why for lines this machine cannot speak, and does not say PASS', mute.answer === null && /\[audio\] SKIP voice: no voice yet for en\/halt, en\/pass.*not installed/.test(mute.text) && !/PASS/.test(mute.text), mute);
  write(path.join(KIT, 'studio/game.json'), { voice: { command: TTS } });
  const cli = node('harness/voice-pipeline.mjs', 'make', '--by', 'voice-test');
  const rows = json(path.join(KIT, 'studio/assets/manifest.json')).assets;
  const wav = path.join(KIT, 'assets/voice/en/halt.wav');
  const ev = node('--input-type=module', '-e', `import { evidenceOf } from ${url('harness/pipelines/asset/evidence.mjs')}; import fs from 'node:fs';`
    + `const row = JSON.parse(fs.readFileSync('studio/assets/manifest.json', 'utf8')).assets[0]; console.log(JSON.stringify(evidenceOf(row.file, { root: '.', row, lock: null, gate: null, cfg: {} })));`);
  ok('V405-26: the command makes the lines and records each in the asset ledger with its SHA-256, provider, voice and terms, which the asset pipeline accepts as evidence', cli.status === 0 && rows.length === 2
    && rows[0].file === 'assets/voice/en/halt.wav' && rows[0].sha256 === sha256File(wav) && rows[0].generated.tool === 'local-piper' && rows[0].generated.terms === 'CC0' && !JSON.parse(ev.stdout).missing.length, [cli.stdout, cli.stderr, rows, ev.stdout]);
  commit();
  const good = done();
  const record = json(path.join(KIT, '.studio/records/audio/T-1.json'));
  ok('V405-27 (wiring): task done judges voice and sound in one pipeline run, on by itself', good.answer === null && /voice: PASS 2 of 2/.test(good.text) && record.stages.map((s) => `${s.id}:${s.status}`).join().startsWith('select:pass,voice:pass,gate:pass'), [good, record.stages]);
  const bytes = fs.readFileSync(wav);
  bytes.writeInt16LE(77, 5000);
  fs.writeFileSync(wav, bytes);
  commit();
  const bad = done();
  const check = node('harness/voice-pipeline.mjs', 'check');
  ok('V405-28 (wiring): task done is refused when a voice file is not the one that was made, and the check command exits 1', bad.answer?.error === 'audio-gate' && /FAIL voice: en\/halt/.test(bad.answer.message) && check.status === 1, [bad, check.stdout]);
}

async function settings() {
  const fragments = await loadFragments();
  const wrong = validateConfig({ voice: { provider: 'other', outDir: '../x', manifest: '/etc/x.json', speed: 2 } }, fragments).filter((p) => p.startsWith('[voice]'));
  ok('V405-29: the settings are one fragment: defaults need no key, and a wrong provider, a path outside the studio and an unknown key are told', wrong.length === 4 && voiceConfig({}).provider === 'local-piper'
    && !validateConfig({ voice: { provider: 'elevenlabs' } }, fragments).filter((p) => p.startsWith('[voice]')).length, wrong);
  const long = cuesOf(`${'word '.repeat(60)}end`, 9000);
  ok('V405-30: a sentence too long for one subtitle is cut between words', long.length >= 4 && long.every((c) => c.text.length <= 84 && !/^\s|\s$/.test(c.text)) && long.map((c) => c.text).join(' ') === `${'word '.repeat(60)}end`, long);
  const cs = read(path.join(ROOT, 'engine/_unity/Assets/Game/Audio/DialogueVoiceBank.cs'));
  const mixer = read(path.join(ROOT, 'engine/_unity/Assets/Audio/Resources/StudioMasterMixer.mixer'));
  const dir = studio();
  await make(dir);
  const fields = Object.entries(bankOf(dir).lines[0]).filter(([k]) => !['spoken', 'madeBy'].includes(k));
  const missing = fields.filter(([k, v]) => !new RegExp(`public ${typeof v === 'number' ? 'int' : Array.isArray(v) ? 'Cue\\[\\]' : 'string'} ${k};`).test(cs)).map(([k]) => k);
  const bus = /const string Bus = "(\w+)"/.exec(cs)?.[1];
  ok('V405-31-structure: DialogueVoiceBank has a field for each field of the bank, asks by line id and locale, and its bus is in the mixer (text only: not compiled)',
    !missing.length && new RegExp(`m_Name: ${bus}$`, 'm').test(mixer) && /locale \+ "\/" \+ lineId/.test(cs) && !/piper|kokoro|eleven/i.test(cs) && (cs.match(/\{/g) || []).length === (cs.match(/\}/g) || []).length, [missing, bus]);
}

try {
  await maker();
  await voices();
  await refusals();
  await swap();
  await stage();
  await settings();
  await gate();
} catch (err) { ok('V405-99: the script runs to its end', false, err.stack); } finally {
  fs.rmSync(T, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
}
console.log(`V4-05 verify summary: ${passed}/${total} PASS`);
process.exitCode = passed === total ? 0 : 1;
