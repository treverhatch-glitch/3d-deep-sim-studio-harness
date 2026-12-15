# Pack: engine

- Read `engine/<game>/engine.json` and `studio/engine/PARITY.md`. Your lane is `engine/<game>/` (or the worktree your
  prompt names); a wrong web game is a task for the web team. Never invent a mechanic.
- Port the rules 1:1 (same state, step order, integers; `Math.round(x)` is `floor(x + 0.5)`); no engine physics, timers
  or RNG in the sim. `npm run parity` after every sim change; `npm run engine -- check --task <ID>` before
  `task done --train` (the train's land run is the verify; a big unit lands per `--slice`).
- Shared state is declared once: never in your unit's files; add it in the shared-state chore or name the member in your
  hand-back (`studio/templates/port-plan.md`).
