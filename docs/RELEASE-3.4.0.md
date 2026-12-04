# 3.4.0: nothing passes because nothing ran, and the queue core starts in shadow (`docs/RELEASE-3.4.0.md`)

Written 2026-12-03. One thing drives this release: a read-only audit of a real studio after 33 days. Its event log
(128,617 events) was measured with the frozen script, two outside reviews were checked claim by claim against the
code, and five independent reviewers graded the harness from scratch. Their verdict was the same: a real machine that
lands work every day, and not yet one that runs without a person. This release is the part of their findings that
could be fixed in the checks that already exist. The rule it was built under: nothing here makes a check pass that
would have failed, and where "green" changes it only gets stricter.

## What changes with no setting

| What | Before | Now |
| --- | --- | --- |
| A check that ran nothing | A warning, the gate passed | The gate fails (`STUDIO_SILENT_GREEN=warn` is the old default) |
| A holdout gate with no cases | "PASS no held-out cases" | Recorded "not run"; the train still passes; the digest warns while the gate is required. A case with no expectation fails |
| Beta mode in a studio with an owner key | On when the file said so | On only with the owner's valid signature over the file (`beta.invalid` says when it is not). `studio/beta.json`, `studio/protected.json` and the keys are always protected |
| Who decides what | A stand-in decided anything a release or approval could | A list no stand-in decides (below). It binds new decisions; what was approved before keeps counting |
| A protected config change | Landed with the lane | Lands only after a verify on the tree with the change applied; held (`config.held`) when that is red |
| A change to an `engines.<x>` key | Landed unseen | Reports what it does to test selection; from some kept shards to none it is held until the proposal says `"acceptFullRecheck": "<why>"` |
| A land run that lands nothing | Logged "passed and landed" | "probe passed (nothing landed)", `meta.probe` |
| A by-name landing retry that ran no test | Green | Red; if the land script landed anyway the train stops and says a person must look |
| `train decide` in a rules-stage window | Not applied; could restart a train later | Ends the check at once; a decision that lapsed is stale and never applied |
| Two overlapping heavy runs | Stopped for a day on the mean of 3 runs of any size | Same scope only, medians, both at least `machine.pairMinMin` minutes (2); old stops start again once |
| What others leave free for a land run | The floor | The p90 its kind measured (5 or more runs), never under the floor. The land command's own wait is unchanged |
| A refused start for a missing lane or worktree | Launched again | The second one parks the task |
| The Producer with nothing it can clear | Woken | Not woken; `line.producer_wake_skipped` at most hourly |
| A planned refresh with work in the lane | "No work" | `continues`, with the number of uncommitted files |
| A harness lesson past its threshold | A builder task on the game's board | A line in `studio/HARNESS-TASKS.md` |
| The launch prompt | Told agents to run commands with a shell variable | Gives the agent's name; seven read-only git verbs are allowed in the agent's own engine lane |
| The queue core | Did not exist | Answers beside both trains in shadow and decides nothing (`STUDIO_TRAIN_SHADOW=off`) |
| Weakened tests in the engine repo | Not looked at | Reported at the queue door (`engines.<x>.weakening.mode`: report, hold, off) |
| The supervisor's disk pass (`disk.pruneUnderGb`, `dropQueued`, `disk.sweep`) | Ended with exit 13 before doing anything, unseen, since 2.98 | Runs, records its result, and reports what it would remove; `STUDIO_DISK_PASS=on` makes it act |

`npm run upgrade -- firstday` lists the six of these that are settings, with the value in force.

## What needs a setting

- **A hung test.** `engines.<x>.play.watch` (docs/NATIVE-ENGINE.md, "A test that hangs"): the land run reads its own
  test log, ends a test that runs past `testMaxMin` or a `stuck` line that stands still, and is red on that one test.
  Without the setting nothing changes.
- **Holding weakened tests.** `engines.<x>.weakening.mode: "hold"`, with `weakening.categories` and `ownerPaths`. A
  hold is released with the owner's key only.
- **A fixed cause on a hand-back.** `npm run task -- pause <ID> --cause env|scope|blocked|train|other`. `env` and
  `scope` park the task at once. Agents are not told about the flag in this release: on the audited log, parking at
  the first environment note would have parked 23 tasks, and 5 of them later finished untouched.

## What no stand-in decides

Beta mode, the owner proxy, an outside signer, a plain delegation and autonomous mode are refused a release, an
approval or a config decision that touches: `studio/protected.json`, `studio/beta.json`, `studio/keys/**`,
`studio/gates.json`, a game's or web game's `studio.gates.json`, `studio/policy.json`, `studio/delegation.json`,
`studio/overseer.json`, `studio/tools.json`, `studio/allowlist.json`, `studio/secrets-allow.json`,
`studio/triggers.json`, `.github/workflows/**`, `scripts/hooks/**`, `qa/regressions/**`; anything under `harness/`,
`scripts/` or `qa/*.mjs`; in `studio/game.json` the keys `engines.<x>.land`, `.exits`, `.rules.test`,
`.rules.landGate`, a raise of `.timeoutMin`, `.fullLandHours` or `.fullLandMaxHours`; and a quarantine of more than
3 tests or longer than 72 hours. The owner's key, or a person in their own terminal, decides all of them as before.
Every other key of `studio/game.json` stays open to a stand-in.

