/**
 * qa/verify-pr07-asmdef.mjs — fail-before / pass-after regressions for PR-07 (asmdef modularity, mirrored .csproj
 * isolation, recursive simPurity + runCompiled, build scene 0 boots the game, lane read-sets, and the static stage run
 * by the engine gate on a game's own project). The checks that need .NET say SKIP and count as not run without it.
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { isMain } from '../harness/is-main.mjs';

const J = (x) => JSON.stringify(x);
const mk = (p) => { fs.mkdirSync(p, { recursive: true }); return p; };
const wf = (p, t) => { mk(path.dirname(p)); fs.writeFileSync(p, t); };
const rd = (p) => { try { return fs.readFileSync(p, 'utf8'); } catch { return null; } };
const url = (dir, rel) => pathToFileURL(path.join(dir, rel)).href;

async function testAutoRefAndScene({ dir, T, ok }) {
  const tpl = path.join(dir, 'engine', '_unity');
  const simAsm = JSON.parse(rd(path.join(tpl, 'Assets', 'Sim', 'Sim.asmdef')) || '{}');
  const gameAsm = JSON.parse(rd(path.join(tpl, 'Assets', 'Game', 'Game.asmdef')) || '{}');
  const edAsm = JSON.parse(rd(path.join(tpl, 'Assets', 'Editor', 'StudioEditor.asmdef')) || '{}');
  ok('PR07-01: Sim/Game/StudioEditor asmdefs set autoReferenced=false',
    simAsm.autoReferenced === false && gameAsm.autoReferenced === false && edAsm.autoReferenced === false,
    J({ sim: simAsm.autoReferenced, game: gameAsm.autoReferenced, ed: edAsm.autoReferenced }));

  const { TEST_SCENES, checkBuildScenes } = await import(url(dir, 'harness/engines/unity/craft.mjs'));
  const shipped = checkBuildScenes(tpl);
  const copy = mk(path.join(T, 'scenes'));
  for (const d of ['ProjectSettings', 'Assets/Scenes', 'Assets/Game']) fs.cpSync(path.join(tpl, d), path.join(copy, d), { recursive: true });
  const ebs = path.join(copy, 'ProjectSettings', 'EditorBuildSettings.asset');
  const text = rd(ebs);
  const planted = (t) => { wf(ebs, t); return checkBuildScenes(copy); };
  const off = planted(text.replace('enabled: 1', 'enabled: 0'));
  const gone = planted(text.replace('Scenes/Main.unity', 'Scenes/Gone.unity'));
  const wrongGuid = planted(text.replace(/guid: [0-9a-f]{32}/, `guid: ${'0'.repeat(32)}`));
  ok('PR07-02: build scene 0 is a scene the game boots in; the test world first, a missing scene or a wrong guid fails',
    shipped.ok && shipped.boot === 'Assets/Scenes/Main.unity'
    && !off.ok && /StudioTestWorld/.test(off.problems[0]) && !gone.ok && !wrongGuid.ok,
    J({ shipped, off, gone, wrongGuid }));

  const names = (re, src) => [...(src || '').matchAll(re)].map((m) => m[1]).sort();
  const refused = names(/string\.Equals\(scene, "([^"]+)"/g, rd(path.join(tpl, 'Assets', 'Game', 'GameDriver.cs')));
  const build = rd(path.join(tpl, 'Assets', 'Editor', 'StudioBuild.cs')) || '';
  const left = names(/"([^"]+)"/g, (build.match(/TestOnlyScenes = \{([^}]*)\}/) || [])[1]);
  ok('PR07-02b: the scenes GameDriver does not boot in, the ones StudioBuild leaves out and the check\'s list are the same',
    refused.length > 0 && J(refused) === J(left) && J(refused) === J([...TEST_SCENES].sort()), J({ refused, left, TEST_SCENES }));
}

async function testPurityAndRunSim({ dir, T, ok }) {
  const u = await import(url(dir, 'harness/engines/unity/unity.mjs'));
  const fix = mk(path.join(T, 'purity'));
  wf(path.join(fix, 'Assets/Sim/Sim.asmdef'), J({ name: 'Sim', references: [], autoReferenced: false, noEngineReferences: true }));
  wf(path.join(fix, 'Assets/Sim/Sub/Sub.asmdef'), J({
    name: 'Sim.Sub', references: ['UnityEngine.CoreModule'], autoReferenced: false, noEngineReferences: false,
  }));
  wf(path.join(fix, 'Assets/Sim/Sub/Sneaky.cs'), [
    'public class Sneaky {',
    '  double a(double x) => System.Math.Sin(x);',
    '  float b(float x) => System.MathF.Cos(x);',
    '  int c(string s) => s.GetHashCode();',
    '}',
  ].join('\n'));
  const r = u.simPurity(fix);
  const has = (re) => r.problems.some((p) => re.test(p));
  ok('PR07-03: simPurity walks nested .asmdef recursively and bans Math.<trans>, MathF.*, .GetHashCode(',
    !r.ok && has(/noEngineReferences/) && has(/UnityEngine\.CoreModule/)
    && has(/Math transcendental/) && has(/MathF/) && has(/GetHashCode/),
    J(r));

  const unitySrc = rd(path.join(dir, 'harness', 'engines', 'unity', 'unity.mjs')) || '';
  ok('PR07-04: runSim routes dotnet test through runCompiled (compile-residue)',
    /from\s+['"][./]+compile-residue\.mjs['"]/.test(unitySrc) && /runCompiled\s*\(/.test(unitySrc),
    'missing runCompiled wiring in harness/engines/unity/unity.mjs');
}

async function testScaffolderAndDotnet({ dir, T, ok, skip }) {
  const { scaffoldUnitySystems } = await import(url(dir, 'scripts/scaffold-unity-systems.mjs'));
  const { checkSystemOwnership } = await import(url(dir, 'scripts/check-system-ownership.mjs'));
  const proj = path.join(T, 'scaffold-proj');
  const bible = {
    techProfile: { engine: 'unity', renderPipeline: 'URP' },
    systemMap: [
      { name: 'Alpha', dataReads: ['Assets/Data/Alpha/**'] },
      { name: 'Beta', dataReads: ['Assets/Data/Beta/**'] },
    ],
  };
  const sc = scaffoldUnitySystems({ root: dir, name: 'sample-mod', unityDir: proj, bible });
  const alphaAsm = JSON.parse(rd(path.join(proj, 'Assets/Systems/Alpha/Game.Alpha.asmdef')) || '{}');
  const betaAsm = JSON.parse(rd(path.join(proj, 'Assets/Systems/Beta/Game.Beta.asmdef')) || '{}');
  const coreAsm = JSON.parse(rd(path.join(proj, 'Assets/Core/Game.Core.asmdef')) || '{}');
  ok('PR07-05: scaffolder creates Game.Core + per-system runtime/EditMode/PlayMode asmdefs (autoReferenced=false)',
    sc.ok && coreAsm.autoReferenced === false && alphaAsm.autoReferenced === false && betaAsm.autoReferenced === false
    && fs.existsSync(path.join(proj, 'Assets/Tests/EditMode/Alpha/Game.Alpha.Tests.asmdef'))
    && fs.existsSync(path.join(proj, 'Assets/Tests/PlayMode/Alpha/Game.Alpha.PlayTests.asmdef')),
    J({ ok: sc.ok, core: coreAsm.autoReferenced, alpha: alphaAsm.autoReferenced }));

  // Verify SimTests.csproj no longer flattens Assets/Sim/**/*.cs or Assets/Tests/EditMode/**/*.cs
  const simTestsXml = rd(path.join(dir, 'engine/_unity/tools/SimTests/SimTests.csproj')) || '';
  const noFlatten = !simTestsXml.includes('Assets/Sim/**/*.cs')
    && !simTestsXml.includes('Assets/Tests/EditMode/**/*.cs')
    && simTestsXml.includes('ProjectReference');
  // Live dotnet isolation proof: break Beta with unauthorized cross-ref to Alpha; Alpha lane still passes, Beta fails!
  const alphaCsproj = path.join(proj, 'tools/Asmdefs/Game.Alpha.Tests/Game.Alpha.Tests.csproj');
  const betaCsproj = path.join(proj, 'tools/Asmdefs/Game.Beta.Tests/Game.Beta.Tests.csproj');
  const betaLogic = path.join(proj, 'Assets/Systems/Beta/BetaLogic.cs');
  const origBeta = rd(betaLogic);
  ok('PR07-06: SimTests.csproj compiles through ProjectReference, not a flattened source glob', noFlatten, simTestsXml);
  const isolated = 'PR07-06b: per-asmdef .csproj dotnet test isolates the Alpha lane and rejects a cross-boundary ref';
  const { dotnetBin } = await import(url(dir, 'harness/engines/unity/unity.mjs'));
  if (spawnSync(dotnetBin(), ['--version'], { encoding: 'utf8', windowsHide: true, timeout: 60000 }).status !== 0) {
    skip(isolated, 'dotnet not found');
    return ownershipCheck({ proj, checkSystemOwnership, ok });
  }
  const env = { ...process.env, DOTNET_CLI_TELEMETRY_OPTOUT: '1', DOTNET_NOLOGO: '1' };
  const rAlphaClean = spawnSync(dotnetBin(), ['test', alphaCsproj], { encoding: 'utf8', env, timeout: 120000, windowsHide: true });
  wf(betaLogic, 'using Game.Alpha;\nnamespace Game.Beta { public static class BetaLogic { public static int Compute(int a, int b) => AlphaLogic.Compute(a, b); } }\n');
  const rBetaCross = spawnSync(dotnetBin(), ['test', betaCsproj], { encoding: 'utf8', env, timeout: 120000, windowsHide: true });
  const rAlphaStill = spawnSync(dotnetBin(), ['test', alphaCsproj], { encoding: 'utf8', env, timeout: 120000, windowsHide: true });
  wf(betaLogic, origBeta);
  ok(isolated,
    rAlphaClean.status === 0 && rBetaCross.status !== 0 && /CS0246|CS0234/.test(rBetaCross.stdout + rBetaCross.stderr)
    && rAlphaStill.status === 0,
    J({
      alphaClean: rAlphaClean.status, betaCross: rBetaCross.status, alphaStill: rAlphaStill.status,
      betaOut: (rBetaCross.stdout + rBetaCross.stderr).slice(0, 400),
    }));

  return ownershipCheck({ proj, checkSystemOwnership, ok });
}

