# Two-phase landing: land fast, verify after (`docs/TWO-PHASE-LANDING.md`)

A local patch on harness 3.8.0 (branch `patch/two-phase-landing`). Owner-approved 2026-12-11. Off by default.

## README

**What it does.** A Unity train merges a batch once the compile check, the .NET rules check, Edit Mode, the selected
Play Mode tests and the smoke set are green. By default only the Win64 build runs after the merge, against the new
`unity/main`; the rest of Play Mode stays with the nightly full land run (opt in to running it after each landing with
`postPlay: "rest"`). If that check is red, the harness bisects the batch's lanes, reverts the guilty lane's change with a
revert commit, and reopens its task with the failing tests named.

**Files changed**

| File | Change |
| --- | --- |
| `harness/two-phase.mjs` | New. Reads the config, records landings, runs the post-land check, bisects, reverts, raises alerts. Also a small CLI (`status`, `clear`, `apply`). |
| `harness/unity-train.mjs` | Six small hooks, each behind `twoPhaseOf(cfg).on` (or a value that is null when off): the check before a batch is picked, what a landing run is told (2 places), the landed run's tip before (`landedFrom`), recording the landing, and one `train status` line. |
| `harness/task.mjs` | `trainDeps` gains `reopen` (calls the existing `reopenTask`), so the train can reopen a reverted task. |
| `qa/selftest-380f.mjs` | New. Unit tests: config, env, parsing, step order, prefixes, the revert commit, the tick with a stand-in land run. |
| `qa/selftest-380g.mjs` | New. A real Unity train with a stand-in land script: off is unchanged, an old script still works, and a full land, check, bisect, revert and re-check cycle. |
| `qa/selftest.mjs` | Registers the two units. |
| `docs/TWO-PHASE-LANDING.md` | This note. |

No new `STUDIO_*` name: the settings cap (`maxNames` 703) is full. The patch reuses `STUDIO_LAND_ONLY` (new values
`pre-land` and `post-land`), `STUDIO_LAND_PROBE`, `STUDIO_PLAY_MODE` and `STUDIO_LAND_RESULT`.

**How to turn it on.** Do this only after T-1796 lands the land-script side (see "The land script's contract" below).
Add this to `studio/game.json` under `engines.unity`:

```json
"twoPhase": { "on": true }
```

That gives the defaults (owner, 2026-12-13): `preLandPlay "selected"`, `postPlay "rest"` (Play's remainder and the build
after the landing), `maxUnverified 1` (a bound, never a switch), `revert "auto"`. The post-land check takes the single
engine slot only when no lane waits, or when `maxUnverified` landings already wait. A revert is checked before it
lands (the rules check, and a compile-only run where `compileFirst` is set); a revert that is red itself is never put
on the target (hold `revert-red`). Lanes that landed after the red lane and changed the same files come off with it
in one revert commit and their tasks are reopened; the trains are not held. Each automatic revert is one
`train.revert.auto` event naming the culprit lane. `revert: "propose"` and `postPlay: "none"` are still a studio's to set. Watch
`npm run task -- train status`, which shows a "Two-phase landing:" line, and `node harness/two-phase.mjs status`.

**How to roll back.**
1. Set `"on": false`, or remove `twoPhase`. The next train behaves as before: nothing in `two-phase.mjs` runs, and a
   hold it left is ignored.
2. Landings recorded as unverified stay in `.studio/engine/unity-post-land.json`. They are covered by the daily full
   land run as before. To drop them: `node harness/two-phase.mjs clear --engine unity --by <name> --all`.
3. To remove the code: revert this branch's commit. The only shared-file edits are the hooks in `unity-train.mjs` and
   one line in `task.mjs`.

**Risks (open)**
- **Main is unverified for up to `maxUnverified` landings (default 1).** Builders who branch or merge `unity/main` in that window
  may pick up a red build. The window is one post-land check (the build, about 10-19 min; plus the rest of Play
  only with `postPlay: "rest"`).
- **The revert goes onto `unity/main` without a land run.** This breaks the land script's rule that code reaches the
  target only through a green merge. The revert only undoes the harness's own merge, and the next train re-checks the
  new tip before more lanes stack. Even so, it is a policy change the owner must accept with T-1796.
- **A later lane can depend on the reverted one.** The revert may then not compile. The check of the new tip catches
  this, but a second red after a revert is never auto-reverted: the trains hold until a person looks. A revert that
  conflicts also holds the trains.
