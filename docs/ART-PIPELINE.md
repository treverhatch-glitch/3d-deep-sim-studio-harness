# Art Pipeline

Lightweight guide. Full art production lives in the game repo, not the harness.

## Flow
1. Reference Scout finds images/videos/open assets and adds them to `studio/references/APPROVALS.md` as `needs-approval`.
2. Human or Producer marks items `approved` or `rejected`.
3. Approved references can be turned into assets via:
   - `tools/blender/generate_glb.py` (procedural primitives)
   - blender-orchestrator MCP for agents that need to see and act in Blender
   - Manual or external tools, then drop the result in the game’s asset folder

## Where assets go
- Harness stays clean. Put final `.glb`, textures, and source `.blend` files in the **game repository** (or a private fork), not in this template.
- Keep a short note in the game repo pointing back to the approved reference.

## Settings in `studio/game.json`

The file is protected, so an entry here is the owner's signed choice.

- `assets.sprites`: `{ "filter": "point" | "bilinear", "folders": [...] }`, which textures a Unity project imports as
  sprites. Default filter `point`; unset folders mean every texture in a 2D game, the usual sprite folders in a 2.5D one
  and none in a 3D one.
- `assets.qualityPreset`: `best-graphics`, `high`, `standard`, `mobile-light` or `pixel-crisp`. Unset is `standard`
  (`pixel-crisp` in a 2D game with point sprites).
- `assets.budgets.<class>`: figures over the preset's for one asset class. `assets.assetBudgets.<path>`: one file over its
  class. The budget fields are in `harness/config-schemas/quality.mjs`. Until the game sets one of these three, a class
  budget only warns.
- `assets.spritePpu` (100): sprite pixels per world unit. `assets.hardwareAdvisory: false`: no hint when the budgets are
  more than this machine shows well.
- `sprites`: how frames become one sheet. `extrudePx` (2): how far each frame's edge is drawn outward; `paddingPx` (2):
  clear pixels between frames; `powerOfTwo` (false): sides that are powers of two instead of multiples of 4.
- `lookdev.vfx`: particle ceilings over the preset's (`maxParticles`, `maxEmitters`, `maxTotalParticles`, `maxOverdraw`).
  `lookdev.approvedOverrides`: `[{ "file", "why", "bloomIntensity", "bloomThreshold", "exposure" }]`, a profile with
  values of its own.

## Sprite sheets from frames (2D and 2.5D)

`npm run asset -- stamp assets/<folder> --id <id> --lane <lane> --class <class>` on a folder of PNG frames (RGBA, 8 bits, one
animation or one tile set) makes `<id>.png` and `<id>.sprites.json` in `Assets/Art/<Domain>/<id>/` and stamps both. No model
and no editor runs.

- Every frame is cut to one box round one anchor, so size and pivot are the same in all of them and the feet do not slide.
  The anchor is the bottom centre of the canvas. Name another in the folder's `sprites.json`: `{ "anchor": [24, 60] }`, in
  pixels from the top left. For frames whose foot drifts or whose canvases differ, give each its own:
  `{ "anchors": { "walk_1.png": [24, 60], "walk_2.png": [26, 60] } }`.
- Tiles: `{ "kind": "tiles" }`. They are not cut, and their pivot is the centre.
- Each frame's edge is repeated outward, so smooth sampling shows no seam; with 2 px that also holds on the first mip level.
- The manifest has for each frame `rect`, `pivot` (pixels) and `trim` from the top left, `pivotUnit` (0 to 1, from the bottom
  left), and the source size. It holds the hashes of the frames, and so does the stamp.
- Refused, with the file and the reason: a frame that is not an RGBA PNG with 8 bits, mixed bit depths, a scale other than
  `assets.spritePpu` (`"pixelsPerUnit"` in `sprites.json` or a frame's `.asset.json`), a frame or sheet over the class's
  `maxSpriteSheetPx`, frames that cannot share an anchor, frames whose ledger rows are missing or name different licences.
- When a frame, `sprites.json` or `assets.spritePpu` changes, task done and the `assets` gate refuse the old sheet until the
  folder is stamped again.

Not made: normal maps, animation clips, rule tiles, and the engine's sprite rects in the sheet's `.meta`. Slice the sheet from
the manifest.

## Rules
- Do not pull unapproved external assets into the game.
- Simulation code must not import rendering or asset libraries (see sim isolation rules).
