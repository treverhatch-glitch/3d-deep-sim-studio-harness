# The Game Bible

What the game is, what it never becomes, and which part is built now: `studio/bible/`. `BIBLE.md` and `NOT-DOING.md` are written from `bible.json`; change them by command.

## The start

```
npm run bible -- intake                          about 20 questions; run it again to fill in the rest
npm run bible -- intake --answers game.json      the same from a file (studio/templates/intake-example.json)
npm run bible -- interview                       the direction, the systems and what each depends on, the technical choices
npm run bible -- check                           what is missing before it can be signed
npm run bible -- sign --by <person>
```

Until a person signs, build tasks wait. Studies, storyboards, documents and throw-away prototypes don't. After that a build task says which phase it is for and what it
serves: `--phase 1 --serves pillar:Calm`.

How long the game is decides how much fits:

| Play length | Layers that fit | What it asks of you |
| --- | --- | --- |
| demo (15 to 30 min) | about 3 | The best first project. The studio can finish most of it; you sign the plan and playtest. |
| short (1 to 3 h) | about 5 | Reviews and a playtest most weeks. |
| medium (5 to 15 h) | about 8 | Ideas, sign-offs at each phase, playtests. |
| long (20 h+) | about 12 | A lot of your time; long games need a person steering often. Some people enjoy exactly that. |
| endless | about 10 | Ongoing design, phase after phase. |

Start with a demo.

## Layers

The intake goes through every kind of system games like yours have (levels, a tech tree, crafting, currencies, markets, crises, story and more). Each gets a **yes** with its
phase, an **explore** (try a light version first) or a **no**. A no is crossed out: `task add` refuses a title that touches it, and only a person brings it back.

## Phases

| Phase | The player | Moves on when |
| --- | --- | --- |
| 1 Early game | Does the core verb by hand; low stakes, fast feedback, a first win | Doing it by hand starts to feel slow, which makes them want scale or tools |
| 2 Mid game | Builds the machine; new systems ease the early grind and add pressure | It runs on its own and opens bigger goals |
| 3 Endgame | Peak tests, then a win, prestige, or endless play | It ends, resets with bonuses, or becomes self-directed |

Only the open phase takes build work. A person opens the next one (`npm run bible -- phase open 2 --by <name>`) once three things are there: the Director's review says
`phase-ready`, every item of `studio/bible/PHASE-<n>-EXIT.md` is ticked, and a person played a build of this phase and said it is fun (`npm run bible -- verdict yes --by <name>`). No
agent answers that last one. `--force "reason"` goes past them, and the reason is kept.

## References

`npm run asset -- add <file or url> --use reference --game "…" --feature "…"` keeps what you design from. References are for study and never ship. `STUDIO_REFERENCE_DIR` can name a
synced folder.

## Your own assets

```bash
npm run asset -- add boat.glb --use game --owner "Hatch" --licence "own work" --by hatch
npm run asset -- add map.png --use reference --game "our old prototype" --feature "island shape"
```

**Use in the game:** you state you own it or hold a licence; the file goes to `assets/` and
`studio/assets/manifest.json` records who said so, when, the licence and a checksum. The harness
records the statement but can't verify it, and this isn't legal advice: a product built on this needs
proper terms from a lawyer. **Reference only:** it goes to the reference library and never ships. The
`assets` gate fails when a file in `assets/` has no record or changed since, or when game code points
at the reference library.
