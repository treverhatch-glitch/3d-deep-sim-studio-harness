# Asset sanitizer: the studio-side reference

The harness runs two deterministic steps (no AI) right before the asset gate's own checks at a lane's hand-in:

1. `harness/asset-sanitize.mjs` runs commands the studio owns on changed assets that match `assets.sanitizer.rules`
   in `studio/game.json`, re-stages changed files and logs bytes saved to the stats logbook.
2. `harness/asset-dedup.mjs` rejects a new path whose bytes already exist at another path (SHA-256, index in
   `.studio/asset-hashes.json`), unless the path matches `assets.dedup.allowlist`.
3. The asset gate then judges what is left and fails closed.

This folder holds the three pieces a studio copies in.

| File | What it is | Where it goes |
|---|---|---|
| `game-json-example.json` | an example `assets.sanitizer`, `assets.dedup` and `assets.dataMaps` block | merge into the studio's `studio/game.json` (protected: the owner approves it) |
| `HatchfieldTexturePostprocessor.cs` | a Unity `AssetPostprocessor` that fixes texture import flags | the Unity project's `Assets/Editor/` folder |
| the commands named in the rules | a glTF texture-resize tool and an audio converter | the studio writes or installs them; the example names are placeholders |

How to adopt it: copy the block into `studio/game.json`, replace each `cmd` with a command that exists on the build
machine (the file path is appended as the last argument, or replaces a `{file}` argument), copy the C# file into the
Unity project, and run `node harness/asset-gate.mjs --files <asset>` to see the steps at work. Turn a step off with
`"sanitizer": false` or `"dedup": false`. A command that fails is put back as it was and the gate judges the
unchanged file.
