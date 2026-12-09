# Real runs still to come (`docs/REAL-RUNS.md`)

Some bridges to the outside (a real editor, a real agent tool, Windows) are checked here only against a stand-in or on
another system. This is the one list of them. The code and its comments do not carry a marker for it
(`node scripts/check-comments.mjs` fails on one). The overseer's real runs show each row's last column.

A row is deleted when a real run is recorded. There is no status column.

| Bridge | What has not run for real | How a real run shows it |
| --- | --- | --- |
| `harness/editor-service.mjs` | The editor service and its warm land instance against a real editor (only `qa/fixtures/fake-editor.mjs` ran) | `npm run editor -- start`, then `npm run editor -- status` shows a fresh heartbeat and no restart events |
| `engine/_unity/Assets/Editor/StudioService/StudioEditorService.cs` | Never compiled or run in Unity | The editor opens with `-studioService <folder>` and the service folder fills with heartbeat files |
| `engine/_unity/Assets/Game/StudioDevSpeed.cs` | A speed above 1 in a real editor (the online job runs at speed 1 only) | `[game-speed] honoured <n>` with n above 1 in the engine train log |
| `engine/_unity/Assets/Tests/PlayMode/StudioTestLines.cs` | The Unity Test Framework run callback writing the lines | `[studio-test] PASS` and `FAIL` lines appear in the file named by the test-lines setting while a run goes on |
| `docs/UNITY-TRACK.md` | The fast landing-build sketch in the game's `StudioBuild.cs` (the landing-build setting in docs/UNITY-TRACK.md) | `npm run engine:build` with that setting on passes `-studioBuildSpeed fast` in the build log |
| `harness/agy-allow.mjs` | A lane-scoped form of the write permission (`write_file(<path>)`) in agy | A builder lane writes a file and the agy log shows no "write_file" permission refusal |
| `harness/agent.mjs` | The agy model flag name and the `-p <prompt>` form (settings in docs/AGENT-TOOLS.md) | An agy session started with `--model <model>` runs on that model; with the `-p` form it reads the kickoff |
| `docs/LINE-PRODUCER.md` | Reading agy's own quota through its quota command (docs/LINE-PRODUCER.md) | `.studio/routing/agy-quota.json` holds per-model used and limit figures after a supervisor pass |
| `harness/boot.mjs` | Boot on Windows (the detached supervisor start) | `npm run studio:boot` on Windows prints the status card and `.studio/logs/supervisor.log` gets a start line |
| `harness/overseer-repro.mjs` | The repro scaffold on Windows | `npm run workaround -- repro <H-id> --by <agent> --harness-repo <clone>` on Windows makes the branch and the PR body file |
| `harness/upgrade-smoke.mjs` | The `node_modules` junction on Windows | `npm run upgrade -- --smoke` on Windows ends with every item PASS |
| `qa/selftest-2583m.mjs` | The stand-in `claude` and `aider` programs on Windows | `node qa/selftest.mjs --only 2583m` on Windows passes |
| `qa/selftest-2585r.mjs` | The stand-in programs as a `.cmd` wrapper on Windows | `node qa/selftest.mjs --only 2585r` on Windows passes |
| `qa/selftest-2771c.mjs` | The libuv exit assertion of `comm -- test` and `report -- post`, and the PowerShell start-time query `readStarts`, on Windows | `node qa/selftest.mjs --only 2771c` on Windows passes and `npm run comm -- test` ends with code 0 |
| `qa/selftest-260d.mjs` | The Windows process-table text and the taskkill calls (simulated here) | `node qa/selftest.mjs --only 260d` on Windows passes; stopping a lane's holder leaves no child process |
| `qa/fails-before.mjs` | Running `npx`, `npm` and `vitest` as `.cmd` files through a shell on Windows | `node qa/fails-before.mjs <regression.json> <commit>` on Windows replays a Node regression |
| `tools/blender/sanitize_glb.py` | Run by a Blender program (`blender -b --factory-startup -P`, with the `-t` threads the factory adds); only the `bpy` 5.3.1 module ran | `npm run asset -- make <name> --from <file>` with `"blender": "blender"` in studio/asset-review.json writes `<name>.sanitize.json` with no failures |
| `tools/blender/sanitize_glb.py` | Reading .fbx and .obj files (only .glb ran) | `npm run asset -- make <name> --from <file>.fbx` (and `.obj`) ends with a round in the Asset studio |
| `tools/blender/sanitize_glb.py` | Previews on a machine with a GPU, and on Windows (Workbench ran here without one) | The three `<name>.preview-*.png` files show the model in the middle of a dark frame |
| `harness/asset-factory.mjs` | `npm run asset -- make` on Windows (the shell command line, the heavy lock) | `npm run asset -- make <name> --from <script.py> --by <you>` on Windows ends with a design number |