function ownershipCheck({ proj, checkSystemOwnership, ok }) {
  const cleanOwn = checkSystemOwnership(proj);
  const unownedCs = path.join(proj, 'Assets/Systems/Stray.cs');
  wf(unownedCs, 'public class Stray {}\n');
  const badOwn = checkSystemOwnership(proj);
  fs.rmSync(unownedCs, { force: true });
  ok('PR07-07: check-system-ownership passes clean project and fails on unowned .cs under Assets/Systems/',
    cleanOwn.ok && !badOwn.ok && badOwn.problems.some((p) => /unowned/i.test(p)),
    J({ cleanOwn, badOwn }));
}

/** A copy of the studio with a real game named, so the engine commands run for real and touch nothing here. */
function studioCopy(dir, T) {
  const S = path.join(T, 'studio-copy');
  const skipped = /(^|[\\/])(\.git|\.lanes|\.studio|node_modules|hub)([\\/]|$)/;
  fs.cpSync(dir, S, { recursive: true, filter: (f) => !skipped.test(path.relative(dir, f)) });
  if (fs.existsSync(path.join(dir, 'node_modules'))) {
    fs.symlinkSync(fs.realpathSync(path.join(dir, 'node_modules')), path.join(S, 'node_modules'), 'junction');
  }
  const cart = path.join(S, 'cartridges', 'sample-mod');
  fs.cpSync(path.join(S, 'cartridges', 'example-sim'), cart, { recursive: true });
  const cj = path.join(cart, 'cartridge.json');
  if (fs.existsSync(cj)) wf(cj, J({ ...JSON.parse(rd(cj)), name: 'sample-mod', id: 'GAME-SAMPLE' }));
  wf(path.join(S, 'studio', 'game.json'), J({ cartridge: 'sample-mod', dimension: '2d' }));
  return S;
}

