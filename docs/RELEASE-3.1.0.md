# 3.1.0: a lighter harness, and a yardstick for trains

Released 2026-11-29, a day after 3.0.0. For a studio already on 3.0 nothing changes in how a train or a session
behaves, with one exception named below (a fix for studios whose rules checks run focused). Only this page and the one
for 3.0.0 are kept; older release notes are in git history.

## Why

Two things were missing after 3.0. The owner's standing order is to take out what is not used, and nobody had
measured what is used. And 2.99 had shown that every test can pass while the train as a whole gets slower: nothing in
the harness could say whether a release made trains faster.

## What the records said

One real studio's event log, 31 October to 29 November: 117,851 events of 376 types, 1,357 tasks added, 1,050 done.
Seventy modules whose events never fired were surveyed, one page each: what it does, how it is started, what still
calls it. Most turned out to be in use or wired into a default path. The ones below never ran and stood alone.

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

**The first full comparison** (2.99 against 3.0.0 on the studio-shaped busy day, about 75 real minutes a side) is
not in this page yet: its table is added here when both sides have run.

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
  ".env settings reach every command" check drives `health --write`.

## Size

Against 3.0.0: `harness/` 334 modules (-13) and 87,389 lines (-2,951); 382 test units (-4: six removed, two added);
`STUDIO_*` settings 773 (-7); npm commands 141 (-24); doc pages 77 (-4). That is a trim of about 3%, not a halving:
the event log shows most of the harness in real use.

## Limits, said plainly

- **The evidence is one studio and one month.** A feature that studio never used may be one another would have.
  Each removed feature is in git history under its 3.0.0 name.
- **The bench is a model.** Stand-in tests, scaled time, no conflicts between lanes. It can show that one release
  lands more than another on the same made-up day; it cannot say what a real studio will land.
- **Nothing here ran on a real Unity or a real session.** The focus-check fix is pinned by units and the bench only.
- **Not built:** an overseer the harness itself starts and restarts (it needs the owner's decision on what such a
  session may sign).

## For a studio taking it

`npm run upgrade -- --merge origin/main`, between trains, from 2.99 or from 3.0. Nothing to set. If you used one of
the removed commands, the table above says what stays in its place.
