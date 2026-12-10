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
