# Release 3.8.0: sound and world

The owner asked for this release by name. It adds a gate for sound, a check for dialogue, a walk check for levels, a speed probe for the
real game, and one named bundle of settings. It has run on the harness's own tests; the real runs still to do are in docs/REAL-RUNS.md.

Every craft pipeline in this harness has one shape, and each part below follows it:
**maker -> normaliser -> gate (code, no model) -> second look (a model or a person) -> record**.

## Before you upgrade

1. Nothing in 3.8.0 changes trains, sessions or work copies. No file for a train, a crew session or a lane copy was touched by
   these parts. The only edit to the task's close is the one call in item 2.
2. Three new gates run when a task closes, for the files that task changed, after the asset gate (`harness/done-gates.mjs`).
   They refuse with the reason in only these cases:
   - the task adds or changes a sound file that is unreadable, clipped, all silent, or a loop whose seam clicks;
   - the task adds or changes a dialogue file with a missing start node or target, a dead end, a trap, an unknown speaker, a repeated
     node, an `if` that cannot be read, or a voice file that does not exist;
   - only with `studio/world.json`: the task changes a level's folders (or its nav file), the level names a nav file, and a goal
     marked must-reach is cut off from every spawn, or a spawn or must-reach goal is off the walkable ground.

   Everything else is a warning, printed and never refused, until the studio's own config says strict: `"strict": true` in
   `studio/audio.json`, in `studio/narrative.json`, or under `walk` in `studio/world.json`. With no sound, dialogue or world
   files, the gates say nothing. A file the task did not change is never its business. `task done --check` runs them too.
3. The Unity template's bridge has three new commands: `perf`, `nav` and `preset`. The package manifest gains the AI module
   (`com.unity.modules.ai`, for the NavMesh). A game with its own bridge adds a command only when it wants that check, and names it in
   `caps` only then: the harness never sends a command that is not in `caps`. The C# files have not been compiled here.
