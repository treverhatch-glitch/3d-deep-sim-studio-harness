# Pack: assets-3d

- Headless Blender only (`blender -b --factory-startup -P <script> -- <args>`, via `npm run asset -- make`); the loop
  is in `studio/skills/art.md`. Start from `studio/templates/asset-brief.md`; record the size in metres.
- Under 2,500 triangles a prop, shared materials, LODs `<name>_LOD1`, `_LOD2`; applied transforms, origin on the ground.
- `task done` runs the asset gate (licence row, triangles, textures, scale, three previews) and files a review you can't pass.
