# The world: can an agent still walk there, and under which light (`docs/WORLD.md`)

Two halves, one command (`npm run engine -- world`), one settings file (`studio/world.json`):

- **Walkable**: after any change to a level (props, fences, decoration), can an agent still walk from every spawn to
  every place it must reach? Code, no model.
- **Presets**: mood (light, fog, colour) and camera presets kept as data, checked, and applied by a playthrough so its
  screenshots are taken under known light.

The walk follows the shape of every craft pipeline in this harness: **maker** (the game exports its walk map) ->
**normaliser** (`harness/walkable-graph.mjs` welds the mesh's vertices and decodes the grid) -> **gate** (the check
below, code, no model) -> **second look** (a person, or the playthrough, looks at the map picture) -> **record**
(`.studio/world/walk/<level>/`).

With no `studio/world.json` the gate does nothing (`world walk --nav <file>` by hand still works).

## The nav file (the maker's part)

The game writes its walk map as JSON, in metres, +y up:

```json
{ "agent": { "radius": 0.4, "height": 1.8 }, "units": "m",
  "mesh": { "vertices": [[0,0,0], [4,0,0], [4,0,4], [0,0,4]], "triangles": [[0,1,2], [0,2,3]] },
  "points": { "spawns": [{ "name": "gate", "pos": [1, 0, 2] }],
              "goals": [{ "name": "desk", "pos": [3, 0, 2], "must": true }] } }
```

Or a grid in place of `mesh`: `"grid": { "origin": [x, y, z], "cell": 0.25, "cols": 48, "rows": 48, "walkable": "<runs>" }`.
Cells run row by row from the origin (row 0 at the smallest z, column 0 at the smallest x). `walkable` is run lengths,
comma separated, alternating blocked and open, starting with blocked: `"0,5,3,5"` is 5 open, 3 blocked, 5 open.
A goal is a `must` unless it says `"must": false`. `level` (optional) names the level.

Two ways to get it: a file the game writes (`studio/world.json` `nav.file`, or a level's `nav`), or the bridge command
`nav { file }` (docs/PLAYTHROUGH.md "The wire"): only the harness sends it, never a player; the answer names the file.

What the game side adds (the Unity template has it): `StudioNavExport.cs` (the baked NavMesh through
`NavMesh.CalculateTriangulation`, the first agent type's radius and height), the markers `StudioSpawn` and
`StudioGoal` (with its `must` box) on empty game objects, and the bridge's `nav` and `preset` (`StudioBridge.World.cs`).

## The check (the gate)

- **Mesh**: triangles that share an edge are joined when that edge is at least 2 x radius long (an edge lying along
  another, a T-joint between tiles, joins over the length they share). Path lengths go through the triangles' centres,
  so a mesh path reads a little long; the comparison with the map from before uses the same measure. Export the
  engine's NavMesh (large polygons): a finely cut mesh has short edges inside open floor.
- **Grid**: an agent's centre may stand on a cell whose clearance (to the nearest blocked cell or the map's edge) is at
  least the radius; cells join by 4 neighbours, 8 when both side cells are open too. A gap is 2 x clearance + one
  cell, so it is right to within a cell.
- A point snaps to the nearest walkable triangle or cell within 2 x radius, else it is "not on walkable ground".
- For every spawn and goal: reachable or not, the path's length, its narrowest gap. Walkable area no spawn reaches:
  islands, as a share of the area.
- Against the map from before (`--before <file>`, else the level's last passing record): goals lost, a path more than
  `longer` times longer, a narrowest gap that shrank under `minGap`, a share of the reached area lost.

**FAIL** (always): a `must` goal no spawn can reach; a spawn or a must goal off walkable ground.
**Reach gate** (at task done, harness/walkable-gate.mjs): every walkable node of the graph (triangle or cell an agent
of the radius can stand on) must be reachable from a spawn. A cut-off region fails with its node ids (the first 20)
and the share reached; an empty graph or no spawn on the graph fails too. The islands share above only warns, and
not at all under its limit, so this gate is what catches a region cut off. `studio/game.json` `world.walkableGate:
false` turns it off.
**WARNING** (until `"strict": true`): a goal that is not a must and cannot be reached or is off the ground, islands over
the limit, and everything from the comparison.

## The record

`.studio/world/walk/<level>/<time>/`: `map.png` (from above, +x right, +z up: reached ground green, islands brown,
paths yellow, spawns blue, goals white, a lost must goal red; marks: the narrowest gap magenta, the gap that stops a
goal orange, where the old path is cut now red, a point off the ground cyan), `nav.json`, `before.json` and
`numbers.json`. The last ten are kept per level. A run that does not fail becomes `last-pass.json`. A failure files one
board task for the level's lane (`paths`, `lane`) with that folder as its bundle; an open one for the level is reused.

## When it runs

- `npm run engine -- world walk --nav <file> [--level <name>] [--before <file>] [--radius <m>] [--no-task]` by hand; with no
  `--nav`, every level of `studio/world.json` that names a nav file.
- At a playthrough's start when the bridge's caps has `nav` (and `studio/world.json` exists): what fails becomes a
  playthrough finding (check `walkable`), filed at the run's end.
- At task done for a task whose changed files fall under a level's `paths` (or are its nav file), when the level names
  a nav file: a failure refuses task done, warnings are printed.

## Presets

`studio/world/moods/<name>.json` (moods), `studio/world/cameras/<name>.json` (cameras); `presets.dir` in
`studio/world.json` moves the folder. Starters: moods `noon`, `dusk`, `overcast`; cameras `orbit`, `top`, `follow`.

- Mood: `{ sun: { color, intensity 0..20, pitch -90..90, yaw -360..360 }, ambient: { color, intensity 0..8 },
  fog: { color, density 0..1 | start, end 0..100000 (end beyond start) }, exposure -10..10,
  post: { bloom 0..10, contrast -100..100, saturation -100..100, vignette 0..1 }, palette: ["#rrggbb", ...] (1 to 16) }`.
- Camera: `{ kind: orbit|top|follow|fixed, fov 10..120, distance: { min, max, start } 0..10000,
  pitch: { min, max, start } -90..90, height -1000..10000, damping 0..10, bounds?: { min: [x,y,z], max: [x,y,z] } }`.
- `npm run engine -- world presets check | list | show <name>`. **FAIL**: a value out of its range, a colour that is not
  `#rrggbb`, a camera with no kind or fov, a level naming a preset that does not exist. **WARNING**: a preset no level
  names, a mood palette whose distance from the game's approved style palette (`studio/art/style.json`) is over
  `target.paletteMax` (the palette distance of harness/asset-look.mjs).
- `npm run playthrough -- do <id> preset --mood dusk --camera top`: the harness sends the presets' data; the game
  applies what the scene has (the Unity template: the main directional light, RenderSettings ambient and fog, the main
  camera's field of view, and its transform for `top` and `fixed`) and lists what it could not apply.

## `studio/world.json`

```json
{ "nav": { "file": "game/<name>/nav.json" },
  "walk": { "strict": false, "limits": { "longer": 1.5, "minGap": 1.0, "areaLost": 0.1, "islands": 0.2 } },
  "presets": { "dir": "studio/world", "paletteMax": 60 },
  "levels": [{ "name": "yard", "paths": ["game/<name>/levels/yard"], "mood": "noon", "camera": "orbit",
               "nav": "game/<name>/levels/yard/nav.json", "lane": "game/<name>/levels/yard" }] }
```

`minGap` defaults to 2.5 x radius.
