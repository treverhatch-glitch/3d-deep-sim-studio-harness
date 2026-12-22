#!/usr/bin/env node
/**
 * scripts/scaffold-unity-systems.mjs — PR-07 Unity per-system modularity scaffolder and mirrored .csproj generator.
 * Copies engine/_unity into engine/<name> (if absent), generates Assets/Core/Game.Core.asmdef and per-system runtime,
 * EditMode, and PlayMode .asmdef assemblies (all with autoReferenced: false) from bible.json#systemMap, and writes
 * mirrored per-asmdef .csproj files under tools/Asmdefs/ with <ProjectReference> edges matching .asmdef references[].
 */
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { analyzeAsmGraph, deriveLaneReadSets, owningAsmdefOf, resolveAsmRef, scanAsmdefs } from '../harness/unity-modularity.mjs';
import { slash } from '../harness/helpers.mjs';
import { DIMENSIONS, FLAT_PACKAGES, RENDERER_SCRIPTS, checkDimension } from '../harness/unity-craft.mjs';

const SKIP_COPY = new Set(['Library', 'Temp', 'Logs', 'obj', 'bin', 'TestResults', 'UserSettings']);
const guidFor = (seed) => crypto.createHash('md5').update(String(seed)).digest('hex');
const writeText = (f, text) => { fs.mkdirSync(path.dirname(f), { recursive: true }); fs.writeFileSync(f, text); };
const writeJson = (f, obj) => writeText(f, `${JSON.stringify(obj, null, 2)}\n`);

function writeAsmdef(file, spec) {
  writeJson(file, spec);
  const meta = `${file}.meta`;
  if (!fs.existsSync(meta)) {
    const guid = guidFor(slash(file).split('/Assets/').pop() || spec.name);
    const metaLines = [
      'fileFormatVersion: 2', `guid: ${guid}`, 'AssemblyDefinitionImporter:',
      '  externalObjects: {}', '  userData: ', '  assetBundleName: ', '  assetBundleVariant: ', '',
    ];
    writeText(meta, metaLines.join('\n'));
  }
}

/** Normalize bible.json#systemMap (array or map) into [{ short, asmName, deps, pure, dataReads }]. */
export function normalizeSystemMap(raw) {
  const entries = [];
  if (Array.isArray(raw)) {
    for (const item of raw) {
      if (typeof item === 'string') entries.push({ name: item });
      else if (item && typeof item === 'object') entries.push(item);
    }
  } else if (raw && typeof raw === 'object') {
    for (const [k, v] of Object.entries(raw)) {
      entries.push(v && typeof v === 'object' ? { name: k, ...v } : { name: k });
    }
  }
  const toAsm = (n) => {
    const clean = String(n || '').trim().replace(/[^A-Za-z0-9_.]/g, '');
    return clean.includes('.') ? clean : `Game.${clean}`;
  };
  return entries.filter((e) => e.name || e.id).map((e) => {
    const rawName = String(e.name || e.id).trim();
    const asmName = toAsm(rawName);
    const short = asmName.split('.').pop();
    const deps = (e.dependsOn || e.deps || e.references || []).map(toAsm);
    const dataReads = Array.isArray(e.dataReads) ? e.dataReads.map(String) : [];
    return { short, asmName, deps, pure: e.pure !== false, dataReads };
  });
}

function asmdefSpec({ name, refs, editorOnly = false, test = false, noEngine = true }) {
  return {
    name,
    rootNamespace: name,
    references: refs,
    includePlatforms: editorOnly ? ['Editor'] : [],
    excludePlatforms: [],
    allowUnsafeCode: false,
    overrideReferences: test,
    precompiledReferences: test ? ['nunit.framework.dll'] : [],
    autoReferenced: false,
    defineConstraints: test ? ['UNITY_INCLUDE_TESTS'] : [],
    versionDefines: [],
    noEngineReferences: noEngine,
  };
}

function starterCoreCs() {
  return [
    'namespace Game.Core',
    '{',
    '    public readonly struct CoreTick',
    '    {',
    '        public readonly int Value;',
    '        public CoreTick(int value) { Value = value; }',
    '        public int Step(int delta) => Value + delta;',
    '    }',
    '}',
    '',
  ].join('\n');
}

function starterSystemCs(sys) {
  return [
    'using Game.Core;',
    '',
    `namespace ${sys.asmName}`,
    '{',
    `    public static class ${sys.short}Logic`,
    '    {',
    '        public static int Compute(int a, int b) => new CoreTick(a).Step(b);',
    '    }',
    '}',
    '',
  ].join('\n');
}

