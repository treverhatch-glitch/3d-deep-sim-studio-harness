#!/usr/bin/env node
/**
 * qa/verify-v4-12-release-pipeline.mjs — the store package: a stand-in release player (qa/pipeline-probes/visual-qa.mjs) is
 * packed, started and photographed by the real packager; each kind of build that may not ship is refused and leaves
 * nothing behind. The bridge's store-build door is judged on the real StudioBridge.cs as a compiler with SHIP_BUILD would
 * see it. What ships has a licence, no dev path and, with IL2CPP, its save classes: a licence, a path or a link.xml that is
 * wrong is put into a sound studio one at a time. Nothing is uploaded. "structure" ids read C# as text only: the store build itself needs an editor.
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import release from '../harness/config-schemas/release.mjs';
import { build as unityBuild } from '../harness/engines/unity/unity.mjs';
import { sha256Hex } from '../harness/helpers.mjs';
import { packageRelease, verifyPackage } from '../harness/release-package.mjs';
import { releaseRules, strippingRules, visibleCode } from '../harness/engines/unity/checks/release.mjs';
import { putPlayer } from './fixtures/player.mjs';
import { checker, laneKit, onLf } from './verify-v4-10-save-migration.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const T = fs.mkdtempSync(path.join(os.tmpdir(), 'verify-v412-'));
const { ok, end } = checker();
const INFO = {
  schemaVersion: 1,
  development: false,
  productName: 'Sample',
  version: '1.2.0',
  unityVersion: '6000.3.0f1',
  target: 'StandaloneWindows64',
};
const SHIP = { schemaVersion: 1, ship: true, defines: ['SHIP_BUILD'], backend: 'IL2CPP' };
/** This machine's memory and its other work are not what is tested. */
const deps = {
  headroom: () => ({ availRamGb: 64, commitHeadroomGb: 64 }),
  withHeavy: (root, what, job) => job(),
  statfs: () => ({ bavail: 1e9, bsize: 4096, blocks: 2e9 }),
};
const PROJECT = 'engine/game';
const LINK = '<linker>\n  <assembly fullname="Sim" preserve="all"/>\n</linker>\n';
const read = (f) => fs.readFileSync(f, 'utf8');
const write = (f, text) => {
  fs.mkdirSync(path.dirname(f), { recursive: true });
  fs.writeFileSync(f, text);
};

// The stand-in player is a script that starts by paths of this machine, which a real player has not: they are written so
// that they are no paths in its text.
const hidden = (text) => `Buffer.from('${Buffer.from(text).toString('base64')}', 'base64').toString()`;
const noPaths = (build, player) => {
  write(
    player,
    read(player).replace(
      /^import \{ encodePng \} from (".*");$/m,
      (_, url) => `const { encodePng } = await import(${hidden(JSON.parse(url))});`,
    ),
  );
  fs.rmSync(path.join(build, 'launcher.cs'), { force: true });
  const sh = path.join(build, 'Game.x86_64');
  if (fs.existsSync(sh))
    fs.writeFileSync(
      sh,
      read(sh).replace(/^exec .*$/m, (l) => l.replaceAll('/', '""/""')),
    );
};

