# 3.1.0: lighter, measured, and built to land engine work without a person

Released 2026-11-29, a day after 3.0.0. Three things in one release: what a month of a real studio's records shows was
never used is removed; the train as a whole is measured for the first time; and the overseer's thirteen requests from
the first day of a long push are built. Only this page and the one for 3.0.0 are kept; older release notes are in git
history.

## Why

The owner's standing order is to take out what is not used, and nobody had measured what is used. 2.99 had shown
that every test can pass while the train as a whole gets slower, and nothing could say whether a release made trains
faster. And one day of a real push showed where the hours and the disk went: one engine train ran over 12 hours
because three lanes that each passed alone broke the combined compile; queued lanes each held a 5 GB work copy until
a 930 GB drive had 32 GB free; a hung test waited for a person; and the most productive work (models, research,
reviews) was done outside the harness and wired in by hand.

## What the records said

One real studio's event log, 31 October to 29 November: 117,851 events of 376 types, 1,357 tasks added, 1,050 done.
Seventy modules whose events never fired were surveyed, one page each: what it does, how it is started, what still
calls it. Most turned out to be in use or wired into a default path. The ones below never ran and stood alone.

## What was added

Everything here is off, or changes nothing, for a studio that sets nothing, except the three defaults named in
"What changes without a setting" at the end.

