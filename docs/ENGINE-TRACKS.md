# Engine tracks: Unity, Godot or any engine, inside the harness (2.77.0)

An engine pass (a Unity pass, a Godot port step) is a board task like any other. It is planned by the Director and
the Producer, started by the supervisor in the Line Producer's order, landed by its own engine's merge train, and
closed by the harness. This page is the pattern for every engine. [UNITY-TRACK.md](UNITY-TRACK.md) has the Unity
specifics: the editor gate, the warm Library and the RAM floor.

## Why it wasn't fed before 2.77

The crew's Unity work ran outside the harness: an agent run by hand in the Unity repo, with its own land script. The
harness had every part (the land gate, the Unity train, `machine:heavy`, the RAM floor), but four gaps kept engine
passes off the board:

1. **The done check looked in the wrong repo.** A pass titled like real work ("Pass 11: realism …") is a "change"
   task. Its done check looked for commits and a full verify in the studio repo, and an engine pass has neither
   there, so `task done --train` refused it: "no changes found". The 2.63 train test got past this only because its
   tasks were titled "Plan …" (type none).
2. **The track was lost.** A task's track lived only in its `task.added` event, and the harness reads only the last
   20000 events. On a busy board an older engine task lost its track and was closed as a web task.
3. **Nobody started the train.** The web train has a daemon. The Unity queue waited for someone to run
   `task train --unity`.
4. **Wrong checkout.** A launched porter got a lane copy of the studio, not a checkout of the engine repo on its
   branch.

## The engine table

`harness/engine-tracks.mjs` holds one table. The defaults are below; `studio/game.json` `"engines": { "<name>": { … } }`
overrides any of them. That file is protected: only the owner changes it. A studio can name any engine; an unknown
name gets the generic defaults.

| Engine | `machine:heavy` kind | RAM per land run | Threads | Expected minutes (until runs are recorded) | Free-RAM floor |
| --- | --- | --- | --- | --- | --- |
| unity | `unity` (one at a time) | 8 GB | 4 | 30 | `STUDIO_UNITY_MIN_FREE_GB`, 12 |
| godot | `heavy` | 3 GB | 2 | 10 | `STUDIO_GODOT_MIN_FREE_GB`, 0 |
| unreal | `heavy` | 12 GB | 6 | 45 | `STUDIO_UNREAL_MIN_FREE_GB`, 16 |
| any other | `heavy` | 4 GB | 2 | 15 | `STUDIO_<NAME>_MIN_FREE_GB`, 0 |

```json
{ "engines": { "unity": {
  "land": "<your land script> {flags} {branch}", "landMany": "<your land script> {flags} {branches}",
  "target": "unity/main", "gateWorktree": "../my-game-unity-gate", "cwd": "../my-game-unity",
  "rig": { "ramGb": 8, "cpuThreads": 4, "minutes": 26 }, "minFreeGb": 12, "trainAuto": true,
  "tune": { "allow": ["quality-level", "volume", "lod-bias", "batch-flags", "ram-floor"] },
  "visual": { "refs": "assets/reference" }
} } }
```

A land command moves the target only when its run is green: merge with `--no-commit`, test, then commit. A new lane's
work copy is cut from the target's tip, so a script that commits the merge first and resets on red hands every lane
started in between a batch that has not passed.

`npm run engine -- targets [--json]` lists every engine target: its land command, queue, expected minutes, rig cost,
RAM floor, the settings its lane may tune itself, and its repo.

Each engine gets its own copy of every part, and Unity keeps its 2.63 file names:

- **Lane:** the `engine-porter` role and an engine worktree for each launched pass.
- **Gate:** `node harness/unity-gate.mjs --engine <name> --task <ID>` (or `--branch <name>`), a land run of `engines.<name>.land`;
  with neither it prints how to call it and runs nothing.
- **Train:** `.studio/train/<name>-queue.json`, `.studio/locks/<name>-train.lock`, the integration refs
  `<name>-train/<id>`, and the `task.train.<name>.*` events.
- **Results:** `.studio/gates/<name>-last.json` and `.studio/gates/out/<name>.log`.

## A pass on the board (P5.1)

```bash
npm run task -- add "Pass 11: realism pass on the hangar" --role engine-porter --track engine:unity \
  --branch unity/pass-11 --scope "Assets/Hangar, the apron lights" --size 3 --visual-check --refs hangar-front.jpg,hangar-side.jpg
```

- **No --track, no lane (3.51).** A builder task added with no `--track` takes its track from the files it names when
  they all sit under one engine's folders (`engines.<x>.folder`, `cwd` or `gateWorktree`, or a path of the engine's own
  repository) or under the web game's (`game|web|cartridges/<game>/`, or a `.ts`, `.tsx`, `.js` or `.mjs` file); when
  they disagree it goes on the web track and `task add` says which files pointed where (`harness/track-guess.mjs`).
  A builder task on an engine track with no lane holds the whole game, so a builder may not start it until it has one:
  a builder's `task start` is refused and raises one ask to the Producer ("give <ID> a lane"), and the Line Producer
  never picks it (a web task with no lane still runs alone when nothing else can). `--lane all` keeps the whole game
  on purpose. The preflight's `long-run/lanes` item fails when a ready P0 or P1 engine task has no lane. One
  `line.whole_game_alert` (and a Studio Status line) says when a builder with no lane has kept more than 2 ready
  builder tasks waiting for 15 minutes.
- **Engine record.** `--track engine:<name>` writes the task's record to `.studio/engine/tasks.json`: its engine,
  branch, scope and visual check. The record survives the event log. Tasks added before 2.77 still fall back to
  their event.
- **Launch.** The Line Producer orders engine passes as expansion work, and the supervisor starts them. An engine
  pass's session counts against the rig's session cap together with the builders.