function starterEditTestCs(sys) {
  return [
    'using NUnit.Framework;',
    `using ${sys.asmName};`,
    '',
    `namespace ${sys.asmName}.Tests`,
    '{',
    `    public class ${sys.short}Tests`,
    '    {',
    '        [Test]',
    `        public void ${sys.short}AddWorks() => Assert.AreEqual(7, ${sys.short}Logic.Compute(3, 4));`,
    '',
    '        [Test]',
    `        public void ${sys.short}ZeroWorks() => Assert.AreEqual(0, ${sys.short}Logic.Compute(0, 0));`,
    '    }',
    '}',
    '',
  ].join('\n');
}

function starterPlayTestCs(sys) {
  return [
    'using System.Collections;',
    'using NUnit.Framework;',
    'using Studio.Game;',
    'using UnityEngine.SceneManagement;',
    'using UnityEngine.TestTools;',
    '',
    `namespace ${sys.asmName}.PlayTests`,
    '{',
    `    public class ${sys.short}PlayTests`,
    '    {',
    '        [UnityTest]',
    `        public IEnumerator ${sys.short}LoadsStudioTestWorldWithoutAutoGame()`,
    '        {',
    '            SceneManager.LoadScene("StudioTestWorld", LoadSceneMode.Single);',
    '            yield return null;',
    '            Assert.AreEqual("StudioTestWorld", SceneManager.GetActiveScene().name);',
    '            Assert.IsNull(GameDriver.Instance, "GameDriver.Boot must not auto-spawn in StudioTestWorld");',
    '        }',
    '    }',
    '}',
    '',
  ].join('\n');
}

function collectCs(dir, out = []) {
  if (!fs.existsSync(dir)) return out;
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    const p = path.join(dir, e.name);
    if (e.isDirectory()) collectCs(p, out);
    else if (e.name.endsWith('.cs')) out.push(p);
  }
  return out;
}

function csprojXml({ name, isTest, compilePaths, projRefs }) {
  const pkg = isTest ? [
    '  <ItemGroup>',
    '    <PackageReference Include="Microsoft.NET.Test.Sdk" Version="17.11.1" />',
    '    <PackageReference Include="NUnit" Version="3.14.0" />',
    '    <PackageReference Include="NUnit3TestAdapter" Version="4.6.0" />',
    '  </ItemGroup>',
  ] : [];
  const refs = projRefs.length ? [
    '  <ItemGroup>',
    ...projRefs.map((r) => `    <ProjectReference Include="${r}" />`),
    '  </ItemGroup>',
  ] : [];
  const files = compilePaths.length ? [
    '  <ItemGroup>',
    ...compilePaths.map((c) => `    <Compile Include="${c}" />`),
    '  </ItemGroup>',
  ] : [];
  return [
    '<Project Sdk="Microsoft.NET.Sdk">',
    '  <PropertyGroup>',
    '    <TargetFramework>net8.0</TargetFramework>',
    '    <RollForward>Major</RollForward>',
    '    <LangVersion>9.0</LangVersion>',
    '    <Nullable>disable</Nullable>',
    '    <IsPackable>false</IsPackable>',
    '    <EnableDefaultCompileItems>false</EnableDefaultCompileItems>',
    `    <AssemblyName>${name}</AssemblyName>`,
    '  </PropertyGroup>',
    ...refs,
    ...files,
    ...pkg,
    '</Project>',
    '',
  ].join('\n');
}

/** Generate mirrored per-asmdef .csproj files under tools/Asmdefs/<AsmName>/ matching .asmdef references[]. */
export function generateSystemCsprojs(unityDir) {
  const nodes = scanAsmdefs(unityDir);
  const g = analyzeAsmGraph(nodes);
  if (!g.ok) throw new Error(`asmdef cycle: ${g.cycles.map((c) => c.join(' -> ')).join('; ')}`);
  const pure = nodes.filter((n) => n.noEngineReferences === true);
  const pureByName = new Map(pure.map((n) => [n.name, n]));
  const allCs = collectCs(path.join(unityDir, 'Assets')).map((f) => slash(path.relative(unityDir, f)));
  const ownedCs = new Map(pure.map((n) => [n.name, []]));
  for (const rel of allCs) {
    const owner = owningAsmdefOf(rel, nodes);
    if (owner && ownedCs.has(owner.name)) ownedCs.get(owner.name).push(rel);
  }
  const outRoot = path.join(unityDir, 'tools', 'Asmdefs');
  const projects = [];
  for (const n of pure) {
    const projDir = path.join(outRoot, n.name);
    const projFile = path.join(projDir, `${n.name}.csproj`);
    const projRefs = [];
    for (const r of n.refs) {
      const target = resolveAsmRef(r, g.byName, g.byGuid);
      if (target && pureByName.has(target.name)) {
        projRefs.push(slash(path.relative(projDir, path.join(outRoot, target.name, `${target.name}.csproj`))));
      }
    }
    const compilePaths = ownedCs.get(n.name).sort().map((rel) => slash(path.relative(projDir, path.join(unityDir, rel))));
    writeText(projFile, csprojXml({ name: n.name, isTest: n.test, compilePaths, projRefs }));
    projects.push({ name: n.name, isTest: n.test, csproj: slash(path.relative(unityDir, projFile)), refs: projRefs });
  }
  writeJson(path.join(outRoot, 'systems.json'), { projects });
  return { ok: true, projects };
}

