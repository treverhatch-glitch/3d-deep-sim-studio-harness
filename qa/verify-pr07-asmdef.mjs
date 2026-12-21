/**
 * qa/verify-pr07-asmdef.mjs — fail-before / pass-after regressions for PR-07 (asmdef modularity, mirrored .csproj
 * isolation, recursive simPurity + runCompiled, StudioTestWorld scene & GameDriver.Boot guard, lane read-sets).
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath, pathToFileURL } from 'node:url';

const J = (x) => JSON.stringify(x);
const mk = (p) => { fs.mkdirSync(p, { recursive: true }); return p; };
const wf = (p, t) => { mk(path.dirname(p)); fs.writeFileSync(p, t); };
const rd = (p) => { try { return fs.readFileSync(p, 'utf8'); } catch { return null; } };
const url = (dir, rel) => pathToFileURL(path.join(dir, rel)).href;

async function testAutoRefAndScene({ dir, ok }) {
  const tpl = path.join(dir, 'engine', '_unity');
  const simAsm = JSON.parse(rd(path.join(tpl, 'Assets', 'Sim', 'Sim.asmdef')) || '{}');
  const gameAsm = JSON.parse(rd(path.join(tpl, 'Assets', 'Game', 'Game.asmdef')) || '{}');
  const edAsm = JSON.parse(rd(path.join(tpl, 'Assets', 'Editor', 'StudioEditor.asmdef')) || '{}');
  ok('PR07-01: Sim/Game/StudioEditor asmdefs set autoReferenced=false',
    simAsm.autoReferenced === false && gameAsm.autoReferenced === false && edAsm.autoReferenced === false,
    J({ sim: simAsm.autoReferenced, game: gameAsm.autoReferenced, ed: edAsm.autoReferenced }));

  const scenePath = path.join(tpl, 'Assets', 'Scenes', 'StudioTestWorld.unity');
  const buildSet = rd(path.join(tpl, 'ProjectSettings', 'EditorBuildSettings.asset')) || '';
  const drv = rd(path.join(tpl, 'Assets', 'Game', 'GameDriver.cs')) || '';
  const sceneText = rd(scenePath) || '';
  ok('PR07-02: StudioTestWorld.unity canonical, registered in EditorBuildSettings, and GameDriver.Boot guarded',
    fs.existsSync(scenePath)
    && sceneText.includes('Main Camera') && sceneText.includes('Directional Light')
    && sceneText.includes('EventSystem') && sceneText.includes('TestRoot')
    && buildSet.includes('Assets/Scenes/StudioTestWorld.unity')
    && /StudioTestWorld/.test(drv) && /-runTests/.test(drv),
    J({ exists: fs.existsSync(scenePath), inBuild: buildSet.includes('StudioTestWorld'), guarded: /StudioTestWorld/.test(drv) }));
}

async function testPurityAndRunSim({ dir, T, ok }) {
  const u = await import(url(dir, 'harness/unity.mjs'));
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

  const unitySrc = rd(path.join(dir, 'harness', 'unity.mjs')) || '';
  ok('PR07-04: runSim routes dotnet test through runCompiled (compile-residue)',
    /from\s+['"]\.\/compile-residue\.mjs['"]/.test(unitySrc) && /runCompiled\s*\(/.test(unitySrc),
    'missing runCompiled wiring in harness/unity.mjs');
}

async function testScaffolderAndDotnet({ dir, T, ok }) {
  const scPath = path.join(dir, 'scripts', 'scaffold-unity-systems.mjs');
  const ownPath = path.join(dir, 'scripts', 'check-system-ownership.mjs');
  const ngSrc = rd(path.join(dir, 'scripts', 'new-game.mjs')) || '';
  if (!fs.existsSync(scPath) || !fs.existsSync(ownPath)) {
    ok('PR07-05: scaffolder and check-system-ownership scripts exist and are wired from new-game', false, 'scripts missing');
    ok('PR07-06: mirrored per-asmdef .csproj files isolate single-lane dotnet test and reject cross-boundary refs', false, 'skipped');
    ok('PR07-07: check-system-ownership catches unowned files, autoReferenced=true, and cycles', false, 'skipped');
    return;
  }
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
  ok('PR07-05: scaffolder creates Game.Core + per-system runtime/EditMode/PlayMode asmdefs (autoReferenced=false) and new-game invokes it',
    sc.ok && coreAsm.autoReferenced === false && alphaAsm.autoReferenced === false && betaAsm.autoReferenced === false
    && fs.existsSync(path.join(proj, 'Assets/Tests/EditMode/Alpha/Game.Alpha.Tests.asmdef'))
    && fs.existsSync(path.join(proj, 'Assets/Tests/PlayMode/Alpha/Game.Alpha.PlayTests.asmdef'))
    && ngSrc.includes('scaffold-unity-systems.mjs'),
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
  const env = { ...process.env, DOTNET_CLI_TELEMETRY_OPTOUT: '1', DOTNET_NOLOGO: '1' };
  const rAlphaClean = spawnSync('dotnet', ['test', alphaCsproj], { encoding: 'utf8', env, timeout: 120000, windowsHide: true });
  wf(betaLogic, 'using Game.Alpha;\nnamespace Game.Beta { public static class BetaLogic { public static int Compute(int a, int b) => AlphaLogic.Compute(a, b); } }\n');
  const rBetaCross = spawnSync('dotnet', ['test', betaCsproj], { encoding: 'utf8', env, timeout: 120000, windowsHide: true });
  const rAlphaStill = spawnSync('dotnet', ['test', alphaCsproj], { encoding: 'utf8', env, timeout: 120000, windowsHide: true });
  wf(betaLogic, origBeta);
  ok('PR07-06: SimTests.csproj unflattened and per-asmdef .csproj dotnet test isolates Alpha lane & rejects cross-boundary ref',
    noFlatten && rAlphaClean.status === 0 && rBetaCross.status !== 0 && /CS0246|CS0234/.test(rBetaCross.stdout + rBetaCross.stderr)
    && rAlphaStill.status === 0,
    J({
      noFlatten, alphaClean: rAlphaClean.status, betaCross: rBetaCross.status, alphaStill: rAlphaStill.status,
      betaOut: (rBetaCross.stdout + rBetaCross.stderr).slice(0, 400),
    }));

  const cleanOwn = checkSystemOwnership(proj);
  const unownedCs = path.join(proj, 'Assets/Systems/Stray.cs');
  wf(unownedCs, 'public class Stray {}\n');
  const badOwn = checkSystemOwnership(proj);
  fs.rmSync(unownedCs, { force: true });
  ok('PR07-07: check-system-ownership passes clean project and fails on unowned .cs under Assets/Systems/',
    cleanOwn.ok && !badOwn.ok && badOwn.problems.some((p) => /unowned/i.test(p)),
    J({ cleanOwn, badOwn }));
}

async function testReadSetsAndConfig({ dir, T, ok }) {
  const modPath = path.join(dir, 'harness', 'unity-modularity.mjs');
  if (!fs.existsSync(modPath)) {
    ok('PR07-08: lane read-sets resolve GUID/name closures, reject cycles, union dataReads, and fail closed', false, 'module missing');
    return;
  }
  const mod = await import(url(dir, 'harness/unity-modularity.mjs'));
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
  const cfgCheck = checkGameConfig({ config: { strict: true }, shards: { 'Game.Alpha.Tests': { dataReads: [] } } });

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
    && cfgCheck.errors.length === 0,
    J({ affAlpha, affCore, affData, broken: rs.shards['Game.Broken.Tests'], args, cyc: cyc.cycles, cfgCheck }));
}

export async function verify({ dir, report, tmpRoot }) {
  const T = mk(path.join(tmpRoot, `pr07-${process.pid}`));
  const ok = (name, cond, detail) => report(name, Boolean(cond), cond ? '' : String(detail).slice(0, 1200));
  await testAutoRefAndScene({ dir, ok });
  await testPurityAndRunSim({ dir, T, ok });
  await testScaffolderAndDotnet({ dir, T, ok });
  await testReadSetsAndConfig({ dir, T, ok });
}

if (process.argv[1] && path.resolve(process.argv[1]) === path.resolve(fileURLToPath(import.meta.url))) {
  const dir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
  const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'verify-pr07-'));
  let bad = 0; let total = 0;
  const report = (label, pass, detail = '') => {
    total += 1;
    console.log(`[pr07] ${pass ? 'PASS' : 'FAIL'} ${label}${pass ? '' : ` :: ${detail}`}`);
    if (!pass) bad += 1;
  };
  verify({ dir, report, tmpRoot })
    .catch((e) => { bad += 1; console.error(`[pr07] ERROR ${e.stack || e}`); })
    .finally(() => {
      fs.rmSync(tmpRoot, { recursive: true, force: true });
      console.log(`[pr07] SUMMARY ${total - bad}/${total} PASS, ${bad}/${total} FAIL`);
      process.exit(bad ? 1 : 0);
    });
}
