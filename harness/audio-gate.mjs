/**
 * harness/audio-gate.mjs — the audio gate: numbers first (harness/audio-measure.mjs), then a verdict. Code, no model.
 * Always FAIL: unreadable, clipped (3+ samples in a row at full scale), all silent, a loop whose seam clicks (a step
 * over seamRatio x the file's usual step). Everything else (loudness off target, true peak over the ceiling, long
 * silence, DC, mono trouble, sample rate, channels, length, a loop's ends at different levels) is a WARNING until
 * studio/audio.json says "strict": true. A file in another format with no ffmpeg is "not judged" (a warning).
 * A build's captured mix (default/duck/paused.wav) is judged against studio/audio/bus-targets.json; none is a stated skip.
 * Config: studio/audio.json over DEFAULTS; categories by folder glob, loops by name glob. docs/AUDIO-AND-NARRATIVE.md.
 */
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { REPO_ROOT } from './event.mjs';
import { readJson } from './fsafe.mjs';
import { slashRel as slash, walkFiles, relPosix } from './helpers.mjs';
import { globRe } from './merge-lane.mjs';
import { AUDIO_EXT, readSound } from './audio-wav.mjs';
import { measureSound } from './audio-measure.mjs';
import { verifySnapshotDucking } from './audio-capture.mjs';

const AUDIO_CONFIG_REL = 'studio/audio.json';
const RATES = [44100, 48000];
// Where each number comes from: docs/AUDIO-AND-NARRATIVE.md "The audio gate".
export const AUDIO_DEFAULTS = {
  strict: false,
  ffmpeg: null,
  loops: ['*_loop.*'],
  silenceDb: -60,
  dcMax: 0.01,
  correlationMin: -0.5,
  seamRatio: 10,
  seamFloor: 0.001,
  seamLevelDb: 3,
  categories: {
    voice: { globs: ['**/voice/**', '**/dialogue/**'], lufs: -24, tolerance: 2, truePeak: -1, leadMs: 200, trailMs: 500,
      seconds: [0.2, 120], sampleRates: RATES, channels: [1, 2] },
    music: { globs: ['**/music/**'], lufs: -24, tolerance: 2, truePeak: -1, leadMs: 500, trailMs: 3000,
      seconds: [5, 900], sampleRates: RATES, channels: [1, 2] },
    ambience: { globs: ['**/ambience/**', '**/ambient/**'], lufs: -24, tolerance: 4, truePeak: -1, leadMs: 500, trailMs: 3000,
      seconds: [1, 900], sampleRates: RATES, channels: [1, 2] },
    ui: { globs: ['**/ui/**'], lufs: -20, tolerance: 4, truePeak: -1, leadMs: 10, trailMs: 300,
      seconds: [0.01, 3], sampleRates: RATES, channels: [1, 2] },
    sfx: { globs: ['**/sfx/**'], lufs: -18, tolerance: 4, truePeak: -1, leadMs: 10, trailMs: 500,
      seconds: [0.02, 20], sampleRates: RATES, channels: [1, 2] },
  },
  other: { lufs: null, tolerance: 4, truePeak: -1, leadMs: 1000, trailMs: 3000, seconds: [0.01, 900], sampleRates: RATES,
    channels: [1, 2] },
};

/** studio/audio.json over the defaults; a category in the file is merged key by key over the default of that name. */
export function audioConfig(root = REPO_ROOT) {
  const own = readJson(path.join(root, AUDIO_CONFIG_REL));
  const o = own && typeof own === 'object' && !Array.isArray(own) ? own : {};
  const cfg = { ...AUDIO_DEFAULTS, declared: Boolean(own), categories: { ...AUDIO_DEFAULTS.categories } };
  for (const k of ['strict', 'ffmpeg', 'loops', 'silenceDb', 'dcMax', 'correlationMin', 'seamRatio', 'seamFloor', 'seamLevelDb']) {
    if (o[k] !== undefined && o[k] !== null) cfg[k] = k === 'strict' ? o[k] === true : o[k];
  }
  for (const [name, c] of Object.entries(o.categories || {})) {
    if (c && typeof c === 'object') cfg.categories[name] = { ...(AUDIO_DEFAULTS.categories[name] || AUDIO_DEFAULTS.other), ...c };
  }
  if (o.other && typeof o.other === 'object') cfg.other = { ...AUDIO_DEFAULTS.other, ...o.other };
  return cfg;
}

