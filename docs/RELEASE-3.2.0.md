# 3.2.0: a red that is no lane's fault, and one helper per job (`docs/RELEASE-3.2.0.md`)

Written 2026-12-01, two days after 3.1.0. Three things in one release: the overseer's fifteen requests after the first
day of a real studio on 3.1; the owner's order to shorten and merge overlapping code; and a bench that can show what
the first of those is worth. Only this page and the one for 3.1.0 are kept; older release notes are in git history.

## Why

One day of a real studio on 3.1.0: four engine trains, one landed. The overseer's summary: "one red that is not a
lane's fault (flaky, or already red on the target) costs 2 to 6 hours, because the harness keeps searching for a
guilty lane that does not exist."

- A test was red on the target itself. The search handed back four good lanes, one after another, in 70 minutes,
  each time concluding "first not green with" the lane it had just added. Nothing ran the test on the target alone.
- A test failed only by its own time limit under load. Every re-run by name passed. The train spent about six hours
  on slices and blame.
- After a lane was dropped, all 43 kept rules shards ran again (about 75 minutes).
- After the upgrade no supervisor was running; nobody was told.

And the owner's standing order: this code base is the maintainer's own to keep; shorten it, merge what overlaps.

## What was added, by request

| # | Request | What the harness does now | Default |
| --- | --- | --- | --- |
| R1 | Check the target before blaming lanes | Before any lane is handed back for failing tests that no single branch is tied to, those tests run once by name on the target alone. Red there: no lane is handed back, one fix task is filed (`engine-target-red`, source "blame"), and `engines.<x>.targetRed` decides: `"stop"` ends the train with the queue as it was and pages with the quarantine command; `"past"` goes on with those tests quarantined for this train, when the land script honours the list. | On where the land script runs tests by name; `targetRed: "stop"` |
| R2 | A timeout-only red retries before slicing | A rules check, check ahead or land run whose every failure is a time limit (`engines.<x>.timeoutPatterns`) runs just those tests once more by name on the same tree. Green: the stage is green, a `test.timeout_flake` event, the flake window notes it. | On (`timeoutRetry`); the rules check needs `rules.byName` |
| R3 | A quarantine list | `engines.<x>.quarantine` with who, why, expiry and a linked task; `npm run engine -- quarantine list\|add\|lift`. Passed to every run as `STUDIO_QUARANTINE` and `STUDIO_QUARANTINE_FILE`; left out of the rules commands by `rules.quarantineFilter`; a quarantined red is never counted against a lane. Lifted by itself at expiry or when the task lands. Adding is an owner-level decision: a worker is refused. | Empty |
| R4 | Shards re-run only for what they read | The cause was not the settings file: a file under `rules.inputs` was rewritten by the land run itself. `rules.inputsIgnore` leaves such a file out of the key; `rules.keyEnv` names settings that do belong in it; the "ran again" reason names the command, the setting or the input folder and file that changed, and says when the file was rewritten during this train's own land run (event `engine.rules_input_written`). | As before until set |
| R5 | A handover never leaves zero supervisors | The fresh supervisor waits for the old one and takes over when it is gone (it gave up after 60 s, and then both ended). After `STUDIO_SUPERVISOR_HANDOVER_MIN` (10) it warns once and keeps watching. `studio:status` begins "No supervisor is running" whenever the recorded pid is dead. | On |
| R6 | Hang watch per test group | Idleness was already measured per shard. Now a hung shard is ended and retried at once by itself while its siblings go on, `engine.hang` names the shard, and `kill-hung --shard <name>` ends only that shard's tree. | On |
| R7 | Hold a lane off trains | `npm run task -- train hold <ID> --why … [--until …] --by …` and `train release`. A held lane keeps its place and is skipped by every pick. A time block (`block --until`) now keeps a queued lane out too. | — |
| R8 | The pick-time race | Holds and blocks are read at pick time inside the pick's lock; after a person cancels a train, auto-start waits `engines.<x>.cancelGapMin` (2). | On |
| R9 | The check ahead names what failed | A red check ahead records its failing tests and the lanes tied to them; `train status` shows them; event `task.train.<x>.rules_ahead_red`. | On |
| R10 | Stale dependency alarm | A task that waits on a parked, paused, obsolete or unmoved task for more than `STUDIO_STALE_DEP_HOURS` (12) gets one warn event and one notice with the chain and a one-line fix, once a day. | On |
| R11 | `task add --note` | Accepted (the task's first note in the builder's brief). An option `task add` does not know is refused, naming the closest one. | On |
| R12 | Wind-down | `--until` while one is active changes the end; a time with a zone is read as written; a bare clock time is read in the studio's zone, echoed with its offset, and means tomorrow when it has passed. | — |
| R13 | Outside art, end to end | A kind with `stage: true` copies an approved delivery into its staging folder; `task outside integrate` files one integration task per batch, in order; landing marks the files in game; `task outside report` and the owner page show staged against in game. `integrate.auto` files the task by count or age. | Off |
| R14 | A judge for the tour | `afterLand[].judge` as an object (`tool`, `rubric`, `reference`, `views`, `min`, `maxViews`) sends each picture, its reference and the last landing's picture to the studio's review tool and writes the scores in the 3.1 results format, so history and the one alert on a drop work unchanged. A bad answer is "not judged", never a red. | Off |
| R15 | Heavy outside jobs | `npm run heavy -- start` runs a job detached from the shell that started it (log and exit code kept), with `wait` and `stop`. A kind that would push free memory under the floor while an engine land run holds it waits (`machine.kinds.<k>.whileLand`). | `start` is a new command; `whileLand` applies to kinds a studio defined |

