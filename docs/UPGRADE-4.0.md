# Upgrading to 4.0: what a studio owner needs to know

Read this before you take the upgrade. The steps are in the order you meet them. The upgrade commands are in
[RELEASE.md](RELEASE.md), and the pipelines behind the new checks are in [PIPELINES.md](PIPELINES.md).

## 1. Check `studio/game.json` first

```
node harness/game-config-check.mjs
```

It exits 1 on an error. `npm run preflight` runs the same check. A value that a config fragment refuses (or a file that
is not valid JSON) now **holds build sessions**: the start gate refuses with `config_invalid` or `config_unreadable`.
Work that prepares the game still starts, so it can put the value right. An unknown key is only a warning here, unless
`"config": { "strict": true }` is set. `node harness/config-registry.mjs` lists which fragment owns which key.

## 2. New gates, and what each can refuse

| Gate | When | What it can refuse |
|---|---|---|
| Asset pipeline | task done, for **every** task | A changed asset file: licence, budgets, duplicates, preview, shape. Art inside a Unity game's own repository is not read by it yet |
| Audio pipeline | task done, for every task | A changed sound file, a voice line, or a captured mix that fails |
| Unity static checks | every lane in the merge train, no key | Text problems in the project files the lane changed |
| Engine check | the Unity engine check | No single URP or HDRP pin, Gamma color space, drifted packages, assembly rules |
| Visual pipeline | after a landing | Nothing is held: it raises an alert and files fix tasks |

- **Assets.** Any task that changes a file under the asset paths is judged. `npm run asset -- update` on an old manifest
  row stamps the row with intake. A captured WAV left by an old build can block a task done: make a new capture.
- **Forced done.** The asset and audio checks still run. A red is waived only with your force approval
  (`npm run approve -- force <ID> --reason "..."`). Where no owner key is enforced, who forced it and why stand in.
- **Lane checks.** An older problem, one the merge base already has, is a warning, not a red.
- **An existing Unity game may now fail the engine check**: no URP (or HDRP) pin in `Packages/manifest.json`, color space
  not Linear, or a runtime assembly under `Assets/Core`, `Assets/Sim`, `Assets/Systems` or `Assets/Game` without
  `"autoReferenced": false`. `renderPipeline` (`URP` or `HDRP`) and `dimension` (`2d`, `2.5d`, `3d`; unset is `3d`)
  state what the check expects.
- **Visual pipeline.** A landing that changes pictures needs a build and a tour. It alerts when
  `engines.<x>.builds.dir` is not set (or holds no passing build), or the project has no script that reads
  `-sliceShotTour`. A studio that writes its own capture report (`visual.report`) is used instead of a tour.
- **Two required gates** in `studio/gates.json` run with the deep gates: `verify-suites` (every `qa/verify-*.mjs`) and
  `pipelines` (the consolidation check, `--strict`).

