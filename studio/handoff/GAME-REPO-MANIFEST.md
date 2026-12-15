# Game-repository manifest (R1 to R16)

The game repository is read-only for this work, so nothing here was changed in it. Each entry is queued in
`studio/handoff/queued-tasks.json` (`repo: "G"`); `node studio/handoff/apply-queued-tasks.mjs --apply` files them after the
merge. "Now" is a read-only `git grep` count on unity/main 1c6e888c (read 2026-12-15; it was 6cc2c63e at Gate 0 on 12-13); a count says where to look, not that the item is done.
No patch file is given for R1 to R16: each needs the editor to be run to be checked, which this work may not do.
The one ready patch is `land-contract-echo.patch` (see README.md).

## R1: RAM and time line per test group

- Task: T-1789
- Now: `T-1789` or a `[ram]` line found in 1 file(s) under tools/ and Assets/
- The change: the test runner prints one line per group: group name, seconds, RSS GB after it
- Acceptance, before and after: the harness reads it into `.studio/engine/<engine>-ram-trace.json` (rows `{ group, rssGb }`); `test-recycle.mjs recycleDefaults` then derives K and the cap from it instead of the machine headroom
- Depends on: none
- By itself: event: a land run ends; the gate records the trace, the next train uses it (no prompt)

## R2: migrate the glb texture extraction to every art folder

- Task: T-1794
- Now: extraction tooling mentioned in 8 file(s) under tools/assets and Assets/Editor
- The change: run the pilot's extraction on each remaining art folder; commit the extracted textures and the slimmed glb files
- Acceptance, before and after: Play stage peak RAM before and after per folder (the brief estimates -6 to -10 GB)
- Depends on: none
- By itself: event: asset imported; the import step extracts (asset law, harness side: dev-practices asset-import-settings)

## R3: DEV proxy mode HATCHFIELD_ART=dev

- Task: (new)
- Now: `HATCHFIELD_ART` found in 1 file(s)
- The change: real meshes with textures stripped when the variable is `dev`; the land script sets it for every stage but the FullVisual one
- Acceptance, before and after: Play peak RAM before and after (estimate -6 to -10 GB more)
- Depends on: R5
- By itself: event: land run start; the harness already tells the stage which half is headless (STUDIO_UNITY_GRAPHICS_SPLIT)

## R4: cut out the JS rules engine (Jint and the pack) after the C# finish

- Task: T-1886
- Now: `Jint` found in 133 file(s) under Assets/ and Packages/
- The change: remove the Jint package, the pack loader and their tests once T-1878 to T-1885 have landed
- Acceptance, before and after: editor start seconds and Play RAM before and after
- Depends on: T-1878..T-1885
- By itself: none (a one-time removal)

## R5: FullVisual tag, then test-quality graphics

- Task: T-1793 then T-1791
- Now: `[Category("FullVisual")]` in 4 file(s), `[Category("Graphics")]` in 51 file(s); test-quality settings mentioned in 4 file(s)
- The change: tag the about 41 pixel tests plus look, tour and playthrough `FullVisual`; add a test-quality render settings asset (no ray tracing, small shadow atlases, half-size textures) used by every other Play test
- Acceptance, before and after: Play minutes and peak RAM before and after (estimate -3 to -6 GB and -24 min)
- Depends on: none
- By itself: the harness side is in this branch: the split keys on FullVisual and Graphics (harness/unity.mjs GRAPHICS_CATEGORIES), and the hint names both

## R6: move the 7 rules-only test groups from the engine to .NET

- Task: (new)
- Now: not searched (needs the list of groups from the test record)
- The change: move the groups to the .NET rules tests
- Acceptance, before and after: minutes of the Play stage before and after
- Depends on: none
- By itself: none

## R7: old-vs-new parity tests run nightly after the C# cutover

- Task: T-1886
- Now: follows R4
- The change: move the parity and seam tests to the nightly full run
- Acceptance, before and after: train minutes before and after
- Depends on: R4
- By itself: event: the daily full run (the harness runs it on the target alone)

## R8: texture streaming on after the textures are extracted

- Task: (new)
- Now: `streamingMipmaps: 1` or active in 402 file(s)
- The change: turn mipmap streaming on in the quality settings and on the extracted textures
- Acceptance, before and after: VRAM and texture MB per landing (the harness records deltas once X4 (d) is fed)
- Depends on: R2
- By itself: none

## R9: LOD bias back to 1.0 and LOD1 models for GSE and vehicles, LOD2/3 for people

- Task: (new)
- Now: `lodBias: 2` in 1 ProjectSettings file(s)
- The change: set the LOD bias to 1.0; add the LOD models
- Acceptance, before and after: triangles and frame ms in the tour before and after
- Depends on: none
- By itself: none

## R10: wire the crowd LOD

- Task: T-1296 follow-up
- Now: crowd LOD code in 9 file(s)
- The change: connect the crowd LOD to the crowd spawner
- Acceptance, before and after: frame ms with a full terminal
- Depends on: R9
- By itself: none

## R11: GPU Resident Drawer and GPU occlusion culling

- Task: (new)
- Now: mentioned in 4 file(s)
- The change: turn both on in the render pipeline asset; check instancing on the shared materials
- Acceptance, before and after: renderer count and frame ms
- Depends on: none
- By itself: none

## R12: cull landside cars, stop far shadows

- Task: (new)
- Now: not searched
- The change: per-layer cull distances for landside traffic; shadow distance per layer
- Acceptance, before and after: frame ms landside
- Depends on: R14
- By itself: none

## R13: lighter shadow budget: area atlas 8192 to 1024, sun shadows 2.5 km to about 1.5 km

- Task: (new)
- Now: `8192` in 1 settings file(s)
- The change: set the area light atlas to 1024 and the sun shadow distance to about 1.5 km
- Acceptance, before and after: VRAM (0.3 to 0.5 GB) and 1 to 2 ms
- Depends on: none
- By itself: none

## R14: frame cap and per-layer cull distances

- Task: (new)
- Now: `targetFrameRate` set in 0 file(s)
- The change: set a frame cap and the per-layer cull distances
- Acceptance, before and after: GPU load idle and in the tour
- Depends on: none
- By itself: none

## R15: vegetation impostors in to about 3.5 km; buildings culled by cell

- Task: amends T-1349/T-1350
- Now: impostor code in 0 file(s)
- The change: impostor distance and cell culling
- Acceptance, before and after: triangles at the far camera
- Depends on: none
- By itself: none

## R16: procedural grime instead of baked 4K condition atlases

- Task: (new)
- Now: grime code or assets in 13 file(s)
- The change: a grime shader layer replaces the baked condition atlases
- Acceptance, before and after: texture MB per hero set (estimate -90%)
- Depends on: none
- By itself: none
