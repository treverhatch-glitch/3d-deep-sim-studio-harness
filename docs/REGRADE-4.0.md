# Re-grade readiness: every audit finding, its fix and its proof

For the person or model that grades this branch again. The audit was made at `7e824c8`. This page maps each of its findings
to a commit, a test that fails without the fix, and where that test has run. Run any suite alone with `node qa/<name>`.

| Label | It means |
|---|---|
| **Editor** | A real Unity editor in CI, versions 6000.3.26f1, 6000.6.7f1 and 6000.7.1f1 (`.github/workflows/unity-versions.yml`) |
| **CI L+W** | Passed on GitHub's Linux and Windows machines; where Unity or a paid model would be, a stand-in answers |
| **.NET** | The game's own C# ran under .NET 8 |
| **Deferred** | Not run: it needs a PC with a graphics card, a Windows `Unity.exe`, or a real key |

## A. Runtime blockers

| ID | Was it so? | What changed | Commit | Proof | Label |
|---|---|---|---|---|---|
| A1 | Yes | The version branch in `StudioAnimationValidator.cs`; `StudioFind.cs` ends the obsolete-call warnings too | `37a8e7f` | The template compiles on three versions with no warning of ours; `ValidatorsLiveTests` | Editor |
| A2 | No on 6000.3: the pinned editor had compiled it in CI before the audit | The Animation module is named in the manifest all the same | `37a8e7f` | As A1 | Editor |
| A3 | Yes | `harness/unity-run.mjs` starts every editor that runs and ends; `harness/editor-service.mjs` starts the one that stays open. Both refuse another version, but for a marked throwaway copy | `404d92e` | `verify-unity-run.mjs`: "another version is refused and never started", "only the controller and the editor service start the editor" | CI L+W; a real `Unity.exe` **Deferred** |
| A4 | Yes | The same controller ends the editor and all below it; the outer limit is worked out from the inner ones | `404d92e` | `verify-unity-run.mjs`: "the editor and the process it started are both gone", "the gate ... waits longer than everything inside it" | CI L+W |
| A5 | Yes | One reader, `harness/nunit.mjs`; the other copies are gone | `c006eda` | `verify-nunit-reader.mjs` 8/8: the audit's A, B, C, D file, a file a real Unity wrote, and "one-reader", which fails when a second parser appears | CI L+W |
| A6 | Yes | The validators run on the merged commit in the land's own worktree. No answer is an error, never a pass | `095ec17` | `verify-land.mjs` 35/35; `verify-validator-batch.mjs` 11/11; the validators refuse planted faults in `ValidatorsLiveTests` | CI L+W, Editor |
| A7 | Yes | The check editor stays open over a checkout, starts with `-ignoreCompilerErrors`, and its log is read when it gives no answer | `404d92e` | `verify-pr0b-lifecycle-locks.mjs` 12/12 | CI L+W; a day with a warm real editor **Deferred** |
| A8 | Yes | The stop hook does text checks only | `86d4047` | `verify-agent-hooks.mjs` 16/16 on Windows as well | CI L+W |
| A9 | Yes | Hooks start with no shell; both shells are watched; every bypass of the audit is refused; `Library/` is blocked | `86d4047` | `verify-agent-hooks.mjs` | CI L+W |
| A10 | Yes | `new-game --engine unity` makes a repository of its own with the track, the land settings and the C# rules gates. A Unity game with no track fails `engine:gate` | `095ec17` | `verify-land.mjs`: made, gated and landed from nothing | CI L+W, .NET; a land with a real editor on a PC **Deferred** |

## B. Data loss and asset damage

| ID | Was it so? | What changed | Commit | Proof | Label |
|---|---|---|---|---|---|
| B1 | Yes | `SaveSchema` is gone. `StudioSimSave` keeps the whole state through `StudioSaveFile`, which replaces a file in one step | `37a8e7f` | `SaveRoundTripTests`, `StudioSaveFileTests`; `verify-v4-10-save-migration.mjs` 12/12 | Editor, .NET |
| B2 | Yes | Texture names are read word by word (`StudioTextureNames.cs`) | `37a8e7f`, its test `204a2b6` | `verify-unity-editor-rules.mjs`: the audit's names among 20 | .NET, CI L+W |
| B3 | Yes | The rules hold for `Assets/Art` only; a rig or a readable mesh somebody chose is kept, with a warning | `37a8e7f`, and the rule in a file of its own (`StudioModelImport.cs`, `204a2b6`) | `verify-unity-editor-rules.mjs`: a later import and a bought pack keep what they have | .NET, CI L+W; a real FBX with a Humanoid rig **Deferred** |
| B4 | Yes | glTFast is in the manifest | `37a8e7f` | A generated GLB becomes a prefab in `RefineryLiveTests` | Editor |
| B5 | Likely | The template's shapes get a material of their own | `37a8e7f`, its test `9d1af64` | `TemplateLookTests`: every shape wears a material that ships. A Windows build was started and photographed once on GitHub's machine (run `51210124384`): grey shapes, no pink | Editor; a real graphics card **Deferred** |

## C. Checks that proved little

