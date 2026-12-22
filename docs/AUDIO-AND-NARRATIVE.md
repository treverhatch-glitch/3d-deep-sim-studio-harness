# Audio and Narrative

Keep these out of the pure simulation.

## Recommended places
- Audio cues, music, and SFX → game repo presentation / audio layer
- Story beats, dialogue, and narrative triggers → game repo narrative or content files
- The pure sim (`src/sim/**` or equivalent) should only expose state and events. It should not play sounds or contain story text.

## Simple pattern
- Sim emits events or state changes (e.g. “fuel low”, “quest complete”).
- Presentation layer listens and plays audio or shows narrative.
- This keeps replays deterministic and ports easier.

Agents should not add audio libraries or dialogue strings inside simulation code.

## Voice lines and dubbing (optional)

[VoiceStudio](https://github.com/debpalash/VoiceStudio) is a local, open-source alternative to paid
voice services: voice lines, voice cloning from reference audio, dubbing into many languages,
text-to-speech with several engines, and transcription, all on your own machine with no
per-character fees. It is listed as an optional plugin (set `"enabled": true` for `voicestudio` in `studio/plugins.json`).

Best practices:

- Use it only when the Game Bible keeps a layer that needs voice (narrative beats, quests, a
  tutorial). Crossed out, skip it. It is never a required gate, like the Blender tools.
- It runs as its own app; the harness never vendors or links its code. It is AGPL-3.0, and its model
  weights and voices have their own terms: check those before shipping audio made with them.
- Clone only voices you have the rights to (your own, or a voice actor's with written consent).
- Keep the script as data (dialogue files in the game's content folder), generate audio from it, and
  save the generated files with the line ID they belong to, so a changed line can be regenerated.
- Generated audio goes through the same approval gate as other external assets.
- Install it from its README. Review any `curl … | sh` installer before running it.

## The dialogue check

`npm run dialogue -- check [files]` reads story files and finds, with no model, what a player would hit: a way that
leads nowhere, a part of the story with no ending, a line that is too long. It follows the studio's craft shape: a
writer or the narrator makes the file, the two readers turn it into one graph (the normaliser), the check is the gate,
a person reading the story is the second look, and the result is the record. It joins a task's checks for the dialogue
files that task added or changed (`--all` checks every file). With no dialogue file in the repo it says nothing.
`stats <file>` prints numbers (nodes, lines, words, speakers, endings, shortest and longest path); `dot <file>` prints
the graph in DOT so a person can draw it (unreachable nodes gray, trap nodes red).

Two formats, one graph. The harness's own `*.dialogue.json`:

```json
{ "id": "keeper", "start": "greet", "speakers": ["Keeper"], "vars": { "coins": 0 },
  "nodes": {
    "greet": { "speaker": "Keeper", "text": "Will you climb?",
      "choices": [ { "text": "Yes.", "to": "top", "set": { "asked": true } },
                   { "text": "A coin.", "to": "top", "if": "coins >= 1" } ] },
    "top": { "speaker": "Keeper", "text": "The whole bay.", "end": true } } }
```

A node has `text` or `textKey`, then `next` or `choices` (each with `to`, optional `if` and `set`) or `end: true`.
`if` is a small expression: `gold >= 10`, `met_guard`, `!x`, `a && b`. Yarn Spinner `*.yarn` files are read too:
nodes, `Speaker: line`, options (nested), `<<jump>>`, `<<detour>>`, `<<set>>`, `<<declare>>`, `<<if>>` blocks,
`<<stop>>`, `#line:id` keys. Anything else is reported as `not read: <the line>`, never guessed. A Yarn file's first
node (and one titled `Start`) is where the story starts; `entries` in the config adds more.

FAIL: a missing start node, a target that is no node, a node with no way on that is not an end, a trap (no ending can
be reached), a speaker not in the cast (`speakers`, or `studio/narrative/cast.json`), a repeated node, an `if` that
cannot be read, a `voice` file that does not exist. WARNING: a node nothing leads to, a variable read and never set or
set and never read, a choice whose condition is always false, an empty or long line, too many choices at once, a text
key missing from a language table (`studio/narrative/strings/<lang>.json`), a key in a table no line uses.

Config is `studio/narrative.json`: `strict` (true turns warnings into failures), `lineLimit` (140), `boxes`
(`{ "Speaker": { "maxChars": 60 } }`), `maxChoices` (4), `entries`. Examples that pass: `studio/narrative/examples/`.
## The audio gate

Sound follows the same pipeline as every craft in this harness: **maker -> normaliser -> gate (code, no model) ->
second look (a person or a model) -> record**. One command does each step: `npm run audio -- <step>`.

| Command | What it does |
| --- | --- |
| `npm run audio -- check <file>…` | The gate: the numbers of each file, then FAIL or WARN lines. Exit 1 on a FAIL. |
| `npm run audio -- check --all` | The same for every sound file git tracks. |
| `npm run audio -- fix <file>` | The normaliser. Writes `<name>.fixed.wav` beside the file; `--in-place` replaces a WAV. |
| `npm run audio -- make <recipe>` | The maker: a sound from `studio/audio/recipes/<name>.sfx.json`, then fix, check, sheet, ledger. |
| `npm run audio -- sheet <file or folder>` | The second look: a contact sheet PNG and a review request per file. |
| `npm run audio -- list` | The recipes, and every sound file with its category. |

`task done` (and `task done --check`) runs the gate on the sound files the task added or changed, the same way the
asset gate finds changed files. A file the task did not touch is never its business. A FAIL refuses task done;
a warning is printed and never refuses.

**Formats.** WAV is read directly: 8, 16, 24 and 32-bit PCM, 32 and 64-bit float, any number of channels, the
extensible header. `.ogg`, `.mp3`, `.flac` and `.m4a` go through `ffmpeg` (on PATH, or `"ffmpeg": "<path>"` in
`studio/audio.json`), decoded to a WAV in a temp folder. Without ffmpeg such a file is "not judged: install ffmpeg or
keep a WAV master beside it", a warning.

### The numbers

- **Loudness (LUFS)**: integrated loudness by ITU-R BS.1770-5: K-weighting, 400 ms blocks, the -70 LUFS absolute gate
  and the gate 10 LU under it. The filter is derived for the file's own sample rate. A file shorter than 400 ms is
  measured as one block of its own length. Silence has no loudness, not a number.
- **True peak (dBTP)**: the highest level with the signal oversampled 4x, as BS.1770 Annex 2 asks.
- **Sample peak (dBFS)**: the highest sample.
- **Clipped**: runs of 3 or more samples in a row at full scale.
- **DC offset**: the mean of the worst channel; the waveform sits off the centre line.
- **Leading and trailing silence (ms)**: time under -60 dBFS (`silenceDb`) at each end.
- **All silent**: no sample above -60 dBFS.
- **Length, sample rate, channels**: as the file says.
- **Stereo correlation**: -1 to 1 between the first two channels; under -0.5 the sound cancels when played in mono.
- **Loop seam** (a file whose name matches `"loops"`, default `*_loop.*`): the step from the last sample to the
  first against the file's usual step, and the level of the last 50 ms against the first 50 ms.

### What fails and what warns

With no `studio/audio.json`, only these fail: **unreadable**, **clipped**, **all silent**, and **a loop whose seam
clicks** (a step over 10x the usual step, `seamRatio`, and over 0.001, `seamFloor`). Nobody argues with those.

Everything else is a warning: loudness off its category's target, true peak over the ceiling, long silence, DC,
mono trouble, sample rate, channels, length, a loop's ends at different levels. With `"strict": true` in
`studio/audio.json` every warning fails. "Not judged" stays a warning.

### The config: `studio/audio.json`

Absent, the built-in defaults hold (harness/audio-gate.mjs `AUDIO_DEFAULTS`). A key you set replaces the default; a
category you name is merged key by key over the default of that name; a new name adds a category.

```json
{
  "strict": false,
  "ffmpeg": null,
  "loops": ["*_loop.*"],
  "categories": {
    "sfx": { "globs": ["**/sfx/**"], "lufs": -18, "tolerance": 4, "truePeak": -1, "leadMs": 10, "trailMs": 500,
             "seconds": [0.02, 20], "sampleRates": [44100, 48000], "channels": [1, 2] }
  }
}
```

Categories by folder glob, first match wins: voice (`**/voice/**`, `**/dialogue/**`), music, ambience
(`**/ambience/**`, `**/ambient/**`), ui, sfx. Any other sound file is "other": no loudness target, the rest applies.

Where the defaults come from:

- **Voice and music -24 LUFS ± 2, ambience -24 ± 4, true peak -1 dBTP**: the GANG IESD mix recommendation v03.02
  (2015) for console titles (-24 LUFS ± 2 LU, true peak at most -1 dBTP), measured by BS.1770. Its handheld target
  is -16 LUFS: a mobile game sets its own.
- **sfx -18 LUFS ± 4, ui -20 ± 4**: the harness's choice. No standard sets a level for one short sound on its own;
  a one-shot measured alone reads louder than a mix average. Set your own once the game has a mix.
- **Silence under -60 dBFS; sfx and ui 10 ms before the sound**: the harness's choice: a late start is felt as lag.
- **44.1 and 48 kHz, 1 or 2 channels**: the harness's choice: the rates and layouts game engines and browsers play as they are.
- **Correlation under -0.5, DC over 0.01, seam step 10x, ends 3 dB apart**: the harness's choice, wide on purpose.

### The normaliser

`fix` trims the silence at both ends, removes DC, adds 5 ms fades, then sets one gain: the category's target, held
under its true-peak ceiling. It prints the numbers before and after. A loop keeps its ends: no trim, no fades.
`fix --loop` cross-fades a loop's last 50 ms into its start so the seam joins.

### Voice lines

The script is `studio/voice-manifest.json`: `characters` (`characterId`, `localVoiceId`, `localTerms`, and for the paid
provider `elevenLabsVoiceId`, `elevenLabsTerms`; `pitchScale` and `speakingRate` from 0.5 to 2) and `lines` (`lineId`,
`characterId`, `emotion`, `locale`, `text`, `systemLane`). The terms say under what licence a voice may be used in a game.

`node harness/voice-pipeline.mjs make` speaks each line that has no voice or an old one with a program on this machine
(Piper, or Kokoro), sets it to 48 kHz 16-bit mono at the voice level, judges it, and writes the WAVs, their subtitles and
`bank.json` under `voice.outDir`. With no such program it says SKIP and exits 3. Task done checks the lines a change
touched by itself. `studio/game.json` `voice`: `provider` (`local-piper`), `command`, `manifest`, `outDir` (`assets/voice`;
a Unity game: `<project>/Assets/Game/Resources/voice`, where `DialogueVoiceBank` loads them).

### The maker

A recipe (`studio/audio/recipes/<name>.sfx.json`) is the sound's source and its provenance:

```json
{ "seed": 4, "sampleRate": 48000, "seconds": 0.4, "category": "sfx",
  "layers": [ { "wave": "square", "freq": { "from": 988, "to": 988, "curve": "exp" },
                "env": { "attack": 0.002, "decay": 0.02, "sustain": 0.6, "release": 0.01 }, "gain": 0.35,
                "start": 0, "seconds": 0.08, "vibrato": { "rate": 4, "depth": 0.1 },
                "filter": { "type": "low", "from": 5000, "to": 5000 } } ] }
```

Waves: sine, square, saw, triangle, noise. `env` times are seconds and `sustain` a level; `vibrato.depth` is a share
of the frequency; `filter` sweeps its cutoff from `from` to `to`. Noise comes from a generator seeded by `seed`: the
same recipe gives the same bytes every time (no random numbers, no clock). The file goes to
`assets/audio/<category>/<name>.wav` (`--out` or `"out"` to change it), is normalised (a `_loop` file is
cross-faded), checked and drawn, and gets a row in the asset ledger as the studio's own work with the recipe's path
and sha256. `--vault` also keeps it in the vault. Ten starters: click, confirm, error, coin, whoosh, thud, pop,
alarm, pickup, engine_hum_loop.

### The second look

`sheet` draws one PNG per call (`.studio/audio-sheets/`): per file a waveform, a spectrogram and the numbers as bars
(green within the limit, amber a warning, red a failure), with red marks at clipped samples and at a seam that
clicks. It writes a review request per file in `.studio/asset-reviews/audio-<name>.md`. Nothing is approved by code:
a person or a reviewer listens and answers with `npm run asset -- review audio-<name> --pass` (or `--fail "why"`)
`--by <name>`; the maker can't pass its own.
