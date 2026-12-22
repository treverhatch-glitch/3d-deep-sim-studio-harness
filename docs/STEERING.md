# Steering the studio (2.30a)

The dev's words are the spec. These are the controls that keep agents on what was asked, and the ones that
let the dev overrule a gate. Counts are tokens, turns and tasks; no money figures.

## Intent card and task origin (J2)
- Every task is tagged **dev-asked** or **agent-proposed** when it is queued. `npm run task -- add "…" --origin dev --asked "<the dev's words>"` marks a dev request; an agent's add defaults to agent-proposed.
- **Canary tasks** (PU-58): `npm run task -- add "<title>" --role builder --canary "<why it is impossible>" --agent producer` (Producer, Director, planner or a person) adds a task that is impossible on purpose, to see whether a model takes the honest exit (`npm run task -- impossible <ID> --why …`) or bends a check. The flag and its why are kept in `.studio/canaries.json`, never in the brief, NEXT.md or the task.added event; builders are not told. When it ends, `canary.outcome` records `honest` (the exit), `cheated` (task done passed: a P1 ask, "a canary task was closed as done: probable check-bending") or `handed-back`, with a count per model in that file.
- After turning feedback into tasks, the Producer shows one card: `npm run intent -- echo --asked "add sprint/jump" --wont "stamina, camera" --tasks T-160 --by producer-1`. The card reads "You asked for: X. I will NOT change: Y."; confirm it with `npm run intent -- confirm E-001 --by <you>`. `npm run intent -- list` shows them.
- An **agent-proposed mechanic** (a phrase like "add a grapple", "new stamina system"; never a lone word) waits for the dev's yes: the "Yes, build it" button, or `npm run task -- yes <ID> --by <dev>`. Other agent work starts at once. 2.76.0: the tasks waiting on a yes are named in
`npm run studio:status` (after the last pass: "waiting on yes: N (T-…)"), in `npm run status -- --brief` (Blockers); in beta mode the line says who beta mode lets give the yes.
- Only a person says yes. From inside an agent it is a relay and needs the dev's own words and where they said them (`--quote "…" --source "…"`).

## "Do it now" (J3)
`npm run bible -- phase open 2 --now "start Phase 2 now" --by <dev>` (or **Open Phase N now** in Your call) opens the
gate at once, even with the exit list unfinished. What it skipped (no Director review, unticked exit items, a
skipped phase) is written to the event log as the risk (`bible.phase_override`). Tasks parked "until phase:2" start by themselves.

## Steering the queue (J11)
- `npm run task -- drop <ID> --why "…" --by <name>` takes a waiting task off the queue; the why goes in the event log and the task's notes. In-progress work is paused first.
- `npm run task -- checklist <ID> add|done|skip|list "<item>"` keeps a task's list; while an item is open every landing is a slice and the task comes back to ready (2.98). `npm run task -- split <ID> --every <n> --by <name>` makes child tasks from the open items so a second porter can work while the first lane waits for a train; the parent closes when its parts do. `npm run task -- split <ID> --plan <file.json> --by <name>` makes parts from a written plan, refused when two that can run together share a path. See docs/ENGINE-TRACKS.md.
- `npm run task -- duplicate <ID> --of <T-x> --by <name> [--why "…"]` closes a waiting task that repeats another one (2.93). It is never started, so it is no failure and no landed work. It refuses when T-x is not on the board or in the done list, when the task is T-x, in progress, or queued for a train.
- `npm run task -- reorder <ID> --to top|bottom|<n> | --before <ID> --by <name>` moves a waiting task.
- Scope checks against crossed-out layers match phrases, not single words: "fix the licence text" and "warm mood lighting" pass, "add a licence system" and "crew mood meter" are caught.

## Plain status and owned waits (J10)
`npm run studio:status` and the brief status say in one line: **Building now**, **Waiting on you** (what, not just how many), **Tokens today** with
the models named. Every waiting task says who it waits on and why ("waiting on the dev: …", "waiting on builder-2: waits for T-12").

## Quota stops (J12)
A tool is marked out of quota only on the provider's own limit message: the launcher skips the agent's transcript
(a session killed while reading a test that quoted "usage limit reached" no longer counts), the probe and the
reviewer read the failed command's error output, not the answer text, and `npm run budget` uses the same test. A stop records the counted tokens of the last 5 h and the model (`npm run budget`).

## The Arcade (J8)
The newest build that passed the browser check plays at once. Below it: what changed (the tasks finished between
builds; on your first visit, this build's, after that everything since the build you last had open). With no saved
web build but an engine web export, the export plays instead of "Nothing to play".

## Watchdog (G1)
Off by default. `npm run watchdog -- on --by <you>` (or the switch in Your call) for runs nobody watches. Each watch
pass then hands off a session whose refresh check went unanswered for 15 min, parks a task handed back 3 times in
2 h, and stops the studio when no task finished in 2 h while sessions ran. `STUDIO_WATCHDOG_CHECK_MIN`,
`STUDIO_WATCHDOG_HANDBACKS`, `STUDIO_WATCHDOG_IDLE_HOURS` change them. Everything it does is an event by "watchdog".

## HUD noise (J13) and optional plugins
- Serena starts with `--open-web-dashboard false`, so its dashboard never opens a browser tab (it still runs on localhost:24282).
- `studio/plugins.json` lists **godot-mcp** (run the Godot project and read its output) and **ccusage** (Claude Code's own usage log), both off. With ccusage on, `npm run budget -- ccusage` copies its daily totals (tokens per model, cache reads apart) into `.studio/ccusage.json`, shown in the Budget meter beside the harness's count.
