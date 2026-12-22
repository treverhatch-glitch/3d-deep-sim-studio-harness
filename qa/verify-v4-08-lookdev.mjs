#!/usr/bin/env node
/**
 * qa/verify-v4-08-lookdev.mjs — the look-dev rules on temp projects made from the shipped template: particle ceilings and
 * overdraw by quality preset, bloom and exposure locked to the shipped looks, and the same through the real lane check of
 * the engine train. Each bad fixture is refused and the clean one passes. "structure" ids read C# as text only.
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { PRESET_LOOK } from '../harness/config-schemas/quality.mjs';
import quality from '../harness/config-schemas/quality.mjs';
import { unityStaticStage } from '../harness/unity-craft.mjs';
import { docsOf, numberAt } from '../harness/pipelines/unity-validation/adapters/unity-docs.mjs';
import { LOOKS, emitterCost, lookDevRules } from '../harness/pipelines/unity-validation/adapters/unity-lookdev.mjs';
import { writeMissingMetas } from '../harness/unity-meta.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const T = fs.mkdtempSync(path.join(os.tmpdir(), 'verify-v408-'));
const TPL = path.join(ROOT, 'engine', '_unity');
const LOOK = 'Assets/Game/LookDev/Resources/StudioLookDev';
let passed = 0;
let total = 0;
const ok = (id, good, detail = '') => {
  total += 1;
  if (good) passed += 1;
  console.log(good ? `PASS ${id}` : `FAIL ${id} -> ${typeof detail === 'string' ? detail : JSON.stringify(detail)}`.slice(0, 1800));
};
const read = (f) => fs.readFileSync(f, 'utf8');
/** A template file with \n line ends: git may check the template out with \r\n. */
const readLf = (f) => read(f).replace(/\r\n/g, '\n');
const write = (f, text) => { fs.mkdirSync(path.dirname(f), { recursive: true }); fs.writeFileSync(f, text); };

const curve = (k, v, pad) => `${pad}${k}:\n${pad}  serializedVersion: 2\n${pad}  minMaxState: 0\n${pad}  scalar: ${v}\n${pad}  minScalar: ${v}\n`;
/** A particle system as Unity writes it, with the fields the rules read. */
function emitter({ id = 10, name = 'Smoke', max = 200, rate = 20, life = 2, speed = 2, size = 0.5, radius = 1, bursts = '' } = {}) {
  return `--- !u!1 &${id}\nGameObject:\n  m_Name: ${name}\n  m_Component:\n  - component: {fileID: ${id}1}\n--- !u!198 &${id}1\nParticleSystem:\n  m_GameObject: {fileID: ${id}}\n`
    + `  serializedVersion: 8\n  lengthInSec: 5\n  looping: 1\n  InitialModule:\n    serializedVersion: 3\n    enabled: 1\n${curve('startLifetime', life, '    ')}${curve('startSpeed', speed, '    ')}`
    + `${curve('startSize', size, '    ')}${max === null ? '' : `    maxNumParticles: ${max}\n`}    size3D: 0\n  ShapeModule:\n    serializedVersion: 6\n    enabled: 1\n    type: 4\n    m_Scale: {x: 1, y: 1, z: 1}\n    radius:\n      value: ${radius}\n      mode: 0\n`
    + `  EmissionModule:\n    enabled: 1\n    serializedVersion: 4\n${curve('rateOverTime', rate, '    ')}${curve('rateOverDistance', 0, '    ')}${bursts}`;
}
const YAML = '%YAML 1.1\n%TAG !u! tag:unity3d.com,2011:\n';
const meta = (guid) => `fileFormatVersion: 2\nguid: ${guid}\nPrefabImporter:\n  userData: \n`;
const uses = (guid, id, mods = '    m_Modifications: []\n') => `--- !u!1001 &${id}\nPrefabInstance:\n  serializedVersion: 2\n  m_Modification:\n    m_TransformParent: {fileID: 0}\n${mods}  m_SourcePrefab: {fileID: 100100000, guid: ${guid}, type: 3}\n`;
const volume = () => `--- !u!114 &7\nMonoBehaviour:\n  m_Script: {fileID: 11500000, guid: 172515602e62fb746b5d573b38a5fe58, type: 3}\n  m_IsGlobal: 1\n`
  + `  sharedProfile: {fileID: 11400000, guid: ${/guid: (\w+)/.exec(read(path.join(TPL, `${LOOK}/Day.asset.meta`)))[1]}, type: 2}\n`;