- **Lane checks on groups.** New refusals: `UNASSIGNED_FILE` (a file in a new folder no group owns) and `UNDECLARED_DEPENDENCY` (a new use of
  another group's code). A studio with no `studio/system-lanes.json` only gets warnings.
- **C# syntax.** A changed `.cs` file that is not valid C# is refused before the land run.

## 3. Disk floors

Two keys in GB, each with its own job (`harness/config-schemas/disk.mjs`):

| Key | Unset | Holds |
|---|---|---|
| `disk.hardFloorGb` | 10 | Under it no session and no heavy job starts, a train's land run included |
| `disk.minFreeGb` | `STUDIO_DISK_MIN_FREE_GB`, else the larger of 20 GB and 5% of the disk | Under it no engine worktree, lane copy or second gate starts |

`0` turns a floor off. A figure that cannot be read refuses.

## 4. Models: Claude 5.6 is the default

With no `studio/models.json` entry and no setting, the Claude pools run Claude 5.6 on a ladder:

| Tier | Model and effort | Work |
|---|---|---|
| T1 | `claude-sonnet-5-6`, low | reading, search, docs, mechanical edits |
| T2 | `claude-sonnet-5-6`, medium | well-specified builds and tests |
| T3 | `claude-opus-5-6`, low | a build that failed T2, multi-file changes, debugging |
| T4 | `claude-opus-5-6`, high | architecture, planning, security |
| T5 | `claude-opus-5-6`, xhigh | the final judge only |

A failed try moves up a tier, to T4 at most. **Watch the judge's cost**: the after-land picture judge asks T4 (T5 only for a release), once for
each view of each landing, at $4 per million tokens in and $20 out. `"routing": { "claudeGeneration": "5.5" }` puts the
pools back on 5.5 with no ladder. A model that `studio/models.json` names itself always wins. See
[MODELS.md](MODELS.md).

## 5. Hardware ceilings

The harness derives ceilings from the machine scan, and the session start holds builders to them:

| Key | Derived from | Your value |
|---|---|---|
| `hardware.maxConcurrentSubagents` | cores and RAM (1 to 8); binds only with an engine configured | 1 to 32 |
| `hardware.maxParallelUnityGates` | 2 with about 24 GB of RAM and 4 cores, else 1 | 1 or 2 |
| `hardware.maxDotnetWorkers` | cores and RAM | 1 to 64 |
| `hardware.recommendedQualityPreset` | video memory | a preset name |

A key you set replaces the derived figure. Planning roles, reviewers and QA take no builder's place. With the machine
scan off, or with no engine configured, only a figure you set is a ceiling for builders. A second engine gate also has to pass the live RAM and disk floors.
Heavy jobs wait while the disk is under its floor.

## 6. Kickoff

A new Unity game starts with `kickoff.requireSignedV2: true`: no build task starts until the Game Bible is version 2,
complete and signed. A studio with no version 2 Bible and no such key is not held. A version 2 Bible is held to it
without the key.

```
npm run bible -- interview                                  the open questions
npm run bible -- interview --template                       a round's JSON to fill in
npm run bible -- interview --answers <round.json> --by <name>
npm run bible -- interview --sign --by <name>               from an agent's shell also --quote and --source
npm run bible -- interview --status                         exit 1 while open or unsigned
```

Changing the version 2 parts of a signed Bible needs a new signature.

## 7. The shared Unity PackageCache is off

`engines.<x>.cache.dedupPackageCache` is `false` by default: a real editor has not run it. Try it on one lane on your PC,
and set `true` only when that lane imports, compiles and tests cleanly. `engines.<x>.cache.hardlinkShaderCache` is also
`false`, and `engines.<x>.cache.storeMaxAgeDays` is 14.

**Briefs and done reports.** Half of the briefs carry an evidence section by default (`brief.evidenceShare`). Build tasks of size 3 and up
close with a done report (`done.reportFromSize`).

## 8. What has run in a real Unity editor, and what has not

[PROVEN.md](PROVEN.md) is the list. In short: the template compiles and passes its tests in three real Unity 6 editors in CI, and the
C# validators run there. A land with a real editor on a PC, a built player and frame times on a graphics card have not run yet.

A second engine gate: two engine shards are planned for two gates, but the land script owns its editor, so they are not sent to two editors.

## 9. The studio floor

New commands, none of which runs until you call it: `npm run console`, `npm run takes`, `npm run tune`, `npm run asset -- generate`
and `prefab` (see [CONSOLE](CONSOLE.md), [TAKES](TAKES.md), [TUNING](TUNING.md), [REFINERY](REFINERY.md)).

An older Unity game needs three things from `engine/_unity` for them: `Assets/Sim/SimTuning.cs` with `[Knob]` on the fields of its own
`Tuning`; `Assets/Game/StudioKnob.cs` and `StudioBridge.Tune.cs` with `IStudioTunables` on its driver; and `Assets/Editor/Refinery` with
`Assets/Game/StudioAssetStamp.cs`. Without them the game works as before, `tune` says that the build has no knobs, and `prefab` stops
when Unity finds no refinery.

## 10. Turning a behaviour off

| Behaviour | How |
|---|---|
| Claude 5.6 ladder | `routing.claudeGeneration: "5.5"` |
| Visual pipeline after landing | `visual.postLand: false` (`visual.autoBless: false` only stops golden frames) |
| Signed Bible before build | `kickoff.requireSignedV2: false` (a version 2 Bible is still held) |
| Disk floors | `disk.hardFloorGb: 0`, `disk.minFreeGb: 0` |
| Hardware ceilings | set the `hardware.*` key you want |
| Budget blocks | `budget.pacingMode: "advisory"` (unset is `enforced`) |
| Stop gate that holds on a skipped check | `gates.strictStopGate` is off unless `true` |
| Unity warm worktree, fast Play Mode | `engines.<x>.trim.warmWorktree` / `enterPlayModeFast`: `false` |
| Accelerator, editor MCP, nightly AI playtest | off unless set |

The asset and audio pipelines, the lane checks and the engine check rules have no switch. The two new gates are in
`studio/gates.json`, which only your approval changes.
