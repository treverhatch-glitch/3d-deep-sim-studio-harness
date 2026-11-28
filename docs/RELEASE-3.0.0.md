# 3.0.0: trains that leave full (`docs/RELEASE-3.0.0.md`)

The overseer's ten requests of 2026-11-28, after the studio on record had run 2.99.0 for two days, and the maintainer's
own bar for 3.0. Built on 2.99.0. Only this page and the one for 2.99.0 are kept; older release notes are in git history.

## What the records said

2.99 did not make the train faster. From the studio's event log:

| | 2.98 | 2.99 |
| --- | --- | --- |
| Landed tasks per day | 51 | 37, then 24 |
| A green train, minutes | 67 | 74 |
| Lanes on a green train | 3.3 | 2.5 |
| A train with a red lane, minutes | 124 | 206 |

Four causes, read from the logs and the code before any part was briefed:
- **Two shards ran on every train.** A mapped shard's key is the files it reads; the smoke and rest shards were keyed by
  the whole tree, and the studio's list of folders no rules test reads (`focus.ignore`) was not applied to them. The
  smoke shard takes 60 to 70 minutes. With 40 of 43 shards kept a rules check still took 26 to 67 minutes.
- **Trains left nearly empty.** The batch was fixed when the train started and held one Play Mode class only: "batch 3
  of 22 queued ... 19 wait", "batch 1 of 8 queued ... 7 wait". Lanes per train over two days averaged 2.5.
- **2.99's check ahead waited for nothing.** A train waited for a running check ahead without comparing a single
  shard key: "0 shard green(s) ... went to train" four times of four, 63 minutes of waiting in the one case measured,
  then the same shard ran again. The maintainer's mistake in 2.99.
- **After a dropped lane everything was checked again**, because loose files moved every mapped shard's key. The
  overseer patched this on his machine (`rules.shards.looseRestOnly`): 43 shards to 1.

One request named a cause that was not the cause: a design task "never claimed because its lane is under `studio/`"
was five sessions on one outside tool that each ended within 100 seconds without running `task start`. The lane was
fine; the part built for the stated cause was taken out again and the real one was built.

## What changed

