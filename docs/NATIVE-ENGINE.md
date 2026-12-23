# Native-engine mode (2.82)

A studio whose game is presented and shipped in one engine builds each feature once: its rules in plain code that is
tested without the editor, its scenes, input and visuals in the engine. This page says how a studio becomes native,
what switches off, and the three things 2.82 adds for engine work: the rules check before a land run, the land's
stage report, and the engine block on the scorecard. [ENGINE-TRACKS.md](ENGINE-TRACKS.md) has the engine train and
[UNITY-TRACK.md](UNITY-TRACK.md) the Unity specifics.

## Why

The crew's first 64 Unity land runs (eight days, one PC) are the evidence:

| What the records show | Number |
| --- | --- |
| Land runs that passed | 18 of 64 |
| A passing land run, median | 92 min: .NET rule tests 19, Edit Mode 53, Play Mode 20, build 1 |
| Failed runs by the first stage that failed | .NET rule tests 24, Play Mode 14, Edit Mode 7, merge 1 |
| Machine minutes of land runs per landed lane | 320 |

Two things follow. More than half of the failures were in tests that need no editor, and each was found by a land run
that held the engine's slot. And the editor's Edit Mode spent most of its time re-running the rule tests .NET had
just run. Neither needs a new engine feature to fix: run the cheap tests first, on the batch, and don't run them twice.

## Is this studio native?

```bash
npm run engine -- native            # the verdict, why, and what is off
```

A studio is native `<engine>` when one of these holds:

- `studio/game.json` says so: `"native": "unity"` (an engine named under `"engines"`). The file is the owner's.
- `studio/game.json` names a game and exactly one engine, and the studio has no web game: no `"cartridge"`, no
  `game/<name>`, `web/<name>` or `cartridges/<name>` folder, and no engine twins of web paths.

A studio with no game of its own yet (the template) is never native by inference. `"native": false` turns it off, and
so does `STUDIO_NATIVE=off`. `STUDIO_NATIVE=<engine>` (a configured engine) turns it on for one run.

A studio that is moving a web game's rules into the engine sets `"native"` itself: the web folder is still there, so
nothing is inferred.

## What native mode changes

| Where | In a native studio |
| --- | --- |
| `task add` (web code, 2.83) | A builder task with no `--track` whose title, `--scope`, `--paths` or `--lane` names a path under the web game folder (`game/<game>/`, `web/<game>/`, `cartridges/<game>/`) or a `.ts`, `.tsx`, `.js` or `.mjs` file goes on the web track, and says so (`webCodeNamed` in `harness/native.mjs`); `--track engine:<x>` overrides. |
| `task add` | A builder task with no `--track` goes on `engine:<engine>`, and says so. `--track web` keeps a web task (the web rules a studio is still moving out of). A task with a lane, paths, or a type that is studio work (docs, chore, study, research, review, idea, playtest) gets no track. |
| The Line Producer | No engine twins of web tasks. |
| The game's train | No playable web build and clip after a landing: the playable build is the engine's (`npm run engine:build`). |
| `npm run engine -- drift --queue` | Refused with the reason: there are no port tasks, because a feature is built once. |
| Kickoffs | The Producer, the Director, the Line Producer, builders and engine porters are told: one build per feature, rules in plain code, no web presentation work, no port tasks. |

It adds no gate and removes none. A studio's own web checks still run for the web files a task changes, so web rules
that are still being moved stay tested until they are gone.

**Moving rules out of a web game.** The web rules keep running until a system is moved, so nothing breaks mid-switch.
One system at a time: port it to plain code in the engine's rules assembly, prove it against the web original (the
web system's own tests are the checklist; recorded inputs and outputs of the original are the oracle), switch the
engine build to it, and only then stop changing the web copy. A fix to a system that isn't moved yet is a
`--track web` task. The order is the studio's: highest-traffic systems first pays back soonest.

## The rules check before the land run

`harness/engine-rules.mjs`. A land run takes the engine's slot for an hour or more; the rules tests take minutes, or
seconds once the rules are compiled code. So the engine train runs them first, on the batch exactly as it would land.

```json
{ "engines": { "unity": { "rules": { "test": "dotnet test tools/SimTests", "inputs": ["Rules~", "Saves~"], "timeoutMin": 30 } } } }
```

- `"rules"` is one command, or `{ test, inputs, timeoutMin }`. Unset, a Unity engine whose target branch has
  `tools/SimTests` gets `dotnet test tools/SimTests` (`STUDIO_DOTNET` names the program when it isn't on the PATH).
  `"rules": false` or `STUDIO_ENGINE_RULES=off`: no rules check. The setting is in the owner's file.
- It runs in a throwaway checkout of the engine repo (never a lane, never the land script's own worktree), with
  `STUDIO_RULES_COMMIT`, `STUDIO_RULES_DIR`, `STUDIO_ENGINE` and `STUDIO_ENGINE_REPO` set. `inputs` are git-ignored
  files or folders the tests read: they are copied in from the engine's folder or the land script's worktree.
- **The batch runs first (2.93).** Green: the check is over and nothing runs on the target. Red: the target's answer
  tells a red the batch brings from one the target already has: a kept result for the target's tree answers, else the
  target runs now in the same kind of checkout. A check that is red on the target itself (a missing input, no SDK)
  judges no lane: the train says why and the land run decides, as before. With no `rules.focus` a green train costs one
  full run, not two.
- **The next batch is checked beside the land run (2.94, `rules.ahead`, off by default).** With `"rules": { ...,
  "ahead": true }`, while a green batch's land run runs, the lanes the next train would take (the train's own batch
  selection) are merged on this batch's checked head and run as the next train's batch run would (same mode, filters,
  `first`, time limit; never the target). It starts once the land run holds its machine:heavy slot and only while free
  RAM minus the floor holds what one rules run takes (`focus.splitGb`, else the largest measured peak, else 4 GB);
  never with a second gate in use. Unless the land run lands the batch unchanged, it is ended with its process tree and
  nothing of it is kept (also on `train cancel`, or a land run that dies out of memory, which is then retried without
  it). Landed, the next train finds the kept result for the same tree (its rules log line says so) or waits for the run
  still going. 2.99: the next train picks its batch the normal way, lanes queued since included. With
  `rules.shards.keep` "reads" it keeps the check ahead's shard greens: only the shards whose files the new lanes
  change run. 3.00: once its land run answered, the check ahead starts no shard, so at most one still runs. The train
  compares that shard's key in its own tree: the same, it runs its other shards first and waits for that one only
  (its log names it and its usual minutes); not the same, or none running, the check ahead is ended at once (its
  finished greens stay) and the log says why. `lent` counts the greens whose key is the same in the train's tree. Without "reads", the check ahead answers only the tree it checked, so the train takes the checked
  set only when the normal pick is not larger (its log says which road and why). A green from the check ahead never
  answers a tree it did not check. `rules show` names the last outcome: `used` (same tree) or `lent` (how many shard
  greens went to the next train). A red ahead is only a red for that tree: it hands nobody back.
  Event `task.train.<x>.rules_ahead` (`started`, `kept-green`, `kept-red`, `dropped`); `train status` shows it running.
  3.40 (measure only): a dropped check ahead writes the shard greens it finished (shard, key, seconds) to `.studio/engine/<x>-ahead-dropped.json`, which no gate or cache lookup reads. The next shard check, once it has decided which shards run, emits `engine.rules.ahead_missed` { shards, seconds, of, dropped }: how many of its shards had a key in that file and the seconds they took; they still run.
  3.5.1: a dropped check ahead keeps every shard green it finished whose key is what the shard reads (`rules.shards.keep`
  "reads": the blob ids of its files) or the exact tree, as it keeps an exact-tree green: those are facts about those
  files, not about whether the batch landed, so lanes that board again skip them. A shard whose files changed has a new
  key and runs again. The side file lists only the greens not kept, plus `kept` (a count); `ahead_missed` has `kept`.
  2.95: when it does not start (memory, the land run ended first, no rules check) the event says `not-started` and why.
  2.97: with `ahead` on, every land run logs that it started or one line saying why not (the rules green was not
  used and why, no lane waits, already tried, a second gate). `npm run engine -- rules show` prints `ahead` on or off
  and the last outcome (started, kept, dropped, or "did not start: <why>") with its train and time.
  With `rules.shards` it goes command by command instead of deciding once: each shard starts when its measured peak
  (its own recent sampled peak, else the plan's number) fits beside the land run, waits when it does not (within its time limit), and
  none starts once the land run answered. Stopped between shards it is `kept-partial`: under the same rule (kept only
  when the land run landed the batch unchanged) its finished shards are kept and the next train runs only the rest.
- A green batch goes to the land run with `STUDIO_RULES_GREEN=1`, as long as the land run lands exactly the checked
  lanes on the checked target. A land script may use that to skip its own copy of the same tests. 2.91: with
  `rules.paths` or `rules.ignore` set, a target that moved only where the rules tests do not read (a land script's own
  record commit) still counts as the checked target; one log line names the two tips. Without them any move loses it.
- **A land group that is part of the checked batch (2.99).** After a red land run drops a lane, the land run of the
  lanes left is no longer the checked batch. The train then asks, in this order, and stops at the first answer: the
  train's own green (exactly the checked lanes); a kept full pass of the group's tree (2.96); a rules check of the
  group's own tree, as it would land. That last one runs only with `rules.shards` or a per-part `rules.focus`: kept
  shards and parts are reused in seconds and only the others run. The log says `N of M shards kept, K re-run (x min)`.
  Green: the land run gets `STUDIO_RULES_GREEN=1` and the mode of that check. Red: the lane it names is handed back as
  any rules red, and the round starts again with the lanes left. A check that judges no lane (red on the target
  itself): the land run runs its own rules stage. A studio with one whole rules command is not checked again: its land
  script's own stage may be the cheaper run. Shards kept by what they read (`keep: "reads"`) also read the files no
  shard takes, and the `rest` shard reads the whole tree: a dropped lane whose files are outside `rules.ignore` (or
  `rules.paths`) makes them all run again. Put art and UI folders the rules tests never read under `rules.ignore`, or
  (3.00) set `rules.shards.ignore` to true for `focus.ignore`; the table in [ENGINE-TRACKS.md](ENGINE-TRACKS.md) says which setting moves which key.
  3.40 (r): a change to `engines.<x>.rules` can re-key every shard (a focus map or command edit) and the next check then runs them
  all. `npm run engine -- config-diff <task id | proposal file>` reports, before it is queued, how many shards stay kept and how
  many minutes the rest take; the same report rides `config.applied` and `config.held` (`meta.selection`), and a proposal that takes
  the kept shards to 0 is held until it carries `"acceptFullRecheck": "<why>"` (docs/WORK-ORGANIZATION.md, config proposal).
- **Landing a mixed batch in parts (2.99, `engines.<x>.landParts`; 3.00: on by default, `false` turns it off).** When
  the rules check passed, a batch that holds lanes whose own changed paths give Play Mode `skip` (`play.focus.skip`) and lanes that need
  a play run lands in two rounds: part 1 the skip lanes (Play Mode skipped), then part 2 the rest on the target part 1
  moved. Part 1's green comes from a kept full pass of its tree or from the check of its own tree (above); part 2's tree
  is the checked tree again, so its kept results answer. The batch is split only when that is cheap: a kept full pass
  of part 1's tree, or shards or parts whose check again `rules-plan` puts at 3 min or less. Otherwise it lands whole
  and one log line says why. A red in either part is judged within that part. The log, `train status` ("land run,
  part 1 of 2 (skip lanes)"), the `land_parts` event and the `landed` events say which part ran. The cost: the land
  script's Edit Mode stage (and its own fixed start-up) runs once per part; what it saves is the skip lanes' wait for
  the other lanes' Play Mode.
  A studio with no `play.focus` has no skip lanes: nothing is split and nothing new is logged.
- A red batch is narrowed with the same cheap check: the first prefix that is red names its last lane. That lane is
  handed back with cause `rules`, the failing test names and the command's last lines, and the rest is checked again.
  `STUDIO_ENGINE_RULES_MAX_RUNS` (12) bounds the runs for one batch; past it the lanes left go to the land run unjudged.
- **Narrowing by the failing tests only (2.96).** When the red run names its failing tests, every narrowing step (the
  target alone, a run without a suspect, the prefix search) runs only those tests, through `rules.focus.test`'s
  `{filter}`. `rules.byName` says how the names become one filter. Unset, it is on when `rules.focus.test` is `dotnet test`
  (the runner its default fits): `"FullyQualifiedName~{test}"` for each name, joined by `|`. `true` turns that default
  on for another runner; `{ "each": "<filter with {test}>", "join": "|" }` or a string sets your own; `false` turns it
  off. Off (any other runner, unset), a red is narrowed by whole runs as before. A parameter list is cut off a name first (`~` still takes it). No filter is
  built (narrowing by whole runs, as before) when a name holds anything but letters, digits and `_ . + -`, when there
  are more than 40, or when the filter is over 3000 characters. A by-name run that says it ran no test (`No test
  matches the given testcase filter`, `Total tests: 0`) is an error, never a green: the check says so and goes on with
  whole runs. 3.21: "no test" has two meanings. If the same filter has already run a test in this check, a tree that finds none lacks the lane that adds the failing tests: it counts as not red there (said in the log, kept as no green). If it has not, the filter runs once on the red batch tree: no test there either means it does not fit the runner (by-name off, as above), tests there mean it fits. Once the culprits are out, ONE whole check (as shards when `rules.shards` is set, kept shards reused) on
  the lanes left decides; a new failing test there is narrowed again the same way, and the target is asked about it
  by name. A lane is handed back only after a run shows the failing tests green without it, with the batch's whole
  run red with it; a batch is called green only by a whole check. The `engine.rules` event's `meta.filtered` and
  `meta.whole` (`{ runs, ms }`), its message and the train's log say how many runs were by name and how many whole,
  with the minutes of each: `rules runs: 3 run(s) of the failing tests by name (0.4 min), 2 whole run(s) (161 min)`.
- **Count ratchets (2.96).** `rules.ratchets`: a list of test names or regexes, tests that assert a count is at least
  N (a branch that adds items without raising N trips one). When every failing test is a ratchet, narrowing is as
  above and the lane is handed back with cause `ratchet` and the words "a count ratchet tripped (<test>): this is not a
  behaviour regression; raise the count in this branch and queue again". It is still red and still handed back.
  Each trip is one `engine.ratchet` event (task, tests); `handBackKind` reads the hand-back as `ratchet`, not `real`.
  A red land run whose failing tests are all ratchets is handed back the same way.
- Results are kept per tree, command and inputs in `.studio/engine/<engine>-rules.json`: a tree is run once. A kept
  full pass also answers a focus, `first` or by-name question on the same tree (2.93, 2.96). 2.96: it is used
  everywhere: the owed full run is not owed on a target tree that has one; a check ahead that is ended (its batch did
  not land unchanged) keeps the exact-tree greens it finished, while greens kept by what they read, reds and timeouts
  are forgotten as before; and a land run of a group whose tree has one is told `STUDIO_RULES_GREEN=1`. A batch head that lands with the same
  rules key is the next target, so its kept result is the next train's answer for the target. The
  `inputs` are not in the tree, so their content is part of what a kept result is valid for; the train also looks at
  them again right before the land run and leaves `STUDIO_RULES_GREEN` out when they changed since the check.
  `engines.<name>.rules.timeoutMin` in `studio/game.json` sets the time limit.
- **The time limit follows the suite (2.90).** A limit the studio set (`rules.timeoutMin`;
  fractions of a minute are taken as they are) is used as it is. Unset, a run's
  limit is the largest of the default (`STUDIO_ENGINE_RULES_DEFAULT_MIN`, 30), 1.5 times the longest passing run of the
  same mode on record (`full`, `focus`, `first`), and, after a run timed out (the batch or the target), twice the limit it timed
  out with; never over 120 min. The raise stays until a run of that mode passes. Every run's log line says which limit
  applied and why (`up to 37.5 min (1.5 x the longest passing full run on record (25 min))`). A tree that timed out is
  recorded with its limit, and is not run again while the limit is no larger: the log says "not run again" and the
  land run decides. Example: a suite that passed in 22 min gets 33 min; one that timed out at 30 gets 60 next time.
- **A command past its time limit is ended with everything it started (2.93).** The engine commands (compile, rules,
  pre-queue and pre-land checks, the quick check, the land command) run through `harness/run-limited.mjs`. At the limit it
  ends the whole process tree (Windows `taskkill /T /F`, elsewhere the process group), not only the shell, so a compiler or
  editor no longer keeps its folder open. The caller sees a time-out as before. The web game's own timed commands
  (`harness/train.mjs`, `game-gates.mjs` and others) are unchanged.
- **A check that judges no lane is seen (2.90).** When the check is red, not runnable or timed out on the target
  itself, the train writes `task.train.<x>.rules_no_judge` (warn, to the producer) with the one change: for a timeout,
  raise `engines.<x>.rules.timeoutMin` or make the run smaller with `rules.focus` (`map`, `auto`, `paths`); otherwise
  fix the target or name the inputs. After two trains in a row, `train status --engine <x>` and the Line Producer's
  status say how many trains and how many minutes it has cost; the count clears when the check judges again.
- **A red target gets a fix task (2.92).** When the target is red by itself (the rules check, the daily full land run or
  the owed full rules run), no branch is blamed, and the harness files one task: `Fix: <target> is red by itself on <n>
  rule test(s): <first test>`, role `engine-porter`, P1, on the engine track, with the failing names in its handoff note,
  and writes `task.train.<x>.target_red_task` (warn). It is filed once per distinct red: a list that shares half or more
  of its names with an open red is the same red. The record is `.studio/engine/<x>-target-red.json`; a green result from
  3.00: an entry goes when a later run ran all its tests and they passed (a full land run, a by-name land run
  that named them all, a full rules run), with one `target_red_cleared` event that says why. A run red on one of its
  tests keeps it with a new `redAt`. If no run can say so, it goes after `engines.<x>.knownRedDays` (default 7) with no
  red and 5 land runs ("not red in N runs since <date>"). A done or dropped task lets the next red file a new one.
  `train status` shows `Target red: T-xxx (n test(s), from <source>, <d> day(s) old ...)`. `STUDIO_ENGINE_TARGET_RED_TASK=off` files nothing.
- Each batch writes one `engine.rules` event (runs, minutes, lanes kept and refused).
- **A lane's own check.** `task done` runs an engine check only when `"quickCheck"` is set: set it to a compile (for
  Unity `dotnet build tools/SimTests`), which takes seconds and stops a lane that does not compile outside the editor;
  the tests then run once, on the batch. With `"rules"` set and no `"quickCheck"`, a porter's `npm run engine -- check`
  by hand is this same rules check on the lane's committed work as it would land (throwaway checkout, inputs copied
  in, the target first), never the bare command in the lane's own folder, where the inputs are not.
  2.83: when the task's lane folder (`.lanes/engine/<task>`) is gone, the check runs on the task's recorded engine
  branch in a throwaway checkout, removed after; with no recorded branch it is skipped and names the missing lane. It
  never runs in the studio repo's own folder.

**Making it cheaper (2.83).** A crew's rules runs grew from 12 to 60+ minutes as the game added test data, and took
half as much machine time as the land runs. Five settings, all optional, in the same `"rules"` object:

```json
{ "rules": { "test": "dotnet test tools/SimTests", "inputs": ["Rules~"],
  "env": { "SIM_DATA": "Rules~/data" }, "paths": ["Assets/Sim", "Assets/Tests/EditMode", "tools/SimTests"],
  "lfs": false, "share": ["Rules~/blobs"],
  "focus": { "test": "dotnet test tools/SimTests --filter \"{filter}\"",
             "map": [ { "match": "^Assets/Sim/([A-Za-z]+)/", "filter": "Category=$1" } ],
             "smoke": "Category=Smoke", "join": "|", "fullEveryHours": 24 } } }
```

- `landGate` (2.93): the name of the gate in the land run's result file (`STUDIO_LAND_RESULT`) that runs the same tests
  as `test`. When a land run lands and that gate passed (not skipped), the landed tree gets a kept full pass and the
  last full pass is written. A gate skipped because the land run was told green needs nothing: the check's own kept
  result answers.
- `env`: variables (strings) for the command, over the process's own and under the harness's `STUDIO_RULES_*`.
  `rules show` prints their names only. A changed value is a new kept-result key.
- Large files: the throwaway checkout skips Git LFS smudging (`GIT_LFS_SKIP_SMUDGE=1`) unless `"lfs": true`.
- `paths`: the repo folders or files the rule tests compile or read. Only those are checked out (a sparse checkout; a
  full one, said in the log, if that fails), and a kept result's key is those paths' git ids instead of the whole
  tree: a batch that changes nothing under them gets the target's kept result without a run.
- `ignore` (2.91): the opposite list, folders or files the rule tests never read (the folder a land script commits its
  run records to, docs). Plain repo paths only (no glob, no `..`). A change only under them is no change for the check:
  the kept result's key is the tree without them (inside `paths` too, when both are set). The checkout stays full.
- `inputs` are merged over every folder they are copied from: each file comes from the first folder that has it and
  never overwrites one already there, and the inputs' fingerprint is of that merged view. The train may add the
  lanes' own folders after the regular ones (`extraFrom`). 2.97: a lane copy that is a git checkout is read at the
  lane's commit (what lands), never its working files, so a session still editing it does not cost the land run its
  rules green. A branch that moved to changed inputs still does: one log line names the input and where; `share` lists folders of content-addressed input files a
  lane adds, which `shareInputs` copies (missing files only, nothing overwritten or deleted) where the next check finds them.
- `focus`: when every path a batch changes (under `paths`, when set) matches a `map` entry, the batch runs
  `focus.test` with `{filter}` replaced by the matching entries' filters (`$1`..`$9` are the regex groups; a group
  with anything but letters, digits, `.`, `_` or `-` counts as unmatched) plus `smoke`, joined by `join`. Otherwise,
  and when a person asks for it (`STUDIO_ENGINE_RULES_FULL=1`, `--full`, or `fullEveryHours` 0), it runs the full `test`. The target's
  calibration and the narrowing of a red batch use the batch's same command. The command gets
  `STUDIO_RULES_MODE=focus` or `full`; the `engine.rules` event and the train's result say the mode and the filter.
  `STUDIO_ENGINE_RULES_FULL=1` forces a full run. **A focus-mode green is weaker than a full one**: a change in one
  system can break another system's test, which a focused run does not run; the full run every `fullEveryHours` is
  the backstop, and a land script that reads `STUDIO_RULES_MODE` can run the full tests itself after a focused green.
