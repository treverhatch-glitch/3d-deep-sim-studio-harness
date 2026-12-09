# Release 3.5.0: fewer switches, switched on

The owner changed the rule: new mechanisms are on by default, and a switch stays only as an escape hatch. This release
puts that into effect for the nineteen switches of 3.4.0 to 3.4.2, counts every setting, and puts the harness under its
own size check. Nothing here is a new feature for a game. It has run on the harness's own tests; the real runs are listed
in docs/REAL-RUNS.md.

## Before you upgrade

1. `STUDIO_AGENT_CLEAN` is now on. If a session will not start, set `STUDIO_AGENT_CLEAN=off` and report it. A role that
   lacks a tool it needs gets that server's name in `STUDIO_<ROLE>_MCP_ALLOW`.
2. `STUDIO_PLAY_MAP_FILL` is now on. Until a complete Play Mode run is on record, every land run's Play Mode stage runs
   in full. A studio that relies on focused Play Mode runs should check `engines.<x>.fullLandHours`, or set
   `STUDIO_PLAY_MAP_FILL=off`, before it upgrades.
3. `STUDIO_GUILTY_LANE`, `STUDIO_BASE_RED`, `STUDIO_RETRY_SAME_TREE`, `STUDIO_STORM_GUARD` and `STUDIO_EARLY_RED` now act
   on trains. Each can be set to `off`.
4. `STUDIO_DONE_GATE` and `STUDIO_CLAIM_WIDTH` can refuse a task close or a wide claim. Each says why.
5. Local edits to harness files must be dropped or committed before the upgrade.

## Switches on by default

`STUDIO_SESSION_SCHEMA`, `STUDIO_INTERVENTIONS`, `STUDIO_AGENT_CLEAN`, `STUDIO_BRIEF_CEILINGS`, `STUDIO_DOOR_V2`,
`STUDIO_RETRY_SAME_TREE`, `STUDIO_BASE_RED`, `STUDIO_STORM_GUARD`, `STUDIO_DONE_GATE`, `STUDIO_FAILURE_CLASS`,
`STUDIO_CLAIM_WIDTH`, `STUDIO_OPS_BASICS`, `STUDIO_EARLY_RED`, `STUDIO_GUILTY_LANE`, `STUDIO_RIG_LIVE`,
`STUDIO_PLAY_MAP_FILL`, `STUDIO_FULL_RED_LANES`, `STUDIO_DEV_SPEED`: unset is on; `off`, `0`, `false` or `no` is off.
`STUDIO_PROVE_TEST` is a mode: unset is `report`, `block` blocks, `off` is off. Each hatch is listed for removal
(`npm run settings -- hatches`).

## One settings panel

`npm run settings` shows a panel of 68 rows in 9 groups, and has `set`, `find`, `why` and `hatches`. docs/SETTINGS.md
is the panel; docs/SETTINGS-ALL.md is the full map. Every name has a tier. The count of names may only go down: a new
`STUDIO_*` name fails `node scripts/settings-map.mjs --check`.

## The harness under its own size check

`node scripts/check-harness-size.mjs`: a file over 400 lines, a function over 80 lines and a line over 140 characters
may not grow, and a new file may not start over a limit. Its baseline only goes down (`--prune`). New code goes in a
new small module.

## Smaller changes

- docs/REAL-RUNS.md replaces the markers that were scattered through the docs.
- CLAUDE.md no longer imports `studio/CURRENT_TASK.md`.
- The status line comes from the session log. The launch prompt no longer asks an agent to say what it does; the
  launcher reads it from the newest tool call and shows it, marked "(from the log)", in the heartbeat, the hand-back
  note and `npm run agent -- list`. `npm run agent -- now "<text>"` still works and wins for ten minutes.

## A fault this showed, fixed (P-488)

With `STUDIO_RETRY_SAME_TREE` on, the by-name check of the target alone was turned into a complete land run. A step
that lands nothing now stays by name.

## Limits, said plainly

- The status line is read from claude sessions' logs only. Another tool's session keeps its own `now` text.
- The nineteen switches on by default have run in the harness's own tests, not yet on a studio's real land runs.