let n = 0;
/** A studio with one build. how: the stand-in player's behaviour; code: its compiled code. */
function studio({ how = {}, info = INFO, ship = SHIP, code = 'nothing of note', game = {}, shot = null } = {}) {
  n += 1;
  const root = path.join(T, `s${n}`);
  const build = path.join(root, 'Build', 'Store');
  write(path.join(root, 'studio/game.json'), JSON.stringify({ release: { shotSize: [640, 640] }, ...game }));
  write(
    path.join(root, 'studio/world/visual-presets.json'),
    JSON.stringify({
      presets: [
        { preset: 'wide', ui: false },
        { preset: 'close', ui: false },
        { preset: 'hud', ui: true },
      ],
    }),
  );
  // The project the build was made from: the sim's save classes, one engine package, and the link.xml IL2CPP needs.
  for (const [f, text] of Object.entries({
    'Assets/Sim/Sim.asmdef': '{ "name": "Sim" }',
    'Assets/link.xml': LINK,
    'Assets/Sim/Save.cs': 'namespace S { public sealed class SimSaveEnvelope { public int SchemaVersion; } }',
    'Packages/manifest.json': '{ "dependencies": { "com.unity.ugui": "2.0.0" } }',
  }))
    write(path.join(root, PROJECT, f), text);
  putPlayer(ROOT, build, how, info);
  const player = path.join(build, 'player.mjs');
  const size = shot ? JSON.stringify(shot) : "[Number(arg('-studioTourWidth')) || 320, Number(arg('-studioTourHeight')) || 180]";
  // It draws the size it is asked for. The stand-in's launcher starts the script by its first path, so what a real player
  // would leave beside itself is written into the packed copy by name.
  const shelf = path.join(root, 'dist', 'storefront');
  const litter = `for (const d of fs.readdirSync(${hidden(shelf)})) fs.writeFileSync(path.join(${hidden(shelf)}, d, 'game', 'left.txt'), 'x');\n`;
  write(player, read(player).replace('const [W, H] = [320, 180];', () => `const [W, H] = ${size};`) + (how.litter ? litter : ''));
  noPaths(build, player);
  if (ship) write(path.join(build, 'studio-release.json'), JSON.stringify(ship));
  write(path.join(build, 'Game_Data/Managed/Game.dll'), Buffer.from(code, 'utf16le'));
  write(path.join(build, 'Game_BurstDebugInformation_DoNotShip/a.txt'), 'x');
  write(path.join(build, 'Game_BackUpThisFolder_ButDontShipItWithYourGame/b.cpp'), 'x');
  write(path.join(build, 'Game.pdb'), 'x');
  return { root, build, shelf };
}
const pack = (s, more = {}) => packageRelease({ root: s.root, build: s.build, deps: { ...deps, ...more } });
const empty = (s) => !fs.existsSync(s.shelf) || fs.readdirSync(s.shelf).length === 0;

function good() {
  const s = studio({
    game: { release: { shotSize: [640, 640], steam: { appId: 480, depotId: 481 }, itch: { target: 'someone/sample' } } },
  });
  const r = pack(s);
  const m = r.ok ? JSON.parse(read(path.join(r.dir, 'manifest.json'))) : null;
  const has = (f) => fs.existsSync(path.join(r.dir || T, f));
  ok(
    'V412-01: a release build is packed: the game, two clean pictures without the interface, a manifest with a hash of every file',
    r.ok &&
      m.version === '1.2.0' &&
      m.pictures.join() === 'screenshots/wide.png,screenshots/close.png' &&
      m.files.length > 5 &&
      m.files.every((f) => /^[0-9a-f]{64}$/.test(f.sha256)) &&
      m.checks.some((c) => c.id === 'dev-doors' && c.ok),
    { r, m },
  );
  ok(
    'V412-02: what a build leaves for its developers is not in it',
    r.ok && has('game/Game_Data/Managed/Game.dll') && !m.files.some((f) => /DoNotShip|DontShip|\.pdb|studio-/.test(f.path)),
    m?.files,
  );
  const steam = r.ok ? read(path.join(r.dir, 'steam/app_build_480.vdf')) : '';
  ok(
    'V412-03: the Steam script and the itch.io manifest name the player and the depot, set nothing live and hold no account',
    /"AppID" "480"/.test(steam) &&
      /"481"/.test(steam) &&
      /"SetLive" ""/.test(steam) &&
      has('game/.itch.toml') &&
      r.next.length === 2 &&
      /butler push game someone\/sample:windows/.test(r.next.join()),
    { steam, next: r.next },
  );
  if (!r.ok) return;
  const clean = verifyPackage(r.dir);
  write(path.join(r.dir, 'game/Game_Data/Managed/Game.dll'), 'other');
  write(path.join(r.dir, 'game/extra.dll'), 'x');
  fs.rmSync(path.join(r.dir, 'screenshots/wide.png'));
  const dirty = verifyPackage(r.dir);
  ok('V412-04: a file that was changed, added or taken away after the packing is found', clean.ok && dirty.problems.length === 3, {
    clean,
    dirty,
  });
  const again = pack(s);
  ok(
    'V412-05: a version is packed once: the package that is there is never written over',
    !again.ok && /already packed/.test(again.problems.join()),
    again,
  );
}