function testTrackStartAndGate({ dir, T, ok }) {
  const S = studioCopy(dir, T);
  const env = { ...process.env, STUDIO_MAIN_ROOT: '', STUDIO_LOCK_OWNER: 'verify-pr07', AGENT_EVENTS_FILE: path.join(S, '.studio', 'events.jsonl') };
  const node = (args) => spawnSync(process.execPath, args, { cwd: S, env, encoding: 'utf8', windowsHide: true, timeout: 180000 });
  const start = node(['harness/engine.mjs', 'start', 'unity', '--by', 'verify']);
  const U = path.join(S, 'engine', 'sample-mod');
  const deps = JSON.parse(rd(path.join(U, 'Packages', 'manifest.json')) || '{}').dependencies || {};
  ok('PR07-09: starting a Unity track scaffolds the project (Game.Core, csproj mirrors, the game\'s dimension) with no extra flag',
    start.status === 0 && fs.existsSync(path.join(U, 'Assets/Core/Game.Core.asmdef')) && fs.existsSync(path.join(U, 'tools/Asmdefs/systems.json'))
    && Boolean(deps['com.unity.2d.sprite']) && fs.existsSync(path.join(U, 'engine.json')),
    J({ status: start.status, err: String(start.stderr).slice(-600), deps }));

  const tf = path.join(U, 'engine.json');
  wf(tf, J({ ...JSON.parse(rd(tf) || '{}'), gate: `"${process.execPath}" -e 0` }));
  const clean = node(['scripts/check-engine.mjs']);
  wf(path.join(U, 'Assets/Systems/Stray.cs'), 'public class Stray {}\n');
  const stray = node(['scripts/check-engine.mjs']);
  fs.rmSync(path.join(U, 'Assets/Systems/Stray.cs'));
  wf(path.join(S, 'studio', 'game.json'), J({ cartridge: 'sample-mod', dimension: '2d', renderPipeline: 'HDRP' }));
  const pipe = node(['scripts/check-engine.mjs']);
  ok('PR07-10: the engine gate runs the static stage on the game\'s own project: an unowned file or a wrong pipeline fails it',
    clean.status === 0 && /static: pipeline URP.*dimension 2d/.test(clean.stdout)
    && stray.status === 1 && /static FAIL ownership: unowned/.test(stray.stderr)
    && pipe.status === 1 && /static FAIL craft: .*disagrees/.test(pipe.stderr),
    J({ clean: [clean.status, clean.stdout.slice(-300), clean.stderr.slice(-500)], stray: stray.stderr.slice(-300), pipe: pipe.stderr.slice(-300) }));
}

