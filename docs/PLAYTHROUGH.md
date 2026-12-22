# The playthrough lane (`docs/PLAYTHROUGH.md`)

A playtester agent plays the real game build from a new game, the way a person would, and finds what no test finds:
missing pictures in menus, a button that does nothing, a building that never works, things inside walls, popups that
hold the game. The harness, not the agent, records every action, stamps it, hashes it, checks it and turns findings
into work. One command family: `npm run playthrough`.

## Setting it up: `studio/playthrough.json`

| Key | What it is |
| --- | --- |
| `launch` | The command that starts the game with its bridge. `{box}`, `{seed}`, `{start}` and `{save}` are filled in. It runs through the heavy lock (`npm run heavy -- start --kind <kind>`), so a playtest waits for a free slot like any heavy job. |
| `box` | The mailbox folder (each run gets its own folder under it). |
| `project` | The game's play copy. Never the engine train's gate folder: `start` refuses it. |
| `startModes`, `seed` | How a run may start (the first is the default) and the default seed. |
| `milestones` | `[{ "name": "firstBuilding", "budget": { "ticks": 3000 } }]`: each must be reached inside its budget (`ticks` or game `seconds`). |
| `world` | `floor`, `min`, `max` and `blocked` boxes (`[{ "name", "min", "max" }]`) for the physics checks. |
| `speedCap`, `stuckTicks`, `fpsFloor`, `overlapShare`, `minPixelChange`, `pausedMaxSteps` | The checks' limits. |
| `saveEvery` | Keep a save every N steps (when the bridge has `save`). |
| `effects` | Game rules: `[{ "after": { "press": "build*" }, "expect": { "counter": "buildings", "change": "up" } }]`. |
| `autoDismiss` | `[{ "when": "Welcome*", "press": "ok" }]`: popups the runner answers on red and soak runs only. |
| `sev` | A different severity for a check, by its name (`{ "no-change": "P1" }`). |
| `judge` | `{ "models": [], "tool": "vertex", "frames": 8 }`. Off until `models` names one. |

## The wire

One JSON file per request: the harness writes `<box>/in/<id>.tmp`, renames it to `<id>.json`, and waits for
`<box>/out/<id>.json` = `{ "ok": true|false, "error"?: "...", ... }`.

- The commands are listed once, in `harness/playthrough-wire.json` (which are red only, which the Unity template answers).
  The harness, the stand-in bridge and the Unity template's text check (`scripts/unity-bridge-check.mjs`) all read it.
- Coordinates are screen pixels from the top-left corner, as in a shot: `click { x, y }`, `ui`'s `at` (the centre) and `rect`
  `[x, y, w, h]`, an entity's `screenRect`, the UI checks' screen-edge test and the numbered boxes on a shot (`mark`).
- `ping` -> `{ proto: 1, game, build, mode, tick, clock, speed, paused, caps }`, plus `{ save, saveLoaded, saveError? }` when the
  game was started from a save (`{save}` in the launch command; the harness stops a session whose ping does not say
  `saveLoaded: true`). The harness never sends a command that is not in `caps`, and says so.
- `ui` -> `{ screen: { w, h }, buttons: [{ name, text, at, rect, enabled, image: "ok"|"missing"|null }], labels, panels }`.
- `shot { file, ui }`, `burst { dir, frames, everyTicks, ui, stallSeconds? }` (frames at sim-tick steps, never wall-clock
  time; it answers `files` and `ticks`, each frame's real tick: the record keeps them as `burstTicks` and `watch --burst`
  prints them on the sheet),
  `press { name | text }`, `click { x, y }`, `key`, `drag`, `scroll`, `wait { ticks | seconds, stallSeconds? }`, `dump { file }`,
  `save { slot }` (answers `{ file }`), `load { slot }`, `speed { x }`, `resize { w, h }`, `quit`, and the harness's own
  `perf { op: start | read | stop }` (the speed probe, below).
  Red runs only: `state`, `act { action }`, `eval { js }`.
  The world (docs/WORLD.md): `preset { mood?, camera? }` (the harness adds the presets' data as `moodData` and
  `cameraData`; the game answers `applied` and `skipped`), and `nav { file }` (the walk map), which only the harness
  sends: at a run's start, when `caps` has it and `studio/world.json` exists, it runs the walk check and files what
  fails as findings.
