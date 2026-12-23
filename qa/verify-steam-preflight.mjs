#!/usr/bin/env node
/**
 * qa/verify-steam-preflight.mjs — the Steam preflight and the AI disclosure: a temp studio with the template's own save code,
 * each row planted right and wrong; the text for a mixed ledger; and the real packager, with the stand-in player of the
 * release suite, refusing on a fail row and packing when there is none.
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { aiDisclosure } from '../harness/ai-disclosure.mjs';
import release from '../harness/config-schemas/release.mjs';
import { sha256Hex } from '../harness/helpers.mjs';
import { encodePng } from '../harness/png.mjs';
import { packageRelease, verifyPackage } from '../harness/release-package.mjs';
import { savedFiles, steamPreflight } from '../harness/steam-preflight.mjs';
import { putPlayer } from './fixtures/player.mjs';
import { checker } from './verify-v4-10-save-migration.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const T = fs.mkdtempSync(path.join(os.tmpdir(), 'verify-steam-'));
const { ok, end } = checker();
const NOW = Date.parse('2026-06-01T12:00:00Z');
const PROJECT = 'engine/game';
const SHOTS = ['one', 'two', 'three', 'four', 'five'];
const read = (f) => fs.readFileSync(f, 'utf8');
const write = (f, text) => {
  fs.mkdirSync(path.dirname(f), { recursive: true });
  fs.writeFileSync(f, text);
};
const template = (f) => read(path.join(ROOT, 'engine/_unity', f));
const png = (w, h, tone) => {
  const rgba = new Uint8Array(w * h * 4).fill(255);
  for (let i = 0; i < w * h; i += 1) rgba[i * 4 + 1] = ((i % w) >> 4) * 8; // bands: a picture of something
  rgba[0] = tone;
  return encodePng({ width: w, height: h, rgba });
};
const STEAM = {
  appId: 480,
  depotId: 481,
  cloud: { quotaMb: 16, paths: ['studio-saves/*.json', 'studio-saves/*.json.bak'] },
  achievements: ['FIRST_WIN', 'RICH'],
  gameplayCapture: { link: 'https://example.invalid/clip', date: '2026-05-01' },
};
const UNLOCKS = 'namespace G { class A { const string Rich = "RICH"; void F() { Store.Unlock("FIRST_WIN"); Store.Unlock(Rich); } } }';

let n = 0;
/** A studio whose every machine row is right: { root, project, pkg }. */
function studio(steam = STEAM) {
  n += 1;
  const root = path.join(T, `s${n}`);
  const project = path.join(root, PROJECT);
  const pkg = path.join(root, 'pkg');
  write(path.join(root, 'studio/game.json'), JSON.stringify({ release: { steam } }));
  write(
    path.join(root, 'studio/world/visual-presets.json'),
    JSON.stringify({ presets: [...SHOTS.map((preset) => ({ preset, ui: false })), { preset: 'hud', ui: true }] }),
  );
  for (const f of [
    'Assets/Game/StudioSaveFile.cs',
    'Assets/Game/StudioSaveSlots.cs',
    'Assets/Game/GameDriver.Save.cs',
    'Assets/Tests/PlayMode/SaveRoundTripTests.cs',
  ]) {
    write(path.join(project, f), template(f));
  }
  write(path.join(project, 'Assets/Game/Awards.cs'), UNLOCKS);
  SHOTS.forEach((s, i) => write(path.join(pkg, 'screenshots', `${s}.png`), png(1920, 1080, i)));
  return { root, project, pkg };
}
const run = (s) => steamPreflight({ root: s.root, project: s.project, packageDir: s.pkg, now: NOW });
const rowOf = (s, id) => run(s).rows.find((r) => r.id === id);
const config = (s, steam) => write(path.join(s.root, 'studio/game.json'), JSON.stringify({ release: { steam } }));
const at = (s, f) => path.join(s.project, f);

function right() {
  const s = studio();
  const r = run(s);
  const status = Object.fromEntries(r.rows.map((x) => [x.id, x.status]));
  const machine = ['cloud-save', 'save-round-trip', 'achievements', 'screenshots', 'gameplay-capture', 'ai-disclosure'];
  ok(
    'STEAM-01: a studio with all in place: the machine rows are ok, the person rows todo, and todo fails nothing',
    r.ok &&
      machine.every((i) => status[i] === 'ok') &&
      status['store-art'] === 'todo' &&
      status['build-review'] === 'todo' &&
      r.rows.length === 8,
    r.rows,
  );
  const files = savedFiles(s.project).files.join();
  ok("STEAM-02: the save files come from the template's own C#", files === 'studio-saves/*.json,studio-saves/*.json.bak', files);
}

