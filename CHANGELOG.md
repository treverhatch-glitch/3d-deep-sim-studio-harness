# Changelog (`CHANGELOG.md`)

All notable upgrades to the **3D Deep Simulation & AI Game Studio Harness** are documented in this file.

---

## [5.0.0] — 2026-12-23
"The diet." One engine, one way to plug in another, and a much smaller harness. Nothing new to learn.
- **Unity is the only engine.** Godot and Unreal are gone: their templates, gates, settings and pages. So is the browser game: the
  JavaScript sim, its recorded games, purity check, fuzzer and browser player, and the port from web to engine. A studio with such a game
  stays on 4.1.
- **Rules are C#, everywhere.** `npm run new-game <name>` makes a Unity game; `node harness/sim-gates.mjs golden|playtest|soak` plays its
  rules with no editor. A commit that changes a game's `golden.json` says why (`Golden-Reason:`), as a browser golden had to.
- **Room for the next one.** Everything Unity knows sits in `harness/engines/unity/` behind four small parts (project, editor, player,
  pipelines). `harness/engines/contract.mjs` says what each part must answer, and a made-up second engine proves the door is real.
  CI refuses an import that goes around it (`node scripts/check-layers.mjs`).
- **Four programs start agents:** Claude, Codex, Cursor and Grok, from one table. Agy, Aider and NIM are gone; Vertex stays for reviews,
  picture checks and images. A program of your own goes in `studio/tools.json`. An unknown one is refused before a lane copy is made.
- **Gone, because nothing used them:** the vault, the stats logbook, the dialogue check, the chat status crew and 30 old pages. Alerts
  still reach your webhook, once each; `node harness/studio-facts.mjs` prints the status.
- **`land` starts lighter:** it loads 161 modules, not 339.
- **A pull request is checked in minutes, not hours.** Linux runs the whole self-test in shards and every suite once; Windows runs the gates
  and what the change names; every night Windows and Node 24 run all of it.
- **Ten recorded tasks**, from added to landed or refused, hold the behaviour still while the harness gets smaller (`qa/verify-replay.mjs`).
- **Settings:** the retired ones are named by `npm run preflight` with what to do instead (AIDER_CMD, NIM_MODEL, GODOT, UNREAL, COMM…).

## [4.1.0] — 2026-12-23
"Hardened." The rest of the 23 December audit: what could lose a player's game, a studio's money or a check's meaning.
- **A built player is played in CI.** On every pull request that touches the template: a new game is made, built for Linux and played for
  a minute with real clicks and keys. A blank, pink or frozen picture, a dead button, a lost save or an exception is red.
- **Saves.** A built game saves by itself (every minute, on pause, on quit) and goes on where it was. A save is sealed with a checksum,
  written through to the disk, and an older one is brought up to date from its raw text before today's classes read it. The state hash
  covers every field of the state; recorded games were made again, with the same endings.
- **Checks nobody can study for.** A new game gets six seeds of its own outside every checkout, and the land plays them
  ([docs/HOLDOUT.md](docs/HOLDOUT.md)). The recorded games and the tests the target has are read-only to a builder.
- **Judged by the base.** `task done`, the merge train and the land run the protected-files check from the base branch's copy: a lane that
  edits the check is not judged by its edit. What judges a land, and `.claude/`, are protected files now.
- **Takes** keep every choice until the winner has landed, end the paid sessions a killed runner left, and stop at `--max-usd`.
- **One lock that two cannot hold** for the lands and the trains; "the rules are green" counts for one tree only.
- **Meshy and ElevenLabs** on models that are not about to retire; a bought mesh that was cut off is fetched, not bought again.
- **Textures and models**: names decide by whole words, `.glb` files get import presets, missing scripts in scenes are found.
- **Said out loud**: a command started through a linked folder runs (it did nothing and exited 0), a typo under `engines.unity.rules` is
  an error, a rules gate with no game to judge says NOT RUN, and a Unity job without its licence is red on this repository.

## [4.0.0] — 2026-12-23
"Unity first, and a floor to stand on." Read [docs/UPGRADE-4.0.md](docs/UPGRADE-4.0.md) before you take it; [docs/PROVEN.md](docs/PROVEN.md)
says what ran in a real editor.
- **Unity is the first engine.** `npm run new-game <name> -- --engine unity` makes a game with its rules in plain C#, its tests, its
  recorded games and a land script that proves the merged commit before it moves the branch. The template opens in three Unity
  versions in CI, with no compile warning. Godot keeps working and gets no new work; Unreal can no longer be started.
- **The Director Console.** `npm run console`: what waits for you with Approve, Request change and Reject, takes side by side, before
  and after pictures, sliders, sessions at work, and cost by model and task. This machine only, and never an agent's session.
- **Takes.** `npm run takes`: one wish, two to five sessions with different directions, the same seed and shots, one pick.
- **Live tuning.** `npm run tune`: the running game's rules, camera, light and movement as sliders. Keep makes a branch with a short
  diff and the recorded games made again.
- **From a sentence to a prefab.** `npm run asset -- generate | prefab`: free block-outs, or Meshy, ElevenLabs and Vertex when you set
  them up; a person approves; Unity builds the prefab with collider, levels of detail, material and a stamp of its source and licence.
- **Style DNA, Steam preflight, AI disclosure.** One file for the look, given to every generator and checked; the store package comes
  with a checklist and the text for the content survey.
- **Seven pipelines** take the place of separate gates, and every stage has a planted fault that proves it can refuse
  ([docs/PIPELINES.md](docs/PIPELINES.md)).
- **Fewer tokens.** A crew session loads only its role's tools: the fixed part of each request is about half as long.
- **A land cannot be emptied.** Deleting `golden.json`, ignoring tests, a missing `.meta`, an unwinnable seed, a cut-off results file,
  a config nobody can read and a land that moved nothing are all refused now, and a weakened test holds its lane by default.
  `task done --no-reuse` runs every check again.
- **21 settings retired**, none added. 18 files are gone, old release notes and the audio shim among them.

## [3.8.0] — 2026-12-10
"Sound and world." Checks and a maker for sound, dialogue and levels, a speed probe for the real game, and one bundle of settings.
Every craft pipeline has one shape: maker -> normaliser -> gate (code, no model) -> second look -> record.
- **The audio gate.** `npm run audio -- check | fix | make | sheet | list`. Loudness (BS.1770), true peak, clipping, DC, silence,
  stereo and loop seams. With no config only an unreadable, clipped or all-silent file and a clicking loop seam fail; the rest warns
  until `studio/audio.json` has `"strict": true`. WAV is read natively; other formats need an optional `ffmpeg`. `fix` normalises;
  `make` renders a sound from a written recipe (ten starters, same bytes every time) and records it in the asset ledger.
- **The dialogue check.** `npm run dialogue -- check | stats | dot` reads `*.dialogue.json` and Yarn Spinner `*.yarn` into one graph.
  Missing targets, dead ends, traps and unknown speakers fail; the rest warns until `studio/narrative.json` has `"strict": true`.
