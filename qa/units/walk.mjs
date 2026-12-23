/**
 * qa/units/walk.mjs — can an agent still walk there? The walkable gate (harness/walkable.mjs, `npm run world
 * -- walk`) on a walk map the game exports, and mood and camera presets as data (`npm run world -- presets`).
 * c1 a mesh of two rooms joined by a 1.2 m door: reachable for radius 0.4, not for 0.7; the map marks the door. c2 the
 * same on a grid. c3 a prop removes the door: the must goal is lost, FAIL, the bundle and the task are filed, the map
 * marks where the old path broke (against --before and against the last passing record). c4 --before: a path 2x longer
 * and a gap that shrank are warnings; strict makes them fail. c5 a spawn off the ground. c6 islands as a share of the
 * area. c9 the walk at task done runs only for a level whose paths the task changed. c7 and c8 (presets, the bridge's
 * nav and preset, the playthrough start) are in qa/units/walk-bridge.mjs.
 */
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { pathToFileURL } from 'node:url';
import { decodePng } from '../../harness/png.mjs';
import { pinnedMachine } from './kit.mjs';
import { bridgeChecks } from './walk-bridge.mjs';

/** Two 4 x 4 m rooms joined by a door 1 m long and 1.2 m wide (x 4..5, z 1.4..2.6); an island of 2 x 2 m far away. */
export function roomsMesh({ door = true, island = false } = {}) {
  const vertices = [];
  const triangles = [];
  const quad = (x0, z0, x1, z1) => {
    const b = vertices.length;
    vertices.push([x0, 0, z0], [x1, 0, z0], [x1, 0, z1], [x0, 0, z1]);
    triangles.push([b, b + 1, b + 2], [b, b + 2, b + 3]);
  };
  quad(0, 0, 4, 4);
  if (door) quad(4, 1.4, 5, 2.6);
  quad(5, 0, 9, 4);
  if (island) quad(20, 20, 22, 22);
  return { vertices, triangles };
}

/** Runs of a bitmap (row 0 first, column 0 first), alternating blocked and open, starting with blocked. */
export function runsOf(cols, rows, open) {
  const out = [];
  let cur = false;
  let n = 0;
  for (let j = 0; j < rows; j++) {
    for (let i = 0; i < cols; i++) {
      const v = Boolean(open(i, j));
      if (v === cur) n += 1;
      else {
        out.push(n);
        cur = v;
        n = 1;
      }
    }
  }
  out.push(n);
  return out.join(',');
}

const ROOM_POINTS = { spawns: [{ name: 'gate', pos: [1, 0, 2] }], goals: [{ name: 'desk', pos: [8, 0, 2], must: true }] };
export const navOf = (shape, points = ROOM_POINTS, radius = 0.4) => ({ agent: { radius, height: 1.8 }, units: 'm', ...shape, points });

export default async function unit({ dir, report, tmpRoot }) {
  const T = path.join(tmpRoot, `s380c-${process.pid}`);
  const write = (f, v) => {
    fs.mkdirSync(path.dirname(f), { recursive: true });
    fs.writeFileSync(f, typeof v === 'string' ? v : JSON.stringify(v, null, 2));
  };
  const env = (who) => {
    const e = { ...process.env, ...pinnedMachine(), STUDIO_HEAVY_SLOTS: '0', STUDIO_LOCK_OWNER: who, STUDIO_AGENT: who };
    for (const k of Object.keys(e)) if (/^GIT_/.test(k) || k === 'STUDIO_MAIN_ROOT') delete e[k];
    return e;
  };
  const world = (...a) => {
    const r = spawnSync(process.execPath, ['harness/world.mjs', ...a, '--json'], {
      cwd: dir,
      encoding: 'utf8',
      env: env('world-c'),
      timeout: 120000,
      windowsHide: true,
    });
    let j = null;
    try {
      j = JSON.parse(String(r.stdout).trim().split('\n').pop());
    } catch {
      j = null;
    }
    return { j: j || {}, status: r.status, text: `${r.stdout}\n${r.stderr}`.slice(-1500) };
  };
  const navFile = (name, nav) => {
    const f = path.join(T, `${name}.nav.json`);
    write(f, nav);
    return f;
  };
  const worldCfg = (v) => {
    const f = path.join(dir, 'studio', 'world.json');
    if (v) write(f, v);
    else fs.rmSync(f, { force: true });
  };
  const pixel = (file, [u, v]) => {
    try {
      const im = decodePng(fs.readFileSync(path.resolve(dir, file)));
      const i = (v * im.width + u) * 4;
      return [im.rgba[i], im.rgba[i + 1], im.rgba[i + 2]];
    } catch {
      return null;
    }
  };
  const near = (a, b, d = 0.05) => Math.abs(Number(a) - Number(b)) <= d;
  const kit = { dir, T, report, write, env, world, navFile, worldCfg, pixel, near, runsOfGrid: runsOf, roomsMesh, navOf };
  try {
    worldCfg(null);
    walkChecks(kit);
    await doneCheck(kit);
    await bridgeChecks(kit);
  } catch (e) {
    report('3.80 (c): the unit ran to its end', false, String(e?.stack || e).slice(0, 1500));
  } finally {
    try {
      fs.rmSync(T, { recursive: true, force: true });
    } catch {
      /* temp */
    }
  }
}