/** Each harm makes one row what is said, with the word in it. */
function harmed(label, id, status, cases) {
  const wrong = Object.entries(cases)
    .map(([what, [harm, re]]) => {
      const s = studio();
      harm(s);
      const r = rowOf(s, id);
      return r.status === status && re.test(`${r.what} ${r.fix}`) ? null : { what, r };
    })
    .filter(Boolean);
  ok(label, !wrong.length, wrong);
}

const change = (s, f, from, to) => {
  const was = read(at(s, f));
  if (!was.includes(from)) throw new Error(`${f} has no ${from}`);
  write(at(s, f), was.replace(from, to));
};
const SAVE = 'Assets/Game/GameDriver.Save.cs';
const SLOTS = 'Assets/Game/StudioSaveSlots.cs';

function rows() {
  const cloud = (c) => (s) => config(s, { ...STEAM, cloud: c });
  harmed('STEAM-03: cloud-save fails without a quota or when the paths miss what the code writes', 'cloud-save', 'fail', {
    'no cloud': [cloud(undefined), /no cloud quota/],
    'no quota': [cloud({ paths: STEAM.cloud.paths }), /no cloud quota/],
    'the backup is left out': [cloud({ quotaMb: 1, paths: ['studio-saves/*.json'] }), /leave out studio-saves\/\*\.json\.bak/],
    'another folder': [cloud({ quotaMb: 1, paths: ['saves/*'] }), /leave out/],
    'the code writes elsewhere': [(s) => change(s, SAVE, '"studio-saves"', '"slots"'), /leave out slots\/\*\.json/],
    'another ending': [(s) => change(s, SLOTS, 'slot + ".json"', 'slot + ".sav"'), /leave out studio-saves\/\*\.sav/],
    'a path the text does not say': [(s) => change(s, SAVE, '"studio-saves"', 'Folder()'), /cannot be read/],
    'no save code': [(s) => fs.rmSync(at(s, SAVE)), /no code that hands StudioSaveFile/],
  });
  const named = studio();
  change(named, SAVE, '"studio-saves"', 'Folder');
  change(named, SAVE, 'const float AutosaveSeconds', 'const string Folder = "studio-saves";\n        const float AutosaveSeconds');
  ok('STEAM-04: a const string names the folder as well', rowOf(named, 'cloud-save').status === 'ok', rowOf(named, 'cloud-save'));
  const test = 'Assets/Tests/PlayMode/SaveRoundTripTests.cs';
  harmed('STEAM-05: save-round-trip fails with no test that saves and loads the game', 'save-round-trip', 'fail', {
    'no test': [(s) => fs.rmSync(at(s, test)), /no test saves/],
    'only the file writer is tested': [
      (s) =>
        write(
          at(s, test),
          'class T { [Test] public void F() { StudioSaveFile.Write(p, "{}", 1); StudioSaveFile.Read(p, x => x, out _); } }',
        ),
      /no test/,
    ],
    'the test is a comment': [(s) => write(at(s, test), '// [Test] x.Save(); x.Load();'), /no test/],
  });
  const awards = 'Assets/Game/Awards.cs';
  harmed('STEAM-06: achievements fail when none is listed, one is listed twice or one is never unlocked', 'achievements', 'fail', {
    none: [(s) => config(s, { ...STEAM, achievements: [] }), /no achievement/],
    twice: [(s) => config(s, { ...STEAM, achievements: ['RICH', 'RICH'] }), /listed twice: RICH/],
    'never unlocked': [(s) => change(s, awards, 'Store.Unlock(Rich);', ''), /never unlocked in Assets: RICH/],
    'unlocked in a comment': [(s) => change(s, awards, 'Store.Unlock(Rich);', '// Store.Unlock("RICH");'), /never unlocked/],
    'unlocked by a test only': [
      (s) => {
        fs.rmSync(at(s, awards));
        write(at(s, 'Assets/Tests/A.cs'), UNLOCKS);
      },
      /never unlocked/,
    ],
  });
  const shot = (name, bytes) => (s) => write(path.join(s.pkg, 'screenshots', name), bytes);
  harmed('STEAM-07: screenshots fail when too few, small, not 16:9, twice the same or with the interface', 'screenshots', 'fail', {
    'four of them': [(s) => fs.rmSync(path.join(s.pkg, 'screenshots/one.png')), /4 pictures/],
    small: [shot('one.png', png(1280, 720, 9)), /one\.png is 1280x720/],
    'not 16:9': [shot('one.png', png(1920, 1200, 9)), /one\.png is 1920x1200/],
    'the same twice': [shot('one.png', png(1920, 1080, 1)), /same picture/],
    'a shot with the interface': [shot('hud.png', png(1920, 1080, 9)), /hud\.png is a shot with the interface/],
  });
  const capture = (c) => (s) => config(s, { ...STEAM, gameplayCapture: c });
  harmed(
    'STEAM-08: gameplay-capture is todo, never fail, when it is not there, old, in the future or its file is gone',
    'gameplay-capture',
    'todo',
    {
      none: [capture(undefined), /records play with Steam/],
      old: [capture({ link: 'https://example.invalid/c', date: '2026-01-01' }), /151 days old/],
      future: [capture({ link: 'https://example.invalid/c', date: '2027-01-01' }), /no day up to today/],
      'no file': [capture({ file: 'captures/a.mp4', date: '2026-05-01' }), /captures\/a\.mp4 is not there/],
    },
  );
}

