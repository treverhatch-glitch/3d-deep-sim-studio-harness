---
name: unity-prefab-scene-edit
description: Use when editing Unity scenes, prefabs, materials or .asset files as text, or when adding, moving or deleting anything under Assets/.
---
### When
- A task touches `.unity`, `.prefab`, `.mat`, `.asset` or `.meta` files in a Unity project (`engine/<game>/`).

### Steps
1. Find the object with grep on `m_Name:` or `--- !u!<class> &<id>`; read only that document, not the whole scene.
2. Edit values in place. Keep `%YAML` headers, `--- !u!` lines, fileIDs and two-space indentation (no tabs).
3. A new asset or folder gets a `.meta` with a new 32-hex guid. Move or delete an asset together with its `.meta`,
   and never change the guid of an existing one: every reference to it breaks.
4. Lint without an editor: `node harness/engines/unity/yaml-lint.mjs engine/<game>` (the stop hook lints your changed files).
5. Check the engine: `npm run engine -- gate`. For a visual change, look at it: `npm run engine -- capture`.

### Done means
- The lint and `npm run engine -- gate` pass, and you looked at a capture of a visual change.

### Never
- Save assets as binary, hand-merge a scene conflict by guessing, or edit `Library/`.
