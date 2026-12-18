# Handoff of the 2026-12 overhaul (branch fable/overhaul-1215)

Everything here is for after the merge. Nothing in this folder was applied to a live board or to the game repository.

## What to run, in order

1. `node studio/handoff/apply-queued-tasks.mjs` (a dry run: one line per entry), then with `--apply`. It files the 26 entries of
   `queued-tasks.json` through `task add`, each once (a second run files nothing). The entry's key is kept in the task's title
   as `[queued:<key>]`; `task add` has no body field, so the body text of an entry stays in `queued-tasks.json`.
2. In the game repository: `git apply studio/handoff/land-contract-echo.patch` (made on a scratch copy of
   `tools/land/land-unity.ps1` as on unity/main 1c6e888c; `git apply --check` passes there). It adds one line to every run:
   `[land-contract] honours v1: <the 18 hints the script reads today>`. From then on `npm run features -- doctor` names every
   hint the script ignores, and a feature that needs the script's part turns on when the script's echo names its hint.
3. The owner applies `game-json-proposals.json` to `studio/game.json` (a protected file). The first entry matters most: the file
   says `revert: "propose"` and `postPlay: "none"` explicitly, so the new defaults do not reach this studio until it is changed.

## Files

| File | What it is |
| --- | --- |
| `queued-tasks.json`, `apply-queued-tasks.mjs` | the tasks to file after the merge, and the replay script |
| `GAME-REPO-MANIFEST.md` | R1 to R16, each with its state on unity/main, the change, the measure and its dependencies |
| `land-contract-echo.patch` | the one ready patch for the game repository |
| `game-json-proposals.json` | the settings of this studio that the branch needs changed |
| `T-1697-game-time-waits.md` | every real-time clock read in the game's tests (559 lines in 126 files) and the replacement patterns |
| `STATUS.md` | what shipped, what did not, and why |
| `fable-run-checkpoint.md` | the run's log, one short block per commit |
| `WAVE2.md` | Wave 2: what shipped, what is built but not acting yet, and every new `studio/game.json` key with its default |
| `asset-sanitizer/` | reference sanitizer rules and the texture import postprocessor for the game repository |
| `pipeline/` | reference scripts that suspend and resume a process tree on Windows (slot 2) |
| `replay/` | recorded trains, queues and stacks from the studio PC that the replay checks run on |
| `QUICK-WINS-V2.md` | the 17 Dec packet: each item with what acts now, its switch, its signal, effort and first-train risk |
| `H-1218F-SLOW-PART.md` | the 18 Dec slow part: what the logs say, what the program now does with a rules part that runs out of time, what is not measured yet |
| `proposals/` | settings the owner approved, as proposals: compile reuse version file, second gate, media job, dispatcher |
| `check-scoping/` | (a-lite): the reads lists for the whole-tree rules parts (generator), and the Slice owner part that waits for a game-side step |
| `local-edits/` | the PC's uncommitted local edits this update keeps, and the patch that moves one of them upstream |
| `post-land/` | what the game's land script must change for build-on-red, and what sharding the Play rest takes |

## Handed to Patch (game repository, not done here)

- The land script reads none of: `STUDIO_EDITOR_SERVICE`, `STUDIO_DEV_SPEED`, `STUDIO_LAND_KNOWN_RED`, `STUDIO_LAND_VERIFIED`,
  nor the run hints `run.recycle`, `run.playParallel`, `run.lockstep`, `run.lanes` (keys of the `STUDIO_ENGINE_TUNE` JSON). Each
  is a queued task (`land-warm-editor`, `land-dev-speed`, `land-known-red`, `land-recycle`, `land-play-parallel`). They are
  described, not patched: each changes how the editor is started or what a run's verdict is, and could not be run here.
- A Play stage that passes its own test filter prints `[quarantine] not honoured` (queued task `land-quarantine-focus`).
- Per-test keys for the hashed cartridge (`cartridge-keys`), the per-group RAM line (R1), FullVisual and the test-quality
  graphics (R5), and the migration of the real-time waits (T-1697).
- `-testCategory "!FullVisual;!Graphics"`: the harness's own engine gate passes both exclusions once both tags are in a project.
  The Test Framework's documentation says `!` excludes a category but does not say how two exclusions combine; check it on
  one run before the second tag lands (a project tagged only `Graphics` keeps today's arguments).
- `scripts/land-hang-watch.mjs` (local, uncommitted on the PC) is superseded by the train's own watch once
  `play.watch.progress` is set; it can be deleted then.

## Owner-side prerequisites (not done here, not waited for)

- The merge itself, and pushing to `main` (never done by this work).
- Signing or applying the `studio/game.json` proposals.
- Enabling the Vertex pool for builders (the engine-lane fix makes it usable; turning it on stays the owner's choice).
- The tag `fable-bench-1215` exists in the bundle and in the cloud clone only: pushing a tag to GitHub was refused from this
  session (HTTP 403), and it was not worked around. Push it from the PC after fetching the bundle: `git push origin fable-bench-1215`.