- **Engine worktree.** When the engine's work lives in its own repo, a launched pass gets a worktree of that repo on
  its branch, at `.lanes/engine/<T-ID>`. If the branch doesn't exist yet, it is made from the target. The worktree is
  named in the agent's prompt and passed to the tool as an extra folder. Only `git worktree add` runs in the engine
  repo; its other checkouts and the land script's gate worktree are never touched. `STUDIO_ENGINE_LANES=off` turns
  this off. 3.30: `task start` of an engine task makes it too when the launcher did not and the task has no branch of its own yet (a task started by hand, a
  fix task filed for a red target included); it is the same call, so a worktree that exists is reused.
  2.78.1 (B-119): a branch can't be checked out twice. When the pass's branch is already checked out in another
  worktree of the engine repo and that worktree is clean, the pass works there (its note says so). With uncommitted
  work there, or when it is the land script's own `gateWorktree`, the launch is refused with what to do (commit or
  stash there, or switch that folder to another branch) instead of starting a session that can't reach the code.
  `STUDIO_ENGINE_LANE_REQUIRED=off` lets such a session start anyway, as before.
  2.78.2 (item 7d): an engine-porter task with no engine record (added before 2.77, or without `--track`) got a plain
  lane copy of the studio. Now, when the studio names exactly one engine in `studio/game.json` `"engines"`, the launch
  records that track for it (`inferred`, an `engine.track_inferred` event) and the pass gets its engine worktree. With
  several engines the launch is refused, naming them and the command that sets the track:
  `npm run task -- track <T-ID> engine:<name> --by <you>` (a person, the orchestrator or a Producer/Director session;
  never a worker). `npm run task -- track <T-ID>` shows the record.  `npm run task -- track <T-ID> web --by <you>` (2.83) sets a task back to the web track. With no engine named, nothing changes (the
  engine's work lives in the studio). `STUDIO_ENGINE_TRACK_INFER=off`: no inference (a plain lane, the 2.78.1 way).
  2.78.2 (item 18): a track written without `engine:` (`"unity"`: `task add --track unity`, a record set by hand, an old
  `task.added` event) silently made the task no engine pass, so `task done --train` didn't queue it. Now a bare name
  the studio configures (`studio/game.json` `"engines"`, or an `engine/<game>/engine.json` track) reads as
  `engine:<name>` (`harness/engine-tracks.mjs readTrack`): `task add` and `task track` say so; a record or event is
  fixed once with an `engine.track_normalized` event. `task track` refuses an engine the studio doesn't configure and
  anything that is no track. Other tracks (`asset`, `web`) are untouched. `STUDIO_ENGINE_TRACK_NORMALIZE=off`: a bare
  name is no track (2.78.1).
  Backfill on upgrade: `npm run upgrade -- --merge …` (its post-merge step) gives every open engine-porter task with no
  track the studio's only engine (the record says `inferred: upgrade backfill`, an `engine.track_backfilled` event) and
  prints each one; with several engines configured it lists them for a person with the `task track` command, and an
  engine-porter whose track names no engine is listed too. By hand: `node harness/engine-tracks.mjs backfill
  [--dry-run] --by <you>`.
  2.84: the engine's target is merged into the pass worktree before each session (2.79.1); on a conflict that merge is
  aborted, so the session starts from a clean tree, and its note and the `engine.target_conflict` event give
  `npm run engine -- merge <T-ID>`, which a session may run (`git merge` is not on its allowlist, so no session can merge
  a lane into the target). The command works only in the task's own engine worktree (from its engine record; never the
  land script's `gateWorktree`), and an agent caller must hold the task's claim (a session launched for another task is
  refused; a person's shell may run it). A clean merge is committed at once; a conflict is LEFT in the worktree with
  each file named: edit it (small conflicts in project files usually want both sides kept), `git -C <dir> add <file>`,
  then `npm run engine -- merge <T-ID> --continue` (refused while `<<<<<<<`/`>>>>>>>` lines or unmerged paths remain).
  `--abort` puts the worktree back. Events: `engine.target_merge` (`started`, `conflict`, `done`, `aborted`). A launch
  that meets the same conflicted files as the previous launch, with no new commit in the worktree since, starts no
  session: the task is parked once for the Producer with the files named (the attempt ledger's same-blocker rule).
- **Sparse engine worktrees (2.86).** `engines.<x>.sparse` in `studio/game.json` = `{ "roles": ["engine-porter"],
  "paths": ["Assets/Rules", "tools/tests"] }`: a worktree made for a task whose role is listed is checked out with git's
  cone-mode sparse checkout (those folders plus the repo's top-level files; made with `--no-checkout` first, so the big
  folders are never written; git 2.38 or newer, else a full worktree and one line saying so). Every other role, and the
  land run's gate worktree, stay full (since 3.7.0 every other role gets a light copy: docs/ENGINE-TRACK.md). The brief says the worktree is sparse and which folders it has. A merge of the
  target touching files outside the folders needs nothing; a conflict outside them names those files and how to widen:
  `npm run engine -- lane <T-ID> --full` makes the worktree full (and keeps the task full if it is made again). A
  failed creation removes what it made (folder, registration, a new branch).
- **Engine worktree removal (2.86).** `npm run engine -- lanes` lists each engine worktree: sparse or full, its task's
  state, and whether it is safe to remove. One rule (`harness/engine-clean.mjs laneRemoval`): kept while a merge is in
  progress, with uncommitted work, while its task is claimed or queued for a train, or while an open task has commits
  not on the target; removed once its commit is on the target or its task is done or dropped. The branch is never
  deleted. The supervisor applies it every 30 minutes (`STUDIO_ENGINE_LANE_CLEAN=off` turns that off), as do the
  train after a landing and `npm run lanes -- prune`.
- **Done check.** A pass in its own repo is judged in that repo:
  - its branch has commits the target lacks, and everything on it is committed (2.84: a file git reports as modified
    whose bytes equal the committed blob, as a `.gitattributes` filter or Git LFS rule on a plain blob makes it, is not
    counted, and the row says it was ignored; the same rule holds in a lane copy's check and the session's account);
  - the visual check passes, when the task asks for one;
  - the engine's land run stands for the studio's verify. The studio's game checks don't judge it.
  `task done <ID> --train [--branch <b>]` queues the pass for its engine train. Plain `task done` runs the land gate
  at once.
  2.90: a big unit lands per slice. `task done <ID> --train --slice` queues the committed slice; when it lands the task
  goes back to ready (not done, a `task.slice_landed` event) and the next session continues on the landed target. A red
  slice comes back as any red branch does. `task done <ID> --train` without `--slice` queues the last slice and closes
  the task when it lands (unless its checklist still has open items: below). A hand-back that left commits on the task is progress: the watchdog's park
  (`STUDIO_LOOP_HANDBACKS`), the circuit breaker, the task budget's session count and the crew breaker don't count it.
  Parallel units of one system start from `studio/templates/port-plan.md`: one chore declares the members several units
  share, first, and every unit waits for it (`--after`); a unit never declares a shared member itself (two branches
  declaring the same member pass each lane's check and break the train).
  2.98: a unit carries its list as a checklist, and the list decides when it closes:
  - `npm run task -- add "<title>" --checklist-file <file>` (one item a line), or
    `npm run task -- checklist <ID> add "<item>" ...`; `... done "<item>"` (a porter does this from its lane; an item is
    named by its words or its number in `list`), `... skip "<item>" --why "<reason>"` (a reason is required), `... list`.
  - While an item is open, every landing is a slice: plain `task done <ID> --train` queues it and says "N checklist
    item(s) are still open: queued as a slice". The landing that finds the list empty (done or skipped) closes the task.
    `task done <ID> --train --final` closes it now; the open items go on its done line. A task with open items is not
    closed by a direct `task done` (no train) without `--final`.
  - `task show`, `task list` and the session brief say "7 of 12 done". The board lines in `studio/NEXT.md` do not (other
    readers parse the title).
  - `npm run task -- split <ID> --every <n> --by <name>` makes child tasks from the open items, n a child: each a normal
    task on the same engine track with its own lane and branch, its items as its own checklist. Use it when a second
    porter should work while the unit's slice waits for a train. The parent starts no new session, its queued slice still
    lands, and it closes by itself when its last part closes (event `task.split`; the parent's done line says "its parts
    landed"). Parts that change the same files clash at the queue door like any two lanes. `split <ID> --plan <file.json> --by <name>` makes parts that cannot: each with its own folders, an interface they share, and an integrator that starts last (harness/split-plan.mjs; `studio/game.json` `split.maxParts` 6, `split.requireIntegrator` true). Before a part exists one T4 request holds the plan against the code (harness/plan-check.mjs; `split.check` `auto`, or `off`): a blocker on a real line stops it, the changed plan is checked once more and then made with what is still open on the integrator's checklist. No model to ask never stops a split.
  - 3.00: every part (from `task split`, or a planner's `task add --split-of <parent>`) takes the parent's priority,
    track and lane unless its command sets them (the lane narrowed to the parent's entries the part's title names). A
    `--split-of` part is listed on its parent, so the parent starts no session; when its last part and its planner task
    are done and it has no work of its own left (an open item, a lane in a train), it closes as "split into T-a, T-b".
    A planner session pinned to a split task may run `task lane` / `task track` on the parts of the task it splits, and
    nothing else (not the parent, its own task, other tasks, "all"/"none" or `--wide`).
- Lanes of an engine task (3.00) are paths in the engine's own repository. `task add` with no lane guesses one from the
  engine repository's tree at its target branch (paths, file names and class names such as `BoatPanel` in the title);
  nothing found guesses none and says so. A lane set at add or with `task lane` is checked there: the main checkout's
  spelling of the engine project (`engine/_<name>/Assets/...`) is corrected, a new path in an existing folder is kept,
  anything else is kept with a note naming the nearest real path. A web task's lane is checked in the main checkout.
  - 2.99: the brief of a session shows the first 8 open items and the count of the rest, and tells it to commit and mark
    each item and to queue what is committed (`--slice`) rather than hand back with nothing. A task with more open items
    than `studio/game.json` `task.checklistSplitAt` (8; 0 = off) is told to the producer once for each open count (event
    `task.split_advised`, and a line in `task show`): "T-x has 23 open items: split it". Nothing splits by itself. A
    hand-back with no commit and no item done gets one added line in the task's hand-off file.
  - One rule decides whether a landing closes a task (`harness/task-checklist.mjs` landingKeepsOpen): `--final` closes;
    open items, open parts of a split, or the slice mark keep it open. The `--slice` mark stays for a task with no list.

## The train as the landing path (P5.2, P9.7)

`task done --train` queues the branch. Each Line Producer pass (`enginePass`, inside the supervisor's loop) looks at
every engine queue and starts `task train --engine <name>` detached when the engine's slot is free (below). Its output goes to
`.studio/line/<name>-train.log`, and the start is logged in `.studio/line/actions.jsonl`. From there the train does
what it did before: a merge-tree check against the target, ONE land run (the studio's land script), bisection when
the run is red, then it closes the tasks.

2.96: list files that only grow merge as a union. Wiring tasks often each add a line to the same registry array or
test list; every pair conflicts, so the train took one per train. `"merge": { "union": ["Game/Sim/registry.cs",
"tools/SimTests/*.txt"] }` in `studio/game.json` engines.<x> lets the train merge such a file when two lanes (or a lane
and the target) conflict ONLY in files those globs name, and in each such file both sides only ADDED lines to the
common base, or LENGTHENED a line (2.97: one run of text put into it, such as a name appended to one quoted list; a line
both lengthen keeps the target's text, then the lane's; the same text once). The merged file has, at each place, the target's (earlier lanes') added lines first, then the lane's; a
line both added there is kept once (a line with no letter or digit, such as `},`, is always kept). It is done on git
blobs with a temporary index, never a worktree. Anything else stays a conflict as before: a removed or rewritten line,
a file not listed, a binary file, a rename or a mode change. The train's log, one `task.train.<x>.union` event,
`train status` and the summary name each file ("merged as a union: Game/Sim/registry.cs"); the commit says
`Union-Merge:`. The queue's own compile check and the rules check see the same merged tree, and the compile check
and the tests decide. What it cannot know: two lanes that add the same key with different values both stay, and a
line both add on purpose twice is kept once. When it refuses, the lane's reason (`deferred` or `conflicts with the target`) ends "merge.union did not apply: <file> line <n> was rewritten, not only lengthened" (or names a file not listed). With no `merge.union` every merge is as before. A `landMany` command
merges the branches itself, so the train does not use `merge.union` with one.

2.99: files where the newer side wins. `merge.union` helps only when both sides ADD lines. A small generated JSON file
that both sides rewrite (a "pin" holding a commit id, its date and a fingerprint) needs another rule:
`"merge": { "newer": [{ "file": "tools/SimTests/pin.json", "field": "date" }] }`. When two sides conflict only in files
that `merge.union` and/or `merge.newer` name, each `newer` file is taken whole from the side whose top-level `field` holds
the later date (an ISO date such as `2026-11-21T08:00:00Z`), and the merge goes on. A missing field, one that is not a
date, a file that is not JSON or two equal dates leave it a conflict, as does any conflicted file no rule names. The log,
the `task.train.<x>.union` event, `train status` and the summary say "tools/SimTests/pin.json taken from T-12: its date
is later" (or "from the target"); the commit says `Newer-Merge:`. It works where the union does: the queue door, the
batch's conflict test, the land merge and the queue check below. As with a union merge, the result is still compiled and
tested before it lands, so a wrong pick is caught as a red, not landed. List only files a test checks.

2.99: waiting lanes are tested against the target while they wait. A lane was tested when it was queued and again when a
train took it; a tagged or held lane could wait for days while the target moved, then be handed back in the train's
first minute. Now the Line Producer, at most every `"queueRetestHours": 6` (0 turns it off) and only when the target has
moved since a lane's last test, merges each waiting lane (tagged and held ones too) with the target alone, the way the
train does (refs only, `merge.union` and `merge.newer` included; no checkout, no editor, no heavy lock). A lane that no
longer merges is handed back now, with the train's words and a `task.train.<x>.dropped` event (meta `check: "queue"`),
so its owner brings the target in while the work is fresh; a lane that became empty is handed back as the train would.
It does not run while a train runs (the train does its own test). A pass costs one `git merge-tree` per lane whose
target moved (a few more for a lane that conflicts); the record is `.studio/engine/<x>-queue-check.json`.

3.00 (k): a queued lane does not block new work on its folders. Once queued, its branch no longer changes, so it lets
go of its folder claims. A new engine task whose folders meet the queued lane's starts built on it (stacked): its
worktree is cut from the queued head, not the target, and it waits for that lane (`task after`; `studio/task-holds.json`
`stackedOn`). Its start is not held for it. A train lands the two together when the base comes earlier in the batch
(a base queued again goes ahead of the lanes built on it). A stacked lane never lands on a tree without its base: when
the base is handed back, parked or closed without landing, the stacked lane stays queued, is not blamed, its task gets
one held event, and `train status` and `task show` say "T-b is built on T-a, which was handed back: it waits". A person
ends a stack with `npm run task -- after T-b --remove T-a --by <name>`. Only one level by default:
`"stackDepth": 1` (0 turns stacking off; a task whose folders meet a lane that is itself stacked starts from the target
as before and its brief says why). Only a task whose engine branch does not exist yet is stacked. Web lanes (the game
merge train) are not stacked.

2.78.2 (item 18): `task done --train` on an engine pass it can't queue says why and exits 1 (a
`task.train.not_queued` event), never going on as a studio lane in silence. The reasons
(`harness/engine-tracks.mjs engineTrainVerdict`) are: an engine-porter task whose track names no engine (or with
several engines and no track), with the `task track` fix; `STUDIO_DONE_UNITY_GATE=skip` (the engine gate and train
off); an engine whose work is in its own repo but has no land command. An engine with no land command whose work is
in the studio, or an engine-porter in a studio with no engine, trains as a studio lane, and done says so.

Engine trains run beside the web train and beside each other. They compete only for `machine:heavy` and RAM.
`npm run task -- train --engine <name>` still starts one by hand, and `npm run line -- status --json` shows the
`engines` rows: queued, running, expected minutes, and why each one waits.

## The engine slot, and the quiet window (P5.3, 2.79)

The owner's order is train > builder verifies > Unity/art > soaks. **2.79:** an engine train starts when the engine's
own slot is free (`STUDIO_ENGINE_SLOTS`, default 1; see "The engine line" below): game trains and verifies never take
that slot and the engine land never takes a game slot, so an engine train neither waits behind a game train nor needs
`train auto off` to get the machine, and game trains don't wait behind it. Free RAM is the land's own heavy wait (it
queues for its RAM and never starves a game job). The Line Producer's `engines` rows say "the <engine> slot is free" or
which engine land holds it.

The older quiet window (2.77.0) is kept for an engine that wants a quiet machine: `"window": "quiet"` in its engine
config, or `STUDIO_ENGINE_WINDOW=quiet`, and whenever the engine line is off (`STUDIO_ENGINE_SLOTS=0` or `off`). Then
the train starts only when all of these hold:

- no web train is running (its lock is held);
- no other job of the same heavy kind is running (for Unity, another Unity job);
- free RAM is at or over the engine's floor;
- CPU is under 75%;
- no web lane is waiting for the train. There is one exception: once the engine queue has waited
  `STUDIO_ENGINE_TRAIN_MAX_WAIT_MIN` (default 120) minutes, it goes anyway, so it is never starved.

The Line Producer doesn't start the same engine's train again within 3 minutes.
`STUDIO_ENGINE_TRAIN_AUTO=off`, or `"trainAuto": false` for one engine, leaves starting it to a person.

**Finished work is queued by the harness (2.85).** When a session hands an engine task back with a note that says the
work is done or ready, and its branch has commits ahead of the target, the Line Producer's engine pass runs the checks
`task done --train` runs and queues the branch itself (`task.train.<x>.queued` with `meta.auto: "ready hand-back"`); failing
checks queue nothing and say why once (`task.train.<x>.not_queued`). `STUDIO_ENGINE_AUTO_QUEUE=off` turns it off. A task
never carries its own queue or batch rule: `batchMax` decides.

**A batch window (2.84).** A land run takes 22 to 40 minutes whatever the number of branches in it, so a train that
starts with one branch while more are minutes away spends a whole run on one task. `"batchMin": 4, "batchWaitMin": 12`
in an engine's config makes the Line Producer's automatic start wait while fewer than `batchMin` branches are queued,
the oldest has waited less than `batchWaitMin` minutes, and at least one running session works on a task of that
engine whose branch is not queued yet (no such session: nothing is coming, it starts at once). `STUDIO_ENGINE_BATCH_MIN`
overrides `batchMin` (default 1: start as soon as one branch waits) and `STUDIO_ENGINE_BATCH_WAIT_MIN` overrides
`batchWaitMin` (default 0: never wait); the game train's `STUDIO_TRAIN_MIN` and `STUDIO_TRAIN_WAIT_MIN` work the same way.
A branch that lands alone at the head of the queue never waits, and one behind others does not count toward
`batchMin`. A person's `npm run task -- train --engine <x>` always starts at once. The start of a wait is one
`task.train.<engine>.batch_wait` event (the numbers in its meta); `npm run score` prints "Branches per land run".

The land run itself still takes `machine:heavy` as that engine's job kind, with its RAM and its free-RAM floor.

**Controlling the train (2.84).** The commands, all for engine `<x>`:

- `npm run task -- train --engine <x> --only T-a,T-b`: this train takes only those queued tasks, in queue order; every
  other lane stays queued. An id that is not queued is refused before anything starts, naming it.
  `STUDIO_UNITY_TRAIN_ONLY="T-a,T-b"` is a deprecated alias of `--only` (it was a studio's local patch); use `--only`.
- Lane tags: `npm run task -- done <ID> --train --tag <word>` queues the lane with a tag, and
  `npm run task -- tag <ID> <word>|none` sets or clears it any time before it lands (on the engine record and the queue
  entry; a `task.tag` event). `npm run task -- train --engine <x> --tag <word>` takes only lanes with that tag. A train
  with neither `--only` nor `--tag` (the automatic start, a plain `train --engine <x>`) takes only untagged lanes: a
  tagged lane (an art batch) is never swept into a general train.
  2.98: when no untagged lane waits and tagged lanes do, the automatic start runs a train for the tag whose oldest lane
  was queued first, as `train --tag` does. It decides this before any full land run of the target alone. Set
  `"tagsWhenIdle": false` in the engine's config to leave tagged lanes to a person. `train status --engine <x>` says
  which rule applies on its tagged-lanes line.
  2.99: on a busy line the untagged queue is never empty, so a tag group could wait for days. `"tagMaxWaitHours": 24`
  (the default; 0 turns it off) runs a group whose oldest lane has waited longer than that as the next train, ahead of
  untagged lanes. The wait counts from when the lane joined the group: the time its tag was set (`task tag`, or
  `task done --train --tag`), else when it was queued. A re-queue or the same tag again keeps that time; a new tag starts
  it again, because until then the lane rode untagged trains. One group at a time, the oldest first, and after a tag
  train one untagged train runs before the next overdue group. `train status` and the Line Producer's log say "tag art
  has waited 26 h (limit 24): it runs next". `"tagsWhenIdle": false` turns both roads off.
- A batch cap: `"batchMax": 6` in the engine's config (`STUDIO_ENGINE_BATCH_MAX` overrides it; 0, the default, is no
  cap): a train takes at most that many lanes, the rest wait for the next train.
- One batch (3.00). A train takes the oldest queued lanes, up to the cap, of every Play Mode class: a mixed batch runs
  only the mapped Play Mode fixtures, and `landParts` lands the lanes that need no Play Mode first. Held lanes, tagged
  lanes (unless it is that tag's train), lanes waiting for the target and lanes that cannot go are left out. A lane
  marked alone (3.31) never ends a batch: at the head of the queue it is taken by itself; behind other lanes it is
  skipped, keeps its place and is the next train, by itself (a batch passes it at most once). Order: `--only` and
  `--tag`, then held, then alone, then the cap. The train's start
  event and `train status --engine <x>` say why the batch is what it is ("6 of 14 queued: cap 6; 8 wait").
  `batchGroup` and `batchSkipFirst` (2.84, 2.98) are no longer read: a studio that still sets them gets one log line
  per train saying so; remove them from `studio/game.json`.
- Late boarding (3.00). From the train's start until its first land run, lanes queued since the pick may join. After
  the batch's compile and rules checks (and again after each boarding round), the train reads the queue and takes the
  lanes the pick would take, in queue order, up to the cap. Each is merged on top of the batch (the train's own merge,
  `merge.union` and `merge.newer` included), passes `preLand` and `preQueue` as the batch did, and the bigger tree gets
  the compile check and the rules check; shards whose key did not change are kept, so a lane that changes only files no
  shard reads boards for the cost of the merge and compile. Before anything runs, the train adds up the recorded times
  (the median of each shard's last runs) of the shards that would run: a lane whose boarding would add more than
  `"boardMaxMin"` (default 10) minutes does not board now, and a lane for which a shard with no recorded time would run
  does not board either. A lane that does not merge, compile or fit stays queued for the next train's own checks, is not
  handed back, and gets one log line saying why. A red check of the bigger tree takes that round's lanes off again (they
  wait, nobody is handed back), the batch keeps its green and boarding stops. At most `"boardRounds"` (default 3)
  rounds, never once a land run has started, never on an `--only` or alone train; a tag train boards only its tag.
  `"board": false` turns it off. The log, the `task.train.<x>.boarded` event and the landed summary say who boarded and
  what it cost ("T-9, T-12 boarded after the rules check: 0 shards ran, 14 s"). The check ahead starts after boarding,
  for the lanes still waiting.
- Who rides when (3.00). A lane left out for a conflict with a batch lane, or left behind by boarding, keeps its place
  in the queue, so it is at the head of the next pick. `train status --engine <x>` says for each waiting lane which
  train it rides ("next", "the one after (cap 8)") and how long it has waited.
- 2.98: an empty lane is refused. A branch whose commits change no file (only a merge of the target, say) is refused at
  the queue door, and a train hands such a lane back with "empty lane: nothing to land (its tree adds nothing over
  <target>)". Its task stays open.
- 2.98: the train reads `engines.<x>` again before each step: the batch, the compile search, the rules check, each round,
  each land run and the full run. A change is one log line and a `task.train.<x>.config_changed` event ("config changed
  while this train ran: rules.focus.splitMax 3 -> 1"). A step already running keeps its values; the repo and target do
  not change during a train.
- 2.96: a held lane is left out before the batch is picked. A queued lane whose task waits for another task
  (`task after`) is not a candidate, even with `--only`: it sets no class, takes no seat and is not deferred. It stays
  queued. `train status --engine <x>` lists it once ("T-12 held: waits for T-9 (task after)"), and a
  `task.train.<x>.held` event says so the first time only. The first train after the hold clears takes it.
  A hold set after a train started still counts: before each land run the train reads the holds again. A lane held by
  then leaves this train (still queued, not handed back, not blamed); the other lanes run as a new set, so a rules
  green for the old set does not stand.
- 2.96: a lane that cannot go does not decide the batch. A lane deferred or handed back after the pick (it conflicts
  with the target or with a lane before it, or does not compile with one) is taken out and the batch is picked again
  without it, at most three times. So its class and seat go to lanes that can ride ("picked again without T-21").
- 2.85: `npm run engine -- play-plan --branch <b>` (or `--paths a,b`) prints which class and Play Mode filter a branch
  would get and names the paths no `play.focus.map` entry takes; `train status --engine <x>` says when the running land
  run is the daily full run and lists the tests the target itself fails in it (see docs/NATIVE-ENGINE.md, "The
  target's own red in the full run"); `task done --train` refuses a branch the train handed back that has changed only
  by merges of the target since (`--again` overrides it).
- `npm run task -- train cancel --engine <x> --by <name> [--why "…"]`: writes `.studio/train/<x>-cancel.json` (the train
  id from its lock) first, kills the train's process tree (its land run with it; `taskkill /T /F` on Windows) and waits
  up to 30 s. The train ends its own run too (3.31): it sets `STUDIO_TRAIN_CANCEL` (internal: `<cancel file>|<train id>`), and the wrapper of every run it starts (`harness/run-limited.mjs`: land, rules, compile) looks for that file every 2 s and ends its own child's tree (`taskkill /PID <child> /T /F` on Windows, no process list); the run counts as cancelled, not red or timed out, and nobody is handed back (Windows, process list unreadable after one retry: `taskkill /PID <pid> /T /F` for the train's own pid, only when its
  start matches the lock's record; else nothing is killed and the message gives that command), puts the gate worktree back (`git merge --abort`, `git reset --hard <target>`, `git clean -fd`; only a
  linked worktree of the engine repo, never its main checkout or a lane), deletes the train's integration refs, removes its rules
  checkouts (`.studio/tmp/rules-<train>-*`, about 1.3 GB each; the message says how much it freed) and
  releases its lock. The queue is left as it was: nobody is handed back or blamed (`task.train.<x>.cancelled`). It does
  not turn the automatic start off; it prints the command that does.
- `npm run task -- train auto off|on --engine <x> --by <name> [--why "…"] [--hours N]`: the Line Producer's automatic
  start for that engine (`.studio/train/<x>-auto.json`). Off, it starts no train for `<x>` and says why (a
  `task.train.<x>.auto_off` event at most once an hour); `--hours N` turns it back on by itself after N hours. A person's
  `train --engine <x>` still starts one. `STUDIO_ENGINE_TRAIN_AUTO=off` still wins. Without `--engine`, `train auto` is
  the game train's daemon, as before.
- `npm run task -- train hold <ID> --why "…" [--until <time | 2h | 30m>] --by <name> [--engine <x>]` and `train release <ID>
  --by <name>` (3.20): a held lane keeps its place in the queue but every pick leaves it out (the batch, boarding, the check
  and land ahead, the queue compile's waiting set; the web train too), and `train status` lists it with who, why and until.
  Its builders may still work on the task. `--until` lifts it by itself (`task.train.hold_lifted`); the other events are
  `task.train.hold` and `task.train.release`. A time block (`task block <ID> --until <time>`) keeps a queued lane off
  trains the same way. A hold is read inside the train lock at the moment of the pick. After a person's `train cancel` the
  automatic start waits `engines.<x>.cancelGapMin` minutes (default 2; 0 turns it off) so a hold can be set first; status
  says "auto-start waits until HH:MM UTC after the cancel", and a person's `train --engine <x>` still starts at once.
- Who may cancel or switch: the board-decision verdict (`mayDecide('board')`): the owner, the owner's stand-ins,
  Producer/Director sessions and outside agents; never a launched worker session.
- After a reboot: `npm run studio:boot` clears a stale engine train lock (its process gone), leaves the queues as they
  are and says how many branches each engine has queued; the automatic start then resumes them (unless auto is off).
  `npm run studio:boot -- install [--remove] [--dry-run]` registers (Windows: a Task Scheduler task at logon,
  `schtasks /Create /SC ONLOGON`) or prints (Linux/macOS: a crontab `@reboot` line or a systemd user unit; nothing is
  changed) the hook that runs `studio:boot` after a reboot.

**The engine line (2.78.1, B-117).** A Unity land (8 GB, 2 GB VRAM) used to take one of the game's `STUDIO_HEAVY_SLOTS`
and go as a landing: with few slots a game train's flake re-run waited 20+ minutes behind it. Now an engine land
(`harness/unity-gate.mjs`, any engine) takes the engine line instead: at most `STUDIO_ENGINE_SLOTS` (default 1; read
live like the heavy slots) engine lands at once, never a game slot, so builders and the game's train keep every game
slot. Its RAM, VRAM and threads still count in the budget every job is admitted against. It gives way to the game's
train (the owner's order, train > builder verifies > engine): it doesn't start while a game train's verify holds a
slot, while a game landing waits in the queue, while the train-wait marker (M6) is up, or while a quiet hold is (a flake
check's quiet re-run, the chain-breaker push). A land that waits too long is refused (never red) and the engine train
tries again as before. The line needs a fresh machine scan (`npm run machine`; older than `STUDIO_MACHINE_MAX_AGE_MIN`
counts as none): with none, the slot count is the only guard on the machine, so the land keeps sharing the game's slots
(it still gives way to the train). The scan must also show room for both at full size: the engine land's claim plus one
game job (the `heavy` kind's claim, `studio/machine-budget.json` `jobs.heavy`) within the usable RAM (total minus
`STUDIO_RESERVE_RAM_GB`) and the logical cores with no overcommit; a smaller machine (a 4-core runner: 4 + 2 threads on
4 cores) keeps sharing the game's slots, and the land says why. On Windows every heavy wait takes a scan of its own
(for the commit headroom), so a scan alone is not enough. `STUDIO_ENGINE_LINE_ROOM=off` opens the line on any fresh
scan. `STUDIO_ENGINE_SLOTS=0` or `off`: the 2.78.0 behaviour (a game slot, a landing).

**Room for an engine land (2.79.1).** No RAM is reserved for a land that isn't queued. While a land is queued, or near (an
engine-porter task's porter ran `task done --check` in the last `STUDIO_ENGINE_NEAR_MIN` (30) minutes), and doesn't hold its
slot yet, the Line Producer holds new heavy starts back (a quiet hold tagged `engine-land`; builders keep coding, running
verifies finish, the land ignores the hold) until the land holds its slot, then releases it at once. If the running
verifies are expected to finish soon (elapsed against `STUDIO_ENGINE_VERIFY_TYPICAL_MIN`, 10; within `STUDIO_ENGINE_WAIT_SOON_MIN`,
5) it waits for that gap; if not and free RAM is still short, the builder cap steps down one at a time every
`STUDIO_ENGINE_SCALE_STEP_MIN` (3) minutes (none is stopped). Bounded by `STUDIO_ENGINE_HOLD_MAX_MIN` (30): then released,
the land stays queued and `line.engine_hold_expired` says why. The land's own RAM wait is `STUDIO_ENGINE_LAND_WAIT_MIN` (20),
or the hold's time plus 5 min while the Line is making room. The RAM a land needs is the engine table's floor until a passed sampled run of its kind exists (`.studio/engine-ram.json`, `machine.sample`; with
`"sample": false` it stays the table; `STUDIO_ENGINE_RAM_RUNS=0` also keeps the table); then the highest peak of that kind's last passed runs plus `STUDIO_ENGINE_RAM_MARGIN_GB` (1.5), never under
`STUDIO_ENGINE_RAM_MIN_GB` (4). The owner's `STUDIO_UNITY_MIN_FREE_GB` and the lane's tuned `ram-floor` still win.
What a land HOLDS for others (the Line Producer's engine hold, the train-first check of other heavy work) is the p90 peak of its kind's kept runs when there are 5 or more, never under that floor and never over the machine's RAM less `STUDIO_RESERVE_RAM_GB`; the message says which ("15.5 GB measured, p90 of 12 runs"). The land's own wait before it starts stays the floor.

**Hardware-aware scheduling (3.41, `STUDIO_RIG_LIVE`, on by default since 3.5.0;
`=off` is the escape hatch until it is removed).** With it on, five things change. Off, nothing does.
- Live memory. Before a heavy job is admitted, memory is read now by a memory-only probe (the scan's own source:
  on Windows the two memory classes, on Linux `/proc/meminfo`, on macOS `vm_stat`), bounded by 3000 ms.
  At most one probe runs every 5 s in a process. A probe that fails or times out uses the last scan, never
  "plenty". The slot record's `mem` says which it used (`live` or `scan`, and why). Tests set the live reading
  with `STUDIO_TEST_LIVE_MEM` (`{"freeGb": 3}`, or `fail`), beside `STUDIO_TEST_MACHINE`.
- Measured needs, one rule. A kind's need is the highest peak in its kept record. With 3 records or more that replaces
  the table or set figure, up or down. With 1 or 2 a peak only raises the figure. With none the figure stands. This
  holds for harness kinds (`.studio/heavy-peaks.json`, from `npm run heavy -- run --kind`), studio kinds and land kinds
  (a land kind with fewer than 3 passed runs never goes under the engine table). A verify still sizes itself from its
  test workers. The catch-all `heavy` kind mixes commands, so it keeps its figure; a land run's claim keeps its floor.
- Engine land runs at once. With `STUDIO_ENGINE_SLOTS` unset the engine line is what fits: (live headroom minus
  `STUDIO_RESERVE_RAM_GB`) divided by one land run's need, at least 1, never more than the gate copies (2 with a usable
  second gate, else 1). A set `STUDIO_ENGINE_SLOTS` still wins. Two runs at once still need everything `parallelUse`
  asks for. The one-editor cap on Unity land runs becomes the gate copies, since each copy is its own project folder.
  Any other Unity editor (a bake, a graphics run, a builder's own editor in its lane) still runs alone: a land run
  waits for it, and it waits for a land run. A set `STUDIO_HEAVY_MAX_UNITY` (or `maxConcurrent`) still wins.
- A running Play Mode stage is kept whole. While a land run of a Play Mode kind runs, a new heavy job starts only if
  the headroom less its need still holds the reserve plus what that run has yet to grow to its measured peak. Else
  it waits like any refused claim. The supervisor's session cap counts the same amount.
- The record. A Play Mode land run's `engine.land` event gets `ram: { startHeadroomGb, minHeadroomGb, samples }`. It is
  read from the supervisor's samples and the run's own sampler in the stage named "play" (else the whole run, with the
  live read at its start). It shows how low the headroom went while Play Mode ran, next to how long the run took.

**Engine first by default (2.81).** A studio with exactly one engine in `studio/game.json` gives that engine the push
below without anyone switching it on: engine work is the longest and costliest queue (in the crew's first week 16% of 67
land runs passed and a queued port waited up to 9.4 h for its train). `npm run mode -- engine-push off --by <who>` turns
it off and it stays off; an explicit push (another engine, or with an end time) wins; a timed push that ended falls back
to this default. A studio with no engine or several has no default.

**Engine push (2.79.1).** `npm run mode -- engine-push [--engine <name>] [--until <HH:MM UTC>|off] --by <who>` (and `engine-push off`)
puts one engine first: its ready porters head the plan and may use every builder slot, the game's tasks get what is left;
the engine hold starts as soon as a land is queued and has no time limit; the engine line gets 2 slots
(`STUDIO_ENGINE_PUSH_MIN_TOTAL_GB`, 24: the RAM both need) instead of `STUDIO_ENGINE_SLOTS`'s 1. Nothing is cancelled. A board
decision: the owner, the orchestrator, a Producer or Director session; never a worker. On, off and expiry post one Studio Status
line and a `mode.engine_push` event; `studio:status` and the Line's status show it. State: `studio/mode.json` `enginePush`.

**Room for builders.** A running engine train keeps its land run's RAM off the room for builder sessions between its
land runs too (the supervisor's session cap and the Line Producer's rig; `heavy-budget.mjs` `engineTrainReserve`). The
size written to its lock is the land's measured p90 (`heavy-jobs.mjs` `engineHold`, the size the Line's land hold uses),
else the engine table's `rig.ramGb`. While a land holds its slot its claim counts instead (and `STUDIO_RIG_LIVE` counts
what that run still grows by), never both. `STUDIO_ENGINE_TRAIN_RESERVE=off` turns it off.
3.5.1: the train holds that RAM only while it runs an editor or is about to: the stages compile, land, the full rules run,
deciding, the overseer window and waiting, and while its lock names no stage yet. While it boards or runs the rules
check it holds none (each rules part claims its own measured RAM), and the Line Producer's land hold neither holds nor
steps builders down. Both read one answer (`harness/train-ram.mjs`). A lock counts only while its process is the one
that wrote it (its recorded start time): a pid another program took over counts for nothing.

**Twins (2.78.1).** `"engines": { "unity": { "twins": ["web/my-game/sim/**"] } }` lists the game paths whose change
needs a twin in the engine slice (a fuel ladder's "Unity models" step). When a game task touching one lands, the Line
Producer adds the twin task (docs/LINE-PRODUCER.md). None are listed by default.

- **Recorded durations.** Every land run that runs to the end (pass, red or conflict) records its length in
  `.studio/engine/durations.json`. The median of the last 12 runs becomes the expected minutes; until there are any,
  the table's number is used.
- **Infrastructure aborts.** An abort such as out of memory, a licence failure or the editor being killed is still
  NOT RUN, never FAIL (2.73.2). The train tries again, nobody is handed back, and the branch stays queued.

## Self-tuning (P5.4)

```bash
npm run engine -- tune unity                                   # the values, and what may be tuned
npm run engine -- tune unity lod-bias 1.5 --by porter-a --why "less pop-in on the apron"
npm run engine -- tune unity batch-flags "-nographics -stripEngineCode" --by porter-a --why "faster land runs"
npm run engine -- tune unity ram-floor 10 --by porter-a --why "the slice needs less"
npm run engine -- tune unity volume --unset --by porter-a --why "back to the default"
```

An engine lane changes these settings itself, with no owner gate:

- `quality-level`
- `volume`
- `lod-bias` (0.1 to 8)
- `batch-flags` (up to 12 plain `-flag` or `-flag=value` words)
- `ram-floor` (0 to 64 GB)

The owner can narrow the list with `engines.<x>.tune.allow`. The values live in `studio/engine/<engine>-tune.json`,
which is not a protected file. Each change is logged three ways: the decisions log (`.studio/decisions.jsonl`, action
`engine-tune`, with the command that undoes it; `npm run decisions -- --action engine-tune`), an `engine.tuned`
event, and a line in `studio/engine/LOG.md`.

Any other key is refused. The land command, the target, the exit contract and the rig cost stay in
`studio/game.json`, with the owner.

Where each setting takes effect:

- `ram-floor` is the free RAM the engine's land runs wait for. The owner's environment setting (for example
  `STUDIO_UNITY_MIN_FREE_GB`) wins over it.
- `batch-flags` reach the land command as `{flags}`, and as `STUDIO_ENGINE_FLAGS`.
- Every value reaches the land command as `STUDIO_ENGINE_TUNE` (JSON) and `STUDIO_ENGINE_TUNE_FILE`.
  `STUDIO_ENGINE` names the engine.
- The project's own land or build script applies quality level, volume and LOD bias. The harness never edits a
  project's settings files.

## The visual check (P5.5)

A pass added with `--visual-check` or `--refs` closes only when a person or a reviewing agent has judged it. Nothing in
the harness scores a picture. `task done` and `node harness/done-check.mjs <ID>` list what is missing.

The check needs four things on record:

1. **Fixed-camera before and after shots.** Use the same camera names in both, one PNG per camera, in
   `.studio/proof/<T>/visual/`. The visual proof's pixel check applies: no blank frame, and no near-identical pair.
   ```bash
   npm run visual -- capture <T> before|after                     # the game's own capture command, or --godot
   npm run visual -- shots <T> --before b/apron.png --after a/apron.png --by <you>   # an engine's own screenshots
   ```
2. **Each real-thing asset beside a reference photo the studio provides.** The photo is a local file: the task's
   `--refs`, or the assets reference folder (`engines.<x>.visual.refs`, default `assets/reference/`). A link is
   refused, because the harness never downloads photos. Every `--refs` photo must be used by an asset.
   ```bash
   npm run visual -- asset <T> --name "hangar" --shot shots/hangar.png --ref hangar-front.jpg --by <you>
   ```
3. **The builder looked at its own shots**, after the last shot changed, and said what it saw:
   ```bash
   npm run visual -- looked <T> --by <you> --note "trusses look heavy against the photo; doors fine"
   ```
4. **A review by someone who is not the builder**, on the current shots. "The builder" means any agent that started
   the task, recorded its shots or assets, or said it looked. The reviewer gives "looks real" or "looks toyish",
   with notes, and only "real" passes:
   ```bash
   npm run visual -- review <T> --by <reviewer> --score real|toyish --notes "proportions match the photo"
   ```

`.studio/visual-checks/<T>/side-by-side.html` shows the before and after pairs, and each asset beside its photo.
Every review, and `npm run visual -- send <T>`, queues one path line for the owner through the Communicator: it goes
to `.studio/comm/notices.jsonl`, is posted in the Communicator's next pass, and tags nobody. `npm run visual -- status
<T>` shows where the check stands.

## The rules check, the stage report and native mode (2.82)

Before the long land run the train runs the engine's cheap rules check on the batch as it would land, and hands back
the lane that turns it red (cause `rules`) without a land run. A land command can report what each of its stages took
(`STUDIO_LAND_RESULT`), which the scorecard's engine block shows. A studio whose game is the engine build is native:
builder tasks go on the engine track and the web presentation and porting steps are off. All three are in
[NATIVE-ENGINE.md](NATIVE-ENGINE.md).

### What moves a shard's key (3.00)

With `rules.shards.keep: "reads"` a shard's green is kept until a file it reads changes. A changed file moves the
key of a shard that reads it, and of no other. Mapped shards come from `focus.map` and `focus.auto`; whole-tree
shards are `focus.smoke`, `shards.rest` and the filters listed in `shards.filters`. "In" means the file moves that
shard's key.

| A changed file that is ... | mapped shards | whole-tree shards |
|---|---|---|
| under `rules.ignore`, or outside `rules.paths` | out | out |
| matched by `rules.focus.ignore` | out (its own files too, with `shards.ignore`) | in; out with `shards.ignore: true` |
| a loose file (no shard takes it) matched by `shards.looseRestOnly` | out | in |
| under `focus.shared` | in (every mapped shard) | in |
| one a map entry or an auto system takes | in (that shard only) | in |
| any other loose file | in (every mapped shard) | in |
| not matched by the shard's own `shards.reads` list | (no effect) | out |

- `rules.shards.ignore` (default false): `focus.ignore` alone only says what selects no focus part. Set it to true
  when no rules test reads those files at all. The smoke test included. Then an art-only or view-only batch runs no shard.
  Until then `rules show` says the whole-tree shards run again on such a change.
- `rules.shards.looseRestOnly`: a list of regexes for loose files only the whole-tree shards read (generated data, a
  test project's settings).
- `rules.shards.reads`: `{ "<filter>" or "smoke" or "rest": ["<regex>", ...] }`, the files a whole-tree shard reads.
  Unset, it reads the whole tree. Name only what you know; a file left out never runs that shard again.
- A list with a pattern that is not a valid regex is refused whole: the check and `rules show` say so, and the shards
  act as if it were not set (they run more, never less). The backstop `shards.freshEveryHours` still applies.
- A shard that runs again says why, in the log and in `rules show`: "ran again: 3 file(s) it reads changed since its
  last green: a/b.cs, ... (whole tree)".
- 3.40 (w): when two or more mapped shards run again only because of loose files (no shard owns them, so every mapped
  shard reads them), the log says "N shard(s) ran again because of M file(s) no shard owns (dir/ n)", the
  `engine.rules` event carries it as `shards.loose` ({ files, dirs, sample, shards, of }), and the daily digest says so
  once 2 checks in 24 h did it to every mapped shard. It only reports: it keeps and runs exactly what it did before.
  Whether those files may get an owner (`rules.focus.map`) or go to `looseRestOnly` depends on what your mapped shards'
  tests read; `npm run engine -- config-diff` shows what a proposal would keep.
- 3.20: a shard's kept green is keyed by its command, the content of what it reads and the settings in
  `rules.keyEnv` (a list of variable names, default empty: `"keyEnv": ["TEST_FLAVOR"]` for a setting the test command
  reads and that changes its result). Never the whole environment: another `STUDIO_*` variable, a `.env` edit and
  `studio:reload-env` move no key. (`rules.env` values and `STUDIO_DOTNET`, which the harness puts into the command, still
  count.) The reason a shard ran again names what changed: "its command changed", "N file(s) it reads changed ...: a, b",
  "setting NAME changed (rules.keyEnv)", "input folder X (e.g. <file>) changed" (the folder of `rules.inputs` whose files differ from the last green's) or "a rules setting (...)
  changed". Each kept green now notes its command, settings and inputs (hashed) for that; a green kept by 3.1 has no note,
  stays valid under the same key, and says "kept before 3.20, which did not note which" if it has to run again. A studio
  that sets no `keyEnv` keeps every 3.1 green: no full run is needed after the upgrade.
- 3.20: `rules.inputsIgnore`, a list of plain repo paths (files or folders under `rules.inputs`, no glob), names input files
  that runs write themselves (a save file a play test rewrites). They are left out of the inputs fingerprint and of the
  per-file digests, so a land run that rewrites them no longer runs every shard again; they are still copied into the
  checkout. It is a separate key because `rules.ignore` means "the tests never read this" and applies to the tree, not to
  the git-ignored inputs; mixing them would change what an existing `rules.ignore` does. Without it nothing changes.
- 3.30: `rules.inputsWritten` (`"ignore"`, the default, or `"keep"`) is `rules.inputsIgnore` done by the harness. Every land
  run it makes itself (the train's, the check ahead's, the full run's: one place, `runUnityGate`) takes the digest of every
  `rules.inputs` file just before the command and just after it. A file that differs, appeared or vanished across that pair
  was written by the run: it is recorded in `.studio/engine/<x>-rules-written.json` ({ file: { first, last, runs, idle } })
  and left out of the fingerprint like an `inputsIgnore` entry, with one `engine.rules_input_written` warn event the first
  time and a line in `train status`. A file somebody or a lane changed between runs is never added. The check after the
  discovery runs every shard once more (the older greens were keyed with the file); after that the rewrite moves nothing.
  An entry leaves the record after 20 land runs that did not rewrite it. `"keep"`: nothing is left out; the record, the event
  and the status line still say what the run rewrites, and the "ran again" reason names the file. This replaces the 3.20 guess
  from file modified times against the gate's last record.
- 3.30: the `engine.rules` event's `meta.shards.ranBy` counts the shards that ran again by reason: `command`, `setting NAME`,
  `input folder X`, `input file F` (a file the land run rewrites, with `"keep"`), `files it reads`, `no earlier green`,
  `backstop`, `rules setting` (at most 12 kinds, the rest `others`). A check that keeps 0 shards names its cause there.
- 3.10: the table holds for a focus check too. Until 3.10 it held only for a full check (one `fullEveryHours` makes, or
  `fullEveryHours: 0`, which makes every check full). A focus check (`rulesSelection` mode `focus`) was kept under the
  whole tree and never read the shard greens. So with `fullEveryHours` above 0, a view-only batch still ran the smoke
  filter, the check ahead lent nothing, and the check again of a land group or a dropped lane ran the smoke shard again.
  Now, with `keep: "reads"`, each filter of a focus check is kept under its shard's key, on the split road and the
  joined road alike. A batch whose shards all have a kept green says "every shard of this focus check has a kept green
  (Smoke.): no rules test runs". `rules-plan` and `landParts` estimate a focus check shard by shard. `keep: "tree"` is unchanged.

## Not done yet (follow-ups)

- A custom launch command (`STUDIO_<ROLE>_CMD`) doesn't get the engine worktree in `{addDirs}` yet; the built-in
  tools do.
- `npm run comm -- preview` doesn't list queued notices yet (the pass posts them).
- Plain `task done` (no `--train`) still runs the land gate in the foreground, outside the train's schedule.
- Nothing has been run against a real Unity editor: the selftest uses a made-up engine repo and a stand-in editor
  command. Godot is run for real in the online checks ("Proved on a real engine", below).

## Engine config keys added in 2.79

All live in `studio/game.json` `engines.<x>`, beside `land`. Each is optional; absent means nothing happens.

| Key | What it does |
| --- | --- |
| `"preLand": "<command>"` | Run once per lane before the long land run, in a throwaway checkout of the engine repo at the lane's commit (never the land script's own worktree), with `STUDIO_LANE_COMMIT`, `STUDIO_LANE_DIR` and `STUDIO_ENGINE_REPO` set (`preLandTimeoutMin`, default 10). A non-zero exit refuses that lane BEFORE the land run: it is handed back with the command's last 8 output lines, with `cause: precheck` on the event and the hand-back (not a red land run). A command that can't run defers the lane (nobody blamed). Example, generic: `"preLand": "<your pin check>"`, a script in the engine repo that compares the lane's pinned bundle id (read from the lane's own pin file in `STUDIO_LANE_DIR`) with the one the land would use, and exits 1 printing both ids when they differ. |
| `"laneChecks": [{ "name", "when": ["<regex>"], "run", "timeoutMin": 10, "required": true }]` | 3.10: named checks that run only on lanes that touch matching files (next to `preLand`, see "Lane checks" below). |
| `"quickCheck": "<command>"` | The porter's own check, e.g. a compile of the sim and test assemblies without the editor. `npm run engine -- check [--engine unity] [--task <ID>]` runs it in the porter's lane copy (`.lanes/engine/<ID>`), one at a time per engine on the machine (the quick check command sees `STUDIO_ENGINE_LANE_DIR` (the lane copy it runs in) and `STUDIO_ENGINE`; lock `engine-check:<engine>`, a holder that is gone or older than 120 minutes is taken over; a waiting check prints a status line and waits up to 20 minutes). `task done` of an engine-porter task runs it and refuses on red. `quickCheckTimeoutMin` (30). With no `quickCheck` but the owner's own `"rules"` command (2.82), `task done` runs no check, and `npm run engine -- check` by hand is the rules check itself on the lane's committed work as it would land on the target: in a throwaway checkout with the rules' `inputs` copied in (never in the lane's folder), and only after the same check passed on the target; whenever it can't judge the lane it is skipped and the train's check of the batch decides. For a check at `task done`, set `quickCheck` to a compile. |
| `"agentLandMin": 45` | 2.99: an agent's own land run (a worker session's `task done` without `--train`, `node harness/unity-gate.mjs --task`; never the train's, a person's, a Producer's or a Director's) stops after this many minutes with a "not run" result, not red (0 or "off": the land run's own `timeoutMin`). Only where the engine lands through a train (`target` is set); without one the agent's run is the verify and keeps `timeoutMin`. Such a run, and an agent's Unity editor run (`npm run engine:gate`, `node harness/unity.mjs gate`, `heavy.mjs run --kind unity`), does not start while the engine train runs or lanes wait for it ("the train goes first"), and a land run of a lane that adds nothing over the target is refused with the train's empty-lane words. The train is the real verify: `npm run engine -- check --task <ID>`, then `task done <ID> --train`. A person's own run is never held back: run it from a shell that is not a launched worker session. |
| `"window": "quiet"` | Keep the quiet-window start (see above) for this engine instead of the engine slot. |

**Lane checks (3.10).** `engines.<x>.laneChecks` is a list of named checks. For each lane, at the same place and in the same
throwaway checkout as `preLand`, every check whose `when` (a list of regular expressions) matches a path the lane changed
against the target runs; a check with no `when` runs for every lane. The command sees the `preLand` variables and
`STUDIO_LANE_PATHS`, a file listing the lane's changed paths that matched. Exit 0 passes. A non-zero exit on a `required`
check (the default) refuses the lane as a red `preLand` does: handed back with the check's name, its last 8 output lines
and the command to re-run, `cause: precheck`. With `"required": false` the red is only reported (event `lane_check`) and
the lane lands. A command that cannot start or times out defers the lane. `preLand` runs first, unchanged. A named
check's result is kept per check, command and lane commit (`.studio/engine/lane-checks.json`), so a lane that waits for a
second train is not checked twice. A bad regex or a check without `run` is named in the train log and left out; the rest
still run. Run them by hand on a task's committed work: `npm run engine -- lane-check [--engine <x>] --task <ID>` (exit 1 on a
required red). With no `laneChecks` the harness's own lane checks still run at the same place (for Unity: the
`unity-validation` pipeline, `harness/pipelines/unity-validation/core.mjs`); they need no key.

```json
"laneChecks": [
  { "name": "model-parts", "when": ["^Game/View/Models/"], "run": "<your model check>", "timeoutMin": 10 },
  { "name": "no-baked-text", "when": ["\\.(png|tga)$"], "run": "<your texture check>", "required": false }
]
```

A named Play Mode gate is not this: that is a `play.focus.map` entry that maps paths to a test.

**Bisect on the batch's failure signature (2.79).** When a batch's land run is red, its failing test names are read from
the run's output (NUnit result tags, `Failed : X`, `Failed X [12 ms]`, `[  FAILED  ] X`). The bisect then narrows
through the subsets whose failures are the same names or a subset of them, and stops after `STUDIO_ENGINE_BISECT_MAX`
runs (default 3), handing back the lanes still in the red range instead of re-running every remaining subset. If no
names can be read, the bisect is the full search it was.

**Cleaning up after landings (2.83).** `npm run lanes -- prune` also removes engine lane folders (`.lanes/engine/<task>`) whose commit is already on the engine's target branch and that hold nothing unsaved (no changed tracked files, no untracked files that are not git-ignored), one line per lane, with `--dry-run` respected; it uses plain `git worktree remove` (never forced), so git itself keeps a folder it will not release, and a lane sitting on the target's own tip is kept until the target moves on. `engines.<x>.builds` (owner's file) is `{ "dir": "<absolute folder>", "keep": 3, "pattern": "gate-*" }`: `node harness/engine-clean.mjs builds [--engine x] [--dry-run]` keeps the newest `keep` build folders matching `pattern` (newest by name, direct children only, never links), removes the rest, and writes `LATEST.txt` with the newest one's path; it refuses a relative folder, a filesystem root, the home folder, the studio or its parents, and a pattern with fewer than 3 literal characters before the first `*`. `STUDIO_ENGINE_KEEP_BUILDS` overrides `keep` (`0` or `off`: no pruning). Failed and crashed build folders go first (harness/build-cleanup.mjs): at every post-land verdict the build is marked pass, fail or crash (`.build-outcome.json` in its folder), failed, crashed and passing folders are removed in that order (one passing folder stays while a playtest still waits for it), a red or cancelled train end removes failed and crashed folders only, and the janitor under its disk floor removes them before anything else. `engines.<x>.builds.cleanup: false` turns this off; the `keep` and `pattern` pruning above stays. `node harness/engine-clean.mjs lanes` runs the lane part alone. **Paused tasks (3.10).** A paused (open) task's work copy is a full checkout too. With `disk.pruneUnderGb` set, the short-disk prune and `janitor --lanes --yes` remove it once it is clean, idle for `disk.idleHours`, nobody is on the task, and HEAD is the tip of the task's branch; the branch is kept and the next launch of the task adds the copy back at that tip (same lane and track). `engines.<x>.sparse` keeps copies small in the first place.

## Pictures after a landing, and a preview without a train (3.00)

`engines.<x>.afterLand` is a list of steps. Each is optional and nothing runs unless you write one:

| Key | What it does |
| --- | --- |
| `"name"` | Folder name and title of the post (letters, digits, `.`, `_`, `-`). |
| `"when": ["<regex>"]` | The step runs when a path the landed lanes changed matches one of these. |
| `"run": "<command>"` | Your command. `{build}` is the newest folder under `engines.<x>.builds.dir`, `{out}` the output folder, `{train}` the train id. Put quotes round them if a path can hold a space. |
| `"timeoutMin": 5` | Time limit in minutes. Over it, the command's tree is ended and the step is `failed`. |
| `"files": "*.png"` | Glob under `{out}` for the files to post. 3.10: a list of globs works too, e.g. `["*.png", "*.mp4"]`. |
| `"first": ["shot-01.png"]` | File names posted first. |
| `"compare": false` | `true`: the same-named `first` files of the previous run follow each one as `before-<name>`. |

After a train lands, the step runs in a detached child: the train never waits for it and it takes no editor slot. One
step runs per engine at a time; a newer landing replaces one that is still waiting. The output stays in
`.studio/engine/<x>-after-land/<name>/<train>/` (the last 5 runs). Then one post goes to the webhook landing posts use
(`STUDIO_COMM_WEBHOOK`, else `STUDIO_REPORT_WEBHOOK`): the step name, the landed task ids and titles, and up to 10 files.
What does not fit (10 files, or `report.filesMaxMB` in `studio/game.json`, at most 20) is named in the text. With no
build folder the step is skipped. Events: `engine.afterland.start`, `done`, `failed`, `skipped`. `train status` shows
a running step in one line.

**Moving from `shots` (removed in 3.00).** `engines.<x>.shots` named a folder of PNGs the land run wrote, copied them to
`studio/proof/<task>/` and built a before/after page. It is not read any more. Write the same as an `afterLand` step: its
`run` copies that folder into `{out}` (your own copy command, given the land folder's `shots` folder and `"{out}"`), `files` is
`"*.png"`, `first` names the pictures, and `"compare": true` sends each with the last run's `before-<name>`. The step needs
`engines.<x>.builds.dir` (it is skipped without a build folder), and it posts the pictures to the webhook; there is no
page and no copy under `studio/proof/`.

`npm run task -- preview <ID> --files "<glob>" [--note "..."]` posts up to 10 files matching the glob in the task's own
lane copy (`.lanes/engine/<ID>`, or your lane copy). A path outside the lane copy is refused. It queues nothing and
closes nothing; it leaves one `task.preview` event. Use it for work that is slow to land.

### Scores, scenarios and frame time after a landing (3.10)

A step can also measure the landing and keep the numbers. The harness runs your commands: a judge command may show the
pictures to whatever model you chose (or use the built-in judge below); a scenario script may play the built game. Nothing
below is read unless a step sets it. A step with none of these keys behaves as in 3.0.

| Key | What it does |
| --- | --- |
| `"results": "results.json"` | A file the step's command writes under `{out}` (no `..`, no absolute path). With `judge` set and no `results`, `results.json` is used. |
| `"judge": "<command>"` | Runs after `run` (the object form is the built-in judge, below). `{out}`, `{build}`, `{train}`, `{results}` as before, and `{prev}`: the previous run's folder, or empty. It may write or extend the results file. A judge that fails or runs over `"judgeTimeoutMin": 5` does not fail the step: the files are still posted, and the post says the judge did not answer. |
| `"historyKeep": 200` | Runs kept in the history. |
| `"alert": { "scoreDrop": 10, "newArtefacts": true, "assertFail": true }` | What raises an alert (each key is off until you write it). |
| `"budgets": { "<metric>": { "max": 16.7 } }` | A metric over `max`, or (`{ "maxRise": 2 }`) up by more than that since the run before, raises an alert. |

The results file (every part is optional):

```json
{ "scores":  { "<view>": { "score": 78, "parts": { "lighting": 80 }, "artefacts": ["missing texture"] } },
  "asserts": [ { "name": "services in order", "pass": true, "why": "" } ],
  "metrics": { "frame": { "value": 14.2, "unit": "ms" } } }
```

A score is 0 to 100. A file that is not valid is reported (`engine.afterland.results`, and a line in the post); the step
still counts as done and its files are posted, but nothing is kept from it.

Every readable run is added to `.studio/engine/<x>-after-land/<step>/history.jsonl` (train, tasks, time, scores,
asserts, metrics). `npm run engine -- land-results [--engine <x>] [--step <name>] [--view <v>]` prints the last 10 runs
as a table, each cell with its change from the run before. The post's text gets the scores, the failed asserts and the
metrics, each against the run before. `train status` shows the last result in a few words, for example
`showcase 78 (-4), 12 of 12 asserts, frame 14.2 ms`. Video and animation files (`*.mp4`, `*.webm`, `*.gif`) are posted
like pictures when `files` matches them, under the same limits; a clip that does not fit is named in the text.

**Alerts.** After the landing, when a view's score falls by more than `scoreDrop` against the run before, an artefact
appears that the run before did not have, an assert fails, or a metric breaks its budget, ONE notice goes out through the
Communicator's notice road (event `engine.afterland.drop`). It names the landed tasks and what dropped and by how much;
with `compare` on it names the before and after files. This runs after the landing: nothing is rolled back and no lane is
handed back. A check that must REFUSE a lane belongs in the land run (`engines.<x>.land`) or in a lane check, not here.

**A judged picture** (a judge shows the pictures to a model and writes the scores):

```json
{ "name": "looks", "when": ["^Game/"], "run": "ShotTool \"{build}\" \"{out}\"",
  "judge": "JudgeTool \"{out}\" \"{prev}\" \"{results}\"", "compare": true,
  "first": ["showcase.png"], "alert": { "scoreDrop": 10, "newArtefacts": true } }
```

### The built-in picture judge (3.20)

Set `judge` to an object instead of a command and the harness judges the pictures itself, with one of the review tools:

```json
{ "name": "tour", "when": ["^Game/"], "run": "ShotTool \"{build}\" \"{out}\"",
  "judge": { "tool": "vertex:gemini-3-flash-preview", "rubric": "studio/look-rubric.md",
             "reference": "art/reference-shots", "views": ["hangar", "night", "apron"], "min": 6, "maxViews": 12 } }
```

| Key | What it does |
| --- | --- |
| `"tool"` | The review tool: `<tool>:<model>`, a bare tool, or a model id whose tool is known (as in `STUDIO_REVIEW_TOOLS`). Vertex gets the pictures inline; `claude`, `codex` and `agy` get their file paths, to open with their own read-only review command. |
| `"rubric"` | A text file (studio root relative) of what a good picture is. Yours to write; the example below is neutral. |
| `"reference"` | A folder holding `<view>.png` (or `.jpg`, `.jpeg`, `.webp`), or a list of files named by view: how each view is meant to look. Optional. |
| `"views"` | The view names, each the stem of a picture the step wrote under `{out}`. Default: every picture the step's `files` match. |
| `"min"` | A score from 0 to 10: a view under it is a failed assert. Optional. |
| `"maxViews": 12` | The most pictures sent per landing; the rest are "not judged". |

For each view the tool gets the rubric, the picture, the reference picture of that view and the same view after the last
landing, and must answer with ONE JSON object: `{ "score": 0-10, "regressions": ["<short name>", ...], "note": "..." }`.
The answers become the results file above: a score per view (its regressions as the view's `artefacts`), a failed assert
`<view>: <regression>` per named regression and, with `min`, an assert per view. History, the table, the post lines and
the alert work as for any results file. With no `alert` set, the built-in judge alerts on a fall of more than 2 and on a
newly named regression (`{ "scoreDrop": 2, "newArtefacts": true }`).

A tool that fails, an answer that is not that JSON, a picture missing, a view past `maxViews` or a tool stopped by its
budget (`npm run budget`, the same check reviews use) leaves the view **not judged**: no score is recorded, the post says
so and ONE `engine.afterland.judge` warn event per landing names the views and why. Vertex spend is logged as for a review
(`.studio/vertex-usage.jsonl`, task `afterland:<engine>:<step>`). No key or endpoint is written to the results. It reports
after the landing and never refuses one.

An example rubric:

```text
The scene is lit so that objects are readable; no view is too dark to see what is in it.
No object is solid black unless it is meant to be (a texture or paint that failed to load).
No figure intersects a vehicle or a wall; nothing floats above the ground or sinks into it.
No missing-texture colour (bright magenta) and no flickering or overlapping surfaces.
Text and signs in the scene are legible and not stretched.
```

**A scenario** (a script plays the built game, asserts on its state and records a clip):

```json
{ "name": "turnaround", "when": ["^Game/Sim/"], "timeoutMin": 15,
  "run": "ScenarioTool \"{build}\" \"{out}\" turnaround",
  "files": ["*.png", "*.mp4"], "first": ["turnaround.mp4"], "results": "results.json", "alert": { "assertFail": true } }
```

`ScenarioTool` is your own script; it writes `turnaround.mp4` and a `results.json` whose `asserts` say whether the services ran in order, whether
anything overlapped, and whether any crew is stuck.

**A frame-time budget:** the scenario writes `"metrics": { "frame": { "value": 14.2, "unit": "ms" } }` and the step has
`"budgets": { "frame": { "max": 16.7, "maxRise": 2 } }`: a landing that takes the frame over 16.7 ms, or up by more than
2 ms, is reported with the tasks that landed.

## Hung runs: the hang watch and `kill-hung` (3.1)

A run the harness starts for an engine can hang on an idle child process. The harness now notices that and ends it.

**What counts as hung.** A rules shard or rules command, the compile check (and `rules.build`), an afterLand step, and
the land run when you turn it on. It is hung when, for `min` minutes in a row, its whole process tree used under
`cpuPct` of one core, its output did not grow, and no process started or ended in it. Waiting before it starts (for
the heavy slot, a lock, a lent shard) never counts: only a started command is watched. The watch uses the run's own
samples (`machine.sample`, every `machine.sampleSec`); with samples off there is no watch.

**What happens.** A dump first, in `.studio/engine/<x>-hangs/<time>-<run>.txt`: the tree (pid, parent, name, CPU
seconds, memory, start), the last samples and the last 40 output lines. Then the tree is ended the way a time-out ends
it, and the step runs once more. One `engine.hang` event per hang. If it hangs again it is an infrastructure error: a
rules check ends "not judged" (no lane is blamed or handed back, the batch stays queued), a compile check ends in an
error that judges nobody, a land run ends "not run", an afterLand step ends "not run". The second hang also queues one
notice for the Communicator. `train status` and `npm run engine -- rules show` say "hung, ended and retried" (or "not
run") for the last day's hangs.

**Settings**, in `studio/game.json` `engines.<x>.hang` (nothing set: the defaults):

| Key | Default | Meaning |
|-----|---------|---------|
| `min` | 15 | Minutes idle before a rules run, compile check or afterLand step is ended. `0` turns the watch off. |
| `land` | 0 (off) | The same for the land run and its stages. Off by default: an editor can be quiet for a long time on purpose (importing assets, for one). Set it only when you know your land run always prints or works. |
| `cpuPct` | 1 | Under this share of one core the tree counts as idle. |
| `retry` | 1 | Runs after a hang: 1 runs the step once more; 0 ends it at its first hang. |

**A split's shards (3.2).** Each shard of a split (`rules.shards`, `rules.focus.split`) is a run of its own, with its
own process tree, its own output and its own idle clock: a shard that prints or works never keeps a silent sibling
from being judged hung. A hung shard is dumped and ended alone and runs once more at once, while the others go on; a
second hang of the same shard is "not judged" as for a whole run. `engine.hang` carries the shard (`meta.shard`).
`npm run engine -- runs` lists one line per running shard (its name, minutes, CPU, idle minutes), and
`kill-hung --shard <name> --by <name>` ends only that shard's tree, under the rules below.

**For an agent: `npm run engine -- runs`** lists what the harness runs now for an engine, with its CPU and how long it
has been idle. **`npm run engine -- kill-hung --run <id> --by <name> [--why "..."]`** (or `--shard <name>`) ends one of them through the same
road (dump, end, the step runs once more). A launched worker session may use it: the tools agents run on refuse raw
process kills. It ends a run only when:
- the run is in the harness's own records (its samples file), and its wrapper and its root process are still the ones
  that wrote them (pid and start time; the wrapper is `harness/run-limited.mjs`). Never another pid, never the
  supervisor, never an editor a person opened;
- the run is a watched kind, and the hang test agrees it is idle for at least a third of its `min` (5 of the default 15).
  A run that shows CPU or output is refused. `--force` ends it anyway, but only with `--by` naming the owner or the
  owner's stand-in (the same test as `train cancel`); a land run with `land` 0 is not watched, so only `--force` ends it.

Every use, refused or done, is one `engine.kill_hung` event with who, which run, why and the dump. On any doubt (a start
time that cannot be read, a wrapper that does not answer) nothing is ended and it says so.

## Proved on a real engine (3.0)

Two scripts run in the online checks (`.github/workflows/ci.yml`). Neither downloads anything on your machine.

- `npm run check:engine-train` (`scripts/check-engine-train.mjs`, the `engine-godot` job): builds a studio and a small Godot 4
  engine repository in a temp folder, queues three lanes with the board's commands (two green, one with a failing test),
  and runs `task train --engine godot`. It checks that the green lanes are on the target and done, that the red lane
  was handed back naming its failing test, and that the land log has the engine's version line. It needs `STUDIO_GODOT`;
  without it, it prints `SKIPPED: STUDIO_GODOT is not set` and exits 0. `--stand-in` swaps the engine for a tiny script,
  which tests the script itself, not Godot.
- `npm run check:fresh-studio` (`scripts/check-fresh-studio.mjs`, the `fresh-studio` job): follows the docs for a new studio
  in a temp folder (`new-studio` cloned from this checkout, `setup`, `new-game`), has the scripted rehearsal agent do one
  task, and lands a second task, built in a lane copy, on the new studio's main with the train. It needs `npm ci` (the
  new studio installs its own packages) and nothing else; no model is called.

## A red that is no lane's fault (3.20)

On 3.1.0 one studio lost a day to reds no lane caused: a test red on the target itself handed four good lanes back in 70
minutes, and a test that failed only by its own time cap under train load cost six hours of slices and blame.

### A red on a lane's own tests: the owners leave first (3.30)

On every red (a land run's, the rules check's, the check ahead's) the train first works out who owns each failing test:
the lanes of the batch whose own commits (merge base to head, not what the target gained since the lane branched; 3.31)
add or change the file that declares the test's class (from refs, `git grep` over each lane's changed files, 300 at most; `harness/engine-rules.mjs` testOwners). It says so in ONE event,
`task.train.<x>.red` with `meta: { train, stage, tests (40 at most), owners: { <test>: [tasks] }, unique }`; `unique`
is true when every failing test has an owner in the batch and no lane's own change is over the 300-file cap (those
lanes are listed in `meta.capped`: an unread lane could own any test, so the red is not unique). Unique: no retry, no check of the target and no search. The
owning lanes leave at once: each gets a train hold ("its own test is red with the batch", `task.train.hold`), is marked
to land alone next time, keeps its place in the queue, and is handed back with cause `own-tests`, which the attempt
ledger, the circuit breaker, the watchdog's loop park and the merge train's hand-back cap do not count. The rest go on in
the same train (a new land run, or one whole rules run of the lanes left, kept results reused). The lane handed in again
at a new head (`task done --train`) lifts its hold (`task.train.release`) and lands in a run of its own; the alone mark
goes when it lands. The pure step is `nextStep`'s `owners` / `own` (`harness/engine-steps.mjs`).

From 3.3.1 every failing test is judged (200 at most; a red with more is never judged by ownership, and the event says
how many failed). A failing test is also owned by the one lane of the batch whose own commits (from its merge base with
the target) change a file its failure names: the first 3 paths with a line number in its message and stack trace, read
from the land run's NUnit results files and from the lines under its failed-test line in the output (the stage report
gives names only; the rules check gives no failure text). A file several lanes change owns nothing (`stackOwners`). The
event's `meta` adds `failed` (the count) and `byOwner` (`{ task: tests }`), and says "N of M failing tests are owned
by ...". A partly owned red: the owners leave the same way and the lanes left are judged again by their own next run;
the tests nobody owns are blamed on nobody by this step. A red with more than `engines.<x>.retryMaxFailures` failing
tests that cannot be run by name (not safe on a command line, or more than 50) gets no whole-batch retry: the train goes
straight to the evidence and the search. That retry is for a flaky test or two; a broad red is not one.

Not unique, with `engines.<x>.overseerWindowMin` above 0: after the red event the train waits that long before its retry,
check or search (`train status` shows the stage "overseer window"). In the window,
`npm run task -- train decide <train> --hold T-a,T-b [--restart] --by <name> --why "…" [--engine <x>]` holds those lanes
the same way and the rest go on; `--restart` ends the train and starts the rest at once in a new one. The train polls
`.studio/train/<x>-decide.json` each second, so the wait ends when the decision comes; the decision is one `decision`
event (`.studio/decisions.jsonl`, action `train decide`) and `train status` shows it. No decision: as before.

3.31: while it waits the train keeps `.studio/train/<x>-window.json` (`{ train, until, tests }`; one whose `until` has
passed counts as closed), and when the window ends the status line says what the train does next. The red event of a
window that opens carries the window (`meta.window`: `until`, the `train decide` command) and the Studio Status alert
list pages the overseer once (`train-window:<train>`: the tests, the minutes left, the command). A `train decide` after
the window does the work at once: the lanes are held and marked alone (the same hold as above), and the answer says that
the running train goes on with them; with `--restart` it also ends the train by `train cancel`'s own permission check and
starts one new train. Lanes that are queued but not in the train are held too; lanes neither in it nor queued refuse.

3.40: the window of the rules check works as the land run's: a decision with `--restart` ends the rules check at once
(no narrowing after it) and the rest start in a new train; without it the held lanes leave and one check of the lanes
left decides. The window record also lists its batch (`lanes`): a decision that names a lane an earlier decision already
held is refused, never taken as "hold none". A decision is taken once. One that was not taken in its window (it came in
as the window closed, or the train moved past it: the harness judged the batch itself, or the train ended) is stale:
`.studio/train/<x>-decide.json` gets `stale`, one `task.train.<x>.decision_stale` event (agent: who decided; `meta.why`:
why it lapsed) and `train status` says STALE; it is never applied later. A lane held by a decision stays queued and
held. Its "land alone" mark goes when `train release` lifts that hold, or when a later rules check or search hands
another lane back for the tests of the decision's window (the hold itself stays until a person releases it); a lane
queued alone keeps the mark.

| key | default | meaning |
| --- | --- | --- |
| `engines.<x>.ownTestsRed` | `"hold"` | `"hunt"`: the red event is said, then the retry and search as before 3.30 |
| `engines.<x>.overseerWindowMin` | `0` (off) | minutes a red with no unique owner waits for `train decide` |
| `engines.<x>.retryMaxFailures` | `5` | most failing tests a red may have, when they cannot be run by name, for its whole-batch retry |

### The target is checked before any lane is blamed

When a land run is red on tests that no single branch is tied to (the blame plan is the search by land runs, or the
batch without the one suspect was red too), the train first runs those tests **once by name on the target alone**
(no branch, `STUDIO_LAND_PROBE=1`, the failing names in `STUDIO_LAND_RETRY_TESTS`): event
`task.train.<x>.target_check`. A one-lane batch is checked the same way before it is handed back. Green: the search goes
on exactly as before. Red: no lane is handed back for those tests; the train files one fix task per distinct red
(`harness/engine-target-red.mjs`, source `blame`), says so in one line, and then follows `engines.<x>.targetRed`:

| value | what the train does |
| --- | --- |
| `"stop"` (default) | ends the round: the lanes stay queued in place (they wait until the target moves or the tests are quarantined); one page to the planner (`engine.red_on_target`) names the tests, the fix task and the exact `npm run engine -- quarantine add ...` command. Other failing tests of that red that the target does not fail are named and not judged in this train. |
| `"past"` | lands the batch again with those tests quarantined **for this train only** (`STUDIO_QUARANTINE`, below), when the land script honours the quarantine list; a land script that said it does not (its last told run did not print `[quarantine] honoured`) gets `"stop"`. Red again on other tests: the search goes on with those. |

The check costs one by-name run per train. A red whose tests the land script cannot be told by name (none named, more
than 50, or a name not safe on a command line) keeps the old order, and `train status` says why on the line
"Last train's check of the target alone". `npm run engine -- bisect-plan --target-red` shows the plan.

### A red only by time limits is retried once by name

When **every** failing test of a land run or of the rules check failed by a time limit, those tests run once more by
name on the same tree before any retry, slicing, target check or blame (`task.train.<x>.timeout_retry`). The land run's
retry is quiet: no check ahead and no land run ahead start beside it. Green: the stage counts green (the batch lands, the
rules check is green), one `test.timeout_flake` event (`meta.source: "engine"`), and the flake window
(`.studio/train/<x>-flakes.json`, `train status`) notes the test. Red again: the train goes on as before. One retry
per test per train; a mixed red (one failure that is not a timeout) is a real red. In the rules check, and in the check
ahead (`rules.ahead`), the by-name run needs `rules.byName` (as the narrowing does); a check ahead green on the retry
counts green and notes the flake.

| key | default | meaning |
| --- | --- | --- |
| `engines.<x>.timeoutRetry` | `true` | `false`: no retry of a timeout-only red |
| `engines.<x>.timeoutPatterns` | NUnit `Test exceeded Timeout value`, `exceeded timeout`, `Timeout of N ms exceeded`, `timed out after`, `WaitForExit`, `TimeoutException` | regexes (strings, case-insensitive) read in a failing test's own failure text (its NUnit `<test-case>` block, or the lines after `Failed : X` / `Failed X [..]` up to the next failure or a blank line). A land script may also list them in its stage report: `"timeouts": ["<test>", ...]`. |

### The quarantine list

`engines.<x>.quarantine` in `studio/game.json` lists engine tests whose red judges no lane for a while:
`[{ "test", "by", "why", "at", "until", "task" }]`. The commands:

```
npm run engine -- quarantine list [--engine x]
npm run engine -- quarantine add --test <name> --why <text> [--until <ISO or 12h or 3d>] [--task <ID>] --by <who> [--engine x]
npm run engine -- quarantine lift --test <name> --by <who> [--engine x]
```

- **Who may add.** It is an owner-level engine setting, decided like a protected config change
  (`harness/permission.mjs mayDecide('protected')`): the owner's terminal, the owner proxy, beta mode's agents and an
  outside agent may; a launched Producer or Director only with `STUDIO_PRODUCER_APPROVES=protected`; a worker never (by
  its name, its role or `--by`). Every add is a warn event `engine.quarantine.added` to the producer, and `train status`
  lists every entry, so no test is quarantined silently.
- **Where it applies.** The rules check, every land run and every by-name step get `STUDIO_QUARANTINE` (the names joined
  by `;`) and `STUDIO_QUARANTINE_FILE` (a file with one name per line). A land script that leaves those tests out says
  `[quarantine] honoured` (or `"quarantine": true` in its stage report); the harness keeps what the last told run said
  (`.studio/engine/<x>-quarantine-ack.json`), which is what `targetRed: "past"` needs.
  A land script that cannot leave them out says `[quarantine] not honoured: <why>`; `train status` shows the reason. For
  Unity the harness also sets `STUDIO_UNITY_QUARANTINE_FILTER` (a ready `-testFilter` value, `!A;!B`); a Unity land
  script copies the snippets in [docs/examples/land-quarantine.md](examples/land-quarantine.md).
- **How a red is judged.** A quarantined test's failure is never counted against a lane: it is left out of the failing
  tests that blame narrows on. A run red **only** on quarantined tests did not land (the land script's exit decides
  landing; the harness never lands a tree the script refused). It is no lane's fault when the names are known to be all
  its failures: the run printed as many failed tests as it named (`dotnet test`, NUnit). Then the lanes stay queued and
  nobody is blamed. A run that printed no count is judged by every name it gave, because a failure the harness could not
  read may hide behind them; `engines.<x>.quarantineTrustNames: true` trusts its names all the same. The honest fix is a
  land script that honours the list.
- **Stage by stage.** A land script says for each stage whether it leaves the names out:
  `[land-contract] honours: quarantine=yes stage=edit`, `[land-contract] honours: quarantine=no stage=play` (no `stage`:
  every stage of the run). A `no` is a land-contract FAIL: `train status` names the stage, one
  `engine.quarantine.not_honoured` event goes to the Producer, and `quarantine add` warns until a run honours the list.
  The names of that stage are judged by the harness as above.
- **Lifting.** An entry is lifted at the start of a train when `until` passes, when it is older than
  `engines.<x>.quarantineMaxDays` (default 7; `until` is capped there when added), or when its `task` is done; one
  `engine.quarantine.lifted` event each, and `train status` says "Out of quarantine" for a day. At most
  `engines.<x>.quarantineMax` entries (default 10) are in force; another add is refused. Lanes that wait for the target
  on a test (`targetRed: "stop"`) are taken again once every test they wait on is quarantined.

### The check ahead names what failed

A red check ahead (`rules.ahead`) still judges no lane, but it now says what failed: its state
(`.studio/engine/<x>-rules-ahead-out.json`: `failures`, `tied`), its last outcome (`<x>-ahead-last.json`: `red`), one
event `task.train.<x>.rules_ahead_red`, and a `train status` line for 12 hours: "Check ahead red (...): the check ahead
of T-1, T-2 was red on <tests>; most likely tied: T-2 (<tests>; <rule>)". The lanes are tied by the rules blame uses:
`engines.<x>.blame` first, else the class, namespace, class-file and assembly ties of a failing test's name.

### Quarantine in the rules check (`rules.quarantineFilter`)

A studio need not edit its test scripts for the rules check to leave quarantined tests out. With
`engines.<x>.rules.quarantineFilter: { "term": "FullyQualifiedName!={test}", "join": "&", "whole": "--filter \"{terms}\"" }`
every rules command is told the names in force (the list, plus a train's own from `targetRed: "past"`): a command built
with a filter (a focus part, a shard, a by-name run) gets `(<filter>)<join><terms>` in the filter's place; a command with
no filter (the whole run, a shard without one) gets `whole` appended with `{terms}`. A green kept by the rules check
records the names it left out (`excluded`): it stays valid when a name is added later, and is stale once one of its names
is lifted (that tree, part or shard runs again; the log says "its kept green was earned with <test> left out by the
quarantine, now lifted"). The rules check judges a red as the land run does: a quarantined name is never counted against
a lane, and a red only on quarantined names counts green when the run counted no other failure (or with
`quarantineTrustNames`). `STUDIO_QUARANTINE*` still goes to the land script.

### How a red is settled

- **Flaky by two batches.** A test red in two batches with no lane in common goes on an automatic flaky list. This does not apply when it is red
  on the target alone, or when a lane explains the earlier red. It then runs again by name and is no lane's fault unless that run is red too.
  A green by-name run keeps it on the list. A red one takes it off for a day.
- **Storms.** Tests that fail on one exception count as one cause, owned by the one lane that changes the file it comes from. With the default
  guilty-lane check ([ENGINE-RED.md](ENGINE-RED.md)) and a land script that runs tests by name, that owner first gets one run alone on the target.
  Red there: its lane is held.
- **Held lanes keep their queue place.** A builder who starts the task again takes it out of the queue; `task done <ID> --train` queues it again.
  A lane handed back for its own red owes those tests. It is queued again once they are green by name with it on the target.
  If they cannot be judged by name, it lands alone on a complete run.
- **Order-dependent tests and revert conflicts.** A test red after another one and green alone is quarantined. So are the tests of a red after
  landing whose revert conflicts. Each gets an open fix task and lasts 48 hours at most. One train adds at most 3 tests,
  and `engines.<x>.quarantineMax` holds for all.
- **A fix for a red target rides first and alone**, for at most 2 trains per lane head. A person's `--only` or `--tag` is not overruled.
- **The land script says what it honours**, one line per stage: `[land-contract] honours: quarantine=yes|no stage=<x>`
  (without `stage=`, it covers every stage).

## Accepting a test split

After a rules run the harness may propose a better layout of the test parts: long parts split by class, small ones joined, each test run once.

```
node harness/test-split.mjs [--engine <x>] [--json]
node harness/test-split.mjs accept --engine <x> --by <name>
node harness/test-split.mjs drop --engine <x> --by <name>
```

`accept` takes the proposal from the next run on. It needs someone who may decide lanes. `drop` goes back to the studio's own parts.
`studio/game.json` is not changed. If the layout there or the target changes, the accepted split no longer applies.
In a rules command, `{part}` is replaced with the part's own mark (`all` when the run has no parts), so parallel parts do not overwrite each
other's times file.

| key | default | meaning |
| --- | --- | --- |
| `outputs.resultCache` | `true` | a test group that passed is not run again while what it reads, the engine version and the defines stay the same |
| `outputs.playPartMin` | `20` (2 to 240) | the longest one Play Mode run should last; a longer one is offered to the land script in parts |

## Dispatch, restarts, post-land and memory (the 2026-12 quick wins)

Each of these is on by default; the key named turns it off. Every one writes a named signal (harness/signals.mjs: one
`signal.<name>` line in `.studio/events.jsonl`, its facts under `meta`).

- **Dispatch** (`dispatch.*` at the top of `studio/game.json`). A chain-breaker that sits in a train holds only the
  tasks that wait on it (`chainScoped`). `task add` derives a lane from file paths, from a test name or from the
  system's folder (`autoLane`); a lane-less ready task is parked from dispatch (`parkLaneless`). No session starts on a
  task that is queued for or riding in a train unless the train handed it back (`refuseQueued`). No new session starts
  beside a live land run without measured headroom for it (`headroomGuard`).
- **Restarts** (`engines.<x>.restartReuse`). A restart that only removes lanes keeps the parent batch's green rules
  parts whose read sets miss the removed lanes' files. A part with no read set runs again; an added or changed lane
  turns the reuse off. Land-run parts and Play results are not carried: the harness has no per-part land results.
- **One compile per tree** (`engines.<x>.compileReuse`, `compileReuse.versionFile`). The key is the tree, the engine
  version read from `versionFile` and the defines; without a version nothing is reused and `compile_key_error` says so.
- **The batch** (`batchPriority`, `leftOutHold`, `loneOverlapHold`, `staleLaneHours`). Candidates rank by priority, then
  by the tasks they unblock, then by wait. A lane a narrowing leaves out is held. A decision window that runs out with
  one lane tied to the failing tests by its files holds that lane. A lane queued longer than `staleLaneHours` (24) is
  merged with the target in its own folder and compile-checked before it boards.
- **Post-land** (`twoPhase.*`). `maxUnverified` (1 to 20) is the start of the ladder (`ladder`: green +2, a pinned red
  0, an unpinned or missed red -2, infra 0, cap 20, floor 2; `npm run task -- train ladder` shows it and takes
  `--missed "<what>" --by <name>`). A landing whose lanes cannot be told apart is one unit of the bisect; a red that
  is also red before the stack is pinned outside it (`baseCheck`). A lane of priority P0 or P1, or with a tag in
  `preemptTags`, lets its train go ahead of a due check, `maxPreempt` (1) times in a row (`preempt`). The build and the
  tour run after a red check too (`buildOnRed`).
- **Memory** (`ramTrace`, `reserve.perStage`, `reserve.fallbackGb`, `gate2`). The RAM trace is written after each land
  run. The train holds the reserve of its running stage; only a marked narrowing holds less. A second gate
  (`engines.<x>.gates`) is admitted only when measured free RAM and, on Windows, commit headroom cover a second
  editor plus a floor; the figures are read again just before it starts.
- **Jobs** (`jobs.<kind>` = `{ cmd, needGb, timeoutMin }`). `npm run job -- <kind>` queues a one-off heavy run; the
  daemon starts it detached, behind land runs, under the same lock and headroom rule. `npm run job -- list` and
  `npm run job -- cancel <id>`.
- **Automatic start** (`autoOffMaxHours`, 24). `npm run task -- train auto off --engine <x> --by <name>` ends when the
  task its reason names is done, or after the maximum, unless it was given `--keep`; `--until-task <id>` names the task.

## A rules check that runs out of time (H-1218f)

A game that starts from nothing and a game with thousands of tests need different time limits, and one game needs a
longer limit while builders run their own tests beside the train. So a limit the studio did not set itself
(`engines.<x>.rules.timeoutMin`; a set number stands as it is) is never one fixed number
(harness/rules-limits.mjs, `engines.<x>.rules.limits`):

- **The suite**: the default 30 min, or 1.5 times the longest passing run on record (2.90).
- **The longest part**: at least `poleTimes` (3) times the usual time of the check's longest part.
- **The load**: times the machine's load factor now (other heavy jobs, other checks, a busy CPU), 1 to 3. `load: false`
  turns it off; with `STUDIO_CPU_PROBE=off` no CPU reading is taken.
- `floorMin` (none) is a floor the studio may add; `capMin` (120) is the ceiling.

When the limit changes, the run's log says the number and why, and the signal `rules_limit` records it.

**A part that still runs out of time** is not the end of the check (harness/rules-finish.mjs). When parts timed out
and nothing else is wrong (no red part, no part that was not judged, no cancel), the green parts are kept and the
unfinished ones run once more by themselves, with their own limit: `finishTimes` (2) times what they usually take, at
least half the check's limit, never over it. The merged result is the check's verdict, so the land run gets the
ordinary rules green and does not repeat the rules tests. Signal `rules_finish_run`; the Communicator posts one
notice when the second run settled the check. `finish: false` turns it off; `finishMaxParts` is the most parts a
second run takes (a quarter of the check's parts, at least one).

**A check that still gives no verdict** is an alert, not a log line: the signal `rules_timeout` names the train, the
part and the green parts, and says what the land run now costs by this studio's own land runs (the median of whole
runs with their own rules tests against those without). The Communicator posts it at once, tagged for the
orchestrator. `rules.limits: false` turns all of this section off.