/** The mark of a kind on the map, and whether the map's pixel there has the mark's colour. */
function markOf(kit, j, kind) {
  const m = (j.marks || []).find((x) => x.kind === kind) || null;
  const px = m && j.map ? kit.pixel(j.map, m.px) : null;
  return { m, painted: Boolean(m && px && px.join(',') === (m.rgb || []).join(',')) };
}

function walkChecks(kit) {
  const { report, world, navFile, worldCfg, near, dir } = kit;
  // c1: the mesh.
  const mesh = navFile('rooms', navOf({ mesh: roomsMesh() }));
  const a = world('walk', '--nav', mesh, '--level', 'c1', '--no-task');
  const pair = (a.j.pairs || []).find((p) => p.spawn === 'gate' && p.goal === 'desk') || {};
  const gap = markOf(kit, a.j, 'gap');
  report(
    "3.80 (c1): a mesh of two rooms joined by a 1.2 m door: the must goal is reachable for radius 0.4, with the path's length and its narrowest gap",
    a.status === 0 && a.j.status === 'pass' && pair.reachable === true && near(pair.gap, 1.2, 0.01) && pair.length > 6 && pair.length < 10,
    a.text,
  );
  report(
    '3.80 (c1): the map (a PNG from above) marks the door as the narrowest gap',
    gap.painted && near(gap.m.at[0], 4, 0.01) && near(gap.m.at[1], 2, 0.01) && fs.existsSync(path.resolve(dir, a.j.map || 'none')),
    JSON.stringify(a.j.marks) + a.j.map,
  );
  const b = world('walk', '--nav', mesh, '--level', 'c1', '--radius', '0.7', '--no-task');
  const pinch = markOf(kit, b.j, 'pinch');
  report(
    '3.80 (c1): for radius 0.7 the must goal cannot be reached: FAIL, and the map marks the door that is too narrow',
    b.status === 1 &&
      b.j.status === 'fail' &&
      (b.j.failures || []).some((f) => /desk/.test(f) && /1\.2 m/.test(f)) &&
      pinch.painted &&
      near(pinch.m.at[0], 4, 0.01),
    b.text,
  );

  // c2: the same on a grid (cell 0.2 m: rooms 20 cells wide, the door 5 cells long and 6 wide).
  const open = (i, j) => i < 20 || i >= 25 || (j >= 7 && j < 13);
  const grid = navFile(
    'grid',
    navOf({ grid: { origin: [0, 0, 0], cell: 0.2, cols: 45, rows: 20, walkable: kit.runsOfGrid(45, 20, open) } }),
  );
  const g1 = world('walk', '--nav', grid, '--level', 'c2', '--no-task');
  const g2 = world('walk', '--nav', grid, '--level', 'c2', '--radius', '0.7', '--no-task');
  const gp = (g1.j.pairs || [])[0] || {};
  const gg = markOf(kit, g1.j, 'gap');
  report(
    '3.80 (c2): the same rooms on a grid: reachable for radius 0.4 with a 1.2 m gap marked in the door, not for 0.7',
    g1.status === 0 &&
      gp.reachable === true &&
      near(gp.gap, 1.2, 0.01) &&
      gg.painted &&
      gg.m.at[0] > 4 &&
      gg.m.at[0] < 5 &&
      g2.status === 1 &&
      g2.j.status === 'fail',
    g1.text + g2.text,
  );

  // c3: a prop takes the door: against --before, and against the last passing record of the level.
  const before = navFile('c3-before', navOf({ mesh: roomsMesh() }));
  const after = navFile('c3-after', navOf({ mesh: roomsMesh({ door: false }) }));
  const c3 = world('walk', '--nav', after, '--before', before, '--level', 'c3');
  const brk = markOf(kit, c3.j, 'break');
  const bundle = path.resolve(dir, c3.j.bundle || 'none');
  const board = fs.readFileSync(path.join(dir, 'studio', 'NEXT.md'), 'utf8');
  report(
    '3.80 (c3): a prop removes the door: the must goal is lost, FAIL, and the map marks where the old path broke',
    c3.status === 1 &&
      c3.j.status === 'fail' &&
      (c3.j.compare?.lost || []).includes('desk') &&
      brk.painted &&
      brk.m.at[0] > 4 &&
      brk.m.at[0] < 5,
    c3.text,
  );
  report(
    '3.80 (c3): the failure bundle holds the map, both nav files and the numbers, and a board task names it',
    ['map.png', 'nav.json', 'before.json', 'numbers.json'].every((f) => fs.existsSync(path.join(bundle, f))) &&
      Boolean(c3.j.task) &&
      board.includes(c3.j.task) &&
      /walkable c3/.test(board),
    `${c3.j.bundle} ${c3.j.task}\n${board.slice(-600)}`,
  );
  world('walk', '--nav', before, '--level', 'c3b', '--no-task');
  const c3b = world('walk', '--nav', after, '--level', 'c3b', '--no-task');
  report(
    "3.80 (c3): with no --before, the level's last passing record is the map from before",
    c3b.j.status === 'fail' && (c3b.j.compare?.lost || []).includes('desk') && markOf(kit, c3b.j, 'break').painted,
    c3b.text,
  );

  // c4: a wall makes the path about 2x longer through a 1.5 m gap (grid 12 x 12 m, cell 0.25 m).
  const pts = { spawns: [{ name: 'gate', pos: [1, 0, 4] }], goals: [{ name: 'desk', pos: [11, 0, 4], must: true }] };
  const g = (wall) =>
    navOf(
      {
        grid: {
          origin: [0, 0, 0],
          cell: 0.25,
          cols: 48,
          rows: 48,
          walkable: kit.runsOfGrid(48, 48, (i, j) => !(wall && i === 24 && j < 42)),
        },
      },
      pts,
    );
  const b4 = navFile('c4-before', g(false));
  const a4 = navFile('c4-after', g(true));
  worldCfg({ walk: { limits: { minGap: 2 } } });
  const w4 = world('walk', '--nav', a4, '--before', b4, '--level', 'c4', '--no-task');
  const warns = (w4.j.warnings || []).join('\n');
  report(
    '3.80 (c4): against --before, a path over 1.5x longer and a gap that shrank under the limit are warnings, not failures',
    w4.status === 0 && w4.j.status === 'warn' && /longer/.test(warns) && /gap/.test(warns) && !(w4.j.failures || []).length,
    w4.text,
  );
  worldCfg({ walk: { strict: true, limits: { minGap: 2 } } });
  const s4 = world('walk', '--nav', a4, '--before', b4, '--level', 'c4', '--no-task');
  report(
    '3.80 (c4): with "strict": true in studio/world.json the same warnings fail',
    s4.status === 1 && s4.j.status === 'fail' && (s4.j.failures || []).some((f) => /longer/.test(f)),
    s4.text,
  );
  worldCfg(null);

  // c5: a spawn (and a must goal) off the ground fail; a goal that is not a must only warns.
  const off = navFile(
    'c5',
    navOf(
      { mesh: roomsMesh() },
      {
        spawns: [
          { name: 'gate', pos: [1, 0, 2] },
          { name: 'roof', pos: [50, 0, 50] },
        ],
        goals: [
          { name: 'desk', pos: [8, 0, 2], must: true },
          { name: 'shelf', pos: [-30, 0, 2], must: false },
        ],
      },
    ),
  );
  const c5 = world('walk', '--nav', off, '--level', 'c5', '--no-task');
  report(
    '3.80 (c5): a spawn off walkable ground is a failure of its own; a goal that is not a must only warns',
    c5.status === 1 &&
      (c5.j.failures || []).some((f) => /roof/.test(f) && /not on walkable ground/.test(f)) &&
      !(c5.j.failures || []).some((f) => /shelf/.test(f)) &&
      (c5.j.warnings || []).some((f) => /shelf/.test(f)),
    c5.text,
  );

  // c6: islands.
  const isl = navFile('c6', navOf({ mesh: roomsMesh({ island: true }) }));
  const c6 = world('walk', '--nav', isl, '--level', 'c6', '--no-task');
  worldCfg({ walk: { limits: { islands: 0.05 } } });
  const c6b = world('walk', '--nav', isl, '--level', 'c6', '--no-task');
  worldCfg(null);
  report(
    '3.80 (c6): walkable area no spawn reaches is reported as islands, a share of the area (4 of 37.2 m2), and warns over the limit',
    near(c6.j.islands?.share, 4 / 37.2, 0.005) &&
      c6.j.status === 'pass' &&
      c6b.j.status === 'warn' &&
      (c6b.j.warnings || []).some((w) => /island/i.test(w)),
    c6.text + c6b.text,
  );
}

async function doneCheck(kit) {
  const { dir, report, write, worldCfg } = kit;
  write(path.join(dir, 'game', 'lvl', 'nav.json'), navOf({ mesh: roomsMesh({ door: false }) }));
  worldCfg({ levels: [{ name: 'yard', paths: ['game/lvl'], nav: 'game/lvl/nav.json' }] });
  let mod = null;
  let why = '';
  try {
    mod = await import(pathToFileURL(path.join(dir, 'harness', 'world-done.mjs')).href);
  } catch (e) {
    why = String(e.message);
  }
  const hit = mod?.walkForFiles(['game/lvl/props.json'], { root: dir });
  const miss = mod?.walkForFiles(['docs/x.md'], { root: dir });
  worldCfg(null);
  const none = mod?.walkForFiles(['game/lvl/props.json'], { root: dir });
  report(
    '3.80 (c9): at task done the walk runs for a level whose paths the task changed, fails its must goal, and does nothing otherwise or with no config',
    Boolean(hit) && hit.ok === false && /desk/.test(hit.message || '') && miss === null && none === null,
    why || JSON.stringify({ hit, miss, none }).slice(0, 900),
  );
  fs.rmSync(path.join(dir, 'game', 'lvl'), { recursive: true, force: true });
}