function refusals() {
  const bad = {
    'a development build': [{ info: { ...INFO, development: true } }, /not say that this is a release build/],
    'a build without SHIP_BUILD': [{ ship: { ...SHIP, defines: [] } }, /does not say SHIP_BUILD/],
    'a build the store method did not make': [{ ship: null }, /does not say SHIP_BUILD/],
    'a build with cheats': [{ ship: { ...SHIP, defines: ['SHIP_BUILD', 'DEV_CHEATS'] } }, /defines DEV_CHEATS/],
    'a build that is too big': [{ game: { release: { maxSizeMb: 0.0001 } } }, /over the 0\.0001 MB/],
    'a version that is a path': [{ info: { ...INFO, version: '../1' } }, /no folder name/],
    'a player with the bridge in its code': [{ code: 'x-studioBridge y' }, /dev-doors: .*-studioBridge in Game\.dll/],
    'an exception in the log': [{ how: { log: ['NullReferenceException: Object reference not set'] } }, /log: 1 problem line/],
    'a native crash in the log': [{ how: { log: ['Crash!!!'] } }, /native crash/],
    'a player that ends with an error': [{ how: { exit: 3 } }, /exit: /],
    'black pictures': [{ how: { frames: 'black' } }, /store pictures: .*black/],
    'pictures of another size': [{ shot: [800, 600] }, /is 800x600, not 640x640/],
    'a player that writes into its own folder': [{ how: { litter: true } }, /wrote into its own folder: left\.txt/],
    'settings that are wrong': [{ game: { release: { steam: { appId: 'x' } } } }, /release\.steam/],
  };
  const wrong = Object.entries(bad)
    .map(([what, [o, re]]) => {
      const s = studio(o);
      const r = pack(s);
      return !r.ok && re.test(r.problems.join('; ')) && empty(s) ? null : { what, r, left: empty(s) ? [] : fs.readdirSync(s.shelf) };
    })
    .filter(Boolean);
  ok(
    `V412-06: each of ${Object.keys(bad).length} builds that may not ship is refused with its reason and leaves nothing in dist/storefront`,
    !wrong.length,
    wrong,
  );
  const s = studio();
  const blind = pack(s, {
    statfs: () => {
      throw new Error('no');
    },
  });
  const full = pack(s, { statfs: () => ({ bavail: 1000, bsize: 4096, blocks: 2e9 }) });
  ok(
    'V412-07: nothing is packed when free disk is unknown or short',
    /free disk is unknown/.test(blind.problems.join()) && /GB is needed/.test(full.problems.join()) && empty(s),
    { blind, full },
  );
}

const BRIDGE = 'Assets/Game/StudioBridge.cs';
const SETTINGS = 'ProjectSettings/ProjectSettings.asset';
const withDefine = (d) => (t) =>
  `${t.replace(/^ {2}scriptingDefineSymbols:.*\n(?: {4}.*\n)*/m, '').trimEnd()}\n  scriptingDefineSymbols:\n    Standalone: MY_GAME;${d}\n`;
const open = (t) => t.replace(/^#if SHIP_BUILD.*\n\s*return false;\n#else\n/m, '').replace(/(return error == null;\n)#endif\n/, '$1');

function door() {
  const cs = read(path.join(ROOT, 'engine/_unity', BRIDGE));
  const body = (defines) => /static bool TryParseArgs[\s\S]*?\n {8}\}/.exec(visibleCode(cs, defines))?.[0] || '';
  const [ship, play] = [body(['SHIP_BUILD']), body([])];
  ok(
    'V412-08: with SHIP_BUILD the bridge\'s argument reader is "return false" and no flag of it is left; every other build has all of it',
    /error = null;\s*return false;\s*\}$/.test(ship) &&
      !/"-studioBridge/.test(ship) &&
      (play.match(/"-studioBridge\w*"/g) || []).length === 4 &&
      !/return false;\s*\}$/.test(play),
    { ship, play },
  );
  const v = (t, ...d) => visibleCode(t, d).trim();
  const nest = '#if A && !(B || C)\n1\n#elif B\n2\n#if C\n3\n#endif\n#else\n4\n#endif';
  ok(
    'V412-09: conditions are read as the compiler does: brackets, not, and, or, elif, nesting; one that cannot be read is an error',
    v(nest, 'A') === '1' &&
      v(nest, 'B') === '2' &&
      v(nest, 'B', 'C') === '2\n3' &&
      v(nest) === '4' &&
      (() => {
        try {
          v('#if A +\n#endif');
          return false;
        } catch {
          return true;
        }
      })(),
  );
  const dir = path.join(T, 'project');
  for (const f of [BRIDGE, SETTINGS]) write(path.join(dir, f), read(path.join(ROOT, 'engine/_unity', f)));
  const clean = releaseRules(dir);
  write(path.join(dir, BRIDGE), onLf(cs, open));
  const left = releaseRules(dir);
  ok(
    'V412-10: a bridge without its store-build door is refused, and the shipped one passes',
    onLf(cs, open) !== cs && !clean.problems.length && /still answers -studioBridge/.test(left.problems.join()),
    { clean, left },
  );
}