const matches = (rel, glob) => (String(glob).includes('/') ? globRe(glob).test(rel) : globRe(glob).test(path.posix.basename(rel)));
export const isSoundFile = (rel) => AUDIO_EXT.includes(path.extname(rel).toLowerCase());
export const isLoop = (rel, cfg) => (cfg.loops || []).some((g) => matches(slash(rel), g));

/** { name, ...limits } of the first category whose globs match the path; "other" (no loudness target) when none does. */
export function categoryOf(rel, cfg, named = null) {
  if (named && cfg.categories[named]) return { name: named, ...cfg.categories[named] };
  for (const [name, c] of Object.entries(cfg.categories)) if ((c.globs || []).some((g) => matches(slash(rel), g))) return { name, ...c };
  return { name: 'other', ...cfg.other };
}

/** The verdict for one file's numbers: { verdict: pass|warn|fail, fails: [{ check, why }], warnings: [{ check, why }] }. */
export function judge(rel, m, cfg, cat = categoryOf(rel, cfg)) {
  const fails = []; const warns = [];
  const hard = (check, why) => fails.push({ check, why });
  const soft = (check, why) => warns.push({ check, why });
  const s = m.seam;
  if (m.clipRuns > 0) hard('clipped', `${m.clipRuns} run(s) of 3+ samples at full scale (first at ${m.clipAt.join(', ')} s)`);
  if (m.silent) hard('silent', `every sample is under ${cfg.silenceDb} dBFS`);
  if (s && s.ratio > cfg.seamRatio && s.step > cfg.seamFloor) {
    hard('seam', `the loop clicks: the step from the last sample to the first is ${s.ratio}x the usual step (over ${cfg.seamRatio}x)`);
  }
  const target = cat.lufs !== null && cat.lufs !== undefined;
  if (!m.silent) {
    if (target && m.lufs !== null && Math.abs(m.lufs - cat.lufs) > cat.tolerance) {
      soft('loudness', `${m.lufs} LUFS, the ${cat.name} target is ${cat.lufs} ± ${cat.tolerance}`);
    }
    if (m.truePeakDb !== null && m.truePeakDb > cat.truePeak) soft('peak', `true peak ${m.truePeakDb} dBTP, over ${cat.truePeak} dBTP`);
    if (!s && (m.leadMs > cat.leadMs || m.trailMs > cat.trailMs)) {
      soft('silence', `${m.leadMs} ms of silence before and ${m.trailMs} ms after (${cat.name} allows ${cat.leadMs} and ${cat.trailMs})`);
    }
    if (Math.abs(m.dc) > cfg.dcMax) soft('dc', `DC offset ${m.dc} (over ${cfg.dcMax}): the waveform sits off the centre line`);
    if (m.correlation !== null && m.correlation < cfg.correlationMin) {
      soft('mono', `stereo correlation ${m.correlation} (under ${cfg.correlationMin}): it will vanish when played in mono`);
    }
    if (s && s.levelDiffDb > cfg.seamLevelDb) soft('seam-level', `the loop's last 50 ms are ${s.levelDiffDb} dB off its first 50 ms`);
  }
  const rates = cat.sampleRates || []; const chans = cat.channels || [];
  if (!rates.includes(m.sampleRate)) soft('rate', `${m.sampleRate} Hz (${cat.name} allows ${rates.join(', ')})`);
  if (!chans.includes(m.channels)) soft('channels', `${m.channels} channel(s) (${cat.name} allows ${chans.join(', ')})`);
  const [lo, hi] = cat.seconds || [0, Infinity];
  if (m.seconds < lo || m.seconds > hi) soft('length', `${m.seconds} s (${cat.name} allows ${lo} to ${hi} s)`);
  if (cfg.strict) fails.push(...warns.splice(0));
  return { verdict: fails.length ? 'fail' : warns.length ? 'warn' : 'pass', fails, warnings: warns };
}

