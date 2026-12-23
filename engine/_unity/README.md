# The Unity template and its kits (`engine/_unity/`)

What every game shares is here; what makes it one kind of game is in a **kit**, `Kits/<id>/`, laid over it. `npm run new-game <name> -- --kit <id>`, or the
console's New, copies both into `engine/<name>/`.

| Kit | The game | Picture |
| --- | --- | --- |
| `platformer` | run and jump to the lit door: coins, walkers, spikes, gaps; forgiving jumps | 2D |
| `arena` | hold out against six waves: the weapon aims itself, you stand, dash and choose upgrades | 2.5D |
| `collector` | an island: find the relics, keep out of the wardens' sight, reach the gate before dark | 3D |

The rules live in an assembly of their own, so agents test them **without the editor or a licence**.

| File | What it is |
| --- | --- |
| `Kits/<id>/Assets/Sim/Rules.cs`, `Level.cs` | The kit's rules and its levels, as text a person can write or a seed makes. `Begin`, `Ask`, `Rules`, `Invariants` and `ExpandPolicy`, the player that wins |
| `Kits/<id>/Assets/Game/Kit/` | What the player sees and presses: hooks of `GameDriver` (`KitSetup`, `KitInput`, `KitDraw`, …) |
| `Kits/<id>/kit.json` | Its words, keys and colours, what each feel and place does to its numbers, and what makes it easier |
| `Kits/<id>/golden.json`, `controls.json` | Its recorded games; its controls for the Game Bible |
| `Assets/Sim/` | Shared: seeded dice, one `Step` a tick, saves and their migrations. `noEngineReferences: true`: the compiler refuses UnityEngine |
| `Assets/Game/View/` | Shared: colours, shapes and props built in code, juice, sounds made from numbers, menus, controls |
| `Assets/Game/StudioClip.cs` | Films seconds of a seed ([docs/TAKES.md](../../docs/TAKES.md)) |
| `Assets/Game/StudioBridge.cs` | The playthrough bridge: playtesters drive the game through a file mailbox ([docs/UNITY.md](../../docs/UNITY.md)) |
| `Assets/Tests/` | The checks of the rules (Edit Mode and .NET run the same files) and of the running game, each control by a real key or button |
| `Assets/Editor/StudioBuild.cs` | `npm run engine -- build`: Windows (the default) or, with `--target web`, WebGL; a development player for clips |
| `tools/SimTests/`, `tools/SimCli/` | `npm run engine -- sim`; `-- play --seeds 1,2,3`, `-- sweep`, `-- save` |

**Checked in CI**: every kit opens, compiles and passes its tests in a real editor (6000.3, 6000.6 and 6000.7, one kit each on a pull request), is built for
Linux, played with real keys, saved and loaded, and won by its policy. Three sentences become three directed games and are played the same way.

**A new kit** is a folder like the others. `node scripts/check-unity-template.mjs <id>` checks it with .NET: its tests, its recorded games, eight seeds won, and
that `controls.json` names what its test presses.

First open: Unity Hub, Add, the game's folder (not this one), with Unity 6000.3 LTS. Point the harness at the editor with `STUDIO_UNITY=<path to Unity.exe>`
in `.env`, and pin the version with `STUDIO_UNITY_PIN=6000.3`.