let n = 0;
/** The rules on a copy of the template with these files. */
function judge(files, game = { assets: { qualityPreset: 'standard' } }) {
  n += 1;
  const dir = path.join(T, `p${n}`);
  for (const d of ['Assets/Game/LookDev', 'Assets/Rendering', 'Packages']) fs.cpSync(path.join(TPL, d), path.join(dir, d), { recursive: true });
  for (const [rel, text] of Object.entries(files)) write(path.join(dir, rel), text);
  return lookDevRules(dir, game);
}
const SMOKE = 'Assets/Fx/Smoke.prefab';
const G = 'a'.repeat(32);
const refused = (r, re) => r.problems.length > 0 && r.problems.some((p) => re.test(p));

function particles() {
  const clean = judge({ [SMOKE]: YAML + emitter(), [`${SMOKE}.meta`]: meta(G), 'Assets/Scenes/Arena.unity': YAML + volume() + uses(G, 20) });
  ok('V408-01: a clean preset scene passes: the Day look and an effect under the standard ceilings', !clean.problems.length && /1 particle systems held to standard/.test(clean.note), clean);
  const many = judge({ [SMOKE]: YAML + emitter({ max: 1001 }) });
  ok('V408-02: one particle over the cap of the standard preset is refused, by name and figure', refused(many, /Smoke\.prefab: the particle system "Smoke" may hold 1001 particles, over the 1000 of standard/), many);
  const thick = judge({ [SMOKE]: YAML + emitter({ max: 900, rate: 450, life: 2, speed: 0.1, size: 2 }) });
  ok('V408-03: overdraw over the cap of the standard preset is refused though the particle count is under it',
    thick.problems.length === 1 && /layers over each other, over the 8 of standard/.test(thick.problems[0]), thick);
  const best = { assets: { qualityPreset: 'best-graphics' } };
  const up = judge({ [SMOKE]: YAML + emitter({ max: 1001 }) }, best);
  const low = judge({ [SMOKE]: YAML + emitter({ max: 201 }) }, { assets: { qualityPreset: 'mobile-light' } });
  const own = judge({ [SMOKE]: YAML + emitter({ max: 1001 }) }, { lookdev: { vfx: { maxParticles: 1500 } } });
  ok('V408-04: the ceilings scale with assets.qualityPreset, and lookdev.vfx (protected) sets one', !up.problems.length && refused(low, /over the 200 of mobile-light/) && !own.problems.length, [up, low, own]);
  const mod = `    m_Modifications:\n    - target: {fileID: 101, guid: ${G}, type: 3}\n      propertyPath: InitialModule.maxNumParticles\n      value: 9000\n      objectReference: {fileID: 0}\n`;
  const sly = judge({ [SMOKE]: YAML + emitter(), [`${SMOKE}.meta`]: meta(G), 'Assets/Scenes/Arena.unity': YAML + uses(G, 20, mod) });
  ok('V408-05: a scene that raises a prefab\'s ceiling is refused', refused(sly, /Arena\.unity: a prefab in it is changed to hold 9000 particles/), sly);
  const crowd = judge({ [SMOKE]: YAML + emitter(), [`${SMOKE}.meta`]: meta(G), 'Assets/Scenes/Arena.unity': YAML + Array.from({ length: 26 }, (_, i) => uses(G, 20 + i)).join('') });
  ok('V408-06: the emitters and particles of a scene are counted with its prefabs\'', refused(crowd, /holds 26 particle systems, over the 24/) && refused(crowd, /may hold 5200 particles, over the 5000/), crowd);
  const blind = judge({ [SMOKE]: YAML + emitter({ max: null }), 'Assets/Fx/Bin.prefab': '\0\0binary' });
  ok('V408-07: a ceiling that cannot be read, and a prefab that is not text, are refused', refused(blind, /maxNumParticles cannot be read/) && refused(blind, /Bin\.prefab: it is not text/), blind);
  const burst = emitterCost(docsOf(YAML + emitter({ rate: 0, speed: 0, size: 1, radius: 0.5, max: 500,
    bursts: `    m_BurstCount: 1\n    m_Bursts:\n    - serializedVersion: 2\n      time: 0\n${curve('countCurve', 60, '      ')}      cycleCount: 1\n      repeatInterval: 0.01\n` }))[1].body);
  ok('V408-08: a burst counts: 60 particles of 1 m in a 1 m disc are 60 / pi layers', Math.abs(burst.layers - 60 / Math.PI) < 0.1, burst);
  const graph = judge({ 'Assets/Fx/Storm.vfx': `${YAML}--- !u!114 &1\nMonoBehaviour:\n  capacity: 60000\n`, 'Assets/Fx/Odd.vfx': `${YAML}--- !u!114 &1\nMonoBehaviour:\n  m_Name: x\n` });
  ok('V408-09: a VFX Graph over the total, and one with no capacity, are refused', refused(graph, /Storm\.vfx: its systems may hold 60000/) && refused(graph, /Odd\.vfx: no capacity/), graph);
  const stripped = judge({ 'Assets/Scenes/Arena.unity': `${YAML}--- !u!198 &5 stripped\nParticleSystem:\n  m_PrefabInstance: {fileID: 20}\n` });
  ok('V408-10: a stripped stand-in in a scene is not an emitter of its own', !stripped.problems.length, stripped);
}

