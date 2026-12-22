/**
 * harness/pipelines/unity-validation/adapters/unity-level.mjs — can a player start and finish the scenes of a build, from
 * the project's text: no component without its script, no renderer without a material a shader draws, every spawn
 * (StudioSpawn) has a way to every must goal (StudioGoal), starts in no wall, and is inside the camera's bounds.
 *   levelRules(dir, { dimension, game, root, refs }) -> { problems, warnings, note }     the prefabs' parts are checked too
 *   referencesOf(dir, refs)       where the asset of a guid is; commitRefs gives refs for a commit of a lane
 * The way is walked by the walk check (harness/walkable.mjs): on the level's exported nav file (studio/world.json), else on
 * its tilemaps. A NavMesh is no text, so without a nav file only the editor's twin, StudioLevelSanityValidator.cs, walks it.
 */
import fs from 'node:fs';
import path from 'node:path';
import * as lint from '../../../unity-yaml-lint.mjs';
import { git, readTextOrNull } from '../../../helpers.mjs';
import { analyse, judge, walkLimits } from '../../../walkable.mjs';
import { worldConfig } from '../../../world-walk.mjs';
import { assetText, docsOf, flow, guidOf, isOn, numberAt, projectFiles } from './unity-docs.mjs';

const BUILTIN = /^(0{32}|0{16}[ef]0{15})$/;
const C = Object.freeze({ object: 1, transform: 4, rect: 224, script: 114, box: 65, box2d: 61, polygon2d: 60, instance: 1001,
  tilemap: 1839735485, tileCollider: 19719996, grid: 156049354, particles: 199 });
const RENDERERS = new Set([23, 96, 120, 137, 199, 212, 483693784]);
/** Unity's own materials and shaders that a scriptable pipeline does not draw (pink): Default-Material; Standard, Diffuse. */
const PINK_MATERIAL = '10303';
const PINK_SHADERS = new Set(['7', '45', '46']);
const MAX_CELLS = 4e6;
const list = (v) => (Array.isArray(v) ? v : []);
const xyz = (v, d = 0) => { const f = flow(v); return ['x', 'y', 'z'].map((k) => (f[k] === undefined ? d : Number(f[k]))); };

// ---------- references ----------

/** Every guid the .meta files of a commit declare: Map(guid -> path in the project). */
function guidsAt(repo, commit, project) {
  const top = git(repo, 'rev-parse', '--show-toplevel').stdout.trim();
  const r = git(top, 'grep', '-z', '-E', '^guid: [0-9a-f]{32}', commit, '--', `${project}Assets/*.meta`, `${project}Packages/*.meta`);
  if (r.status !== 0 && (r.status !== 1 || r.stderr.trim())) throw new Error(`git grep failed: ${r.stderr.trim().slice(0, 200)}`);
  return new Map(r.stdout.split('\n').filter(Boolean).map((row) => {
    const [file, text] = row.split('\0');
    return [text.slice(6, 38), file.slice(commit.length + 1 + project.length).replace(/\.meta$/, '')];
  }));
}

/** A file of a commit by its path in the studio, or null when the commit has none. */
const fileAt = (repo, commit) => (rel) => { const r = git(repo, 'show', `${commit}:${rel}`); return r.status === 0 ? r.stdout : null; };

/** refs of one side ('head' | 'base') of a lane: its folder has only some of the project's files. */
export function commitRefs({ repo, head, base }, project, side) {
  const guids = guidsAt(repo, side === 'head' ? head : base, project);
  const gone = side === 'head' ? new Map([...guidsAt(repo, base, project)].filter(([g]) => !guids.has(g))) : new Map();
  const top = git(repo, 'rev-parse', '--show-toplevel').stdout.trim();
  return { guids, gone, packages: lint.packageGuids?.(path.join(top, project)) ?? null, text: fileAt(repo, side === 'head' ? head : base) };
}

const guidsUnder = (dir) => new Map(projectFiles(dir, ['.meta']).map((f) => f.slice(0, -5)).map((rel) => [guidOf(dir, rel), rel]));

/**
 * { rel(guid), state(guid) }: 'here' (in the project, its packages or Unity), 'gone' (this change deleted it), 'missing', or
 * 'unknown': the project has downloaded packages and they are not on this machine, or it has some from a folder elsewhere.
 */