- **One machine.** The post-land run needs the heavy slot, so it runs before the next batch, inside a train. The
  throughput gain comes from landing early and from checking several stacked landings with one build. Running the
  post-land check on a second gate (`engines.unity.gates`) at the same time as the next pre-land run is not built.
- **A reverted branch cannot simply land again.** Its commits stay in `unity/main`'s history, so a plain re-merge
  brings nothing back. The reopen note tells the builder to revert the revert on the branch first. A builder who
  misses that lands an empty lane, which the train's empty-lane check hands back.
- **Play coverage between nightly runs.** With the default `postPlay: "none"`, a Play Mode test outside the selected set
  is first run by the nightly full land run, as today. With `postPlay: "rest"`, the post-land run asks for all of Play
  (`STUDIO_PLAY_MODE=full`), not the exact remainder, which costs RAM and the Unity slot on one PC.
- **Untested against the real land script.** Every test runs against a stand-in script. The first real trains should
  use `revert: "propose"`.

## How it works

Prior art: Google's presubmit/postsubmit split, with culprit finding and rollback after the submit. (Merge queues that
test the merged result before it lands, such as Uber's SubmitQueue or Zuul, are what the train already does; they are
not verify-after.)

### The states

Each landing whose land script deferred a stage becomes one **entry** in `.studio/engine/<x>-post-land.json`:

```
{ train, at, from, to, merge, deferred: ["build", "play-rest"], play: { mode, filter },
  lanes: [{ task, agent, branch, head, prefix, before }], bisect: true|false, afterRevert?: <task> }
```

- `from` and `to` are the target before and after the landing. `to` includes the land script's record commit.
- `prefix` is the commit holding the target plus lanes 0..k. `before` holds lanes 0..k-1. Both come from the train's
  own chain (`chainOnTarget`): the second parent of the landed merge, walked by first parent.
- `bisect: false` means the lane commits could not be told apart, so a red cannot be bisected and holds the trains.

The engine as a whole is in one of these states:

| State | Meaning | Trains |
| --- | --- | --- |
| verified | no entries | land as before |
| unverified (n < maxUnverified) | n landings wait | a train with lanes lands on top of them; a train with an empty queue runs the check |
| due (n >= maxUnverified) | the cap is reached | the train runs the check first, then lands its batch if the check frees it |
| checking | `verify` holds the results so far, keyed by the tip | the check goes on at the next train; a moved tip starts a new check |
| revert pending | auto revert waits (a land run holds the machine, or the target moved) | that train ends; the next one tries again |
| held | `hold` is set (kinds below) | no train of the engine lands until `clear` or `apply` |

Hold kinds: `revert-proposed`, `revert-failed` (conflict), `not-honoured` (the script gave no verdict), `post-land-moved`
(the target moved during a post-land run), `red-outside` (red twice, but green with every lane), `capped`, `nobisect`.

### The post-land queue and when it runs

The train calls the check (`twoPhaseTick`) after reading the queue and before picking a batch, under the train lock,
so no land run of the engine is running. It runs when any of these holds:

- a check of this tip is already under way;
- the number of entries is at least `maxUnverified`;
- no lane is queued (the machine is free).

Otherwise the train stacks its batch on the unverified target.

The check runs the land command on a ref at the commit to check, with `STUDIO_LAND_ONLY=post-land`,
`STUDIO_LAND_PROBE=1` (it lands nothing) and `STUDIO_PLAY_MODE=skip` (the build only). Only with `postPlay: "rest"`
and an entry that deferred Play's remainder is it `full`. It goes through `runUnityGate` under `machine:heavy`, like any land run. A target that moves during the
run holds the trains (`post-land-moved`). A run that is refused, not run or killed is no answer: the train ends (or
goes on, under the cap) and the next train asks again.

### Revert and bisect rules

Index the unverified lanes of all entries in landing order as 0..n-1. Index n is the tip, and -1 is the target before
the oldest entry, taken as green because it was verified or landed under the full gate.

1. Run the tip. Green: every entry is verified and cleared.
2. Red, with every failing test on `engines.<x>.flakyTests`: run the tip once more. Green: verified, with the note
   that the first red was flaky.