Also from the day's bug notes: a planner's part of a split task inherits the parent's track, lane and priority.

The "reaper" in the overseer's notes is the agent application's own low-memory stop of background shells, not the
harness. The harness cannot switch it off; `heavy -- start` takes the job out of the shell it kills, and the door
keeps the job from starting into a land run's memory.

## For the maintainer's own list

- **`npm run upgrade -- firstday`:** rows to run on the real machine right after an upgrade: a supervisor is running
  on the new code; the hang watch can end a process tree on this OS; each engine's quick compile command exists and
  starts; removable work copies as a dry run; the settings whose default changed.
- **The bench meets the reds a real studio met** (`docs/BENCH.md`): a per-step breakdown of where a train's time goes;
  profile keys `targetRedAt`, `timeoutFlake`, `clashPairs`; `qa/bench/hard-day.json`; `--compare a,b` with `--resume`.

## What the bench measured

Two tiny days (10 to 16 lanes, two simulated hours), 3.1.0 against this release, same seed:

| | 3.1.0 | 3.2.0 |
| --- | --- | --- |
| A test red on the target: lanes handed back | 5 | 0 |
| The same day: tasks landed | 5 | 9 |
| A timeout-only flake: lanes handed back | 6 | 0 |
| The same day: tasks landed | 4 | 10 |

A model with stand-in tests, one seed. It shows the direction and the mechanism, not a studio's numbers.

## One helper per job

52 files defined their own git wrapper, 18 their own number reader, 17 their own file walker, 12 their own JSON
writer. The shared helper module had kept one export per token-identical body, so near-twins multiplied. Its rule is
now one helper per job (`harness/helpers.mjs`, a leaf; safe writes in `harness/fsafe.mjs`): `git`, `gitOut`, `num`,
`numPos`, `cut`, `listCut`, `median`, `pctl`, `r1`, `slash`, `sleep`, `walkFiles`, `onPath`, `agoText`, `parseUntil`,
`readJson`, `writeJson`, `writeJsonQuiet`. A local copy stays only where a call site depends on its difference (a git
wrapper that sets `env`, `input` or a timeout; a median that takes the lower middle), and the range reports list each.

Measured over `harness/`, `scripts/`, `tools/` and `hub/`, 3.1.0 against this release: top-level functions 5,395 to
5,279 with fifteen features added; functions with the same body in several files 77 groups (117 duplicate lines) to
14 (18); the same body under other names 32 groups to 14. Sixteen `xxxOn(env)` setting switches come from one factory
(`switchOf`), thirteen state-file one-liners from one (`engineFileOf`), the walkers of ten files from `walkFiles`, and
the two check-ahead modules share their state helpers. The helper module's eleven near-twins of its own (four number
readers, three git wrappers, two sleeps, two JSON writers) are gone.

