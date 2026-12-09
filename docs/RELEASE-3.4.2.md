# Release 3.4.2: dev speed, and the queue core follows 3.4.1

A patch on 3.4.1. One new switch. It shipped off; **since 3.5.0 it is on by default, and `=off` is the escape hatch
until it is removed.** With it off the harness behaves as 3.4.1 does, with one stated
exception at the end. Nothing in it has run at a studio, on Windows beyond the online jobs, or on a real engine at a
speed above 1.

## Dev speed (`STUDIO_DEV_SPEED`)

Long tests wait on the game's clock. A game that can run its clock faster in development lets the same checks finish
sooner. The harness's part:

- **One setting, set by a command.** `npm run engine -- speed <1-100|off> --engine <x> --by <name> --why "<text>"
  [--slip <1-3>]`. A person, the overseer or the Producer may run it; a builder's shell may not. It is logged. The
  slip (default 1.25) is the room left for what does not speed up.
- **Time figures follow by themselves.** Once the land script answers `[game-speed] honoured <n>`, a figure T about
  the Play Mode stage becomes T x slip / speed: one minute at speed 2 is 30 seconds, 37.5 with the default slip. It
  is never above T and never under 30 seconds, so no limit gets longer at any speed. Recorded times are kept per
  speed; from three runs at a speed their own median is used for estimates.
- **Verdicts that matter stay at normal speed.** The speed goes to a train's complete batch run only. A by-name
  step, the owed full run, a run of the target alone, a hand-in probe and a land-ahead run never get it. So a red
  found at speed is repeated at normal speed before a lane is blamed, and the full run is the truth for greens.
- **A test that only passes when sped up is pinned.** Red in the full run after batch runs at speed passed it: one
  `speed_miss` event, and its class is handed to the game as `STUDIO_GAME_SPEED_1X` from then on.

What a game has to do: run its clock at `STUDIO_GAME_SPEED`, print the honoured line, run the classes named in
`STUDIO_GAME_SPEED_1X` at normal speed, and write its tests' waits against game time or through a helper. The Unity
template has one: `StudioDevSpeed.Seconds(60)` is 60 seconds scaled the same way.

Read more: docs/NATIVE-ENGINE.md, "Dev speed".

## The queue core

With `STUDIO_GUILTY_LANE` on, the shadow compares again. What it compares is the step the planner chooses; the
train turning a chosen by-name step into a complete run afterwards is outside the comparison
(docs/WORK-ORGANIZATION.md).

## The one change with the switch off

A land command no longer inherits `STUDIO_GAME_SPEED`, `STUDIO_GAME_SPEED_SLIP` or `STUDIO_GAME_SPEED_1X` from the
shell that started the train. Before, a value set there reached the game.

## Limits, said plainly

- The helper is compiled and run at speed 1 by the online engine job. No job runs a speed above 1.
- The storm window is not scaled: a shorter window would stop fewer lost runs.
- Estimates that cannot know whether the next run will be at speed keep the longer, normal figure.
- A speed miss after a focused Play Mode run is read from the run's filter and has no test of its own.