function looks() {
  const day = readLf(path.join(TPL, `${LOOK}/Day.asset`));
  const swap = (text, re, by) => {
    if (!re.test(text)) throw new Error(`Day.asset has no ${re}: the fixture would be the shipped look itself`);
    return text.replace(re, by);
  };
  const change = (k, v) => swap(day, new RegExp(`(\\n  ${k}:\\n    m_OverrideState: 1\\n    m_Value: )[^\\n]*`), `$1${v}`);
  const values = Object.keys(LOOKS).map((name) => {
    const by = Object.fromEntries(docsOf(read(path.join(TPL, `${LOOK}/${name}.asset`))).map((d) => [d.body.m_Name, d.body]));
    return { bloomIntensity: numberAt(by.Bloom, 'intensity.m_Value'), bloomThreshold: numberAt(by.Bloom, 'threshold.m_Value'), exposure: numberAt(by.ColorAdjustments, 'postExposure.m_Value') };
  });
  const lights = JSON.parse(read(path.join(TPL, `${LOOK}/Presets.json`))).presets;
  ok('V408-11: the template ships day, night, interior and stylized, each a profile with its locked values and lights for 2D and 3D',
    JSON.stringify(values) === JSON.stringify(Object.values(LOOKS)) && lights.map((l) => l.name).join() === Object.keys(LOOKS).join()
    && lights.every((l) => l.keyIntensity > 0 && l.flatIntensity > 0 && l.keyColour.length === 3 && l.flatColour.length === 3), values);
  const edited = judge({ [`${LOOK}/Day.asset`]: change('intensity', 0.45) });
  ok('V408-12: a locked look that is edited is refused, even to another look\'s value', refused(edited, /Day\.asset: it overrides .*this locked look has/), edited);
  const mine = 'Assets/Settings/Boss.asset';
  const bloom = judge({ [mine]: change('intensity', 2) });
  const glare = judge({ [mine]: change('postExposure', 1.5) });
  const mixed = judge({ [mine]: change('intensity', 0.35) });
  const copy = judge({ [mine]: day });
  ok('V408-13: a profile of the game\'s own with unapproved bloom, exposure or a mix of looks is refused; one with a look\'s values passes',
    refused(bloom, /Boss\.asset/) && refused(glare, /exposure 1\.5/) && refused(mixed, /no locked look/) && !copy.problems.length, [bloom, glare, mixed, copy]);
  const approve = (v) => ({ lookdev: { approvedOverrides: [{ file: mine, why: 'the boss room', bloomIntensity: v, bloomThreshold: 1.05, exposure: 0 }] } });
  const signed = judge({ [mine]: change('intensity', 2) }, approve(2));
  const later = judge({ [mine]: change('intensity', 3) }, approve(2));
  ok('V408-14: the owner\'s approval in studio/game.json covers the approved values and no later ones', !signed.problems.length && later.problems.length === 1 && !quality.validate(approve(2)).length
    && quality.validate({ lookdev: { approvedOverrides: [{ file: mine }] } }).length === 2, [signed, later]);
  const off = judge({ [mine]: swap(change('intensity', 2), /(m_Name: Bloom[\s\S]*?\n {2}active: )1/, '$10') });
  ok('V408-15: an override that is switched off is not one', !off.problems.length, off);
}

const ADAPTER = 'harness/pipelines/unity-validation/adapters/unity.mjs';
const TEXT_OLD = String.raw`const TEXT = /\.(?:cs|asmdef|asmref|mixer|unity|asset)(?:\.meta)?$|^Packages\/manifest\.json$|^ProjectSettings\//;`;
const TEXT_NEW = String.raw`const TEXT = new RegExp(String.raw${'`'}\.(?:cs|asmdef|asmref|mixer|unity|asset|prefab|mat|shader|vfx|spriteatlas|spriteatlasv2)(?:\.meta)?$${'`'}
  + String.raw${'`'}|\.(?:png|jpg|tga|psd)\.meta$|^Packages/(?:manifest|packages-lock)\.json$|^ProjectSettings/${'`'});`;

