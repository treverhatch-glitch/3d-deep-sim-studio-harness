# Unity in detail

docs/ENGINE.md is the overview. This page has what the project template expects and what the checks look at.

## The project

| Part | Where | Checked by |
| --- | --- | --- |
| the rules | `Assets/Sim/`, an assembly with `noEngineReferences: true` | .NET, in seconds: purity, tests, recorded games |
| the game | `Assets/Game/`; `GameDriver` steps the rules in `FixedUpdate` | Edit Mode and Play Mode tests |
| every control | `Assets/Tests/PlayMode/Kit/ControlsTests.cs` writes `qa/reports/controls-unity.json` | the gate `controls`, against the list in the Bible |

`GameDriver` builds the camera, the light and the HUD in code, because scene and prefab files are full of ids that are hard to review. Use prefabs for what an artist makes
in the editor, and keep the wiring in code. The purity check refuses `UnityEngine`, wall clocks, unseeded chance, threads, files and the network in `Assets/Sim`; it reads
the text, and the assembly setting makes the compiler refuse engine code too.

## Render pipeline: URP or HDRP

The template uses neither in particular. A Windows-only game can take HDRP (its lack of a browser build doesn't matter
there); a game that also ships to the browser takes URP. Know first: Unity's 2026 plan puts new lighting work into URP (HDRP gets stability fixes only);
HDRP's first build compiles thousands of shaders (30-60 minutes on CI); ray tracing needs DirectX 12 and an RTX-class card.
To switch by hand: install **High Definition RP** (Package Manager, the 17.x line of URP); **Window > Rendering > HDRP Wizard
> Fix All**; **Edit > Rendering > Materials > Convert All Built-in/URP Materials to HDRP**, then recheck every scene's
lighting (physical light units); assign the HDRP asset to every Quality level; set ray tracing only if every target PC has
an RTX-class card. Builds are Windows only; the sim (`Assets/Sim`) never touches rendering and doesn't change.

## When a test run counts

A green results file is not enough (`harness/engine-proof.mjs`). The file must be this run's own, more than no test must have run (or `engines.unity.allowEmpty` says so),
the log must have no compile error, licence problem or abort, and the exit code must agree. Otherwise the run is `not run`, which is never a pass and never an agent's fault.

## The playthrough bridge

Playtester agents drive the running game through a file mailbox. The template has the game's side in
`Assets/Game/StudioBridge.cs` (with `.Screen.cs`, `.State.cs`, `StudioBridgeJson.cs` and `StudioBridgeHooks.cs`), so a
game made from it has a bridge on day one. `node scripts/check-unity-template.mjs` checks it as text; the online Unity job
compiles it and runs `Assets/Tests/PlayMode/StudioBridgeTests.cs` in a real editor.

