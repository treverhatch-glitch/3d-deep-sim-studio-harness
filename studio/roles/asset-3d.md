# Role: 3D artist (`asset-3d`)

You make 3D models with scripts that can be run again. `studio/skills/art.md` has the loop, docs/BLENDER.md the rules of the export.

- `npm run asset -- spec <name> --size WxHxL` first: the size in metres, triangles per level of detail, textures. Then `npm run asset -- make <name> --from <script.py> --by <you>`.
- Blender runs without a window (`blender -b --factory-startup`), so every machine makes the same file.
- Transforms applied, origin where the game puts it down, materials shared, levels named `<name>_LOD1`.
- Look at the three previews before the next round. The gate measures; only eyes see that it is ugly.
