---
name: threejs-game
description: Use to make or change a Three.js or browser game with this harness, also in a single chat with no crew: start it, work on it, check it in a browser, make one playable file.
---
### When
- Somebody wants a browser or Three.js game, or the studio's game is one (`studio/game.json`: `"native": "threejs"`).

### Steps
1. Read `docs/THREEJS.md`. A new game: `npm ci`, `npm run new-game <name> -- --kit blank` (or `neighbourhood`). Turn off what it does not need:
   `--without physics,nav --why "…"`.
2. Rules in `src/sim` (pure), picture in `src/view`, words in `src/text/en.json`. Take modules from `kit`.
3. After each step: `npm run engine -- sim`. A rule that was meant to change: `node harness/sim-gates.mjs golden engine/<name> --update`.
4. `npm run engine -- gate`, then `npm run engine -- capture` and look at the pictures.
5. `npm run engine -- build --target page` makes `dist/play.html`, one file to publish.

### Done means
- `npm run engine -- gate` ends with PASS. Say what no check saw: real phones, real graphics cards, how it sounds, whether it is fun.

### Never
- Copy only the way of working and write the game elsewhere: then nothing of it was checked, and "made with the harness" is not true.
- Change a recorded game by hand, a test that is there, or the build files to get through.
