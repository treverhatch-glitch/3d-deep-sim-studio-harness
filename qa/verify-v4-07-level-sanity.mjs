#!/usr/bin/env node
/**
 * qa/verify-v4-07-level-sanity.mjs — the level rules on temp Unity projects written as Unity writes them, by themselves and
 * through the real lane check of the engine train (validateLane on a git repo). A missing script, a broken material and a
 * walled-off spawn are refused by scene and object path, and the clean scene passes. "structure" ids read C# as text only.
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { loadFragments, validateConfig } from '../harness/config-registry.mjs';
import { unityStaticStage } from '../harness/unity-craft.mjs';
import { declaredValidators } from '../harness/unity-validator-batch.mjs';
import { levelRules } from '../harness/pipelines/unity-validation/adapters/unity-level.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const TPL = path.join(ROOT, 'engine', '_unity');
const T = fs.mkdtempSync(path.join(os.tmpdir(), 'verify-v407-'));
let passed = 0;
let total = 0;
const ok = (id, good, detail = '') => {
  total += 1;
  if (good) passed += 1;
  console.log(good ? `PASS ${id}` : `FAIL ${id} -> ${typeof detail === 'string' ? detail : JSON.stringify(detail)}`.slice(0, 1800));
};
const read = (f) => fs.readFileSync(f, 'utf8');
const write = (f, text) => { fs.mkdirSync(path.dirname(f), { recursive: true }); fs.writeFileSync(f, typeof text === 'string' ? text : JSON.stringify(text)); };

const YAML = '%YAML 1.1\n%TAG !u! tag:unity3d.com,2011:\n';
const g = (c) => c.repeat(32);
const meta = (guid) => `fileFormatVersion: 2\nguid: ${guid}\nMonoImporter:\n  userData: \n`;
const [SPAWN, GOAL, WALL, FLOOR, MAT, SHADER, DOOR] = ['1', '2', '3', '4', '5', '6', '7'].map(g);
const SCENE = 'Assets/Scenes/Arena.unity';
const BUILD = `${YAML}--- !u!1045 &1\nEditorBuildSettings:\n  serializedVersion: 2\n  m_Scenes:\n  - enabled: 1\n    path: ${SCENE}\n    guid: ${g('e')}\n  m_configObjects: {}\n`;

/** A game object with its transform and components: parts are [class, body]. */
const thing = (id, name, { at = [0, 0, 0], father = 0, parts = [], scale = [1, 1, 1], turn = '{x: 0, y: 0, z: 0, w: 1}', more = [] } = {}) => `--- !u!1 &${id}\nGameObject:\n  m_ObjectHideFlags: 0\n  serializedVersion: 6\n  m_Component:\n  - component: {fileID: ${id}1}\n`
  + [...parts.map((_, i) => `${id}${i + 2}`), ...more].map((c) => `  - component: {fileID: ${c}}\n`).join('') + `  m_Layer: 0\n  m_Name: ${name}\n  m_TagString: Untagged\n  m_IsActive: 1\n`
  + `--- !u!4 &${id}1\nTransform:\n  m_GameObject: {fileID: ${id}}\n  m_LocalRotation: ${turn}\n  m_LocalPosition: {x: ${at[0]}, y: ${at[1]}, z: ${at[2]}}\n  m_LocalScale: {x: ${scale[0]}, y: ${scale[1]}, z: ${scale[2]}}\n  m_Children: []\n  m_Father: {fileID: ${father}}\n`
  + parts.map(([cls, body], i) => `--- !u!${cls} &${id}${i + 2}\nPart:\n  m_GameObject: {fileID: ${id}}\n  m_Enabled: 1\n${body}`).join('');