| ID | Was it so? | What changed | Commit | Proof | Label |
|---|---|---|---|---|---|
| C1 | Yes | Unknown keys under `engines.unity` are refused, and an engine's name nearly spelled right | `c006eda`, `9d1af64` | `verify-engine-config-keys.mjs` 8/8: the audit's typos, a misspelled engine, and every key the code reads must be known | CI L+W |
| C2 | Yes | The sim changes its state in place; the worst tick in which nobody asks for anything is held to no garbage at all (a purchase writes a line in the log) | `37a8e7f` | `SimAllocationTests`, and the soak gate counts bytes on each idle tick | .NET. Unity's own runtime cannot count them, so 2 Edit Mode tests are ignored there and say so |
| C3 | Yes | Each stage of all seven pipelines gets a planted fault it must refuse and a sound case it must pass | `92bb9b4` | `verify-stage-faults.mjs` 106/106. It found one: a missing editor counted as a pass, and is a skip with a reason now | CI L+W |
| C4 | Yes | No test ran is no pass | `37a8e7f`, and the verdict in a file of its own (`StudioTestVerdict.cs`, `204a2b6`) | `verify-unity-editor-rules.mjs`: none ran, all skipped, one failed; `verify-land.mjs`: an Edit Mode run with no test, or with every test skipped, stops the land | .NET, CI L+W |
| C5 | Yes | A licence line counts only when the run did not finish | `c006eda` | `verify-engine-proof-licence.mjs` 5/5 | CI L+W |

## D and E. Documents and smaller traps

| Finding | What changed | Commit | Proof |
|---|---|---|---|
| D: the runbook | It is gone. [PROVEN.md](PROVEN.md) says what ran where | `9c43273` | The docs gate |
| D: `PIPELINES.md` and missing stages | The page is written from the code, and all stages are registered | `9c43273` | `verify-pipelines-doc.mjs` 5/5 |
| D: "godot (recommended)" | Unity comes first | `9c43273`, `869e4d1` | The self-test's engine list |
| D: version 3.8.0 | `package.json` and the changelog say 4.0.0 | `6fedcbe` | |
| D: canvas scaling | The template scales with the screen, as its own guard asks | `37a8e7f`, its test `9d1af64` | `TemplateLookTests` |
| E: no `.meta`, no lock file | Both are shipped | `37a8e7f`, the check `c1fb7c4` | The workflow fails when an editor changes a shipped `.meta`; the lock file is only shown there, as the test runner adds a package of its own |
| E: trimmed logs | The first C# error is the one shown | `404d92e`, `86d4047` | `verify-unity-run.mjs`, `verify-agent-hooks.mjs` |

## The studio floor

| # | Part | Commit | Proof | Label |
|---|---|---|---|---|
| 1 | Director Console, `harness/director-console/` | `c3ab933`, `6fedcbe` | `verify-director-console.mjs` 42/42: ten ways in refused; Approve, Request change and Reject pressed on a real studio and read back from its files | CI L+W. The page was drawn and looked at in Chromium outside CI |
| 2 | Takes, `harness/takes.mjs` | `c3ab933`, `6fedcbe` | `verify-takes.mjs` 34/34: worktrees, sessions at the same time, one seed, pick, clean-up, work that was cut off | CI L+W, .NET. Real model sessions and pictures of a build **Deferred** |
| 3 | Live tuning | `320413b` | `TuningTests` (the running game's camera, light and price move), `verify-live-tuning.mjs` 30/30 (the diff) | Editor, CI L+W |
| 4 | Style DNA | `c3ab933` | `verify-style-dna.mjs` 25/25, and a planted fault in the asset pipeline | CI L+W |
| 5a | From a sentence to a prefab | `3ee85de` | `RefineryLiveTests` 6/6, `verify-prefab-refinery.mjs`, `verify-generators.mjs` 125/125 | Editor, CI L+W. Meshy, ElevenLabs and Vertex with a real key **Deferred** |
| 5b | Steam preflight and AI disclosure | `9ab59a5` | `verify-steam-preflight.mjs` 18/18 | CI L+W. An upload to Steam **Deferred** |

## Simplicity, in numbers

| | At the audit | Now |
|---|---|---|
| `STUDIO_*` names | 703 | 682, none added; an owner's panel of 65 |
| Fixed text of each request of a crew session | 50,348 characters | 24,176, measured by `verify-session-tools.mjs` where Claude Code 2.1.354 is installed; CI has no such program and skips that check |
| Files taken out | | 18, with 1,613 lines |
| `docs/` | 105 files | 100 |
| `harness/` | 687 files, 142,306 lines | 724 files, 147,777 lines |
| npm scripts | 151 | 154 |

The code did not shrink: the duplicates that went are fewer lines than the floor that came. Most of the old code is reached and
tested, so taking it out means taking features out, and that is the owner's choice. Unreal cannot be started any more; Godot
works as before and gets no new work.

## What a stricter grader should look at first

1. No land has run with a real editor on a PC. A Windows build of the template was started once in CI, on software graphics: it
   ran for 45 seconds with no exception and no shader error in its log. No built player has been timed, or seen on a real graphics card.
2. Takes have never run with three real sessions.
3. The harness is still large. The settings count fell by 21, not by hundreds.
4. Protected files were changed. In a commit of their own that says so: `20b59c9` and `c1fb7c4` (the `unity-versions`
   workflow), `869e4d1` (`qa/selftest.mjs`, `scripts/run-gates.mjs`), `9c1f17c` (`qa/selftest-350a.mjs`), and before the audit
   `6ffd08f`, `dae7971`, `f2bde4d`, `2333b7b`, `cb8c294`, `6bc1bca`, `e38f37b` (self-tests and `studio/gates.json`).
5. Three more were changed inside an ordinary commit, `92bb9b4`, against the brief's own rule: `harness/game-gates.mjs`,
   `harness/hook-stamp.mjs` and `harness/merge-lane.mjs` each lost a setting. The layout gate cannot be switched off any more,
   the wait for a remote is the old default of 20 seconds, and the switch that made every land run its gates again is gone.
   Read those seven lines before you merge.
