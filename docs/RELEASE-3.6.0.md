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

93 settings that nothing set are gone: not a studio's settings file, not a test, not a workflow. Each default stays as it
was; only the way to change it went. The count of setting names falls from 796 to 703. If your studio sets one of these
anywhere (a machine-wide variable, a script), say so before you upgrade: the value will no longer be read.

Three of them were switches, not numbers: `PRODUCER_WAKE` set to `always` (the Producer's wake throttle is always on
now), `NODE` (the login item uses the node on PATH) and `CODEX_ADD_DIR`. `--deep` and `--full` still work as flags.

The names, each written without its `STUDIO_` start, and the default that stays:

`5XX_RUNOUT` (3), `AGENT_ROLE` (producer (event's agent when none given)), `ATOMIC_RETRIES` (8), `BRIEF_DEFAULT_MIN` (30),
`BUILDER_PROFILES` ((none; STUDIO_SHARED_PROFILES stays)), `CHARTER` (studio/bible/CHARTER.md),
`CODEX_ADD_DIR` (off (Codex gets no --add-dir)), `CONSTRAINTS_HALFLIFE_DAYS` (14), `CPU_OVERCOMMIT` (1.5), `CREW_SHORT_SEC` (180),
`CREW_WINDOW_MIN` (60), `DEP_HISTORY_MB` (200), `DIRECTOR_COOLDOWN_MIN` (60), `DIVERGENCE_TIMEOUT_MS` (600000),
`DONE_REUSE_MAX_H` (24 (judgeVerifyReuse's own default)), `DRIFT_NOHEARTBEAT_MIN` (5), `DRIFT_SAME_DIFF` (2), `DRIFT_SAME_FAIL` (3),
`DRIFT_SCOPE_ALLOW` ((none; no extra allowed paths)), `ENGINE_CHECK_STALE_MIN` (120), `ENGINE_CHECK_WAIT_MIN` (20),
`ENGINE_QUIET_CPU_PCT` (75), `ENGINE_TRAIN_COOLDOWN_MIN` (3), `FIDELITY_TIMEOUT_MS` (60000), `FLAKE_MAX_FILES` (5),
`FLAKE_WINDOW_DAYS` (7), `GATE_SLOT_STALE_MIN` (120), `GODOT_CAPTURE_DRIVER` (opengl3), `GODOT_CAPTURE_SIZE` (1280x720),
`GODOT_TIMEOUT_MS` (300000), `HANDOFF_FULL` (off (--full still works)), `HEAVY_REMIND_MS` (300000), `HEAVY_STALE_MIN` (240),
`HEAVY_STOP_GRACE_MS` (3000), `HOLDOUT_TIMEOUT_MS` (300000), `JANITOR_EVERY_MIN` (30), `JANITOR_LOGS_MB` (200), `JANITOR_ORPHAN_H` (2),
`JANITOR_TMP_H` (24), `LANDING_CLIP_TIMEOUT_MIN` (10), `LANDING_GAP_H` (12), `LAND_LOCK_STALE_MS` (120000),
`LAND_LOCK_WAIT_MS` (180000), `LAND_SYNC_TRIES` (20), `LAND_TRIES` (6), `LANES_STAMP_MS` (4000), `LANE_APPROVAL_SCAN` (200),
`MACHINE_PROBE_TIMEOUT_MS` (15000), `NODE` (the node found on PATH, else process.execPath), `ORPHAN_GATE_SCAN_MIN` (10),
`PHASE_DAYS` (14), `PREFLIGHT_MIN_GIT` (2.34), `PREPARE_MIN_WORDS` (500), `PROC_IDENTITY_TIMEOUT_MS` (8000),
`PROC_START_TOLERANCE_SEC` (3), `PRODUCER_MIN_MIN` (15), `PRODUCER_WAKE` (unset (the "=always" bypass is gone)), `RAM_NOTE_MIN` (15),
`REFERENCE_MAX_MB` (300), `REFILL_AHEAD` (1), `REFRESH_NEW_RED_ROLES` (builder), `REFRESH_NEW_RED_SHARE` (0.5),
`RELEASE_BACKUP_DIR` (../backups (--backup-dir still works)), `RESCUE_LEVELS` (2), `RIG_PROBE_MS` (3000), `SKIP_LOG_MIN` (10),
`SLOW_MAX_TASKS` (10), `SLOW_TIMEOUT_MS` (3600000), `SPEND_GUARD_AT` (0.95), `SPEND_GUARD_HOURS` (24), `STALE_DEP_HOURS` (12),
`STATE_LOCK_LIVE_MAX_MS` (600000), `STATE_LOCK_WAIT_MS` (15000), `STOP_COOLDOWN_MIN` (15), `SUPERVISOR_STEP_SEC` (300),
`SUPERVISOR_STUCK_MIN` (15), `TELEMETRY_HOUR_MIN` (60), `TEST_LIST_TIMEOUT_MS` (120000), `THREADS_LOCK_MS` (5000),
`THREADS_SWEEP_N` (5000), `TRAIN_DEAD_MIN` (30), `TRAIN_LAND_OVER_NONCODE_MAX` (200), `TRAIN_SLOT_PRIORITY_MIN` (15),
`TRAIN_STALE_MIN` (360), `TRAIN_TRIES` (3), `UNITY_TRAIN_STALE_MIN` (1440), `UPGRADE_LOCK_WAIT_MS` (120000),
`VERIFY_DEEP` (off (--deep still works)), `VERIFY_MAX_MIN` (360), `VERIFY_TAIL_LINES` (120), `VISUAL_BLANK_STD` (0.02),
`VISUAL_CAPTURE_TIMEOUT_MS` (300000), `VISUAL_MIN_OPAQUE` (0.5).

## What a real run has not shown yet

These rows are in docs/REAL-RUNS.md:

- `harness/playthrough-wire.mjs`: the mailbox against a real game's bridge.
- `harness/playthrough-judge.mjs`: a judge model looking at a run.
- `engine/_unity/Assets/Game/StudioBridge.cs`: the bridge in a built player, and the save-file start.
- `engine/_unity/Assets/Game/StudioBridge.Screen.cs`: `shot` and `burst` with a display.
- `tools/blender/sanitize_glb.py`: a Blender program run, `.fbx` and `.obj` files, and previews with a GPU.
- `harness/asset-factory.mjs`: `asset make` on Windows.
- `harness/asset-target-providers.mjs`: a real image model on Vertex.
