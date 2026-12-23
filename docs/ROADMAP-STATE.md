# Where the Grand Rework stands

One page, updated after each merged wave. The plan is the wave brief of 22 December 2026 and the audit "Unity factory re-grade and
roadmap at 5209f233". Each number here was counted on the commit it names; each check names its run.

| Wave | State | Merged as | CI evidence |
|---|---|---|---|
| 1A: merge blockers | merged | `b9fdf60f` (fast-forward, PR #124; #122 was closed for it) | `ci` run 51250228663: 31 jobs passed, 0 failed (Linux Node 22 and 24, Windows). `unity-versions` run 51250228662: editors 6000.3, 6000.6 and 6000.7 |
| 1B: hardening | PR #125 | not yet | see the pull request |
| 2: the diet | in work on `wave-2-diet` | not yet | none yet |
| 3A, 3B | not started | | |

## Counts

| | `main` before (`935b42b9`) | after 1A (`b9fdf60f`) | 1B branch |
|---|---|---|---|
| `harness/**/*.mjs` lines | 117,638 | 146,631 | 147,455 |
| `harness/**/*.mjs` files | 532 | 716 | 722 |
| `docs/**/*.md` files | 99 | 97 | 98 |
| npm scripts | 150 | 154 | 154 |
| `STUDIO_*` names in the settings list | 707 | 686 | 686 |

Waves 1A and 1B add checks, so the harness is larger than before them. Wave 2 only deletes.

## What is proven, and how

- Three real Unity editors open and compile the shipped template in CI (`unity-versions`).
- A real Linux player built in CI played three games to a win for 61 seconds, with its frames looked at (run 51247175189, 1B branch).
- Everything about landing, trains and reviews is proven on stand-ins: made-up repositories, a stand-in Unity and stand-in model
  programs. No check here says otherwise.

## What is not proven or not done

- No paid Meshy or ElevenLabs call was made. `retextureMeshy()` has no command yet.
- The purity check of the C# rules reads text (N20). It needs a Roslyn analyzer.
- "Keep" in the Director Console still holds the server while it works.
- No run on a real Windows workstation with a GPU: the owner's PC was building a game, so nothing ran there.

## Next

Merge PR #125 when its CI is green, then open the first Wave 2 pull request from `main`: replay fixtures, `harness/engines/` behind
one contract with the CI layer check, and the deletion of Godot, Unreal, the vault, stats, dialogue and the extra providers.