async function testReadSetsAndConfig({ dir, T, ok }) {
  const modPath = path.join(dir, 'harness', 'engines', 'unity', 'modularity.mjs');
  if (!fs.existsSync(modPath)) {
    ok('PR07-08: lane read-sets resolve GUID/name closures, reject cycles, union dataReads, and fail closed', false, 'module missing');
    return;
  }
  const mod = await import(url(dir, 'harness/engines/unity/modularity.mjs'));
  const { checkGameConfig } = await import(url(dir, 'harness/game-config-check.mjs'));
  const u = mk(path.join(T, 'readsets'));
  wf(path.join(u, 'Assets/Core/Game.Core.asmdef'), J({ name: 'Game.Core', references: [], autoReferenced: false, noEngineReferences: true }));
  wf(path.join(u, 'Assets/Core/Game.Core.asmdef.meta'), 'fileFormatVersion: 2\nguid: 11111111111111111111111111111111\n');
  wf(path.join(u, 'Assets/Systems/Alpha/Game.Alpha.asmdef'), J({
    name: 'Game.Alpha', references: ['GUID:11111111111111111111111111111111'], autoReferenced: false, noEngineReferences: true,
  }));
  wf(path.join(u, 'Assets/Systems/Beta/Game.Beta.asmdef'), J({
    name: 'Game.Beta', references: ['Game.Core'], autoReferenced: false, noEngineReferences: true,
  }));
  wf(path.join(u, 'Assets/Tests/EditMode/Alpha/Game.Alpha.Tests.asmdef'), J({
    name: 'Game.Alpha.Tests', references: ['Game.Alpha'], includePlatforms: ['Editor'],
    defineConstraints: ['UNITY_INCLUDE_TESTS'], autoReferenced: false, noEngineReferences: true,
  }));
  wf(path.join(u, 'Assets/Tests/EditMode/Beta/Game.Beta.Tests.asmdef'), J({
    name: 'Game.Beta.Tests', references: ['Game.Beta'], includePlatforms: ['Editor'],
    defineConstraints: ['UNITY_INCLUDE_TESTS'], autoReferenced: false, noEngineReferences: true,
  }));
  wf(path.join(u, 'Assets/Tests/EditMode/Broken/Game.Broken.Tests.asmdef'), J({
    name: 'Game.Broken.Tests', references: ['GUID:deadbeefdeadbeefdeadbeefdeadbeef'], includePlatforms: ['Editor'],
    defineConstraints: ['UNITY_INCLUDE_TESTS'], autoReferenced: false, noEngineReferences: true,
  }));
  const rs = mod.deriveLaneReadSets({
    unityDir: u,
    gameConfig: { shards: { 'Game.Alpha.Tests': { dataReads: ['Assets/Data/Alpha/**'] } } },
  });
  const affAlpha = mod.affectedTestAssemblies(['Assets/Systems/Alpha/AlphaLogic.cs'], rs);
  const affCore = mod.affectedTestAssemblies(['Assets/Core/Clock.cs'], rs);
  const affData = mod.affectedTestAssemblies(['Assets/Data/Alpha/table.json'], rs);
  const args = mod.scopedEditModeArgs(['Game.Alpha.Tests', 'Game.Beta.Tests']);
  const shardsCfg = (await import(url(dir, 'harness/config-schemas/shards.mjs'))).default;
  const badShards = [{ shards: [] }, { shards: { A: { dataReads: 'x' } } }, { shards: { A: { reads: ['../up'] } } }, { shards: { A: { reed: [] } } }];
  const shardsJudged = shardsCfg.validate({ shards: { A: { dataReads: ['Assets/**'], reads: ['**/*'] }, globalDataReads: ['Data/**'] } }).length === 0
    && badShards.every((c) => shardsCfg.validate(c).length === 1);
  const cfgCheck = checkGameConfig({ config: { strict: true }, shards: { 'Game.Alpha.Tests': { dataReads: [] } } }, { topKeys: ['shards'] });

  // Cycle rejection check
  wf(path.join(u, 'Assets/Core/Game.Core.asmdef'), J({ name: 'Game.Core', references: ['Game.Beta'], autoReferenced: false, noEngineReferences: true }));
  const cyc = mod.deriveLaneReadSets({ unityDir: u });

  ok('PR07-08: lane read-sets resolve GUID/name closures, reject cycles, union dataReads, fail closed, and game.json#shards validates',
    rs.ok
    && rs.shards['Game.Alpha.Tests']?.closure.includes('Game.Core')
    && rs.shards['Game.Alpha.Tests']?.reads.includes('Assets/Data/Alpha/**')
    && rs.shards['Game.Broken.Tests']?.fallbackAll === true
    && rs.shards['Game.Broken.Tests']?.reads.includes('**/*')
    && affAlpha.includes('Game.Alpha.Tests') && !affAlpha.includes('Game.Beta.Tests')
    && affCore.includes('Game.Alpha.Tests') && affCore.includes('Game.Beta.Tests')
    && affData.includes('Game.Alpha.Tests') && !affData.includes('Game.Beta.Tests')
    && args[0] === '-assemblyNames' && args[1] === 'Game.Alpha.Tests;Game.Beta.Tests' && !args.includes('-quit')
    && !cyc.ok && cyc.cycles.length > 0
    && cfgCheck.errors.length === 0 && shardsJudged,
    J({ affAlpha, affCore, affData, broken: rs.shards['Game.Broken.Tests'], args, cyc: cyc.cycles, cfgCheck, shardsJudged }));
}