**Removed, with the same evidence rule as 3.1** (no event, state file or config of them in a real studio's records):
closed loop (`npm run closed-loop`), whole game (`npm run whole-game`, the "whole" task type and its three settings) and
the Idea Board (`npm run idea`, `task add --idea`). Design fidelity stays: the studio on record has it on as a gate.
With the Idea Board gone, an R&D task defaults to the study check and a planner task to none.

## What changes without a setting

1. Before lanes are blamed for tests no branch is tied to, the target is checked once by name; a red target ends the
   train with nobody handed back (`targetRed: "past"` goes on instead).
2. A timeout-only red is run once more by name (`timeoutRetry: false` turns it off).
3. A time block keeps a queued lane out of trains; auto-start waits two minutes after a person's cancel.
4. `task add` refuses an option it does not know.
5. A hung shard of a split is retried at once, not after its siblings.
6. The stale-dependency alarm is on (12 hours).
7. Several state files are now written through a temporary file and a rename; their content is unchanged.
8. `npm run closed-loop`, `whole-game` and `idea` are gone.

## Existing checks changed or removed on purpose

- The target check adds one run by name before a search narrows, so five checks that count runs or rounds count one
  more: `286b` (the `bisect-plan` line and the by-name search: 5 to 6), `279e` (3 to 4, and it now asserts that the
  second run is the target check), `283b` (3 to 4), `290b` (5 to 6, 4 to 5, 5 to 6). Every other assertion stands.
  A sixth, `290b` "the second gate's script moves the target", had caught a fault in the target check itself (a
  target that moves during the check must stop the train): fixed in the product; its stand-in now waits for the
  paired by-name run it was built around.
- `2791c`: `studio:status` after a stop begins "No supervisor is running", as R5 asks; it began "Not running".
- Units `259d`, `260d`, `2672a` and the supervisor-halt check took the test machine's memory: on an 8 GB machine the
  budget answered "waiting for RAM" before the heavy lock could answer, and seven checks went red. They now run with no
  machine scan and a fixed free figure (`pinnedMachine()` in `qa/kit.mjs`, two settings that existed). No assert changed.
- `320g` (g1): its busy stand-in worked for a fixed 13 seconds and a loaded machine overran it; it now works until the
  idle shard's retry has started. A retry that waited for the sibling would still fail the check.
- `293b` (record): it read the job event the moment the session record said "ended"; the event is written just after,
  and a read during the append saw no events (red once on Windows). It now waits for the event itself.
- Removed with their features: `qa/selftest-237.mjs` (whole game); the Idea Board steps and the `idea --help` check in
  `qa/selftest.mjs`; whole-game cases in `240` and `244`; the line that switched whole game on in six units. The closed-loop
  check in `qa/selftest.mjs` still proves a replay stops at its tick, from a hand-written trace.

## Size

| | 3.1.0 | 3.2.0 |
| --- | --- | --- |
| `harness/` modules | 346 | 348 |
| `harness/` lines | 89,700 | 90,160 |
| Top-level functions (harness, scripts, tools, hub) | 5,395 | 5,279 |
| Test units | 394 | 402 |
| `STUDIO_*` settings | 776 | 778 |

Fifteen requests added about 1,700 lines; condensing and the three removals took about 1,250 out. The release is 460
lines larger than 3.1.0 and has 116 fewer functions.

## Limits, said plainly

- Nothing in this release has run on a real Unity project, in a real agent session, or on Windows outside the online
  checks.
- The target check and the timeout retry need a land script that runs tests by name and honours the probe; for a
  studio without one, blame works as in 3.1 and the status says why.
- `targetRed: "past"` and a quarantined test in the land run need the land script to read `STUDIO_QUARANTINE`. The
  harness cannot make a script skip a test.
- The built-in judge was tested with a stand-in review tool only. Whether a real model keeps to the answer format or
  scores sensibly is unknown; a bad answer is "not judged".
- `heavy -- start` was shown to outlive the command that started it, not an agent application stopping its shell.
- The cause of the 43-shard re-run is inferred from one file's modified time on the studio's disk; the new reason
  text will confirm or refute it the next time.
- The mechanical condensing saves about a line per copy. The large overlap that remains is the two trains (the web
  train and the engine train, about 5,800 lines between them) and their paired modules; that is a round of its own.

## For a studio taking it

1. Upgrade between trains, then run `npm run upgrade -- firstday`.
2. If a file under `rules.inputs` is written by the land run or the play tests (a save file), add it to
   `rules.inputsIgnore`.
3. Replace a shard removed by hand with a quarantine entry: `npm run engine -- quarantine add --test <name> --why …
   --task <ID> --by <owner or proxy>`, set `rules.quarantineFilter` for the rules commands, and make the land script
   read `STUDIO_QUARANTINE`.
4. Start heavy outside jobs with `npm run heavy -- start --kind <k> -- <command>` and name the kinds in
   `machine.kinds`.
5. Decide `targetRed`: `"stop"` (default) or `"past"`.
