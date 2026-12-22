#!/usr/bin/env node
/**
 * qa/verify-v4-12-release-pipeline.mjs — the store package: a stand-in release player (qa/pipeline-probes/visual-qa.mjs) is
 * packed, started and photographed by the real packager; each kind of build that may not ship is refused and leaves
 * nothing behind. The bridge's store-build door is judged on the real StudioBridge.cs as a compiler with SHIP_BUILD would
 * see it. Nothing is uploaded. "structure" ids read C# as text only: the store build itself needs an editor.
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import release from '../harness/config-schemas/release.mjs';
import { build as unityBuild } from '../harness/unity.mjs';
import { packageRelease, verifyPackage } from '../harness/release-package.mjs';
import { releaseRules, visibleCode } from '../harness/pipelines/unity-validation/adapters/unity-release.mjs';
import { putPlayer } from './pipeline-probes/visual-qa.mjs';
import { checker, laneKit, onLf } from './verify-v4-10-save-migration.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const T = fs.mkdtempSync(path.join(os.tmpdir(), 'verify-v412-'));
const { ok, end } = checker();
const INFO = { schemaVersion: 1, development: false, productName: 'Sample', version: '1.2.0', unityVersion: '6000.3.0f1', target: 'StandaloneWindows64' };
const SHIP = { schemaVersion: 1, ship: true, defines: ['SHIP_BUILD'], backend: 'IL2CPP' };
/** This machine's memory and its other work are not what is tested. */
const deps = { headroom: () => ({ availRamGb: 64, commitHeadroomGb: 64 }), withHeavy: (root, what, job) => job(), statfs: () => ({ bavail: 1e9, bsize: 4096, blocks: 2e9 }) };
const read = (f) => fs.readFileSync(f, 'utf8');
const write = (f, text) => { fs.mkdirSync(path.dirname(f), { recursive: true }); fs.writeFileSync(f, text); };

let n = 0;
/** A studio with one build. how: the stand-in player's behaviour; code: its compiled code. */
function studio({ how = {}, info = INFO, ship = SHIP, code = 'nothing of note', game = {}, shot = null } = {}) {
  n += 1;
  const root = path.join(T, `s${n}`);
  const build = path.join(root, 'Build', 'Store');
  write(path.join(root, 'studio/game.json'), JSON.stringify({ release: { shotSize: [640, 640] }, ...game }));
  write(path.join(root, 'studio/world/visual-presets.json'), JSON.stringify({ presets: [{ preset: 'wide', ui: false }, { preset: 'close', ui: false }, { preset: 'hud', ui: true }] }));
  putPlayer(ROOT, build, how, info);
  const player = path.join(build, 'player.mjs');
  const size = shot ? JSON.stringify(shot) : '[Number(arg(\'-studioTourWidth\')) || 320, Number(arg(\'-studioTourHeight\')) || 180]';
  // It draws the size it is asked for. The stand-in's launcher starts the script by its first path, so what a real player
  // would leave beside itself is written into the packed copy by name.
  const shelf = path.join(root, 'dist', 'storefront');
  const litter = `for (const d of fs.readdirSync(${JSON.stringify(shelf)})) fs.writeFileSync(path.join(${JSON.stringify(shelf)}, d, 'game', 'left.txt'), 'x');\n`;
  write(player, read(player).replace('const [W, H] = [320, 180];', () => `const [W, H] = ${size};`) + (how.litter ? litter : ''));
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
  const s = studio({ game: { release: { shotSize: [640, 640], steam: { appId: 480, depotId: 481 }, itch: { target: 'someone/sample' } } } });
  const r = pack(s);
  const m = r.ok ? JSON.parse(read(path.join(r.dir, 'manifest.json'))) : null;
  const has = (f) => fs.existsSync(path.join(r.dir || T, f));
  ok('V412-01: a release build is packed: the game, two clean pictures without the interface, a manifest with a hash of every file',
    r.ok && m.version === '1.2.0' && m.pictures.join() === 'screenshots/wide.png,screenshots/close.png' && m.files.length > 5
    && m.files.every((f) => /^[0-9a-f]{64}$/.test(f.sha256)) && m.checks.some((c) => c.id === 'dev-doors' && c.ok), { r, m });
  ok('V412-02: what a build leaves for its developers is not in it', r.ok && has('game/Game_Data/Managed/Game.dll') && !m.files.some((f) => /DoNotShip|DontShip|\.pdb|studio-/.test(f.path)), m?.files);
  const steam = r.ok ? read(path.join(r.dir, 'steam/app_build_480.vdf')) : '';
  ok('V412-03: the Steam script and the itch.io manifest name the player and the depot, set nothing live and hold no account',
    /"AppID" "480"/.test(steam) && /"481"/.test(steam) && /"SetLive" ""/.test(steam) && has('game/.itch.toml') && r.next.length === 2 && /butler push game someone\/sample:windows/.test(r.next.join()), { steam, next: r.next });
  if (!r.ok) return;
  const clean = verifyPackage(r.dir);
  write(path.join(r.dir, 'game/Game_Data/Managed/Game.dll'), 'other');
  write(path.join(r.dir, 'game/extra.dll'), 'x');
  fs.rmSync(path.join(r.dir, 'screenshots/wide.png'));
  const dirty = verifyPackage(r.dir);
  ok('V412-04: a file that was changed, added or taken away after the packing is found', clean.ok && dirty.problems.length === 3, { clean, dirty });
  const again = pack(s);
  ok('V412-05: a version is packed once: the package that is there is never written over', !again.ok && /already packed/.test(again.problems.join()), again);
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
  const wrong = Object.entries(bad).map(([what, [o, re]]) => {
    const s = studio(o);
    const r = pack(s);
    return !r.ok && re.test(r.problems.join('; ')) && empty(s) ? null : { what, r, left: empty(s) ? [] : fs.readdirSync(s.shelf) };
  }).filter(Boolean);
  ok(`V412-06: each of ${Object.keys(bad).length} builds that may not ship is refused with its reason and leaves nothing in dist/storefront`, !wrong.length, wrong);
  const s = studio();
  const blind = pack(s, { statfs: () => { throw new Error('no'); } });
  const full = pack(s, { statfs: () => ({ bavail: 1000, bsize: 4096, blocks: 2e9 }) });
  const ram = pack(s, { headroom: () => ({ availRamGb: null, commitHeadroomGb: null }) });
  ok('V412-07: nothing is packed when free disk is unknown or short, or free memory is unknown', /free disk is unknown/.test(blind.problems.join()) && /GB is needed/.test(full.problems.join())
    && /availRamGb unknown/.test(ram.problems.join()) && empty(s), { blind, full, ram });
}