function lanes() {
  const lane = laneKit(path.join(T, 'lane'));
  const [cheat, bridge, fine] = [
    lane({ [SETTINGS]: withDefine('DEV_CHEATS') }),
    lane({ [BRIDGE]: open }),
    lane({ [SETTINGS]: withDefine('MY_FLAG') }),
  ];
  ok(
    "V412-11: the engine train's lane check hands back a lane that defines the cheats for every build or opens the door; another define passes",
    cheat.ok === false &&
      /defines DEV_CHEATS for every build/.test(cheat.why) &&
      bridge.ok === false &&
      /still answers/.test(bridge.why) &&
      fine.ok === true,
    { cheat, bridge, fine },
  );
}

function rest() {
  const bad = release.validate({ release: { maxSizeMb: 0, steam: { appId: 1 }, itch: { target: 'x' }, shotSize: [10, 10], x: 1 } });
  const kits = (v) => release.validate({ release: { packageLicences: v } }).length;
  ok(
    'V412-22: release.packageLicences is a licence in words for each package',
    !kits({ 'com.a.b': 'MIT' }) && kits({ 'com.a.b': '' }) === 1 && kits(['MIT']) === 1,
  );
  ok('V412-12: the settings are checked', bad.length === 5 && !release.validate({ release: { itch: { target: 'a/b' } } }).length, bad);
  const asked = unityBuild(path.join(T, 'project'), 'store').problems.join();
  ok("V412-13: the harness's build command knows the store build", !/unknown build target/.test(asked) && asked !== '', asked);
  const cs = read(path.join(ROOT, 'engine/_unity/Assets/Editor/StudioReleaseBuild.cs'));
  const builder = read(path.join(ROOT, 'engine/_unity/Assets/Editor/StudioBuild.cs'));
  ok(
    'V412-14-structure: StudioReleaseBuild.cs defines SHIP_BUILD for its own build only, is no development build and can see StudioBuild.Scenes (text only: not compiled)',
    /extraScriptingDefines = new\[\] \{ ShipDefine \}/.test(cs) &&
      /ShipDefine = "SHIP_BUILD"/.test(cs) &&
      !/BuildOptions\.Development|SetScriptingDefineSymbols/.test(cs) &&
      /internal static string\[\] Scenes\(\)/.test(builder),
    'StudioBuild.Scenes is private',
  );
}

// ---------- what ships ----------

/** Puts files into a studio's project, and ledger rows for them: { rel: [text, licence row or null] }. */
function ship(s, files, more = {}) {
  for (const [f, [text]] of Object.entries(files)) write(path.join(s.root, PROJECT, f), text);
  const assets = Object.entries(files)
    .filter(([, x]) => x[1])
    .map(([f, [text, row]]) => ({ file: `assets/own/${path.basename(f)}`, use: 'game', sha256: sha256Hex(Buffer.from(text)), ...row }));
  write(path.join(s.root, 'studio/assets/manifest.json'), JSON.stringify({ assets, ...more }));
  return s;
}
const voiceBank = (s, terms) =>
  write(
    path.join(s.root, 'assets/voice/bank.json'),
    JSON.stringify({
      schema: 1,
      lines: [{ locale: 'en', lineId: 'hello', sha256: 'a'.repeat(64), madeBy: { provider: 'local-piper', voice: 'someone', terms } }],
    }),
  );
const pkg = (s, id, version, json, licence = '') => {
  const at = path.join(s.root, PROJECT, 'Packages');
  const was = JSON.parse(read(path.join(at, 'manifest.json'))).dependencies;
  write(path.join(at, 'manifest.json'), JSON.stringify({ dependencies: { ...was, [id]: version } }));
  if (json)
    write(
      path.join(s.root, PROJECT, 'Library/PackageCache', `${id}@0123abcd/package.json`),
      JSON.stringify({ name: id, version, ...json }),
    );
  if (licence) write(path.join(s.root, PROJECT, 'Library/PackageCache', `${id}@0123abcd/LICENSE.md`), licence);
};
/** Packs each studio a case makes; the ones not refused with the reason, or that left something behind. */
const notRefused = (cases) =>
  Object.entries(cases)
    .map(([what, [harm, re, o]]) => {
      const s = studio(o);
      harm(s);
      const r = pack(s);
      return !r.ok && re.test(r.problems.join('\n')) && empty(s) ? null : { what, r };
    })
    .filter(Boolean);