/** The real lane check (validateLane) on a git repo: what a lane adds, and what was there before it. */
function lane() {
  const kit = path.join(T, 'kit');
  for (const d of ['harness', 'scripts', 'studio', 'engine/_unity', 'package.json']) fs.cpSync(path.join(ROOT, d), path.join(kit, d), { recursive: true });
  const text = read(path.join(kit, ADAPTER));
  if (text.split(TEXT_OLD).length === 2) write(path.join(kit, ADAPTER), text.replace(TEXT_OLD, () => TEXT_NEW));
  else if (!/\|prefab\|/.test(text)) throw new Error(`${ADAPTER}: neither the old nor the new list of files it reads is there`);
  const [studio, repo] = [path.join(T, 'studio'), path.join(T, 'repo')];
  write(path.join(studio, 'studio/game.json'), JSON.stringify({ assets: { qualityPreset: 'standard' } }));
  fs.cpSync(TPL, repo, { recursive: true });
  const git = (...a) => {
    const r = spawnSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@example.invalid', '-c', 'core.autocrlf=false', ...a], { cwd: repo, encoding: 'utf8', windowsHide: true });
    if (r.status !== 0) throw new Error(`git ${a[0]}: ${r.stderr}`);
    return r.stdout.trim();
  };
  const add = (files) => { for (const [f, x] of Object.entries(files)) write(path.join(repo, f), x); writeMissingMetas(repo); git('add', '-A'); git('commit', '-qm', 'work'); return git('rev-parse', 'HEAD'); };
  git('init', '-q', '-b', 'main');
  const base = add({ 'Assets/Fx/Old.prefab': YAML + emitter({ max: 4000, name: 'Old' }), 'Assets/Fx/Old.prefab.meta': meta('b'.repeat(32)) });
  const run = (files) => {
    git('checkout', '-q', '-B', 'lane', base);
    const head = add(files);
    git('checkout', '-q', 'main');
    const arg = JSON.stringify({ repo, target: 'main', head, base, paths: Object.keys(files), task: 'T-1', root: studio, scratch: path.join(T, 'scratch') });
    const code = `import { validateLane } from ${JSON.stringify(pathToFileURL(path.join(kit, 'harness/pipelines/unity-validation/core.mjs')).href)};`
      + `console.log('OUT' + JSON.stringify(validateLane(${arg}, { checkOnly: true })));`;
    const r = spawnSync(process.execPath, ['--input-type=module', '-e', code], { cwd: studio, encoding: 'utf8', windowsHide: true, timeout: 120000,
      env: { ...process.env, AGENT_EVENTS_FILE: path.join(studio, 'events.jsonl') } });
    const line = r.stdout.split('\n').find((l) => l.startsWith('OUT'));
    if (!line) throw new Error(`the lane check printed nothing: ${r.stderr.slice(-800)}`);
    return JSON.parse(line.slice(3));
  };
  const bad = run({ [SMOKE]: YAML + emitter({ max: 1200 }), [`${SMOKE}.meta`]: meta(G) });
  const good = run({ [SMOKE]: YAML + emitter(), [`${SMOKE}.meta`]: meta(G) });
  ok('V408-16: the engine train\'s lane check hands back a lane that adds an effect over the cap, with no setting', bad.ok === false && /look-dev: Assets\/Fx\/Smoke\.prefab.*1200 particles/.test(bad.why)
    && !/Old/.test(bad.why), bad);
  ok('V408-17: a clean lane passes, and an effect that was over before it is a warning', good.ok === true && good.warnings.some((w) => /older than this lane: look-dev: Assets\/Fx\/Old\.prefab/.test(w)), good);
}

function wholeProject() {
  const st = unityStaticStage(TPL, { config: { dimension: '3d', expectedPipeline: 'URP', problems: [] } });
  ok('V408-18: the shipped template passes its own look-dev rules', st.ok && st.notes.some((x) => /^look-dev:/.test(x)), st);
  const cs = read(path.join(TPL, 'Assets/Editor/Validators/StudioLookDevValidator.cs'));
  const rows = Object.fromEntries([...cs.matchAll(/\{ "([\w-]+)", new\[\] \{ ([\d, ]+) \} \}/g)].map((m) => [m[1], m[2].split(',').map(Number)]));
  const want = Object.fromEntries(Object.entries(PRESET_LOOK).map(([k, v]) => [k, [v.maxParticles, v.maxEmitters, v.maxTotalParticles]]));
  ok('V408-19-structure: StudioLookDevValidator implements IStudioValidator and has the presets\' figures (text only: not compiled)',
    JSON.stringify(rows) === JSON.stringify(want) && /sealed class \w+ : IStudioValidator/.test(cs) && /string Id => "look-dev"/.test(cs)
    && (cs.match(/\{/g) || []).length === (cs.match(/\}/g) || []).length, rows);
}

try {
  particles();
  looks();
  lane();
  wholeProject();
} catch (err) { ok('V408-99: the script runs to its end', false, err.stack); } finally {
  fs.rmSync(T, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
}
console.log(`V4-08 verify summary: ${passed}/${total} PASS`);
process.exitCode = passed === total ? 0 : 1;