const script = (guid, more = '') => [114, `  m_Script: {fileID: 11500000, guid: ${guid}, type: 3}\n  m_Name: \n  m_EditorClassIdentifier: \n${more}`];
const draws = (ref, cls = 23) => [cls, `  m_CastShadows: 1\n  m_Materials:\n  - ${ref}\n  m_StaticBatchInfo:\n    firstSubMesh: 0\n`];
const mat = (shader, guid = MAT) => ({ 'Assets/Art/Crate.mat': `${YAML}--- !u!21 &2100000\nMaterial:\n  serializedVersion: 8\n  m_Name: Crate\n  m_Shader: ${shader}\n  m_SavedProperties:\n    serializedVersion: 3\n`, 'Assets/Art/Crate.mat.meta': meta(guid) });
const marks = (spawn, goal, o = {}) => thing(100, 'Level') + thing(101, 'PlayerSpawn', { at: spawn, father: 1001, parts: [script(SPAWN), ...(o.parts || [])] }) + thing(102, 'Exit', { at: goal, father: 1001, parts: [script(GOAL, `  must: ${o.must ?? 1}\n`)] });
const SCRIPTS = { 'Assets/Game/StudioSpawn.cs.meta': meta(SPAWN), 'Assets/Game/StudioGoal.cs.meta': meta(GOAL), 'Assets/Game/Door.cs.meta': meta(DOOR), 'Assets/Art/Lit.shader.meta': meta(SHADER) };
const tile = (kind, field = 'm_ColliderType') => `${YAML}--- !u!114 &11400000\nMonoBehaviour:\n  m_Script: {fileID: 13312, guid: 0000000000000000e000000000000000, type: 0}\n  m_Name: t\n  ${field}: ${kind}\n`;
const TILES = { 'Assets/Scenes/Wall.asset': tile(1), 'Assets/Scenes/Wall.asset.meta': meta(WALL), 'Assets/Scenes/Floor.asset': tile(0), 'Assets/Scenes/Floor.asset.meta': meta(FLOOR) };

/** A tilemap from rows of text, the top row first: '#' wall, '.' floor, ' ' nothing. */
function map(rows, { id = 200, name = 'Ground', solid = true, effector = 0, layout = 0 } = {}) {
  const cells = rows.flatMap((row, j) => [...row].map((c, i) => ({ c, x: i, y: rows.length - 1 - j }))).filter((t) => t.c !== ' ');
  const tiles = cells.map((t) => `  - first: {x: ${t.x}, y: ${t.y}, z: 0}\n    second:\n      serializedVersion: 2\n      m_TileIndex: ${t.c === '#' ? 0 : 1}\n      m_TileSpriteIndex: 0\n`).join('');
  const asset = (guid) => `  - m_RefCount: 9\n    m_Data: {fileID: 11400000, guid: ${guid}, type: 2}\n`;
  return thing(300, 'Grid', { parts: [[156049354, `  m_CellSize: {x: 1, y: 1, z: 0}\n  m_CellGap: {x: 0, y: 0, z: 0}\n  m_CellLayout: ${layout}\n`]] })
    + thing(id, name, { father: 3001, parts: [[1839735485, `  m_Tiles:\n${tiles}  m_AnimatedTiles: {}\n  m_TileAssetArray:\n${asset(WALL)}${asset(FLOOR)}`], ...(solid ? [[19719996, `  m_IsTrigger: 0\n  m_UsedByEffector: ${effector}\n`]] : [])] });
}

let n = 0;
function judge(scene, { files = {}, dimension = '3d', game = {}, deps = { 'com.unity.modules.physics': '1.0.0', 'com.unity.render-pipelines.universal': '17.3.0' }, world = null } = {}) {
  n += 1;
  const dir = path.join(T, `p${n}`);
  write(path.join(dir, 'Packages/manifest.json'), { dependencies: deps });
  write(path.join(dir, 'ProjectSettings/EditorBuildSettings.asset'), BUILD);
  for (const [rel, text] of Object.entries({ ...SCRIPTS, [SCENE]: YAML + scene, ...files })) if (text !== null) write(path.join(dir, rel), text);
  if (world) for (const [rel, x] of Object.entries(world)) write(path.join(dir, rel), x);
  return levelRules(dir, { dimension, game, root: world ? dir : null });
}
/** refs of a project whose downloaded packages are known, as commitRefs gives them. */
const known = (dir, packages) => ({ guids: new Map(fs.readdirSync(dir, { recursive: true }).map(String).filter((f) => f.endsWith('.meta')).map((f) => [/guid: (\w+)/.exec(read(path.join(dir, f)))[1], f.replace(/\\/g, '/').slice(0, -5)])), gone: new Map(), packages });
const only = (r, re) => r.problems.length === 1 && re.test(r.problems[0]);
const PLAIN = { 'com.unity.modules.physics': '1.0.0' };