| | What | Proof |
| --- | --- | --- |
| A lane is compiled with the queue before it boards | At hand-in the lane is merged with the lanes already queued and compiled once. A clash is refused at once, naming the queued lane it meets and the compiler's lines; a lane that does not merge with a queued lane is refused the same way. After a landing the waiting lanes are compiled together off the train's path and the newest clashing lane is handed back (`cause: queue-compile`). Results are kept by tree, and the train's compile search reuses them. `engines.<x>.queueCompile`, `queueCompileMaxMin` (10). | `310h` |
| View-only work does not trigger the full Play Mode run | `play.focus.view` (regexes of view-only files) and `play.focus.unmatched: "smoke"` send those paths to the smoke filter instead of the full stage. `npm run engine -- play-map [--apply]` prints the recorded gaps with what each cost and writes them as a proposal, never into `studio/game.json`. | `310i` |
| Work copies stop filling the disk | The size of engine work copies is measured (it was the target's tracked sizes times the number of copies: 47.5 GB said for 155 GB) and kept per copy in a cache. An idle, clean copy of a paused task, and of a queued lane, may be removed on the janitor's existing roads with plain `git worktree remove`; the branch and the queue entry stay and the copy is added back when the task starts again. `engines.<x>.dropQueued`, `disk.queuedIdleMin` (30), a budget `disk.copiesMaxGb`, a start that would cross the disk floor is refused with the numbers, and `disk.sweep` removes old entries matching the owner's own patterns under the temp folder or `.studio/`. | `310g`, `310j` |
| A hung run is ended without a person | A rules run, a compile or an after-land step whose whole process tree is idle (under 1% of a core, no output, no process starting or ending) for `hang.min` (15) minutes is dumped, ended and run once more; a second hang is an infrastructure error and no lane is blamed. `npm run engine -- runs` and `kill-hung --run <id> --by <name>` end only a run the harness started, proven by pid and start time. The land run is not watched unless `hang.land` is set. | `310k` |
| Checks for lanes that touch matching files | `engines.<x>.laneChecks`: named commands with `when` path filters, run per lane before the land run beside `preLand`; a required red refuses that lane with the check's name and the command to re-run it. `npm run engine -- lane-check --task <ID>` runs them by hand. | `310m` |
| What a landing shows is scored and remembered | An after-land step may write results (scores per view, asserts, metrics) or have a `judge` command write them; the harness keeps a history, shows the change from the run before, posts clips like pictures and raises one alert when a score drops, a new artefact appears, an assert fails or a budget breaks. It calls no model itself. `npm run engine -- land-results`. | `310n` |
| Work done outside the harness is queued, checked and plugged in | `task add --kind outside --runner <name>`: an item no session is launched for and no train carries. `task outside claim / beat / deliver / approve / reject / list`: an inbox with a manifest of files and hashes, the studio's own checks on delivery, approval by the owner or the owner's stand-in (never a worker), integration tasks filed from a template, a re-delivery that notes every open task using it, and one ledger on the owner page. `docs/OUTSIDE-WORK.md`. | `310p` |
| The supervisor wakes a watched agent | `watch.heartbeats[].wake`: a studio command started on a landing, a red, an alert, an ask, a message or silence, or on a timer, with the one-screen catch-up as a file. It runs without the harness's secrets and without a worker role, so the session it starts may decide only what the existing rules give its name. | `310q` |
| A hook after every landing | `engines.<x>.onLanded`: studio commands run after each landing with the landed tasks, needing no build (a score script, a counter). | `310q` |
| Planner guidance | `studio/roles/planner.md`: how to split a large engine feature into ordered parts that each land something a person can see. | |
| One door for heavy jobs | `machine.kinds` in `studio/game.json` names a studio's own job kinds with a memory, GPU, disk need and a cap. `npm run heavy -- run --kind <kind> -- <command>` waits until the job fits and never starves a waiting land run; each run is measured and a higher measured peak replaces the written need; `npm run heavy -- jobs` lists what runs and what waits for what. `docs/HEAVY-JOBS.md`. | `310o` |
| The second gate lands the next batch while the first is landing | `engines.<x>.landAhead` (off): while a train's land run runs on gate 1, the next batch gets its land run on gate 2, on the first batch's merged tree, as a probe that lands nothing. If the first lands unchanged and the probe is green, the next train lands exactly that tree with `STUDIO_LAND_VERIFIED=<tree id>` and no second land run; anything else ends the probe and nothing of it is used. The landed tree is compared with the verified one afterwards; a mismatch turns the feature off until a person looks. `docs/LAND-AHEAD.md` says what a land script must do. | `310l` |


## What was removed

| | What | Evidence |
| --- | --- | --- |
| The asset-finding pipeline | `asset-need`, `art-adapt`, `asset-scout`, `scout-quality`; `npm run scout`, `npm run adapt`; the `asset need/needs/library` sub-commands; the `asset-import` skill; its two settings (the scout's vision switch and its model-site key) | no `asset.need` or scout event in a month; the art proposal flow (64 events) stays |
| Task contracts | `harness/contracts.mjs`, `npm run task -- contract`, `docs/CONTRACTS.md`, the contract rule in the weakened-tests check, the tier-C hold for an unsigned contract, its timeout setting | 1,357 tasks, not one contract written; the studio's `studio/contracts/` is empty |
| Phone alerts | `harness/alerts.mjs`, `npm run alerts` (ntfy, Telegram), four settings | never configured; notices go through the Communicator and the report posts |
| The results-folder report | `harness/run-report.mjs`, `npm run run-report` | `run.report` never fired; `STUDIO_RESULTS_DIR` stays for `health --write` |
| Small commands | the plugins command (`studio/plugins.json` and its readers stay), `npm run studio:restart`, `npm run public-guard`, `npm run causes` with the accepted-causes store and its two readers | none ran; no file of theirs in the studio |
| Docs and aliases | `docs/BLUEPRINT.md`, `COMPARISON.md`, `UPGRADES.md`, `SERENA.md`; 18 npm aliases nothing named (`route`, `replay`, `event`, `lock`, `stall`, `selftest`, `soak`, `vision`, ...; each target is still run as `node <file>` or by a gate) | no doc, role file, workflow or message named them |

A studio that still has one of these: an old setting is named by `npm run studio:reload-env` as unknown; an old file
under `studio/` is not read; `contracts.required` in `studio/game.json` is ignored; an asset row marked `scouted` is
treated like any other recorded asset (its licence is no longer checked against CC0 or CC-BY, because nothing can
mark a row that way any more).

## What was left in, on purpose

Four features looked unused and were not cut, because something that stays depends on each: the closed-loop command
writes the trace file `replay --trace` and the bug skill read, and a release step checks it; the whole-game module
gives the tester its clean copy; design fidelity is a gate in `studio/gates.json`, which every studio copies; the Idea
Board writes a section of the Game Bible and backs the `--idea` task rule. Features that only log ("shadow") all
turned out to be live.

## A yardstick: `npm run bench:train`

`scripts/bench-train.mjs` drives the real engine train of a harness checkout through a made-up busy day (lanes
arriving, a slow smoke shard, a land run, some red lanes) with stand-in tests that take time, not CPU, and reports
trains, lanes per train, landed tasks per day and how long a lane waited. `--against <checkout>` runs an older release
on the same day. It talks to the harness only through its commands, so it works on 2.99, 3.0 and this release
unchanged. `docs/BENCH.md` says what it does not model (no real engine or agents; time is scaled; the harness's own
work is real time). A short profile runs in the online checks as a report.

**The first full comparison** (2.99, 3.0.0 and this release on the studio-shaped busy day) is not a result to keep, and
its figures are only on pull request 103. Each side ran once on a machine that was also running tests, and reading the
3.1 run's last train showed a fault in the bench itself: its stand-in land script committed the merge before its tests
and reset on red, so a lane that arrived during a land run was cut from a target holding the unlanded batch, and
innocent lanes went red with another lane's test. One 12-lane train then searched for red lanes for over 20 simulated
hours. The stand-in now commits only when green, as a real land script must (a line in `docs/ENGINE-TRACKS.md` says
so). Runs of 3.0.0 and this release on the corrected bench are recorded on the pull request when they finish.

## What the bench found

On its first runs the bench showed 3.0 running the slow shard for lanes that only touched view files, and throwing
away the check ahead's greens. For the studio on record this was the bench's profile, not the product: that studio
runs every rules check in full (`focus.fullEveryHours: 0`), and the full road keeps and reuses shard greens as 3.0's
notes say. For a studio that lets rules checks run focused (the default) with `rules.shards.keep: "reads"` it was
real: the focus road keyed every result by the whole tree and never looked at a shard's green.
**Fixed (the one change in train behaviour):** a focus check keeps and looks up each filter under its shard's own key,
whether the filters run split or joined (`focusPartKey`). An ignored-only batch with a kept smoke green runs no rules
test and says so; the check ahead's greens are used; a re-check after a dropped lane or a land part reuses them. Unit
`310r`, eight checks, all red on 3.0. Studios with `keep: "tree"` and full checks are unchanged.

## The online checks finish sooner

The self-test shards are cut by recorded unit time (`--balance`, files `qa/selftest-timing-linux.json` and
`-windows.json`): 4 on Linux and 10 on Windows, with a time limit per shard. Not more shards: the account runs 20 jobs
at once. Each shard uploads its times; `scripts/merge-selftest-timing.mjs` refreshes the committed files.
On pull request 103 the whole run took 42 minutes against 56 before: the Linux shards 15 to 20 minutes, the Windows
shards 24 to 40 (before: 21 to 54). The committed times were then refreshed from that run, which evens the Windows
shards out at about 33. In the first balanced run one Windows shard hung and its log was lost; it did not hang in
the next run (P-415, open).

## Existing checks changed or removed on purpose

- Removed with their feature: units `2671l` (asset need), `251` and `253` (public guard), `262h` (contracts); section
  3 of `272c`; the scout, adapt, restart, alerts and run-report blocks of `qa/selftest.mjs`; two accepted-cause checks;
  one phone-alert check in `230h`. The weakened-tests check lists the four deleted unit files as warnings.
- Changed: `281c` pins the new shard flags; `265p`, `280b`, `261f` lost the lines about removed features; the
  ".env settings reach every command" check drives `health --write`; `292a` sets `queueCompile: false` so its 2.92
  clash checks keep testing that road; `296d` (d12) names `play-map`; `286f` follows the start gate's new function.
- Two timing checks now wait for the thing itself: `299b` (b2b) counts only the landing train's own rules runs (it
  also counted the next lane's check ahead when the machine was slow), and `2771a` reads its starting count after
  `train leave` returns. Both failed once in this round's online runs; `299b` fails the same way on 3.0.0 under load.
- `277p` "train A goes red while B verifies" accepts the third true reason for discarding the next train (the first
  had already landed the rest when the next one looked: "main is not train A's verified tree"). It was red once on a
  slow Windows runner; nothing else in the check changed.
- "a ping starts STUDIO_DIRECTOR_CMD once" waits for the started Director's own mark before its 1.5 s window
  (red once on a slow Windows runner, on the list of known timing checks since 2.96).
- `310o` (o4), new in this release, ended its measured job with a signal; on Windows that ends the door's own process
  at once and no peak is recorded, so the check was red in its first online run. The job now ends by itself.

## What changes without a setting

Three things, for a studio that changes nothing in its files:
1. **A lane that clashes with a queued lane is refused at hand-in** where the engine has a compile command and a
   train. Since 2.92 such a lane was queued and marked. `engines.<x>.queueCompile: false` restores that.
2. **Rules runs, compiles and after-land steps are watched for hangs** (15 idle minutes; `engines.<x>.hang.min: 0`
   turns it off). Their output passes through the harness's wrapper while they are watched.
3. **The disk line is a measurement**, and "the janitor can free" counts idle copies of paused and queued tasks.
   Nothing more is removed unless `disk.pruneUnderGb` (or the new budget) is set, as before.
Everything else needs a studio's own setting or command.

## Size

Against 3.0.0: `harness/` 346 modules (-1) and 89,699 lines (-641); 394 test units (+8: six removed, fourteen added);
`STUDIO_*` settings 776 (-4); npm commands 141 (-24); doc pages 81 (+0). The cuts took out 13 modules and about 2,950
lines; the thirteen requests and the bench put 12 modules and about 2,300 lines back, so the release that adds the
most in a month is still smaller than the one before it. The new settings are keys in `studio/game.json`, not
environment names.

## Limits, said plainly

- **Nothing new has run on Windows outside the online checks, on a real Unity, or in a real session.** The hang
  watch ends process trees and pipes output on Windows by paths that only the online units have exercised.
- **Land ahead has never seen two real editors.** It is off by default; it needs a second gate, memory for two
  editors, and a land script that honours `STUDIO_LAND_PROBE` and `STUDIO_LAND_VERIFIED`.
- **The harness scores nothing and starts no outside tool.** The judge, the scenarios, the clips, the runners and the
  check commands are the studio's; the harness runs them, keeps the results and raises the alerts.
- **Not built:** starting cloud workers (cloud work is tracked as a runner of outside work); generating the Play Mode
  map from an engine's own files (the map is kept current from recorded gaps); a shared object store for work copies
  (sparse copies exist: `engines.<x>.sparse`); reading approvals from chat reactions; an overseer the harness itself
  launches (the wake command starts whatever the studio configured).
- **The removals rest on one studio's month.** Each removed feature is in git history under its 3.0.0 name.
- **The bench is a model:** stand-in tests, scaled time, no conflicts between lanes.
- **Open:** a Windows self-test shard hung once in the first balanced run and not again (P-415).

## For a studio taking it

`npm run upgrade -- --merge origin/main`, between trains, from 2.99 or from 3.0. Nothing must be set. Worth
setting on an engine studio with a full disk and long trains: `disk.pruneUnderGb` (if unset), `engines.<x>.dropQueued:
true`, `disk.sweep` for known temp leaks, `play.focus.view` for art folders, `laneChecks` for the studio's own art
checks, `watch.heartbeats[].wake` for the overseer. If you used one of the removed commands, the table above says
what stays in its place.
