# What is proven, and where

Each part of the harness carries one of these labels. A stand-in is a small program that answers as the real one would:
it proves what the harness does with an answer, and nothing about the program it stands in for.

| Label | It means |
|---|---|
| **Real editor in CI** | It ran inside a real Unity editor on GitHub's Linux machines |
| **CI, Linux and Windows** | It ran on both systems on GitHub, with a stand-in where Unity would be |
| **.NET** | The game's C# ran, compiled by .NET 8, with no editor |
| **Not run live** | Only a stand-in or a reading of the code; the last column says what is missing |

## Unity

`.github/workflows/unity-versions.yml` opens a throwaway copy of the template in Unity 6000.3.26f1, 6000.6.7f1 and
6000.7.1f1 whenever the template changes. `ci.yml` runs the pinned version, 6000.3.26f1, on every pull request and every push to `main`.
Both need the repository's `UNITY_LICENSE` secret, and say so when it is not there.

| Part | Label | Still open |
|---|---|---|
| The template compiles, with no warning, on the three versions | Real editor in CI | |
| Its Edit Mode and Play Mode tests, the save round trip and the budgets test among them | Real editor in CI | Frame times on a PC with a graphics card |
| The C# validators accept the template and refuse a missing script (in a scene too), an animator state with no clip and a build with no scene | Real editor in CI | |
| The `.meta` files the template ships are the ones all three editors keep (the workflow fails when one changes). A newer editor rewrites some settings when it opens the project, as Unity does | Real editor in CI | |
| The sim: its tests, the recorded games, playtest, soak, and no garbage on a tick in which nobody asks for anything (`harness/sim-gates.mjs`) | .NET | The no-garbage test cannot count inside Unity's own runtime |
| `new-game --engine unity` and the land script (`harness/land.mjs`): every stage, each with a planted failure, and the 21 faults of the 23 December audit that used to land | CI, Linux and Windows, stand-in editor | One land with a real editor on a PC |
| Starting, stopping and refusing an editor (`harness/unity-run.mjs`) | CI, Linux and Windows, stand-in editor | A real `Unity.exe` that hangs |
| The editor service (`npm run editor`): requests, a warm editor over a checkout, compile errors | CI, Linux and Windows, stand-in editor | A real editor kept open for a day |
| A Windows build of the template | Real editor in CI, on every push to `main`. The built game was started once on GitHub's Windows machine, on software graphics (run `51210124384`): no exception and no shader error in its log, no pink shapes; that machine has no sound device | A PC with a graphics card |
| A game `new-game` just made, built for Linux and played for 61 s of its own time through its buttons and keys: units bought, saved and loaded, won | Real editor in CI, on every change to the template (job `built-player`; first run `51247175189`), on software graphics | The same on Windows with a graphics card. The pictures show how little the starting game has: a counter, a button and boxes that drive out of view |
| The held-out seeds at the land (`harness/holdout-land.mjs`) | CI, Linux and Windows; rules in .NET, stand-in editor | |
| The shot tour, the smoke run and the sound capture of a built game | Not run live | A PC with a graphics card |
| The shared `PackageCache` (`engines.unity.cache.dedupPackageCache`) | Not run live, off by default | One real import with it on |

## The studio floor

| Part | Label | Still open |
|---|---|---|
| The Director Console (`npm run console`): its door, its buttons, what they change in the studio's records | CI, Linux and Windows | The page itself was looked at in Chromium by hand; CI presses its buttons over HTTP |
| Takes (`npm run takes`): worktrees, sessions side by side, rules, pick, clean-up, the spend limit and the sessions a killed runner leaves | CI, Linux and Windows, stand-in sessions; rules in .NET | Three real sessions, and pictures of a built game on a PC |
| Live tuning: the bridge moves the running game's numbers, in Play Mode | Real editor in CI | Sliders on a built game, on a PC |
| Live tuning: keeping values as a branch with a diff | CI, Linux and Windows; rules in .NET | |
| The style DNA in the prompts and the checks | CI, Linux and Windows | What a paid model makes of it |
| Prompt to prefab: the free generators, the gates and the approval | CI, Linux and Windows, stand-in editor | |
| Prompt to prefab: Unity builds the prefab of each kind | Real editor in CI | A thumbnail drawn by Unity; ours are drawn by the harness |
| The paid generators (Meshy, ElevenLabs, Vertex pictures) | Not run live | One call each with a real key |
| The Steam preflight and the AI disclosure | CI, Linux and Windows | An upload to Steam |

## The rest

The gates, the merge train, the start gate, the pipelines and the agent hooks run on Linux and Windows in CI. Model and
image providers are called through stand-ins there. [REAL-RUNS.md](REAL-RUNS.md) lists every other bridge that has only
met a stand-in, and what a real run of it would show.