export function referencesOf(dir, refs = null) {
  const guids = refs?.guids || guidsUnder(dir);
  const packages = refs ? refs.packages : lint.packageGuids?.(dir) ?? null;
  const manifest = readTextOrNull(path.join(dir, 'Packages', 'manifest.json')) || '';
  const downloads = [...manifest.matchAll(/"([\w.-]+)"\s*:\s*"[^"]*"/g)].some((m) => !m[1].startsWith('com.unity.modules.'));
  const state = (guid) => {
    if (guids.has(guid) || BUILTIN.test(guid || '') || packages?.has(guid)) return 'here';
    if (refs?.gone?.has(guid)) return 'gone';
    return (packages && !/"file:/.test(manifest)) || !downloads ? 'missing' : 'unknown';
  };
  return { rel: (guid) => guids.get(guid) || refs?.gone?.get(guid) || '', state };
}

// ---------- a scene's objects ----------

/** Hamilton product, and a vector turned by a quaternion [x, y, z, w]. */
const times = ([a, b, c, d], [e, f, g, h]) => [d * e + a * h + b * g - c * f, d * f - a * g + b * h + c * e, d * g + a * f - b * e + c * h,
  d * h - a * e - b * f - c * g];
const turn = (q, v) => times(times(q, [...v, 0]), [-q[0], -q[1], -q[2], q[3]]).slice(0, 3);

/** A scene or prefab: { docs, byId, pathOf(object id), placeOf(object id) -> { pos, rot, scale } }. */
export function sceneOf(text) {
  const docs = docsOf(text);
  const byId = new Map(docs.map((d) => [d.id, d]));
  const isPlace = (d) => d?.cls === C.transform || d?.cls === C.rect;
  const places = new Map(docs.filter(isPlace).map((d) => [flow(d.body.m_GameObject).fileID, d]));
  const up = (d) => byId.get(flow(d?.body.m_Father).fileID);
  const pathOf = (id) => {
    const names = [];
    for (let d = places.get(id), left = 200; isPlace(d) && left; d = up(d), left -= 1) {
      names.unshift(byId.get(flow(d.body.m_GameObject).fileID)?.body.m_Name || '?');
    }
    return names.join('/') || byId.get(id)?.body.m_Name || 'an object';
  };
  const world = (d, left = 200) => {
    const q = flow(d.body.m_LocalRotation);
    const own = { pos: xyz(d.body.m_LocalPosition), rot: ['x', 'y', 'z', 'w'].map((k) => Number(q[k] ?? (k === 'w' ? 1 : 0))),
      scale: xyz(d.body.m_LocalScale, 1) };
    const father = left ? up(d) : null;
    if (!isPlace(father)) return own;
    const p = world(father, left - 1);
    const moved = turn(p.rot, own.pos.map((v, i) => v * p.scale[i]));
    return { pos: moved.map((v, i) => v + p.pos[i]), rot: times(p.rot, own.rot), scale: own.scale.map((v, i) => v * p.scale[i]) };
  };
  return { docs, byId, pathOf, placeOf: (id) => (places.has(id) ? world(places.get(id)) : null) };
}

const ownerOf = (d) => flow(d.body.m_GameObject).fileID;

/** The objects with one of the studio's marker scripts. */
function markers(scene, refs, name) {
  const isOne = (b) => refs.rel(flow(b.m_Script).guid).endsWith(`/${name}.cs`)
    || new RegExp(`[.:]${name}$`).test(b.m_EditorClassIdentifier || '');
  return scene.docs.filter((d) => d.cls === C.script && d.body.m_Enabled !== '0' && isOne(d.body))
    .map((d) => ({ name: scene.pathOf(ownerOf(d)), pos: scene.placeOf(ownerOf(d))?.pos || [0, 0, 0], must: d.body.must !== '0' }));
}

// ---------- scripts and materials ----------

const LOST = { gone: (rel) => `, which was ${rel} and is deleted`, missing: () => ', which nothing in the project or its packages has' };

function partProblems(rel, scene, refs, unread) {
  const out = [];
  for (const d of scene.docs.filter((x) => x.cls === C.object)) {
    const lost = list(d.body.m_Component).map((c) => flow(c.component).fileID).filter((id) => id && !scene.byId.has(id));
    if (lost.length) out.push(`${rel}: ${scene.pathOf(d.id)} lists a component that is not in the file (fileID ${lost[0]})`);
  }
  for (const d of scene.docs.filter((x) => x.cls === C.script && ownerOf(x) !== '0')) {
    const { guid, fileID } = flow(d.body.m_Script);
    const at = `${rel}: ${scene.pathOf(ownerOf(d))} has a missing script`;
    const state = guid ? refs.state(guid) : 'missing';
    if (!guid && !(Number(fileID) > 0)) out.push(`${at} (none is set)`);
    else if (LOST[state]) out.push(`${at} (guid ${guid}${LOST[state](refs.rel(guid))})`);
    else if (state === 'unknown') unread.add(guid);
  }
  return out;
}

/** What is wrong with a material reference, or ''. */
function materialProblem(ref, { dir, refs, unread, scriptable, cache }) {
  const { fileID, guid } = flow(ref);
  if (!guid) return Number(fileID) ? '' : 'no material';
  if (BUILTIN.test(guid)) {
    return scriptable && fileID === PINK_MATERIAL ? 'the built-in Default-Material, which this render pipeline draws pink' : '';
  }
  const state = refs.state(guid);
  if (LOST[state]) return `a missing material (guid ${guid}${LOST[state](refs.rel(guid))})`;
  const rel = refs.rel(guid);
  if (state === 'unknown') unread.add(guid);
  if (!rel.endsWith('.mat') || !fs.existsSync(path.join(dir, rel))) return '';
  if (!cache.has(rel)) {
    const s = flow(docsOf(assetText(dir, rel).text || '').find((d) => d.cls === 21)?.body.m_Shader);
    const at = s.guid ? refs.state(s.guid) : '';
    if (at === 'unknown') unread.add(s.guid);
    cache.set(rel, !s.guid ? 'no shader' : LOST[at] ? `a missing shader (guid ${s.guid}${LOST[at](refs.rel(s.guid))})`
      : scriptable && BUILTIN.test(s.guid) && PINK_SHADERS.has(s.fileID) ? 'a built-in shader that this render pipeline draws pink' : '');
  }
  return cache.get(rel) && `the material ${rel}, which has ${cache.get(rel)}`;
}

function rendererProblems(rel, scene, c) {
  const out = [];
  for (const d of scene.docs.filter((x) => RENDERERS.has(x.cls) && x.body.m_Enabled !== '0' && x.body.m_Materials !== undefined)) {
    // The second material of a particle system is its trails', and is empty when it has none.
    const slots = list(d.body.m_Materials).slice(0, d.cls === C.particles ? 1 : undefined);
    const why = slots.length ? slots.map((m) => materialProblem(m, c)).find(Boolean) : 'no material';
    const undrawn = d.cls === C.particles && numberAt(d.body, 'm_RenderMode') === 5;
    if (why && !undrawn) out.push(`${rel}: ${scene.pathOf(ownerOf(d))} is drawn with ${why}`);
  }
  for (const d of scene.docs.filter((x) => x.cls === C.instance)) {
    const off = list(d.body.m_Modification?.m_Modifications).find((m) => m.propertyPath === 'm_Materials.Array.data[0]'
      && !Number(flow(m.objectReference).fileID));
    if (off) out.push(`${rel}: an instance of ${refsName(c.refs, d)} is changed to have no material`);
  }
  return out;
}
const refsName = (refs, d) => refs.rel(flow(d.body.m_SourcePrefab).guid) || 'a prefab';

// ---------- the way through a level ----------

/** Does a tile of this tilemap stop a body? null: its asset cannot be read. */
function solidTiles(d, { dir, refs }) {
  return list(d.body.m_TileAssetArray).map((t) => {
    const rel = refs.rel(flow(t.m_Data).guid);
    if (!rel || !fs.existsSync(path.join(dir, rel))) return null;
    const b = docsOf(assetText(dir, rel).text || '').find((x) => x.cls === C.script)?.body;
    const kind = numberAt(b, 'm_ColliderType') ?? numberAt(b, 'm_DefaultColliderType');
    return kind === null ? null : kind !== 0;
  });
}

/** The tiles of a scene as cells of the first grid: { cell, at(pos) -> [x, y], tiles: [{ x, y, solid }] }, { why }, or null. */
function tilesOf(scene, c) {
  const maps = scene.docs.filter((d) => d.cls === C.tilemap && list(d.body.m_Tiles).length);
  if (!maps.length) return null;
  const grids = scene.docs.filter((d) => d.cls === C.grid);
  const [w, h] = xyz(grids[0]?.body.m_CellSize, 1);
  if (grids.length !== 1 || w !== h || numberAt(grids[0].body, 'm_CellLayout')) {
    return { why: 'its tilemaps are not on one grid of square cells' };
  }
  const blocks = new Set(scene.docs.filter((d) => d.cls === C.tileCollider && d.body.m_Enabled !== '0' && !isOn(d.body, 'm_IsTrigger')
    && !isOn(d.body, 'm_UsedByEffector')).map(ownerOf));
  const tiles = [];
  for (const d of maps) {
    const { pos, rot, scale } = scene.placeOf(ownerOf(d)) || {};
    if (!pos || Math.abs(Math.abs(rot[3]) - 1) > 1e-4 || scale.some((s) => Math.abs(s - 1) > 1e-4)) {
      return { why: 'a tilemap in it is turned or scaled' };
    }
    const solid = blocks.has(ownerOf(d)) ? solidTiles(d, c) : [];
    for (const t of d.body.m_Tiles) {
      const [x, y] = xyz(t.first);
      const stops = blocks.has(ownerOf(d)) ? solid[numberAt(t.second, 'm_TileIndex')] ?? null : false;
      if (stops === null) return { why: 'the collider type of a tile in it cannot be read' };
      tiles.push({ x: x + Math.round(pos[0] / w), y: y + Math.round(pos[1] / w), solid: stops });
    }
  }
  return { cell: w, at: (p) => [Math.floor(p[0] / w), Math.floor(p[1] / w)], tiles };
}

/** The tiles as the nav file the walk check reads: x is x, z is y. view 'top-down': only on floor tiles. */
function navOfTiles({ cell, at, tiles }, spawns, goals, view) {
  const spots = [...spawns, ...goals].map((m) => at(m.pos));
  const [xs, ys] = [0, 1].map((k) => [...tiles.map((t) => (k ? t.y : t.x)), ...spots.map((s) => s[k])]);
  const range = (v) => v.reduce(([a, b], n) => [Math.min(a, n), Math.max(b, n)], [Infinity, -Infinity]);
  const [[x0, x1], [y0, y1]] = [range(xs), range(ys)];
  const [cols, rows] = [x1 - x0 + 1, y1 - y0 + 1];
  if (cols * rows > MAX_CELLS) return null;
  const open = new Uint8Array(cols * rows).fill(view === 'top-down' ? 0 : 1);
  const index = (x, y) => (y - y0) * cols + (x - x0);
  if (view === 'top-down') for (const t of tiles) open[index(t.x, t.y)] = 1;
  for (const t of tiles) if (t.solid) open[index(t.x, t.y)] = 0;
  const runs = [];
  let [value, count] = [0, 0];
  for (const o of open) { if (o === value) count += 1; else { runs.push(count); [value, count] = [o, 1]; } }
  const flat = (m) => ({ ...m, pos: [m.pos[0], 0, m.pos[1]] });
  const grid = { cols, rows, cell, origin: [x0 * cell, 0, y0 * cell], walkable: [...runs, count].join(',') };
  return { agent: { radius: 0.45 * cell }, grid,
    points: { spawns: spawns.map(flat), goals: goals.map(flat) } };
}

/** The nav file studio/world.json names for a scene: { nav, limits }, { why } when it is no nav file, or null. */
function navOfWorld(rel, { root, text }) {
  if (!root) return null;
  const cfg = worldConfig(root);
  const name = path.posix.basename(rel, '.unity');
  const level = cfg.levels.find((l) => l.name === name || l.paths.some((p) => p === rel || p.endsWith(`/${rel}`)));
  const file = level && (level.nav || cfg.nav.file);
  if (!file) return null;
  const raw = text?.(file) ?? readTextOrNull(path.join(root, file));
  if (raw === null) return { why: `its nav file ${file} is not there` };
  try { return { nav: JSON.parse(raw), limits: cfg.walk.limits }; } catch (err) {
    return { why: `its nav file ${file} is not valid JSON: ${err.message}` };
  }
}

function walkProblems(rel, nav, limits, spawns, goals) {
  // The nav file has an object's name; people look for its place in the scene.
  const full = (points, from) => list(points).map((p) => ({ ...p,
    name: from.find((m) => m.name.split('/').pop() === p?.name || m.name === p?.name)?.name || p?.name }));
  const named = { ...nav, points: { spawns: full(nav.points?.spawns, spawns), goals: full(nav.points?.goals, goals) } };
  const radius = Number(nav.agent?.radius);
  try {
    if (!(radius > 0)) throw new Error('it has no agent.radius');
    const l = walkLimits(limits, radius);
    return judge(named, analyse(named, radius, { limits: l }), { limits: l }).failures.map((f) => `${rel}: ${f}`);
  } catch (err) { return [`${rel}: its walk map cannot be read: ${err.message}`]; }
}

/** How a 2D level is walked: the game's own word, else top-down where nothing falls, else '' (not known). */
function viewOf(dir, game) {
  if (game?.level?.view) return game.level.view;
  const physics = docsOf(readTextOrNull(path.join(dir, 'ProjectSettings', 'Physics2DSettings.asset')) || '')[0]?.body;
  return Number(flow(physics?.m_Gravity).y) === 0 ? 'top-down' : '';
}

/** Is a point inside a box collider, by more than a graze? Its own turn and size count. */
function inBox(d, scene, p) {
  const { pos, rot, scale } = scene.placeOf(ownerOf(d)) || {};
  if (!pos || scale.some((s) => !s)) return false;
  const local = turn([-rot[0], -rot[1], -rot[2], rot[3]], p.map((v, i) => v - pos[i])).map((v, i) => v / scale[i]);
  const [centre, size] = [xyz(d.body.m_Center), xyz(d.body.m_Size, 1)];
  return local.every((v, i) => Math.abs(v - centre[i]) < size[i] / 2 - 0.05 / Math.abs(scale[i]));
}

function clearProblems(rel, scene, spawns, tiles, view) {
  const out = [];
  const solid = new Map((tiles?.tiles || []).filter((t) => t.solid).map((t) => [`${t.x},${t.y}`, t]));
  const boxes = scene.docs.filter((d) => d.cls === C.box && d.body.m_Enabled !== '0' && !isOn(d.body, 'm_IsTrigger')
    && scene.byId.get(ownerOf(d))?.body.m_IsActive !== '0');
  const others = scene.docs.some((d) => [58, 60, 61, 66, 68, 70].includes(d.cls));
  for (const s of spawns) {
    const box = boxes.find((d) => [0, 0.5].some((y) => inBox(d, scene, [s.pos[0], s.pos[1] + y, s.pos[2]])));
    if (box) out.push(`${rel}: spawn ${s.name} starts inside the collider of ${scene.pathOf(ownerOf(box))}`);
    if (!tiles?.tiles) continue;
    const [x, y] = tiles.at(s.pos);
    if (solid.has(`${x},${y}`)) out.push(`${rel}: spawn ${s.name} starts inside a solid tile (${x}, ${y})`);
    else if (view === 'side' && !others && ![...solid.values()].some((t) => t.x === x && t.y < y)) {
      out.push(`${rel}: spawn ${s.name} has no ground under it: a player falls out of the level`);
    }
  }
  return out;
}

/** The corners of the 2D shape a camera is kept in, in the world: null when its kind of collider is not read. */
function shapeOf(d, scene, text) {
  const place = scene.placeOf(ownerOf(d));
  let local = null;
  if (d.cls === C.box2d) {
    const [w, h] = xyz(d.body.m_Size, 1);
    local = [[-w, -h], [w, -h], [w, h], [-w, h]].map(([x, y]) => [x / 2, y / 2]);
  } else if (d.cls === C.polygon2d) {
    const raw = text.split(/^--- /m).find((p) => p.split(/\r?\n/, 1)[0] === `!u!${C.polygon2d} &${d.id}`);
    const first = (raw || '').split('m_Paths:')[1]?.split(/^\s*- - /m)[1];
    local = first ? [...`- ${first}`.matchAll(/^\s*- \{x: ([-\d.e]+), y: ([-\d.e]+)\}/gm)].map((m) => [Number(m[1]), Number(m[2])]) : null;
  }
  if (!place || !(local?.length > 2)) return null;
  const [ox, oy] = xyz(d.body.m_Offset);
  const { pos, rot, scale } = place;
  return local.map(([x, y]) => turn(rot, [(x + ox) * scale[0], (y + oy) * scale[1], 0]).map((v, i) => v + pos[i]));
}

const holds = (shape, p) => shape.reduce((inside, a, i) => {
  const b = shape[(i + shape.length - 1) % shape.length];
  return (a[1] > p[1]) !== (b[1] > p[1]) && p[0] < ((b[0] - a[0]) * (p[1] - a[1])) / (b[1] - a[1]) + a[0] ? !inside : inside;
}, false);

function cameraProblems(rel, scene, text, spots) {
  return scene.docs.filter((d) => d.cls === C.script && d.body.m_Enabled !== '0').flatMap((d) => {
    const ref = flow(d.body.m_BoundingShape2D || d.body.BoundingShape2D);
    if (ref.fileID === undefined) return [];
    const at = scene.pathOf(ownerOf(d));
    if (!Number(ref.fileID)) return [`${rel}: ${at} keeps the camera in bounds and has none set`];
    const shape = scene.byId.has(ref.fileID) ? shapeOf(scene.byId.get(ref.fileID), scene, text) : null;
    if (!shape) return [];
    return spots.filter((s) => !holds(shape, s.pos))
      .map((s) => `${rel}: ${s.name} is outside the camera's bounds (${at}): the player is not seen there`);
  });
}

function sceneProblems(rel, scene, text, c) {
  const [spawns, goals] = ['StudioSpawn', 'StudioGoal'].map((n) => markers(scene, c.refs, n));
  const goalsMust = goals.filter((g) => g.must);
  const view = viewOf(c.dir, c.game);
  const tiles = c.dimension === '2d' ? tilesOf(scene, c) : null;
  const problems = [...clearProblems(rel, scene, spawns, tiles, view), ...cameraProblems(rel, scene, text, [...spawns, ...goalsMust])];
  const warnings = [];
  const world = navOfWorld(rel, c);
  if (!spawns.length && !world) {
    return { problems, warnings: goals.length ? [`${rel}: it has a goal and no StudioSpawn, so no way is checked`] : [] };
  }
  if (world?.why) problems.push(`${rel}: ${world.why}, so nobody knows if its goal can be reached`);
  else if (world) problems.push(...walkProblems(rel, world.nav, world.limits, spawns, goals));
  else if (!goalsMust.length) warnings.push(`${rel}: it has a spawn and no StudioGoal that must be reached, so no way is checked`);
  else if (tiles?.tiles) {
    const nav = navOfTiles(tiles, spawns, goals, view);
    if (nav) problems.push(...walkProblems(rel, nav, {}, spawns, goals));
    else warnings.push(`${rel}: its tilemaps cover over ${MAX_CELLS} cells, so no way is checked`);
  } else warnings.push(`${rel}: ${tiles?.why || 'it has no nav file in studio/world.json'}, so only the editor's check walks it`);
  return { problems, warnings };
}

export function levelRules(dir, { dimension = '3d', game = {}, root = null, refs = null } = {}) {
  const manifest = readTextOrNull(path.join(dir, 'Packages', 'manifest.json')) || '';
  const c = { dir, dimension, game, root, text: refs?.text, refs: referencesOf(dir, refs), unread: new Set(), cache: new Map(),
    scriptable: /"com\.unity\.render-pipelines\./.test(manifest) };
  const settings = readTextOrNull(path.join(dir, 'ProjectSettings', 'EditorBuildSettings.asset')) || '';
  const builds = [...settings.matchAll(/enabled: 1\s+path:[ \t]*(.+?)[ \t\r]*$/gm)].map((m) => m[1])
    .filter((f) => fs.existsSync(path.join(dir, f)));
  const [problems, warnings] = [[], []];
  for (const rel of [...builds, ...projectFiles(dir, ['.prefab'])]) {
    const { text, why } = assetText(dir, rel);
    if (why) { problems.push(`${rel}: ${why}, so what is in it cannot be checked`); continue; }
    const scene = sceneOf(text);
    problems.push(...partProblems(rel, scene, c.refs, c.unread), ...rendererProblems(rel, scene, c));
    if (!rel.endsWith('.unity')) continue;
    const s = sceneProblems(rel, scene, text, c);
    problems.push(...s.problems);
    warnings.push(...s.warnings);
  }
  const left = c.unread.size ? `; ${c.unread.size} reference(s) into packages left to the editor: Library/PackageCache is not here` : '';
  return { problems, warnings, note: `levels: ${builds.length} build scene(s) checked${left}` };
}