/** Ledger rows for made files of every kind, one human-made file, one for reference and two voice lines. */
function ledger(s, more = []) {
  const made = (file, tool, extra = {}) => ({
    file,
    use: 'game',
    sha256: sha256Hex(file),
    licence: `generated (${tool})`,
    generated: { tool, model: 'm1', terms: 'paid plan' },
    ...extra,
  });
  const assets = [
    made('assets/art/a.png', 'painter'),
    made('assets/art/b.glb', 'mesher'),
    made('assets/audio/hit.wav', 'foley'),
    made('assets/audio/music/theme.ogg', 'composer'),
    made('assets/text/lore.json', 'writer'),
    made('assets/voice/en/hi.wav', 'local-piper', { pack: 'voice' }),
    made('assets/art/ref.png', 'x', { use: 'reference' }),
    { file: 'assets/art/own.png', use: 'game', licence: 'own work' },
    ...more,
  ];
  write(path.join(s.root, 'studio/assets/manifest.json'), JSON.stringify({ assets }));
  const line = (lineId, file) => ({
    locale: 'en',
    lineId,
    sha256: sha256Hex(file),
    madeBy: { provider: 'local-piper', voice: 'v', terms: 'CC0-1.0' },
  });
  write(
    path.join(s.root, 'assets/voice/bank.json'),
    JSON.stringify({ lines: [line('hi', 'assets/voice/en/hi.wav'), line('bye', 'assets/voice/en/bye.wav')] }),
  );
}

function disclosure() {
  const s = studio();
  const none = aiDisclosure({ root: s.root, project: s.project });
  ok(
    'STEAM-09: nothing made: the text says so',
    !none.preGenerated.length &&
      !none.live.length &&
      !none.problems.length &&
      /lists no content that a model made/.test(none.text) &&
      /players see or hear/.test(none.text),
    none,
  );
  ledger(s);
  const d = aiDisclosure({ root: s.root, project: s.project });
  const counts = d.preGenerated.map((p) => `${p.kind}:${p.count}`).join();
  ok(
    'STEAM-10: a mixed ledger by kind, a voice line counted once, nothing human-made or for reference',
    !d.problems.length &&
      counts === 'art:2,sound:1,music:1,text:1,voice:2' &&
      /Art: 2 files, made with mesher \(m1\), painter \(m1\)\./.test(d.text) &&
      /Voice: 2 files/.test(d.text) &&
      !/own\.png|ref\.png/.test(JSON.stringify(d)),
    { d },
  );
  ledger(s, [{ file: 'assets/art/bare.png', use: 'game', licence: 'generated (tool)', generated: { tool: 'tool' } }]);
  const bare = rowOf(s, 'ai-disclosure');
  ok(
    'STEAM-11: a made file without terms is a problem that names it',
    bare.status === 'fail' && /assets\/art\/bare\.png/.test(bare.what),
    bare,
  );
  const live = studio();
  write(at(live, 'Assets/Game/Talk.cs'), 'class T { string u = "https://api.anthropic.com/v1/messages"; }');
  write(at(live, 'Assets/Editor/Tool.cs'), 'class E { string u = "https://api.openai.com/v1"; }');
  const unsaid = aiDisclosure({ root: live.root, project: live.project });
  config(live, { ...STEAM, liveAi: 'Replies are filtered and a player can report one.' });
  const saidSo = aiDisclosure({ root: live.root, project: live.project });
  ok(
    'STEAM-12: a model service in shipped code needs release.steam.liveAi; an editor tool does not',
    unsaid.problems.length === 1 &&
      /Assets\/Game\/Talk\.cs.*api\.anthropic\.com/.test(unsaid.problems[0]) &&
      !saidSo.problems.length &&
      saidSo.live[0].files.join() === 'Assets/Game/Talk.cs' &&
      /filtered and a player can report/.test(saidSo.text),
    { unsaid, saidSo },
  );
  const cli = spawnSync(process.execPath, [path.join(ROOT, 'harness/ai-disclosure.mjs'), '--root', s.root, '--json'], {
    encoding: 'utf8',
    windowsHide: true,
  });
  ok(
    'STEAM-13: the command prints the same and ends with 1 on a problem',
    cli.status === 1 && /bare\.png/.test(cli.stderr) && JSON.parse(cli.stdout).preGenerated.length === 5,
    cli,
  );
}

