# Check-scoping (a-lite): what is ready, what waits

The owner said yes on 17 Dec 2026 to both halves. They are settings of `studio/game.json` (protected), so they ship here
as proposals, not as edits.

## 1. Reads lists for the six whole-tree rules parts: ready

`node studio/handoff/check-scoping/make-proposal.mjs --out studio-proposals/<ID>.json` writes the proposal from the
studio's own settings (the six keys are the studio's own filter strings, so they are not copied by hand).

Each of the six parts selects tests out of the one test assembly, so each gets the same list: everything that assembly
compiles (`tools/SimTests/SimTests.csproj` on unity/main `2c4776448`), the rules data folders (`rules.inputs`) and the
paths already listed under `shards.looseRestOnly`. A change outside the list (game settings, editor code, other tools)
no longer runs the six parts again.

Not verified: no file-access trace of the six parts exists, so the list is the safe superset and not a per-part list. A
narrower list would be a guess, and a file left out of a list never runs that part again. The task "trace what each
whole-tree part reads" is in `studio/handoff/queued-tasks.json`.

## 2. One owner part for Slice/Logic: waits for a game-side step

Patch's own study (`game/hatchfield/tools/t1721/README.md` on the PC) found that it cannot be done by settings alone
today: the tests that read the Slice pure-logic files sit in the same namespace as the Sim tests, no filter selects
"the Slice tests", and their names match 35 Sim part filters by substring.

The step (engine track, in the game repository; queued in `queued-tasks.json`): move every test in the plain test
project that reads `Hatchfield.Slice` into namespace `Hatchfield.Slice.Tests`. After it lands,
`slice-logic-owner-after-namespace-move.json` is the proposal to apply. It must not be applied before.

## 3. Already on the PC

`^Assets/ThirdParty-CCBY/` in `engines.unity.rules.focus.ignore` (Patch, 17 Dec 15:37). This update does not touch
`studio/game.json`, so it stays.