3. Otherwise bisect: run the middle prefix between the last green and the first red. The guilty lane is the first red
   prefix right after a green one (or after -1). It is always red on its own prefix: no blame by elimination.
   - With `postPlay: "rest"`, when the first red names only Play Mode tests that are safe on a command line (`retryNames`), each bisect step
     runs them by name (`STUDIO_LAND_RETRY_TESTS_PLAY`). A build red always re-runs the build.
   - The bisect is capped at ceil(log2(n+1)) + 1 runs. Past the cap the trains hold (`capped`).
4. Every prefix is green but the tip is red: run the tip once more. Still red: hold (`red-outside`; the record commits
   or a flaky test, and no lane to blame).
5. Guilty lane k:
   - Build its revert commit with `git merge-tree --merge-base=<prefix> <tip> <before>`, then `commit-tree` with
     parent `<tip>`. This is `git revert -m 1` of the lane's merge, done with object commands only. Trailer:
     `Studio-Post-Land-Revert: <task> <prefix>`.
   - `revert: "auto"`: move the target by compare-and-swap (`update-ref <target> <revert> <tip>`), only while no land
     run holds the machine and no `land-<engine>.lock` is in the repo's common git dir. The gate worktree's next
     `reset --hard HEAD` picks the revert up. There is never a reset of the target.
   - `revert: "propose"`: the revert commit waits on `refs/heads/unity-train/post-land-revert/<task>` and the trains
     hold. `node harness/two-phase.mjs apply --by <name>` applies it the same way (compare-and-swap, same guard).
   - The task is reopened (`reopenTask`, back to the backlog). The handoff note names the failing tests, the green
     and red prefixes and the revert commit. It also says to revert the revert on the branch before landing again.
   - Lanes before k are verified. Lanes after k stay unverified in one `afterRevert` entry (no bisect), so the new tip
     is checked by the usual rules. A red there holds the trains (`nobisect`): a second revert is a person's call.
   - A revert that conflicts holds the trains (`revert-failed`). A revert that changes nothing is taken as done.

### Later trains on an unverified main

- Trains may stack while fewer than `maxUnverified` landings are unverified (default 1: no stacking; the next
  train checks the previous landing first). The next train after that
  runs the check first.
- A stacked lane's chain is built on the previous landing's tip, so the prefixes across entries form one line. The
  bisect covers every unverified lane of every entry.
- A revert of lane k takes off only lane k. A later lane that depended on it fails the check of the new tip, and then
  the trains hold.
- The daily full land run, the check ahead (`rules-ahead`) and the land run ahead (`land-ahead`) are unchanged. The
  land run ahead is told the same `STUDIO_LAND_ONLY=pre-land`, so its result still matches what the next train lands.

### Alerts

- One event type: `task.train.<x>.post_land`, with `meta.kind` one of queued, red, reverted, verified, cleared, or a
  hold kind. Non-ok events go to the producer.
- These kinds also queue a notice for the Communicator's next post (`.studio/comm/notices.jsonl`, kind `post-land`):
  the first red of a check, every revert, and every hold.
- `npm run task -- train status` shows one line: `Two-phase landing: N landing(s) wait ...; checking ...; revert of
  ... pending; HELD: ...`.
- The train's own log lines start `[unity-train] <id>:` and say each post-land run, the bisect step, and the verdict.

### The config

`studio/game.json` `engines.<x>.twoPhase` (read again by every train):