- **2.91: the full run every `fullEveryHours` is owed, never the batch's check.** With lanes waiting, the train's check
  runs as if it were not due. The owed full run is the full `test` on the target alone: when the queue is empty (the
  Line Producer starts a train with no lane for it), or, once it is older than `focus.fullEveryMaxHours` (default twice
  `fullEveryHours`), at the end of a train after the batch's rounds. The last full pass is also written by a full
  green of the target, by a full green of the batch head that lands unchanged, and by a `landGate` pass (2.93). A rules
  run started outside the train (`npm run engine -- rules`, the done-time check) never turns full because the hours are
  due (`--full` or `STUDIO_ENGINE_RULES_FULL=1` still do), and takes a machine:heavy slot as a verify does: while an
  engine land is queued the Line Producer's hold (`line.engine_hold`) keeps it waiting, and one log line says for what.
  A pass writes the last full pass. A red or a
  timeout blames no lane: `task.train.<x>.rules_full` (warn) and `train status` say it, and it is not run again until
  the target changes under what the tests read (or `fullEveryHours` pass, or a doubled timeout applies).
- `focus.ignore` (2.84): a list of regexes; a changed path matching any of them is left out before the "does every
  path map?" test (Play Mode tests, UI files: what the rules tests cannot read), so it no longer forces the full
  command on the whole batch. When only ignored paths changed, the batch runs `smoke` alone (focus), or with no `smoke`
  the target's kept result answers (as when nothing under `paths` changed). A pattern that is not a valid regex is
  skipped with a log line; `rules show` lists the patterns. `play.focus.ignore` does the same for the Play Mode focus
  (only ignored paths: `smoke` alone, or a full play stage). **An ignore pattern that is too wide hides a real change
  from the rules check**: a rules file it matches lands without its tests being run, so match folders, not suffixes.
- `first` (2.90): one test filter run before everything else, with `focus.test` (it needs `focus.test` with
  `{filter}`; without it the setting is left out and `rules show` says so). The rules check runs that filter on the
  batch first; red there and green on the target, the branch that turns it red is found with that filter alone (the
  short runs) and refused at once with the failing names, before the target's calibration or any full run. Green, or
  red on the target itself: the check goes on as before. For a test that pins generated data to a commit, which fails
  for every branch that moves the pin without regenerating:
  `"rules": { "test": "dotnet test tools/SimTests", "first": "FullyQualifiedName~PinTests", "focus": { "test":
  "dotnet test tools/SimTests --filter \"{filter}\"" } }`.
- `focus.split` (2.84, B-134): `true` runs one command per filter group (each mapped filter, then `smoke`) in
  sequence instead of one joined command, so one test process holds one system's data at a time. Green when all are,
  red on the first red (its output kept); the result and the `engine.rules` event carry each group's seconds.
- `focus.splitMax` and `focus.splitGb` (2.85): how many split parts run at once is a decision about free RAM
  (`harness/rules-parts.mjs`). A part starts only while free RAM minus the floor (`STUDIO_RAM_FLOOR_GB`, 3) holds
  `splitGb` (the GB one test process is expected to take; unset: each part's own recent sampled peak, see
  "A part's memory" below, 4 GB when no part has one); at least one part always runs, the check is made again before every start, and `splitMax` is the
  most at once. `splitMax` unset means 1: in sequence, as 2.84 ran. Each decision is one log line, and the
  `engine.rules` event carries `splitAtOnce`. The result is the same either way; only the time and the memory differ.
  (3.40) With more than one at once the parts start longest first by their usual time (a part with none on record first, ties in
  list order), so the long ones do not end the check alone; one at a time keeps list order, and results stay by part.
- `build`, `testAfterBuild` and `infra` (2.98): build once, then test without building. Each `dotnet test` builds
  first, so parts that ran at once in one checkout wrote the same output together ("error CS2012: Cannot open
  ...dll for writing ... locked by 'VBCSCompiler'"), and the train took that for a red of a lane. Now the rules check
  runs `build` once per checkout, before its first part, and every part, shard, `first` and by-name run in that
  checkout gets `--no-build`. Unset, `build` is the `dotnet test` command of `test` with `test` made `build` and the
  test-only options (`--filter`, `--logger`, `--settings`, `--blame`, `-- <settings>`, ...) left out. A `build` for
  another tool can set `testAfterBuild`, the test command after the build with `{command}` for the usual one (for
  example `"{command} --no-compile"`). `"build": false` keeps the old way (each test command builds). A checkout's
  git folder holds a mark (`studio-rules-built`: the tree and the build command), so a kept checkout is not built twice.
  - A build that fails is a compile red of the batch: the compile search (`harness/engine-compile.mjs`) finds the lane
    that does not build, by builds alone, and hands it back as cause `compile` with the compiler's lines. No test runs
    to narrow it. A build red on the target itself judges no lane.
  - A build fault is not a red. A command (the build, a part, a shard, the whole run, a by-name or `first` run) whose
    output has an `infra` line is run once more, alone. A second time, the check ends "not judged: <the line>": no lane
    is narrowed, blamed or handed back, the batch stays queued (each lane `deferred`), and the train writes
    `task.train.<x>.rules_not_judged` to the producer. The check ahead ends without an answer the same way. The
    `dotnet` patterns are `error CS2012`, `MSB3021`, `MSB3026`, `MSB3027`, `being used by another process` and
    `locked by`; `infra` (a list of regexes) adds to them, `"infra": false` turns it off.
    3.5.1: the runner's own result comes first. When the output names a failed test ("Failed X", an NUnit failed
    test-case), it is a red whatever words its message holds (a test that says "blocked by" is not a locked file); the
    `infra` lines count only when the runner reported no failed test.
  - Not this round: starting a check ahead beside a rules check that still runs (it waits for the land run, as before).
- What the rules check cost and why (2.85): the `engine.rules` event's `meta` has `mode` (`focus` or `full`), `why`
  (a full run because of unmapped paths names up to 5 of them, so you can extend `focus.map`), `parts`, `ms` and
  `splitAtOnce`; `train status` prints the last check's mode, why, runs, seconds and parts. A green full check on
  exactly the tree the land run will land makes the land run get `STUDIO_RULES_GREEN=1` and `STUDIO_RULES_MODE=full`;
  the kept result (`.studio/engine/<x>-rules.json`) survives a cancel and restart, so the same batch on the same
  target tip is not checked again ("rules pass cached" in the log). A red part is handed back by name: the part's
  filter and command and the failing test names.
- `focus.map` groups (2.86): only the regex groups a filter uses (`$1`..`$9`) must be letters, digits, `.`, `_` and
  `-`. Before 2.86 any group counted, so an entry like `"^(Sim/Fees/|tools/fees/)"` (a group used only to list
  prefixes) matched nothing and every batch ran in full.
- `focus.auto` (2.86): the map by convention. Describe the layout once and the harness derives one entry per rule
  system from the tree being checked (the target and the batch), so a system a batch adds is covered with no map edit:

```json
"focus": { "test": "dotnet test tools/SimTests --filter \"{filter}\"", "smoke": "Category=Smoke", "split": true,
  "auto": { "root": "Game/Sim", "paths": ["Game/Sim/{name}/", "Game/Sim/{name}.meta", "Game/Tests/Sim/{name}", "tools/port/{name}/"],
            "filter": "FullyQualifiedName~{name}", "filters": { "Path": "FullyQualifiedName~GridPath" }, "inputs": ["Rules~/{name}/"] },
  "shared": ["Game/Sim/Core", "tools/SimTests"] }
```

  `root`: a folder whose child folders are the systems (a name may hold letters, digits, `.`, `_`, `-`). `paths`:
  templates with `{name}`; a changed path belongs to a system when it starts with one, letter case aside (so
  `tools/port/fees/` is `Fees`'s), and the longest match wins (`MapNavTests.cs` is `MapNav`'s, not `Map`'s). `filter`:
  the test filter with `{name}`; `filters` names the systems whose tests are called otherwise. `inputs` (optional):
  templates under `rules.inputs`, so a part's kept result holds only its own input files and the ones no system owns.
  A path a hand-written `map` entry takes stays the entry's (the map wins). A path neither takes still means a full run,
  and the why names it. A bad `auto` is named in plain words (in the log, `rules show`, `rules-plan` and the why) and
  left out.
- `focus.shared` (2.86): paths every part reads. A batch that changes one runs in full; a folder under `auto.root`
  listed here is not a system.
- Results kept per part (2.86, with `auto` or `shared` set): a focused check is a list of parts (one per filter, and
  the smoke filter). A part's green is kept under what it reads: the blob ids of its own files, the tree ids of
  `shared`, the command, and its own inputs (all inputs when they cannot be attributed). The smoke part reads
  everything and is keyed by the whole tree (or `rules.paths`). A part with a kept green is not run again: not on the
  target, not on the batch, not while a red batch is narrowed ("rules part ... pass kept" in the log; the
  `engine.rules` event's `reused`). A part whose files the target does not have (a system the batch adds) is not run on
  the target. A red batch is narrowed with the red part's filter only. Only greens are kept; the full run every
  `fullEveryHours` stays the backstop. Without `auto` and `shared` the keys and runs are 2.85's.
- When `rules.paths` is not set and a batch changes only paths under no map entry and no auto root (art, UI), the run
  is still full (the safe answer), and its why says that `rules.paths` is the setting that would have skipped it.
- `npm run engine -- rules-plan --branch <b> [--branch <c>] [--json]` (2.86) prints, without running a test: full or
  focus and why, the parts, which have a kept green on the target and the batch, which are new in the batch, a part's
  last recorded peak when it is over `splitGb`, and the minutes the recorded runs suggest.
- `focus.auto` from files and as a list (2.95): besides `root` (child folders are the systems), `from` is a path
  template whose last part holds `{name}`; the files (or folders) that fit it name the systems. `{name}` from a file
  holds no dot, so with `"from": "Game/Core/Unit.{name}.cs"` the file `Unit.Fees.Extra.cs` names nothing of its own and
  belongs to `Fees` through `paths` (`Game/Core/Unit.{name}.`). `auto` may also be a list of such descriptions, so
  system folders and system files work at once; a bad entry is named and left out, the others stay. The object form
  is read as before.
- `shards` (2.95): a full rules check run as parts, one test command per shard (`focus.test` with `{filter}`), instead
  of one `test` command that holds every system at once. The shards are the smoke filter, one per filter that
  `focus.map` and `focus.auto` give the tree's files (one per system), the filters listed in `shards.filters`, and
  `shards.rest`, the filter for the tests no other shard runs. `"shards": true` takes only the derived ones; a plain
  list (`"shards": ["<f1>", "<f2>"]`) is `{ "filters": [...] }`. They run one at a time (the peak is one shard's);
  `focus.splitMax` allows more, each start decided on free RAM as for split parts. Every full run is sharded: the
  batch's, the target's when a red batch asks it, the owed full run, `npm run engine -- rules --full`.
  - A shard's green is kept, so it is not run again: after a red in another shard, on a retry, after a cancel, in a
    narrowing step (a red batch is narrowed with its red shard alone) and for the check ahead. A red shard hands back
    by name, with its filter, command and failing tests. `keep` says for what a green is kept. `"tree"` (the default)
    is the exact tree, command and inputs: always sound. `"reads"` keeps it under what the shard reads (2.86's part
    key: its own files, `shared`, the command, its inputs) plus the files no shard owns, so a batch that touches only
    other shards' files keeps it. That trusts the studio's `paths`, `shared` and filters; the backstop is
    `freshEveryHours` (default 24): once that long has passed since a sharded run that reused nothing from another
    tree, the next one reuses nothing from another tree. A focus check is never that run, so while the backstop is due
    it refuses only a green from another tree that is itself older than `freshEveryHours` (3.7.0: before, it refused
    all of them, and a restarted train ran every part again). Each kept green says the train that earned it ("kept
    green from train <id>: N of M parts"). The log, the result and the `engine.rules` event's
    `meta.shards` (`n`, `kept`, `keptOther`, `ran`, `complete`) say how many were kept and how many came from another tree.
  - **A sharded run is a full run only with `rest`.** Without it a test that no filter matches never ran: the run's mode
    is `shards`, the land run is told `STUDIO_RULES_MODE=focus` (never `full`), no last full pass is written, and the
    owed full run passes as shards but stays owed (`rules_full` says so, `meta.notFull`). `rules show` says it in plain
    words. With `rest` the run is `full`: green, it is kept as the tree's full pass, as one `test` run would be. The
    harness cannot check that `rest` really is the rest: write it as the negation of the other filters.
  - A slow shard (3.00): a shard, part or whole run that has run more than twice its usual time (the median of its
    last 5 recorded runs, green or red; none on record: no alarm) raises one `engine.rules.slow` event and one line in
    `train status` and `rules show` while it runs: "Cat=Fees has run 41 min, 2.3 times its usual 18". Nothing is
    ended; its time limit stays as it is.
  - Progress of a check (3.40 (v), display only): the check of the lanes left before a land run (after a lane left
    the batch) shows the stage `rules check`, and while a split check runs `train status` adds "rules check: 41 of 69
    parts done, 3 running (A, B, C)" (kept in `.studio/engine/<x>-rules-running.json`; a dead owner's record is ignored).
  - Each shard command gets `STUDIO_RULES_MODE=shard`. `rules show` and `rules-plan` list the shards, which have a kept
    green (on this tree or from another tree) and each one's measured peak.
- **A part's memory (2.98).** Every part, shard and whole command is sampled as its own kind (`rules <filter>`, see the
  samples below), so `rules.peak` (2.95: a file the test command wrote) is gone: a config that still sets it runs, and
  `rules show` says `rules.peak is no longer read: every run is sampled`. With `splitGb` unset, a part or shard takes
  the largest peak of its own passed runs of the last `machine.peakDays` days (default 7). A part with no such run
  takes the largest of its sibling parts, and the plan line says which parts were measured and which were not; with no
  measured part at all it is 4 GB. The split plan, the shard plan, `rules-plan` and the check ahead use these numbers.
  A studio with `"machine": { "sample": false }` has no samples: it gets the engine table, the hand-set floors and 4 GB
  per part only.
- `pins` (2.98): `{ "file": "<JSON file in the tree>", "key": "fingerprint", "folder": "<inputs folder with {pin}>" }`.
  Rule packs a lane adds under `folder` (one sub-folder per pin) change the inputs' fingerprint even when this tree never
  loads them. With `pins`, a file of `inputs` under `folder` whose `{pin}` is not the value any checked tree pins in
  `file` (read from each folder, or from the commit of a `{ dir, sha }` source) is left out of the fingerprint. No pin
  readable: nothing is left out. Only the fingerprint changes; what is copied into the checkout does not.

```json
"rules": { "test": "dotnet test tools/SimTests", "ahead": true,
  "shards": { "filters": ["FullyQualifiedName~Tests.Pins"], "rest": "FullyQualifiedName!~Tests.Sim&FullyQualifiedName!~Tests.Core&FullyQualifiedName!~Tests.Pins", "keep": "tree" },
  "focus": { "test": "dotnet test tools/SimTests --filter \"{filter}\"", "smoke": "Category=Smoke",
    "auto": [ { "root": "Game/Sim", "paths": ["Game/Sim/{name}/"], "filter": "FullyQualifiedName~Tests.Sim.{name}" },
              { "from": "Game/Core/Unit.{name}.cs", "paths": ["Game/Core/Unit.{name}.", "tools/port/core-{name}/"], "filter": "FullyQualifiedName~Tests.Core.{name}" } ] } }
```
- `maxLanes` (2.84, B-134; default 0, off): a batch with more lanes is checked in consecutive slices of that many,
  each merged on the same target. A red slice is narrowed within itself, so only its lanes can be refused; one
  `engine.rules` event per slice. 2.96: the lanes the slices leave are then checked once more as one tree (kept
  results and shards reused); green, the land run gets `STUDIO_RULES_GREEN=1`. Before, a sliced check never told the
  land run, which then ran the whole suite itself, silently. This costs one more whole run than the slices; it saves the
  land run's own copy of the suite (and its memory). The train's start event and log, the running train's "now" line
  and `train status` say it; `rules show` warns when `engines.<x>.batchMax` is above `maxLanes` (set them equal to
  check each batch once).

**Play Mode focus (2.84).** The Play Mode stage became the longest stage of a land (20 to 40 minutes). The same idea,
as a hint the land script may use: `engines.<x>.play.focus`.

```json
{ "play": { "focus": { "map": [ { "match": "^Assets/Scripts/([A-Za-z]+)/", "filter": "Game.PlayTests.$1" } ],
                       "smoke": "Game.PlayTests.Smoke", "join": ";" } } }
```

When every path the batch changes (the same list the rules focus reads: the batch as it would land, against the target)
matches a `map` entry, the land command gets `STUDIO_PLAY_MODE=focus` and `STUDIO_PLAY_FILTER` with the matching
entries' filters plus `smoke`, de-duplicated, joined by `join` (default `;`; `$1`..`$9` as in the rules focus). For
Unity it also gets `STUDIO_UNITY_PLAYMODE_ARGS`, set to `-testFilter "<filter>"` (the Unity Test Framework's command-line filter;
UNVERIFIED on a real editor from the harness's side, as the Edit Mode plan is). Otherwise (a path no entry maps, no
`play.focus`, or a full land run with `STUDIO_LAND_FULL=1`) the engine train sets `STUDIO_PLAY_MODE=full` and neither
of the other two. A filter with a character outside letters, digits, space and `_ . ; | ~ = ! ( ) * -` is refused (a
full play stage, said in the train's log), so nothing odd reaches a command line. The retry of a red play stage runs with
the same filter. The `engine.land` event and the train's result carry `playMode` and `playFilter`. **A focused Play
Mode run is a weaker check than a full one**: a change in one system can break another system's scene test, which a
focused run does not run; the daily full land run is the backstop.

**A Play Mode map per panel (2.85).** A UI batch runs the whole Play Mode stage unless every path it changes is
mapped (or ignored). Map each panel's folder and its own shot test to that panel's tests, and keep a short smoke
filter that every focused run adds (made-up names):

```json
{ "play": { "focus": {
  "map": [
    { "match": "^Assets/UI/Panels/([A-Za-z]+)/",                 "filter": "Game.PlayTests.Panels.$1" },
    { "match": "^Assets/Tests/PlayMode/Panels/([A-Za-z]+)Shot",  "filter": "Game.PlayTests.Panels.$1" },
    { "match": "^Assets/UI/Theme/",                              "filter": "Game.PlayTests.Panels" }
  ],
  "smoke": "Game.PlayTests.Smoke",
  "ignore": [ "\\.md$", "^docs/" ],
  "skip": [ "^Assets/Sim/" ] } } }
```

A branch that changes `Assets/UI/Panels/Shop/ShopPanel.cs` and its `ShopShotTests.cs` runs
`Game.PlayTests.Panels.Shop;Game.PlayTests.Smoke`; two panels run both filters plus the smoke. A path no entry takes
(`Assets/UI/Hud.cs`) makes the stage full, which is safe, and the train's log line (`play stage in full: ...`) and its
`done` event (`playUnmatched`) name up to five such paths, so the map can be extended. A path that matches `skip` in a
batch with other paths still makes it full (2.84's rule); a path in `ignore` joins a focused batch. To check a map
without a train (read-only; nothing is queued or run):

```bash
npm run engine -- play-plan --branch feat/shop-panel        # the branch's changes since it left the target
npm run engine -- play-plan --paths Assets/UI/Hud.cs,README.md [--json]
```

**Play Mode skip (2.84).** `play.focus.skip`: a list of regexes. When every path the batch changes (after `ignore`)
matches one, the land command gets `STUDIO_PLAY_MODE=skip` and no filter: a pure port of rules code, judged by its
.NET and Edit Mode tests. **What it gives up**: a skipped batch runs no Play Mode test at all, so a rules change that
breaks a scene, a prefab or a runtime script that reads those rules lands unseen until the next full land run. Never on
a full land run (`STUDIO_LAND_FULL=1`), which is the backstop: keep it daily. `engine.land` says `playMode: 'skip'`; the
scorecard's Play stage line counts skipped runs.

**A mixed batch (2.99).** Paths that match `skip` need no Play Mode of their own. If every other path matches a `map`
entry, the stage is `focus` with those filters plus `smoke`; the why line reads "12 changed path(s) mapped by
play.focus, 30 more need no Play Mode (play.focus.skip)". One path that matches neither sends the stage to full.

**View-only work and unmatched paths (3.10).** A lane that only adds a model or a texture matches no map entry, so
the stage ran in full (about 90 minutes). Two settings in `play.focus` send such paths to the smoke filter
(`play.focus.smoke`) instead. Everything else stays as it was.

| List | What a changed path in it does |
|---|---|
| `map` | selects the Play Mode filter of its entry |
| `skip` | needs no Play Mode; all paths in it means no run at all |
| `ignore` | is left out of the decision; all paths in it means the smoke alone |
| `view` (3.10) | selects the smoke filter, whatever `unmatched` says (models, textures, materials, shaders, docs) |
| `unmatched` (3.10) | what a path in none of the lists does: `"smoke"` (default: the smoke filter with the mapped filters; the path is recorded as a gap for the map, and Play's remainder runs after the landing with two-phase `postPlay "rest"` and in the daily full run) or `"full"` (the full stage, the default before the 2026-12 overhaul) |

A batch of only view or unmatched paths runs the smoke alone; mixed with mapped paths it runs the mapped filters plus
the smoke. With no usable `play.focus.smoke` the stage stays full and the log says why. The log line names how many
paths went to the smoke, with up to five. `laneClass` and the land-parts split ask `playSelection`, so a view-only lane
counts as a focus lane (it needs the smoke, not the full run). A studio that sets neither gets today's behaviour.
Paths that went to the smoke because they were unmatched are still recorded as gaps.

`npm run engine -- play-map [--engine <x>] [--apply]` prints the recorded gaps of the last 7 days with the full runs
(and minutes, when `play.times` keeps them) each folder cost. `--apply` writes `studio-proposals/play-map-<x>.json`
with the folders the rules tests already judge, as `skip` entries. A map entry needs a filter only a person knows, so it
is listed and not written. `studio/game.json` is never edited: commit the proposal in a lane to land it.

**What a land script should honour.** Every variable the harness sets for the land command (all optional to use):

| Variable | What to do with it |
| --- | --- |
| `STUDIO_RULES_GREEN` | `1`: the rules check passed on exactly this batch and target; the script may skip its own copy of those tests. 2.96: also any group whose tree as it would land has a kept whole rules pass (same command and inputs), for example after a land search dropped a lane. |
| `STUDIO_RULES_MODE` | `focus` or `full`: how that green was reached; after a `focus` green the script may still run the full rules tests. 2.95: shards without `rules.shards.rest` are `focus`. |
| `STUDIO_LAND_FULL` | `1`: the daily full run; skip nothing, ignore every shortcut. |
| `STUDIO_LAND_PART` | (2.98, only with `STUDIO_LAND_FULL=1` and `engines.<x>.fullLand.parts`) the name of the part of the full run to run now, for example `edit` or `play-a`. The script decides what a name runs; together the parts must run every test. Unset: run everything. |
| `STUDIO_UNITY_EDITMODE_ARGS` | Edit Mode arguments to add after the .NET tests passed (`SKIP`: no Edit Mode run needed). Unset on a full run. |
| `STUDIO_PLAY_MODE` | `full`, `focus` or `skip`: run every Play Mode test, only the filter, or none. |
| `STUDIO_PLAY_FILTER` | With `focus`: the Play Mode test filter (`;`-joined). |
| `STUDIO_UNITY_PLAYMODE_ARGS` | For Unity: `-testFilter "<filter>"` to add to the Play Mode start, as is (focus, or a retry's failed tests). |
| `STUDIO_LAND_ONLY` | `compile`: merge the sources into the gate worktree, compile, exit 0 (compiles) or non-zero with the compiler's error lines; land nothing, and put the worktree back. |
| `STUDIO_LAND_RETRY` | `1`: this run repeats a red one; the branches are the same. |
| `STUDIO_LAND_RETRY_STAGE` | The stage that was red (`play`, `edit`, ...). |
| `STUDIO_LAND_RETRY_TESTS` | The failed tests' full names joined by `;`: re-run just those on the merged tree; land if they pass. |
| `STUDIO_LAND_RETRY_TESTS_EDIT` | 2.99: the same names when they came from the Edit Mode stage (unset when none did). |
| `STUDIO_LAND_RETRY_TESTS_PLAY` | 2.99: the same names when they came from the Play Mode stage (unset when none did). |
| `STUDIO_LAND_RESULT` | A file to write the stage report to (`stages`/`gates`, and a `failures` list of test full names). |
| `STUDIO_LAND_PROBE` | `1` (2.86): land nothing. Merge the branch(es) given (for the target alone: a ref at the target's own tip), run the tests (with `STUDIO_LAND_RETRY_TESTS`: only those; with `STUDIO_LAND_FULL=1`: all), put the worktree back; exit 0 green, 1 red. Print `[land-probe] honoured` so the train may run its by-name steps on lanes. |
| `STUDIO_LAND_KNOWN_RED` | (2.86, only with `engines.<x>.knownRedHours`) listed flaky tests a probe found red on the target alone, joined by `;`: a script may leave them out of its verdict and land when nothing else is red. |
| `STUDIO_LAND_VERIFIED` | (3.10, only with `engines.<x>.landAhead`) a tree id: a land run on the second gate passed exactly this tree. When the one ref given has that tree and the target is under it, fast-forward and land it without the test stages, and print `[land-verified] honoured`; otherwise ignore it (docs/LAND-AHEAD.md). |

```bash
npm run engine -- rules show                         # the command, where it comes from, env names, paths, focus
npm run engine -- rules --ref unity/my-branch        # run it on one branch or commit (a porter's own check)
npm run engine -- rules --ref unity/my-branch --full # the full command even when focus would apply
npm run engine -- rules --ref unity/my-branch --fresh # ignore kept results
```

## The engine train from 2.83: who lands with whom, and who is blamed

Eight changes, each from a crew's 26 hours on the train (`harness/unity-train.mjs`, `qa/selftest-283b.mjs`).

- **A branch that lands alone.** `npm run task -- done <ID> --train --alone`, or `npm run task -- alone <ID> on|off`
  at any time before it lands. The train takes the lanes queued before it as one batch, then gives the marked branch a
  land run of its own. Use it for a switch-over (the step that makes the engine's own code the live one): a red run then
  names one change.
- **One more run before blame.** When the first red stage of a land run is one that fails under load, the same batch
  is run once more before anyone is searched for. Which stages: `engines.<x>.retryStages` (a list) or
  `STUDIO_ENGINE_RETRY_STAGES=play,build`; Unity's default is `play`; `off` turns it off. A batch that passes the
  second time lands, and the run is recorded as flaky (`task.train.unity.flaky`, with the stage and the failing test).
- **Blame by evidence.** After a red run the failing test's name is read from the land's output and its class is
  looked up in what each lane changes. When exactly one lane touches it, the batch is run without that lane: green, and
  the rest lands on that one run while the lane is handed back with the evidence (cause `evidence`); red, and the
  search by land runs goes on as before. A compile error names no test: then the file the compiler names
  (`Assets/Tests/Foo.cs(12,5): error CS0117`) is the evidence, and the one lane that changes it is run without.
  `STUDIO_ENGINE_BLAME_EVIDENCE=off` turns it off.
  2.84: when the class names no single lane, the failing test's namespace (its full name less class and method) is
  the evidence: the one lane that changes a test file (`*Tests.cs`, or a path with `/Tests/`) declaring that
  namespace, or a file named after the test's class. Still exactly one lane, or the search by land runs. The
  `evidence` event and the hand-back name the tests (up to five), the suspect, the files and the red stage; a `bisect`
  event says which tests were red.
- **Test names from the results files (2.84).** A land script that writes NUnit XML and prints only a summary names no
  test in its output. `engines.<x>.results` lists the result files it leaves (relative to the gate worktree, or
  absolute; `*` within one path segment); for Unity the default is `TestResults*.xml`, `Logs/*results*.xml` and
  `artifacts/*.xml` in the gate worktree. After a red run the newest of them (20 files, 20 MB at most) that were
  written after the run started are read: every `<test-case>` with `result="Failed"` or `result="Error"`. A
  `"failures"` list in the stage report (`STUDIO_LAND_RESULT`) counts too.
- **The engine's own logs (2.92).** `engines.<x>.logs` lists the engine's log files the land run leaves (the editor's
  log, say), found the same way as `results` (no default). After a red run, those written after the run started are
  read (their last 4 MB in all) with the run's own output, for compiler error lines (`Path/File.cs(12,5): error
  CS0234: ...`, either slash). When each file they name is added or changed by exactly one branch of the batch, and
  not every branch is named, those branches are handed back at once (cause `compile`, with the compiler's lines) and the
  rest run again as the next round, with no halving search. A file no branch changed (a branch deleted what another
  file uses), a file two branches change (they may only clash together), or every branch named: the search as before.
  Example: `"logs": ["Logs/Editor.log"]`.
- **Retry only what failed (2.84).** When the red stage is a retry stage and the failing tests are known, the retry is
  told to re-run only those: `STUDIO_LAND_RETRY=1`, `STUDIO_LAND_RETRY_STAGE`, `STUDIO_LAND_RETRY_TESTS` (names joined
  by `;`) and, for a Unity play stage, `STUDIO_UNITY_PLAYMODE_ARGS=-testFilter "<names>"` in place of any focus filter.
  A script that ignores them runs everything again, as before. A name with a character outside the Play Mode filter's
  safe set (a parameterized case's comma or quote), or more than 50 names: the whole land runs again.
  `engines.<x>.flakyTests` (full names, or prefixes ending in `*`): a red run whose ONLY failures are on that list is
  retried the same way whatever its stage. The `flaky` event carries the tests; the scorecard counts them.
- **Compile first (2.84).** `engines.<x>.compileFirst: true`: before a group's land run the train runs the same land
  command once more with `STUDIO_LAND_ONLY=compile` (2.85: and only what a compile needs: never `STUDIO_LAND_FULL`,
  `STUDIO_RULES_GREEN`/`STUDIO_RULES_MODE`, the retry variables, a Play Mode filter or an Edit Mode plan;
  `STUDIO_PLAY_MODE` is still passed), up to
  `engines.<x>.compileTimeoutMin` (10) minutes. A red compile is handled as a red land run (the compiler's file names
  the lane) and costs minutes, not a land run; a green one goes on to the land run, whose stage report then begins with
  `compile`. Events `task.train.<x>.compile` (pass/red, seconds; a pass says "compile check passed in N s; the land run
  starts now", and so does the train's `now` line). A script that answers with an error or a not-run code,
  or lands the branches anyway, is noted once (`compile` event, status `ignored`) and not asked again by that train.
  Not run again for a group, or a lone lane, that already compiled in this train, nor before a retry.
- **A land killed from outside (2.84, B-130).** An exit code in `engines.<x>.killedExits` (default `[1073807364,
  3221225786]`: 0x40010004, a Windows reboot, and 0xC000013A) or a SIGKILL/SIGTERM the harness did not send by a time-out
  is status `killed`. The train tries it once more after `STUDIO_ENGINE_KILLED_RETRY_SEC` (60) seconds
  (`task.train.<x>.killed_retry`); a second kill ends the train with the lanes still queued and nobody handed back. When
  `.studio/train/<x>-cancel.json` names the train (a person's cancel), nothing is retried: the lanes stay queued and a
  `task.train.<x>.cancelled` event is written. The train only reads that file.
- **The suspect first (2.85).** Before 2.85 a lane was run without only when one rule alone (the class, then the
  namespace) tied exactly one lane to EVERY failing test. Now every rule counts at once (`tiesOf`): the class, the
  namespace, the class file less `Tests` (`ShopTests`: `Shop.cs`), and the test's assembly folder (the folder of the
  `.asmdef` above the test's file, at the target or at the lane's head; without one, the file's own folder); a lane tied
  to only some of the tests counts. One lane tied: the next land run is the batch without it (the innocent land at once;
  the lane is handed back with the failing names). Two or more: the untied lanes land first, apart from them, and only
  the tied ones are searched. Neither: the search by land runs. The plan is in the log (`blame plan: ...`) and in
  `task.train.<x>.blame` (meta `plan`: `without`, `apart` or `bisect`, the suspect or the tied lanes, the next lanes).
- **No repeat of an unchanged red (2.85).** Each hand-back is recorded in `.studio/train/<x>-handbacks.json` (the
  branch's head, the reason, the failing tests and their files, the conflict or compile files, the target's tip). The
  engine queue path (`task done --train`) refuses a branch whose every commit since that red is a merge of the target
  and whose target changed none of those files (with no file named: has not moved): "nothing changed since train
  <id> handed <branch> back for <reason>: the same red would repeat". `--again` queues it anyway
  (`task.train.<x>.requeued_unchanged`). A landing clears the record.
- **No blame by elimination.** A lane that the search by land runs leaves over ("everything before it was green") is
  run by itself before it is handed back. If it passes, it lands and nobody is handed back. 2.86: when the red names its
  tests, that run is by name (minutes, see below).
- **Handed back means out.** A lane the train hands back leaves the train's record at once, so `task start` on its
  fix works while the train is still landing the rest.
- **A full land run once a day.** Every `engines.<x>.fullLandHours` hours (default 24, `STUDIO_ENGINE_FULL_LAND_HOURS`,
  `off` for never), counted from the last full pass, the target is run alone with `STUDIO_LAND_FULL=1` and none of the
  shortcuts: no `STUDIO_RULES_GREEN`, no `STUDIO_UNITY_EDITMODE_ARGS`. A land script that skips work on those variables
  should run everything when it sees `STUDIO_LAND_FULL=1`. It never carries a branch and is never a retry, bisect or
  confirm step: the land command gets a ref at the target's tip as its branch and `STUDIO_LAND_PROBE=1` (land nothing).
  The state is `.studio/engine/<engine>-full-land.json`; with no record the clock starts at the first train. The
  train's `now` line, `train status` and one `task.train.<x>.full_land` event say when it runs ("the daily full run,
  part edit: ... expect about N min"); `engine.land` has `meta.full: true` (and `meta.part`).
- **2.98: in parts, each a fresh process.** `engines.<x>.fullLand`: `{ "parts": ["edit", "play-a"], "partTimeoutMin":
  60, "backoffHours": 12 }`. With `parts` the full run is one land run per part, in order, each told
  `STUDIO_LAND_PART=<name>`, each with its own time limit (`partTimeoutMin`, default 60) and sampled under its own kind
  (`land ... part-<name>`, so the memory floor of each part is its own). Without `parts` it is one run of everything
  (the engine's `timeoutMin`, or `partTimeoutMin` when set). A part that passed on the target's tree is not run again;
  a full pass is every part green on one tree. A run cut short goes on with the missing parts while the target has not
  moved. A red part ends the run as a red full run does (below).
- **2.98: it backs off, never loops.** A part that hits its time limit, or ends with no test result (an error, not
  run, killed), is a try: the next try is not before `backoffHours` (default 12). The record keeps every try (time,
  part, minutes, outcome); `train status` and `engine rules show` print "Daily full land run: the next try is not
  before ... (why)" and the parts green so far. A train with nothing to do says why the full run did not start.
- **When it runs (3.30).** Never ahead of a waiting lane, overdue or not, unless the studio names a quiet window:
  past `engines.<x>.fullLandMaxHours` (default twice `fullLandHours`) it pages once (a `full_land` event that says to set
  `engines.<x>.fullLandWhen`; there is no command to start it by hand) and waits. `fullLandWhen` is `"idle"` (default) or
  `"HH:MM-HH:MM"` in the studio's zone (`STUDIO_TZ`). Idle: with an empty queue, once nothing was handed in for 30 minutes,
  it runs every missing part (the Line Producer starts a train for it). A window: inside it a due run starts at the start of
  a train, lanes waiting or not, whole; the lanes stay queued and the same train takes them after it (their rules check runs
  its own stage if the full run moved the target). It starts only if the stored usual time fits before the window closes (or
  none is on record); otherwise a `full_land` warn says once per window "the usual N min do not fit before HH:MM". Outside
  the window it follows the idle rule. Its start event and `train status` say the usual minutes; a lane handed in while it
  runs is queued, the run is not stopped, and `train status` says when it should end. `train cancel` ends it like any train.
  Never while it backs off. When the full rules run is owed too, it goes first. `fullLandNow` in `harness/unity-train.mjs`
  answers "would a full run start now, and why not".
- **The target's own red in the full run (2.85).** A full run is the one run that sees every test, so it also sees
  what the target already fails. From 2.86 it runs on the target alone, so every failing test it names is the
  target's own: the names go to `.studio/train/<x>-full-baseline.json` (`{ at, target, failing, source }`) and the
  full-run clock counts as served. `engine.full_red_on_target` (warn, to the director) names the tests and asks for a
  fix task, once per set of names. A baseline name is never counted against a branch in an ordinary land run. A green
  full run, or a red one that went on past its first red stage without a baseline name, clears it
  (`engine.full_baseline_cleared`). `train status` shows "Known red on the target in the full run: N test(s)".
- **A red full run names the lanes landed since the last green one (3.41, `STUDIO_FULL_RED_LANES`, on by default since 3.5.0;
  `=off` is the escape hatch until it is removed).**
  It is for tests the normal trains do not run (slow tests kept for the full run, or tests a focus run leaves out).
  With the switch on, the full-land record (`.studio/engine/<x>-full-land.json`) also keeps each landing
  since the last green full run (task, agent, the target's head after it, when) and the last red full run's tests and
  fix task. When the full run, or any run of the target alone, is red, the fix task's hand-off, `target_red_task` and
  `engine.full_red_on_target` list those lanes, newest first. For each failing class they name the lanes that changed
  it or its folder (the same evidence rules as blame). When no lane is tied, they list them all and say nothing
  narrows it. It still says "no branch is blamed by this run": the list says who to ask, not who is at fault.
  While lanes landed since the last green full run, a test the last full run found red is never "already red".
  `knownRedHours` does not name it in `STUDIO_LAND_KNOWN_RED`, and `STUDIO_BASE_RED` does not lift a hold on it.
  Each time this happens, a `task.train.<x>.full_red_kept` event says which tests and why. Only a full run that is
  green on the test clears this. Closing the fix task does not. Closing it makes the next full run owed at once,
  without waiting `fullLandHours`. Off: as before.
- **A red on listed flaky tests is not a branch's fault (2.86).** When every failing test of a red run is on
  `flakyTests`, the failing tests are run again by name up to `engines.<x>.flakyRetries` times (default 2, 0 to 5;
  `task.train.<x>.retry`, meta `n`); a pass on any retry lands the batch (`task.train.<x>.flaky`). Still red: the same
  tests run on the target alone, with no branch (a probe: the retry's variables plus `STUDIO_LAND_PROBE=1`, the branch
  a ref at the target's tip; `task.train.<x>.probe`). Red there too: the target is red. Nobody is handed back, nothing
  counts against a task; the round's lanes stay queued (marked `waitTarget` in place, not re-queued) and wait until the
  target moves (`task.train.<x>.waiting_target`; `train status` lists them); one `engine.red_on_target` (to the
  planner, once per tests and target tip) asks for a fix task. A later train red on tests a probe already found red on
  the same tip goes there at once, without retries. Green on the target: blame goes on as below. A probe that cannot
  tell (an error, a refusal, names not safe on a command line) is not a verdict: blame goes on. A land script that
  does not know `STUDIO_LAND_PROBE` gets a branch that is the target itself, so landing it merges nothing; if that
  script commits its own record of the run, the result still counts (2.86.1, below).
- **A retry by name lands only a tested tree (3.40, `STUDIO_RETRY_SAME_TREE`, on by default since 3.5.0; `=off` is the
  escape hatch until it is removed).** A retry after a red
  runs only the failing tests by name and lands. With the switch on, each complete land run of a train
  records the tree it tested (the target plus the lanes, merged as the land command gets them). A step that would land
  by name (the stage retry, the flaky retry, the quiet time-out retry, a known-red run with names) lands only when it
  would land that same tree. A target that moved only in paths under `rules.ignore` still counts as the same tree:
  this trusts `rules.ignore` exactly as the rules check does. A lane's head must be the one tested, even when it
  moved only under `rules.ignore`. When the target moved elsewhere, a lane's head changed, or no tree is on record, the
  step is a complete land run instead; the log and `task.train.<x>.retry_complete` say why in one line. The record is kept
  in the train only: it never makes a tree green for anything else. Off: as before.
- **A train's own hold lifts when the target alone is red (3.40, `STUDIO_BASE_RED`, on by default since 3.5.0; `=off` is the
  escape hatch until it is removed).** With
  the switch on, a lane the train holds because its own test is red with the batch keeps that test's name on
  its hold. When a run of the target alone at its current head is red on tests (the check before blame, a probe, a
  probe recorded at this head, the daily full run), every such train hold whose tests are all among them is lifted:
  one `task.train.release` per lane says "the test is red on <target> alone (fix task <id>)", and the lane is queued as
  before the hold. A person's or a decision's hold is never touched, nor a hold with a test green on the target. A
  lifted lane is not landed by the lift: it goes through a whole train. Off: holds stay until a person lifts them.
- **Tests known red on the target (2.86, off by default).** With `engines.<x>.knownRedHours` above 0 (the studio's
  choice, in its protected game file), the names of listed flaky tests that a probe found red on the target alone in
  that many hours go to the land script in `STUDIO_LAND_KNOWN_RED`; a script that honours it lands the batch when
  nothing else is red. Each use is a `task.train.<x>.known_red` event naming the tests and the probe that proved them.
  After a probe found the target red, the train tries one more run by name with them named before it waits for the
  target. Never a test that is not on `flakyTests`; nothing is ever left out by the harness itself.
- **The flake record (2.86).** `.studio/train/<x>-flakes.json` keeps, per listed flaky test, the outcome of its
  last 20 land runs, none older than 7 days (a run counts when its result for the test is known: it failed, or the run
  passed with it in: a full Play Mode stage, a full run, a retry or probe that named it), and the last probe on the
  target. `train status` says "<test> red in R of the last N land runs (last red 23 Nov): fix it or it will keep costing
  runs" while one run in the window is red; a test with none is not listed. The code is `harness/engine-flakes.mjs`; the
  file of 3.0 and older (counts for ever) is read as a window that starts at its last red when that is inside 7 days.
- **The green record (2.86).** `.studio/train/<x>-green.json` (200 at most) keeps the trees of runs of the target alone
  that passed (tree, target tip, kind: a probe of which tests, or the full run). The same run on the same target is not
  run again (`task.train.<x>.green_reused`, and the log says so). A landing run is not looked up: once it passes, the
  target moves, so the same tree on the same target cannot come back.
- **One plan for the order of steps (2.86).** `nextStep` in `harness/unity-train.mjs` is pure: from a round's lanes,
  its results so far and the evidence ties it returns the next step (retry, probe, known-red run, wait for the target,
  without, apart, bisect, confirm, hand back, next round), each with its kind of run (`complete` or `name`) and whether
  a pass lands. `npm run engine -- bisect-plan --lanes A,B,C,D --red B [--flaky] [--target-red] [--pass-on-retry N]
  [--tied A] [--complete] [--no-names] [--land-min 60] [--name-min 5]` prints the steps for made-up outcomes, each with
  its kind of run and minutes, and the total.
- **The search by name (2.86).** When a red land run names its failing tests (safe on a command line, 50 at most) and
  the land script honours `STUDIO_LAND_PROBE`, every narrowing step (the suspect's `without` and `apart`, the prefix
  search) and the confirm run run only those tests on that step's merged tree, with `STUDIO_LAND_PROBE=1` and the retry
  variables: minutes, not an hour, and they land nothing. The log line of each says "by name: N test(s), does not land".
  A lane is handed back on the same proof as before (red with it, green without it, on the same target; red by itself).
  Then ONE complete land run of the survivors lands them; if it is red on other tests, the search starts again from that
  red. When the red names no test (a compile error, a time-out, a crash, no results), or the script has not shown that
  it honours `STUDIO_LAND_PROBE`, every step is a complete land run and a green one lands, as before. The script shows
  it by printing a line `[land-probe] honoured` (or `"probe": true` in its stage report) in a run told
  `STUDIO_LAND_PROBE=1` (a probe or the full run; kept in `.studio/train/<x>-probe.json`), or the owner sets
  `engines.<x>.landProbe: true`. A by-name step on lanes gives the script the lanes' branches (or an integration
  branch): a script that ignored the variable could land them, which is why it must have said so first.
- **One compile per tree: `run.skipCompile`.** A land run whose exact tree, engine version and defines compiled green
  within 6 hours (`.studio/engine/<x>-compiled.json`, harness/compile-reuse.mjs) gets `"skipCompile": true` under `run`
  in `STUDIO_ENGINE_TUNE`, only once the script's `[land-contract]` echo lists `run.skipCompile`; off:
  `engines.<x>.compileReuse: false`.
- **By-name runs (2.99): the contract.** A by-name run gets `STUDIO_LAND_PROBE=1`, `STUDIO_LAND_RETRY=1`,
  `STUDIO_LAND_RETRY_STAGE` (the first red stage), `STUDIO_LAND_RETRY_TESTS` and, per stage,
  `STUDIO_LAND_RETRY_TESTS_EDIT` / `STUDIO_LAND_RETRY_TESTS_PLAY`. It runs only that stage. When the names came from the
  Edit Mode stage it gets `STUDIO_PLAY_MODE=skip` and no play filter; when they came from Edit or Play Mode it gets
  `STUDIO_RULES_GREEN=1` (`STUDIO_RULES_MODE=full`): the rules tests need no run in a run that lands nothing. The run
  report does not say which test failed in which stage, so names from two red stages go to both variables and the play
  stage runs with them. A filter that matches no test is an answer (nothing ran: exit 0, or 1 when the script counts
  "no test ran" as red), never a reason to run the whole stage. The harness cannot make a script honour the filter,
  so it refuses to pay for one that does not: a by-name run is ended after `engines.<x>.byNameMin` minutes (default
  20), the event `task.train.<x>.by_name_cut` says "the by-name run was cut after N min", and the train goes on with
  complete land runs (the land run without the suspect first). A cut run never starts a halving search.
  When every failing test is declared only in the suspect lane's own files (its class is not in the tree of the batch
  without it), no by-name run is tried: it could find none of them. The land run without the lane goes at once and
  the blame event says "the failing tests are the lane's own new tests".
  3.40: a run told `STUDIO_LAND_PROBE=1` (a probe, a by-name step, the target alone) is logged and sent as
  `engine.land` "probe passed (nothing landed)" with `meta.probe: true`; "passed and landed" is said only for a run
  whose target moved. A by-name *landing* retry (the train's retry of a red stage's failed tests, which lands on green)
  proves nothing when its stage report shows the named stage(s) ran no test (status `skipped`, or `"total": 0` on the
  stage): the run counts as red on the same names, nothing is closed, and the search goes on, with one
  `task.train.<x>.empty_retry` event. If the land script landed anyway, the train stops as for a probe that moved the
  target (nobody blamed, the lanes stay queued) and the event is blocked: the script's fault, a person must look. A
  probe that ran no test keeps its answer (for a search step: the failing tests are not in that subset).
- **When a run that must land nothing moves the target (2.86, 2.86.1).** After every run told `STUDIO_LAND_PROBE=1`
  the train compares the target's tip with the one before.
  - *A run of the target alone* (the daily full run, the probe of a flaky test) carries no branch, so a moved tip
    cannot be a landing: a land script that commits its own record of every run moves it. The run's result stands for
    the tip that was run, and one warning says so (`task.train.<x>.target_moved_alone`). 2.86.0 threw such a run away.
  - *A by-name step that carries a branch* and moves the target has landed something it should not have: the run
    counts as an error, the train stops at once, nobody is blamed, the round's lanes stay queued,
    `task.train.<x>.probe_moved_target` (blocked, to the producer) says what moved, and `.studio/train/<x>-probe.json`
    is marked revoked, so by-name steps are off for that engine until a person removes the file. A lane that the run
    did land is closed by the next train (it is already in the target).
  A land script that honours `STUDIO_LAND_PROBE=1` writes nothing to the target on such a run, its own records
  included: lanes that wait for the target to move are otherwise run again after every record commit.
- **Branches that land alone by path (2.86).** `engines.<x>.batchAlone`: a list of regexes over changed paths (for
  example long Play Mode scenario tests). A queued branch that changes a matching path lands alone, as `--alone` does,
  and the batch line says which path.
- **The owner's own Edit Mode arguments.** `engines.unity.editModeArgs` (a string, for example
  `-testCategory "!Slow"`) is passed as `STUDIO_UNITY_EDITMODE_ARGS` in place of the harness's plan. Not on a full run.
- **The land script that runs.** When the land command names a script inside another worktree of the engine repo and
  that copy differs from the target branch's, the train says so (`task.train.unity.land_script`): a landed change to
  the script changes nothing until that copy is updated.

Around the train:

- **Two repositories, one task.** When the merge train lands a task's studio half while its engine branch still has
  commits the engine's target lacks, the task stays open (`task.half_landed`) and the branch is queued for the engine
  train. It closes when that lands.
- **Shared input files.** `engines.<x>.rules.share` (a list of folders, for example `["Rules~/packs"]`): files a lane
  adds there, named by their content, are copied into the engine folder when the lane is queued, so the rules check
  and the land run find them. Existing files are never overwritten.
- **Cleanup.** A landed lane's engine worktree (`.lanes/engine/<task>`) is removed (`STUDIO_ENGINE_LANE_CLEAN=off`
  keeps it; a worktree with uncommitted files is always kept). `engines.<x>.builds` = `{ "dir": "<absolute folder>",
  "keep": 3, "pattern": "gate-*" }` keeps the newest build folders and writes `LATEST.txt` with the newest one's
  path (`STUDIO_ENGINE_KEEP_BUILDS`; docs/ENGINE-TRACKS.md has the rules it refuses by). `npm run lanes -- prune` covers engine lanes; `node harness/engine-clean.mjs lanes|builds`
  runs either by hand.
- `node harness/unity-train.mjs queue --task <ID> [--engine x] [--branch b] [--alone]` queues a branch without closing
  a task; `npm run task -- train dequeue <ID>` takes one out.

### The playtest build and "Systems ON" (2.95)

**The contract for a land script:** after a green land run that built a player, write the built executable's path as
`gates.build.output` in the land result (the file named in `STUDIO_LAND_RESULT`), with `gates.build.status` and the
`commit` the land run made. The harness keeps that path in `.studio/engine/<x>-land-builds.json`. It only reads the
build folders; `engines.<x>.builds` still prunes them.

`engines.<x>.playtest` keeps the newest playable build in one fixed folder, with a note beside it:

```json
"playtest": { "dir": "D:/Playtest", "exe": "Game.exe", "build": "powershell -File BuildPlayer.ps1 -Out {out}",
  "shortcut": true, "feedback": "Say what you found in the studio chat.", "keep": 3, "nightly": true }
```

- `npm run engine -- playtest [--engine <x>] [--if-moved] [--dry-run] [--json]` (also `npm run playtest:build`)
  takes the newest green land build still on disk. If it is of the target's tip (or the tip moved only in
  `engines.<x>.rules.ignore` paths), it is promoted. If the target moved past it: with `build` set and no engine train
  running, the tip is built (in the engine's `cwd`, holding the train lock and the machine:heavy slot as a land run
  does, `{out}` a new folder in `dir`, `STUDIO_PLAYTEST_COMMIT` the tip). Without `build`, or while a train runs, the
  newest build is promoted and the output says how many landings it is behind, and which.
- Promote copies the build into `<dir>/<date>-<short commit>/` (never over a folder: the owner may be playing it),
  writes `PLAYTEST.md` there and in `dir`, writes the shortcut (`Playtest <Label>.cmd` on Windows, `playtest-<x>.sh`
  elsewhere; the same name every time) in `dir` and on the Desktop (`shortcut: true`), or in the folder given, and
  records `.studio/engine/<x>-playtest.json` and one `engine.playtest` event. The newest `keep` promoted folders stay;
  one in use is left and named.
- `PLAYTEST.md` says what the build is (commit, when built, when the target last moved, how far behind), Systems ON
  with the names on and off, what landed since the previous playtest build, what is known red or open (the target-red
  and full-run lines, flaky tests, tasks the engine train handed back), and the `feedback` line.
- `--if-moved` does nothing when the promoted build is already the newest there is. `nightly: true`: the watchdog's
  once-a-day tick (the digest's) starts `playtest --if-moved` for that engine on its own (log in
  `.studio/engine/<x>-playtest.log`).

`engines.<x>.switches` counts the rule systems switched ON in the engine. It is read from the engine target with git
(nothing is checked out): one file per system matching `files`, its name from `name` (group 1; else the file's name),
on when `on` matches.

```json
"switches": { "files": "Game/Sim/Systems/**/*.switch.cs", "name": "Name\\s*=>\\s*\"(\\w+)\"", "on": "On\\s*=>\\s*true",
  "total": 64, "task": "switch .*\\b{name}\\b" }
```

`npm run score`, `npm run status` and `npm run studio:status` show `Systems ON: 16 of 64` (`total` is the larger of
the planned number and the systems found; the rest are not in the engine yet). `npm run engine -- switches [--engine
<x>] [--json]` lists the systems still off, each with the open task that switches it: by default one whose title has
the word "switch" and the name as a whole word; `task` (a regex with `{name}`) replaces that. Unset: no line, nothing
read. A bad setting shows as one line naming it.


## The engine train from 2.90: compile search, blame by file, checks before queueing

From a studio's day: a batch of three took four land runs (two hours) to find a branch that compiled alone but not with
another, and a test that fails whenever a branch moves a pinned commit was found by a search of land runs twice.

- **The compile search.** When `engines.<x>.quickCheck` is set (the compile a porter's `task done` already runs), a batch of
  two or more branches is compiled as it would land, before the rules check and the land run, in a throwaway checkout of
  the engine repo (the `rules.paths` sparse checkout and `rules.lfs` when set). Red there and green on the target: merged
  prefixes find each branch that does not compile with the ones before it (a few one-minute runs, never a land run). Each
  is handed back at once (cause `compile`) with the compiler's own lines (checkout folder taken out), the branch(es)
  before it that change a file the compiler names, and the fix: once those have landed, bring the target in and fix the
  lines. The rest go on to ONE land run. Red on the target itself: nobody is judged by it. Event
  `task.train.<x>.compile_search`; the train's result has `compile: { runs, left }`. `engines.<x>.compileSearch`: `false`
  turns it off; a command string uses that command instead of `quickCheck`. The time limit is `quickCheckTimeoutMin` (30).
  Example: `"quickCheck": "dotnet build tools/SimTests --nologo"` alone is enough. Unlike `compileFirst` (the land
  command with `STUDIO_LAND_ONLY=compile`, once per group), it needs nothing from the land script.
- **The compile search at the queue door (2.92).** With the compile search on, `task done --train` compiles the branch
  merged with the target before it is queued. Red there: not queued, with the compiler's lines (a merge that
  conflicts: not queued, with the files). Then the target, the untagged branches queued ahead of it (not those that land
  alone or wait for the target) and the branch: red although the branch alone compiled, the same search names the
  queued branch(es) it does not compile with. The branch is still queued (a refusal would send the porter away from
  work that only needs the other branch to land first, and a hand-back counts toward the watchdog's park); the porter
  reads which branch, the compiler's lines and what to do, and the queue entry keeps the clash. A train leaves it out of
  a batch with that branch (event `task.train.<x>.deferred`) and checks it again once that branch has landed or left the
  queue (the compile search then runs even on a batch of one). At most `STUDIO_QUEUE_COMPILE_RUNS` (6) compile runs for
  this second step and `STUDIO_QUEUE_COMPILE_MIN` (10) minutes in all; a bound reached, a command that cannot run or a
  time-out queues the branch as before, with one line saying so. One `task.train.<x>.queue_compile` event per verdict
  (`meta.verdict`: pass, red, conflict, clash, unfinished, not-run). It takes no machine slot, as the train's search.
- **Compiled with the queue before it is queued (3.1, `harness/queue-compile.mjs`).** `engines.<x>.queueCompile`
  (default: on when `quickCheck` or a `compileSearch` command is set; `false` keeps the 2.92 road above). After the
  branch compiles on the target, the target, the branches queued ahead (as above) and the branch are merged as a train
  merges them (`merge.union` and `merge.newer` included) and compiled ONCE. Green: queued. Red, and the queued branches
  compile without it: the branch is NOT queued. The porter reads the queued branch it meets (the ones that change a file
  the compiler names are tried first, then a bisect of the queued set, at most `engines.<x>.queueCompileMaxMin` (10)
  minutes; cut short, the message says so and lists the branches it may be), the compiler's lines and what to do. A
  branch that conflicts with a queued branch is refused the same way, naming it and the files. Never judged, and queued
  as before with one line saying why: no compile command (with `queueCompile: true`), a compile that could not run or
  timed out, or queued branches that do not compile together without it. A branch already queued is never blamed here.
  Event `queue_compile` with `meta.verdict` pass, clash, conflict or not-judged, and `meta.cause: "queue-compile"` on a
  refusal. Cost per hand-in: 2 compiles when it goes in (the branch on the target, then with the queue); on a clash 3
  plus about log2(queued) for the search. Each compile's limit is `quickCheckTimeoutMin`; the door's own
  `STUDIO_QUEUE_COMPILE_MIN` bounds the first three.
  After a train lands a branch, a detached child compiles the waiting branches (untagged, not alone) together on the new
  target, with the train's compile search; each branch left is the newest of a set that does not compile: it leaves the
  queue and is handed back (`cause: queue-compile`, event `task.train.<x>.dropped` with `meta.check: "queue-compile"`; not
  counted toward the train's hand-back limit). It never hands back while a train runs. `train status` shows it running
  or what it took out. Every result is kept by tree and command (`.studio/engine/<x>-compiled.json`): the train's
  compile search finds a tree the door compiled green and does not compile it again ("recorded green"), and with
  `compileFirst` a tree the land command already compiled green on that tip is not compiled again (event `compile`,
  `meta.status: "reused"`). A green of `quickCheck` never stands in for the land command's own compile.
- **A lane's own tests run with the queue at hand-in (3.30).** `engines.<x>.queueTests`: `"off"` (default), `"edit"` or
  `"play"`. When on, after the combined compile passed and only when the lane's diff adds or changes test files (a
  `tests/` or `Tests/` folder, `*.test.*`, `*Tests.<ext>`), the classes those files declare run by name (`rules.byName`;
  `"play"` also through the land script's by-name probe, `STUDIO_LAND_PROBE=1`, once it honours that) on the target +
  the lanes queued ahead + the lane, within `queueCompileMaxMin`, under the machine:heavy slot. Red: once more on the
  target + the lane alone. Red there too: refused as the lane's own red. Green alone: refused, naming the tests and the
  lanes ahead that change a file the lane changes (else every lane ahead), as candidates, not a verdict. A time-out, no
  by-name runner, a filter that runs no test or any other unknown is not judged: queued as before, said once. Event
  `task.train.<x>.queue_tests` (`meta.verdict` pass, partial, red, own-red, not-run; `tests`, `runs`, `minutes`, `with`, `ran`,
  `notJudged`); `train status` lists the last five verdicts. "pass" means every runner that applies judged the tests green;
  "partial" means one runner did and another judged nothing (`notJudged`: runner, why, and the engine train's stage when
  one was running); "not-run" means none did. All three queue the lane as before; when a later red names a class of a lane
  whose verdict was partial or not-run, the red event carries `meta.doorMissed` (measurement only), and the digest counts both.
- **The hand-in test check judges each class (3.40, `STUDIO_DOOR_V2`, on by default since 3.5.0; `=off` is the escape hatch
  until it is removed).** Off, nothing changes. On:
  - Class names come from declarations only. Comments and strings never give a name. A nested type is covered by its
    outer class. A namespace is part of the name (`Alpha.FeesTests`). The default filter term is the name with a dot
    after it (`FullyQualifiedName~Alpha.FeesTests.`), so it takes only that class's tests. A studio's own
    `rules.byName.each` without `~{test}` gets the bare name. The red ownership in a train matches the same way.
  - `rules.byName.paths` (new, optional): globs of the test files the by-name runner compiles. A class in another file
    is not sent to it. The Play Mode probe gets every class, as before.
  - "pass" only when every class was judged green by a runner that ran it. Otherwise "partial" or "not-run". The message
    lists per runner the classes it judged and those it could not, with why. The event adds `meta.judged`, and each
    `notJudged` entry its `classes`. With `"play"` and the probe off, the classes it should judge are not judged.
  - A by-name run that ran no test says so: "the by-name runner ran no test for <classes>; it may not compile them".
  - With the switch on, a lane that changes a test file with no class in it is no longer refused at hand-in for other
    tests' reds; it is judged by the train. A red whose test names a nested class without its namespace is owned by no
    lane: the train's retry and search judge it, and nothing lands on it.
  - A probe that is off says so. While it is revoked (or, with `"play"`, not yet shown honoured): one line in
    `train status`, one in the digest, and one warn event a day to the overseer (`task.train.<x>.probe_off`). Each says
    since when, why (a revoke now records the two heads and the subject of the commit that moved the target), and how
    many hand-in checks could not judge engine tests since.
  - `npm run engine -- probe on --engine <x> --by <name> --why "<text>"` clears a revoke. A person can, and the overseer
    named in `studio/overseer.json` with `STUDIO_LOCK_OWNER` set to that name. Any other agent shell is refused. It is
    logged as a decision (event `task.train.<x>.probe_on`). The next probe has to show it honours `STUDIO_LAND_PROBE`
    again, as before. When a probe is revoked does not change.
  - `probe on` guards itself. No owner key or signature is asked for. A crew agent, an agent shell with its marker
    variables cleared, and a shell with a task pin are refused. `--why` is required; who, why and when are kept in the
    probe record (`armed`) as well as in the decision log.
  - After `probe on` the probe is on trial. A probe run is a run the harness starts with `STUDIO_LAND_PROBE=1` for
    tests by name: the hand-in check's probe, and the train's by-name runs (steps on lanes, the run of the target alone
    by name, the two steps on two gates). The daily full run and the land run ahead on gate 2 are not probe runs.
  - A probe run ends cleanly when it gives a verdict (green, or red with named tests) inside its time limit, shows it
    honours `STUDIO_LAND_PROBE` (or `landProbe: true`), and the target does not move. A red with named tests is the
    probe working, never a failure. One clean run ends the trial (`armed.passedAt`).
  - A run fails when it gives no verdict: an error, no result line, a ref that could not be made, not shown honoured,
    or the target moved. It hangs when it runs past its time limit (the hand-in's `queueCompileMaxMin`, or a by-name
    step's `byNameMin`). A run that never started (refused, not run, killed from outside, cancelled) counts for nothing.
  - On trial, one failed or hung run turns the probe off by itself. After the trial it takes
    `engines.<x>.play.probeOffAfter` failed or hung runs in a row (default 3, a whole number from 1); a clean run resets
    the count (`armed.inRow`). The record is revoked with `auto: true`, `kind` (`failed` or `hung`), a why that says what
    was seen, and the `armed` block it undoes. One warn event to the overseer (`task.train.<x>.probe_auto_off`), a line
    in the train log when a train runs, and a decision record (`engine probe auto-off`, by `<x>-train`). Nobody is
    blamed: no lane is held, handed back or marked because of it. Only `probe on` by a person or the overseer clears it.
  - To judge engine tests a studio sets `queueTests: "play"`, `rules.byName.paths`, and a land script that honours
    `STUDIO_LAND_PROBE=1` (or `landProbe: true`).
- **A lane's new tests must fail without its change (3.40, `STUDIO_PROVE_TEST`, default off).** A test that passes with
  or without the change it comes with proves nothing about that change. Unset or `off`, nothing changes. `report` or
  `block`: at hand-in, after the by-name runner judged the lane's own tests green:
  - The door finds the test classes the lane adds: declared in its changed test files and declared nowhere on the
    target. Only classes the by-name runner sees (`rules.byName.paths`) are run; the others are named as out of scope.
  - It makes the target plus only the lane's test files (none of its other changes), as a commit on no branch, checks it
    out the way the rules check does, runs those classes by name there, and removes the checkout. It uses what is left
    of `engines.<x>.queueCompileMaxMin`. Cost: one extra checkout and one by-name run per hand-in that adds a class.
  - Red, or not compiling: proven. The message says so, and the `queue_tests` event gets `meta.proved` and `meta.prove`.
  - Green: not proven. `report`: the lane is queued as before; one line in the message ("these new tests also pass
    without the change: ...") and one warn event to the reviewer (`task.train.<x>.unproven_tests`). `block`: the lane
    is refused at hand-in with that message, unless a person or the overseer accepted it for that head:
    `npm run engine -- accept-tests --engine <x> --task <ID> --head <full sha> --by <name> --why "<text>"` (the same as
    `node harness/queue-compile.mjs accept-tests ...`; with `STUDIO_PROVE_TEST` unset the engine command says the switch is off).
    It is logged as a decision and refused for any other agent shell. A new head needs a new acceptance.
  - It could not run (no time left, no checkout, the runner gave no result or ran no test): "not checked", said in the
    message and counted in the digest. It never refuses and is never "proven".
  - The run is evidence about the tests only: it is never a green or a red for the lane, never kept in the rules record
    or the green record, never counts toward its own tests, and never holds a lane. A lane the door refuses is not run.
  - Limits: only added classes are run. A lane that edits an existing test class is not asked to prove it. A lane that
    adds tests and no other change is "not proven" by design (in `block` a person accepts it). Studio (non-engine)
    tasks are not covered. The hand-back facts do not carry the line yet: the message and the event do.
- **The door says each long step before it starts (3.40).** `task done <ID> --train` prints one line before the
  pre-queue checks, the compile with the queue and the lane's own tests with it (what runs, how many lanes are queued
  ahead, its time limit); the first also says the lane is queued only when these checks end. A command ended midway
  queues nothing, as before; the checks, their verdicts and the final line are unchanged.
- **Crowded files named at hand-in (3.30, no setting).** At every hand-in, from refs only: the files the lane changes that
  two or more lanes already queued also change (`merge.union`/`merge.newer` files and `rules.ignore` left out). One
  warn line in the hand-in output and `meta.crowded` (`{ file: [tasks] }`, at most 5) on the `queue_compile`,
  `queue_tests` and `queued` events; `train status` lists the files three or more queued lanes change. It refuses and
  reorders nothing.
- **A failing test tied to the files that explain it.** `engines.<x>.blame`: a list of `{ "test": "<regex on the
  failing test's full name>", "touches": "<path or glob, or a list>", "say": "<what to do>" }`. After a red land run
  (and in the rules check, with `rules.first` too) a failing test an entry matches ties the branches that change a file
  it names: exactly one, and the next run is the batch without it (the 2.83 suspect step, rule `blame`), no halving
  search; it is handed back with the evidence and the `say` line. Several: they go apart from the rest (2.85). An entry
  with a bad regex or a path outside the repo is left out. Example: `"blame": [ { "test": "PinTests\\.", "touches":
  "Rules~/pin.json", "say": "Regenerate the vectors at the new pin in the same branch" } ]`.
- **Blame by the failure's own words (2.96).** An entry may add `"names": "<regex on the failure message, group 1 =
  a name>"` and use `{name}` in `touches`: `{ "test": "DataTests\\.", "names": "data of system (\\w+) differs",
  "touches": ["tools/port/{name}/"], "say": "..." }`. The names the regex reads in the red's output (letters, digits,
  `. _ -`; letter case aside in the paths) name the lanes that change those paths: in the rules check they are left out
  at once, the failing tests run by name without them (no search), and each is put back in batch order: red with it,
  it is handed back; green, it stays. One suspect costs one run. In a land run they are the suspect (one) or the tied
  lanes (several), from the run's last lines. Without a matching `blame` entry, in the rules check: a failing test that
  a system's `rules.focus` filter takes (`map` or `auto`; the reader judges `FullyQualifiedName`, `Name` and
  `ClassName` with `= != ~ !~ & |`, never `Category`) makes the lanes that change that system's files the first
  suspects, when they are fewer than the batch. A wrong suspect costs one run by name, never a hand-back.
- **A red first test is read by its own words, with no setting (2.97).** When `rules.first` is red and no `blame`
  entry names a lane, the failure's lines (the failing names, lines with FAIL, error, differs, expected, and the last
  lines) are read for the lanes' own names: a lane's own names are the folder names and file base names (no extension,
  at least 3 characters) of the paths it changes that no other lane of the batch changes. A lane with one of them as a
  whole word of the failure (letter case aside) is a suspect, and the road above follows: suspects left out at once,
  the first test run without them, each put back in turn (red with it, handed back; green, it stays). No suspect, or
  every lane a suspect: the search by prefixes as before. The log says what was found, e.g. `rules.first is red and
  its failure names Fees, which only feat/b changes (...): trying without T-b first`. A wrong suspect costs one run of
  the first test. A name every test carries (a top folder like `Game`, changed by one lane only) makes a wrong suspect:
  an entry with `test`, `names` and `touches` makes it exact, and `rules show` says which of the two applies. Only
  `rules.first` is read this way: a red of the whole check has many failures and whole runs, where a wrong guess costs
  a full run.
- **Checks before queueing.** `engines.<x>.preQueue`: a list of `{ "touches": "<path or glob, or a list>", "run":
  "<command>", "say": "<what to do>", "timeoutMin": 10, "env": { "<NAME>": "<value>" } }`. 2.93: an entry may also
  have `"titles": ["<regex>", ...]` (case-insensitive, tested against the task's title) for a check on one KIND of
  task. An entry applies when every condition it gives is met; it needs `touches` or `titles`. A bad regex leaves the
  entry out and the command's output says so. The command also gets `STUDIO_TASK_ID` and `STUDIO_TASK_TITLE`. When `task done --train` (or the harness's own queueing)
  queues a branch that changes a matching file (against its merge base with the target), the command runs in a
  throwaway checkout of the branch's head merged with the target's tip (2.92: the branch as it would land; a merge that
  conflicts refuses the queue and names the files, and nothing runs). `STUDIO_LANE_COMMIT` is the branch's head and
  `STUDIO_TARGET_COMMIT` the tip it was merged with (`STUDIO_LANE_DIR` the checkout, `STUDIO_ENGINE_REPO`,
  and `STUDIO_ENGINE_LANE_DIR` the porter's lane folder when it exists; before those, the entry's own `env`, for a
  command that needs what `rules.env` gives the rules check). It exits non-zero: the branch is not queued,
  and the porter reads the command's last 8 lines, the `say` line and the one command to run again. Not run again for a
  head already queued. A command that cannot start (or a checkout that fails) queues the branch with a warning event
  (`task.train.<x>.pre_queue`). The queue keeps the tip it passed on; a train that starts on another tip runs the
  check again on the branch merged with its tip, before the compile search and the rules check, and a failure there
  hands that branch back (cause `pre-queue`) while the rest go on. Example: `"preQueue": [ { "touches": "Rules~/pin.json", "run": "dotnet run --project tools/VectorCheck",
  "say": "Re-record the vectors at the new pin and commit them in this branch." } ]`.
  A ratchet is one more use of it (3.4.0, no new setting): a number that may only go one way for the lanes that
  touch one area. The command measures the number in its checkout (the lane as it would land), reads the same
  number as the target has it committed (`git -C %STUDIO_ENGINE_REPO% show %STUDIO_TARGET_COMMIT%:<report file>`),
  and exits non-zero when the lane's is worse. Lanes that do not touch the entry's `touches` never run it.


## Two land runs at once (2.90, off by default)

One red branch should not hold the whole queue for a halving search of 45-minute runs. With a second gate copy the
train can run two steps of that search at once. Whether to use it is the Line Producer's (or a person's) call; the
harness never switches it by itself.

- **The second gate.** `engines.<x>.gates`: a list; its first entry is the second gate, with its own `land` (and
  `landMany` when used), `cwd` and `gateWorktree` (or `folder`); the engine's own keys stay the first gate. The copy
  needs its own checkout of the engine repo (a detached worktree is enough) and its own editor cache (its own
  `Library` folder for Unity: two editors never share one), and enough disk and RAM for a second editor. A second gate
  with the same worktree and folder as the first is not used. No second gate configured: nothing changes. Example:
  `"gates": [ { "land": "pwsh tools/land.ps1 -Branch {branch} -Gate two", "cwd": "../game-gate-two", "gateWorktree": "../game-gate-two" } ]`.
- **The switch.** `npm run task -- train parallel on|off --engine <x> --by <name> [--why "…"]`, beside `train auto`
  and by the same ranks (the owner, outside agents, Producer and Director sessions; never a worker's name), and the
  Line Producer by its role. `.studio/train/<x>-parallel.json` keeps who set it and when (`task.train.<x>.parallel_on`
  / `parallel_off`). `train status --engine <x>` (and `train parallel` with no word) says whether it is on, who set it,
  and whether the next search would use the second gate or why not. Each Line Producer pass, when a second gate is
  configured or the switch is on, its engine row carries one line: the switch, the second gate, the branches waiting,
  whether the last train was red, free RAM against what two runs need, the engine slots, and the command.
- **What it does.** When it is on, a second gate is usable, the land script has shown it honours `STUDIO_LAND_PROBE=1`
  (the 2.86 probe record, or `"landProbe": true`) and the machine admits two engine land runs, a search by name after a
  red runs two prefixes at once (at a third and two thirds of what is left), one on each gate, each as its own
  `node harness/unity-gate.mjs --gate k` process with its own machine:heavy admission. Both are probes: neither lands.
  A red search over four branches takes one round fewer (the batch, one pair, the confirm, the survivors' landing).
  What lands is what one gate would land: the survivors still land on one complete run on the first gate. Event
  `task.train.<x>.parallel`; the train's result has `parallel` (pairs) and `rounds`.
- **The machine budget.** Two runs need two admissions. The pre-check takes the smallest of `STUDIO_ENGINE_SLOTS`, the
  heavy slots (`STUDIO_HEAVY_SLOTS`) and the job kind's cap (Unity: `STUDIO_HEAVY_MAX_UNITY`, default 1, or the
  budget's `maxConcurrent.unity`), and free RAM against twice the engine's floor. Each run is still admitted by the
  machine:heavy lock on its own; a second run that is not admitted within 2 minutes gives no answer and its step runs
  again on one gate. A train that runs inside another heavy hold never uses the second gate.
- **When something goes wrong.** A gate that gives no answer (not admitted, crashed, refused, no result): that step
  runs again on one gate, as before. The target moves during the pair: a land script ignored the probe; as in 2.86,
  the train stops with every lane still queued, nobody handed back, and the probe record revoked (by-name steps and the
  second gate are off until a person clears `.studio/train/<x>-probe.json`). A gate copy that is behind the target:
  each run gets a ref of the tree it must test (the target's tip with the group merged), so the land script must
  check that ref out or merge it, as the first gate does. The train process dying: the integration refs
  (`<x>-train/...`) are removed at the next train's start, and no probe landed anything.
- **What it does not do.** It never lands two groups at once, and it does not try the next batch on the second gate
  while the first lands: only the land script moves the target, so a group found green on the old target would still
  need a complete land run on the new one, a tree no run has seen as a whole. 3.10: `engines.<x>.landAhead` does run the next batch on the
  second gate, on the tree the first would land, and lands it only when that very tree comes up (docs/LAND-AHEAD.md). It is not used for complete runs (a
  land script that does not honour the probe), for the compile search or for the rules check.

## Measured runs and admission by measured RAM and CPU (2.96)

Every land run, rules command (whole, part or shard), compile check and quick test the harness starts is sampled while
it runs: free RAM, commit charge (Windows), total CPU, and the working set and CPU of the run's whole process tree. The
samples are in `.studio/engine/<x>-samples/<run>.csv` (newest 60 per engine, none older than 14 days). Linux reads
`/proc`; elsewhere nothing is sampled. On Windows sampling starts one PowerShell helper for each run that lasts longer
than one sample interval; it prints one line per sample and ends with the run (or by itself when the run's wrapper is
gone); `"machine": { "sample": false }` in `studio/game.json` turns sampling off. A sampler that fails never changes the run.

Each ended run is folded into `.studio/engine-ram.json` (`<x>.kinds`): its peak GB, mean CPU %,
minutes, when the peak came (start, middle, end, throughout) and which kinds ran beside it. Kinds: `land with-rules` or
`land no-rules` (`STUDIO_RULES_GREEN`), plus ` play-<mode>` with `STUDIO_PLAY_MODE`; `rules` (the whole command) and
`rules <filter>` (a part or shard); `compile`; `quick`. A kind's need is the peak of its last 5 runs plus
max(0.5 GB, 10%), once at least one of them passed.

`studio/game.json` (the owner's file):

```json
"machine": { "admit": "measured", "cpuCapPct": 85, "slowerPct": 10, "sampleSec": 10, "sample": true, "peakDays": 7 }
```

- `peakDays` (2.98, default 7): runs older than this do not count for a part's memory (see "A part's memory"). `sample`
  false: no samples, so the table and the hand-set floors only.
- `admit` (default unset: off). Off, every decision is 2.95's. `"measured"`: a land run (the machine:heavy wait), a
  part of a split rules check, the check ahead and a quick test start when free RAM minus the floor
  (`STUDIO_RAM_FLOOR_GB`) minus what the running jobs still have to grow (their need minus what they use now; a heavy
  job with no samples counts its whole claim) holds the job's own need, and CPU now plus the job's measured share stays
  under `cpuCapPct`. The measured need replaces the claim's RAM and CPU and the land floor;
  `rules.focus.splitGb` set by hand still wins. Slots, per-kind caps, the queue and holds stay. A job that waits says it
  in numbers: `waits for memory: needs 12.7 GB, 17 GB free above the floor; land no-rules still has 5.1 GB to grow`.
- When a number is missing (a kind never measured or never passed), stale (a running job's last sample is old) or looks
  wrong (a running job uses more than its own need), today's rule decides, and the log says why. The first run of a
  kind measures it.
- Overlap that does not pay: after 3 passing runs of a kind alone and 3 beside another kind, all of one scope (a run
  records `scope`: `whole`, `probe` or `named` tests; runs from before 3.40 have none and are not compared), if the
  median took more than `slowerPct` longer beside it, that pair is not run together for 24 hours
  (`machine.overlap_stopped`, with the numbers), then tried again on fresh runs. No verdict unless both medians are at
  least `pairMinMin` minutes (default 2). Pairs stopped under the older rule are started again once, with one
  `machine.overlap_restarted` event.
- `npm run engine -- rules show` lists each kind's measured peak, need, CPU and minutes, including the land kinds: the
  number a land script's own wait for free RAM can use. `train status` shows each running job's RAM and CPU now, its
  peak so far and its reservation. The land result line and the `engine.land` and `engine.rules` events carry
  `peakGb`, `cpuPct` and `minutes`.
- On Windows the helper calls no cmdlet (two WMI queries a sample, about 0.1 s of work): it has run on online Windows
  machines, not yet in a studio. CPU is each process's own kernel and user time since the last sample.

## A test that hangs (3.40)

A Play Mode test can wait forever while the game under test sits paused and keeps printing a heartbeat: the run's tree
is busy, so the idle-tree hang check sees nothing, and only the land run's time limit would end it. With
`engines.<x>.play.watch` the land run reads its own test log while it runs and ends such a test itself:

```json
{ "play": { "watch": { "log": "Logs/play-*.log", "test": "^Running test (\\S+)", "testMaxMin": 15,
  "stuck": [ { "line": "^\\[heartbeat\\] paused at tick (\\d+)", "maxMin": 10 } ], "everySec": 30 } } }
```

- `log`: a glob relative to the folder the land command runs in; the newest match that changed after the run started
  is read, only the bytes added since the last look (every `everySec`, default 30). A log cut short starts over.
- `test`: a regex whose group 1 is the test now running. `testMaxMin`: the same test running longer ends the run
  (unset: no limit; the name is still used below).
- `stuck`: a line that keeps appearing with the same group 1 (no group: the same line) for `maxMin` ends the run.
- `progress`: `{ "pattern": "<regex>", "stallMin": 10, "quietMin": 15 }` makes the train its own hang watch. A log that
  has not grown for `stallMin`, or that grows with no line matching `pattern` for `quietMin`, ends the run. Such a run
  is the machine's, not a test's: it is "not run (hung)", never red; the train starts it once more at once, and a
  second hang leaves the lanes queued with nobody blamed. No separate watch script is needed.
- A rule holds only at a look that found new lines. Nothing else is read: no process list.

The command's tree is ended the way a train cancel ends it (harness/run-limited.mjs), and the train is not cancelled.
The run is red with that test as its one failure (`hung: ...`), or red on the batch with the stuck line when no test
was named; the train then treats it as any red on that test (own-test hold, by-name steps), but never as a timeout
flake and with no quiet retry. Event `engine.land.hung` { test, rule, minutes, lastLine }; the land result carries
`hung: { test, rule, minutes }`. A run that ends by itself is never changed. While a land run is past 1.5 times its
usual length, `train status` says which test it is on and for how long.

### Only the guilty lane leaves (3.41, `STUDIO_GUILTY_LANE`, on by default since 3.5.0; `=off` is the escape hatch)

After a red, a lane leaves the batch only when a run proves it: an owner of the failing tests red with it alone, or
the batch green without it. A red no single lane reproduces is named `combination` or `flaky` by a written rule. The
table of every way a lane leaves a batch, and what the switch changes: [ENGINE-RED.md](ENGINE-RED.md).

### One lane tied to the whole red: no overseer window (W6.d, `engines.<x>.instantCulprit`, on unless false)

When every failing test of a red is tied to exactly one lane of the batch, by file (it changed the test's own file or
the file its class lives in) or by namespace (the tests' namespace is one only its changed files declare), and no
other lane touches those tests, files or namespaces, that lane is the culprit at once (`harness/culprit.mjs`, a pure
decision that reads no file). The overseer window does not open and the ties search and bisect are skipped: the lane
goes the owner path as before (its failing tests by name with it alone, and the check of the target, then the hold).
Two candidate lanes, a test nobody is tied to, a flaky-listed test, a lane too large to read, or `ownTestsRed: "hunt"`:
the steps as before. `engines.<x>.instantCulprit: false` turns it off.

### Pre-verify: lanes checked before a train boards them (W6.e, `engines.<x>.preVerify`, on unless false)

`harness/pre-verify.mjs`. At `task done --train`, `preVerifyLane` runs the lane's own test classes by name (the
`queueTests` selection) and the focused rules tests of its changed files (`rules.focus`) on the target with the lane
alone. Red, and green on the target without it: not queued, with the failing names. No verdict (an infra fault, a
timeout, nothing selected): queued as before, with a note. While lanes wait, `preVerifyGroup` merges the queued lanes
that change a same file as one group on the target, exactly as a train merges them (`merge.union`, `merge.newer`): the
newest lane of a conflicting pair is taken out of the queue and handed back with cause `conflict` and the files; the
rest stay. A group's result is kept by the target tip and the lanes' heads (`.studio/engine/<x>-pre-verify.json`), so
it is merged again only when one of them moves. `node harness/pre-verify.mjs group <engine> <root>` runs the group
step once. `engines.<x>.preVerify: false` turns both off. `engines.<x>.queueTests` written as `"off"` turns the
hand-in run off too (the owner said: no tests at hand-in); left unset, it runs.

### A lost run, and its fallout (3.40, `STUDIO_STORM_GUARD`, on by default since 3.5.0; `=off` is the escape hatch until it is removed)

When one lane breaks something many tests share, most of the Play run fails in its first minutes and still runs for
hours. With the switch on (it needs a `fail` pattern in `play.watch`, and does nothing without one) three things change.

- **The run ends early.** Set `engines.<x>.play.storm` (defaults `{ "fails": 10, "withinMin": 20, "holdsOver": 20 }`;
  `false` turns it off for that engine) and give the watch a `fail` regex whose group 1 is a test that FAILED, printed
  as the test ends. An optional `pass` regex, or the `test` regex seeing that test start again, takes a failure back (a
  retry that passed). Tests are counted by name. At `fails` failed tests within `withinMin` minutes of the watch's first
  look at the log, the land command is ended as a hung test is. The run is red on the tests that failed so far, never
  "not run": "ended early: N tests failed in M minutes (storm)". The land result and `engine.land` carry `storm: { fails,
  minutes }`. The train goes on as after any red. Without `play.watch` or a `fail` regex the rule is off, and the land
  run says so once.
- **No own-test holds for fallout.** A red run with more than `holdsOver` failing tests holds no lane for its own tests
  and marks none to land alone; the train searches for the culprit as when no lane owns a failing test.
- **`npm run task -- train unalone <ID> --by <name> --why "…" [--engine <x>]`** takes back a land-alone mark the train
  set. The queue entry says so (`aloneBy: "train"`, written only with the switch on). A mark from `--alone`, the task's
  record or a decision has no `aloneBy` and is refused, and so is an agent's shell. It never touches a hold. Logged as a
  decision.

What the land script must do for the first rule: write one line per finished failed test to the watched log while the
run goes on (Unity's own result file is written only at the end, so it cannot be used).

### Early red (3.41, `STUDIO_EARLY_RED`, on by default since 3.5.0; `=off` is the escape hatch)

Most of a red Play run is run after its first failure is known. With the switch on (it needs a `fail` pattern in `play.watch`):

- **The first failure is told at once.** In a train's complete batch run, the first failed test seen in the watched log
  is one event, `engine.land.first_red` { engine, train, round, test, minute, lanes, owner, stops }. It goes to the agent
  of the lane that owns the test's class (the train's own ownership rule), else to the producer, naming every lane of
  the run. One per run, also when the run is not stopped. The land run's watch sends it, since the train waits on it.
- **The run ends there, once per train.** That first failure ends the run the way the storm rule does (one rule with
  other numbers). It is red, never "not run": "ended at the first failure". The result and `engine.land` carry
  `early: { test, minute, fails, savedMin }`. `savedMin` is the median recorded land run less the minutes this one
  ran (none on record: null). Later complete runs of the same train run to their end.
- **Not for** a listed flaky test, a quarantined or known-red test, a by-name step, the target alone, the full run or
  a probe. Those run as before.
- **Nothing lands on a stopped run.** Its list of failures is partial. After one, a step that would land by name runs
  as a complete land run instead (as `STUDIO_RETRY_SAME_TREE` does). That complete run finds the other failures. The
  stopped run records no green, no tested tree and no run length. The train's red event and its hand-backs say other
  failures may exist.
- The digest has one line: the runs ended early in 24 hours and the minutes that saved.

Set `engines.<x>.play.early` (defaults `{ "fails": 1, "perTrain": 1 }`, whole numbers from 1; `false` turns it off
for that engine). It needs `play.watch` with a `fail` regex; without one the switch does nothing, and the land run
says so once. The Unity template has a listener for this (engine/_unity, `StudioTestLines.cs`, untested on a real
editor). It writes one line per finished test to the file in `STUDIO_TEST_LINES`. With the switch on and a watch
`log` that is one file (no wildcard), the land command gets that variable set to it; the editor it starts inherits it:

```json
{ "play": { "watch": { "log": "Logs/studio-tests.log", "fail": "^\\[studio-test\\] FAIL (.+)$", "pass": "^\\[studio-test\\] PASS (.+)$", "everySec": 30 } } }
```

A FAIL line means the test finished failed. A test the runner retries reports once, with its last result. A line that
only says a try failed must never match `fail`. A FAIL then a PASS for the same test in one look counts as a pass.

### Dev speed (3.42, `STUDIO_DEV_SPEED`, on by default since 3.5.0; `=off` is the escape hatch)

Most of a Play Mode stage waits in real time on the game's clock. With the switch on (it needs a speed set by the
command) a train's batch run can run the game faster, and the harness's time figures follow by themselves.

- **The command.** `npm run engine -- speed <number|off> --engine <x> --by <name> --why "<text>" [--slip <number>]`.
  The speed is a whole or fractional number from 1 to 100; `off` or 1 is normal speed. `--slip` is the slippage factor,
  from 1 to 3 (default 1.25). It is kept in `.studio/engine/<x>-speed.json` (speed, slip, by, why, at) in the main
  checkout, logged as a decision and as one event, `task.train.<x>.speed`. No owner key, no signature.
- **Who may set it.** A person, the overseer, or the Producer's session. Never a builder's or any other crew agent's
  shell, and never a shell that holds a task. A lane copy's own file and a `STUDIO_GAME_SPEED` in anyone's environment
  are never read: the train hands the land command the main checkout's stored speed, and nothing else.
- **Where it applies.** Only a train's complete batch run (the lanes it picked, together) is told
  `STUDIO_GAME_SPEED=<n>` and `STUDIO_GAME_SPEED_SLIP=<s>`. It is NEVER handed to a by-name step (so a red found at
  speed is repeated at normal speed before any lane is blamed), the owed full run, a run of the target alone, a
  hand-in probe, a land-ahead run, a step of a bisect or a repeat of a red stage. Those run at normal speed whatever
  the setting. That is the safety of the whole feature.
- **The run must say it honoured it.** The land script prints `[game-speed] honoured <n>` (or reports `"speed": <n>`
  in its stage report). Only then is the run a run at speed. Without it the run is a normal-speed run for every time
  figure, its result and `engine.land` carry `speed: { asked, honoured: false, slip }`, and one warn event a day,
  `task.train.<x>.speed_not_honoured`, says the land script does not honour the speed. The line in the watched log
  (`play.watch.log`) tightens the watch's limits while the run goes on; in the output only, from the end of the run.
- **Limits only get tighter.** For a run honoured at speed n with slip s, a Play Mode time figure T set or measured at
  normal speed becomes T x s / n, never above T and never under 30 seconds (unless T itself is shorter). The owner's
  example: a test that took 1 minute at 1x takes 30 seconds at 2x; with the default slip 1.25 its limit is 37.5
  seconds. Scaled: the watch's `testMaxMin` and `stuck` `maxMin`, the recorded Play Mode fixture times used for
  estimates, the expected land-run length used for early red's `savedMin`. Left as they are: the storm window
  (shorter would stop fewer lost runs), the land run's whole time limit, the compile, build, rules and Edit Mode
  stages, the by-name and full-run limits (those runs are at normal speed), and the hang watch (it measures an idle
  process, not the game's clock). No limit, gate or threshold gets looser at any speed.
- **Times are kept per speed.** A recorded land-run length or Play Mode fixture time carries the speed its run was
  honoured at; medians never mix speeds. From 3 runs at a speed, their own median replaces the scaled figure for
  estimates. A limit stays the scaled figure: a recorded time never loosens a limit.
- **A test that only passes when sped up is pinned.** When the owed full run (normal speed) is red on a test that a
  green batch run at speed ran since the last full run, that is a speed miss: one event,
  `task.train.<x>.speed_miss` { test, speed, class }, and the test's class goes on the pin list in the speed file.
  Pinned classes are handed to the batch run as `STUDIO_GAME_SPEED_1X=<classes joined with ;>`, for the game to run
  them at normal speed. `npm run engine -- speed unpin <class> --engine <x> --by <name> --why "<text>"` (the same
  people) takes one off.
- `engine.land` carries `speed: { asked, honoured, slip }` when the switch is on and a speed is set. The digest has one
  line: the speed in force, the land runs at speed in 24 hours and the speed misses.

What a game has to do: read `STUDIO_GAME_SPEED` (and `STUDIO_GAME_SPEED_1X`), run its clock at that speed, and print
`[game-speed] honoured <n>`, into the watched log too if it can. The Unity template has one helper for it,
`Assets/Game/StudioDevSpeed.cs` (untested on a real editor at a speed above 1): `Speed` (1 when unset or not a
number), `Slip`, `Seconds(float atNormalSpeed)` (atNormalSpeed x Slip / Speed, never longer) for a test's own
real-time waits, and `Pinned(string className)`. The template's game calls `StudioDevSpeed.Apply()`, which sets
`Time.timeScale` and prints the line once (also to `STUDIO_TEST_LINES` when set). A pinned test class sets
`Time.timeScale = 1` in its setup, as the template's `DevSpeedTests` does. The online engine job runs that test at
speed 1 only: it compiles the helper and calls `Seconds()` and `Pinned()`; it never runs the game at speed.

## A red that is the machine's: one retry, then "infrastructure"

One classifier (`harness/infra-red.mjs`) reads every red of a rules shard, the land run and the post-land run: the
graphics device (`infra_vram`), the test host crashing or a run cut short with no failed test (`infra_testhost`), a native
crash (`infra_native`) or the machine itself, such as sleep, a reaper or the OOM killer (`infra_host`). Failed tests the run
names win, unless a crash cut the run short before its summary. Such a red runs once more, alone; a second one stops
labelled "infrastructure": no lane is handed back, reverted or counted by the circuit breaker. Every classified red goes
to the stats logbook (`reds`, `fail_category`).

`engines.<x>.infraRetry: false` in `studio/game.json` turns the retries off (the hung, graphics and crash land retries stay
as they were); the classification and the logbook rows stay.

## The land's stage report

A land command knows where its time went; the harness didn't. Now it names a file in `STUDIO_LAND_RESULT` and reads
what the command writes there:

```json
{ "gates": { "merge": { "status": "pass" }, "rules": { "status": "pass", "seconds": 510 }, "edit": { "status": "fail", "seconds": 1358 } } }
```

`"stages"` works as well as `"gates"`, and so does a list of `{ name, status, seconds }`. A script that can't write
JSON prints one line per stage instead: `[land-stage] <name> <status> <seconds>`. The stages go on the `engine.land`
event in the order given. A command that reports nothing changes nothing.

**Edit Mode after a green .NET run.** For a Unity land the harness also sets `STUDIO_UNITY_EDITMODE_ARGS`: the
arguments that make the editor run only the Edit Mode test assemblies the .NET project doesn't compile (for example
`-assemblyNames Game.Art.Tests`), or `SKIP` when .NET compiles them all. A land script adds them to its Edit Mode
start after its own .NET tests passed. `node harness/engines/unity/unity.mjs editmode-plan <project> [--args|--json]` prints the
same. `STUDIO_UNITY_EDITMODE_PLAN=off` leaves the variable unset. This rests on the Unity Test Framework's
`-assemblyNames` argument and is UNVERIFIED on a real editor from the harness's side: a script that uses it should
fall back to a full Edit Mode run when the filtered run finds no test, and keep one full run a day.

## The engine block on the scorecard

`npm run score` prints it under the fifteen measures, and `--record` keeps it (`engine` in the record):

| Line | What it counts |
| --- | --- |
| Land-run minutes per landed lane | every land-run minute (pass, red, refused waits) divided by the lanes that landed |
| Land runs that passed; refused or not run | shares of all land runs; the minutes spent waiting, and how many waits were for free memory |
| Minutes spent in red runs | the share of land-run minutes that ended red or in a conflict; the median length of a passing and of a red run |
| Stages | median minutes per stage, and how many red runs failed there first (from the stage report) |
| Rules check before the land run | batches checked, runs, minutes, and lanes refused before they cost a land run |
| Branches per land run (2.84) | the median number of tasks in a land run that ran (pass, red or conflict), and how many runs |
| Play stage (2.84) | land runs whose play stage was focused or full (from `playMode` on `engine.land`; older runs count as full), and the median minutes of each; skipped runs (`play.focus.skip`) when there are any |
| Flaky retries (2.84) | retries that passed (`task.train.<x>.flaky`), and the test seen most in them (`top: <test> ×k`) |

The baseline from the crew's log (2026-10-31 to 2026-11-08): 67 land runs, 11 lanes landed, 3,524 machine minutes;
320 minutes per landed lane; 16.4% passed; 25.4% refused or not run (495 minutes waiting, 16 of 17 for free memory);
53% of the minutes in red runs; a passing run 101 minutes. No stage report and no rules check yet.

Below it, the **design link**: the share of done tasks that trace to a Bible pillar, a kept layer
or the owner's own ask (directly, or through the task they fix), the owner-asked and agent-proposed shares, and the
done work by what it serves. It measures the link, not the quality: a pillar with no landed work, or a rising
untraced share, is the Director's and the owner's signal. The same log: 57.3% of 358 done tasks traced, 7.8% asked
for by the owner, 92.2% proposed by agents.

## The editor service (2.84, untested on a real editor)

One harness-owned engine editor that stays open, used two ways. **Untested on a real editor**: the harness side is
checked against a stand-in editor (`qa/fixtures/fake-editor.mjs`); the Unity side
(`engine/_unity/Assets/Editor/StudioService/StudioEditorService.cs`, its own Editor-only assembly) has never been
compiled. Everything is off by default, and any failure falls back to today's cold path.

- **Warm land runs** (`engines.<x>.warm: "land"`, or `true`): the engine train opens the `land` instance on the land
  tree (`gateWorktree`, else `cwd`) before its first land run and keeps it between runs. When it is healthy the land
  command gets `STUDIO_EDITOR_SERVICE` (the service folder) and `STUDIO_EDITOR_SERVICE_CLI` (a command line); the land
  script may then run `node harness/engines/unity/editor-service.mjs request test --engine <x> --instance land --mode EditMode --results <file>`
  instead of starting Unity (exit 3: no healthy editor, start Unity as before). Not healthy after one restart: the
  variables are not set and `engine.warm.fallback` says why. The land script still owns the land; see
  `docs/examples/land-warm.md`. An editor of the service is not counted as a heavy program outside the lock:
  the default of `STUDIO_HEAVY_IGNORE_ARGS` matches `-studioService` (a studio that set its own value adds `|-studioService`).
- **The agents' queue** (`engines.<x>.service.check: true`): `npm run editor -- check [--lane <agent>] [--branch b]
  [--capture <scene>[:<camera>]] [--wait]` from any session queues a compile (and a capture) of that lane's branch,
  one waiting request per lane. The supervisor's pass runs the oldest in the `check` instance's own checkout
  (`engines.<x>.service.dir`, else a git worktree `.studio/editor-service/<x>-tree`), writes
  `.studio/editor-service/out/<lane>/<head8>/result.json` and the PNGs, and emits `editor.check`. Never while that
  engine's train runs. `npm run editor -- result` prints `file(line): code message` and the image paths.

A request kind is `ping`, `refresh`, `compile`, `test`, `capture`, `validate-batch` or `quit`. `validate-batch` runs the
project's C# validators (`IStudioValidator`, `engine/_unity/Assets/Editor/Validators/`) in one editor.
`node harness/engines/unity/validator-batch.mjs --dir <project> [--ids a,b]` asks a warm editor that has the project open, else
starts one batch-mode editor. If the editor gives no verdict (busy, no RAM figure, timed out, compile errors) the run is
not ok and nobody's project is blamed. The lane check's `editor` stage uses it, only in a checkout at the lane's commit.
It is not compiled or run on a real editor.

`npm run editor -- start|status|stop|request <kind>|check|result|pass`. The protocol is files in
`<project>/Temp/StudioService/` (requests, responses, a heartbeat); the editor is started with `-studioService
<folder>` and does nothing without it. Settings in `studio/game.json` `engines.<x>.service`: `check` (false), `dir`,
`heartbeatSec` (5), `requestTimeoutMin` (30), `recycleAfter` (20 requests), `recycleMin` (240), `startTimeoutMin` (15),
`graceSec` (30). A timed-out request always recycles the editor. `STUDIO_EDITOR_SERVICE=off` turns every use off.
A project another editor has open (Unity's `Temp/UnityLockfile`) is refused; `stop` kills only the pid it started.

**The first run on a PC**: `npm run editor -- start --project <a copy of the project>` and watch for the heartbeat
(`status`); `request ping`; `request compile` with a planted compile error (errors listed, paths project-relative);
`request test --mode EditMode --results <file>` (an NUnit file appears); `request capture --scene <scene> --out <png>`;
a domain reload during a compile (the answer still comes); `stop` (the editor quits, the lock file goes). Then
turn on `service.check` and run one `check` end to end, and only then `warm`.

## Weakened tests in the engine repo (3.40)

At the queue door the lane's own commits (merge base with the target to its head) are read in the engine repo, test
files and test configs only, with the studio's weakened-tests rules (deleted test, `[Ignore]`, removed assert ...).
Two kinds are added: `category-added` (a test put into a listed category: `[Category("X")]`, `@Tag("X")`, `@X` or
`@pytest.mark.X`) and `owner-path` (the lane changes an owner path). Settings in `engines.<x>`:

- `weakening.mode`: `"hold"` (the default since 4.0.0: the lane keeps its place in the queue but a train hold, marked `ownerOnly`,
  needs the owner; a new head with no finding lifts it), `"report"` (one `engine.weakening` event, one line in the queue message
  and the digest, nothing blocked) or `"off"`. A deleted `golden.json`, or one changed with no `Golden-Reason:` trailer, counts
  too. `task done` without `--train` refuses such a lane. Only the owner's key or a person in their own terminal
  releases an `ownerOnly` hold (`train release`): beta mode, a signer, the owner proxy, a delegation and autonomous mode
  are refused ("owner key only: weakened tests in the engine repo: ...").
- `weakening.categories`: names, default none, that the land command leaves out of a normal landing.
- `ownerPaths`: globs in the engine repo; default the land script when it lies in the engine repo. A git failure is
  said as "not checked" (report: queued; hold: held). A head is judged once.

## Untested

- Everything here on a real Unity editor and on Windows beyond the pull request's checks: the self-test uses a
  made-up engine repo and stand-in commands.
- `STUDIO_UNITY_EDITMODE_ARGS` with a real land script.
- A live studio in native mode.
- The editor service (above) on any real editor.

## Held and slice lanes (2.93)

- **`task after` holds a queued branch.** A queued lane whose task waits (`task after <ID> --set T-x`) for a task that is
  not done is left out of a train, like a lane that clashes (event `task.train.<x>.deferred`: "it waits for T-x (task
  after)"). It rides the next train once T-x is done or the hold is removed. `task done --train` still queues it and says so.
- **`npm run task -- train slice <ID> --engine <x> --by <name> [--off]`** marks a queued branch as a slice (what
  `task done --train --slice` does): its task stays open when it lands. `--off` removes the mark. Nothing else about the
  entry changes. It refuses when the task is not in that queue or its train is running with it. Same actors as `train auto`.
  Event `task.train.<x>.slice_marked`. 2.98: `--off` on a task whose checklist still has open items says the landing
  still keeps it open (the checklist rule, docs/ENGINE-TRACKS.md); `task done --train --final` closes it.


## 2.96 (d): landings posted, what the tests cost, Play Mode gaps, a busy line

- **A landing is posted by itself.** When an engine train lands a batch (`task.train.<x>.landed`) the Communicator posts
  one message to the same webhook as the status: the tasks with their titles (8 at most, then "and n more"), how many
  landed in the last 24 hours, the first line `engines.<x>.progress` prints (a command that fails is left out), and
  `Systems ON: n of m` when `engines.<x>.switches` is set. It is on wherever a webhook is set;
  `engines.<x>.announce: false` turns it off. A landing is posted once; only the Communicator posts it.
- **`rules.times`** is the result file the test command writes with a time per test (a glob inside the test checkout;
  `.trx`, NUnit or JUnit XML): `"times": "tools/SimTests/**/*.trx"`. Only files written since the command started are
  read. The slowest 200 tests of each command are kept for 48 hours in `.studio/engine/<x>-times.json`. The daily digest
  gets up to two short lines. `npm run engine -- test-cost [--engine <x>]` prints the long form: the 10 slowest tests
  with their share of the test time, tests that ran in two commands of one train, the rules runs with the most memory
  (sampled peaks), the most memory per test group when
  `rules.memory` names the table the test run writes (`{ "file": "<glob>", "name": "<column>", "mb": "<column>" }`, or `gb`;
  tab or comma separated with a header line) and the hand-backs of kind `ratchet` in the last 24 hours. 2.98: `rules show` and
  `test-cost` also name a part whose last passed run took over twice the median of its earlier runs (at least 3) and 5+ minutes
  more, with both times and its slowest tests; with `rules.times` set, a part none of whose tests the times file names says
  `no test times for this part (the times file names none of its tests)`.
- **Play Mode map gaps.** A land run whose Play Mode stage ran in full because paths match no `play.focus.map` entry
  keeps all of those paths (`.studio/engine/<x>-play-gaps.jsonl`). The digest says how often that happened in 24 hours
  and for which folders. `npm run engine -- play-plan --propose [--engine <x>] [--branch <b> | --paths a,b] [--json]`
  (and `play-map`, which adds the cost of each gap) groups the paths by folder (without `--branch` or `--paths`, the paths of the last 7 days) and proposes an entry for
  each: `skip` when the rules tests already judge the folder (a `rules.focus` map entry or auto folder), else a `map` entry whose filter you fill in. Nothing is written to `studio/game.json`.
- **Filling the map (3.41, `STUDIO_PLAY_MAP_FILL`, on by default since 3.5.0; `=off` is the
  escape hatch until it is removed).** With it on, `play-plan --propose` fills a
  proposed map entry's filter from evidence and prints each piece: (a) test classes declared under the folder; (b) the
  test classes of every Play Mode test assembly whose `.asmdef` references the folder's assembly, directly or through
  others (by name or GUID); (c) Play Mode classes that were red in a kept full run that changed the folder (the gap
  log's train joined to its `task.train.<x>.red` event). A filter needs (a) or (b); (c) only adds. A folder whose
  assembly every Play Mode test assembly references gets no entry: it runs everything. The evidence sees compile-time
  links only; a scene or prefab can reach code without one. `play-map --apply` writes these map entries next to the
  skip entries in the same studio proposal. A path with no entry still runs the whole stage.
  When the owed full land run or a run of the target alone is red in Play Mode on a test, and a lane landed since the
  last green full run on a focus or skip that did not run it, that is a map miss: one `task.train.<x>.play_map_miss`
  event, one gap-log line marked `miss`, and `play-plan --propose` proposes adding the class to the entries that took
  those paths. Nothing changes until a proposal is accepted.
  With it on, the full run is mandatory: when it is overdue (none done in `fullLandMaxHours`; a back-off does not count)
  or switched off (`fullLandHours` 0 or off, which today means it never runs), every land run's Play Mode stage runs in
  full until a full run is done, with one `task.train.<x>.full_run_overdue` warn a day. `play.focus.unmatched: "smoke"`
  is reported once a day (`task.train.<x>.play_unmatched_smoke`) as against the rule; what it does is unchanged.
- **Play Mode time per fixture (2.99).** `engines.<x>.play.times` is a glob (inside the engine's working folder) for
  the engine's own test result files (`.trx`, NUnit or JUnit XML), as `rules.times`. After a land run whose play stage
  passed, the minutes of each fixture (class) are kept, the last 5 per fixture, under `play` in
  `.studio/engine/<x>-times.json`. A focused land run says "about N min expected" when its filter names kept fixtures.
  `play-plan` prints under the plan the 10 slowest fixtures with the total, and the minutes each `map` entry's filter
  costs (`?` when the filter is a pattern or a `$1` template); `play-plan --propose` says what it knows about each
  entry's cost. With `play.times` unset nothing is read and nothing changes.
- **A busy line.** The refill counts the open builder tasks that can start now (not held, parked, over budget, waiting
  for another task or queued for a train). When fewer than `STUDIO_REFILL_MIN` can start, it wakes the Producer with
  the cause ("nothing can start: n open tasks wait for the engine train or for another task. Propose the next ready work
  from the plan.") at most once an hour, even while many tasks are open. The `builders-low` alert gives the same cause
  and says it is not a fault.

## Pipeline slot 2: the check ahead by commit headroom

The check ahead (`harness/rules-ahead.mjs`) is slot 2: the next batch's CPU-only work beside the land run. Windows ends
processes on the commit charge, not on RAM in use, so `harness/slot2.mjs` watches the commit headroom (commit limit
less committed; where the commit charge is not known, available RAM). Slot 2 is admitted when the headroom clears
`commitFloorGb` plus the p95 commit rise of past `rules check` stages in the stats logbook (none yet: `defaultPeakGb`,
and the log says "default"). Below the floor while it runs, its process tree is suspended, not killed; it resumes after
the headroom held over the floor plus `resumeMarginGb` for `hysteresisMin` minutes, and is ended (its work left to the
next train) after `suspendMaxMin` minutes suspended. A second GPU editor (`gpu`) must also clear `vramFloorGb` of free
VRAM and find the GPU lock (machine:gpu) free. Every refusal is a line in `.studio/engine/<x>-slot2.log` and a row
of the stats table `slot2`. With no memory sensor at all, slot 2 runs as before.

studio/game.json `pipeline` (all optional): `slot2` (true; false turns it off and the check ahead runs as before),
`commitFloorGb` 8, `vramFloorGb` 2, `defaultPeakGb` 6, `resumeMarginGb` 2, `hysteresisMin` 2, `suspendMaxMin` 20,
`suspendCmd` / `resumeCmd` (null; argument arrays, `{pid}` replaced). Linux and macOS use SIGSTOP / SIGCONT. Windows
needs the two commands (reference PowerShell scripts in `studio/handoff/pipeline/`); without them slot 2 is ended
where it would be suspended.

## Cost-shaped batches (W6.f, `harness/batch-shape.mjs`)

A train cuts its batch by what the lanes cost to check, still oldest first inside a batch:

- Art-only lanes (every changed path matches `rules.focus.ignore`) ride together in a batch of their own, so that
  batch skips the rules check. Code lanes ride in the next batch; an art lane waits for an art batch.
- Lanes that change a common path form a shared-file group; when no lane of the group clashed with another at the
  queue door, the group is verified and rides together.
- A lane with 2 or more red hand-backs (the train's `dropped` events) rides alone, so it cannot sink a batch.
- Starvation cap: a lane waiting longer than `engines.<x>.starveHours` (48) goes on the next train with room, oldest
  first, ahead of the shaping. Only a full train leaves it behind, and then it is among the first on the next one.
- Nothing is dropped; lanes not taken stay queued. When the shaping cannot improve the queue, the batch is the plain
  FIFO head. `--only`, a lane that lands alone and the held and waiting lanes stay the train's own decision.

`engines.<x>.batchShape: false` turns it off (plain FIFO).

## Play tests from module manifests (`play.focus.auto`, `harness/play-auto.mjs`)

`engines.<x>.play.focus.auto` works out the Play test filter from the studio's module manifests, for any engine:

```json
"play": { "focus": { "auto": { "manifests": "Assets/**/*.asmdef", "nameRe": "\"name\"\\s*:\\s*\"([^\"]+)\"",
  "refsRe": "\"references\"\\s*:\\s*\\[([^\\]]*)\\]", "testsRe": "\"UNITY_INCLUDE_TESTS\"" } } }
```

(Example values for a Unity studio; another engine sets its own glob and regexes.) A manifest declares a module: its
folder holds the module's files, `nameRe`'s first group names it (else the file name), every `refsRe` match's first
group lists the modules it references, and `testsRe` (on the text or the name) marks a test module. For the changed
paths the filter names the test modules that reach a changed module through references at any depth. The hand-written
`play.focus.map` wins: only the paths it does not take go to the generator.

- Cost cap: when the selected tests' recorded minutes (unknown ones at the median) pass the smoke's minutes plus
  `costCapMin` (3), the full stage runs and the reason is said.
- Length cap: a filter over `maxFilterChars` (7000) is regrouped by namespace prefix (the deepest that fits); every
  selected test stays covered. If even the first namespace part does not fit, the full stage runs.
- A path in no module folder, or a module no test reaches, is listed as unmatched: `play.focus.unmatched` decides
  (`smoke` adds the smoke filter, `full` runs the full stage). Nothing is dropped silently.

## Play tiers (`harness/play-tiers.mjs`)

A playthrough runs in one of three graphics tiers, chosen from the diff:

- `headless` (no GPU rendering): every changed path matches `engines.<x>.play.tiers.headless` (simulation, economy,
  AI, save code). Nothing is headless unless listed.
- `full`: a changed path matches `play.tiers.full` (default: shader, material, mesh, VFX and lighting file extensions),
  or a visual QA run asks for it. A path in both lists is `full`.
- `dev` (stripped, low-resolution, low-VRAM graphics): everything else, and an unconfigured studio.

What a tier means to the engine is the studio's: `engines.<x>.playTiers: { "headless": {...}, "dev": {...}, "full":
{...} }` (flags, quality profile). The land script gets it as the run hint `run.playTier` (`{ tier, why, ...profile }`)
in `STUDIO_ENGINE_TUNE`. `play.tiers: false` turns it off: no tier and no hint.