const readJsonFile = (f) => {
  try { return JSON.parse(fs.readFileSync(f, 'utf8').replace(/^\uFEFF/, '')); } catch (err) {
    if (err.code === 'ENOENT') return null;
    throw new Error(`${slash(f)} cannot be read: ${err.message}`, { cause: err });
  }
};

function flatRendererYaml(dimension) {
  const script = Object.keys(RENDERER_SCRIPTS).find((g) => RENDERER_SCRIPTS[g] === '2d');
  return [
    '%YAML 1.1', '%TAG !u! tag:unity3d.com,2011:', '--- !u!114 &11400000', 'MonoBehaviour:', '  m_ObjectHideFlags: 0',
    '  m_CorrespondingSourceObject: {fileID: 0}', '  m_PrefabInstance: {fileID: 0}', '  m_PrefabAsset: {fileID: 0}',
    '  m_GameObject: {fileID: 0}', '  m_Enabled: 1', '  m_EditorHideFlags: 0',
    `  m_Script: {fileID: 11500000, guid: ${script}, type: 3}`, '  m_Name: StudioURP2DRenderer', '  m_EditorClassIdentifier: ',
    '  m_RendererFeatures: []', '  m_RendererFeatureMap: ',
    `  m_TransparencySortMode: ${dimension === '2d' ? 3 : 0}`, '  m_TransparencySortAxis: {x: 0, y: 1, z: 0}',
    '  m_UseDepthStencilBuffer: 1', '',
  ].join('\n');
}

/**
 * Makes a copied project match the game's dimension. 3d: the template as it is. 2d and 2.5d: the 2D packages, a 2D
 * Renderer Data asset first in the URP asset's renderer list, and (2d) sprites as the default import. Safe to repeat.
 */
export function applyDimension(unityDir, dimension) {
  if (!DIMENSIONS.includes(dimension)) throw new Error(`dimension "${dimension}" is not one of ${DIMENSIONS.join(', ')}`);
  if (dimension === '3d') return checkDimension(unityDir, dimension);
  const mf = path.join(unityDir, 'Packages', 'manifest.json');
  const manifest = readJsonFile(mf) || {};
  writeJson(mf, { ...manifest, dependencies: { ...FLAT_PACKAGES, ...(manifest.dependencies || {}) } });
  const rel = 'Rendering/StudioURP2DRenderer.asset';
  const asset = path.join(unityDir, 'Assets', rel);
  const guid = guidFor(rel);
  writeText(asset, flatRendererYaml(dimension));
  writeText(`${asset}.meta`, [
    'fileFormatVersion: 2', `guid: ${guid}`, 'NativeFormatImporter:', '  externalObjects: {}', '  mainObjectFileID: 11400000',
    '  userData: ', '  assetBundleName: ', '  assetBundleVariant: ', '',
  ].join('\n'));
  const urp = path.join(unityDir, 'Assets', 'Rendering', 'StudioURPAsset.asset');
  if (fs.existsSync(urp)) {
    const first = /(m_RendererDataList:\s*\r?\n\s*-\s*)\{[^}]*\}/;
    fs.writeFileSync(urp, fs.readFileSync(urp, 'utf8').replace(first, `$1{fileID: 11400000, guid: ${guid}, type: 2}`));
  }
  const es = path.join(unityDir, 'ProjectSettings', 'EditorSettings.asset');
  if (dimension === '2d' && fs.existsSync(es)) {
    fs.writeFileSync(es, fs.readFileSync(es, 'utf8').replace(/^(\s*m_DefaultBehaviorMode:)\s*\d+/m, '$1 1'));
  }
  return checkDimension(unityDir, dimension);
}