| Key | Values | Default | Meaning |
| --- | --- | --- | --- |
| `on` | `true` | off | Anything else, or no `twoPhase`, is off: today's train, unchanged. |
| `preLandPlay` | `"selected"`, `"none"`, `"full"` | `"selected"` | Play Mode before the landing. `selected`: the train's own play-focus selection and smoke set (as today). `full`: all of Play. `none`: no Play before the landing; used only with `postPlay: "rest"` and after the script once printed `[post-land] deferred play-rest`, until then `selected`. |
| `postPlay` | `"none"`, `"rest"` | `"rest"` | After the landing: `none`, the Win64 build only (Play's remainder stays with the nightly full land run); `rest`, the build plus Play. |
| `maxUnverified` | 1-10 | 1 | Unverified landings a train may stack on. |
| `revert` | `"auto"`, `"propose"` | `"auto"` | `auto`: the revert is checked, then put on the target. `propose` is record-only: the revert commit waits on a ref and the trains hold until `apply` or `clear`. An unreadable value means `auto`. |

### Kept greens, the build line and waiting for RAM

- **Only Play groups without a green run.** When the check after a landing would run all of Play, filters that are green under the same inputs,
  engine version and defines are left out. With none left, Play is skipped. A check that runs failing tests by name is not cut down.
  `outputs.resultCache: false` turns this off.
- **The build line.** The land script says the build result apart from the Play verdict: `[post-land] build green` or `[post-land] build red`,
  at the start of a line (or `"postLand": { "build": "pass"|"red" }` in the result file). The build folders are marked after the verdict is judged.
- **Waiting for RAM.** A land script that waits prints `[land-wait] need=12 free=9.8 waited=34/90` (GB needed, GB free, minutes waited of its own
  limit). Those minutes do not count in the run's time limit, up to `train.landWait.maxMin`.

| key (`studio/game.json`) | default | meaning |
| --- | --- | --- |
| `train.landWait.maxMin` | 240 | the most minutes of RAM waiting left out of one run's limit |
| `train.landWait.hogAlertMin` | 15 | after this long, the largest other processes go to the Studio Status |
| `train.landWait.importIdleMin` | 5 | an import with no new line for this long is no longer going on |
| `train.landWait.importMaxMin` | 120 | the most minutes an import may add to a limit |
| `train.builderWindowMin` | 5 (0 to 5) | how long the next automatic train waits for queued builder starts (0: never) |
| `train.builderMarginGb` | 2 | free RAM left over when a small builder starts beside a land run |
| `train.smallBuilderGb` | 1 | a session of this size or less is a small builder |

## Visual QA after landing

Visual, layout and gameplay QA runs strictly after a landing, never before it: the visual pipeline
(harness/pipelines/visual-qa/core.mjs, started by harness/after-land.mjs; the train never waits for it). It runs when a
landing in an engine project changes a picture or a sound, or when a studio that writes its own capture report has a new
one. Its stages: plan, tour, pixels, budgets, bless, capture (the landed sound mix), smoke (the player boots, plays and
quits) and rubric. A red is an alert and fix tasks; it holds no train. The record is
`.studio/records/visual-qa/<train>.json`.

The pictures come from the studio's own capture report of that commit when there is one; else from the engine adapter's
tour of the newest passing build. For Unity the tour needs `engines.<x>.builds.dir` and a script in the project that
reads `-sliceShotTour`; without them the run is red and says so.

**Rubric** (harness/visual-rubric.mjs): six fields, 0 to 5, measured from the frames, at no model cost. A field under
`visual.rubric.minScore` (3.5) fails, and so does more than `visual.rubric.tonedMagentaMaxPct` (0.1) percent magenta. A
field nothing measured is never a pass. **Smoke** (harness/engines/unity/smoke.mjs) takes `visual.smoke.press` (buttons, none),
`keys` (`w`, `a`, `s`, `d`, `space`), `bootSec` (30) and `timeoutSec` (120).

**The capture report** (`visual.report`, default `.studio/gates/{engine}-visual-capture.json`; `{engine}` is filled in):

```json
{ "commit": "<landed sha>", "tier": "full",
  "presets": [ { "preset": "high", "frames": [{ "ms": 16.4 }, { "ms": 17.1 }], "drawCalls": { "max": 1800 },
                 "textureVramMB": 910, "frameFiles": ["shots/high/hall.png"] } ] }
```

`frames[].ms` gives the p95 frame time exactly (nearest rank); without frames, `p95FrameMs` is read. `drawCalls` is a
number or `{ "max" }` / `{ "p95" }` (max wins). `frameFiles` are relative to the report's folder. A report for another
commit is not used. `presets` may also be an object keyed by preset name.

**Budgets** (harness/visual-budgets.mjs) are judged only on a full (FullVisual) capture (`tier` "full"); any other tier
is skipped and enforces nothing. `visual.budgets.<preset>` `{ "p95FrameMs", "drawCalls", "textureVramMB" }`, with
`visual.budgets.default` for a preset that has none. It fails closed: no report, a budgeted preset or metric not
measured, a value that is not a number, or a value over budget (a texture-memory spike names the preset, the measured
value and the budget). A preset with no budget and no default is reported as unbudgeted (a warning).

**Auto-bless.** A graphics lane (its task has a `lookRubricId`) whose look passed land-judge's judge (the results file
of its after-land step: at least one view scored, every assert passed) makes its captured frames the preset's golden
frames (`visual.goldenDir`, default `.studio/visual/golden/<preset>/`), only from a full capture within budget, and
only when no other unverified landing touches that preset and its own post-land verdict is green. Until then the
bless waits in `.studio/visual/bless-queue.json` (with copies of its frames) and is tried at each verdict; a red
verdict drops what waits. A landing that lists no `presets` counts as touching every preset. Each golden is replaced
by a copy and a rename, the one it replaces kept as `<frame>.prev`; `node harness/visual-post.mjs unbless <preset>`
restores them. Every bless is a `visual.golden.blessed` event (meta: lane, preset, frames, rubric) and an annotation
row on the lane (tag `auto_bless`).