/** What was accepted before and is nonsense. */
function nonsense() {
  const ids = [{ appId: 'not-a-number' }, { depotId: -1 }, { depotId: 480 }, { appId: 1.5 }].map((bad) => {
    const s = studio({ ...STEAM, ...bad });
    return rowOf(s, 'app-ids')?.status === 'fail' && release.validate({ release: { steam: { ...STEAM, ...bad } } }).length === 1;
  });
  ok('STEAM-19: app and depot ids are whole numbers over 0, and not the same one', ids.every(Boolean), ids);
  const flat = (w, h, v, dot) => {
    const rgba = new Uint8Array(w * h * 4).fill(v);
    rgba[dot * 4] = 255;
    return encodePng({ width: w, height: h, rgba });
  };
  const shot = (name, bytes) => (s) => write(path.join(s.pkg, 'screenshots', name), bytes);
  harmed('STEAM-20: a black picture is refused, and so is the same one packed again with other bytes', 'screenshots', 'fail', {
    black: [shot('one.png', flat(1920, 1080, 0, 7)), /one\.png is blank/],
    'same pixels': [shot('one.png', Buffer.concat([png(1920, 1080, 1), Buffer.from('more')])), /same picture/],
  });
  const test = 'Assets/Tests/PlayMode/SaveRoundTripTests.cs';
  const dead = (open, close) => (s) => write(at(s, test), `class T { [Test] void A() { ${open} x.Save(); x.Load(); ${close} } }`);
  harmed('STEAM-21: a save test that can never run is no test', 'save-round-trip', 'fail', {
    'if (false) with a block': [dead('if (false) { Log("}");', '}'), /no test saves/],
    'if (false) with one statement': [
      (s) => write(at(s, test), 'class T { [Test] void A() { if (false) x.Save(); if (false) x.Load(); } }'),
      /no test saves/,
    ],
    '#if false': [dead('\n#if false\n', '\n#endif\n'), /no test saves/],
  });
  const awards = 'Assets/Game/Awards.cs';
  const other = (call) => (s) => change(s, awards, 'Store.Unlock(Rich);', call);
  harmed('STEAM-22: an achievement is given by a real call that can run', 'achievements', 'fail', {
    'another name': [other('Doors.UnlockedDoor("RICH");'), /never unlocked in Assets: RICH/],
    'in if (false)': [other('if (false) { Store.Unlock("RICH"); }'), /never unlocked/],
    'in #if false': [other('\n#if false\nStore.Unlock("RICH");\n#endif\n'), /never unlocked/],
  });
  const kept = studio();
  change(kept, awards, 'Store.Unlock(Rich);', '\n#if false\nOld();\n#else\nSteamUserStats.SetAchievement("RICH");\n#endif\n');
  ok(
    'STEAM-23: the #else of #if false runs, and SetAchievement gives one',
    rowOf(kept, 'achievements').status === 'ok',
    rowOf(kept, 'achievements'),
  );
}

function settings() {
  const bad = (steam) => release.validate({ release: { steam: { appId: 1, depotId: 2, ...steam } } }).length;
  const wrong = [
    { x: 1 },
    { cloud: { quotaMb: 0, paths: ['a'] } },
    { cloud: { quotaMb: 1, paths: [] } },
    { achievements: 'A' },
    { achievements: [''] },
    { liveAi: ' ' },
    { gameplayCapture: { date: '2026-01-01' } },
    { gameplayCapture: { file: 'a', date: 'May' } },
    { gameplayCapture: { link: 'a', date: '2026-01-01' } },
  ].filter((x) => bad(x) !== 1);
  ok('STEAM-14: the new keys are checked, unknown ones stay an error', !wrong.length && !bad(STEAM) && !bad({ liveAi: 'x' }), wrong);
}

