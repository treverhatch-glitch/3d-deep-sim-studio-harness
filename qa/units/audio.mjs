/**
 * qa/units/audio.mjs — the audio gate, the normaliser and the sound-effect maker (npm run audio).
 * a1 BS.1770 loudness on made signals: the derived 48 kHz filter equals the published table; a 1 kHz sine at -23 dBFS
 * in both channels reads -23.0 LUFS, in one channel about 3 lower; 44.1 and 48 kHz agree; silence has no loudness.
 * a2 clipped, silent, 800 ms lead, DC, out of phase: the numbers and FAIL, FAIL, warn, warn, warn; strict fails them.
 * a3 a loop that wraps passes, a jump at the seam fails and the sheet marks it red. a4 every WAV layout reads the same.
 * a5 fix reaches the target, original untouched. a6 make is byte-identical; the starters pass; the ledger row.
 * a7 .ogg with no ffmpeg is "not judged"; a stand-in ffmpeg (never proof of the real one) makes it judged.
 * a8 task done checks only the task's changed sound files; --all checks every tracked one.
 * The WAV files are written here by the test's own encoder, not by the harness's.
 */
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { spawnSync } from 'node:child_process';
import { pathToFileURL } from 'node:url';
import { guardOf, out } from './kit.mjs';

/** A WAV file from per-channel float arrays: fmt 1 (PCM 8/16/24/32), 3 (float 32) or extensible (0xFFFE). */
function wavOf(chans, sr, { bits = 16, float = false, ext = false } = {}) {
  const n = chans[0].length;
  const ch = chans.length;
  const bps = bits / 8;
  const fmtLen = ext ? 40 : 16;
  const b = Buffer.alloc(12 + 8 + fmtLen + 8 + n * ch * bps);
  b.write('RIFF', 0, 'latin1');
  b.writeUInt32LE(b.length - 8, 4);
  b.write('WAVE', 8, 'latin1');
  b.write('fmt ', 12, 'latin1');
  b.writeUInt32LE(fmtLen, 16);
  b.writeUInt16LE(ext ? 0xfffe : float ? 3 : 1, 20);
  b.writeUInt16LE(ch, 22);
  b.writeUInt32LE(sr, 24);
  b.writeUInt32LE(sr * ch * bps, 28);
  b.writeUInt16LE(ch * bps, 32);
  b.writeUInt16LE(bits, 34);
  if (ext) {
    b.writeUInt16LE(22, 36);
    b.writeUInt16LE(bits, 38);
    b.writeUInt32LE(ch === 2 ? 3 : 4, 40);
    b.writeUInt16LE(float ? 3 : 1, 44);
    Buffer.from('000000001000800000aa00389b71', 'hex').copy(b, 46);
  }
  let o = 12 + 8 + fmtLen;
  b.write('data', o, 'latin1');
  b.writeUInt32LE(n * ch * bps, o + 4);
  o += 8;
  const full = 2 ** (bits - 1);
  for (let i = 0; i < n; i++) {
    for (let c = 0; c < ch; c++) {
      const x = Math.max(-1, Math.min(1, chans[c][i]));
      if (float) b.writeFloatLE(x, o);
      else {
        const v = Math.max(-full, Math.min(full - 1, Math.round(x * full)));
        if (bits === 8) b.writeUInt8(v + 128, o);
        else if (bits === 16) b.writeInt16LE(v, o);
        else if (bits === 24) b.writeIntLE(v, o, 3);
        else b.writeInt32LE(v, o);
      }
      o += bps;
    }
  }
  return b;
}
const sine = (sr, sec, hz, db, { phase = 0, start = 0 } = {}) =>
  Float64Array.from({ length: Math.round(sr * sec) }, (_, i) =>
    i < start ? 0 : 10 ** (db / 20) * Math.sin((2 * Math.PI * hz * (i - start)) / sr + phase),
  );