`studio/game.json` `visual`: `postLand` (default on; `false` turns the whole step off), `autoBless` (default on;
`false` never blesses), `budgets`, `goldenDir`, `report`, `rubric`, `smoke`.

## The pre-land gate and its playthrough

Before the land command runs, the train asks `preLandStep` (harness/two-phase.mjs) for the next stage of the pre-land
gate: the playthrough first, then compile, rules and the batch's own tests (those three are the land command's own
pre-land run). The playthrough is the studio's command, about two minutes:

```json
"preLand": { "playthrough": { "command": "<command> {dir}", "minutes": 2, "fail": "^RED ([^:]+):", "noVerdict": [2] } }
```

`{branch}` is a temporary ref at the batch as it would land (every lane merged on the target), `{dir}` a throwaway
checkout of that commit, `{target}` and `{folder}` as in the land command. The command is told
`STUDIO_LAND_ONLY=playthrough`, `STUDIO_LAND_PROBE=1` and the batch's task ids (`run.lanes` in the `STUDIO_ENGINE_TUNE` JSON). Exit 0 is green; an exit code listed in
`noVerdict`, a run cut at its `minutes` or one that cannot start judges nobody and the land run goes on; any other
exit is red. A red playthrough hands lanes back by name before any long stage: the lanes it names
(`[playthrough] lane <task>` lines), a lane that is alone in the batch, or, when several lanes are not told apart, each
lane that is red when played alone on the target. The round then starts again with the lanes left. Failed checks are
read from `[playthrough] FAIL <name>` lines or the `fail` regex. One `task.train.<engine>.playthrough` event per gate.

## The land script's contract (for T-1796)

The harness never asks for a stage the script has not shown it honours: no ack means the old behaviour.

**Pre-land run** (`STUDIO_LAND_ONLY=pre-land`; a script without `-BuildAfterLand` ignores it):
- Run pack, dotnet, Edit Mode and the Play Mode the harness asks for (`STUDIO_PLAY_MODE` / `STUDIO_PLAY_FILTER`).
  Commit the merge when they are green. Skip the Win64 build.
- Print `[post-land] deferred build` at the start of a line. Once `-PlayAfterLand` exists and Play's remainder was
  left out, also print `[post-land] deferred play-rest`. Alternatively, write `"postLand": { "deferred": ["build",
  "play-rest"] }` in the `STUDIO_LAND_RESULT` file.
- No line and no field: the harness takes it that everything ran, and records nothing.

**Post-land run** (`STUDIO_LAND_ONLY=post-land`, always with `STUDIO_LAND_PROBE=1`, `-Branch <ref>`):
- Check out the ref's commit as it is (detached) in the gate worktree. Do not merge it into the target.
- Run only the deferred stages: the build, plus the Play remainder when `STUDIO_PLAY_MODE=full`. With
  `STUDIO_LAND_RETRY_TESTS_PLAY`, run just those Play tests.
- Land nothing, and put the gate worktree back at the target.
- Print `[post-land] green` (exit 0) or `[post-land] red` (exit 1), and list the failing tests as today.
- Optionally write `"postLand": { "status": "green"|"red", "commit": "<sha>", "failures": [...], "redStages":
  ["build"|"play"] }` in the `STUDIO_LAND_RESULT` file. A record for another commit is ignored.
- A run without a verdict holds the trains (`not-honoured`). A run that moves the target holds them too
  (`post-land-moved`).

**Also required of the script:**
- Start each run with `reset --hard HEAD` in the gate worktree (`land-unity.ps1` already does). The harness moves
  `unity/main` by `update-ref` when it reverts, and the gate worktree must pick that up.
- The policy line "a passed build before landing on unity/main" becomes "a passed build before landing, or a deferred
  build under two-phase landing".

## Not built yet

- Running the post-land check on a second gate while the next batch's pre-land run goes on.
- An exact Play remainder for combined checks (today: all of Play).
- Known-red handling during the window (`known-red.mjs`) for tests the post-land check found red.
- Reverting several lanes, or a later lane that depended on the reverted one, without a person.