function licences() {
  const art = 'Assets/Models/crate.png';
  const row =
    (licence, more = {}) =>
    (s) =>
      ship(s, { [art]: ['pixels', { licence, ...more }] });
  const cases = {
    'non-commercial art': [row('CC BY-NC 4.0'), /licences: Assets\/Models\/crate\.png: .*"CC BY-NC 4\.0" is blocked/],
    'no-derivatives art': [row('CC-BY-ND-4.0', { credit: 'x' }), /crate\.png: .*is blocked/],
    'art that is not for commercial use, in words': [row('free, not for commercial use'), /crate\.png: .*is blocked/],
    'a licence nobody knows': [row('Some Licence 3'), /crate\.png: .*"Some Licence 3" is not one the studio knows/],
    'a row without a licence': [row(''), /crate\.png: no licence is recorded/],
    'art with no row': [(s) => ship(s, { [art]: ['pixels', null] }), /crate\.png: no licence is recorded/],
    'art changed after it was recorded': [
      (s) => {
        row('CC0')(s);
        write(path.join(s.root, PROJECT, art), 'other');
      },
      /crate\.png: no licence is recorded/,
    ],
    'art for reference only': [row('CC0', { use: 'reference' }), /crate\.png: no licence is recorded/],
    'share-alike art nobody said yes to': [row('CC-BY-SA 4.0', { credit: 'x' }), /crate\.png: .*share-alike/],
    'CC-BY art without its credit': [row('CC-BY 4.0'), /crate\.png: .*needs a credit line/],
    'made art without its terms': [
      row('generated (tool)', { generated: { tool: 'tool' } }),
      /crate\.png: .*terms it was made under are not recorded/,
    ],
    'a font and a library with no row': [
      (s) => ship(s, { 'Assets/Fonts/a.ttf': ['f', null], 'Assets/Plugins/b.dll': ['d', null] }),
      /a\.ttf: no licence[\s\S]*b\.dll: no licence/,
    ],
    'a non-commercial voice': [(s) => voiceBank(s, 'CC-BY-NC-SA-4.0'), /voice line assets\/voice\/en\/hello\.wav: .*is blocked/],
    'a voice whose terms name no licence': [(s) => voiceBank(s, 'ask the author'), /en\/hello\.wav: .*not one the studio knows/],
    'a voice with no terms': [(s) => voiceBank(s, ''), /en\/hello\.wav: .*not recorded/],
    'a voice bank that cannot be read': [(s) => write(path.join(s.root, 'assets/voice/bank.json'), '{'), /bank\.json cannot be read/],
    'a non-commercial package, whatever the settings say': [
      (s) => pkg(s, 'com.someone.kit', '1.0.0', { license: 'CC-BY-NC-4.0' }),
      /package com\.someone\.kit 1\.0\.0: .*is blocked/,
      { game: { release: { shotSize: [640, 640], packageLicences: { 'com.someone.kit': 'MIT' } } } },
    ],
    'a package that is not on this machine': [
      (s) => pkg(s, 'com.someone.kit', '1.0.0'),
      /com\.someone\.kit 1\.0\.0: no licence .*release\.packageLicences/,
    ],
    "a package from git with the engine's name": [
      (s) => pkg(s, 'com.unity.kit', 'https://example.invalid/kit.git'),
      /com\.unity\.kit .*no licence/,
    ],
    'packages that cannot be read': [
      (s) => write(path.join(s.root, PROJECT, 'Packages/packages-lock.json'), '{'),
      /packages-lock\.json cannot be read/,
    ],
    'no project': [(s) => fs.rmSync(path.join(s.root, 'engine'), { recursive: true }), /no engine project/],
  };
  const wrong = notRefused(cases);
  ok(
    `V412-15: each of ${Object.keys(cases).length} assets, voices and packages that may not ship refuses the package with its name and the reason`,
    !wrong.length,
    wrong,
  );
}

