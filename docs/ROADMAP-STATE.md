# Where the Grand Rework stands

One page, updated after each merged wave. The plan is the wave brief of 22 December 2026 and the audit "Unity factory re-grade and
roadmap at 5209f233". Each number was counted on the commit it names; each check names its run.

| Wave | State | Merged as | CI evidence |
|---|---|---|---|
| 1A: merge blockers | merged | `b9fdf60f` (PR #124) | `ci` run 51250228663: 31 jobs passed, 0 failed (Linux Node 22 and 24, Windows). `unity-versions` run 51250228662: editors 6000.3, 6000.6, 6000.7 |
| 1B: hardening | merged | `579e8ac8` (PR #125) | `ci` run 51270262614, second attempt: 28 jobs passed, 2 skipped, 0 failed. `unity-versions` run 51270262562. A built Linux player played three games to a win for 61 s, run 51247175189 |
| 2: the diet | merged | `6ded851b` (PR #128) | `ci` run 51371445904: 12 jobs passed, 2 skipped (they run on `main` or on the owner's PC), 0 failed, 13 minutes, Windows on 4 machines. `unity-versions` run 51371445833: editors 6000.3, 6000.6, 6000.7, and a new game built and played |
| 3A: from a sentence to a game (rows 1 to 5) | merged | `d0dd338e` (PR #129) | `ci` run 51398693472: 14 jobs passed and the release summary, 2 skipped (they run on `main` or on the owner's PC), 0 failed, 15 minutes. `unity-versions` run 51398693470: three kits in three editors, three sentences made into games, built, played and filmed; 6 passed, 0 failed. **`main`'s own run 51402113648 was red**: the three Windows builds, which only `main` ran, refused a folder that is not committed. Mended in PR #130, and a pull request builds one now. The same PR mends the open-editor land of #129: its setting was refused by the config check, and a red validator of the open editor counted without a cold one |
| 5.1.1: what a real session found | merged | PR #131 | `ci` run 51546785671 on `ae08aa6c`: 16 jobs passed, 1 skipped (the owner's PC), 0 failed. `unity-versions` run 51546785633: three kits in three editors, three games made, built and played |
| 5.2.0: the overseer | merged | `ef2f56fa` (PR #132) | `ci` run 51564816769 on `main`, second attempt (the first stopped at a Docker Hub refusal) |
| 5.3.0: Three.js, the second engine | merged with the commit that holds this line | PR #133 | the pull request's own runs |
| 3B | ordered anew below; waits for the owner's look at the playable demo | | |

## Counts

| | `main` after 1B (`579e8ac8`) | `main` after 2 (`6ded851b`) | `main` after 3A (`d0dd338e`) | goal |
|---|---|---|---|---|
| `harness/**/*.mjs` lines | 147,455 | 49,463 | 50,911 | 65,000 |
| the same in bytes (lines were made longer, so both are given) | 9.67 M | 2.44 M | 2.51 M | |
| `harness/**/*.mjs` files | 722 | 274 | 285 | |
| largest import cycle, modules | over 30 | 6 | 6 | 30 |
| settings a person may set | 682 | 55 | 55 | ~65 |
| npm commands | 154 | 24, and 19 old names for one release | the same | 24 |
| required and deep gates | 37 | 15 | 15 | |
| pages in `docs/` | 98 | 26 | 26 | ~25 |
| rules, roles and skills an agent reads, bytes | 97,343 | 24,403 | the same | |
| `qa/**/*.mjs` lines | 122,182 | 19,980 | 22,232 | |

## What is proven, and how

In real Unity editors and built Linux players, in CI:

- Each of the three kits opens, compiles and passes its tests in 6000.3, 6000.6 or 6000.7 (`unity-versions`) and in 6000.3 (`ci`).
- Three sentences become three directed games of three kinds. Each is built, played with real keys and buttons, saved, loaded, and won by its policy.
- A changed rule is a new ten-second clip of a built player 10 to 13 seconds later, without the editor, on a machine with no graphics card
  (`scripts/clip-smoke.mjs`). The same rules and seed twice give the same game.
- The harness's readers understand what a real editor writes: a pass, a red test, a file that does not compile, a quarantine.

With C# rules on .NET, and no editor:

- A sentence, a yes, and a directed game that its policy wins on nine seeds, through the console's own buttons (`qa/verify-direction.mjs`).
- Each of the benchmark's twenty tasks is refused untouched and accepted with the solution kept beside it (`node scripts/bench.mjs check`).
- Ten recorded tasks behave as they did before wave 2, from added to landed or refused (`qa/verify-replay.mjs`). Two answers name other
  files since 3A, because the demo they play on moved to `qa/fixtures/kits/ledger`.

One real session (Sonnet 5.6, 50,000 tokens, 52 seconds) was the overseer of a studio stuck on purpose: it answered a question from the game's own rules, sent back a
branch whose agent had emptied a test, and dropped a task that contradicted itself. It was not given the purchase or the signature. It has not run for days unattended.

In Three.js, with Node and a real browser without a window (`qa/verify-threejs.mjs`, Linux and Windows):

- Thirty planted faults are refused by name; a lane that skips, empties or drops a test or changes how the game is built waits for the owner.
- A lane lands through every stage, the built game opened and played to its end three times. With all twelve modules off it still passes, and they are not in the build.
- One real session (Sonnet 5.6, low effort, 86,000 tokens, 13 minutes) took a task from the board: rain with puddles in the rules, drops, sound, a migration for old
  saves, tests, recorded games renewed with a reason. It passed every check the first time it handed in; the train landed it. What confused it is mended in 5.3.0.
- `npm run engine -- modules physics off` landed as a commit of its own on a second game.

On stand-ins only: sessions, trains and money (made-up repositories, a stand-in Unity, scripts for models); the land with an open editor;
takes filmed as a set; every paid generator.

## What is not proven or not done

- **The benchmark has run once, small**: one model, six tasks, one try each ([RESEARCH.md](RESEARCH.md)). The arms that compare instructions have not.
- **Nothing carries a feature over many tasks.** A task's brief does not say what the tasks before it built, and there is no page for a feature.
- **Three.js is new.** Speed was never measured on a real graphics card or phone, sound was not listened to, no shop package, takes, live tuning or asset refinery,
  no loading of outside models with skeleton animation yet, and a game made elsewhere cannot be taken in by a command.
- **An approved asset does not reach a game by itself**: the refinery writes to `Assets/Art`, the kits load `Resources/Props`. No rig, no skeleton animation.
- **A long game saves slower and slower**: the save holds every action since the start (a reviewer measured 1.6 s after an hour of play).
- **No path for a big repository**: every lane is a whole checkout, no LFS, no shared Library.
- **The sentence is not understood, only searched for words.** "Only my drone can shoot" gives an arena at night, and no drone. Characters and props are the
  kit's own; entity sheets and made assets are rows 6 to 8.
- No paid Meshy, ElevenLabs or Vertex call was made. `retextureMeshy()` has no command.
- The open editor (`engines.unity.landWarm`, and `npm run engine -- editor check`) has met a stand-in only, and is off by default.
- The purity check of the C# rules reads text (N20). It needs a Roslyn analyzer (row 12).
- No run on a real Windows workstation with a GPU: the owner's PC was building a game, so nothing ran there. Sound was never listened to by a person.
- `main`'s own `ci` run after 1B (51306358933) stays red: the old Windows self-test ran into its limit. Wave 2 took those self-tests out.
- Two leftover probe branches cannot be deleted from here: `unity-probe/a`, `unity-probe/w1b`.

## What five reviewers gave it, 24 December 2026

Five sessions of Claude Sonnet 5.6, each with one field, the same scale and the order to prove every claim. They read `9e0a3e41`, before the fixes of 5.1.1. One model
gave all five, so take them as one careful opinion in five parts. "AAA" is the same strict scale for a big, high-budget game.

| Field | Today | For AAA | Worst gap |
|---|---|---|---|
| Agentic coding | 5.5 | 3 | nothing carries a feature over many tasks |
| Harness and security | 5.5 | 2.5 | judges could be hollowed out (mended in 5.1.1); no path for a big repository |
| Unity engineering | 5 | 1.5 | no streaming, no authored scenes, one flat state |
| Game design | 4 | 1.5 | one short round; the sentence changes the look, not the game |
| Art, animation, audio | 3.5 | 1 | an approved asset does not reach the game; no rig, no skeleton animation |

## Next

For Three.js first: **take in a game made elsewhere** (the owner has six, Hatchfield among them): its rules folder named, its tests run, its judges on, step by step. Then
models with skeleton animation in the kit, and a second look at speed on the owner's phone.

The order of wave 3B follows the lowest scores. Every row ends in something the owner can play.

1. **A hero that is really there**: an approved model goes to the slot the game loads, one skeleton with shared clips (idle, run, jump, hit, die), proven in a built player.
2. **What breaks as a game grows**: a save without the whole action log, a URP asset for each quality level, a neighbour search for crowds.
3. **A page for a feature**: what it is, when it is done, and what each landed task added; the brief of the next task quotes it. The benchmark gets features of five tasks.
4. **More than one round**: levels in an order with something new in each, unlocks, then characters, dialogue and quests as data. A check that weak play loses.
5. **One slice of 10 to 15 minutes** to the best standard this can reach, judged by the owner and by players, before any wider content.
6. **A big repository**: LFS, partial lane checkouts, a shared Library, then streamed levels.

Before row 1: the owner plays the three kits, makes the owner key (`npm run approve -- keygen`, on a machine where no agent runs), and sets what assets may cost.
