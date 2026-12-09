# Release 3.4.1: hardware-aware trains and early red

Five parts, each behind its own switch. These switches shipped off. **Since 3.5.0 they are on by default; `=off` is
the escape hatch until it is removed.** With a switch off the harness behaves exactly
as 3.4.0 does. Each part was built test first, and each has at least one adversarial check that it cannot let a lane
land past a failing gate. Nothing in it has run at a studio, on Windows beyond the online jobs, or on a real engine.

## Why

One studio's log, 25 November to 8 December (228 land runs, 142 hours):

- A train took 118 minutes at the median and about two land runs. A green land run took 74 minutes.
- 51% of land-run hours went to runs that ended red in Play Mode.
- In a red Play Mode run the first failing test finished at minute 9 of 73. 81% of the test minutes came after it.
- A Play Mode map with 88 entries still let Play Mode run in full in 78% of land runs.
- Headroom for a second engine run at once was there 35% of the time on that 32 GB machine.

## The switches

| Switch | With it on | Read more |
| --- | --- | --- |
| `STUDIO_EARLY_RED` | The first failed Play Mode test is told at once and ends the run, once per train. Nothing lands on a stopped run | docs/NATIVE-ENGINE.md, "Early red" |
| `STUDIO_GUILTY_LANE` | A lane leaves a red batch only when a run showed it guilty; the rest land on a complete green run | docs/ENGINE-RED.md |
| `STUDIO_RIG_LIVE` | Live memory at admission, needs from recorded peaks, a running Play Mode stage kept whole, land runs at once from what fits | docs/ENGINE-TRACKS.md, "The engine slot" |
| `STUDIO_PLAY_MAP_FILL` | Map proposals with a filter and its evidence, a logged miss, no focusing while the full run is overdue | docs/NATIVE-ENGINE.md, play.focus |
| `STUDIO_FULL_RED_LANES` | A red full run names the lanes landed since the last green one; its tests are never "already red" | docs/NATIVE-ENGINE.md, the owed full run |

## The stop policy, and where its number comes from

Stopping at the first failure saves 81% of a red run's minutes when one lane is behind the red, and almost nothing
when every failing class is a different lane and each round starts over. Waiting some minutes after the first failure
does not help: of 34 later failing classes only 6 came within 15 minutes. So the run is stopped at the first failure
once per train, and a second red complete run of the same train runs to its end. On the recorded runs that saves
between 14% and 81% of red-run minutes. The other failures are found by the complete run that must follow.

## What a game has to do

- **For early red:** write one line per finished test while the run goes on. An engine's own log does not name a test
  when it fails, and its result file comes at the end. The Unity template has a reference listener
  (`engine/_unity/Assets/Tests/PlayMode/StudioTestLines.cs`); set `play.watch` to the file it writes.
- **For the map:** accept or refuse the proposals. A folder that every test assembly references cannot be narrowed
  until it is split.
- **For slow tests:** the game decides which tests the normal trains leave out. The full run must include them.

## A suggested order for switching on

One at a time, never on the day another train-touching switch goes on: `STUDIO_FULL_RED_LANES`, `STUDIO_EARLY_RED`,
`STUDIO_GUILTY_LANE`, `STUDIO_PLAY_MAP_FILL`, `STUDIO_RIG_LIVE`.

## Limits, said plainly

- The listener was written from the engine's documentation. Only the online engine job compiles it.
- The live memory probe on Windows has never been run; only its script, its parsing and its time-out are tested.
- While a land run is going the harness cannot see its stage: a land run of a Play Mode kind counts as "in Play Mode"
  from its start, which only makes other jobs wait more.
- Compile hand-backs and a capped search still send lanes back on suspicion; the train's `done` event counts them.
- The "queued last" rule for a combination can send back the lane that brought the test and not the lane that broke
  it. The complete run that follows still has to be green before anything lands.
- Evidence from past reds cannot pin a red on one lane of a batch, so it may add test classes to a proposal, never
  remove one. A proposal sees compile-time links only.
- The log this was built from does not show that low memory slows Play Mode. `engine.land` now records the headroom
  so that ten trains can settle it.