| | What | Proof |
| --- | --- | --- |
| A shard runs again only when a file it reads changed | One rule (`shardReads`) keys every shard; the table is in `docs/ENGINE-TRACKS.md`. `rules.shards.looseRestOnly` (the overseer's patch, same name and meaning): loose files that only the whole-tree shards read. `rules.shards.ignore` (false): when true, `focus.ignore` files move no shard, smoke and rest included. `rules.shards.reads`: what a whole-tree shard reads. A list with a bad regex is refused whole. | `300a` |
| Why a shard ran | The log and `rules show` name the files that moved a shard's key (at most five, and the count); one summary line per check. Every road records the tree and the seconds of a shard run. | `300a` |
| The check ahead is waited for only when it helps | The train compares the one shard a check ahead may still be running with its own key: the same, it runs its other shards and waits for that one; different, the check ahead is ended at once and its finished greens are kept. The "lent" count is the real overlap. | `300a` |
| A slow shard raises an alarm | Past twice its usual time: one `engine.rules.slow` event and a line in `train status` and `rules show`. Nothing is killed. | `300a` |
| One train carries everything queued | The oldest queued lanes up to the cap, of every Play Mode class. `batchGroup` and `batchSkipFirst` are gone; a studio that still sets them is told once per train start. `landParts` is on unless set false: rule-only lanes land first, from the one rules check. | `300j` |
| Late boarding | Until the first land run starts, lanes queued since the pick join: after the rules check, and after each round, each new lane is merged onto the batch, checked as the batch was, and boarded if the extra rules time (from recorded shard times) fits `boardMaxMin` (10). A lane that does not merge, compile or fit stays queued and is not handed back. A red round takes its joiners off again. `board` (on), `boardRounds` (3). | `300j` |
| A queued lane does not block new work | A lane frees its folder claims when it is queued. A new engine task on those folders starts built on the queued lane's head and waits for it (`stackedOn`); base and stacked lane can ride one train, base first; a stacked lane never lands without its base. `engines.<x>.stackDepth` (1; 0 off). Engine lanes only. | `300k` |
| The RAM floor reads the truth | A waiting land run reads the tuned floor at every poll (it read it once). On Windows the floor is tested against free plus standby memory and the message says both; the commit-headroom test is unchanged. After two refusals of one run: one `machine.ram.short` event with the largest processes. | `300n` |
| The train says where it is | `train status`: each finished stage with its minutes, the current stage's elapsed time, an expected finish from recorded land runs, the slowest shard still running, and which train each waiting lane will ride. | `300n`, `300j` |
| Engine tasks get engine folders | `task add --track engine:<x>` guesses the lane in the engine repository's tree, never from the web game's paths; nothing found, no lane. A lane is checked when it is set: the main checkout's spelling of an engine path is corrected, a path that matches nothing is named with the nearest real one. | `300b` |
| A split keeps what its parent had | Children take the parent's track, priority and lane. A planner pinned to a split may set track and lane on that split's parts and nothing else. A split parent closes itself when its parts are done. | `300b` |
| The janitor knows engine work that landed | A done engine task's lane copy counts as landed when its engine branch is on the engine's target. A done, landed worktree with a small leftover edit, idle for `disk.leftoverHours` (24), has the edit saved as a patch and is then removable on the roads that already remove (the grant, the short-disk prune). The size line counts engine worktrees and says "at least" when cut short. | `300c` |
| Records expire | A known-red entry is cleared by a run that ran its tests green, or after `knownRedDays` (7) and five land runs without a red. Flaky rates are over the last 20 land runs within 7 days, with the last-red date. | `300d` |
| A session that never starts work | A task whose sessions all ended without claiming it on one tool is started once on another before it is parked; the park note names what was tried. A tool that does this on three tasks in an hour is set aside for 60 minutes with one alert (never a studio's only tool). | `300p` |
| The overseer going dark | `watch.heartbeats`: a named agent with no event for `staleMin` gets one post ("silent since ..."), one when it is back, and `npm run heartbeat -- catch-up` prints what it missed in one screen. | `300f` |
| Pictures after a landing | `engines.<x>.afterLand`: after a landing that touched matching paths, a studio command runs on the newest build, detached, and its pictures are posted with the landed tasks, beside the previous landing's when asked. `npm run task -- preview <ID> --files <glob>` posts a lane's pictures without a train. Posts can carry files now (`postFiles`). | `300g` |
| Upgrades that cannot hurt | The first train of each kind after an upgrade is a trial: ended by a harness error, automatic starts of that kind pause and one alert names `npm run upgrade -- --rollback`. `npm run upgrade -- trial [clear --by <name>]`. | `300m` |
| One page for the owner | `npm run page`: at most 60 lines from what the other status commands already compute. | `300m` |
| A real engine, and a studio from nothing | Two scripts in the online checks: the engine train end to end against a real Godot, and a studio built from an empty folder that lands a task. | the online checks |

## Found on the way

- **A train started by a finished task died every time in a studio with no supervisor** ("unsettled top-level await",
  exit 13): `train-pipeline.mjs` asked `train-daemon.mjs`, the running command, for a switch through a dynamic import.
  On main since 2.79; found by the new fresh-studio check on its first run. The switch is in a leaf now.
- **A greens-without-a-tree bug:** the joined-command road kept shard greens with no tree, so they always read "from
  another tree".
- **The outside provider ignored quota marks.**
- **Two more commands waited on themselves** (exit 13, the same cause as the train above): the self-triage pass, and
  an agent's own engine land run from the command line, which died in 2.99 at the empty-lane test. The import check now
  follows a top-level `await f()` through the functions it calls, three deep, and found both.
- **Found by the first online run, on Windows:** with a test's memory hook set, the new standby reading added the real
  machine's scan to it, so a faked 1 GB read as plenty (`259d`). The hook is the whole reading now; `268m` checks it on
  every system. The real-Godot train job had no `npm ci`.
- **Found by the pass over the merged code:** the janitor's dry run wrote the patch it only meant to offer; the retry
  of a never-starting task could pick the outside provider for a task the router would not send there; a handed-back
  base could not start while the lane built on it held the same folders.

## What was removed

- `engines.<x>.batchGroup`, `batchSkipFirst` and the "passed over" count: one batch takes every class.
- `engines.<x>.shots` and `harness/engine-shots.mjs`: an `afterLand` step does it (`docs/ENGINE-TRACKS.md`, "Moving from
  `shots`"). What the step does not do: the HTML compare page, the copies under `studio/proof/<task>/`, a run with no
  build folder. A studio that still sets either old setting is told once per train.
- The check ahead's unconditional wait, the lifetime flaky totals, `targetRedClear` (a count of trains alone), the
  janitor's `sizeWithAge`, the per-road `shardTree`, the stand-in land run's fixed length in `290b`.

## Existing checks changed on purpose

Each asserts the new behaviour; none was loosened to pass (`test-weakening` passes against main).
- One batch and late boarding: `284u`, `285f`, `296c` (c1, c4), `298b` (b4, b5), `299a` (h1, h2).
- Records that expire: `292b`. Shard keys: `299b` (b2a). The RAM floor and train status: `268m` (fixture), `297c`.
- A never-starting task is retried on a free tool first: `2672a` now runs its park check in a studio with one tool.
- `shots` removed: section 5 of `279e` went with it.
- Checks that depended on how busy the machine was now wait for the thing itself: the `--lanes auto` and fresh-agent
  checks, `277p`, `284u` (with a product fix: a train cancel is claimed once), `290b`. The pool units (`279f`, `2791a`)
  give their stand-in studio its own disk floor.

## Size

Against 2.99: `harness/` 347 modules (+8) and 90,339 lines (+1,754); `scripts/` 51 (+2), 6,661 lines (+409); 386 test
units (+12); `STUDIO_*` settings 780 (+0). The new settings are keys in `studio/game.json`, not environment names.

## Limits, said plainly

- **Nothing here ran on Windows, a real Unity or a real session before the online checks.** The Godot check proves the
  train's own logic on a real engine binary, not the studio's land script.
- **The biggest saving needs one setting.** `rules.shards.ignore` is off by default: a studio whose smoke test reads a
  `focus.ignore` folder would otherwise get a green it would not have had. `rules show` says what to add.
- **A lane that touches rules code still runs the shards that read it**, the 60 to 70 minute one included, and such a
  lane does not board late. Making that shard faster is the studio's.
- **The land run is not faster.** One editor slot; a second gate stays a studio's decision.
- **While a train waits for a lent shard it runs its other shards one at a time.**
- **Stacked lanes are for engine lanes only**, one level deep by default. A base whose history is rewritten is not
  noticed until the train's merge test.
- **An engine train killed from outside is not seen by the upgrade trial** (a web train is).
- **The retry of a never-claiming task switches tools, not models of one tool.**
- **The rehearsal agent lands nothing** (it works in the main checkout); the fresh-studio check uses a scripted builder
  for the lane it lands.
- **Not built:** merging the web train and the engine train (they share one function name); delegating deletes (the
  owner's rule; routine clean-up no longer needs it).

## For a studio taking it

`npm run upgrade -- --merge origin/main`, between trains. What changes without any setting: one batch of every class;
late boarding; rule-only lanes land first; queued lanes free their folders and new engine tasks stack on them; the
floor counts standby memory on Windows; known reds and flaky lines expire; an engine task's lane is guessed in the
engine's tree. Remove `batchGroup` and `batchSkipFirst`. Add `"ignore": true` under `rules.shards` once the folders in
`focus.ignore` are truly unread by every rules test.
