# Post-land check: what the game's land script should change (N4a, N2)

The harness side is ready. These changes are in the game repository's land script, which this branch cannot see.

## 1. Build after a red play stage (saves one Unity start per red check)

On 12-17 (check 064522) the land script stopped at the red graphics play-rest stage, so there was no Win64
build and no tour. With `STUDIO_LAND_ONLY=post-land`:

- Read `STUDIO_ENGINE_TUNE` (JSON). When the harness asks for it, `run.buildOnRed` is `true`. Today the harness
  does not set it on the play run (see "Today" below). When you see it, or always in post-land mode, run the build
  stage even when a play stage is red.
- Say the build's own result apart from the verdict, in either form:
  - a line `[post-land] build green` or `[post-land] build red`, or
  - `postLand.build: "pass" | "red"` in `.studio/gates/<engine>-land-stages.json`.
- The verdict stays as it is: `[post-land] red` (or `postLand.status: "red"`) when any test is red. The build
  never turns a red check green.

## 2. Today (no game change yet)

When a red post-land run says nothing about its build, the harness runs the build itself in one more land run of
the same tip, with `STUDIO_PLAY_MODE=skip` (the mode the script already supports when only `build` is deferred).
That run's `[post-land] green|red` is read as the build's result only. It is never a test verdict. Then, if the build
passed, the harness starts the `afterLand` steps (the tour) over every path the unverified stack landed. The cost is
one more Unity start (about 20 min on the gate PC), before the bisect starts. When the script does step 1, this extra
run stops on its own.

Kill switch: `engines.<x>.twoPhase.buildOnRed: false` (no build, no tour after a red check).

## 3. Stage times (N2)

The check's end event (`task.train.<engine>.post_land`, `meta.kind: "check-end"`) sums the seconds of each stage the
land gate reports (`stages` in the land-stages file, or `[land-stage] <name> <status> <seconds>` lines). Name the
play stages apart, e.g. `play-headless` and `play-graphics`, so the two parts show separately.

## 4. Sharding play-rest (N2 fix 3, not built)

Splitting play-rest over several headless Unity processes needs the following:

- A test-list split the script can take. `STUDIO_LAND_PART` already exists for the full run.
- One project copy per process. Unity locks its `Library`. The second gate worktree (N10) is one such copy.
- RAM admission per process: about 10 GB each, checked by the heavy/headroom gate before each one starts.
- A merge of the results files into one verdict.
- Graphics tests stay in one process: the GPU takes one at a time.