- **The walkable gate and presets.** `npm run world -- walk` checks that every spawn can still reach every must-reach goal in the
  game's exported nav file, and draws a map. `world -- presets check | list | show` keeps mood and camera presets as data.
  The Unity template's bridge gains `nav` and `preset`; the package manifest gains the AI module. Needs `studio/world.json`.
- **The speed probe.** `npm run playthrough -- perf`: frame time, hitches and memory over a quiet ten-minute run, a chart, and a
  comparison with the last quiet passing run on the same machine. With no budget only a memory leak and a hang fail. It never
  runs by itself. The template's bridge gains `perf`.
- **One bundle of settings.** `npm run settings -- preset strict` sets six switches to their stricter level; `--apply --by <who>`
  writes them with a backup. A "fast" and a "local" bundle had nothing left to set and were not shipped.
- **At a task's close** the three gates run for the files the task changed (`harness/done-gates.mjs`), after the asset gate.
  With no sound, dialogue or world files they say nothing.
- **Not in this release:** generated music.
- **Faults fixed:** P-506 to P-508.

## [3.7.0] — 2026-12-10
"First night." Fixes from a real studio's first night on 3.6.0: disk, tokens, repeat reds, and a train that can always be cancelled.
- **Light work copies.** An engine lane's work copy leaves out heavy binary files (over 256 KB and not text, and every LFS file)
  and keeps the lane's own folders in full. On by default. `npm run engine -- lane <ID> --add <path>` brings one in;
  `npm run lanes` shows each copy's size. Config: `engines.<x>.sparse` (`light`, `heavyOverKb`, `keep`, `leaveOut`).
- **Fewer tokens a session.** A crew session of the `claude` tool loads no user plugin and no personal skill; the project's own
  skills stay. The init record is checked after the session. `meta.loaded` and `npm run agent -- cost` show what a start costs.
  The leak check no longer warns when a hook's record comes before the init record.
- **Repeat reds.** A test red in two batches in a row is traced to the lanes common to them, proposed (or, with the ranker on,
  held) as one. Every "target alone" line says full, selected or by name. A completed full Play stage clears the overdue full run.
- **Retries and restarts.** A retry that cannot run by name says it is a full run and how long. A restart keeps its rules greens.
- **The ask escalation cannot flood.** One summary on its first run, skips, 6 an hour, its own state file.
  The first-day check looks again before it fails.
- **Cancel by a ladder.** `train cancel` works when the process list cannot be read. Nothing is killed by name alone.
- **The image provider** speaks `predict` and `generateContent`, the `global` host, converts JPEG to PNG, and has `--refile`.
- **Rules parts sized to the machine,** longest first, long parts named with a proposed split: `npm run engine -- rules --plan`.
- **Small truths.** Early red and the storm guard say when `play.watch` is missing. The dev speed says it starts at the next
  land run. A clock line after the cached prefix, effort by task size and the aider empty-file guard are in. The game check
  retries a crashed list call once. A failed self-test check keeps its whole detail. An agent restarted under the same name
  within one minute gets its work copy (its branch name was taken).
- **docs/SCALING.md:** keeping trains fast as the game grows.
- **Faults fixed:** P-498 to P-505.

## [3.6.0] — 2026-12-09
"Eyes and assets." A playtester agent plays the real build, and the art department makes and keeps 3D assets.
- **The playthrough lane.** `npm run playthrough`: a playtester plays the real build from a new game through a mailbox bridge.
  The harness records each step with a time stamp and a hash chain, checks it with no model (picture, UI, physics, state,
  stalls, popups, a paid action with no effect), and turns findings into bundles and board tasks. It can replay, run a
  control, check save/load parity, sweep aspect ratios, judge (off until a model is named) and keep a scorecard.
  Blue players cannot read the game's source. It does nothing until `studio/playthrough.json` names a launch command.
- **The Unity template's bridge.** `-studioBridge`, `-studioBridgeMode blue|red`, `-studioBridgeStart`, `-studioBridgeSave`.
  It compiled and its PlayMode tests passed in the online Unity job. `shot` and `burst` need a run with a display.
- **The asset factory and the vault.** `npm run asset -- spec|make|look` and `npm run vault -- add|find|use|list|verify`.
  The spec owns the geometry; the gate's kill switches are in code; a failure writes a bundle with the numbers.
- **The visual target.** `npm run asset -- target <name>`: reference pictures from the spec and the style, approved once as a
  concept design. A stand-in provider runs until a model is named; paid pictures count in `maxPerDay` and Vertex spend.
  The second look gives numbers always, and a judge that is off until configured and never approves.
- **Settings taken out.** 93 settings that nothing set are gone (796 names to 703). Each default stays. The list is in
  the release notes of 3.6.0, in git.
- **Faults fixed:** P-493 to P-497.

## [3.5.1] — 2026-12-09
A patch on 3.5.0: sessions, models and the board, and trains and the machine.
- **The 1M window.** Opus and Sonnet 5 and 4.6 to 4.8, Fable 5, Mythos 5 and the bare opus/sonnet names have a window of
  1,000,000 tokens. A `studio/model-limits.json` entry fills in over the built-in row. The hand-off point of a 1M model is
  300,000 tokens (the lower of that and the percent rule). Engine porters hand off at the builders' point.