/** Read, measure and judge one file (relative to root): { file, category, loop, verdict, numbers, fails, warnings }. */
export function checkFile(root, rel, cfg, { env = process.env, category = null } = {}) {
  const cat = categoryOf(rel, cfg, category);
  const loop = isLoop(rel, cfg);
  const base = { file: rel, category: cat.name, loop };
  const r = readSound(path.join(root, rel), cfg, env);
  if (!r.ok && r.notJudged) {
    if (cfg.strict) return { ...base, verdict: 'fail', fails: [{ check: 'not-judged', why: r.why }], warnings: [] };
    return { ...base, verdict: 'not judged', fails: [], warnings: [{ check: 'not-judged', why: r.why }] };
  }
  if (!r.ok) return { ...base, verdict: 'fail', fails: [{ check: 'unreadable', why: r.why }], warnings: [] };
  const numbers = measureSound(r.sound, { loop, silenceDb: cfg.silenceDb });
  return { ...base, decodedBy: r.decodedBy, numbers, ...judge(rel, numbers, cfg, cat), sound: r.sound };
}

const BUS_TARGETS_REL = 'studio/audio/bus-targets.json';
export const CAPTURE_DIR = '.studio/audio-captures';

/**
 * The captured mix snapshots (audio.captureDir in studio/game.json, default CAPTURE_DIR) against bus-targets.json:
 * { status: pass|fail|skipped, why, problems, duckDeltaDb, pausedDeltaDb }. No captured WAV is skipped, never a pass.
 */
export function auditCaptures(root) {
  const rel = readJson(path.join(root, 'studio', 'game.json'), null)?.audio?.captureDir || CAPTURE_DIR;
  const file = (n) => path.join(root, rel, `${n}.wav`);
  const have = ['default', 'duck', 'paused'].filter((n) => fs.existsSync(file(n)));
  if (!have.length) return { status: 'skipped', problems: [],
    why: `no captured WAV in ${rel}: the mix snapshots were not measured` };
  const fail = (problems, more = {}) => ({ status: 'fail', why: problems[0], problems, ...more });
  const t = readJson(path.join(root, BUS_TARGETS_REL), null);
  const duckDb = t?.snapshots?.Duck?.musicDropMinDb;
  const pausedDb = t?.snapshots?.Paused?.gameplayDropMinDb;
  if (![duckDb, pausedDb, t?.truePeakMaxDb].every(Number.isFinite)) {
    return fail([`${BUS_TARGETS_REL} is missing or lacks truePeakMaxDb, Duck.musicDropMinDb or Paused.gameplayDropMinDb`]);
  }
  if (!have.includes('default') || have.length < 2) return fail([
    `${rel} holds only ${have.join(', ')}.wav: a snapshot is judged against default.wav`,
  ]);
  const r = verifySnapshotDucking({ defaultWav: file('default'), duckWav: have.includes('duck') ? file('duck') : null,
    pausedWav: have.includes('paused') ? file('paused') : null, minDuckDb: duckDb, minPausedDb: pausedDb, truePeakMaxDb: t.truePeakMaxDb });
  const deltas = { duckDeltaDb: r.duckDeltaDb, pausedDeltaDb: r.pausedDeltaDb };
  return r.ok ? { status: 'pass', why: `duck ${r.duckDeltaDb ?? 'n/a'} dB, paused ${r.pausedDeltaDb ?? 'n/a'} dB`, problems: [], ...deltas }
    : fail(r.problems, deltas);
}