const BRIDGE = 'Assets/Game/StudioBridge.cs';
const SETTINGS = 'ProjectSettings/ProjectSettings.asset';
const withDefine = (d) => (t) => `${t.replace(/^ {2}scriptingDefineSymbols:.*\n(?: {4}.*\n)*/m, '').trimEnd()}\n  scriptingDefineSymbols:\n    Standalone: MY_GAME;${d}\n`;
const open = (t) => t.replace(/^#if SHIP_BUILD.*\n\s*return false;\n#else\n/m, '').replace(/(return error == null;\n)#endif\n/, '$1');

function door() {
  const cs = read(path.join(ROOT, 'engine/_unity', BRIDGE));
  const body = (defines) => /static bool TryParseArgs[\s\S]*?\n {8}\}/.exec(visibleCode(cs, defines))?.[0] || '';
  const [ship, play] = [body(['SHIP_BUILD']), body([])];
  ok('V412-08: with SHIP_BUILD the bridge\'s argument reader is "return false" and no flag of it is left; every other build has all of it',
    /error = null;\s*return false;\s*\}$/.test(ship) && !/"-studioBridge/.test(ship) && (play.match(/"-studioBridge\w*"/g) || []).length === 4 && !/return false;\s*\}$/.test(play), { ship, play });
  const v = (t, ...d) => visibleCode(t, d).trim();
  const nest = '#if A && !(B || C)\n1\n#elif B\n2\n#if C\n3\n#endif\n#else\n4\n#endif';
  ok('V412-09: conditions are read as the compiler does: brackets, not, and, or, elif, nesting; one that cannot be read is an error',
    v(nest, 'A') === '1' && v(nest, 'B') === '2' && v(nest, 'B', 'C') === '2\n3' && v(nest) === '4' && (() => { try { v('#if A +\n#endif'); return false; } catch { return true; } })());
  const dir = path.join(T, 'project');
  for (const f of [BRIDGE, SETTINGS]) write(path.join(dir, f), read(path.join(ROOT, 'engine/_unity', f)));
  const clean = releaseRules(dir);
  write(path.join(dir, BRIDGE), onLf(cs, open));
  const left = releaseRules(dir);
  ok('V412-10: a bridge without its store-build door is refused, and the shipped one passes', onLf(cs, open) !== cs && !clean.problems.length && /still answers -studioBridge/.test(left.problems.join()), { clean, left });
}

function lanes() {
  const lane = laneKit(path.join(T, 'lane'));
  const [cheat, bridge, fine] = [lane({ [SETTINGS]: withDefine('DEV_CHEATS') }), lane({ [BRIDGE]: open }), lane({ [SETTINGS]: withDefine('MY_FLAG') })];
  ok('V412-11: the engine train\'s lane check hands back a lane that defines the cheats for every build or opens the door; another define passes',
    cheat.ok === false && /defines DEV_CHEATS for every build/.test(cheat.why) && bridge.ok === false && /still answers/.test(bridge.why) && fine.ok === true, { cheat, bridge, fine });
}

function rest() {
  const bad = release.validate({ release: { maxSizeMb: 0, steam: { appId: 1 }, itch: { target: 'x' }, shotSize: [10, 10], x: 1 } });
  ok('V412-12: the settings are checked', bad.length === 5 && !release.validate({ release: { itch: { target: 'a/b' } } }).length, bad);
  const asked = unityBuild(path.join(T, 'project'), 'store').problems.join();
  ok('V412-13: the harness\'s build command knows the store build', !/unknown build target/.test(asked) && asked !== '', asked);
  const cs = read(path.join(ROOT, 'engine/_unity/Assets/Editor/StudioReleaseBuild.cs'));
  const builder = read(path.join(ROOT, 'engine/_unity/Assets/Editor/StudioBuild.cs'));
  ok('V412-14-structure: StudioReleaseBuild.cs defines SHIP_BUILD for its own build only, is no development build and can see StudioBuild.Scenes (text only: not compiled)',
    /extraScriptingDefines = new\[\] \{ ShipDefine \}/.test(cs) && /ShipDefine = "SHIP_BUILD"/.test(cs) && !/BuildOptions\.Development|SetScriptingDefineSymbols/.test(cs)
    && /internal static string\[\] Scenes\(\)/.test(builder), 'StudioBuild.Scenes is private');
}

try { good(); refusals(); door(); lanes(); rest(); } catch (err) { ok('V412-99: the script runs to its end', false, err.stack); } finally {
  fs.rmSync(T, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
}
end('V4-12');
