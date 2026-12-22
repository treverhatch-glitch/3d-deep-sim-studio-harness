/**
 * qa/verify-pr08b-audio.mjs — fail-before / pass-after regressions for PR-08B:
 * com.unity.modules.audio, AudioManager m_EnableOutputSuspension: 0, StudioMasterMixer.mixer YAML template,
 * OnAudioFilterRead headless capture scaffold (zero AudioRenderer. calls), and all 5 C-31 audio-gate fixes.
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const J = (x) => JSON.stringify(x);
const mk = (p) => { fs.mkdirSync(p, { recursive: true }); return p; };
const wf = (p, b) => { mk(path.dirname(p)); fs.writeFileSync(p, b); };
const rd = (p) => { try { return fs.readFileSync(p, 'utf8'); } catch { return null; } };
const url = (dir, rel) => pathToFileURL(path.join(dir, rel)).href;

function sine(sr, sec, hz, db) {
  const n = Math.round(sr * sec);
  const amp = 10 ** (db / 20);
  const out = new Float32Array(n);
  for (let i = 0; i < n; i++) out[i] = amp * Math.sin((2 * Math.PI * hz * i) / sr);
  return out;
}

function walkCs(dir, out = []) {
  if (!fs.existsSync(dir)) return out;
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    const p = path.join(dir, e.name);
    if (e.isDirectory()) walkCs(p, out);
    else if (e.name.endsWith('.cs')) out.push(p);
  }
  return out;
}

async function testUnityAudioScaffold({ dir, T, ok }) {
  const tpl = path.join(dir, 'engine', '_unity');
  const mf = JSON.parse(rd(path.join(tpl, 'Packages/manifest.json')) || '{}');
  const am = rd(path.join(tpl, 'ProjectSettings/AudioManager.asset')) || '';
  const { checkUnityAudio } = await import(url(dir, 'harness/unity-craft.mjs'));
  const T2 = path.join(T, 'audio-proj');
  for (const d of ['Packages', 'Assets/Audio']) fs.cpSync(path.join(tpl, d), path.join(T2, d), { recursive: true });
  const shipped = checkUnityAudio(T2);
  fs.renameSync(path.join(T2, 'Assets/Audio/Resources/StudioMasterMixer.mixer'), path.join(T2, 'Assets/Audio/StudioMasterMixer.mixer'));
  const outside = checkUnityAudio(T2);
  wf(path.join(T2, 'Packages/manifest.json'), J({ dependencies: {} }));
  const noModule = checkUnityAudio(T2);
  ok('PR08B-01: manifest pins com.unity.modules.audio 1.0.0, AudioManager sets m_EnableOutputSuspension: 0, the static check fails without the module',
    mf.dependencies?.['com.unity.modules.audio'] === '1.0.0'
    && /^\s*m_EnableOutputSuspension:\s*0\b/m.test(am)
    && shipped.ok && noModule.problems.length === 2,
    J({ shipped, noModule, mod: mf.dependencies?.['com.unity.modules.audio'], hasSusp0: /m_EnableOutputSuspension:\s*0/.test(am) }));

  ok('PR08B-01b: the mixer loads in a built player: it is in a Resources folder, and one outside fails',
    shipped.ok && outside.problems.length === 1 && /null in a built player/.test(outside.problems[0]), J({ shipped, outside }));

  const mixer = rd(path.join(tpl, 'Assets/Audio/Resources/StudioMasterMixer.mixer')) || '';
  const mixerMeta = rd(path.join(tpl, 'Assets/Audio/Resources/StudioMasterMixer.mixer.meta')) || '';
  const bus = rd(path.join(dir, 'studio/audio/bus-targets.json')) || '';
  const own = (await import(url(dir, 'harness/config-schemas/audio.mjs'))).default;
  const { checkGameConfig } = await import(url(dir, 'harness/game-config-check.mjs'));
  const known = { topKeys: own.keys };
  const badAudio = [{ audio: 1 }, { audio: { voiceBudget: 0 } }, { audio: { captureDir: '../x' } }, { audio: { loud: true } }];
  const cfgOk = checkGameConfig({ config: { strict: true }, audio: { voiceBudget: 32 } }, known).errors.length === 0
    && own.validate({ audio: { voiceBudget: 32, captureDir: 'qa/mix' } }).length === 0
    && badAudio.every((c) => own.validate(c).length === 1);
  const hasAll = (s, toks) => toks.every((t) => s.includes(t));
  ok('PR08B-02: StudioMasterMixer.mixer (+ .meta) ships 6 groups, exposed volume params, 4 snapshots, bus-targets.json, and game.json#audio',
    Boolean(mixer && mixerMeta && bus)
    && hasAll(mixer, ['Master', 'Music', 'SFX', 'Ambience', 'VoicePA', 'UI'])
    && hasAll(mixer, ['Default', 'Duck', 'Paused', 'Interior'])
    && hasAll(mixer, ['MasterVolume', 'MusicVolume', 'SFXVolume', 'AmbienceVolume', 'VoicePAVolume', 'UIVolume'])
    && cfgOk,
    J({ mixer: Boolean(mixer), meta: Boolean(mixerMeta), bus: Boolean(bus), cfgOk }));

  const tap = rd(path.join(tpl, 'Assets/Audio/StudioAudioListenerTap.cs')) || '';
  const runner = rd(path.join(tpl, 'Assets/Audio/StudioAudioCaptureRunner.cs')) || '';
  const audioDirCs = walkCs(path.join(tpl, 'Assets/Audio')).concat(walkCs(path.join(tpl, 'Assets/Tests/PlayMode/Audio')));
  const audioRendererHits = audioDirCs.filter((f) => /\bAudioRenderer\s*\./.test(rd(f) || ''));
  ok('PR08B-03: OnAudioFilterRead capture scaffold guards AudioListener-only GO, avoids WaitForEndOfFrame, and has 0 AudioRenderer. calls',
    Boolean(tap && runner)
    && tap.includes('OnAudioFilterRead') && tap.includes('GetComponent<AudioSource>()')
    && runner.includes('-studioAudioCapture') && runner.includes('Time.realtimeSinceStartup')
    && !runner.includes('WaitForEndOfFrame')
    && audioRendererHits.length === 0,
    J({ tap: Boolean(tap), runner: Boolean(runner), audioRendererHits }));
}

async function testC31AudioBugs({ dir, T, ok }) {
  const af = await import(url(dir, 'harness/audio-fix.mjs'));
  const ag = await import(url(dir, 'harness/audio-gate.mjs'));
  const am = await import(url(dir, 'harness/audio-measure.mjs'));
  const aw = await import(url(dir, 'harness/audio-wav.mjs'));

  // C-31a: loop crossfade preserves exact frame length (48,000 stays 48,000) & removes click seam
  const sr = 48000;
  const s1 = sine(sr, 1.0, 440, -12);
  const fx1 = af.fixSound({ sampleRate: sr, channels: 1, frames: s1.length, bits: 16, data: [s1] }, {
    target: -23, ceiling: -1, loop: true, crossfade: true,
  });
  const clicky = Float32Array.from(s1);
  clicky[0] = -0.5; clicky[clicky.length - 1] = 0.5;
  const fxClick = af.fixSound({ sampleRate: sr, channels: 1, frames: clicky.length, bits: 16, data: [clicky] }, {
    target: -23, ceiling: -1, loop: true, crossfade: true,
  });
  const seamAfter = Math.abs(fxClick.sound.data[0][0] - fxClick.sound.data[0][fxClick.sound.data[0].length - 1]);
  ok('PR08B-04: audio-fix loop crossfade preserves exact loop length (no 50 ms truncation) and heals wrap click (C-31)',
    fx1.sound.frames === sr && fxClick.sound.frames === sr && seamAfter < 1e-4,
    J({ frames1: fx1.sound.frames, framesClick: fxClick.sound.frames, seamAfter }));

  // C-31b: fixFile re-reads written quantized WAV from disk before measuring
  const fixSrc = rd(path.join(dir, 'harness/audio-fix.mjs')) || '';
  const tiny = sine(sr, 0.5, 440, -90);
  const fWav = path.join(T, 'assets/audio/sfx/tiny.wav');
  wf(fWav, aw.writeWav({ sampleRate: sr, channels: 1, frames: tiny.length, data: [tiny] }, { bits: 16 }));
  const rFix = af.fixFile(fWav, { root: T });
  ok('PR08B-05: audio-fix.fixFile re-reads written WAV from disk for post-quantization measurement (C-31)',
    /writeWav[\s\S]{0,160}readSound\s*\(\s*outAbs/.test(fixSrc) && rFix.ok === true,
    J({ hasReread: /writeWav[\s\S]{0,160}readSound\s*\(\s*outAbs/.test(fixSrc), rFix }));

  // C-31c: strict: true fails closed on undecodable .ogg ("not judged")
  const ogg = path.join(T, 'assets/audio/sfx/unreadable.ogg');
  wf(ogg, Buffer.from('not-really-ogg'));
  const bare = mk(path.join(T, 'empty-path'));
  const cfgStrict = { ...ag.AUDIO_DEFAULTS, strict: true, ffmpeg: path.join(bare, 'missing-ffmpeg') };
  const cfgSoft = { ...ag.AUDIO_DEFAULTS, strict: false, ffmpeg: path.join(bare, 'missing-ffmpeg') };
  const rStrict = ag.checkFiles(T, ['assets/audio/sfx/unreadable.ogg'], { cfg: cfgStrict, env: { PATH: bare, Path: bare } });
  const rSoft = ag.checkFiles(T, ['assets/audio/sfx/unreadable.ogg'], { cfg: cfgSoft, env: { PATH: bare, Path: bare } });
  ok('PR08B-06: audio-gate fails closed on not-judged files when strict=true while preserving non-strict behavior (C-31)',
    rStrict.ok === false && rStrict.files[0]?.verdict === 'fail'
    && rSoft.ok === true && rSoft.files[0]?.verdict === 'not judged',
    J({ strict: rStrict.files[0], soft: rSoft.files[0] }));

  // C-31d & C-31e: 8ch 7.1 LFE channel 3 weighted 0.0, and truePeakOf evaluates without lossy peak/2 skip
  const z = new Float32Array(sr);
  const lfeTone = sine(sr, 1.0, 100, -6);
  const ch8 = [z, z, z, lfeTone, z, z, z, z];
  const lfeLufs = am.integratedLoudness({ sampleRate: sr, data: ch8 });

  // Construct 64-sample signal whose outer taps drive an inter-sample peak at 32.5 while |x[32]|,|x[33]| < peak/2
  const sig = new Float32Array(64);
  sig[0] = 1.0;
  sig[32] = 0.49; sig[33] = 0.49;
  const taps = 16;
  for (let k = -taps + 1; k <= taps; k++) {
    const j = 32 + k;
    if (j === 0 || j === 32 || j === 33 || j < 0 || j >= 64) continue;
    const t = k - 0.5;
    const win = 0.5 + 0.5 * Math.cos((Math.PI * t) / (taps + 1));
    const coeff = (Math.sin(Math.PI * t) / (Math.PI * t)) * win;
    sig[j] = coeff >= 0 ? 0.49 : -0.49;
  }
  const tp = am.truePeakOf(sig);
  ok('PR08B-07: audio-measure excludes 7.1 LFE (index 3 weight 0) and catches inter-sample true peak without peak/2 skip (C-31)',
    lfeLufs === null && tp > 1.15,
    J({ lfeLufs, truePeak: tp }));

  // Verify harness/audio-capture.mjs snapshot ducking helper
  const capPath = path.join(dir, 'harness/audio-capture.mjs');
  if (!fs.existsSync(capPath)) {
    ok('PR08B-08: harness/audio-capture.mjs verifies non-silence, true-peak ceiling, and Default/Duck/Paused ducking deltas', false, 'missing harness/audio-capture.mjs');
    return;
  }
  const cap = await import(url(dir, 'harness/audio-capture.mjs'));
  const wDef = path.join(T, 'cap-default.wav');
  const wDuck = path.join(T, 'cap-duck.wav');
  const wPaused = path.join(T, 'cap-paused.wav');
  const wBadDuck = path.join(T, 'cap-bad-duck.wav');
  const mkW = (f, db) => {
    const s = sine(sr, 0.8, 440, db);
    wf(f, aw.writeWav({ sampleRate: sr, channels: 2, frames: s.length, data: [s, s] }, { bits: 16 }));
  };
  mkW(wDef, -6); mkW(wDuck, -12); mkW(wPaused, -30); mkW(wBadDuck, -7);
  const goodDuck = cap.verifySnapshotDucking({ defaultWav: wDef, duckWav: wDuck, pausedWav: wPaused });
  const badDuck = cap.verifySnapshotDucking({ defaultWav: wDef, duckWav: wBadDuck, pausedWav: wPaused });
  ok('PR08B-08: harness/audio-capture.mjs verifies non-silence, true-peak ceiling, and Default/Duck/Paused ducking deltas',
    goodDuck.ok && goodDuck.duckDeltaDb >= 5.5 && goodDuck.pausedDeltaDb >= 20 && !badDuck.ok,
    J({ goodDuck, badDuck }));
}

async function testCaptureGate({ dir, T, ok }) {
  const ag = await import(url(dir, 'harness/audio-gate.mjs'));
  const aw = await import(url(dir, 'harness/audio-wav.mjs'));
  const cap = await import(url(dir, 'harness/audio-capture.mjs'));
  const root = path.join(T, 'gate');
  const bus = path.join(root, 'studio/audio/bus-targets.json');
  wf(bus, rd(path.join(dir, 'studio/audio/bus-targets.json')));
  const wav = (n, db) => {
    const s = sine(48000, 0.8, 440, db);
    wf(path.join(root, ag.CAPTURE_DIR, `${n}.wav`), aw.writeWav({ sampleRate: 48000, channels: 2, frames: s.length, data: [s, s] }, { bits: 16 }));
  };
  const none = ag.checkFiles(root, []);
  wav('default', -6); wav('duck', -12); wav('paused', -30);
  const good = ag.checkFiles(root, []);
  wav('duck', -7);
  const flat = ag.checkFiles(root, []);
  wf(bus, rd(bus).replace('"musicDropMinDb": 4.0', '"musicDropMinDb": 0.5'));
  const eased = ag.checkFiles(root, []);
  fs.rmSync(bus);
  const noTargets = ag.checkFiles(root, []);
  ok('PR08B-09: the audio gate judges the captured mix against bus-targets.json; no WAV is a stated skip, never a pass',
    none.status === 'skipped' && none.captures.status === 'skipped' && /SKIP captured mix/.test(ag.audioGateText(none))
    && good.ok && good.captures.status === 'pass' && !flat.ok && /attenuation/.test(ag.audioGateText(flat))
    && eased.ok && !noTargets.ok && /bus-targets/.test(noTargets.captures.why),
    J({ none: none.captures, good: good.captures, flat: flat.captures, eased: eased.captures, noTargets: noTargets.captures }));
  const only = cap.verifySnapshotDucking({ defaultWav: path.join(root, ag.CAPTURE_DIR, 'default.wav') });
  const lost = cap.verifySnapshotDucking({ defaultWav: path.join(root, 'no.wav'), duckWav: path.join(root, 'no2.wav') });
  wf(path.join(root, 'junk.wav'), 'not a wav');
  const junk = cap.verifySnapshotDucking({ defaultWav: path.join(root, 'junk.wav') });
  ok('PR08B-10: an absent, missing or unreadable snapshot gives a null delta and a named problem, never NaN',
    only.ok && only.duckDeltaDb === null && only.pausedDeltaDb === null && !lost.ok && lost.duckDeltaDb === null
    && !junk.ok && /unreadable/.test(junk.problems[0]), J({ only, lost, junk }));
}

export async function verify({ dir, report, tmpRoot }) {
  const T = mk(path.join(tmpRoot, `pr08b-${process.pid}`));
  const ok = (name, cond, detail) => report(name, Boolean(cond), cond ? '' : String(detail).slice(0, 1200));
  await testUnityAudioScaffold({ dir, T, ok });
  await testCaptureGate({ dir, T, ok });
  await testC31AudioBugs({ dir, T, ok });
}

if (process.argv[1] && path.resolve(process.argv[1]) === path.resolve(fileURLToPath(import.meta.url))) {
  const dir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
  const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'verify-pr08b-'));
  let bad = 0; let total = 0;
  const report = (label, pass, detail = '') => {
    total += 1;
    console.log(`${pass ? 'PASS' : 'FAIL'} ${label}${pass ? '' : ` -> ${detail}`}`);
    if (!pass) bad += 1;
  };
  verify({ dir, report, tmpRoot })
    .catch((e) => { bad += 1; console.error(`[pr08b] ERROR ${e.stack || e}`); })
    .finally(() => {
      fs.rmSync(tmpRoot, { recursive: true, force: true });
      console.log(`PR-08B verify summary: ${total - bad}/${total} PASS`);
      process.exit(bad ? 1 : 0);
    });
}
