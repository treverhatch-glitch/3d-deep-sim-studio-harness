# Studio Task Queue (`studio/NEXT.md`)

> Managed by `node harness/task.mjs`. One line per task so agents and the Zero-Token HUB can parse it without context bloat.

## IN_PROGRESS
_No task currently in progress. Run `node harness/task.mjs next`._

## BACKLOG
- [ ] **T-001** [P0] (`producer`) — Run `npm run handoff`, then make your game (`npm run new-game <name>`) or bring one in (`npm run onboard`), and write `studio/PLAN.md` for it
- [ ] **T-002** [P1] (`designer-calibrator`) — Balance: sweep one tuning number of the new game (`npm run balance`) and pick a value with a person
- [ ] **T-003** [P1] (`builder`) — Add one player action to the game's rules, record its games again in the same commit, and get `npm run verify` green
- [ ] **T-004** [P1] (`qa-playtester`) — Playtest: the first seeded runs of the rules (`node harness/sim-gates.mjs playtest engine/<name>`) and what they show
- [ ] **T-005** [P2] (`reviewer`) — Review: read the last merge and write a note in `studio/reviews/`

## DONE
_1 finished task is in `studio/DONE.md` (newest first). This file keeps only open work._