export async function verify({ dir, report, tmpRoot, skip = () => {} }) {
  const T = mk(path.join(tmpRoot, `pr07-${process.pid}`));
  const ok = (name, cond, detail) => report(name, Boolean(cond), cond ? '' : String(detail).slice(0, 1200));
  await testAutoRefAndScene({ dir, T, ok });
  await testPurityAndRunSim({ dir, T, ok });
  await testScaffolderAndDotnet({ dir, T, ok, skip });
  testTrackStartAndGate({ dir, T, ok });
  await testReadSetsAndConfig({ dir, T, ok });
}

if (isMain(import.meta.url)) {
  const dir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
  const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'verify-pr07-'));
  let bad = 0; let total = 0; let skipped = 0;
  const report = (label, pass, detail = '') => {
    total += 1;
    console.log(`${pass ? 'PASS' : 'FAIL'} ${label}${pass ? '' : ` -> ${detail}`}`);
    if (!pass) bad += 1;
  };
  const skip = (label, why) => { skipped += 1; console.log(`SKIP ${label}: ${why}`); };
  verify({ dir, report, tmpRoot, skip })
    .catch((e) => { bad += 1; console.error(`[pr07] ERROR ${e.stack || e}`); })
    .finally(() => {
      fs.rmSync(tmpRoot, { recursive: true, force: true });
      console.log(`PR-07 verify summary: ${total - bad}/${total} PASS${skipped ? `, ${skipped} not run` : ''}`);
      process.exit(bad ? 1 : 0);
    });
}
