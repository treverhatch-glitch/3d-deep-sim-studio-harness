# Pack: engine

- Read `engine/<game>/engine.json`. Your lane is `engine/<game>/` (or the worktree your prompt names). Never invent a mechanic.
- Rules are plain C# in `Assets/Sim` (one step order, whole numbers; no engine physics, timers or RNG). `npm run engine:sim` after every
  change to them; `npm run engine -- check --task <ID>` before `task done --train` (the train's land run is the verify; a big unit lands
  per `--slice`).
- Shared state is declared once: never in your unit's files; add it in the shared-state chore or name the member in your
  hand-back (`studio/templates/port-plan.md`).