// ---------- the packager ----------

const deps = {
  headroom: () => ({ availRamGb: 64, commitHeadroomGb: 64 }),
  withHeavy: (root, what, job) => job(),
  statfs: () => ({ bavail: 1e9, bsize: 4096, blocks: 2e9 }),
  now: NOW,
};
const hidden = (text) => `Buffer.from('${Buffer.from(text).toString('base64')}', 'base64').toString()`;

/** A studio with a build that the real packager accepts, as qa/verify-v4-12-release-pipeline.mjs makes it. */
function buildable(steam) {
  const s = studio(steam);
  for (const [f, text] of Object.entries({
    'Assets/Sim/Sim.asmdef': '{ "name": "Sim" }',
    'Assets/link.xml': '<linker><assembly fullname="Sim" preserve="all"/></linker>',
    'Packages/manifest.json': '{ "dependencies": {} }',
  }))
    write(at(s, f), text);
  const build = path.join(s.root, 'Build/Store');
  putPlayer(ROOT, build, {}, { schemaVersion: 1, development: false, productName: 'Sample', version: '1.0.0' });
  const player = path.join(build, 'player.mjs');
  // The stand-in is written without paths of this machine, and draws the size it is asked for.
  write(
    player,
    read(player)
      .replace(/^import \{ encodePng \} from (".*");$/m, (_, url) => `const { encodePng } = await import(${hidden(JSON.parse(url))});`)
      .replace(
        'const [W, H] = [320, 180];',
        () => "const [W, H] = [Number(arg('-studioTourWidth')) || 320," + " Number(arg('-studioTourHeight')) || 180];",
      ),
  );
  fs.rmSync(path.join(build, 'launcher.cs'), { force: true });
  const sh = path.join(build, 'Game.x86_64');
  if (fs.existsSync(sh))
    write(
      sh,
      read(sh).replace(/^exec .*$/m, (l) => l.replaceAll('/', '""/""')),
    );
  write(path.join(build, 'Game_Data/Managed/Game.dll'), Buffer.from('nothing of note', 'utf16le'));
  write(path.join(build, 'studio-release.json'), JSON.stringify({ ship: true, defines: ['SHIP_BUILD'], backend: 'Mono2x' }));
  return { ...s, build, shelf: path.join(s.root, 'dist/storefront') };
}
const pack = (s) => packageRelease({ root: s.root, build: s.build, deps });
const empty = (s) => !fs.existsSync(s.shelf) || fs.readdirSync(s.shelf).length === 0;

function packaging() {
  const refused = buildable({ ...STEAM, achievements: ['NEVER'] });
  const r = pack(refused);
  ok(
    'STEAM-15: a fail row refuses the package with its reason and leaves nothing behind',
    !r.ok && /steam preflight: achievements: never unlocked in Assets: NEVER/.test(r.problems.join()) && empty(refused),
    r,
  );
  const good = buildable(STEAM);
  const made = pack(good);
  const list = made.ok ? read(path.join(made.dir, 'steam/PREFLIGHT.md')) : '';
  ok(
    "STEAM-16: with no fail row it is packed, with the checklist and the disclosure among the manifest's files",
    made.ok &&
      /\[x\] \*\*screenshots\*\*/.test(list) &&
      /\[ \] \*\*build-review\*\* \(todo\)/.test(list) &&
      /Pre-generated/.test(read(path.join(made.dir, 'steam/AI-DISCLOSURE.md'))) &&
      verifyPackage(made.dir).ok,
    { made, list },
  );
  const bare = buildable({ appId: 480, depotId: 481 });
  const plain = pack(bare);
  ok(
    'STEAM-17: with only appId and depotId the fail rows are listed and refuse nothing',
    plain.ok && /\*\*cloud-save\*\* \(fail\)/.test(read(path.join(plain.dir, 'steam/PREFLIGHT.md'))),
    plain,
  );
  const calls = buildable({ appId: 480, depotId: 481 });
  write(at(calls, 'Assets/Game/Talk.cs'), 'class T { string u = "https://api.openai.com/v1"; }');
  const stopped = pack(calls);
  ok(
    'STEAM-18: a model service nobody declared refuses even then',
    !stopped.ok && /steam preflight: ai-disclosure/.test(stopped.problems.join()) && empty(calls),
    stopped,
  );
}

try {
  right();
  rows();
  disclosure();
  settings();
  nonsense();
  packaging();
} catch (err) {
  ok('STEAM-99: the script runs to its end', false, err.stack);
} finally {
  fs.rmSync(T, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
}
end('STEAM');
