# Release 3.6.0: eyes and assets

A playtester agent can now play the real build, and the harness records and checks every step. The art department can make a 3D asset
to a spec, keep it in a vault, and judge its look against a target. It has run on the harness's own tests; the real runs are listed in
docs/REAL-RUNS.md.

## Before you upgrade

1. Nothing in 3.6.0 changes trains or sessions. The new commands are `playthrough`, `vault` and the new `asset` verbs.
2. The playthrough lane does nothing until `studio/playthrough.json` names a `launch` command and a `project`, a play copy of the game.
   Never use the engine train's gate folder: `start` refuses it and says so.
3. A game that already has its own bridge must answer the commands in `harness/playthrough-wire.json` that it lists in `caps`:
   pixels from the top-left corner, a `ui` list with `rect` and `image`, `dump`, `burst` at tick steps, and `save` answering the file.
   The harness never sends a command that is not in `caps`. The game must lock blue mode: a blue run must get no `state` and no `act`.
4. The vault lives outside the repo, in the folder `studio/vault.json` names. A new game starts with the same folder and so finds the same assets.
5. `npm run asset -- make <name>` refuses without a spec. Make one first: `npm run asset -- spec <name> --size WxHxL`.
6. Blender is needed for `asset make`. The program is the `blender` setting in `studio/asset-review.json`.
7. The image provider is the stand-in until `studio/vault.json` `target.model` names a model. Paid pictures count against Vertex spend and
   against `target.maxPerDay` (24 a day). A stand-in picture costs nothing and is never the target.
8. The judges (the playthrough's and the asset look's) are off until a model is named. Neither approves anything.

## The playthrough lane

- `npm run playthrough`: a playtester plays the real build from a new game through a mailbox bridge (one JSON file per request).
- The harness records each step with a time stamp and a hash chain. `show <id>` says where the chain breaks.
- Checks with no model run after every step: pictures, UI, physics, flow, state, stalls, popups, and a paid action with no effect.
- Findings become bundles and board tasks: `fix` for a builder, `investigate` for a red playtester.
- It can replay a run, do a control run, check save/load parity, sweep three aspect ratios, judge (off) and print a scorecard.
- Blue players play from the screen and cannot read the game's source or state. Red players have rules access.
- Read docs/PLAYTHROUGH.md, `.claude/skills/playthrough/SKILL.md` and `studio/roles/playtester.md`.

## The Unity template's bridge

- Flags: `-studioBridge <folder>`, `-studioBridgeMode blue|red`, `-studioBridgeStart`, `-studioBridgeSave`.
- It compiled and its PlayMode tests passed in the online Unity job, in batch mode.
- `shot` and `burst` need a run with a display. In batch mode they answer `ok:false`.
- A text check, `scripts/unity-bridge-check.mjs`, reads the same wire list.

## The asset factory and the vault

- `npm run asset -- spec|make|look`: the spec owns the geometry. `make` runs the normaliser in Blender, the gate and the picture checks.
- The gate's kill switches are in code (`harness/asset-shape.mjs`). A failure prints a fix line and writes a bundle with the numbers.
- `npm run vault -- add|find|use|list|verify`: approved assets kept outside the game. `make` searches the vault first.
- Read docs/ART-DEPARTMENT.md, "The factory" and "The vault".

## The visual target

- `npm run asset -- target <name>` makes reference pictures from the spec and the approved style. The stand-in and the vertex
  providers are the two.
- A paid set is approved once, as a concept design. Only then is it the target in the compare sheet.
- The second look: the numbers are always on (palette and silhouette); the judge is off until configured and never approves.
- Each paid picture is one spend line. `maxPerDay` limits them.
- Read docs/ART-DEPARTMENT.md, "The visual target".

## Settings taken out

(the list is added by the maintainer)

## What a real run has not shown yet

These rows are in docs/REAL-RUNS.md:

- `harness/playthrough-wire.mjs`: the mailbox against a real game's bridge.
- `harness/playthrough-judge.mjs`: a judge model looking at a run.
- `engine/_unity/Assets/Game/StudioBridge.cs`: the bridge in a built player, and the save-file start.
- `engine/_unity/Assets/Game/StudioBridge.Screen.cs`: `shot` and `burst` with a display.
- `tools/blender/sanitize_glb.py`: a Blender program run, `.fbx` and `.obj` files, and previews with a GPU.
- `harness/asset-factory.mjs`: `asset make` on Windows.
- `harness/asset-target-providers.mjs`: a real image model on Vertex.