function parts() {
  const crate = `{fileID: 2100000, guid: ${MAT}, type: 2}`;
  const lit = mat(`{fileID: 4800000, guid: ${SHADER}, type: 3}`);
  const scene = (p) => thing(1, 'Props') + thing(2, 'Crate', { father: 11, parts: p });
  const clean = judge(scene([script(DOOR), draws(crate)]), { files: lit, deps: PLAIN });
  ok('V407-01: a clean scene passes', !clean.problems.length && /1 build scene/.test(clean.note), clean);
  const lost = judge(scene([script(g('9'))]), { deps: PLAIN });
  const unset = judge(scene([[114, '  m_Script: {fileID: 0}\n']]));
  const torn = judge(thing(1, 'Props') + thing(2, 'Crate', { father: 11, more: [77] }));
  ok('V407-02: a missing script is refused by scene and object path: a guid nothing has, none set, and a component that is not in the file', only(lost, /^Assets\/Scenes\/Arena\.unity: Props\/Crate has a missing script \(guid 9{32}, which nothing in the project/)
    && only(unset, /Props\/Crate has a missing script \(none is set\)/) && only(torn, /Props\/Crate lists a component that is not in the file \(fileID 77\)/), [lost, unset, torn]);
  const unread = judge(scene([script(g('9'))]));
  const dir = path.join(T, `p${n}`);
  const withCache = levelRules(dir, { refs: known(dir, new Set([g('8')])) });
  const inPackage = levelRules(dir, { refs: known(dir, new Set([g('9')])) });
  ok('V407-03: with downloaded packages on the machine the same guid is refused, or is a package\'s; without them the note says it is left to the editor', !unread.problems.length && /1 reference\(s\) into packages left to the editor/.test(unread.note)
    && only(withCache, /missing script/) && !inPackage.problems.length, [unread, withCache, inPackage]);
  const bad = [draws('{fileID: 0}'), draws(`{fileID: 2100000, guid: ${g('9')}, type: 2}`), draws('{fileID: 10303, guid: 0000000000000000f000000000000000, type: 0}')].map((p) => judge(scene([p]), { deps: { ...PLAIN, 'com.unity.render-pipelines.universal': 'file:../urp' } }));
  const missing = judge(scene([draws(`{fileID: 2100000, guid: ${g('9')}, type: 2}`)]), { deps: PLAIN });
  ok('V407-04: a renderer with no material, a lost one, or the built-in one a render pipeline draws pink is refused by object path', only(bad[0], /Props\/Crate is drawn with no material/) && only(missing, /drawn with a missing material \(guid 9{32}/)
    && only(bad[2], /Default-Material, which this render pipeline draws pink/), [bad, missing]);
  const pink = [`{fileID: 4800000, guid: ${g('9')}, type: 3}`, '{fileID: 0}'].map((s) => judge(scene([draws(crate)]), { files: mat(s), deps: PLAIN }));
  const standard = (deps) => judge(scene([draws(crate)]), { files: mat('{fileID: 46, guid: 0000000000000000f000000000000000, type: 0}'), deps });
  ok('V407-05: a material whose shader is gone, unset, or the built-in Standard under a render pipeline is refused; without a pipeline Standard is fine', only(pink[0], /Props\/Crate is drawn with the material Assets\/Art\/Crate\.mat, which has a missing shader/)
    && only(pink[1], /which has no shader/) && only(standard({ 'com.unity.render-pipelines.universal': '17.3.0' }), /built-in shader that this render pipeline draws pink/) && !standard(PLAIN).problems.length, pink);
  const smoke = judge(scene([[199, `  m_RenderMode: 0\n  m_Materials:\n  - ${crate}\n  - {fileID: 0}\n`]]), { files: lit, deps: PLAIN });
  const inPrefab = judge(thing(1, 'Props'), { files: { 'Assets/Art/Chest.prefab': YAML + thing(9, 'Chest', { parts: [script(g('9'))] }) }, deps: PLAIN });
  ok('V407-06: a particle system with no trail material is fine, and a prefab is checked like a scene', !smoke.problems.length && only(inPrefab, /^Assets\/Art\/Chest\.prefab: Chest has a missing script/), [smoke, inPrefab]);
}

const ROOM = ['#######', '#.....#', '#.....#', '#.....#', '#######'];
const WALLED = ['#######', '#..#..#', '#..#..#', '#..#..#', '#######'];

function tiles() {
  const flat = (rows, spawn, goal, o = {}) => judge(map(rows, o.map) + marks([...spawn, 0], [...goal, 0], o.marks) + (o.more || ''), { files: { ...TILES, ...o.files }, dimension: '2d', game: o.game });
  const [open, shut] = [ROOM, WALLED].map((r) => flat(r, [1.5, 1.5], [5.5, 3.5]));
  ok('V407-07: a walled-off spawn is refused by scene, spawn and goal path; the same room without the wall passes', !open.problems.length && !open.warnings.length
    && only(shut, /^Assets\/Scenes\/Arena\.unity: must goal Level\/Exit cannot be reached from spawn Level\/PlayerSpawn: no walkable way/), [open, shut]);
  const may = flat(WALLED, [1.5, 1.5], [5.5, 3.5], { marks: { must: 0 } });
  const one = flat(['####', '#..#', '##.#', '#..#', '####'], [1.5, 1.5], [1.5, 3.5]);
  ok('V407-08: a goal that need not be reached does not block, and a way one tile wide is a way', !may.problems.length && !one.problems.length, [may, one]);
  const hole = ['#######', '#..  .#', '#######'];
  const [side, top] = ['side', 'top-down'].map((view) => flat(hole, [1.5, 1.5], [5.5, 1.5], { game: { level: { view } } }));
  const gravity = { 'ProjectSettings/Physics2DSettings.asset': `${YAML}--- !u!19 &1\nPhysics2DSettings:\n  m_Gravity: {x: 0, y: 0}\n` };
  const still = flat(hole, [1.5, 1.5], [5.5, 1.5], { files: gravity });
  ok('V407-09: a gap in the floor ends the way in a top-down game (level.view, or no 2D gravity) and not in one seen from the side', !side.problems.length && only(top, /must goal/) && only(still, /must goal/), [side, top, still]);
  const inWall = flat(ROOM, [0.5, 1.5], [5.5, 3.5]);
  ok('V407-10: a spawn inside a solid tile is refused', inWall.problems.some((p) => /spawn Level\/PlayerSpawn starts inside a solid tile \(0, 1\)/.test(p)), inWall);
  const ledge = ['     ', '     ', '###  '];
  const [stands, falls] = [1.5, 4.5].map((x) => flat(ledge, [x, 1.5], [0.5, 1.5], { game: { level: { view: 'side' } } }));
  ok('V407-11: seen from the side, a spawn with no ground under it falls out of the level', !stands.problems.length && only(falls, /spawn Level\/PlayerSpawn has no ground under it/), [stands, falls]);
  const box = (w) => thing(400, 'Bounds', { at: [3.5, 2.5, 0], parts: [[61, `  m_Offset: {x: 0, y: 0}\n  m_Size: {x: ${w}, y: 5}\n`]] }) + thing(401, 'Camera', { parts: [script(DOOR, '  m_BoundingShape2D: {fileID: 4002}\n')] });
  const poly = thing(400, 'Bounds', { parts: [[60, '  m_Offset: {x: 0, y: 0}\n  m_Points:\n    m_Paths:\n    - - {x: 0, y: 0}\n      - {x: 7, y: 0}\n      - {x: 7, y: 5}\n      - {x: 6, y: 5}\n      - {x: 5, y: 1}\n      - {x: 0, y: 5}\n  m_UseDelaunayMesh: 0\n']] }) + thing(401, 'Camera', { parts: [script(DOOR, '  BoundingShape2D: {fileID: 4002}\n')] });
  const [wide, narrow, corner] = [box(7), box(3), poly].map((more) => flat(ROOM, [1.5, 1.5], [5.5, 3.5], { more }));
  ok('V407-12: a spawn or goal outside the shape the camera is kept in is refused, for a box and a polygon', !wide.problems.length && narrow.problems.length === 2 && /Level\/PlayerSpawn is outside the camera's bounds \(Camera\)/.test(narrow.problems[0])
    && only(corner, /Level\/Exit is outside the camera's bounds/), [wide, narrow, corner]);
  const blind = flat(WALLED, [1.5, 1.5], [5.5, 3.5], { files: { 'Assets/Scenes/Wall.asset': `${YAML}--- !u!114 &1\nMonoBehaviour:\n  m_Name: rule\n` } });
  const rule = flat(WALLED, [1.5, 1.5], [5.5, 3.5], { files: { 'Assets/Scenes/Wall.asset': tile(1, 'm_DefaultColliderType') } });
  const hex = flat(WALLED, [1.5, 1.5], [5.5, 3.5], { map: { layout: 1 } });
  ok('V407-13: a rule tile is read; tiles that cannot be read and other grids are a warning that only the editor walks them, never a silent pass', only(rule, /must goal/) && !blind.problems.length && /collider type.*only the editor/.test(blind.warnings[0])
    && /square cells, so only the editor/.test(hex.warnings[0]), [blind, rule, hex]);
}

/** Two floors of a NavMesh export, joined or not. */
const nav = (joined) => ({ level: 'Arena', agent: { radius: 0.5, height: 2 }, mesh: { vertices: [[0, 0, 0], [4, 0, 0], [4, 0, 4], [0, 0, 4], [joined ? 4 : 6, 0, 0], [10, 0, 0], [10, 0, 4], [joined ? 4 : 6, 0, 4]],
  triangles: [[0, 1, 2], [0, 2, 3], [4, 5, 6], [4, 6, 7]] }, points: { spawns: [{ name: 'PlayerSpawn', pos: [1, 0, 1] }], goals: [{ name: 'Exit', pos: [9, 0, 3], must: true }] } });

function solidWorld() {
  const world = (file) => ({ 'studio/world.json': { levels: [{ name: 'Arena', paths: ['x'], nav: 'studio/nav/arena.json' }] }, ...(file ? { 'studio/nav/arena.json': file } : {}) });
  const scene = marks([1, 0, 1], [9, 0, 3]);
  const [open, shut, absent, broken] = [nav(true), nav(false), null, '{'].map((f) => judge(scene, { world: world(f) }));
  ok('V407-14: a 3D level is walked on the nav file studio/world.json names; a cut one is refused by object path, and one that is not there or no JSON is no pass', !open.problems.length && only(shut, /must goal Level\/Exit cannot be reached from spawn Level\/PlayerSpawn/)
    && only(absent, /nav file studio\/nav\/arena\.json is not there/) && only(broken, /not valid JSON/), [open, shut, absent, broken]);
  const none = judge(scene);
  ok('V407-15: with no nav file the way is a warning that only the editor walks it', !none.problems.length && /only the editor's check walks it/.test(none.warnings[0]), none);
  const wall = (o = {}) => thing(500, 'Rock', { at: [0, 0, 0], ...o, parts: [[65, `  m_IsTrigger: ${o.trigger || 0}\n  m_Size: {x: 1, y: 1, z: 1}\n  m_Center: {x: 0, y: 0, z: 0}\n`]] });
  const at = (s, o) => judge(marks(s, [9, 0, 3]) + wall(o));
  const turned = { scale: [10, 1, 1], turn: '{x: 0, y: 0.70710677, z: 0, w: 0.70710677}' };
  ok('V407-16: a spawn inside a box collider is refused, with the box\'s place, turn and size; on top of it or in a trigger it is not', only(at([0, 0, 0]), /spawn Level\/PlayerSpawn starts inside the collider of Rock/) && !at([0, 0.5, 0]).problems.length
    && !at([0, 0, 0], { trigger: 1 }).problems.length && !at([3, 0, 0], turned).problems.length && at([0, 0, 3], turned).problems.length === 1, at([0, 0, 3], turned));
}

/** The real lane check on a git repo made from the template. */
function lane() {
  const [studio, repo] = [path.join(T, 'studio'), path.join(T, 'repo')];
  write(path.join(studio, 'studio/game.json'), '{}');
  fs.cpSync(TPL, repo, { recursive: true });
  const git = (...a) => {
    const r = spawnSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@example.invalid', '-c', 'core.autocrlf=false', ...a], { cwd: repo, encoding: 'utf8', windowsHide: true });
    if (r.status !== 0) throw new Error(`git ${a[0]}: ${r.stderr}`);
    return r.stdout.trim();
  };
  const put = (files) => {
    for (const [f, x] of Object.entries(files)) if (x === null) fs.rmSync(path.join(repo, f)); else write(path.join(repo, f), x);
    git('add', '-A'); git('commit', '-qm', 'work');
    return git('rev-parse', 'HEAD');
  };
  git('init', '-q', '-b', 'main');
  const lit = mat(`{fileID: 4800000, guid: ${SHADER}, type: 3}`);
  const crate = (p) => YAML + thing(1, 'Props') + thing(2, 'Crate', { father: 11, parts: p });
  const good = [script(DOOR), draws(`{fileID: 2100000, guid: ${MAT}, type: 2}`)];
  const old = 'Assets/Old/Lamp.prefab';
  const lamp = (name) => YAML + thing(9, name, { parts: [draws('{fileID: 0}')] });
  const folder = (c) => `fileFormatVersion: 2\nguid: ${g(c)}\nfolderAsset: yes\n`;
  const start = put({ 'Assets/Scenes.meta': folder('b'), 'Assets/Art.meta': folder('c'), ...SCRIPTS, ...lit, 'Assets/Game/Door.cs': 'public class Door {}\n', 'Assets/Art/Lit.shader': 'Shader "Lit" {}\n', [SCENE]: crate(good), [`${SCENE}.meta`]: meta(g('e')), 'ProjectSettings/EditorBuildSettings.asset': BUILD, [old]: lamp('Lamp'), [`${old}.meta`]: meta(g('d')) });
  const run = (files) => {
    git('checkout', '-q', '-B', 'lane', start);
    const head = put(files);
    git('checkout', '-q', 'main');
    const arg = JSON.stringify({ repo, target: 'main', head, base: start, paths: Object.keys(files), task: 'T-1', root: studio, scratch: path.join(T, 'scratch') });
    const code = `import { validateLane } from ${JSON.stringify(pathToFileURL(path.join(ROOT, 'harness/pipelines/unity-validation/core.mjs')).href)};`
      + `const r = validateLane(${arg}, { checkOnly: true }); console.log('OUT' + JSON.stringify(r)); process.exitCode = r.ok ? 0 : 1;`;
    const r = spawnSync(process.execPath, ['--input-type=module', '-e', code], { cwd: studio, encoding: 'utf8', windowsHide: true, timeout: 120000, env: { ...process.env, AGENT_EVENTS_FILE: path.join(studio, 'events.jsonl') } });
    const line = r.stdout.split('\n').find((l) => l.startsWith('OUT'));
    if (!line) throw new Error(`the lane check printed nothing: ${r.stderr.slice(-800)}`);
    return { exit: r.status, ...JSON.parse(line.slice(3)) };
  };
  const gone = run({ 'Assets/Game/Door.cs': null, 'Assets/Game/Door.cs.meta': null });
  ok('V407-17 (wiring): a lane that deletes a script a scene still uses exits 1 with the scene, the object path and the script, though it does not touch the scene', gone.exit === 1
    && /level: Assets\/Scenes\/Arena\.unity: Props\/Crate has a missing script \(guid 7{32}, which was Assets\/Game\/Door\.cs and is deleted\)/.test(gone.why), gone);
  const pink = run({ 'Assets/Art/Lit.shader': null, 'Assets/Art/Lit.shader.meta': null });
  ok('V407-18 (wiring): so does one that deletes a shader a scene\'s material uses', pink.exit === 1 && /Props\/Crate is drawn with the material Assets\/Art\/Crate\.mat, which has a missing shader/.test(pink.why), pink);
  write(path.join(studio, 'studio/game.json'), { dimension: '2d' });
  const play = (rows) => ({ [SCENE]: YAML + map(rows) + marks([1.5, 1.5, 0], [5.5, 3.5, 0]), ...TILES });
  const [shut, open] = [run(play(WALLED)), run(play(ROOM))];
  ok('V407-19 (wiring): a lane with a walled-off spawn exits 1 with the scene and both object paths; the same lane without the wall exits 0', shut.exit === 1 && /level: Assets\/Scenes\/Arena\.unity: must goal Level\/Exit cannot be reached from spawn Level\/PlayerSpawn/.test(shut.why)
    && open.exit === 0, [shut.why, open]);
  write(path.join(studio, 'studio/game.json'), '{}');
  const clean = run({ [SCENE]: crate(good).replace('m_Layer: 0', 'm_Layer: 1') });
  ok('V407-20 (wiring): a clean lane exits 0, and a prefab that was broken before it is a warning', clean.exit === 0 && clean.warnings.some((w) => /older than this lane: level: Assets\/Old\/Lamp\.prefab/.test(w)), clean);
}

async function whole() {
  const st = unityStaticStage(TPL, { config: { dimension: '3d', expectedPipeline: 'URP', problems: [] } });
  ok('V407-21 (wiring): the shipped template passes, and its static stage says how many scenes were checked', st.ok && st.notes.some((x) => /^levels: 2 build scene/.test(x)), st);
  const fragments = await loadFragments();
  const told = validateConfig({ level: { view: 'iso', other: 1 } }, fragments).filter((p) => p.startsWith('[level]'));
  ok('V407-22: the settings are checked', told.length === 2 && !validateConfig({ level: { view: 'side' } }, fragments).some((p) => p.startsWith('[level]')), told);
  const cs = read(path.join(TPL, 'Assets/Editor/Validators/StudioLevelSanityValidator.cs'));
  const markers = ['StudioSpawn', 'StudioGoal'].every((m) => cs.includes(`"Studio.Game.${m}"`) && /namespace Studio\.Game/.test(read(path.join(TPL, `Assets/Game/${m}.cs`))));
  ok('V407-23-structure: StudioLevelSanityValidator is found by the validator batch, names the game\'s two markers as they are, closes what it opens, and has no .meta (text only: not compiled)', declaredValidators(TPL).includes('level-sanity')
    && /sealed class StudioLevelSanityValidator : IStudioValidator/.test(cs) && markers && /finally \{ if \(mine\) EditorSceneManager\.CloseScene/.test(cs) && cs.startsWith('#if UNITY_EDITOR')
    && (cs.match(/\{/g) || []).length === (cs.match(/\}/g) || []).length && !fs.existsSync(path.join(TPL, 'Assets/Editor/Validators/StudioLevelSanityValidator.cs.meta')));
}

try {
  parts();
  tiles();
  solidWorld();
  await whole();
  lane();
} catch (err) { ok('V407-99: the script runs to its end', false, err.stack); } finally {
  fs.rmSync(T, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
}
console.log(`V4-07 verify summary: ${passed}/${total} PASS`);
process.exitCode = passed === total ? 0 : 1;