4. The speed probe never runs by itself. Only `npm run playthrough -- perf` starts it.
5. `npm run settings -- preset strict --apply --by <who>` changes the settings file. It makes one backup beside the file first
   (the file's other lines stay as they are), refuses to set a name to a less strict value than the studio has unless you add
   `--yes`, and says to run `npm run studio:reload-env`. Without `--apply` it only prints a table.
6. Generated music is not in this release. The maker makes short sound effects from recipes. Music files are only checked.
7. No new npm dependency and no new setting name. `ffmpeg` is optional.

## 1. The audio gate, the normaliser and the sound-effect maker

`npm run audio -- check | fix | make | sheet | list`. Read docs/AUDIO-AND-NARRATIVE.md, "The audio gate".

- **What is measured.** Loudness in LUFS by ITU-R BS.1770 (the filter is derived for each file's own sample rate), true peak (4x
  oversampled), sample peak, clipping (3 or more samples in a row at full scale), DC offset, silence at each end (under -60 dBFS),
  all-silent, length, sample rate, channels, stereo correlation (under -0.5 vanishes in mono), and for a loop (`*_loop.*`) the seam.
- **What fails with no config.** An unreadable file, a clipped file, an all-silent file, and a loop whose seam clicks (a step over 10x
  the usual). Nothing else fails.
- **What only warns** until `studio/audio.json` says `"strict": true`: loudness off its category's target, true peak over the
  ceiling, long silence, DC, mono trouble, an odd sample rate or channel count, length, a loop's ends at different levels.
  A file that could not be judged stays a warning.
- **Formats.** WAV is read by the harness (8, 16, 24, 32-bit PCM, 32 and 64-bit float, any channel count, the extensible header).
  `.ogg`, `.mp3`, `.flac` and `.m4a` go through an optional `ffmpeg` on PATH or named in `studio/audio.json`. Without it the
  file is "not judged: install ffmpeg or keep a WAV master beside it".
- **The normaliser** (`fix`) trims the silence, removes DC, adds 5 ms fades and sets the gain to the category's target under its
  peak ceiling. It writes `<name>.fixed.wav`; `--in-place` replaces a WAV; `--loop` cross-fades a loop's ends.
- **The maker** (`make`) reads `studio/audio/recipes/<name>.sfx.json`. The same recipe gives the same bytes: noise is seeded, with no
  random numbers and no clock. Ten starters: click, confirm, error, coin, whoosh, thud, pop, alarm, pickup, engine_hum_loop. A made file
  goes through the normaliser and the gate, then gets a contact sheet and a ledger row.
- **The ledger row** records the file in the asset ledger as the studio's own work, with the recipe's path and sha256. `--vault`
  also keeps it in the vault. A path outside the repo is refused.
- **The second look** (`sheet`) draws a PNG per call: a waveform, a spectrogram and the numbers as bars, with red marks at clips and at a
  bad seam. It writes a review request per file. Nothing is approved by code: a person or a reviewer answers with
  `npm run asset -- review audio-<name> --pass` or `--fail "why"`.

## 2. The dialogue check

`npm run dialogue -- check [files] | stats <file> | dot <file>`. Read docs/AUDIO-AND-NARRATIVE.md, "The dialogue check".

- **Two inputs, one graph.** The harness's own `*.dialogue.json` and Yarn Spinner `*.yarn`. A Yarn line the reader does not know is
  reported as `not read: <the line>`, never guessed.
- **What fails** (with no config): a missing start node, a target that is no node, a node with no way on that is not an end, a trap
  (no ending can be reached), a speaker not in the cast, a repeated node, an `if` that cannot be read, a `voice` file that does not exist.
- **What warns:** a node nothing leads to, a variable read and never set or set and never read, a choice that can never show,
  an empty or long line (140 characters), too many choices (4), a text key missing from a language table, a key no line uses.
  With `"strict": true` in `studio/narrative.json` these fail. The file ships with `strict: false`.
- `stats` prints nodes, lines, words, speakers, endings, and the shortest and longest path. `dot` prints the graph in DOT.
- Two example files that pass are in `studio/narrative/examples/`.

## 3. The walkable gate and the mood and camera presets

`npm run world -- walk` and `npm run world -- presets check | list | show <name>`. Read docs/WORLD.md.

- **The nav file** is what the game exports: a mesh or a grid in metres, the agent's radius and height, spawns and goals (a goal is a
  must unless it says otherwise). The Unity template writes it with `StudioNavExport.cs` and the markers `StudioSpawn` and `StudioGoal`.
  The bridge command `nav` asks for it; only the harness sends it.
- **What fails:** a must-reach goal no spawn can reach, and a spawn or must-reach goal off walkable ground.
- **What warns** until `walk.strict` is true: a goal that is not a must and is cut off, islands of walkable ground over the limit, and
  from the comparison with the last passing map: goals lost, a path much longer, a narrowest gap that shrank, reached area lost.
- **The map picture** (`map.png`, from above) marks reached ground, islands, paths, the narrowest gap and where an old path is cut.
  The record is in `.studio/world/walk/<level>/`. A failure files one board task for the level.
- **When it runs:** by hand; at a playthrough's start when the bridge's `caps` has `nav`; and at a task's close (item 2 above).
  With no `studio/world.json` it does nothing.
- **Presets** are data: moods in `studio/world/moods/` (`noon`, `dusk`, `overcast`) and cameras in `studio/world/cameras/`
  (`orbit`, `top`, `follow`). `presets check` fails a value out of range, a bad colour, a camera with no kind or field of view, and a level
  naming a preset that does not exist. It warns on an unused preset and on a mood palette far from the approved style palette.
  `npm run playthrough -- do <id> preset --mood dusk --camera top` sends them to the game with the bridge command `preset`.

## 4. The speed probe

