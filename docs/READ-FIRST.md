# Read First

Read `AGENTS.md` first. Its section 1 is the one read order for every agent; this page doesn't
repeat it, so the two can't disagree.

- Owner with two minutes: `npm run page` (`--post` sends it to the report webhook). One page, at most 60 lines: what landed in
  the last 24 hours, what waits for you, what is wrong, the trains now, what it cost, three commands to try next. The
  older status commands (`digest`, `next-board`, `status --brief`, `harness-health`, `comm`, `report`) stay: each gives
  more detail on one part.
- Workers: `task start` writes a one-page brief (`.studio/briefs/<ID>.md`); read that first, then
  the code it names. Long history? `npm run brief -- <ID>`.
- Producers (including a new model taking over the role): run `npm run handoff`; it covers the read
  order and more. `studio/MASTER.md` maps every key document.
- Held-out checks that run only at the merge train, and why you can't read them: `docs/HOLDOUT.md`.
- Planning a game: `docs/GAME-PLANNING.md`.
- Setting up: `docs/SETUP.md` (first commands), `docs/CLONE-AND-CUSTOMIZE.md` (make it your own), `docs/NEW-GAME.md` (a second game, setups),
  `docs/MODELS.md` (model ids and their overrides), `docs/SELF-HOSTED-RUNNER.md` (run CI on your own PC).
- Roles and tools: `docs/PRODUCER.md` (the Producer's checklist and handover), `docs/ART-DEPARTMENT.md` (art and the asset ledger),
  `docs/VFX.md` (effect specs and checks).

Start here, then follow the task into the code: `npm run map -- find <name>` gets you to it.