- The dump: `{ tick, clock, seed, fps, counters, money, milestones, pausedBy, overlaps, entities: [{ id, kind, state,
  pos, vel, bounds, screenRect, moved, stuckFor }] }`. Every field but `tick` is optional; a check whose field is
  missing is skipped and listed as skipped.
  A NaN or infinite number arrives as `null`: a `null` coordinate counts as not finite. The state digest (replay, parity)
  leaves out what differs between two faithful runs: `fps`, `clock` and each entity's `screenRect` and `moved`.
  `bounds.finite: false` counts as not finite; `moved` (distance over the last ticks), when given, decides "stuck";
  `fps: 0` means no frame was timed and is not checked.

## Playing

```
npm run playthrough -- start --persona blue --start new --by <you>      (prints the run id)
npm run playthrough -- do <id> ui
npm run playthrough -- do <id> press --name build --expect "a hut appears"
npm run playthrough -- do <id> wait --ticks 60
npm run playthrough -- note <id> "the hut shows no roof"
npm run playthrough -- finding <id> --kind visual --sev P2 --title "the hut has no roof" --step 3
npm run playthrough -- end <id>
```

After every `do` the harness itself takes a shot, a `ui` and a dump, so the record is complete whatever the player
remembers. Kinds: visual, physics, ui, blocker, missing, confusion, exploit, fun. A fun finding always says a person
must look.

