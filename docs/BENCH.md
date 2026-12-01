# The train bench (`npm run bench:train`)

Every test can pass while the train as a whole gets slower. The bench measures the whole train: it drives the real
engine train of a harness checkout through a made-up busy day and says how many tasks landed and how long lanes waited.

```bash
npm run bench:train                                    # this checkout, qa/bench/busy-day.json
npm run bench:train -- --against ../harness-2.99       # the older release first, this one second, and the difference
npm run bench:train -- --profile qa/bench/quick.json   # a short run (about 2 minutes): does the bench still work?
npm run bench:train -- --profile qa/bench/hard-day.json --compare ../harness-3.1,.   # two checkouts, side by side
```

Options: `--profile <file>`, `--harness <checkout>` (the one to measure, default this one), `--against <checkout>` (the
baseline), `--scale <real ms per simulated minute>`, `--hours <simulated hours of arrivals>`, `--seed <n>`, `--logs <dir>`
(keep each train's log there; the temp studio is removed), `--json`, `--compare <a>,<b>` (two checkouts one after the other,
`a` first), `--out <dir>` (default `.studio/bench-train`) and `--resume`. Each checkout's result is written to `--out` as it
finishes; after a stop (a 2-hour wall-clock limit, say) `--resume` with the same profile, scale, hours and seed keeps the
finished sides and runs the rest. A side that was cut off starts again from its beginning.
A checkout needs its `node_modules` (`npm ci` there). Each run builds its studio in a temp folder and removes it.

## What it does

1. Copies the checkout into a temp studio, makes an engine repo with the profile's folders, and writes `studio/game.json`
   from the profile's engine config.
2. Runs one warm-up train on the empty queue, so the full rules run gives every shard a time and a green, as in a studio
   that has been running. The warm-up is not counted.
3. Starts a clock of simulated minutes. Lanes arrive at seeded times (the same seed gives the same lanes). Each lane is a
   commit on its own branch, then `task add`, `task start` and `task done --train`.
4. Starts `task train --engine <x> --foreground` when lanes are queued and no train runs, as the Line Producer does with
   its default settings. A train that took no lane is not started again until a new lane comes.
5. Stops new trains after `--hours`, lets the running one finish, and prints the report.

The land run, the compile check and the rules tests are stand-ins: small scripts that sleep for the profile's minutes and
then pass, or fail a named test for a lane the profile made red. The train's own code decides everything else: batches,
boarding, the compile search, which rules shards run or are kept, the check ahead, land parts, bisects and hand-backs.
The stand-in land run speaks a real land script's contract: `STUDIO_LAND_ONLY=compile`, `STUDIO_LAND_PROBE=1` (lands
nothing, prints `[land-probe] honoured`), `STUDIO_LAND_RETRY_TESTS` (only those tests: a run by name, a quarter of the land
time unless `minutes.byName` says) and `STUDIO_QUARANTINE` (those tests are left out; prints `[quarantine] honoured`).
Before 3.20's bench the stand-in ignored the names and never printed the probe line, so by-name steps did not happen: a
run made then does not compare with a later one. The stand-in land run commits its merge only when it is green, as a real land script must
(`docs/ENGINE-TRACKS.md`). Until 3.10's last day it committed first and reset on red, so a lane that arrived during a
land run was cut from a target that held the whole unlanded batch, red lanes included, and failed later with another
lane's test. Every run made before that fix counted such lanes as red: their numbers are not comparable with later ones.

## What it does not model

- No real engine and no real agents. A lane's change is one new file, so lanes never conflict.
- The builder's own checks (the done-time check, the compile at the queue door) pass at once: they are the builder's time.
- Time is scaled. The train reads its time settings in real minutes, so the bench scales every setting whose name ends in
  `Min` or `Hours`. Some times are fixed in the code and cannot be scaled (below).
- The harness's own work (git, files, Node starting) runs in real time. At 3000 ms per simulated minute, 3 real seconds
  look like 1 simulated minute. The report shows it as "harness overhead s per train".

## Where the minutes went

The report gives, in total and for each train, simulated minutes by step: rules check (first run), rules narrowing, rules
re-check after a drop, compile, land runs (full), land runs (by name), and the harness's own time, plus how many land,
compile and rules runs were made. It is read from the stand-ins' own run log (`runs.jsonl`: kind, whether by name, the
lane numbers in the tree), so it works on an old checkout too. A rules run is the first check when it holds the train's
biggest lane set, the re-check when it holds that set without lanes the train handed back, narrowing otherwise. Where runs
overlap (shards at once, a check ahead beside a land run) a minute goes to the first step of this list: land full, land
by name, compile, rules first, rules re-check, rules narrowing. The steps and the harness's time add up to the train's time.
The rows "target checks" and "timeout retries" count the train's own events of those names (a checkout without them shows 0).