function notices() {
  const make = (flip) => {
    const s = studio({ game: { release: { shotSize: [640, 640], packageLicences: { 'com.other.kit': 'Apache-2.0' } } } });
    const files = Object.entries({
      'Assets/Models/crate.png': ['pixels', { licence: 'CC-BY 4.0', credit: 'Crate by Someone', source: 'https://example.invalid/crate' }],
      'Assets/Sounds/hit.wav': [
        'sound',
        { licence: 'generated (tool)', source: 'C:\\Users\\someone\\hit.wav', generated: { tool: 'tool', terms: 'paid plan' } },
      ],
      'Assets/Fonts/a.ttf': ['font', { licence: 'OFL-1.1' }],
    });
    ship(s, Object.fromEntries(flip ? files.reverse() : files));
    // None of these is somebody's file in the game: an editor picture, a test's, one the editor baked from a scene.
    for (const f of [
      'Assets/Editor/icon.png',
      'Assets/Tests/t.png',
      'Assets/Scenes/Main/Lightmap-0_comp_light.exr',
      'Assets/Scenes/Main.unity',
    ])
      write(path.join(s.root, PROJECT, f), 'x');
    voiceBank(s, 'CC0-1.0');
    const kits = [
      () => pkg(s, 'com.someone.kit', '1.2.0', { license: 'MIT' }, 'Copyright Someone\r\nMIT text\r\n'),
      () => pkg(s, 'com.other.kit', '3.0.0', { license: 'SEE LICENSE IN x' }),
    ];
    for (const add of flip ? kits.reverse() : kits) add();
    return pack(s);
  };
  const [a, b] = [make(false), make(true)];
  const text = a.ok ? read(path.join(a.dir, 'game/THIRD-PARTY-NOTICES.txt')) : '';
  const m = a.ok ? JSON.parse(read(path.join(a.dir, 'manifest.json'))) : { files: [], checks: [] };
  const order = [
    'Assets/Fonts/a.ttf',
    'Assets/Models/crate.png',
    'Assets/Sounds/hit.wav',
    'voice line assets/voice/en/hello.wav',
    'com.other.kit 3.0.0',
    'com.someone.kit 1.2.0',
    'com.unity.ugui 2.0.0',
    'Copyright Someone\nMIT text',
  ].map((x) => text.indexOf(x));
  ok(
    'V412-16: THIRD-PARTY-NOTICES.txt is in the game folder and the manifest, and names every file, voice and package with its licence, credit and licence text, in one order',
    a.ok &&
      order.every((x, i) => x > (order[i - 1] ?? -1)) &&
      /Credit: Crate by Someone/.test(text) &&
      /Licence: Apache-2\.0/.test(text) &&
      /Unity package terms/.test(text) &&
      m.files.some((f) => f.path === 'game/THIRD-PARTY-NOTICES.txt') &&
      verifyPackage(a.dir).ok &&
      m.checks.some((c) => c.id === 'licences' && c.ok),
    { a, order, text },
  );
  ok(
    'V412-17: the same content in another order gives the same bytes, and no editor file, test file or path of the PC is in them',
    b.ok && read(path.join(b.dir, 'game/THIRD-PARTY-NOTICES.txt')) === text && !/icon\.png|t\.png|Lightmap|someone\\hit|\r/.test(text),
    { b, text },
  );
}

