# Keeping trains fast as the game grows

A game that grows adds tests, art and lanes every week. A harness tuned for the game of a month ago gets slow without
anyone changing a setting. This page says how to keep it fast: what to measure, what to turn, in what order, and who
does it. It is written from one studio's first weeks on a real engine build, with its numbers.

## The short version

1. **Measure where the minutes go before you turn anything.** A train is a rules check, a compile, a land run and
   the wait before the next train. Fix the biggest one.
2. **Remove idle time first.** It costs nothing.
3. **Run as wide as the machine allows, and let memory decide, not the processor count.**
4. **After you go wide, the longest single part sets the time.** Find it, split it, start it first.
5. **Never pay for the same thing twice:** a test in two parts, a rules check after a restart, a full run when three
   tests would do.
6. **Re-tune when the numbers move, not on a feeling.** The harness says when.

## What one studio measured

The machine: 28 threads, 32 GB of memory, one Windows PC running the engine, the trains and the crew.

| What | Before | After | What changed |
|---|---|---|---|
| Wait between trains | 9 to 22 minutes | 0 | Trains start by themselves when the last one lands |
| Rules check, most parts | 46 minutes | 15 minutes | Parts at once raised from 6 to 24 (memory allowed about 11) |
| Rules check, whole | 47 minutes | 47 minutes | Unchanged at first: two long parts (29 and 24 minutes) set the time |
| Rules check, whole | 47 minutes | 25 minutes | The two long parts split into parts of 6 to 8 minutes |
| Play Mode stage of a land run | about 90 minutes | 56 minutes | Four slow test classes moved to the nightly run |
| A whole train | 2 to 2.5 hours | about 1.5 hours | All of the above |

Three things in that table are general:

- At 6 parts the processor never passed 40%. **The machine was mostly idle while everyone waited.**
- At 24 parts, memory let about 11 run at once, and each ran 1.2 to 1.4 times slower than alone. **Memory was the
  ceiling.** The engine's Play Mode run (over 10 GB), the builders' work and the test parts shared 32 GB.
- 45 of 47 parts were done in 15 minutes and the check still took 47. **Going wide moved the problem to the longest
  part.**

## The rules, in the order to apply them

### 1. Find the biggest block of time
`npm run status` and the train's own log give the minutes per stage. Write down four numbers for the last five
trains: rules check, compile, land run, wait before the next train. Work on the biggest. Do it again after each
change: the biggest block changes.

### 2. No idle time
Trains start by themselves (`npm run mode -- autostart on --by <name>`). A person or an overseer starting each train by hand
adds the time it takes to notice.

### 3. Width from the machine
The rules check runs its parts side by side. How many at once should come from the machine: threads less two, or
what free memory allows, whichever is smaller. From 3.7.0 the harness works this out when `rules.focus.splitMax` is
not set in the game's config; a number there still wins. Do not copy a number from another machine.

### 4. The longest part is the floor
Once parts run wide, the check cannot be faster than its longest part. The harness names any part that takes more
than a third of the whole check (`engine.rules.long_pole`, and `npm run engine -- rules --plan`), proposes a split
of about equal cost, and starts the longest parts first so they begin at time zero. The split itself is a change to
the game's config, which is the owner's file: the harness proposes, the owner signs.

Two traps found while splitting:

- **The catch-all part.** A part that runs "everything not named elsewhere" must really leave out what the other
  parts run. At this studio it did not, and 27 groups of tests ran twice in every full check (one of them alone
  cost almost 8 minutes).
- **One very long test class.** A filter cannot split a class. A class of 8 minutes is 8 minutes until the game's
  tests are split in code. Ask for that as a task.

### 5. Memory is the budget
Count what each thing holds: the engine's Play Mode run, each test part, each builder session, any side job. When
their sum passes what the machine has, something is killed or everything slows down. The harness holds builders
back while a land run needs the memory and says so (`supervisor.builders_held`). If builders are held for most of
every train, the cheapest speed-up is more memory, not more tuning: at this studio 32 GB to 64 GB.
Light work copies (3.7.0) cut disk, not memory. Disk sets how many copies can exist; memory sets how many can run.

### 6. Do not pay twice
- A restarted train keeps the rules-check greens its unchanged lanes already earned (3.7.0).
- A retry of three failed tests runs three tests when the engine can run them by name. When it cannot, the harness
  says the retry is a full run and how long it takes, before it starts (3.7.0).
- When the same test is red train after train and the target alone is green, hold every lane common to the red
  batches at once and land the rest. One guess per train cost this studio 95 minutes a guess and a night with
  nothing landed. From 3.7.0 the harness works out the common lanes and proposes the hold.
- Early red ends a land run at the first failed test, not after the whole Play Mode run. It needs
  `engines.<x>.play.watch` in the game's config; without it the switch is on and does nothing, and the harness now
  says so.

### 7. The Play Mode stage
It is usually the longest stage and the hardest to split. In order: move slow classes that rarely fail to the
nightly run; let the harness select by changed folders once a full run is on record; raise the game speed for batch
runs one step at a time (2x, 4x, 8x) while trains stay green. A new speed starts at the next land run, not the one
going on.

## When to re-tune

Re-tune when one of these moves, and not before:

- a part passes a third of the check's time (the harness names it);
- the rules check or the land run is 25% slower than it was a month ago;
- builders are held for memory more than a quarter of the day;
- the machine changes (memory, processor, disk), or the engine version does.

## Who does what

- **The harness** measures, names the slow thing and proposes a number or a split. It does not edit the game's
  config.
- **The overseer** sizes the settings for this machine and watches the numbers. This is machine work, not game work.
- **The owner** signs changes to the protected config, and decides when buying memory is cheaper than tuning.

## Machine ceilings, disk floors and system lanes

**Ceilings.** The harness derives them from the machine scan, and `studio/game.json` `hardware.<key>` replaces a figure:
`maxConcurrentSubagents` (builders at once, 1 to 32), `maxParallelUnityGates` (1 or 2), `maxDotnetWorkers` (1 to 64) and
`recommendedQualityPreset`. The derived number of builders binds only when the studio configures an engine; without one,
live RAM and disk limit them, and a figure you set always binds. Two engine gates are derived from about 24 GB of RAM and 4 physical cores.

**Disk floors** (GB; `0` turns one off). `disk.hardFloorGb` (10): under it no session and no heavy job starts.
`disk.minFreeGb` (else `STUDIO_DISK_MIN_FREE_GB`, else the larger of 20 GB and 5% of the disk): under it no engine
worktree, lane copy or second gate starts.

**System lanes** (`studio/system-lanes.json`) say which assemblies, asset folders and test buckets each system owns. The
kickoff interview adds a lane for each planned system, and a session start adds what is new; neither removes what a
person wrote. A test class that no lane would run is reported by the Unity lane check. The plan, which reads only:

```
node harness/pipelines/lane-hardware/lifecycle.mjs [--engine <x>] [--changed a,b] [--json]
```

Test shards use the time each class takes (`.studio/test-timings.json`) and `studio/game.json` `tests`:
`targetShardMaxMin` (10), `splitThresholdRatio` (0.85), `playModeIncluded` (true), `defaultEditModeSec` (30) and
`defaultPlayModeSec` (120) for a class with no recorded time, and `unityBootOverheadSec` (120).

## What the harness does not do yet

- One memory budget across trains, builders and side jobs. Today each has its own rule.
- Per-test times when parts run side by side (the test-time file is shared by the parts; it must be one per part).
- Splitting a long class by itself, and finding a catch-all part that runs tests twice.