/** Check files and the captured mix: { ok, status: pass|fail|skipped, files: [...], captures } (no samples kept). */
export function checkFiles(root, files, { env = process.env, cfg = audioConfig(root) } = {}) {
  const out = files.map((f) => { const { sound, ...rest } = checkFile(root, f, cfg, { env }); return rest; });
  const captures = auditCaptures(root);
  const ok = !out.some((f) => f.verdict === 'fail') && captures.status !== 'fail';
  const nothing = !out.length && captures.status === 'skipped';
  return { ok, captures, status: nothing ? 'skipped' : ok ? 'pass' : 'fail', strict: cfg.strict, files: out };
}

const SKIP = (n) => ['node_modules', '.git', '.studio', '.lanes', 'dist', 'build'].includes(n);
const keep = (f, root) => isSoundFile(f) && !f.split('/').some(SKIP) && fs.existsSync(path.join(root, f));
const gitList = (root, args) => {
  const r = spawnSync('git', args, { windowsHide: true, cwd: root, encoding: 'utf8' });
  return r.status === 0 ? r.stdout.split('\n') : null;
};

/** Every tracked sound file (git ls-files), or every one under root when it is not a git checkout. */
export function allSoundFiles(root) {
  const tracked = gitList(root, ['ls-files']);
  const list = tracked || walkFiles(root, (n) => isSoundFile(n), SKIP).map((f) => relPosix(root, f));
  return [...new Set(list.map((f) => slash(f.trim())).filter((f) => f && keep(f, root)))].sort();
}

/**
 * The sound files a change adds or changes, the way the asset gate finds them: `files` when given, else
 * STUDIO_GATE_CHANGED, else git (added, changed or renamed since `base`, plus untracked files).
 */
export function changedSoundFiles(root, { files = null, base = null, env = process.env } = {}) {
  let list = files;
  if (!list) { const e = String(env.STUDIO_GATE_CHANGED || '').split(',').filter((f) => f && f !== 'ALL'); if (e.length) list = e; }
  if (!list && base) {
    list = [...(gitList(root, ['diff', '--name-only', '--diff-filter=AMR', base, 'HEAD']) || []),
      ...(gitList(root, ['ls-files', '--others', '--exclude-standard']) || [])];
  }
  return [...new Set((list || []).map((f) => slash(String(f).trim())).filter((f) => f && keep(f, root)))].sort();
}

const num = (m) => (m ? `${m.lufs === null ? 'no loudness' : `${m.lufs} LUFS`}, true peak ${m.truePeakDb ?? '-inf'} dBTP, `
  + `${m.seconds} s, ${m.sampleRate} Hz, ${m.channels} ch${m.seam ? `, seam ${m.seam.ratio}x` : ''}` : '');

/** The lines people read: the numbers, then each FAIL and WARN, then one summary line. */
export function audioGateText(res) {
  const L = [];
  for (const f of res.files || []) {
    if (f.numbers) L.push(`[audio] ${f.file} (${f.category}${f.loop ? ', loop' : ''}): ${num(f.numbers)}`);
    for (const x of f.fails || []) L.push(`[audio] FAIL ${x.check} ${f.file}: ${x.why}`);
    for (const x of f.warnings || []) L.push(`[audio] ${x.check === 'not-judged' ? 'note' : 'WARN'} ${x.check} ${f.file}: ${x.why}`);
  }
  const n = (res.files || []).length;
  const bad = (res.files || []).filter((f) => f.verdict === 'fail').length;
  const warned = (res.files || []).filter((f) => f.verdict === 'warn' || f.verdict === 'not judged').length;
  const cap = res.captures;
  if (cap?.status === 'skipped') L.push(`[audio] SKIP captured mix: ${cap.why}`);
  else if (cap?.status === 'pass') L.push(`[audio] captured mix: PASS ${cap.why}`);
  for (const p of cap?.problems || []) L.push(`[audio] FAIL captured mix: ${p}`);
  if (!n) L.push('[audio] SKIP no sound file to check');
  else if (bad) L.push(`[audio] FAIL ${bad} of ${n} sound file(s)${res.strict ? ' (strict)' : ''}`);
  else L.push(`[audio] PASS ${n} sound file(s)${warned ? ` (${warned} with warnings; "strict": true fails them)` : ''}`);
  return L.join('\n');
}
