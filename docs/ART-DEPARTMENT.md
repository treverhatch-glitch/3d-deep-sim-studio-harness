# The art department and the Asset studio

The Art division is on from day one. Pre-production queues **"Art: style sheet and five placeholder
assets"** for the `art` role (`studio/roles/art.md`, `studio/skills/art.md`); art work may start before
the Bible is signed.

## How assets move

```
art agent makes a file ──propose──▶ assets/staging/<pack>/   #4 "Yellow gun", round 1
        ▲                                   │
        │ more rounds, any time             ├─ 👍 the dev (or the Producer after the wait) ──▶ assets/approved/<pack>/
        │ (--round-of 4)                    │      recorded in the asset ledger, import task for a builder
        └──── "Change this" / "#4 is still clunky" ◀─┘
```

- Every asset keeps its **number** (#4) through all its rounds. Rounds don't wait for anyone.
- **Thumbs up** moves the file to `assets/approved/`, records it in `studio/assets/manifest.json` (who
  made it, who approved it, licence, author, source, and for AI art the tool, model, prompt and terms),
  and queues "Import: wire asset #4 … into the game" for a builder (`--part renderer`).
- Game code loads `assets/approved/` only. The assets gate fails on a `assets/staging/` path in code.
- **Feedback** in the dev's words: per card ("Change this"), or typed in "Tell the art department",
  naming assets by number: "yellow gun #4 is still clunky, #7 is perfect". Each named asset gets the
  words for its next round; without a number it's a note to the art department.
- **When the dev is away**: a design waiting longer than the pace allows (precise 24 h, fast 8 h,
  extreme 4 h, half with MAX SPEED) is approved provisionally by the Producer, logged under "Decided
  without you", and marked on its card. The dev can still send it back. The style sheet always waits
  for the dev: it becomes the art reference in the Game Bible.
- **References** from the dev, labelled: "Look like this" (photos, screenshots, clips: kept in the
  reference library, never shipped) or "Use this in the game" (the dev's own model or art: recorded as
  theirs in `assets/own/`). Both are listed in `studio/art/references.json` for the art department.

## The Asset studio

Waiting for you · In the works · Approved · References: every asset with its number, round, maker, licence, the
dev's last words and earlier rounds (2.80: from the terminal; the War Room's view is gone):

```bash
npm run art                                   # every asset, its round and status
npm run art -- approve 4 --by <name>          # (no # on the command line: it starts a comment)
npm run art -- changes 4 "slimmer barrel" --by <name>
npm run art -- say "yellow gun #4 is still clunky" --by <name>
npm run art -- ref photo.jpg --label "hotel lobby mood" --kind look --by <name>
```

## The asset ledger

`npm run asset -- add` records files where they are when they're already in `assets/`, `public/` or
`web/`, and copies anything else into `assets/<pack>/` (namespaced). Fields are kept apart: `author`,
`source`, `licence`, `creditRequired`/`credit`, `rightsHolder`, `declaredBy`, `madeBy`, `generated`.
`npm run asset -- import-manifest <pack>/MANIFEST.json --by <name>` records a whole pack;
`npm run asset -- update <file> --by <name>` re-records a re-export.

Asset tools stay outside the repo (`docs/EXTERNAL-TOOLS.md`, `docs/BLENDER-ORCHESTRATOR.md`).

## The factory

`npm run asset -- make` makes a 3D asset right instead of only refusing a wrong one (harness/asset-factory.mjs):

```bash
npm run asset -- spec crate --size 1x1x1          # studio/art/specs/crate.asset-spec.json: the spec owns the geometry
npm run asset -- make crate --from crate.py --by <you>   # a Blender script you wrote, or a .glb/.gltf/.fbx/.obj
npm run asset -- look crate                       # the three previews, the numbers, the newest failure
```

The spec gives the size in metres with a tolerance, the pivot (bottom centre), +Y up and +Z forward, the triangle
budget per LOD, the texture size, the material count, named sockets, the collider and a clearance box. `make` runs:
the vault search, the script (headless), the normaliser (`tools/blender/sanitize_glb.py` under the heavy lock: units,
axes, pivot, merged materials, the `UCX_` hull, LOD1 and LOD2, three previews; it never stretches a mesh, `--fit`
scales it evenly to its largest side), a pending row in the asset ledger, the asset gate, the picture checks, then a
round in the Asset studio and its review with a compare sheet (`--ref <png>` adds the target pictures). The first
failure prints its fix line and writes `.studio/asset-failures/<name>-try<n>/` (exact numbers in
`geometry-report.json`, `spec.json`, `preview-compare.png`). One asset has one maker at a time, and an agent makes at
most `maxRounds` rounds (studio/asset-review.json, with the Blender program in `blender`) before the dev answers.
The gate checks every GLB for NaN vertices, and an asset with a spec for its sides, axes, pivot, LODs, sockets and
collider. The dev's approval moves the model with its previews and spec and replaces the pending row.

## The visual target

The spec owns the geometry; the target pictures own the look. They are made once per asset and approved once
(harness/asset-target.mjs, harness/asset-look.mjs):

