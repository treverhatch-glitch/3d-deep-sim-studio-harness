# A game in Three.js

A browser game: one link to play, on a computer and a phone. The rules are TypeScript that plays whole games in milliseconds; the picture is Three.js.

```
npm run new-game my-game -- --kit neighbourhood    or --kit blank; npm run new-game -- --kits lists them all
npm run engine -- sim                              the rules and their tests: a second
npm run engine -- gate                             everything a land asks, the built game in a browser included: a minute or three
npm run engine -- build --target page              dist/play.html: one file that opens with a double click, or goes up as one page
npm run engine -- capture                          pictures of a whole game
npm run engine -- modules                          the ready-made parts, and which are on
```

In the game's own folder `vite` (`npm install` first, then the script `dev`) starts it in your browser and shows every change at once.

It needs Node 22.18 or newer and, for the checks in a browser, Chrome, Edge or Chromium (found by itself, or `STUDIO_BROWSER`).

## One chat, one game

An AI chat that has this repository and makes a game by itself needs no board and no crew:

1. `npm ci`, then `npm run new-game my-game -- --kit blank`. The game is `engine/my-game/`, a git repository of its own.
2. Work there on a branch. Rules in `src/sim`, what is drawn in `src/view`, words in `src/text/en.json`, numbers in `src/sim/tuning.json`.
3. After each step `npm run engine -- sim`; before you show it `npm run engine -- gate`. A rule that was meant to change:
   `node harness/sim-gates.mjs golden engine/my-game --update`, with `Golden-Reason: <what was asked for> <why it moves the games>` in the commit.
4. `node harness/land.mjs threejs <branch>` lands it on the game's `main` (with a board the merge train does that: `task -- done`). `npm run engine -- build --target page` makes the file to publish.

Say it was made with the harness only when `npm run engine -- gate` passed.

## What is where

| Folder | Holds | May use |
| --- | --- | --- |
| `src/sim` | the rules: state, one tick, who wins, what may never be true, a plain player that wins | nothing outside it: no page, no Three.js, no clock, no `Math.random`, no `Math.sin` (`src/sim/math.ts` and `rng.ts` have exact ones) |
| `src/view` | the scene, people, camera, sounds, words on the screen | the rules (to read), the kit, Three.js |
| `src/kit` | the ready-made parts, the same in every game | |
| `tests/sim`, `tests/unit` | tests in Node | |
| `tests/play` | tests on the built game in a browser: `export default ({ test }: Play) => { … }` | |
| `golden.json` | recorded games: the same seed ends the same way | |
| `public/` | pictures, models, sounds, each named in `public/ORIGINS.json` with where it is from and its licence | |

Rules apart from drawing is what makes the rest possible: a saved game is the state itself, a bug is a seed and a tick, and the rules can move to
another language (C# for Unity, Rust) with the recorded games as proof that nothing changed.

## The ready-made modules

`kit` is what the game gets in `view(kit)`. A module that is off is not in the build, and `kit.<module>` is empty.

| Module | What it is | Off when |
| --- | --- | --- |
| `save` | versions, a checksum, the save before kept, codes to copy to another device | a game of one short round |
| `settings`, `quality`, `text` | volumes, calm motion, language; three picture levels and an automatic one; more than one language | a toy |
| `touch`, `gamepad` | a stick and buttons on a phone; a gamepad | a game of clicks and taps |
| `audio` | three volumes, made sounds, files, distance | silence is meant |
| `post` | glow round bright things (the film look stays) | a flat or drawn style |
| `physics` | [Rapier](https://rapier.rs): things that fall, roll and push | nothing falls |
| `nav` | [Recast](https://github.com/isaac-mason/recast-navigation-js): walking maps for people and foes | nobody walks by themselves |
| `bvh` | [three-mesh-bvh](https://github.com/gkjohnson/three-mesh-bvh): fast rays for picking, sight and the camera | small scenes |
| `stream` | a large world in chunks that load round the player | everything fits on the screen |

The producer, the overseer or you decide: `npm run engine -- modules physics off --why "a card game" --by producer`. That is a commit of its own
which passes every check before it lands, so a module some code still needs cannot go. A builder asks. For a new game: `--without physics,nav --why "…"`.

## What a land checks

| Stage | Three.js |
| --- | --- |
| static | it parses; pure rules; modules only from the kit; only the studio's packages, at its versions, from npm with checksums; every word is there; every file has an origin |
| sim | the rules' tests; recorded games; the plain player wins eight seeds; a long idle run; every game once more through saved games |
| holdout | the owner's hidden seeds |
| validators | the compiler reads the whole game |
| edit | tests in Node |
| play | the built game in a browser: it starts, draws within its limits, saves and opens a damaged save, is played to the end three times without piling up memory, fits a phone, asks no other address; then `tests/play` |
| build | `dist/` |

The programs that judge are the harness's own, so a branch cannot change them. What is left in the game (`package.json`, the lock file, `tsconfig.json`,
`vite.config.ts`, a test that is there already) waits for the owner when a lane changes it.

A package the studio does not have: the owner adds it to `engines.threejs.packages` in `studio/game.json` (`{ "name": "version" }`). More than 350 draw calls or
1.5 million triangles a frame: `engines.threejs.budgets`.

## Good to know

- Draw calls cost more than triangles. Things that never move go into one mesh (`Parts`), many of the same into one `many(…)` (`src/kit/scenery.ts`).
- What you take out of the scene, `dispose(…)` (`src/kit/stage.ts`): the garbage collector does not know the graphics card.
- Make nothing new in `draw`: no `new Vector3()` a frame for each thing. Animate from `share` and `seconds`, never from a count of frames.
- Physics here moves the picture. When it decides who wins, the rules need a world of their own, stepped in the tick.
- Text goes on the page with `textContent`. A saved game or a player's name is from outside.
- A phone waits for every megabyte: Rapier alone is 1.7 MB packed. Turn off what the game does not use.

Not there yet: packing for Steam, takes side by side, live tuning, the asset refinery (docs/ENGINE.md, "What each engine has"). Speed on a real phone or
graphics card is not measured by any check: a build server draws with its processor.