- **A capped session says so.** A session at its turn ceiling ends with status `warn` and `meta.capped`.
- **Effort and model belong to the task.** `task add --effort low|medium|high --model <id>`; `task set <ID>` changes them.
  With no effort, no effort flag is passed (the model's own default).
- **Tool servers by role.** An optional `studio/mcp-roles.json` gives a session only the project servers its role needs.
- **A task with no track or no lane.** `task add` takes the track from the files it names. A builder task on an engine
  track with no lane is held for a builder until it has one.
- **An agent's question nobody answers** is posted once to the Studio Status after 30 minutes.
- **Trains.** A train holds its land's RAM only while it runs an editor. Shard greens keyed by what they read survive a
  dropped check ahead. A red test is a red test, whatever words its message holds. A run record's pid counts only with its
  recorded start. A detached train can be watched.
- **The red ranker** (`engines.<x>.redRank`: `shadow` by default, `on`, `off`) ranks lanes when the rules tie none to a red.
- **Messages.** The merge step says what happened, runs once more, and alerts. Two more messages say what a pass
  needs in disk and how `heavy stop` ended.
- **Faults fixed:** P-489 to P-492.

## [3.5.0] — 2026-12-09
"Fewer switches, switched on." The owner's words: a car with 738 buttons could not be driven. This release counts the
settings, puts the harness under its own size check, and turns on by default what 3.4.0 to 3.4.2 shipped off.
- **One settings panel** (`npm run settings`). A panel of 68 rows in 9 groups: `set`, `find`, `why`, `hatches` (the
  names that are only an escape hatch, listed for removal). docs/SETTINGS.md is the panel; the full map is
  docs/SETTINGS-ALL.md. Every `STUDIO_*` name has a tier. The count may only go down: a new name fails the check.
- **The harness under its own size check** (`scripts/check-harness-size.mjs`). A file over 400 lines, a function over
  80 lines or a line over 140 characters may not grow; a new file may not start over a limit. The baseline only goes down.
- **docs/REAL-RUNS.md** replaces the markers that were scattered through the docs: what has run on a real machine, in
  one place.
- **CLAUDE.md no longer imports the task file.** The session reads `studio/CURRENT_TASK.md` itself when it starts.
- **The nineteen switches of 3.4.0 to 3.4.2 are on by default.** Unset means on; `=off` (also `0`, `false`, `no`) is
  the escape hatch. `STUDIO_SESSION_SCHEMA`, `STUDIO_INTERVENTIONS`, `STUDIO_AGENT_CLEAN`, `STUDIO_BRIEF_CEILINGS`,
  `STUDIO_DOOR_V2`, `STUDIO_RETRY_SAME_TREE`, `STUDIO_BASE_RED`, `STUDIO_STORM_GUARD`, `STUDIO_DONE_GATE`,
  `STUDIO_FAILURE_CLASS`, `STUDIO_CLAIM_WIDTH`, `STUDIO_OPS_BASICS`, `STUDIO_EARLY_RED`, `STUDIO_GUILTY_LANE`,
  `STUDIO_RIG_LIVE`, `STUDIO_PLAY_MAP_FILL`, `STUDIO_FULL_RED_LANES`, `STUDIO_DEV_SPEED`. `STUDIO_PROVE_TEST` is a
  mode: unset is `report`, `block` blocks, `off` (or `0`, `false`, `no`) is off.
- **A fault this showed, fixed.** With `STUDIO_RETRY_SAME_TREE` on, the by-name check of the target alone was turned
  into a complete land run. A step that lands nothing now stays by name (P-488).
- **The status line is read from the session log.** The launch prompt no longer asks an agent to say what it is doing
  every few minutes (a tool call each time, and a break in the work). The launcher reads the newest tool call from the
  session log ("editing <file>", "running <command>") and shows it in the heartbeat, the hand-back note and
  `npm run agent -- list`, marked "(from the log)". An agent's own `npm run agent -- now` text still wins for ten
  minutes. The launch prompts are shorter, and their ceilings were lowered.

## [3.4.2] — 2026-12-08
A patch on 3.4.1, asked for by the owner the same evening: a dev-mode game speed, and the queue core's shadow
following the 3.4.1 steps.
- **Dev speed** (`STUDIO_DEV_SPEED`, off by default). `npm run engine -- speed <1-100|off> --engine <x> --by <name>
  --why "<text>" [--slip <1-3>]` sets a game speed (a person, the overseer or the Producer; logged). A train's complete
  batch run is told `STUDIO_GAME_SPEED`; once the land script answers `[game-speed] honoured <n>`, every time figure
  the harness holds about the Play Mode stage scales by itself: a figure T becomes T x slip / speed, never above T
  and never under 30 seconds. Recorded times are kept per speed. A by-name step, the owed full run, the target alone,
  a hand-in probe and a land-ahead run always run at normal speed, so a red found at speed is repeated at normal
  speed before a lane is blamed. A test the full run finds red after batch runs at speed passed it is a speed miss
  (`speed_miss`) and its class is pinned to normal speed (`STUDIO_GAME_SPEED_1X`). The Unity template has a helper
  (`StudioDevSpeed`) so a game's own waits and timeouts scale the same way.
- **The queue core follows the guilty-lane steps.** The shadow compared nothing while `STUDIO_GUILTY_LANE` was on;
  the core already took those inputs as data, so the comparison is back and the core's imports are pure. The other
  four 3.4.1 switches reach the planner only through inputs the shadow already hands on.
- A land command no longer inherits a `STUDIO_GAME_SPEED` set in the caller's own shell, switch on or off.

## [3.4.1] — 2026-12-08
"Hardware-aware trains and early red." On one studio's log half of all land-run hours went to runs that ended red in
Play Mode, and four fifths of those runs' test minutes came after the first failure was already known. Five parts,
each behind its own switch, every switch off by default. With a switch unset nothing changes; each part's unit has a
check that proves it and adversarial checks that the part cannot let a lane land past a failing gate.
- **Early red** (`STUDIO_EARLY_RED`). The first failed Play Mode test of a batch run is told at once
  (`engine.land.first_red`, to the lane that owns the test's class, else the producer) and ends the run, once per train.
  One rule with the storm guard. A stopped run is never a complete run: nothing lands by name after it, and the
  complete run that follows finds the other failures. It needs `play.watch` with a `fail` regex; the Unity template
  has a reference listener that writes one line per finished test (untested on a real editor).
- **Only the guilty lane leaves** (`STUDIO_GUILTY_LANE`). Owning a failing test is a suspicion: an owner is held only
  after a by-name run shows it red alone. Once any lane left, the rest land only on a complete green run. A red no
  single lane reproduces is named `combination` or `flaky` in an event; a flaky pass lands nothing by itself.
  docs/ENGINE-RED.md has the table of how a red is treated.
- **Sizing from the machine as it is** (`STUDIO_RIG_LIVE`). Memory is read live before a heavy job is admitted; a
  job kind's need is the highest of its recorded peaks once it has three; a running Play Mode stage keeps what it has
  not used yet; the number of engine land runs at once follows what fits, never past the gate copies that exist.
  `engine.land` records the headroom during Play Mode.
- **Play Mode map proposals carry an answer** (`STUDIO_PLAY_MAP_FILL`). `play-plan --propose` fills a filter from
  tests beside the code, assembly references and past reds, and says when a folder cannot be narrowed.
  `play-map --apply` writes map entries too. A red full run on a class a focused train left out is a logged miss
  (`play_map_miss`). While the full land run is overdue or switched off, every Play Mode stage runs in full.
- **A red full run names who landed** (`STUDIO_FULL_RED_LANES`). Its task and event list the lanes landed since the
  last green full run. A test it found red is never passed as already red (known red, base red, a retry by name)
  until a full run is green on it; when the fix task closes, the next full run is due at once.

## [3.4.0] — 2026-12-03
From a read-only audit of a real studio: 33 days of its event log, two outside reports checked line by line, five
independent reviewers. The rule of this release: nothing here makes a check pass that would have failed, and where
"green" changes it only gets stricter. A studio that sets nothing keeps landing work as before, with two stated
exceptions below.
- **A land run ends a hung test itself.** `engines.<x>.play.watch` reads the run's test log as it grows: the same test
  running past `testMaxMin`, or a `stuck` line whose token does not change for `maxMin`, ends the land command (not
  the train) and the run is red on that one test, cause "hung". The status names the test now running on a long run.
- **`train decide` works in a rules-stage window**, a decision that lapsed is marked stale and never applied later
  (3.3.1 could restart a train that had already found the culprit), a lane held by a decision stays queued, and a
  hold shown wrong clears the lane's "alone" mark.
- **Honest land records.** A run that lands nothing says "probe passed (nothing landed)" (`meta.probe`). A by-name
  landing retry that ran no test is red; if the land script landed anyway, the train stops and says a person must look.
- **The overlap scheduler compares like with like**: same scope, medians, both at least `machine.pairMinMin` minutes
  (default 2). Pairs stopped under the old rule start again once. A heavy run's hold follows the p90 its kind measured
  (5 or more runs), never below the floor; what the land command itself waits for is unchanged.
- **Beta mode needs a valid signature** in a studio that has an owner key; `studio/beta.json` is always protected;
  `beta -- on --roles none`; a never-by-a-stand-in list (the grader, the gates, the keys, the land command and other
  keys that decide what PASS means); and a protected config change lands only after a verify on the tree with the
  change applied. No end date.
- **The weakened-tests check reaches the engine repo**, at the queue door, on the lane's own commits, with
  `engines.<x>.weakening.categories` and `engines.<x>.ownerPaths` (default: the land script). Report-only by default
  (`weakening.mode`: report, hold, off).
- **Two checks stop passing when nothing ran.** A holdout gate with no cases is recorded "not run" (the train still
  passes; the digest warns), and a case with no expectation fails. "Ran nothing" is red by default
  (`STUDIO_SILENT_GREEN=warn` restores the old default). EXCEPTION 1: a game gate whose runner prints "no tests
  found" now fails.
- **Agents.** The launch prompt gives the agent's real name, never a shell variable; read-only git verbs are allowed
  in the agent's own engine lane; `task pause --cause env|scope|blocked|train|other`; a task the environment blocks
  is parked, not relaunched (EXCEPTION 2: after `--cause env|scope`, or two refused starts for a missing lane or
  worktree); the Producer is not woken for what it cannot clear; the futility check reads its own session's log;
  harness lessons go to `studio/HARNESS-TASKS.md`, not the game's board; a planned refresh with work in the lane is
  `continues`, not "no work".
- **The queue core in shadow.** `harness/queue-core.mjs` is the start of one queue core for both trains. This release
  it decides nothing: after each live decision it is asked the same question on a copy of the inputs, and
  `train.shadow` records whether it agrees (`npm run task -- train shadow`, `STUDIO_TRAIN_SHADOW=off` to switch it
  off). Covered so far: the engine train's next step after each result, the studio train's run-alone pick and its
  outcome on plain red/green trains. docs/WORK-ORGANIZATION.md lists what "0 mismatches" does not cover yet.
- **A config change says what it does to test selection** (`meta.selection` on `config.applied`/`config.held`,
  `npm run engine -- config-diff <task|file>`), and one that takes the kept rules shards from some to none is held
  before any check is spent on it, unless the proposal carries `"acceptFullRecheck": "<why>"`.
- **A weakened-tests hold is released with the owner's key only.**
- **Measured, not changed:** `engine.rules.ahead_missed` records what a dropped check ahead would have saved.
- **Deleted:** the web tester (`harness/tester.mjs`, its driver, `docs/TESTER.md`, units `279t` and `320e`, nine
  settings). The fun probes stay: the web `browser-play` gate runs them.
- **From the throughput audit of 4 December.** A studio's overseer asked for 17 changes to make engine trains faster
  and keep the disk from filling. Each was checked against that studio's log before anything was built; six things
  came out of it, one of them a pass that had never run, and the
  larger costs turned out to be settings and the machine (the release notes of 3.4.0, in git, "The throughput audit").
  - **The parts of a split rules check start longest first** (by each part's usual time; a part with none on record
    first). Same commands, same number at once. Replayed on 38 full checks: 7.4 minutes less per check (median),
    14 to 15 on 69-part checks.
  - **`train status` says "rules check" while a re-check runs** after a red land run (it said "overseer window" for
    up to 95 minutes), and how far a split check is: "41 of 69 parts done, 3 running (A, B, C)".
  - **A rules check names the files no shard owns that made every mapped shard run again** (`shards.loose` on
    `engine.rules`, a log line, a digest line). Measurement only.
  - **The queue door's own-tests check has a third verdict, "partial"**: one runner was green and another judged
    nothing. It was recorded "pass". The record says which runner did not run and why (`ran`, `notJudged`); a red on
    a class the door did not judge says so (`doorMissed`); the digest counts them. Nothing is queued or refused
    differently.
  - **`task done --train` on an engine task announces each long step of the queue door** with its time limit before
    the step starts, and says the lane is queued only when the checks end.
  - **The supervisor's disk pass runs.** Its entry point ended with exit 13 (an unsettled top-level await) every
    time since 2.98, with its output thrown away: no copy was ever removed under `disk.pruneUnderGb`, no queued
    lane's copy dropped, nothing swept. It now runs to the end, writes its result to `.studio/lanes/short-pass.json`,
    and a pass that fails or leaves no result is a `disk.pass_failed` event. Because its removals have never run on a
    real machine, it **reports first**: `STUDIO_DISK_PASS` is `report` (the default: `disk.report` says what it would
    remove), `on` or `off`. One copy that cannot be removed no longer ends the pass, and a short disk with nothing to
    remove is said once an hour, not every ten minutes.
- **The big update (8 December): eleven more parts, each behind its own switch, every switch off.** Two outside
  studies and an overseer's write-up were checked claim by claim, four ideas were replayed on a studio's recorded
  logs, and only what the logs confirmed was built. A studio that sets none of these switches runs exactly as before:
  each part's unit holds a check that proves it.
  - **Measurement first.** `STUDIO_SESSION_SCHEMA`: a session end carries the first model call's tokens
    (`meta.firstCall`), a session end with a broken record is still written and raises one `agent.session.invalid` a
    day, and the digest shows "$ per finished task" and start-up tokens by role. `STUDIO_INTERVENTIONS`: the digest
    counts the overseer's interventions per day by one fixed definition.
  - **Smaller, cleaner sessions.** `STUDIO_AGENT_CLEAN` (`on` or `strict`): a claude session is launched with only
    the project's own tool servers, and the launcher checks the session's own start record; a tool from anywhere else
    is an `agent.tools.leak`, and `strict` ends the session before it can run one. `STUDIO_BRIEF_CEILINGS`: a ceiling
    on every always-loaded text that only goes down (`node scripts/check-brief-ceilings.mjs`), and a role brief that
    had to be cut says so.
  - **The hand-in door.** `STUDIO_DOOR_V2`: test classes come from declarations only (a word in a comment was taken
    for a class and its substring filter matched other tests), each class goes to a runner that can see it
    (`rules.byName.paths`), "pass" means every class was judged, and a Play Mode probe that is off says so every day
    with the command that turns it back on (`npm run engine -- probe on`). That command guards itself, with no owner
    signature: a person or the overseer only, a reason that is kept, and a trial in which a probe run that fails or
    hangs turns the probe off again and says why (`task.train.<x>.probe_auto_off`). `STUDIO_PROVE_TEST` (`report`
    or `block`): a test class a lane adds must fail with the lane's other changes taken out.
  - **The train.** `STUDIO_RETRY_SAME_TREE`: a retry by name lands only on the tree the last complete run tested (a
    move of the target under `rules.ignore` alone is forgiven; a lane's head must be the one tested).
    `STUDIO_BASE_RED`: a hold the train itself placed is lifted when the target alone is red on that very test.
    `STUDIO_STORM_GUARD`: ten failed tests in the first twenty minutes end the land run early and red, a red run with
    more than twenty failing tests places no own-test holds, and `train unalone <ID>` takes back a land-alone mark
    the train set.
  - **Done means done.** `STUDIO_DONE_GATE`: a task with a done-condition (`task add --done-when "<command>"`) closes
    only after the harness ran that command on the landed tree; a failing or unrunnable one leaves the task open and
    never touches the landing. `--force` no longer skips it.
  - **For the overseer.** `STUDIO_FAILURE_CLASS`: every hold, drop and hand-back carries one of six classes, written
    at the source, and agents are told to give a cause. `STUDIO_CLAIM_WIDTH`: a path claim on a whole top-level
    folder of any repo the studio works in is refused. `STUDIO_OPS_BASICS`: a spin-down that starts no agent and
    lets trains land, usage shown where the overseer looks, a "silent" notice that reads the whole window, an alert
    when nothing has landed for 12 hours, and a land estimate that says "usually" and "up to".
  - **Not built, on the evidence:** a breaker that parks a task after two empty sessions (replayed on a week of
    sessions it blocked 18 that went on to work); a check before launch (the launcher has asked `startRefusal` since
    2.84); a block on `--force` closes (a reason and the owner's approval are already required); an automatic retry
    of machine failures (labels first).
- Checks: units `340a` to `340h`, `340j` to `340y`, `340r2`, `340s2`, `340t2`, `340u2`, `340v2`. Problems: P-443 to P-479. Details: the release notes of 3.4.0, in git.

## [3.3.1] — 2026-12-01
The first day of a real studio on 3.3.0: seven hours, six engine trains, nothing landed. Two of the causes were faults
in 3.3.0 itself. Every fix here was first reproduced in a stand-in.
- **A lane owns what its own commits change.** The owner rule compared a lane with the target's tip, so a lane days
  behind seemed to change everything the target had changed, and only the first 300 paths were read: the lane that
  added a failing test was not named, the lanes built on it were, and the culprit stayed in the batch. Now the diff is
  from the merge base (`ownPaths`), in the owner rule and in five older per-lane questions. A lane too large to read
  makes ownership not unique, and nobody leaves on it.
- **`train decide` outside the overseer window does the work itself** (holds at once; with `--restart` ends the train
  and starts the rest) or refuses plainly; it no longer answers "takes it" to a train that is not waiting. The status
  says when the window closed, and a window that opens pages the overseer through the Studio Status alerts.
- **A red with many failing tests.** A test is also owned by the one lane that changes a file its failure's message or
  stack names; every failing test is counted (up to 200); owners of part of a red leave and the rest is judged by the
  next run; and a red of more than `engines.<x>.retryMaxFailures` tests (default 5) that cannot be run by name gets no
  whole-batch retry.
- **A lane marked "alone" no longer cuts the batch**: it is the next train, by itself.
- **A train ends its own run when its cancel file appears** (every run looks every 2 seconds), so a cancel no longer
  depends on reading the process list from outside; when that list cannot be read the message says what happens next.
- **The upgrade's steps after the merge run in a fresh process on the new code** (`npm run upgrade -- --after-merge`);
  the preflight no longer calls a studio's own file in a harness folder a patch to drop.
- A check that failed by the hour (`320d`, 07:00 to 07:59 UTC) has one clock.
- Checks: units `331a`, `331c`, `331d`, `331e`, `331u`. Problems: P-435 to P-442.

## [3.3.0] — 2026-12-01
A red on a lane's own tests ends in minutes. The overseer's twelve requests after fourteen hours on 3.2 (five engine
trains, one landed), each checked against the studio's own event log first, and the measures the baseline of the
overhaul plan lacked. Details: the release notes of 3.3.0, in git.
- **A red whose failing tests all belong to lanes of the batch holds those lanes and lands the rest in the same
  train** (`engines.<x>.ownTestsRed`, default `"hold"`): no retry, no hunt; the held lane lands alone next time and a
  new head lifts the hold. One `red` event names the tests and their owners. When ownership is not unique the overseer
  can get a window (`overseerWindowMin`) and decides with `npm run task -- train decide`.
- **An input file the land run itself rewrites no longer drops every rules green** (`rules.inputsWritten`): the harness
  fingerprints the rules inputs before and after its own land run and leaves out what the run rewrote, with one warn
  event. A rules check says how many parts ran again for which reason. The 3.2 guess by file times is gone.
- **The daily full run starts on an empty queue or in a quiet window the studio names** (`engines.<x>.fullLandWhen`),
  says its usual length first, and pages once when overdue instead of going ahead of waiting lanes.
- **A lane's own tests can meet the queue at hand-in** (`engines.<x>.queueTests`, default `"off"`), and files that
  three or more queued lanes change are named at hand-in and in `train status`.
- **A Unity land script gets a ready filter for quarantined tests** (`STUDIO_UNITY_QUARANTINE_FILTER`), with reference
  snippets (docs/examples/land-quarantine.md); two cases in a real editor prove the filter.
- `task start` makes the engine worktree for a task that has no branch yet; a disk warning no longer ends a command
  with "unsettled top-level await"; under the disk floor the janitor removes clean engine copies that are done or
  pushed. `heavy start --name` refuses a second live copy; the status says who holds the memory when builders are held.
- **Measures:** train, round and kind on every `engine.land`; a cause from a fixed list and the head on every
  hand-back; `actor` and `onBehalfOf` on owner-level events; `--during-train` needs `--why`; the frozen measuring
  script ships as `npm run baseline`, and `scripts/check-event-names.mjs` fails when an event it reads is no longer
  written. The made-up train bench is removed.
- Checks: units `330t`, `330k`, `330f`, `330j`, `330m`, `330o`, `330l`, `330q`, `330z`. Problems: P-426 to P-434.

## [3.2.1] — 2026-12-01
Two faults that 3.2.0 met on its first real day, before it was merged. 3.2.0 itself was never on `main`: the studio on
record pulled an early copy of its branch, and this is the first release that carries it.
- **A by-name rules run that finds no test on a smaller tree no longer turns narrowing off** (the overseer's B-170).
  "No test matches" on a tree without the lane that adds the failing test means the test is not there, so that tree is
  not red on it. Only a filter that matches nothing on the whole batch does not fit the runner.
- **The Unity template compiles in a real editor.** The first online run with a working Unity licence opened
  `engine/_unity`: `Sim` in `Studio.Game` was the namespace, not the class, and the editor ran no test.
- Checks: unit `321b`; `296b` (b7) expects the one confirming by-name run. Problems: P-424, P-425.

## Earlier releases (one line each; the full text is in git history: git log -p -- CHANGELOG.md)

- **3.2.0** (2026-12-01): A red that is no lane's fault costs minutes, not hours; one helper per job: the overseer's fifteen requests after a day on 3.1, and a bench.
- **3.1.0** (2026-11-29): A lane is compiled with the queue before it is queued, a hang watch for engine runs, a bench for the train, and the overseer's thirteen requests.
- **3.0.0** (2026-11-29): Trains that leave full: a shard runs again only when a file it reads changed; the overseer's ten requests after two days on 2.99.
- **2.99.0** (2026-11-26): Mixed trains that don't stall, checks that run only what changed: the overseer's 14 items after two days on 2.98.
- **2.98.0** (2026-11-24): Keep the line full: the daily full land run in parts, rules parts that build once, a train that reads its config afresh, empty lanes left out, porters on slices, quick lanes past a slow head.
- **2.97.0** (2026-11-21): The rules green is judged by what lands (a lane copy read at its commit); the union merge for list files; memory kinds; a drain that restarts; the first failing test's blame.
- **2.96.0** (2026-11-20): Measured memory and CPU per run, each rules test once per tree, a red rules check narrowed by the failing tests' names; held lanes left out before the pick; landing posts.
- **2.95.0** (2026-11-18): The full rules check in shards (`rules.shards`, a green kept per shard) and a playtest build in one command; `Systems ON: n of m` on the status pages.
- **2.94.0** (2026-11-18): The next batch is checked while the land run runs (`rules.ahead`); scorecards tell landed from closed; one count for "engine tasks that can start".
- **2.93.0** (2026-11-18): One rules check per train. The check runs the batch first and a landed tree keeps its green; any agent can port for the engine; `task after`, `train slice`, `task duplicate`; a command past its time limit is ended with everything it started.
- **2.92.0** (2026-11-17): Bad news at the queue door, not hours later. The compile search runs when a branch is queued; the check before queueing judges the branch merged with the target; a land run red on a compiler error hands back the branch that changed that file.
- **2.91.0** (2026-11-17): No full run ahead of a waiting batch. A due full run waits for an empty queue; `rules.ignore` lets a rules pass survive a record commit; release branches merge with a merge commit.
- **2.90.0** (2026-11-16): The overseer's list. The rules check's time limit follows the suite; a compile error is searched with the compile command; `preQueue`, `blame`, `rules.first`; two land runs at once; slices.
- **2.89.0** (2026-11-16): Which functions a studio runs. (Removed in 2.99: nobody read the record.) Each harness command records the functions it called (`.studio/usage/functions/<version>.tsv`); `npm run commands-run -- --functions` shows what ran and what did not.
- **2.88.0** (2026-11-16): One reading of "landed" for every count (web train, engine train, both, closes), and one module of small helpers.
- **2.87.0** (2026-11-16): Shorter, same behaviour. One length rule for comments (9,431 lines to 5,151), one test kit for 244 test files, finished notes removed.
- **2.86.1** (2026-11-16): a run of the engine target alone that moved the target is judged by its result (a daily full run had been thrown away).
- **2.86.0** (2026-11-14): The engine train. New code takes effect (the supervisor restarts itself), engine batches by class, steps by test name, sparse porter lanes, the disk stop.
- **2.85.0** (2026-11-13): Hands off. A task waiting in a train queue is never handed back; the web train starts by itself; engine lanes land in batches with blame by evidence; the overseer's list.
- **2.84.0** (2026-11-12): Less waste. The documents an agent or a maintainer reads went from 1,672 KB to 958 KB; older log entries one line each; a record of which commands a studio runs (`npm run commands-run`).
- **2.83.0** (2026-11-11): Flow. A session is accounted where its work is; the engine train blames by evidence and a branch can land alone; the rules check runs the lanes' systems; plan passes that changed nothing are skipped.
- **2.82.0** (2026-11-10): measured, then cut: the scorecard read against a crew's log, engine land runs batched, the rules check before the land run, duplicate helpers folded.
- **2.81.0** (2026-11-10): grade, measure, cut again: the round scorecard (`npm run score`), the outside overseer's role, a faster self-test, duplicate helpers folded.
- **2.80.0** (2026-11-10): the trim: the hub and other unused parts cut, tracked lines 175,491 to 157,794, the timed passes moved into the supervisor.
- **2.79.2** (2026-11-07): Fixes Vertex builders that ended "no work" after huge requests, and the STUDIO_VERTEX_SHARE=0 off switch that did not stop them.
- **2.79.1** (2026-11-06): The crew's request after a good day on 2.79.0: Vertex as a builder tool, owner-set spend budgets, an engine push mode, and fat cut.
- **2.79.0** (2026-11-06): The crew's request after 2.78.2: a game tester that plays the game, the 2.78.2 bugs, the orchestrator signing for the owner, and less fat.
- **2.78.2** (2026-11-06): The crew's train-speed request from the first run on 2.78.1 (items 1 to 18) and the owner's decision on who may approve what.
- **2.78.1** (2026-11-05): The crew's patch request from the first day on 2.78, the War Room's Planning Room page, and a long-run preflight.
- **2.78.0** (2026-11-05): Builders that get more tasks right: research items PU-54 to PU-63 (all but PU-61) and the crew's B-105, with no new approval step.
- **2.77.3** (2026-11-05): The crew's patch request from the 48-hour run on 2.77.1 (B-99, B-104 to B-115, M1 to M7).
- **2.77.2** (2026-11-05): A hotfix for the crew's first hours on 2.77.1 (B-104 to B-107); the rest of that list went into 2.78.
- **2.77.1** (2026-11-05): Fixes for the crew's live-run blockers on 2.77.0 (their list of 2026-11-04, B-92 to B-103).
- **2.77.0** (2026-11-04): "Patch #2": everything on the crew's 2026-11-04 list that 2.76 did not finish, including Gemini as a first-class builder.
- **2.76.1** (2026-11-04): A lane landed under a trust note now closes its task; the train had closed it with a record the close refuses (B-85 follow-up).
- **2.76.0** (2026-11-04): The beta release: owner permissions for the orchestrator in beta mode, a Line Producer, a Discord Communicator, headless Gemini builders, bugs B-80 to B-95 fixed.
- **2.75.0** (2026-11-03): Three releases at once for the crew's restart: the rest of the emergency list (2.73.2), the War Room refresh (2.74.0) and its new look.
- **2.73.1** (2026-11-03): An emergency patch for the crew's first hours on 2.73.0 (the owner's request list from the crew's orchestrator, B-51 and B-59 to B-69).
- **2.73.0** (2026-11-03): "Autonomy, safely": a measured, reversible way to hand more to the overseer, and the last red-team holes the outside review left open.
- **2.72.0** (2026-11-03): "Better reds, better games": a red says where and why, flaky timeouts stop costing a round, engine gates prove they ran.
- **2.71.1** (2026-11-03): "Close the gate holes": red-team holes from an outside review that an agent could fall into by accident or on purpose.
- **2.71.0** (2026-11-03): "The owner layer": one log of owner and game-dev decisions, a studio policy file, an opt-in autonomous mode, and the overseer's paperwork as commands.
- **2.70.0** (2026-11-02): "Use the idle hardware": GPU work beside CPU work, faster Unity runs, a check on asset previews, and lanes that fit the disk.
- **2.69.0** (2026-11-02): "Less repeated work": the merge train stops re-running what it already knows, runs on its own, and tells a flaky test from a broken one.
- **2.68.0** (2026-11-02): "Fit the machine": the harness measures the computer it runs on and sizes its work to it.
- **2.67.2** (2026-11-02): Stop the false alarms: the crew's B-50 (a busy verify is never red) and two day-two findings.
- **2.67.1** (2026-11-02): The crew's Blender and Unity notes and the owner's one asset flow, with an asset track and gate.
- **2.67.0** (2026-11-02): The crew's day-one hitlist from running 2.65 (P-161 to P-166), starting with chain tails for stacked trains.
- **2.66.0** (2026-11-02): "Measure and find": changes from the 2026-11-02 research pass, starting with a Tokens block in `npm run autonomy`.
- **2.65.3** (2026-11-02): Fixes the crew's B-43 (a red merge train took over an hour to find the lane that broke it) and B-44.
- **2.65.2** (2026-11-02): Measurement fixes from the 2026-11-02 research pass, and the first bug a fuzz run found.
- **2.65.1** (2026-11-02): The crew's 2.65.1 hitlist: the parts that 2.64.0 and 2.65.0 did not already cover.
- **2.65.0** (2026-11-02): Hands off by default: the harness decides routine questions from evidence and logs why; people are needed only for safety gates and Bible changes.
- **2.64.0** (2026-11-01): Everything built for 2.60.1 to 2.64 in one release, so a studio upgrades once: bugs B-17 to B-41, the learning edge, sealed bench, risk-tiered landing.
- **2.60.0** (2026-11-01): The crew's round-2.60 brief: pins, shared lines, an upgrade path and heavy-lock trees, shaped by merge-queue practice.
- **2.59.1** (2026-11-01): The owner's permission rule: agents may act on a person's direct permission (P-112).
- **2.59.0** (2026-11-01): The crew's final brief of 2026-11-01 (items 1 to 16) and one gap found in the crew's logs.
- **2.58.5** (2026-11-01): Fixes from a crew report of 2026-11-01 (H-1 to H-11), starting with the hooks gate crashing on big ranges.
- **2.58.4** (2026-11-01): Three gaps found while building a game's first real replay cartridge (P-081 to P-083).
- **2.58.3** (2026-11-01): Fixes from a read-only dive into the crew's studio logs (P-069 to P-080), starting with a person's stop no longer counting as a crash.
- **2.58.2** (2026-11-01): The flaky HUD check, a gate against dodged checks, and deterministic maths in the purity gate.
- **2.58.1** (2026-11-01): The crew's Windows launch bug (agents now start with their arguments intact) and headless permissions for the agy tool.
- **2.58.0** (2026-11-01): The round-2 break-test fixes and the crew's report, batched in six parts under the owner's batching rule.
- **2.57.1** (2026-11-01): What was ready after 2.57.0, batched, starting with `agent stop` no longer killing a program that reused a stale session's process number.
- **2.57.0** (2026-11-01): Three fixes from the 2026-10-31 break tests, batched into one release; the safe agent stop (PU-17) was pulled before merge for rework.
- **2.56.1** (2026-11-01): PU-20 from the 2026-10-31 break tests: the protected-files check also sees uncommitted and already-pushed edits.
- **2.56.0** (2026-10-31): PU-15, approved by the owner: a general visual-effect skill (spec, stepped capture, frame checks, review) as `npm run vfx`.
- **2.55.0** (2026-10-31): Fixes from the crew's own logs (P-028, P-030, P-031, P-032), starting with a stale session record taking a fresh claim away.
- **2.54.0** (2026-10-31): Fixes from the first crew run on a real game (P-022 to P-027) and the first three planned updates from the research.
- **2.53.0** (2026-10-31): The public guard learns a repo's own private markers, so one game's private rules never reach a public repo.
- **2.52.0** (2026-10-31): U-003 from the studio logs: the 2.41 "two greens" self-test no longer depends on timing.
- **2.51.0** (2026-10-31): U-005 from the studio logs: `npm run public-guard` installs and checks a guard on a public game repo.
- **2.50.0** (2026-10-31): U-006 from the studio logs: parity for a Vite game, with seeds passed to both sides' commands.
- **2.49.0** (2026-10-31): U-004 from the studio logs: `npm run logs`, the studio logs' two-minute read.
- **2.48.0** (2026-10-31): The Unity track's default is a Windows game (HDRP at max quality, played as an .exe); the web version stays the browser game.
- **2.47.0** (2026-10-31): Owner-approved upgrades U-001 and U-002 for a game with an adopted web version and a Unity port in its own repo.
- **2.46.0** (2026-10-31): Unity support, which the engine track named but had no starter project, result reading, version check, controls test or CI for.
- **2.45.0** (2026-10-31): Real key presses on an adopted web game, each checked against the Game Bible, proven on a private copy of a real game.
- **2.44.0** (2026-10-31): What a long build on an adopted game needs: studio copy and game repo kept in step, workable verify times, fewer blocking flaky checks.
- **2.43.0** (2026-10-31): Bring a game that already exists under the studio: `npm run onboard -- --adopt` copies its files and declares its own checks.
- **2.42.0** (2026-10-31): The Godot pieces that must be the same version (binary, project, export templates) are checked together.
- **2.41.0** (2026-10-31): A new browser regression must pass twice before it is protected (opt-in `STUDIO_TWO_GREENS=on`).
- **2.40.0** (2026-10-31): A quieter watchdog log (opt-in `STUDIO_WATCHDOG_QUIET_MIN`) and the new signals in the health report.
- **2.39.0** (2026-10-31): The Game Bible says what each control must change, so a weak `expect: () => true` cannot pass a button that does nothing.
- **2.38.0** (2026-10-31): Built but not wired: a reachability check (`npm run reach`) for systems that tests cover but nothing in the game uses.
- **2.37.0** (2026-10-31): After work lands, every check runs on the whole game, not only the files a task touched (opt-in `STUDIO_WHOLE_GAME=on`).
- **2.36.0** (2026-10-31): A check that exits 0 but ran no tests is not a pass (the silent-green guard).
- **2.35.0** (2026-10-31): A task stopped by its budget climbs a rescue ladder instead of waiting for a person, and no step on it can gridlock the studio.
- **2.34.0** (2026-10-31): The harness's own numbers, every night: `npm run harness-health` reports refusals per landing, hand-backs and similar measures.
- **2.33.0** (2026-10-31): One door to the studio's branch, agents see only their own keys, and fixes for builders' false refusals.
- **2.32.0** (2026-10-31): Nothing a player can do goes unchecked: the Game Bible owns the controls list, a controls gate checks it, and agents cannot edit the checks.
- **2.31.0** (2026-10-31): Tracks really check in parallel, and no task can burn a day: a budget per task across every session.
- **2.30.0-q** (2026-10-24): The rest of the merge audit: landing no longer depends on the main checkout's index.
- **2.30.0-p** (2026-10-24): Tracks land on their own: path-scoped gates, so an engine-only task skips browser gates.
- **2.30.0-o** (2026-10-24): The studio supervises itself: a stall check and a wall-clock cap per session, from a study of another tool and an overnight run.
- **2.30.0-n** (2026-10-23): The gates check the game the studio is building, not the bundled example.
- **2.30.0-m** (2026-10-23): A build task has to change code: `task done` refuses it when no code changed, unless closed with `--no-op`.
- **2.30.0-l** (2026-10-23): Two fixes from the 2.30k run, starting with one builder per task.
- **2.30.0-k** (2026-10-23): Builders lock only the files a task touches, so builders on different files run side by side.
- **2.30.0-j** (2026-10-23): Fixes from driving a real game from the War Room; no new features.
- **2.30.0-i** (2026-10-23): Two fixes from real game builds plus NIM limits; no new features.
- **2.30.0-h** (2026-10-23): The cheap false-green stoppers first, then the Director keeps builders fed from clean work only, and model limits.
- **2.30.0-g** (2026-10-23): Token savers: every session of a role starts with the same bytes, long output is trimmed, know-how loads on demand, plus a Godot unit gate.
- **2.30.0-f** (2026-10-23): Parallel floors: a later phase can start its pipeline while the one before it is in art or polish, and game content becomes data.
- **2.30.0-e** (2026-10-23): Art the game can use, one token ledger across every provider, faster checks while working, and a rehearsal with no model.
- **2.30.0-d** (2026-10-23): The steering batch: forced work waits for a second opinion, big tasks split themselves, and the dev can step away and review every call later.
- **2.30.0-c** (2026-10-23): The quick wins: agents read less at the start, a task that keeps failing stops costing sessions, and a release ships with one command.
- **2.30.0-b** (2026-10-22): The hard batch: gameplay checked with real keys and clicks, a sim feature counts once the build shows it, free art comes with its licence.
- **2.30.0-a** (2026-10-22): The moderate batch: the dev's words drive the queue, the dev can overrule a gate, and the War Room says what waits on whom.
- **2.29.2** (2026-10-22): Stop the waste, finished: the turn budget for one-task sessions and the shorter start that did not ship in 2.29, plus quick wins.
- **2.29.1** (2026-10-22): Fixes 2.29.0's red CI (map find, the function-size check and the size ratchet failed on Linux and Windows).
- **2.29.0** (2026-10-22): Stop the waste: one working copy per lane, and the top open items from the third test run.
- **2.28.0** (2026-10-22): Fixes from two model reviews, the third test run on 2.27.2 and the notes its agents left, including Windows setup from PowerShell.
- **2.27.2** (2026-10-21): Fixes from the owner's notes on the War Room and the engine track; the Arcade now plays bundled builds.
- **2.27.1** (2026-10-21): `npm run task -- stop` now stops the running agents, and Stop all and Pause save each agent's uncommitted work as a patch.
- **2.27.0** (2026-10-21): The engine track: a Godot (or Unity, Unreal) version of a web-proven game, run as its own team and linked only by a parity test.
- **2.26.0** (2026-10-21): Fixes from the second test run and token numbers from the first, starting with one launcher instead of two.
- **2.25.0** (2026-10-21): Make "good" a gate, not a guess: a person's verdict closes a phase, and every game gets an identity.
- **2.24.1** (2026-10-21): A self-test fix: the stopped-agent cooldown test waits for the hand-back; no harness behaviour changed.
- **2.24.0** (2026-10-21): Fixes from the first test run's priority lists and a second game run: what stalled a real run or let a broken game look green.
- **2.23.0** (2026-10-21): Hiring: agents are hired into departments from the CLI or the War Room, and a new role, the dev hacker.
- **2.22.2** (2026-10-21): The browser check plays bundled games: `browser.dist` serves the build folder instead of a dev server.
- **2.22.1** (2026-10-21): "Needs you" no longer shows golden-change cards for a fresh clone's history, and the "studio is idle" alarm waits for first activity.
- **2.22.0** (2026-10-21): The studio keeps itself running: the supervisor (`npm run studio:start`) starts a fresh agent per task and stops at set limits.
- **2.21.0** (2026-10-21): The Arcade (play the last good build in the War Room) and saved playable builds.
- **2.20.0** (2026-10-21): The Asset studio: every asset the art department makes, with feedback per card and rounds without waiting.
- **2.19.0** (2026-10-21): Forced work grouped by cause (`npm run causes`), from the art agent's notes and the owner's notes on the Studio view.
- **2.18.0** (2026-10-21): The browser play gate (`npm run play:browser`): plays the game start to win in Chromium with real key presses and clicks.
- **2.17.0** (2026-10-21): The art department from day one, and War Room actions that reach agents.
- **2.16.0** (2026-10-21): Pace, from precise and slow to extreme speed, sets how many agents run at once, plus a MAX SPEED lever.
- **2.15.0** (2026-10-21): Fixes from the first real game run, each reproduced first and covered by a self-test.
- **2.14.2** (2026-10-21): Preflight reported router keys that were not set: an empty `KEY=` line in `.env` borrowed the next line's value.
- **2.14.1** (2026-10-21): `npm run review`: a model from another company reviews a task's tagged commits and writes a verdict.
- **2.14.0** (2026-10-20): `npm run preflight` (checks a clone is ready for a test run) and Stop all agents (`npm run task -- stop | resume`).
- **2.13.1** (2026-10-20): `npm run hud:check` (optional gate `hud`), which opens the War Room in Chromium and uses it like a person, plus fixes.
- **2.13.0** (2026-10-20): Node and Python now hash every state alike, and determinism checks compare SHA-256, not the display hash.
- **2.12.0** (2026-10-20): A bug's regression must fail before the fix, and `system` tasks (a spec, scenario, goldens, playtest and cross-family approval).
- **2.11.0** (2026-10-20): Agent identity ("Who you are" in role cards) and player personas read by `npm run fun`.
- **2.10.0** (2026-10-20): Two-tier hashing: goldens and regressions pin SHA-256 of the canonical state; the display hash is FNV-1a 64-bit.
- **2.9.0** (2026-10-20): The Liaison, the agent the game dev talks to, and labels on the Idea Board.
- **2.8.0** (2026-10-20): The Game Bible as structured data, and Intake (about 19 questions, play length first).
- **2.7.0** (2026-10-20): "Cheap prepare, strong act" is real (`npm run brief -- <ID> --model`), and a Windows CI job.
- **2.6.0** (2026-10-20): An agent drawer in the War Room, and content-based done-checks.
- **2.5.0** (2026-10-20): Focus briefs (one page an agent reads instead of the repo) and kickoff prompts.
- **2.4.0** (2026-10-20): A model scorecard (`npm run scorecard`) and self-improving retros (`npm run retro`).
- **2.3.0** (2026-10-20): Done-checks by task type, and `--force` pings the Producer.
- **2.2.1** (2026-10-20): A dependency and tooling refresh: Node 22 and 24 supported, newer GitHub Actions, Python 3.13 in CI.
- **2.2.0** (2026-10-20): Fixes for a bypassable purity gate and over-wide isolation gate exemptions.
- **2.1.0** (2026-10-20): One-command setup (`npm run setup`) and prepare-then-escalate briefs.
- **2.0.0** (2026-10-19): A 7-module Mission Control War Room in `hub/`.
- **1.0.0** (2026-10-19): The initial public release of the generalized studio harness.
