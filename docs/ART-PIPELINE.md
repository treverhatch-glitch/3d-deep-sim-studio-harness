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
- `lookdev.vfx`: particle ceilings over the preset's (`maxParticles`, `maxEmitters`, `maxTotalParticles`, `maxOverdraw`).
  `lookdev.approvedOverrides`: `[{ "file", "why", "bloomIntensity", "bloomThreshold", "exposure" }]`, a profile with
  values of its own.

## Rules
- Do not pull unapproved external assets into the game.
- Simulation code must not import rendering or asset libraries (see sim isolation rules).