/** Scaffold Unity project + Game.Core + per-system assemblies + mirrored .csproj files from bible.json#systemMap. */
export function scaffoldUnitySystems({ root, name, unityDir = null, bible = null, systems = null, updateGameJson = false } = {}) {
  const tpl = path.join(root, 'engine', '_unity');
  const dest = unityDir || path.join(root, 'engine', name);
  const gameFile = path.join(root, 'studio', 'game.json');
  const game = readJsonFile(gameFile) || {};
  const bibleObj = bible || readJsonFile(path.join(root, 'studio', 'bible', 'bible.json'));
  if (!fs.existsSync(dest)) {
    fs.cpSync(tpl, dest, {
      recursive: true,
      filter: (s) => !path.relative(tpl, s).split(path.sep).some((seg) => SKIP_COPY.has(seg)),
    });
  }
  const dimension = game.dimension || bibleObj?.techProfile?.dimension || '3d';
  const flat = applyDimension(dest, dimension);
  const sysList = normalizeSystemMap(systems ?? bibleObj?.systemMap ?? []);
  const coreDir = path.join(dest, 'Assets', 'Core');
  writeAsmdef(path.join(coreDir, 'Game.Core.asmdef'), asmdefSpec({ name: 'Game.Core', refs: ['Sim'], noEngine: true }));
  const coreCs = path.join(coreDir, 'GameCoreClock.cs');
  if (!fs.existsSync(coreCs)) writeText(coreCs, starterCoreCs());
  const shardConfig = {};
  for (const sys of sysList) {
    const rtDir = path.join(dest, 'Assets', 'Systems', sys.short);
    const rtRefs = [...new Set(['Game.Core', ...sys.deps])];
    writeAsmdef(path.join(rtDir, `${sys.asmName}.asmdef`), asmdefSpec({ name: sys.asmName, refs: rtRefs, noEngine: sys.pure }));
    const rtCs = path.join(rtDir, `${sys.short}Logic.cs`);
    if (!fs.existsSync(rtCs)) writeText(rtCs, starterSystemCs(sys));
    const edDir = path.join(dest, 'Assets', 'Tests', 'EditMode', sys.short);
    const edName = `${sys.asmName}.Tests`;
    writeAsmdef(path.join(edDir, `${edName}.asmdef`), asmdefSpec({
      name: edName, refs: [...new Set(['Game.Core', sys.asmName, ...sys.deps])], editorOnly: true, test: true, noEngine: sys.pure,
    }));
    const edCs = path.join(edDir, `${sys.short}Tests.cs`);
    if (!fs.existsSync(edCs)) writeText(edCs, starterEditTestCs(sys));
    const plDir = path.join(dest, 'Assets', 'Tests', 'PlayMode', sys.short);
    const plName = `${sys.asmName}.PlayTests`;
    writeAsmdef(path.join(plDir, `${plName}.asmdef`), asmdefSpec({
      name: plName, refs: [...new Set(['Game.Core', sys.asmName, 'Game', 'UnityEngine.TestRunner'])],
      editorOnly: false, test: true, noEngine: false,
    }));
    const plCs = path.join(plDir, `${sys.short}PlayTests.cs`);
    if (!fs.existsSync(plCs)) writeText(plCs, starterPlayTestCs(sys));
    if (sys.dataReads.length) shardConfig[edName] = { dataReads: sys.dataReads };
  }
  const csprojs = generateSystemCsprojs(dest);
  const readSets = deriveLaneReadSets({ unityDir: dest, gameConfig: { shards: shardConfig } });
  if (updateGameJson) {
    const shardsOut = { ...(game.shards || {}), ...shardConfig };
    for (const [k, v] of Object.entries(readSets.shards || {})) {
      shardsOut[k] = { ...(shardsOut[k] || {}), reads: v.reads, dataReads: v.dataReads };
    }
    writeJson(gameFile, { ...game, ...(dimension === '3d' ? {} : { dimension }), shards: shardsOut });
  }
  return { ok: readSets.ok && flat.ok, dimension, problems: flat.problems,
    unityDir: dest, systems: sysList, csprojs: csprojs.projects, readSets };
}

function main() {
  const args = process.argv.slice(2);
  const val = (f) => (args.includes(f) ? args[args.indexOf(f) + 1] : null);
  const root = path.resolve(val('--root') || path.join(path.dirname(fileURLToPath(import.meta.url)), '..'));
  const name = val('--name') || args.find((a) => !a.startsWith('-'));
  if (!name) {
    console.error('Usage: node scripts/scaffold-unity-systems.mjs --name <game> [--dir <unityDir>] [--bible <path>]');
    process.exit(1);
  }
  const biblePath = val('--bible');
  const bible = biblePath ? JSON.parse(fs.readFileSync(biblePath, 'utf8')) : null;
  const r = scaffoldUnitySystems({
    root, name, unityDir: val('--dir') ? path.resolve(val('--dir')) : null,
    bible, updateGameJson: args.includes('--update-game-json'),
  });
  for (const p of r.problems) console.error(`[scaffold] ${p}`);
  console.log(JSON.stringify({ ok: r.ok, dimension: r.dimension, unityDir: r.unityDir,
    systems: r.systems.map((s) => s.asmName), csprojs: r.csprojs.length }));
  process.exit(r.ok ? 0 : 1);
}

if (process.argv[1] && path.resolve(process.argv[1]) === path.resolve(fileURLToPath(import.meta.url))) main();
