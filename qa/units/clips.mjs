/**
 * qa/units/clips.mjs — seconds, not minutes, from a changed rule to moving pictures (harness/engines/unity/dev-player.mjs) and the file a clip travels
 * in (harness/clip-file.mjs). The editor and the player are stand-ins here; scripts/clip-smoke.mjs films a real built player in CI.
 */
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { pathToFileURL } from 'node:url';

const DOTNET = process.env.STUDIO_DOTNET || 'dotnet';
/** A "player": it says which rules it was started with and draws two frames. */
const PLAYER = `const fs = require('fs'), path = require('path');
const a = (k) => process.argv[process.argv.indexOf(k) + 1];
if (fs.existsSync(path.join(a('-studioData'), 'crash'))) { fs.writeFileSync(a('-logFile'), 'NullReferenceException: no hero\\n'); process.exit(3); }
const out = a('-studioClip');
fs.mkdirSync(out, { recursive: true });
fs.writeFileSync(path.join(out, '000.jpg'), 'one'); fs.writeFileSync(path.join(out, '001.jpg'), 'three');
fs.writeFileSync(path.join(out, 'clip.json'), JSON.stringify({ seed: a('-studioSeed'), rules: fs.statSync(path.join(__dirname, 'Game_Data/Managed/Sim.dll')).size }));`;

export default async function unit({ dir, report, tmpRoot }) {
  const load = (rel) => import(pathToFileURL(path.join(dir, rel)).href);
  const { clip, needsEditor, playerKey } = await load('harness/engines/unity/dev-player.mjs');
  const { packClip } = await load('harness/clip-file.mjs');
  const root = path.join(tmpRoot, 'clips');
  const project = path.join(root, 'game');
  const put = (rel, text) => {
    fs.mkdirSync(path.dirname(path.join(project, rel)), { recursive: true });
    fs.writeFileSync(path.join(project, rel), text);
  };
  fs.mkdirSync(path.join(root, '.studio'), { recursive: true });
  put('Assets/Game/StudioClip.cs', '// films');
  put('Assets/Game/Resources/StudioTuning.json', '{}');
  put('Assets/Sim/Rules.cs', 'public static class Rules { public const int Jump = 3; }');

  report(
    'rules, numbers and levels need no editor; the view, a model or a package does',
    !needsEditor([
      'Assets/Sim/Rules.cs',
      'Assets/Game/Resources/StudioTuning.json',
      'Assets/Game/Resources/StudioLevel.txt',
      'golden.json',
    ]) &&
      needsEditor(['Assets/Game/Kit/View.cs']) &&
      needsEditor(['Assets/Models/fox.glb']) &&
      needsEditor(['Packages/manifest.json']),
  );
  const key = playerKey(project);
  put('Assets/Sim/Rules.cs', 'public static class Rules { public const int Jump = 4; }');
  const same = playerKey(project) === key;
  put('Assets/Game/StudioClip.cs', '// films twice');
  report('the kept player is known by what the editor made it of', same && playerKey(project) !== key);

  if (spawnSync(DOTNET, ['--version'], { windowsHide: true }).status !== 0) return report('NOT RUN here: clips need .NET', !process.env.CI);
  let builds = 0;
  const exe = process.platform === 'win32' ? 'Game.exe' : 'Game.x86_64';
  const make = (_project, _target, o) => {
    builds += 1;
    fs.mkdirSync(path.join(o.out, 'Game_Data', 'Managed'), { recursive: true });
    fs.writeFileSync(path.join(o.out, 'Game_Data', 'Managed', 'Sim.dll'), 'the rules it was built with');
    fs.writeFileSync(path.join(o.out, exe), PLAYER);
    return { ok: true, problems: [] };
  };
  const film = () => clip({ project, out: path.join(root, 'out'), root, make, seed: 7, wrap: [process.execPath] });
  const first = film();
  put(
    'Assets/Sim/Rules.cs',
    'public static class Rules { public const int Jump = 5; public static string More() { return "a rule that was not there"; } }',
  );
  const second = film();
  report(
    'a changed rule is filmed without the editor, with the new rules',
    first.ok && first.built && second.ok && !second.built && builds === 1 && first.facts.seed === '7' && second.facts.rules > 100,
    JSON.stringify([first, second]).slice(0, 900),
  );
  const [keptDir] = fs.readdirSync(path.join(root, '.studio', 'dev-player'));
  report(
    'the kept player keeps its own rules',
    fs.readFileSync(path.join(root, '.studio/dev-player', keptDir, 'Game_Data/Managed/Sim.dll'), 'utf8') === 'the rules it was built with',
  );
  put('Assets/Sim/Rules.cs', 'public static class Rules { public const int Jump = ; }');
  report('rules that do not compile are named, not filmed', /do not compile: .*CS\d+/.test(film().why || ''));
  put('Assets/Sim/Rules.cs', 'public static class Rules { }');
  put('Assets/Game/Resources/crash', '');
  report('a player that dies says why', /exit 3 after 0 frames .*NullReference/.test(film().why || ''));
  fs.rmSync(path.join(project, 'Assets/Game/Resources/crash'));

  const files = second.files.map((f) => path.join(root, 'frame-' + f));
  files.forEach((f, i) => fs.writeFileSync(f, i ? 'three' : 'one'));
  const b = packClip(files, 12);
  report(
    'a clip is one file: how fast, how many, how long each, then the frames',
    b.toString('latin1', 0, 4) === 'CLIP' &&
      b.readUInt32LE(4) === 12 &&
      b.readUInt32LE(8) === 2 &&
      b.readUInt32LE(12) === 3 &&
      b.toString('latin1', 20) === 'onethree',
  );
}
