# The Unity template for the engine track (`engine/_unity/`)

A small Unity 6 game with its rules in plain C#. `npm run new-game <name>` copies it into `engine/<name>/`.
The rules live in an assembly of their own, so agents test them **without the editor or a licence**; the editor is needed for the game itself and its Play Mode tests.

| File | What it is |
| --- | --- |
| `Assets/Sim/Sim.cs`, `Sim.asmdef` | The rules: Mulberry32 in `uint` maths, one `Step` per tick, the start-to-win policy. `noEngineReferences: true`: the compiler refuses UnityEngine here. |
| `Assets/Tests/EditMode/SimTests.cs` | The sim's checks (NUnit). Unity runs them in Edit Mode; `tools/SimTests` runs the same file with .NET. |
| `Assets/Game/GameDriver.cs` | The playable build: `FixedUpdate` steps the sim at 20 ticks a second; B and a Buy button (Input System, uGUI) ask the sim to buy a unit. The scene is built in code: no scene or prefab YAML. |
| `Assets/Game/StudioBridge.cs` | The playthrough bridge: playtester agents drive the game through a file mailbox when it starts with `-studioBridge <folder>` (docs/UNITY.md "The playthrough bridge"). `GameDriver.Bridge.cs` is the template's side; `Assets/Tests/PlayMode/StudioBridgeTests.cs` proves it in Play Mode. |
| `Assets/Tests/PlayMode/ControlsTests.cs` | Every Game Bible control pressed through the Input System (`InputTestFixture`): a real key, a real mouse click on the button. Results go to `$STUDIO_CONTROLS_OUT` for the controls check (track `unity`). |
| `Assets/Editor/StudioBuild.cs` | `npm run engine -- build`: the playable Windows `.exe` (the default), or a WebGL build with `--target web`. |
| `tools/SimTests/` | `npm run engine -- sim`: the purity check, then `dotnet test` on the sim and its Edit Mode tests (C# 9, Unity 6's language version). |
| `tools/SimCli/` | The rules from the command line: `-- play --seeds 1,2,3`; `-- sweep --out report.json` plays many seeds and writes the balance report `npm run tune -- sweep --from report.json` shows. |

Checked so far: the .NET side (purity, the sim's tests, planted engine code and a planted rule break both
caught). The editor side (`GameDriver`, the controls test) is checked by
CI's engine-unity-editor job once the licence secrets exist, and by `npm run engine -- gate` on a machine with
Unity: until one of those runs, treat it as unproven.

First open: Unity Hub → Add → this folder, with Unity 6000.3 LTS. Unity writes its `.meta` files and fills in
`ProjectSettings/`; commit them (they hold the GUIDs). Point the harness at the editor with
`STUDIO_UNITY=<path to Unity.exe>` in `.env`, and pin the version with `STUDIO_UNITY_PIN=6000.3`.