## Hard days: what the real studio met

`qa/bench/hard-day.json` extends `busy-day` with three scenarios; all are off in `busy-day`:

- `targetRedAt` (hour), `targetFixedAt` (hour, default never): from then on the test `Target.broken` is red on the target
  itself: every full land run fails it, and so does a run by name that asks for it, also on the target alone.
- `timeoutFlake: { test, rate }`: the test fails by a time limit (`Test exceeded Timeout value of 5000ms`) in that share
  of the full land runs and of the rules runs of the `Rest.` shard, and passes when run by name.
- `clashPairs: n`: n pairs of neighbouring lanes that compile alone and not together. The done-time check and a lane's own
  compile pass at once; the queue door's compile of the queue with the lane, a train's compile and a land run fail on a tree
  that holds both lanes and name the later lane's file. A lane the door refuses is counted ("refused at the queue door").
  A lane cut after its partner landed is written against it and does not clash.

`rules.byName` is set in `hard-day`, so rules narrowing can run by test name. `tiny.json` and `tiny-target-red.json`,
`tiny-flake.json`, `tiny-clash.json` are the same scenarios on a ten-lane day of a few real minutes.

## Reading the report

- **landed per day**: landed tasks over the whole simulated run (arrivals and the last train). The headline number.
- **wait queued to landed**: from a lane's `queued` event to its `landed` event. The median is the usual wait.
- **min per green / red train**: a red train handed a lane back.
- **rules shards run / kept**: shard runs the stand-ins did, and shards the train's log says it kept.
- **still queued**: lanes left when the last train ended. A long train at the end leaves many.
- Small differences (a few minutes, one lane) are noise. Run two seeds before believing a close result.

The numbers come from the studio's event log (`task.train.<x>.start|done|landed|dropped|queued`) and the train's log.

## The smallest scale to trust

`busy-day` runs at 3000 ms per simulated minute: about 75 real minutes for a day. Below that, two fixed times bend it:

- `landParts` splits a batch only when re-checking part 1 costs at most 3 real minutes (`PART_RECHECK_MIN` in
  `harness/unity-train.mjs`). A 65-minute smoke shard is about 3.2 real minutes at 3000, 1.1 at 1000: below 2800 ms the
  bench splits batches a real studio lands whole.
- The rules plan's estimates are rounded to 0.1 real minute: at 1000 ms that is 6 simulated minutes, as big as
  `boardMaxMin` itself.

`--scale 1000` (about 26 minutes) is fine for a quick look; do not use it to judge land parts or boarding.

## Adding a profile

A profile is a JSON file in `qa/bench/` (neutral names only). `"extends": "busy-day.json"` takes another profile and
changes some keys. The keys:

- `hours`, `scaleMs`, `engine`: the run's length, its clock and the engine's name.
- `folders`: the engine repo's folders. `classes`: `{ name, share, paths }`, the kinds of lanes and where they write.
- `arrivalMin`: `[lo, hi]` simulated minutes between two lanes.
- `minutes`: `shards` (a rules filter to `[lo, hi]` minutes), `compile` and `land`.
- `targetRedAt`, `targetFixedAt`, `timeoutFlake`, `clashPairs`: the scenarios above.
- `red`: the share of lanes red in `land`, `compile` or (rules lanes only) `rules`.
- `config`: `engines.<x>` settings in simulated minutes. The bench adds the land, rules and compile commands.
- `versions`: `{ "<version prefix>": { settings } }`, merged over `config` for a harness whose version starts with the
  prefix: the settings a studio ran with that release.

## What the bench found in 3.0 (3.10)

The first runs used a profile with the default `fullEveryHours` (24), so most checks were focus checks. Three things
showed: a view-only lane ran the smoke shard with `rules.shards.ignore` true, the check ahead lent "0 shard green(s)",
and a land part or a dropped lane ran the smoke shard again, once on the very tree it had passed on. All three had one
cause: a focus check did not use the shard greens (`docs/ENGINE-TRACKS.md`, what moves a shard's key). That is fixed.
The studio on record sets `fullEveryHours: 0`, so every one of its checks is full and runs as shards, and those reuse
greens already: on its shape 3.0 and 3.10 give the same numbers. `busy-day` now has that shape (split 3 at once,
`fullEveryHours` 0, `maxLanes`, `compileFirst`, `rules.ignore`, `looseRestOnly`). With `fullEveryHours` 0 the warm-up
train has nothing to do (no full run is owed), so the first counted train runs every shard. Land parts split at
`--scale 1000` where a real studio would not (above): judge them at 3000 or from the log's `rules-plan` estimate.
