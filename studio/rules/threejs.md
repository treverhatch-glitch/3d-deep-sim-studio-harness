---
scope: ["engine/**/src/**", "engine/**/modules.json"]
enforcedBy: harness/engines/threejs/statics.mjs
---

# Rule: a Three.js game keeps its rules apart (`studio/rules/threejs.md`)

`docs/THREEJS.md` says what is where. A check reads every changed file.

- **`src/sim` knows nothing outside itself**: no Three.js, no page, no `Date`, no `Math.random` or `Math.sin` (`rng.ts` and `math.ts` have exact ones), nothing
  that waits, no variable beside the state. The state is plain data: it is the saved game.
- **The view reads the state and sends inputs**, never the other way round. It blends between two ticks with `share`.
- **Modules come from the kit** (`kit.physics?.…`), never by an import: one that is off is empty. Whether one is on is the producer's decision.
- **Few draw calls**: `Parts` and `many` in `src/kit/scenery.ts`. `dispose` what you take away.
- **Words** are in `src/text/en.json`, numbers in `src/sim/tuning.json`. A new picture, model or sound needs its line in `public/ORIGINS.json`.
- A change players see gets a test in `tests/play`, one of the rules in `tests/sim`. Look at it: `npm run engine -- capture`.