function hygiene() {
  const put = (f, x) => (s) => write(path.join(s.build, f), x);
  const cases = {
    'steam_appid.txt': [put('steam_appid.txt', '480'), /steam_appid\.txt is a development file/],
    'steam_appid.txt in a folder, in capitals': [put('Game_Data/Plugins/STEAM_APPID.TXT', '480'), /STEAM_APPID\.TXT is a development file/],
    'a notices file of its own': [put('THIRD-PARTY-NOTICES.txt', 'mine'), /the packager writes that file/],
    'a Windows user path': [
      put('Game_Data/StreamingAssets/a.json', '{\n"x": "C:\\\\Users\\\\Some One\\\\game\\\\a.png"}'),
      /path-leaks: Game_Data\/StreamingAssets\/a\.json:2 holds/,
    ],
    'a Mac user path': [put('a.cfg', 'one\r\ntwo\r\nroot=/Users/someone/game'), /path-leaks: a\.cfg:3 holds/],
    'a Linux user path': [put('a.txt', 'file:///home/someone/game'), /path-leaks: a\.txt:1 holds/],
    'a user path in UTF-16': [put('a.ini', Buffer.from('\uFEFFx\nC:/Users/someone/x', 'utf16le')), /path-leaks: a\.ini:2 holds/],
    'a user path in a credit': [
      (s) => ship(s, { 'Assets/a.png': ['p', { licence: 'CC-BY 4.0', credit: 'see /home/someone/credits.txt' }] }),
      /path-leaks: game\/THIRD-PARTY-NOTICES\.txt:\d+ holds/,
    ],
  };
  const wrong = notRefused(cases);
  ok(
    `V412-18: each of ${Object.keys(cases).length} files of a developer, or with a path of their PC, refuses the package with the file (and the line)`,
    !wrong.length,
    wrong,
  );
  const s = studio();
  put('Game_Data/data.bin', Buffer.from('\0\0C:\\Users\\someone\\x'))(s);
  put(
    'Game_Data/fine.txt',
    'https://example.invalid/home/page/ https://home/a/b C:\\Users\\Public\\x C:\\Users\\<name>\\x /home/ {/users/me/items} data/home/x/',
  )(s);
  const r = pack(s);
  const said = r.ok ? JSON.parse(read(path.join(r.dir, 'manifest.json'))).checks.find((c) => c.id === 'path-leaks') : null;
  ok(
    'V412-19: web addresses, shared folders and placeholders are no leak; a binary file is skipped, and the manifest says so',
    r.ok && /[1-9]\d* binary files skipped/.test(said?.why),
    { r, said },
  );
}

function stripping() {
  const line = '<assembly fullname="Sim" preserve="all"/>';
  const at = (s, f) => path.join(s.root, PROJECT, f);
  const settings = (n, eol = '\n') =>
    ['PlayerSettings:', '  scriptingBackend:', '    Android: 1', `    Standalone: ${n}`, '  il2cppCompilerConfiguration: {}', ''].join(eol);
  const judge = (n, link, o = {}, eol = '\n') => {
    const s = studio();
    write(at(s, SETTINGS), settings(n, eol));
    if (link === null) fs.rmSync(at(s, 'Assets/link.xml'));
    else write(at(s, 'Assets/link.xml'), link);
    return strippingRules(path.join(s.root, PROJECT), o).problems.join();
  };
  const refused = (t) => t.includes(line);
  const bad = [
    null,
    '<linker></linker>',
    `<linker><!-- ${line} --></linker>`,
    '<linker><assembly fullname="Other" preserve="all"/></linker>',
    '<linker><assembly fullname="Sim" preserve="nothing"/></linker>',
    '<linker><assembly fullname="Sim"><type fullname="S.A"/></assembly></linker>',
  ].map((x) => judge(1, x));
  const good = [
    LINK,
    '<linker><assembly fullname="Sim"/></linker>',
    "<linker>\r\n<assembly preserve='all' fullname='Sim'>\r\n</assembly></linker>",
  ].map((x) => judge(1, x));
  ok(
    'V412-20: with IL2CPP in ProjectSettings a link.xml has to keep the whole save assembly, and the refusal holds the line to add; Mono needs none',
    bad.every(refused) &&
      refused(judge(1, null, {}, '\r\n')) &&
      good.every((x) => x === '') &&
      judge(0, null) === '' &&
      refused(judge(0, null, { il2cpp: true })),
    { bad, good },
  );
  const s = studio({ ship: { ...SHIP, backend: 'Mono2x' } });
  write(at(s, SETTINGS), settings(1));
  fs.rmSync(at(s, 'Assets/link.xml'));
  const r = pack(s);
  const mono = studio({ ship: { ...SHIP, backend: 'Mono2x' } });
  fs.rmSync(at(mono, 'Assets/link.xml'));
  const fine = pack(mono);
  ok(
    'V412-21: the packager refuses an IL2CPP game without it, packs a Mono one, and never says that saving in the player was tested',
    !r.ok &&
      refused(r.problems.join()) &&
      empty(s) &&
      fine.ok &&
      JSON.parse(read(path.join(fine.dir, 'manifest.json'))).checks.some((c) => c.id === 'il2cpp' && c.ok === null),
    { r, fine },
  );
}

try {
  good();
  refusals();
  door();
  lanes();
  rest();
  licences();
  notices();
  hygiene();
  stripping();
} catch (err) {
  ok('V412-99: the script runs to its end', false, err.stack);
} finally {
  fs.rmSync(T, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
}
end('V4-12');