- **Blue** plays from the screen only, from a new game, with no rules knowledge, and logs what it expected. A blue run
  refuses `state`, `act` and `eval`, and any speed over 3. Its player may not read the game state: reads of
  `.studio/playthroughs/*/state/` (and a bundle's state files and saves) are refused by the path guard
  (`.claude/hooks/guard-paths.mjs`) for a session whose newest run is blue. This is a path deny, as the holdout's is
  (docs/HOLDOUT.md): a one-liner in another language could still read the folder.
- **Red** has rules access and tries to break the game. A finding found through `act` or `eval` is filed for
  investigation, not as a bug, until `--ui-repro <step>` names a UI step of the run that reaches the same state.

## The record: `.studio/playthroughs/<id>/`

- `manifest.json`: id, persona, by, build (from the ping), seed, start mode, started, ended, hash, kept saves.
- `steps.jsonl`: one line per step: n, wall time, tick, clock, command, expect, the answer's digest, the shot and its
  sha256, the ui digest, the state digest, and `hash` = sha256(previous hash + this step's canonical JSON). The run's
  hash is the last step's. `show <id>` says where the chain breaks if a byte changed.
- `shots/`, `state/` (dumps, the checks' track, kept saves), `notes.jsonl`.
- `findings/<fid>/`: `finding.json` (kind, severity, title, step, tick, clock, wall time; `by: "harness"` for the
  harness's own) and, at `end`, the bundle: `bundle.json` (persona, severity, seed, build, the inputs up to the step,
  the control result), `state-before.json`, `state-after.json` with the difference, the shots of the two steps
  before and after, `filmstrip-2x2.png`, `som-debug.png` for a physics finding (numbered boxes from the entities'
  `screenRect` on a copy of the shot), `repro-save` (the newest save before the step), `clip.mp4` when made.

## The checks (no model; after every step)

- Pictures: black, white or blank frame, the missing-texture magenta (the asset review's own measures), no pixel
  change after an input (the visual proof's frame difference).
- UI: two controls overlapping by more than `overlapShare` of the smaller, a control cut by the screen edge, a menu
  entry with `image: "missing"`, a button named in `--expect` ("press build") that is absent. `sweep <id>` repeats
  them at 16:9, 21:9 and 16:10 (needs `resize`).
- Physics: a position that is not finite, under the floor, outside the world, inside a `blocked` box, over the speed
  cap, stuck while its state says moving, pairs in `overlaps`.
- Flow: the clock did not move over a `wait`, a popup (`pausedBy`) held for more than `pausedMaxSteps`, fps under the
  floor, a milestone not reached inside its budget (a blocker naming it). For a blue run from a new game, `end`
  reports the time to each milestone.
- State: a paid action with no effect (money fell and no other counter, entity count or milestone changed), and each
  `effects` rule that an action missed.
- Fun proxies (dead time, starvation, one action always best): not measured. `qa/fun-probes.mjs` reads a live browser
  page, not a state dump; a person judges fun.

## Proving and replaying

- `replay <id> [--to n]`: the same build, seed and inputs in a new session; names the first step whose digest
  (state, else ui) differs, with fresh shots.
- `control <id> --finding f --drop <step[,step]>`: from the finding's repro save, the inputs with and without the
  named steps. `proven: true` when the signal is there with them and gone without them.
- `parity <id> [--ticks 100]`: save, run, load, run again; a difference is a blocker finding listing the fields.
- `watch <id> [--finding f] [--burst]`: the steps around a stamp as one 2x2 sheet; with `--burst`, the frames of the
  nearest `do <id> burst --frames 4 --everyTicks 5` (a recorded step: frames at tick steps, so any speed gives the same). `mark <id> --finding f`: `som-debug.png`.
- `judge <id>`: a clip of the step shots (ffmpeg when installed, kept for people) and up to `judge.frames` shots sent
  through the harness's own model route (`harness/review-ask.mjs`); the agent never holds a key. Models rotate by
  run; each remark's time is mapped to its step and dump (`judge.json`). The route carries pictures, not video.

## Findings become work

At `end` the harness saves (when the bridge has `save`) and quits, writes each bundle, then matches each finding
against the open tasks (the same kind and a close title; a harness check's finding matches only a task filed for the
same check and object). A new one is filed through the board's own add: `fix` as a bug task for a builder,
`investigate` as a task for a red playtester to reproduce with a control run. Events: `playthrough.started`,
`playthrough.finding` (a P0 goes to the Producer), `playthrough.done` (the run's hash and counts).

`scorecard`: for each milestone, from the newest run that reached it or ran past its budget: PLAYABLE (reached, no P0
or P1 on the way), ROUGH (reached with a P1), BROKEN (not reached, or a P0).

## The daily AI playtest (Unity)

`npm run engine -- ai-playtest [--engine <x>] [--promote] [--duration-min 20] [--seed 1]` plays the promoted build for a
set time and writes a dated report; findings become tasks as above. The nightly tick runs it when both
`engines.<x>.playtest.nightly` and `engines.<x>.playtest.aiPlaytest.enabled` are `true`; by default it does not. The other keys
under `aiPlaytest`: `durationMin` (20), `seed` (1), `persona` (`red` or `blue`; `red`), `start` (the first start mode of
`studio/playthrough.json`), `script` (a JSON list of `{ "cmd" }` and `{ "waitSec" }` steps; unset, the run only looks),
`uploadDir` (a folder the report and shots are copied to) and `launch` (must hold `{exe}`, `{box}` and `{log}`).

## The speed probe: `npm run playthrough -- perf`

The harness can judge a web build's speed (`studio/rules/renderer-budget.md`: draw calls, triangles, frame time).
This is the same budget for the real game: frame time and memory over a ten-minute run, alone on a quiet machine. It
has the shape of every craft pipeline here: the maker is the game (it samples every frame), the normaliser turns its
windows into one record (a number the game does not give is `null`, never 0), the gate is code with no model, the
second look is a person reading the chart at the worst window, and the record keeps it all.

```
npm run playthrough -- perf [--minutes 10] [--scenario idle | script <file> | replay <playthrough id>] [--speed 1]
                            [--start <mode>] [--wait | --force]
npm run playthrough -- perf list | perf show <id> | perf compare <a> <b>
```

- **Scenarios.** `idle` waits at the first playable screen. `script <file>` sends a JSON list of bridge commands with
  waits: `[{ "cmd": "press", "name": "build" }, { "waitSec": 30 }, ...]`. `replay <id>` sends a recorded playthrough's
  inputs again (its seed, start and save), one per window.
- **Alone.** The run refuses while heavy work, a merge train waiting for a slot or a quiet hold holds the machine, and
  names who. `--wait` waits for it (`waitMin`, 60); `--force` runs beside it and the record says `quiet: false`. The game
  starts through the heavy lock as the engine's land run does (the engine's `heavyKind`), and while it runs a quiet
  hold keeps new heavy work back.
- **Quiet** means: not forced, at 1x, no other heavy work started meanwhile, and other processes took no more than a
  quarter of the CPU (the machine's load, sampled each window, less the game's own share when the game gives it). Only
  a quiet run that passed is ever compared against.
- **Speed** is 1x. A sped-up game is not a frame-rate measure: `--speed` over 1 is refused without `--force`, and a
  forced one is marked and its frame times are not judged.
- **No display.** A batch run draws no picture (`rendered: false`): its frame times say nothing about one, so the
  verdict says so and the frame-time budgets are "not judged". Memory and hangs are still judged.

The wire: `perf { op: "start", windowSec }`, then `{ op: "read", since }` each window and `{ op: "stop", since }`. Each
answer has `rendered`, the closed `windows` from index `since` and the run's `total`. A window, every number as the game
measured it:

| Number | What it is |
| --- | --- |
| `frames`, `fps` | How many frames the window drew, and per second. |
| `frameMs` `mean`, `p50`, `p95`, `p99`, `max` | Frame time in ms: the average, the middle frame, the slowest 5% and 1% start here, the slowest. |
| `hitches` `over50`, `over100`, `list` | Frames over 50 ms and over 100 ms; `list` gives each one's time since the start (`s`) and length (`ms`). |
| `memory.managedMb` | The script heap the garbage collector looks after. |
| `memory.totalMb` | All the memory the engine holds. The leak fit uses it (`managedMb` when it is not given). |
| `memory.gpuMb` | Graphics memory, where the build gives it (not in a release player). |
| `gcAllocKbPerFrame` | Garbage made per frame, where the build gives it. |
| `draw` `calls`, `batches`, `triangles` | The most in one frame of the window; `null` when nothing is drawn. |
| `cpuShare` | The game's own share of the whole machine's CPU, so its load is not counted as someone else's. |

**The budget** is `perf` in `studio/playthrough.json`. Defaults when a key is absent:

| Key | Default | |
| --- | --- | --- |
| `frameMsP95`, `frameMsP99` | 33.3, 50 ms | Frame time. |
| `hitchesPerMin` | 6 | Frames over 50 ms per minute. |
| `totalMb` | 4096 | Peak memory. |
| `growthMbPer10Min` | 200 | Memory growth that is a leak. |
| `startupSec` | 60 | Launch to the first answer. |
| `regressPct` | 15 | Worse than the last quiet pass by more than this is a regression. |
| `drawCalls`, `triangles` | none | Judged only when set (the renderer budget's words). |

With no budget of its own only two things fail: a **leak** (memory that grows in a straight line through the whole
run: over `growthMbPer10Min`, with a line fit that explains it, r² 0.9 or more; memory that rises and is collected is
not one) and a run that **hung or crashed** (no answer, or a window with no frame). Every other number over its
default is a warning. A key the studio sets fails. The run settings live there too: `windowSec` (10), `minutes` (10),
`waitMin` (60), `readWaitSec` (the playthrough's `answerWaitSec`), `engine` (`unity`) or `kind` (the heavy kind).

**Against itself.** Each run is compared with the newest quiet passing run of the same scenario and start on the same
machine (a hash of host, OS, CPU and memory). A number worse by more than `regressPct` is a regression finding that
names both builds and, when both build ids are commits this checkout knows, the commits between them. Another
machine's run is never compared; `perf compare <a> <b>` shows any two side by side.

**The record** is `.studio/perf/<id>/`: `manifest.json` (the verdict, each check, the worst window), `windows.jsonl`
and `chart.png` (orange: frame ms p95 per window; blue: memory; grey dashes: the p95 budget; a red line at each hitch
over 100 ms, an amber one over 50 ms; a white bracket over the worst window). A failure or a regression becomes a
finding (`findings/<fid>/`, with the chart) and a board task through the same path as a playthrough finding, stamped
with the worst window's time and, for a replay, the step to replay to. Exit: 0 pass or warning, 1 a failure or not
run, 2 a usage error or a refused speed. Event: `playthrough.perf`.

