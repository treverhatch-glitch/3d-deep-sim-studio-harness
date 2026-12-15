# Status of the 2026-12 overhaul (branch fable/overhaul-1215)

Written when C6 was committed. The full 4-shard self-test was not completed on the final commits: the owner stopped the
container runs on 12-15 and Patch runs it on the Windows PC. What did run is in `fable-run-checkpoint.md`.

## Gate 0

- Harness repository main: `4c26c80f` (unchanged 12-13 to 12-15). The branch on GitHub is built on a copy of that tree's
  harness, qa, scripts, docs and cartridges (commit `7633f82`), because the local history holds 1.18 GB of game assets that
  must not be pushed; the bundle in the exchange folder holds the same patches on the true base.
- Selftest baseline (4 shards, cloud container): 4,106 pass, 10 fail. The ten failing names are in the checkpoint; they are the
  same before and after this work and are not caused by it.
- Bench on the baseline: B1, B2, B3, B4a, B4c, B5 fail; B6, B7, B8 fail closed (missing symbol); B4b passes.
- Game repository: read only. `unity/main` moved during the run (`6cc2c63e` on 12-13, `1c6e888c` on 12-15); the one patch
  for it is made against `1c6e888c`.

## What each commit does, and its bench

| Commit | Files | Bench cases that pass |
| --- | --- | --- |
| C1 the immutable grader | 38 added | (the grader itself) |
| C2 start gate, red to decision, hotfixes | 6 added, 27 changed | B1 B2 B3 B4a B4b B4c |
| C3 two-phase out of propose mode, pre-land playthrough, hang watch, engine lanes for aider | 6 added, 12 changed | + B7 |
| C4 machine room, janitor, cleanups, standard practice | 16 added, 11 changed | same as C3 |
| C5 Play selection default, warm editor by contract, game clock | 3 added, 12 changed | + B5 |
| C6 doctor, contract table, registry, cartridge, handoff | 21 added, 3 changed | all ten |

Measured on the bench (virtual time, recorded data): red to decision 13.9 / 13.7 / 153 minutes before, 1.9 minutes after, with
no person and no wasted round (B1, B2, B3). Pre-land critical path: at least 30 minutes shorter on each of the 10 recorded
full-Play trains; the 23.6-minute train is not slower (B7). Play selection: mean share 0.763 before, 0.660 after (B5).
None of this was measured on a live train: no studio session or train was run by this work.

## Tests whose expectation changed (everything else is fixture setup or new)

- `380f1`: the two-phase defaults it pins are now revert "auto" and postPlay "rest" (owner decision 2026-12-13).
- `3.10 (i2)` and `3.10 (i7)`: the default of play.focus.unmatched is now "smoke"; both checks also pin the "full" behaviour.
- Fixture setup only (no assertion touched): auto-start turned on in the fixtures of 18 test files (the supervisor now obeys
  auto-start off, bench B4a); `unmatched: 'full'` written into 9 fixtures that are about the full behaviour.

## Two things to know before merging

- A land script that says it does not honour the quarantine (the game's script says so for Play Mode today): with targetRed
  "past" the train stores the 48-hour quarantine and the fix task, and does not run past the red; the lanes wait as they do
  for a red target. `land-contract-echo.patch` and R-items in `queued-tasks.json` are the game's part.
- `2.63.0 (j5)` (one Unity train at a time) fails in the cloud container on the base tree as well when two shards run at
  once: it times a 5-second stand-in. It is listed apart from the ten baseline failures in the checkpoint.

## Not done, or only partly

- 5.1.6 default answer to an ask unanswered for 30 minutes: not built (the escalation cap of 3.70 is unchanged).
- H5 (b) first-call probes: need a native Windows shell; not run.
- 7.2 parallel Play: the admission arithmetic and the hint ship; running the two halves at once is the land script's part.
- 7.4: the parts of a rules run already start longest first up to K at once; class-level balancing ships as a planning
  command (`node harness/rules-times.mjs over | shards`), not wired into the shard list (shards are filters, not class lists).
- 7.6 GPU claim: the exclusive group exists and a tour can take it; the post-land build still runs under the engine's own claim.
- X3 (c) cartridge: built and tested; records nothing until a runner gives per-test keys.
- X4 asset law (optimize --check, budgets, costMB): not built.
- X8: none of its eleven items was built.
- X10: footprint owners feed the alone-proof; lanes are not regrouped into separate land runs (one land run per batch is
  the faster green path, and reordering the merge chain would change which lane a conflict defers).
- Engine adapters' BEST-PRACTICES.md / tooling.json, the scout role and the test-efficiency overwatch: not built.
- The walkable-area check (roadmap item 4): its tests pass and no failing case was found; it needs the symptom or a real export.
- T6 (one real train) was not run.

## Subtraction

- Deleted files: none. Retired settings: 0. Settings count: 703 before, 703 after (the ratchet in scripts/settings-tiers.json);
  the eight new hints to a land script are keys of the existing STUDIO_ENGINE_TUNE JSON, so no name was added.
- No setting was provably dead: each off switch of the 3.4.x mechanisms has a test that turns it off, and no test may be
  deleted (I4). Removing them is a separate, owner-approved change.
- Cut before it landed: a second janitor module, a second infrastructure-retry module, a second Windows commit-charge probe
  and two test-only environment names were merged into the existing code instead of being added.
- Superseded workarounds: the manual land-hang watch script (by the train's own watch); a person's `train decide` for a red a
  lane owns or a red on the target with targetRed "past" (by the owner proof and the 48-hour quarantine); manual deletion of
  kept builds and caches under disk pressure (by the janitor's standing trigger).
- Net lines: +13,514 / -156 over 140 files against the base tree (of which bench/ 4,199 and qa/ tests about 4,900).

## Open harness and upgrade items (status columns only; classification)

| Item | Class | Note |
| --- | --- | --- |
| H-1 liveness trusts a bare pid | still_open | not in this work |
| H-2 task add default track | still_open | C2 touched only its help and JSON refusals |
| H-3 supervisor RAM cap | fixed_by_branch (part) | no new session under 8 GB of commit headroom (C4) |
| H-4 train logs | still_open | |
| H-5 unity train rules check | still_open | |
| H-6 Line Producer builder cap | still_open | |
| H-7 supervisor / lanes | still_open | |
| H-8 train merge step | still_open | |
| H-9, H-10, H-12, H-14, H-15, H-16 local patches | still_open | uncommitted on the PC; not ported (not on main) |
| H-11 disk floor against the estimate | fixed_by_branch (part) | the janitor's floor comes from the measured worktree (C4) |
| H-13 engine work copies are full copies | still_open | |
| H-17 aider on Vertex in the wrong folder | fixed_by_branch | C3 |
| U-1 lane disk | still_open (part) | the janitor prunes; no shared library |
| U-2 unbounded caches | fixed_by_branch | janitor.caches (C4); needs the game.json proposal |
| U-3 faster test stage | still_open (part) | C3 to C5 |
| U-4, U-5, U-7, U-10 | out_of_scope | |
| U-6 unanswered asks | still_open | see 5.1.6 |
| U-8 smart red triage | still_open (part) | flaky tests kept out of the ranker (C2) |
| U-9 resume a red train | still_open | |

## Roadmap items

1. One-train consolidation: not started.
2. Direct visual checking: not started.
3. The look pipeline contract: not started.
4. The walkable-area check: no defect reproduced (see above).
5. Role and prompt simplification: not started; briefs gained the standard-practice section (C4).