const zeros = (n) => new Float64Array(n);
const near = (a, b, tol) => typeof a === 'number' && Math.abs(a - b) <= tol;

export default async function unit({ dir, run, report, tmpRoot }) {
  const guard = guardOf(report);
  const T = path.join(tmpRoot, `s380a-${process.pid}`);
  fs.mkdirSync(T, { recursive: true });
  const events = path.join(dir, '.studio', 'events-380a.jsonl');
  const base = {
    STUDIO_REFILL_WAKE: 'off',
    STUDIO_TASK_BUDGET: 'off',
    STUDIO_GATE_SLOTS: '0',
    STUDIO_WATCHDOG: 'off',
    STUDIO_MAIN_ROOT: '',
    STUDIO_HEAVY_SLOTS: '1',
    STUDIO_HEAVY_HELD: '',
    STUDIO_GATE_PRIORITY: '',
    STUDIO_LOCK_OWNER: '',
    STUDIO_ROLE: '',
    STUDIO_GAME: '',
    STUDIO_TRAIN: 'off',
    STUDIO_GATE_CHANGED: '',
    STUDIO_DONE_GAME_GATES: 'skip',
    STUDIO_VISUAL_GATE: 'off',
    STUDIO_DONE_NOOP: 'allow',
    STUDIO_DONE_UNCOMMITTED: 'allow',
    STUDIO_HOOKS_CHECK: 'off',
    STUDIO_WEAKENED_TESTS: 'off',
    STUDIO_DONE_UNITY_GATE: 'skip',
    npm_lifecycle_event: '',
    AGENT_EVENTS_FILE: events,
    CLAUDECODE: '',
    AI_AGENT: '',
    CODEX_SANDBOX: '',
    GEMINI_CLI: '',
  };
  const w = (rel, data) => {
    const f = path.join(dir, rel);
    fs.mkdirSync(path.dirname(f), { recursive: true });
    fs.writeFileSync(f, data);
    return rel;
  };
  const imp = async (rel) => import(pathToFileURL(path.join(dir, rel)).href);
  const audio = (args, env = {}) => run(dir, `"${process.execPath}" harness/audio.mjs ${args}`, { ...base, ...env });
  const json = (r) => {
    try {
      return JSON.parse(String(r.stdout).trim().split('\n').pop());
    } catch {
      return null;
    }
  };
  const fileOf = (j, rel) => (j?.files || []).find((f) => f.file === rel) || {};
  const sha = (rel) =>
    crypto
      .createHash('sha256')
      .update(fs.readFileSync(path.join(dir, rel)))
      .digest('hex');

  // ---------- a1: loudness by BS.1770 on made signals ----------
  await guard(
    '3.80 (a1): BS.1770: the filter derived for 48 kHz equals the published table; 1 kHz at -23 dBFS in both channels is -23.0 LUFS, one channel about 3 lower, 44.1 = 48 kHz, silence has no loudness',
    async () => {
      const wav = await imp('harness/audio-wav.mjs');
      const m = await imp('harness/audio-measure.mjs');
      // ITU-R BS.1770-5 Tables 1 and 2 (48 kHz), as published: the derived filter must give the same numbers.
      const [pre, rlb] = m.kWeighting(48000);
      const table = [
        [pre, [1.53512485958697, -2.69169618940638, 1.19839281085285, -1.69065929318241, 0.73248077421585]],
        [rlb, [1, -2, 1, -1.99004745483398, 0.99007225036621]],
      ];
      const coefOk = table.every(([f, want]) => [f.b0, f.b1, f.b2, f.a1, f.a2].every((v, i) => Math.abs(v - want[i]) < 1e-6));
      const lufs = (chans, sr) => m.integratedLoudness(wav.readWav(wavOf(chans, sr, { bits: 24 })));
      const s48 = sine(48000, 10, 1000, -23);
      const s44 = sine(44100, 10, 1000, -23);
      const both = lufs([s48, s48], 48000);
      const one = lufs([s48, zeros(s48.length)], 48000);
      const both44 = lufs([s44, s44], 44100);
      const quiet = lufs([zeros(48000), zeros(48000)], 48000);
      const detail = JSON.stringify({ coefOk, pre, rlb, both, one, both44, quiet });
      return [coefOk && near(both, -23, 0.1) && near(both - one, 3.01, 0.1) && near(both44, both, 0.1) && quiet === null, detail];
    },
  );

  // ---------- a2: the numbers and the verdicts ----------
  const sr = 48000;
  const tone = sine(sr, 1, 440, -14);
  const clip = Float64Array.from(sine(sr, 1, 440, 3), (x) => Math.max(-1, Math.min(1, x)));
  const lead = Float64Array.from({ length: Math.round(sr * 1.3) }, (_, i) =>
    i < sr * 0.8 ? 0 : 10 ** (-14 / 20) * Math.sin((2 * Math.PI * 440 * (i - sr * 0.8)) / sr),
  );
  const dc = Float64Array.from(tone, (x) => x * 0.5 + 0.1);
  const neg = Float64Array.from(tone, (x) => -x);
  const F = {
    clip: w('assets/audio/sfx/t_clip.wav', wavOf([clip], sr)),
    silent: w('assets/audio/sfx/t_silent.wav', wavOf([zeros(sr)], sr)),
    lead: w('assets/audio/sfx/t_lead.wav', wavOf([lead], sr)),
    dc: w('assets/audio/sfx/t_dc.wav', wavOf([dc], sr)),
    phase: w('assets/audio/sfx/t_phase.wav', wavOf([tone, neg], sr)),
  };
  const all = Object.values(F).join(' ');
  const r2 = audio(`check ${all} --json`);
  const j2 = json(r2);
  const v = (k) => fileOf(j2, F[k]);
  const warnOnly = audio(`check ${F.lead} ${F.dc} ${F.phase} --json`);
  guard(
    '3.80 (a2): clipped, silent, 800 ms lead, DC and out-of-phase files: each number is right; FAIL, FAIL, warning, warning, warning with no studio/audio.json',
    () => [
      r2.status === 1 &&
        v('clip').verdict === 'fail' &&
        v('clip').numbers?.clipRuns >= 1 &&
        v('clip').fails?.some((f) => f.check === 'clipped') &&
        v('silent').verdict === 'fail' &&
        v('silent').numbers?.silent === true &&
        v('silent').numbers?.lufs === null &&
        v('lead').verdict === 'warn' &&
        near(v('lead').numbers?.leadMs, 800, 2) &&
        v('lead').warnings?.some((x) => x.check === 'silence') &&
        v('dc').verdict === 'warn' &&
        near(v('dc').numbers?.dc, 0.1, 0.005) &&
        v('dc').warnings?.some((x) => x.check === 'dc') &&
        v('phase').verdict === 'warn' &&
        near(v('phase').numbers?.correlation, -1, 0.01) &&
        v('phase').warnings?.some((x) => x.check === 'mono') &&
        warnOnly.status === 0,
      `${out(r2).slice(-1500)}`,
    ],
  );
  const text2 = audio(`check ${all}`);
  w('studio/audio.json', JSON.stringify({ strict: true }));
  const strict = json(audio(`check ${F.lead} ${F.dc} ${F.phase} --json`));
  fs.rmSync(path.join(dir, 'studio', 'audio.json'));
  guard('3.80 (a2-strict): the text names each FAIL with its check; with "strict": true the warnings over the limits fail', () => [
    /\[audio\] FAIL clipped assets\/audio\/sfx\/t_clip\.wav/.test(out(text2)) &&
      /\[audio\] FAIL silent assets\/audio\/sfx\/t_silent\.wav/.test(out(text2)) &&
      /\[audio\] WARN dc assets\/audio\/sfx\/t_dc\.wav/.test(out(text2)) &&
      strict?.ok === false &&
      [F.lead, F.dc, F.phase].every((f) => fileOf(strict, f).verdict === 'fail'),
    `${out(text2).slice(-800)}\n${JSON.stringify(strict).slice(0, 600)}`,
  ]);

  // ---------- a3: loops ----------
  const smooth = sine(sr, 1, 100, -12);
  const jump = sine(sr, 1.0025, 100, -12);
  const L = {
    ok: w('assets/audio/ambience/hum_loop.wav', wavOf([smooth, smooth], sr)),
    bad: w('assets/audio/ambience/hum2_loop.wav', wavOf([jump, jump], sr)),
  };
  const r3 = json(audio(`check ${L.ok} ${L.bad} --json`));
  const sheet = json(audio(`sheet ${L.bad} --json`));
  let red = false;
  try {
    const { decodePng } = await imp('harness/png.mjs');
    const im = decodePng(fs.readFileSync(path.join(dir, sheet.sheet)));
    const mk = (sheet.marks || []).find((x) => x.kind === 'seam');
    for (let y = 0; mk && y < im.height && !red; y++) {
      const p = (y * im.width + mk.x) * 4;
      red = im.rgba[p] > 200 && im.rgba[p + 1] < 60 && im.rgba[p + 2] < 60;
    }
  } catch {
    red = false;
  }
  guard('3.80 (a3): a loop that wraps smoothly passes; the same with a jump at the seam FAILs (seam) and the sheet marks it red', () => [
    fileOf(r3, L.ok).verdict !== 'fail' &&
      fileOf(r3, L.ok).numbers?.seam?.ratio < 3 &&
      fileOf(r3, L.bad).verdict === 'fail' &&
      fileOf(r3, L.bad).fails?.some((f) => f.check === 'seam') &&
      fileOf(r3, L.bad).numbers?.seam?.ratio > 10 &&
      red &&
      fs.existsSync(path.join(dir, sheet?.review || '-')),
    JSON.stringify({ r3, sheet, red }).slice(0, 1500),
  ]);

  // ---------- a4: WAV layouts ----------
  await guard(
    "3.80 (a4): 8/24/32-bit, 32-bit float and extensible-header WAV files read to the 16-bit file's samples (within quantisation)",
    async () => {
      const wav = await imp('harness/audio-wav.mjs');
      const s = sine(44100, 0.2, 997, -6);
      const ref = wav.readWav(wavOf([s, s], 44100));
      const forms = {
        b24: [{ bits: 24 }, 2 / 32768],
        f32: [{ bits: 32, float: true }, 2 / 32768],
        b32: [{ bits: 32 }, 2 / 32768],
        ext16: [{ bits: 16, ext: true }, 1e-9],
        ext24: [{ bits: 24, ext: true }, 2 / 32768],
        extf: [{ bits: 32, float: true, ext: true }, 2 / 32768],
        b8: [{ bits: 8 }, 2 / 128],
      };
      const errs = {};
      for (const [k, [o, tol]] of Object.entries(forms)) {
        const got = wav.readWav(wavOf([s, s], 44100, o));
        let worst = 0;
        for (let c = 0; c < 2; c++) for (let i = 0; i < s.length; i++) worst = Math.max(worst, Math.abs(got.data[c][i] - ref.data[c][i]));
        errs[k] = { worst, ok: got.sampleRate === 44100 && got.channels === 2 && got.frames === s.length && worst <= tol };
      }
      return [Object.values(errs).every((e) => e.ok), JSON.stringify(errs)];
    },
  );

  // ---------- a5: fix ----------
  const quiet = Float64Array.from({ length: Math.round(sr * 1.6) }, (_, i) =>
    i < sr * 0.3 || i >= sr * 1.3 ? 0 : 0.01 + 10 ** (-40 / 20) * Math.sin((2 * Math.PI * 330 * i) / sr),
  );
  const qrel = w('assets/audio/sfx/t_quiet.wav', wavOf([quiet], sr));
  const before = sha(qrel);
  const fx = audio(`fix ${qrel} --json`);
  const jf = json(fx);
  const fixedRel = 'assets/audio/sfx/t_quiet.fixed.wav';
  const after = fs.existsSync(path.join(dir, fixedRel)) ? json(audio(`check ${fixedRel} --json`)) : null;
  guard(
    '3.80 (a5): fix trims the silence, removes DC, fades and sets the gain to the sfx target; before and after numbers; the original is untouched',
    () => [
      fx.status === 0 &&
        jf?.out === fixedRel &&
        sha(qrel) === before &&
        jf?.before?.lufs < -40 &&
        jf?.before?.leadMs === 300 &&
        near(jf?.after?.lufs, jf?.target, 0.3) &&
        jf?.after?.leadMs < 2 &&
        jf?.after?.trailMs < 2 &&
        Math.abs(jf?.after?.dc) < 0.001 &&
        fileOf(after, fixedRel).verdict === 'pass',
      `${out(fx).slice(-800)}\n${JSON.stringify(after).slice(0, 500)}`,
    ],
  );

  // ---------- a6: make ----------
  let recipes = [];
  try {
    recipes = fs
      .readdirSync(path.join(dir, 'studio', 'audio', 'recipes'))
      .filter((f) => f.endsWith('.sfx.json'))
      .sort();
  } catch {
    /* none yet */
  }
  const m1 = json(audio('make studio/audio/recipes/coin.sfx.json --json --by maker-380a'));
  const h1 = m1?.out ? sha(m1.out) : null;
  const m2 = json(audio('make studio/audio/recipes/coin.sfx.json --json --by maker-380a'));
  const h2 = m2?.out ? sha(m2.out) : null;
  const made = recipes.map((r) => ({ r, j: json(audio(`make studio/audio/recipes/${r} --json --by maker-380a`)) }));
  const ledger = (() => {
    try {
      return JSON.parse(fs.readFileSync(path.join(dir, 'studio', 'assets', 'manifest.json'), 'utf8')).assets;
    } catch {
      return [];
    }
  })();
  const coinRow = ledger.filter((a) => a.file === m1?.out);
  const recipeSha = recipes.length ? sha('studio/audio/recipes/coin.sfx.json') : null;
  guard(
    '3.80 (a6): make twice gives identical bytes; ten starter recipes each pass the gate; the ledger has one row with the recipe path and hash',
    () => [
      h1 &&
        h1 === h2 &&
        recipes.length === 10 &&
        made.every(({ j }) => j?.gate?.verdict === 'pass' && j?.sheet) &&
        ['click', 'confirm', 'error', 'coin', 'whoosh', 'thud', 'pop', 'alarm', 'pickup', 'engine_hum_loop'].every((n) =>
          recipes.includes(`${n}.sfx.json`),
        ) &&
        coinRow.length === 1 &&
        coinRow[0].recipe?.file === 'studio/audio/recipes/coin.sfx.json' &&
        coinRow[0].recipe?.sha256 === recipeSha &&
        coinRow[0].sha256 === h1 &&
        /own work/.test(coinRow[0].licence),
      JSON.stringify({
        h1,
        h2,
        recipes,
        made: made.map(({ r, j }) => [r, j?.gate?.verdict, j?.gate?.warnings, j?.gate?.fails]),
        coinRow,
      }).slice(0, 1800),
    ],
  );

  // ---------- a7: other formats ----------
  const ogg = w('assets/audio/sfx/t_beep.ogg', wavOf([sine(sr, 0.5, 880, -14)], sr));
  const bare = path.join(T, 'bin-empty');
  fs.mkdirSync(bare, { recursive: true });
  const fake = path.join(T, 'bin-fake');
  fs.mkdirSync(fake, { recursive: true });
  // The stand-in copies its input (a WAV under another name) to the last argument: it proves only the wiring.
  fs.writeFileSync(
    path.join(fake, 'fake-ffmpeg.mjs'),
    "import fs from 'node:fs';\nconst a = process.argv.slice(2);\nfs.copyFileSync(a[a.indexOf('-i') + 1], a[a.length - 1]);\n",
  );
  fs.writeFileSync(path.join(fake, 'ffmpeg'), `#!/bin/sh\nexec "${process.execPath}" "${path.join(fake, 'fake-ffmpeg.mjs')}" "$@"\n`, {
    mode: 0o755,
  });
  fs.writeFileSync(path.join(fake, 'ffmpeg.cmd'), `@"${process.execPath}" "${path.join(fake, 'fake-ffmpeg.mjs')}" %*\r\n`);
  const no = json(audio(`check ${ogg} --json`, { PATH: bare, Path: bare }));
  const yes = json(audio(`check ${ogg} --json`, { PATH: fake, Path: fake }));
  guard(
    '3.80 (a7): a .ogg with no ffmpeg is "not judged" (a warning, the run passes); with an ffmpeg on PATH it is decoded and judged',
    () => [
      no?.ok === true &&
        fileOf(no, ogg).verdict === 'not judged' &&
        /install ffmpeg or keep a WAV master beside it/.test(JSON.stringify(fileOf(no, ogg))) &&
        fileOf(yes, ogg).verdict === 'pass' &&
        fileOf(yes, ogg).decodedBy === 'ffmpeg' &&
        near(fileOf(yes, ogg).numbers?.seconds, 0.5, 0.01),
      JSON.stringify({ no, yes }).slice(0, 1200),
    ],
  );

  // ---------- a8: the task's changed files only ----------
  for (const f of [...Object.values(F), ...Object.values(L), qrel, fixedRel, ogg]) fs.rmSync(path.join(dir, f), { force: true });
  const g = (...a) =>
    spawnSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@t', '-c', 'core.autocrlf=false', ...a], {
      windowsHide: true,
      cwd: dir,
      encoding: 'utf8',
    });
  fs.writeFileSync(path.join(dir, '.gitignore'), 'node_modules\n.studio/\n');
  const old = w('assets/audio/sfx/old_clip.wav', wavOf([clip], sr));
  g('init', '-q', '-b', 'main');
  g('add', '-A');
  g('commit', '-qm', 'start');
  const task = (cmd) => run(dir, `node harness/task.mjs ${cmd}`, base);
  const id = (out(task('add "Make the door sound" --role sound-designer')).match(/\b(T-\d+)\b/) || [])[1];
  task(`start ${id} --agent sound-380a`);
  const good = w('assets/audio/sfx/door.wav', wavOf([sine(sr, 0.5, 220, -14)], sr));
  g('add', '-A');
  g('commit', '-qm', 'door');
  const d1 = task(`done ${id} --agent sound-380a --check`);
  const bad = w('assets/audio/sfx/door_clip.wav', wavOf([clip], sr));
  g('add', '-A');
  g('commit', '-qm', 'door clip');
  const d2 = task(`done ${id} --agent sound-380a --check`);
  const every = audio('check --all --json');
  guard(
    '3.80 (a8): task done checks only the sound files the task added (an old clipped file is not its business); --all checks every tracked one',
    () => [
      id &&
        d1.status === 0 &&
        /\[audio\] PASS 1 sound file/.test(out(d1)) &&
        !/old_clip/.test(out(d1)) &&
        d2.status !== 0 &&
        /\[audio\] FAIL clipped assets\/audio\/sfx\/door_clip\.wav/.test(out(d2)) &&
        !/old_clip/.test(out(d2)) &&
        every.status === 1 &&
        fileOf(json(every), old).verdict === 'fail' &&
        fileOf(json(every), good).verdict === 'pass' &&
        fileOf(json(every), bad).verdict === 'fail',
      `${out(d1).slice(-600)}\n---\n${out(d2).slice(-600)}\n---\n${out(every).slice(-400)}`,
    ],
  );
  try {
    fs.rmSync(T, { recursive: true, force: true });
  } catch {}
}