## New commands and events

- `npm run task -- train shadow [--days N]`: what the queue core compared, per day and track, and the clean days in a row.
- `npm run engine -- config-diff <task id | proposal file>`: what a config proposal does to test selection. Read-only;
  exit 1 when it would leave no kept shard.
- `npm run beta -- on --roles none|producer,director`.
- Events: `engine.land.hung`, `task.train.<x>.decision_stale`, `task.train.<x>.empty_retry`, `machine.overlap_restarted`,
  `beta.invalid`, `engine.weakening`, `engine.rules.ahead_missed`, `line.producer_wake_skipped`, `train.shadow`.
  `config.applied` gains `before`, `verify` and `selection`; `gates.run` gains `notRun`; `engine.land` gains `probe`.
  `engine.rules` gains `shards.loose`; `task.train.<x>.queue_tests` gains the verdict "partial", `ran` and `notJudged`;
  `task.train.<x>.red` gains `doorMissed`. New: `disk.report`, `disk.pass_failed`.

## The queue core in shadow

`harness/queue-core.mjs` is the start of one queue core for both trains. After each live decision it is asked the same
question on a copy of the inputs, and the answers are compared. It covers the engine train's next step after each
result, the studio train's run-alone pick, and the studio train's outcome on a plain red/green train; the table in
docs/WORK-ORGANIZATION.md lists everything it does not cover. For the engine train the core is the live step function
fed from recorded data, so a match proves the recorded inputs, not a second implementation. The rule for a switch:
one decision point at a time, each after 5 to 7 clean shadow days in a row, never a whole train on partial coverage.

## The throughput audit (4 December)

An overseer asked for 17 changes: 13 to make engine trains faster, 4 to keep the disk from filling. Each was checked
against the studio's own log, and a change was built only when the log confirmed the problem, a replay or log
arithmetic proved the saving, and it could not let a lane land past a gate. What that left:

| Built | What it does | Proof |
| --- | --- | --- |
| Longest part first | The parts of a split rules check start by usual time, longest first | A schedule model that reproduces 38 real checks within 0.2 minutes: 7.4 minutes less per check (median) |
| An honest stage | `train status` says "rules check" during a re-check, and "k of n parts done" | The stage read "overseer window" for 89 to 95 minutes, three times in a day |
| Loose files named | `shards.loose`, a log line and a digest line when files no shard owns made every mapped shard run | Measurement only |
| "partial" at the queue door | The own-tests verdict says when a runner judged nothing, and why; `doorMissed` on a later red | Of 53 checks, 31 were "pass" with one runner not judged. Measurement only |
| Announced door steps | `task done --train` says what each long step is and its limit before it starts | A ten-minute command that printed one line was ended three times by its caller |
| The disk pass runs | The pass behind `disk.pruneUnderGb` and `dropQueued` reaches its end, records its result, and reports what it would remove | Reproduced: exit 13 on every start. Ten days with both settings on, 0 `disk.*` events, 27 cleanups by hand in a week |

Not built, and why: keeping rules greens across a hold (the cache already keeps every shard the removed lane's files
do not touch; the cost was files no shard owns, a studio setting); a blame run before the overseer's window (the
search exists and the replay showed a net loss); boarding during a check and two engine instances (they change how a
train is put together, and the machine's memory rules them out); shard concurrency by memory (it exists:
`rules.focus.splitMax` is the cap); pruning old player builds (it exists: `engines.<x>.builds.keep`); a hold on a
land run when the disk is low and a report of the pagefile and the engine's cache (no land run was lost to disk;
both wait for a measurement); split children's tracks (fixed in 3.0).

The disk pass reports before it acts. In report mode it judges every copy exactly as it would when on, removes
nothing, and says what it would remove (`disk.report`). What it removes when on is a work copy, never a branch, a
queue entry or a commit: clean, its commit the tip of its task's branch or landed, nobody on its task, unused for
`disk.idleHours` (a queued lane's copy: `disk.queuedIdleMin`). docs/RUN-UNATTENDED.md has the full rule.

## Removed

The web tester (`harness/tester.mjs`, its driver, `docs/TESTER.md`, units `279t` and `320e`, the `tester` script and
its nine settings). The fun probes stay: the web `browser-play` gate runs them.

## Limits, said plainly

- The verify on an applied config change cannot run an engine that lives in its own repo: for an `engines.<x>` key it
  shows that the studio's own gates pass with the file changed. The selection report is what speaks about the engine.
- The selection report judges Play Mode on the target's last commit, an approximation of the last landing, and gives
  no minutes for a shard with no recorded time. When it cannot be computed, nothing is held.
- An approval that a stand-in commits straight to the main branch is at the base from then on and counts.
- Untested on Windows beyond what the online Windows jobs run: the hang watch ending a real editor's process tree, a
  test log of hundreds of megabytes, and the read-only git deny rules on a live tool.
- The disk pass has never removed anything on a real machine: that is why it reports first. Report mode judges a copy
  once; when on, each copy is judged a second time right before it goes.
- A dropped check ahead is still thrown away; `engine.rules.ahead_missed` measures what keeping it would have saved.

Problems P-443 to P-468 in `studio/logs/PROBLEMS.md` hold the evidence for each change.
