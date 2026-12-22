# The style DNA (`studio/style-dna.json`)

The look of the game in one file. Generators get it before they make something; checks hold the result to it afterwards.
Without the file, prompts and checks are as they were.

```
node harness/style-dna.mjs init     # write the starter; colours come from assets/approved/style-lock/*.png when there are any
node harness/style-dna.mjs check    # is the file right
node harness/style-dna.mjs show     # what each kind of generator is told
```

`--root <dir>` names another studio folder. Only `schema` is required; a part left out is not asked for or checked.

## Keys

| key | what it says | who reads it |
| --- | --- | --- |
| `schema` | always `1` | the reader |
| `words` | what the game looks like | mesh, sprite, texture and picture briefs |
| `avoid` | what it must not look like | the same briefs, as the negative prompt |
| `palette` | `token`, `hex`, `use` | the same briefs; the picture and material checks |
| `materials` | `id`, `palette` (a token), `metallic`, `smoothness` (0 to 1) | mesh, texture and picture briefs; the material check |
| `references` | pictures to match, paths inside the studio | the briefs (not audio) |
| `scale` | `unit` (`metre`), `character`, `door`, `texelsPerMetre` | mesh and picture (sizes), sprite and texture (texels) |
| `light` | `keyKelvin`, `keyIntensity` [low, high], `ambient`, `fog` | picture brief; the scene light check |
| `camera` | `projection`, `fov`, `pitch` | sprite and picture briefs |
| `music` | `bpm` [low, high], `mood` | the audio brief |

A key that starts with `_` is a comment.

## The briefs

The visual target (`npm run asset -- target`) is asked for with the mesh brief, a storyboard frame with the picture brief.
The target's pictures and the storyboard round record `dnaHash`, a hash of the file's contents.

## The checks

A finding is a warning. With `"visual": { "styleDna": "enforce" }` in `studio/game.json` it is a failure.

- Changed PNG textures and sprites: at least half of the colours must be near a palette colour. Left out by name: normal,
  rough, metal, ao, orm, mask, height, data, lut, noise and emission maps, and UI atlases.
- Material files: a base colour far from every palette colour (not judged when a texture is on it), or metallic or
  smoothness more than 0.1 from the `materials` entry of that name.
- Scenes and prefabs: a directional light outside `keyIntensity` or more than 500 K from `keyKelvin`, and fog when `fog` is false.
- The studio's own `Assets/Game/LookDev/` and `Assets/Scenes/Golden*` are not judged.
