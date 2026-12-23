# From a sentence to a prefab

```
npm run asset -- generate crate --kind mesh --size 1x1x1 --prompt "a wooden crate, one loose plank" --by art-1
npm run asset -- art approve D-012 --by Hatch            (or the Approve button of the Director Console)
npm run asset -- prefab crate --by art-1
```

`generate` asks a provider for the raw file, judges it, and puts it in the Asset studio with a picture. Nothing more happens
until a person approves it. `prefab` then stamps the file into the engine project, has Unity build the prefab, and stamps the
prefab as the asset, with everything else as its parts.

| `--kind` | What is made | What the prefab has |
|---|---|---|
| `mesh` | a `.glb` with three levels of detail and a hull | a LODGroup, a convex collider, materials of its own |
| `sprite` | a `.png` | a SpriteRenderer and a box |
| `sheet` | frames packed into one sheet | its sprites, a clip and an Animator that plays it |
| `texture` | a tiling `.png` | a lit material on a tile of true size |
| `sound`, `music` | a `.wav` at the game's loudness | an AudioSource on the mixer's `SFX` or `Music` group, when there is one |

Every prefab carries a `StudioAssetStamp`: its source and that file's SHA-256, its licence and its row in the asset ledger. The
validator `asset-stamps` runs with every land and refuses a prefab whose source changed, or that lost a mesh, a sprite, a
material or its licence. Building again keeps the prefab's identity, so scenes that use it are not broken.

## Providers

The free ones need no key and no network, and draw a stand-in to build and play with: `blockout` (mesh), `swatch` (sprite,
sheet, texture) and `synth` (sound, music). The same name and prompt give the same thing again. Colours come from
`studio/style-dna.json`. They are not finished art.

The paid ones run only when `--provider` names them and `studio/vault.json` sets them up:

```json
"generators": {
  "meshy": { "key": "<the name of its line in .env>", "terms": "<your plan's terms>", "usdPerCall": 0.60, "maxPerDay": 10 },
  "elevenlabs": { "key": "<the name of its line in .env>", "terms": "<your plan's terms>", "usdPerCall": 0.10, "maxPerDay": 20 }
}
```

`meshy` makes meshes, `elevenlabs` sounds and music, `vertex` sprites and textures. `usdPerCall` is what one
call costs on your plan: look it up, the figures here are only an example. Each call the service accepts is a line in the spend
record at that price, and the day's limit and the studio's budgets stop the next one. The prompt gets the style DNA added. What a paid provider makes
is recorded with its tool, model, prompt and terms, and the store's AI disclosure is written from that record.

Models are set on the same row; left out, the defaults in `harness/generators-paid.mjs` are used: `model` (`latest`) and
`textureModel` (`meshy-7`) for `meshy`, `musicModel` (`music_v2_5`) and `soundModel` (`eleven_text_to_sound_v3`) for
`elevenlabs`. A model with a retirement date is refused and the date is named. `"texture": false` on `meshy` asks for the
mesh alone; `retextureMeshy` in the same file textures an earlier task's mesh, given its task id.

Meshy's task id is written to `.studio/generator-tasks/` before the wait. If the run is killed or the download fails, run
the same request again: it reads that task and pays nothing. Delete the record to pay for a new one.

A mesh that does not come with levels of detail and a hull goes through the asset factory, which runs Blender on it.

## When the project is open in Unity

A second editor cannot open it. `prefab` says so and leaves the order waiting: choose **Studio > Build waiting prefabs** in the
open editor, then run `prefab` again.

What ran where is in [PROVEN.md](PROVEN.md). No call to a paid provider was made with a real key.
