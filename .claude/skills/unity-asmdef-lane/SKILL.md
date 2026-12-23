---
name: unity-asmdef-lane
description: Use when adding or changing a Unity .asmdef, splitting code into assemblies, or working in a Unity lane of your own.
---
### When
- You add a folder of code, an assembly reference, or take a Unity task in a lane.

### Steps
1. Work in your task's folder; `npm run engine -- lane <ID> --full` widens a sparse engine worktree.
2. One `.asmdef` per owning folder, with a unique `name` and a `.meta`; reference only what the code uses, no cycles.
3. `Assets/Sim` stays pure (`noEngineReferences: true`, no `UnityEngine`, `Time`, unseeded random or wall clock):
   `node harness/engines/unity/unity.mjs purity engine/<game>`.
4. Lint: `node harness/engines/unity/yaml-lint.mjs engine/<game>`.
5. Compile check on your committed work: `npm run engine -- check --engine unity --task <ID>`.

### Done means
- Purity, lint and the check pass (a check that says "skipped" proved nothing: say so).

### Never
- Edit another lane's assembly to make yours compile: hand it back with a note.
