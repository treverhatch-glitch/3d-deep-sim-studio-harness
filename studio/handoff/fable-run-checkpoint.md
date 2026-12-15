# Run log of the 2026-12 overhaul (one short block per commit)

Commit ids are in the copy of this file in the exchange folder (a commit cannot name itself).

## Gate 0 (12-15, base tree, cloud container, 4 shards)

4,106 pass, 10 fail. The ten names, the same before and after this work:
`2.35.0: no script finds its own path from a URL pathname`, `2.58.0 (F1): npm run verify runs the gates apart`,
`2.69.0 (q, 1): K respects the machine budget`, `2.73.1 (B-59): every child_process call ... windowsHide`,
`2.80 (f, N12): qa/test-golden.py exits 0`, `2.87 (a) comments`, `3.50 (a6): docs/SETTINGS.md is the panel only`,
`3.50 (b1): the size ratchet`, `3.50 (b4): no marker word`, `without typescript, map find says it can't read the code`.
Apart from those: `2.63.0 (j5)` fails on the base tree too when two shards share the two cores (it times a 5-second stand-in).

## What was run, and what was not

- The full 4-shard self-test was NOT completed on the final commits. The owner stopped the runs on 12-15 18:40 ICT
  (about 3.3 hours per commit on the 2-core container); the full run is Patch's, on the Windows PC.
- C2, an earlier version: all 4 shards. 4,130 pass; 19 failures beyond the ten. 18 were fixed afterwards and their units run
  again and pass (seven came from three defects of C2 itself, eleven from test setups that needed auto-start on); the 19th
  is `2.63.0 (j5)`.
- C6 (all commits together): shard 1 of 4 complete, 1,105 pass, no failure beyond the ten except one test of C4's own
  (its setup; fixed, passes). Shard 2 stopped at 1,065 pass with no failure beyond the ten and `2.63.0 (j5)`.
  Shards 3 and 4 were not run on C6. C3, C4 and C5 had no full run of their own; their own and neighbouring units were run.
- Bench, graded mode: C2 passes B1 B2 B3 B4a B4b B4c; C3 and C4 also B7; C5 also B5; C6 all ten. The same ten pass on the
  true base (the bundle) in the PC's VM.
- The docs and settings gate passes on every commit; the settings count is 703 before and after.

## C2: start gate, red to decision, hotfixes

- One gate for every start (auto-start, wind-down, weekly share, quota mark); API-pool builders are judged by their own budget.
- The gate sits after the budget stop, routing and the refusals that say who may start what, before any lock or spawn.
- A red a lane owns goes to that lane's run alone; a red no lane owns, with targetRed "past", is quarantined for 48 hours with one fix task.
- A land script that says it does not honour the quarantine: the quarantine is stored and the train does not run past the red.
- Fixture setup only in 18 older test files (auto-start on). Bench: 6 of its 6.

## C3: two-phase out of propose mode, the pre-land playthrough, the hang watch, engine lanes for aider

- Two-phase defaults: revert "auto", postPlay "rest" (check 380f1 pins the new defaults). `on` is still a setting.
- The playthrough runs before compile-first and drops the lanes it names; a hung, GPU-lost or crashed step is retried once.
- A builder on aider commits in its engine lane with exact-case paths and hands in to the engine train.
- Bench: 7 of its 7 (B7: at least 30 minutes off each of the 10 full-Play trains).

## C4: machine room, janitor, cleanups, standard practice

- No new session under 8 GB of commit headroom (Windows); second Play stage only with room.
- The janitor's standing trigger: kept builds and listed caches go first under the disk floor.
- A stale "after" link whose gate landed and shares no name is removed with one event; 24 standard practices go into briefs.
- Run hints (recycle, lanes, parallel Play) travel as keys of STUDIO_ENGINE_TUNE: no new setting name.
- Bench: same 7 as C3.

## C5: Play selection, warm editor by contract, game clock

- play.focus.unmatched defaults to "smoke" (checks 3.10 i2 and i7 pin both the default and the "full" behaviour).
- The warm editor comes on only when the land script's echo line says it honours it.
- A fixed-tick game clock and its lockstep hint; no real-time wait is changed in the game (see T-1697-game-time-waits.md).
- Bench: 8 of its 8 (B5: mean Play share 0.763 to 0.660 over 13 landing merges).

## C6: doctor, contract, registry, cartridge, handoff

- `npm run features -- doctor`: 14 features, each IN_EFFECT, NOT_HONOURED, OFF or UNKNOWN from evidence.
- The land contract table and its echo templates; the game's patch is `land-contract-echo.patch` (not applied here).
- The autonomous standards registry (26 entries, 4 open gaps) and its audit line.
- 26 queued tasks for the board, applied by `apply-queued-tasks.mjs` (dry run unless told).
- Bench: 10 of 10.
