# Where the Grand Rework stands

One page, updated after each merged wave. The plan is the wave brief of 22 December 2026 and the audit "Unity factory re-grade and
roadmap at 5209f233". Each number was counted on the commit it names; each check names its run.

| Wave | State | Merged as | CI evidence |
|---|---|---|---|
| 1A: merge blockers | merged | `b9fdf60f` (PR #124) | `ci` run 51250228663: 31 jobs passed, 0 failed (Linux Node 22 and 24, Windows). `unity-versions` run 51250228662: editors 6000.3, 6000.6, 6000.7 |
| 1B: hardening | merged | `579e8ac8` (PR #125) | `ci` run 51270262614, second attempt: 28 jobs passed, 2 skipped, 0 failed. `unity-versions` run 51270262562. A built Linux player played three games to a win for 61 s, run 51247175189 |
| 2: the diet | merged | `6ded851b` (PR #128) | `ci` run 51371445904: 12 jobs passed, 2 skipped (they run on `main` or on the owner's PC), 0 failed, 13 minutes, Windows on 4 machines. `unity-versions` run 51371445833: editors 6000.3, 6000.6, 6000.7, and a new game built and played |
| 3A | row 1 on the branch `wave-3a-kits` | not yet | |
| 3B | not started | | |

## Counts

| | `main` after 1B (`579e8ac8`) | `main` after 2 (`6ded851b`) | goal |
|---|---|---|---|
| `harness/**/*.mjs` lines | 147,455 | 49,463 | 65,000 |
| the same in bytes (lines were made longer, so both are given) | 9.67 M | 2.44 M | |
| `harness/**/*.mjs` files | 722 | 274 | |
| largest import cycle, modules | over 30 | 6 | 30 |
| settings a person may set | 682 | 55 | ~65 |
| npm commands | 154 | 24, and 19 old names for one release | 24 |
| required and deep gates | 37 | 15 | |
| pages in `docs/` | 98 | 26 | ~25 |
| rules, roles and skills an agent reads, bytes | 97,343 | 24,403 | |
| `qa/**/*.mjs` lines | 122,182 | 19,980 | |

## What is proven, and how

- Three real Unity editors open, compile and test the shipped template in CI (`unity-versions`).
- A real Linux player built in CI is played by clicks and keys, with its frames looked at.
- Ten recorded tasks behave as they did before wave 2, from added to landed or refused (`qa/verify-replay.mjs`, C# rules on .NET).
- A studio made from nothing works by itself until its games are landed (`qa/verify-walk.mjs`), with stand-ins for the model and the editor.
- Every required gate is red for a planted fault and green without it (`qa/verify-gates.mjs`), and the land refuses 66 cases (`qa/verify-land.mjs`).

Everything about sessions, trains and money is proven on stand-ins: made-up repositories, a stand-in Unity, stand-in model programs.

## What is not proven or not done

- `main`'s own `ci` run after 1B (51306358933) is red in its summary: the old Windows self-test, shard 2, ran into its 90-minute limit.
  Wave 2 took those self-tests out.
- No real model session has worked in the smaller harness yet.
- No paid Meshy or ElevenLabs call was made. `retextureMeshy()` has no command yet.
- The purity check of the C# rules reads text (N20). It needs a Roslyn analyzer.
- "Keep" in the Director Console still holds the server while it works.
- The open editor (`npm run engine -- editor check`) has met a stand-in only.
- No run on a real Windows workstation with a GPU: the owner's PC was building a game, so nothing ran there.
- The template game is plain to look at. Wave 3A starts there.

## Next

Wave 3A, row 1: three genre kits with `harness/error-memory.mjs` behind them; then rows 2 to 5; then stop for a playable demo.