```bash
npm run asset -- target crate --by <you>          # reference pictures from the spec and the approved style
npm run asset -- look crate                       # the target's state and the numbers against it
npm run asset -- look crate --judge               # a model's second look (off until a model is named)
```

`target` refuses without a spec. Its prompt is built by code from the spec (category, sizes in metres, sockets) and the
game's approved style (the newest approved `style` design, and `studio/art/style.json`: `palette`, `materials`,
`avoid`); `--note "..."` adds one sentence. The pictures, `prompt.txt` and the ledger `target.json` go to the vault's
`refs/<name>/target/`, outside the repo. A paid set is filed as a `concept` design in the Asset studio: the Director or
the owner approves it there (the Producer's approval after the pace's wait counts too), and only then are the pictures
the target that `make` puts in the compare sheet and the review. Whether a picture is approved is read from its design
each time, so it cannot drift.

Settings, in `studio/vault.json` under `target`: `provider` (`stand-in` or `vertex`), `model` (the image model's name;
none is assumed), `location` (us-central1; `global` gives the host with no region prefix, which a Gemini image model needs), `api`
(`predict` or `generateContent`; unset: `generateContent` when the model id starts with `gemini`, else `predict`),
`views` (front, side, three-quarter), `size` (sent as `sampleImageSize` for `predict`, `imageConfig.imageSize` for
`generateContent`, only when set), `maxPerDay` (24 paid pictures a day across every asset, counted from the ledgers;
over it `target` refuses and says when the UTC day ends), `paletteMax` (60), `aspectTolerancePct` (25), `judge.models`
and `judge.tool`. With no model named the stand-in runs: a flat box per view in the style's first colour with a striped
border. It costs nothing, is never filed for approval and is never the target.

The `vertex` provider sends one request per picture, in one of two shapes, with the key from the main checkout's `.env`
in the `x-goog-api-key` header; key and project never reach a file, a log line or an error. Imagen `:predict` takes
`instances` and `parameters` (`sampleCount`, `outputOptions.mimeType`):
https://docs.cloud.google.com/vertex-ai/generative-ai/docs/image/generate-images . A Gemini image model's
`:generateContent` takes `contents` and `generationConfig` (`responseModalities`, `imageConfig`) and answers in
`candidates[0].content.parts[].inlineData`: https://docs.cloud.google.com/vertex-ai/generative-ai/docs/multimodal/image-generation .
The page sends `["TEXT", "IMAGE"]`; the studio's own run sent `["IMAGE"]` and got a picture, so that stays. A 404 says
which api and location were used and that the other api, or `global`, may be the fix. Each paid picture is one line in
`.studio/vertex-usage.jsonl`, which `npm run budget` reads, and a spend budget cut on Vertex stops `target` too.

The harness reads PNG only. The request asks for PNG (`target.png`: unset asks until a model's service answers 400 to
the option, `ask` always asks, `never` never asks). On a 400 for a request that carried the option, the same request is
sent once more without it, the output says "the service refused the PNG option; asked again without it", the ledger
rows say `pngAsked: false`, and the vault's `target-state.json` remembers it for that model; any other 400 is not
retried. Whatever type arrives is then handled as below; when a JPEG (or WebP) arrives anyway it is converted before
anything else uses it, with `ffmpeg` if it is on PATH, else the Blender named in `studio/asset-review.json`. The original
file stays beside the PNG; the ledger's `sha256` is of the original and `pngSha256` is of the PNG. With no converter the
round is kept, its rows say `needsPng: true`, and the output says: the picture is a JPEG and no converter was found
(ffmpeg or Blender): install one, then `npm run asset -- target <name> --refile`. `--refile [--round <n>]` files the
contact sheet of an existing paid round (the newest by default) as the concept design after converting what needs it. It
sends no request and writes no spend line, and it refuses a stand-in round.

The numbers, always on and with no model: per matching view, the palette distance between the dominant colours of the
preview and the target (0 to 441, background ignored) and the silhouette's width-to-height ratio. They go into the
review file and the compare sheet's caption line. Over `paletteMax` or `aspectTolerancePct` they are a WARNING line,
never a failure: a picture is not a measurement. The judge sends the compare sheet through the harness's own model
route and wants `{ silhouette, palette, proportions, materials }`, each `match` or `off` with one sentence. Its answer
goes into the review file and the failure bundle. It never approves; two or more `off` give the art department a round
with the sentences (the design itself waits for a person); any other answer is kept as "no answer" and changes nothing.

## The vault

Approved assets are kept outside the game, in the folder `studio/vault.json` names (`~/hatchcraft-vault`), so the
next game reuses them (harness/vault.mjs):

```bash
npm run vault -- add assets/approved/props/crate.glb --name crate --tags wood,box --by <you>
npm run vault -- find "wooden box"                # the best five: id, name, size, triangles, tags
npm run vault -- use V-004 --as assets/approved/props/crate.glb --by <you>
npm run vault -- list | verify                    # verify: every file still matches its sha256
```

`add` takes only an asset the ledger shows approved. `use` copies it with its previews and writes the ledger row with
the vault id. `make` searches the vault first: a hit over `hitLine` stops it and prints the `use` line, unless you say
why it does not fit with `--new "<why>"`. The search is kept in the asset's round either way.