- **Start flags.** Off unless the player or the editor is started with `-studioBridge <folder>`. `-studioBridgeMode blue|red`
  (blue by default; anything else and the bridge does not start). `-studioBridgeStart <mode>` is kept for the game in
  `StudioBridge.StartMode`: the game decides what a mode means (a new game). `-studioBridgeSave <file>` is loaded at start
  through `IStudioSaveHooks.LoadFile`, before the first command is answered; `ping` then answers `save`, `saveLoaded`
  and, when it failed, `saveError` (the harness's launch command has it as `{save}`).
- **The mailbox.** A request is `<folder>/in/<id>.json`, written as `.tmp` and renamed. The bridge takes them oldest first
  on the main thread, writes `<folder>/out/<id>.json` (as `.tmp`, then renamed) and deletes the request. A bad request
  answers `{ "ok": false, "error": "..." }`. Paths in a request are inside the folder unless they are absolute.
- **Commands.** The wire's list is `harness/playthrough-wire.json` (the text check compares the C# lists to it). `ping` (with `caps`), `ui`, `shot`, `burst`, `press`, `click`, `key`, `wait`, `dump`, `save`, `load`,
  `speed`, `resize`, `quit`; red only: `state` and `act`. There is no `eval`. `caps` is what this run answers: no
  `save`/`load` without save hooks, no `resize` in the editor, `state` and `act` in red only.
- **Blue and red.** Blue answers `state` and `act` with `{ "ok": false, "error": "blue mode" }`. The refusal is in the
  game's code, not only in the harness.
- **Screen.** Coordinates are screen pixels from the top-left corner (not Unity's bottom-left), as in a shot: `click { x, y }`,
  `at`, `rect` and `screenRect` all use it, and so do the harness's checks. `ui` lists every active `Selectable`
  under a Canvas: name, text, `at` (its centre), `rect`, `enabled` and `image` (`"missing"` for an Image with no sprite,
  `"ok"`, or null with no image). Mark an Image that is a plain colour block on purpose with `StudioPlainImage`. x and y are
  scaled from canvas pixels to the screen on their own axes. `press { name | text }` and `click { x, y }` raycast through
  the EventSystem and send pointer down, up and click to what is hit: the game's own handlers run, and a covered button
  answers "covered by". `key { key }` (an Input System key name, such as `b`, `space` or `1`) goes through the Input
  System's event queue. `shot { file, ui }` and `burst { dir, frames, everyTicks, ui }` capture at the end of a frame;
  a burst steps by sim ticks, never by wall-clock time, and answers each frame's tick.
- **Time.** `wait { ticks | seconds }` answers when the sim has moved that far, or `ok: false` with the tick it reached
  when the clock did not move for `stallSeconds` (5 by default; `burst` takes it too). `speed { x }` sets the clock from 0 (stopped) to 100
  through `StudioDevSpeed.Set`.
- **What a game adds.** Implement what you can of `IStudioClock` (tick, seed, paused), `IStudioStateSource` (fill a
  `StudioStateFrame`: entities with id, kind, state, pos, optional vel, bounds and the GameObject that draws them;
  `counters`, `money`, `milestones`, `overlaps`), `IStudioSaveHooks` (save a slot and answer its file, load a slot or a file),
  `IStudioActions` (red's `act`) and `IStudioPauseSource` (the name of a modal that stopped the clock), and call
  `StudioBridge.Register(this)` when the game starts and `Unregister(this)` when it goes. The bridge adds `screenRect`
  (null with no renderer or no camera), `moved` (the distance over the last 60 ticks) and `bounds.finite`. The template's
  `Assets/Game/GameDriver.Bridge.cs` is the example: its saves hold the whole sim state, so a load is exact.

## Level and animation rules

The Unity lane check reads levels and animations as text. `studio/game.json`:

- `level.view`: `top-down` (a player walks on floor tiles) or `side` (tiles are ground, the rest is air). Unset: top-down
  where the project has no 2D gravity; else only walls block, and nothing is said about falling.
- `animation.sampleRate`: the frame rate of every sprite clip (up to 240). Unset: the clips of one controller share theirs.
- `animation.combatTags` (`Combat`): the tags of characters whose clips must move a hitbox.
- `animation.codePlayed`: controller paths whose states the game plays by names it builds, so none counts as unreachable.

A finding in a file the lane did not change is a warning.

## Settings and licence

`STUDIO_UNITY` is the editor's full path, `STUDIO_UNITY_PIN` the only version that may open the project: a newer one rewrites its files, so that is a decision.

- **On your PC:** install Unity Hub and Unity 6000.3 LTS and sign in. A Personal licence is free under Unity's revenue
  limit; check the current terms.
- **In CI:** add three repository secrets: `UNITY_LICENSE` (the contents of your `Unity_lic.ulf`), `UNITY_EMAIL` and
  `UNITY_PASSWORD`. The Unity job then runs the template's Edit Mode and Play Mode tests with GameCI; until
  they exist it prints a notice and passes. Never paste the licence file or the password into a chat, an issue or a commit.
