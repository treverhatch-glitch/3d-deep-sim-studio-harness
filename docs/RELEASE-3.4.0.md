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

## The big update (8 December)

Two outside studies of other agent harnesses and an overseer's write-up were audited first: 204 claims about other
people's code (183 held), every number about this harness recomputed from a studio's own logs. Four ideas were then
replayed on recorded data before anything was built. One passed, two failed, and one could not be run as written;
what the replays found is why several parts below differ from what was first proposed. Nothing was copied from any
outside repository: each part is written from a description of the idea.

Every part is behind its own switch. These switches shipped off. **Since 3.5.0 they are on by default; `=off` is the
escape hatch until it is removed** (`STUDIO_PROVE_TEST`, with its own modes, is still off unless set). With a switch off the
harness behaves exactly as
before; each unit has a check named "(...-off)" that proves it for the paths the part touches, and at least one
adversarial check that the part cannot let a lane land, board or close past a failing gate.

| Switch | With it on | Why (from the studio's log) |
| --- | --- | --- |
| `STUDIO_SESSION_SCHEMA` | `meta.firstCall` on a session end; a broken record is kept and reported once a day; two digest lines | A session starts at about 67,000 tokens and nothing recorded it |
| `STUDIO_INTERVENTIONS` | One digest line: the overseer's interventions yesterday and the 7-day mean | About 27 a day by hand count; the function gives 27.3 on the same week |
| `STUDIO_AGENT_CLEAN` = `on`, `strict` | Only the project's tool servers are loaded, and the launcher checks the start record; `strict` ends a session that is not shown clean | Every session listed a mail connector's 31 tools and a file-drive connector's 15 |
| `STUDIO_BRIEF_CEILINGS` | A static check on every always-loaded text; ceilings only go down; a cut role brief says so | Nothing stopped the always-loaded text from growing; a brief was cut in silence |
| `STUDIO_DOOR_V2` | Class names from declarations, a runner per class, a verdict per class, a probe that is off says so | 57 of 88 hand-in checks judged nothing; three said "pass" on other lanes' tests |
| `STUDIO_PROVE_TEST` = `report`, `block` | A test class a lane adds must fail without the lane's other changes | Tasks closed with green tests while the thing they were for still failed |
| `STUDIO_RETRY_SAME_TREE` | A retry by name lands only on the tree the last complete run tested | A retry could land a tree no complete run had seen |
| `STUDIO_BASE_RED` | The train lifts its own hold when the target alone is red on that test | Such holds waited hours for a person |
| `STUDIO_STORM_GUARD` | A storm ends the run early and red; no own-test holds over 20 failures; `train unalone` | Two runs were lost from minute 2 and minute 11 and ran 114 and 148 minutes |
| `STUDIO_DONE_GATE` | A task's done-condition runs on the landed tree before the task closes | A task closed twice while its own condition failed |
| `STUDIO_FAILURE_CLASS` | One of six classes on every hold, drop and hand-back | 470 of 479 hand-backs gave no cause |
| `STUDIO_CLAIM_WIDTH` | A claim on a whole top-level folder of any repo is refused | An agent claimed an engine repo's asset root |
| `STUDIO_OPS_BASICS` | Spin-down, a usage line, a true "silent" notice, a landing-gap alert, an honest land estimate | Each reported by an overseer and found in the log |

**A suggested order for switching on (written for 3.4.0, when every switch was off),** one group a day so that a bad day
points at one group: the two measurement
switches first; then the stricter-only guards (`STUDIO_BRIEF_CEILINGS`, `STUDIO_RETRY_SAME_TREE`,
`STUDIO_CLAIM_WIDTH`); then `STUDIO_AGENT_CLEAN=on` (not `strict` until a day shows no leak) and
`STUDIO_FAILURE_CLASS`; then the door (`STUDIO_DOOR_V2`, with `rules.byName.paths` set, then `STUDIO_PROVE_TEST=report`);
then `STUDIO_BASE_RED`, `STUDIO_STORM_GUARD`, `STUDIO_DONE_GATE` and `STUDIO_OPS_BASICS`.

**What the replays changed.**
- A breaker that parks a task after two empty sessions was replayed on a week of 523 task sessions. It avoided 55
  empty sessions and blocked 18 that went on to work. It is not built. A check before launch was to replace it; the
  launcher already has one (`startRefusal`, since 2.84), so nothing is built there either.
- "Match test names the way the runner names them" was the proposed fix for the hand-in door. The replay showed the
  names were never the problem: the by-name runner could not see most lanes' test classes at all, and the probe that
  could was off. `STUDIO_DOOR_V2` is built on that finding.
- "Load only the project's tools" was proposed to cut start-up tokens to a third. The logs held a natural comparison:
  127 fewer tools changed a session's first call by about 3,900 tokens. `STUDIO_AGENT_CLEAN` is therefore a safety
  switch, and it carries no token target.
- A storm rule (ten failures in twenty minutes) fires on exactly the two lost runs in 52 recorded Play runs and ends
  none of the 19 green ones.

**`probe on` guards itself.** No command in this release asks for an owner key or a signature. `npm run engine --
probe on` (with `STUDIO_DOOR_V2`) is run by a person or the overseer only, never by a crew agent's shell or a shell that
holds a task. Its `--why` is kept in the decision log and in the probe record. After it the probe is on trial until one
probe run ends cleanly (a verdict inside its time limit, the script shown to land nothing, the target not moved; a red
with named tests is a verdict). On trial, a run that fails (no verdict, or the target moved) or hangs (past its limit)
turns the probe off again, writes why, and sends `task.train.<x>.probe_auto_off` to the overseer. After the trial,
`engines.<x>.play.probeOffAfter` (3) such runs in a row do the same. No lane is held or blamed. A red without named
tests counts as "no verdict". Also fixed on the way, with or without the switch: a hand-in time limit that was not a
whole number of milliseconds made the probe's start throw.

**Not built, and why.** A block on `--force` closes: a written reason is already required, and the owner's signed
approval where an owner key exists. An automatic retry of machine failures: the classes have to be right first. A
shorter Producer brief: the harness's own prompt is about 5,000 tokens of the 70,000 a Producer starts with, so the
gain is unproven.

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

- **Limits of the big update.** Nothing in it has run at a studio or on Windows beyond the online jobs.
  `STUDIO_AGENT_CLEAN` was tested with a stand-in agent: that the real program accepts the flags and that hosted
  connectors really go is unproven. `STUDIO_STORM_GUARD` needs the land script to write a line per failed test while
  the run is going; an engine's own result file comes only at the end. `STUDIO_RETRY_SAME_TREE` trusts `rules.ignore`
  exactly as the rules check does. With `STUDIO_DOOR_V2` on, a lane that changes a test file with no class in it is no
  longer refused at hand-in for other tests' reds: the train judges it. An engine task's done-condition sees only what
  the rules check sees when `rules.paths` is set. A spin-down is a file an agent with file access could remove.
  `STUDIO_PROVE_TEST=block` refuses a lane that adds tests and nothing else until a person accepts it.
  The person-or-overseer rule of `probe on`, `accept-tests`, `train unalone` and spin-down rests on a session's
  environment markers; there is no second lock behind it. The probe's trial is tested at the hand-in check and at the
  train's run of the target alone; its by-name step on lanes and the two-gate step are wired the same way but have no
  test of their own.

Problems P-443 to P-479 in `studio/logs/PROBLEMS.md` hold the evidence for each change.