`npm run playthrough -- perf [--minutes 10] [--scenario idle | script <file> | replay <id>]`, then
`perf list`, `perf show <id>` and `perf compare <a> <b>`.
Read docs/PLAYTHROUGH.md, "The speed probe".

- **What it records,** per window (10 s by default): frame time (mean, p50, p95, p99, max), hitches over 50 and 100 ms, memory,
  garbage per frame, draw calls and triangles, and the game's own CPU share. A number the game does not give is `null`, never 0.
- **Quiet machine.** It refuses while heavy work holds the machine (`--wait` waits, `--force` runs beside it and is marked not quiet).
  It runs at 1x; a faster speed is refused without `--force`. A run with no display says so, and its frame times are not judged.
- **What fails with no budget:** memory that grows in a straight line through the run (over 200 MB per 10 minutes, a line fit of 0.9 or
  better), and a game that hung or crashed. Every other number over its default is a warning.
- **The budget** is the keys under `perf` in `studio/playthrough.json`: `frameMsP95`, `frameMsP99`, `hitchesPerMin`, `totalMb`,
  `growthMbPer10Min`, `startupSec`, `regressPct`, `drawCalls`, `triangles`. A key the studio sets fails.
- **Against itself.** A run is compared with the last quiet passing run of the same scenario on the same machine. A number worse by
  more than `regressPct` (15) is a finding naming both builds. Another machine's run is never compared.
- **The chart** (`chart.png`) draws frame time and memory with the hitches and the worst window marked, for the second look.

## 5. One named bundle of settings

`npm run settings -- preset` lists it; `preset strict` shows what it would change; `--apply --by <who>` writes it.
There is one preset, `strict`. Read docs/SETTINGS.md, "Presets".

Four bundles were built first, and only `strict` is left. `fast` and `local-unity` had nothing to set: after 3.5.0 turned the
switches on by default, every speed and machine-size setting was already on. A bundle that does nothing is not shipped, so they
were removed, and the settings check now fails an empty preset.

`strict` moves six switches to their stricter level, each one real and read by code:

- `STUDIO_AGENT_CLEAN=strict`: a crew session found with tool servers from outside the project is ended, not only logged.
- `STUDIO_PROVE_TEST=block`: a lane that adds tests which do not fail without its change is refused until a person accepts it.
- `STUDIO_REACHABILITY=fail`: a build task that leaves new code nothing in the game uses cannot close.
- `STUDIO_GODOT_PIN=fail`: a Godot version, template or test-kit mismatch fails the engine gate.
- `STUDIO_ANCHORS=fail`: a design anchor the deliverable does not meet, with verified evidence, fails the done-check.
- `STUDIO_GOLDEN_REASON=strict`: a golden change needs a reason of 20 or more characters that names a task on the board.

The data is `scripts/settings-presets.json`. The settings check also fails a preset that names a setting that is not on the panel,
a name at its default, a key, a path, a money cap or a model, or a value the code does not accept.

## 6. How the gates join a task's close

`harness/done-gates.mjs` is one call, made after the asset gate: the audio gate on the changed sound files, the dialogue check on the
changed dialogue files, then the walkable gate for a level whose folders changed. The first refusal is returned with its reason.

## What a real run has not shown yet

These rows are in docs/REAL-RUNS.md:

- `harness/audio-wav.mjs`: a real `ffmpeg` on Windows, `.mp3`, `.flac` and `.m4a` files, and a person listening to the made sounds.
- `engine/_unity/Assets/Game/StudioNavExport.cs`: never compiled; a real baked NavMesh and its Play Mode test.
- `engine/_unity/Assets/Game/StudioPresets.cs`: never compiled; a mood and a camera applied in a real scene.
- `engine/_unity/Assets/Game/StudioBridge.Perf.cs`: never compiled or run in Unity; the probe ran only against the stand-in's scripted
  series, so a real player with a display is still to measure.
