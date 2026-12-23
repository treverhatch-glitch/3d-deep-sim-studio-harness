---
name: unity-urp-2d-25d-3d
description: Use for rendering work in a Unity URP project (2D, 2.5D or 3D): renderer assets, cameras, lights, sorting layers, materials, color space.
---
### When
- You change anything that decides how the game is drawn.

### Steps
1. Find the game's dimension (`2d`, `2.5d` or `3d`) in its brief or Game Bible. Do not switch it: ask a person.
2. One render pipeline per project (URP here), Linear color, package versions that ship with the pinned editor.
3. `2d` and `2.5d` use the 2D renderer data with `com.unity.2d.sprite` and `com.unity.2d.tilemap`, and the sorting
   layers Background, Terrain, Props, Entities, VFX, UI. `3d` uses the Universal (forward) renderer.
4. The boot scene is at build index 0; `StudioTestWorld` and `GoldenLookDev` are test scenes, never the boot scene.
5. The rules above are read as text by `harness/engines/unity/craft.mjs`; run `npm run engine -- gate`, then
   `npm run engine -- capture` and look at the frames.

### Done means
- `npm run engine -- gate` passes and the capture shows what the task asked for.

### Never
- Mix URP and HDRP, raise a visual budget to pass, or add an outside asset without its licence (ask a person).
