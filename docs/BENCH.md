# The train bench (`npm run bench:train`)

Every test can pass while the train as a whole gets slower. The bench measures the whole train: it drives the real
engine train of a harness checkout through a made-up busy day and says how many tasks landed and how long lanes waited.

```bash
npm run bench:train                                    # this checkout, qa/bench/busy-day.json
npm run bench:train -- --against ../harness-2.99       # the older release first, this one second, and the difference
npm run bench:train -- --profile qa/bench/quick.json   # a short run (about 2 minutes): does the bench still work?
```

Options: `--profile <file>`, `--harness <checkout>` (the one to measure, default this one), `--against <checkout>` (the
baseline), `--scale <real ms per simulated minute>`, `--hours <simulated hours of arrivals>`, `--seed <n>`, `--json`.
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

## What it does not model

- No real engine and no real agents. A lane's change is one new file, so lanes never conflict.
- The builder's own checks (the done-time check, the compile at the queue door) pass at once: they are the builder's time.
- Time is scaled. The train reads its time settings in real minutes, so the bench scales every setting whose name ends in
  `Min` or `Hours`. Some times are fixed in the code and cannot be scaled (below).
- The harness's own work (git, files, Node starting) runs in real time. At 3000 ms per simulated minute, 3 real seconds
  look like 1 simulated minute. The report shows it as "harness overhead s per train".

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
- `red`: the share of lanes red in `land`, `compile` or (rules lanes only) `rules`.
- `config`: `engines.<x>` settings in simulated minutes. The bench adds the land, rules and compile commands.
- `versions`: `{ "<version prefix>": { settings } }`, merged over `config` for a harness whose version starts with the
  prefix: the settings a studio ran with that release.
