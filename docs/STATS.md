# The stats logbook (`harness/stats/`)

A local record of how the studio runs: trains, stages, reds, sessions, queues, the machine and the gates. It is plain
Node.js: no model calls, no tokens, no network. Rows go to `.studio/stats.db` (Node's built-in `node:sqlite`, WAL
journal) or, where that module cannot load, to JSONL files under `.studio/stats/` with the same tables.

## What is recorded

Two kinds of input feed it. The event log (`.studio/events.jsonl` and its rotated `events-<time>.jsonl` files) is read
from a cursor per file, so nothing is read twice, also across a rotation. Hooks in the gate runner, the supervisor, the
engine train and the launcher append one line each to a spool (`.studio/stats/spool-<kind>.jsonl`); they open no
database and never stop their caller. `npm run stats -- ingest` (and the commands below) drain both into the tables,
write daily and weekly rollups, and drop raw rows older than 30 days. Rollups and notes are kept.

| Table | One row per | From |
| --- | --- | --- |
| `trains` | engine train: start, end, minutes, lanes landed, dropped, deferred | train start and done events |
| `train_stages` | finished train stage or land-run stage, with seconds and a running total | the train's stage hooks |
| `lane_results` | lane landed, handed back or deferred by a train, with its task tier and size points | train events, the task's `task.added` |
| `reds` | red train run: stage, failing tests, first test; `fail_category` stays empty until classified; a lane the train hands back gives its red's final category (`lane_own`, `main_red`, `flaky`, `program_bug` or an `infra_*` one) | train red events and spools, train drop events |
| `tests` | failing or flaky test named by a train | train red and flaky events |
| `sessions` | agent session: role, tool, model, minutes, measured tokens and cost, exact prompt sizes | session start and end events |
| `job_records` | session end: task, role, its own hand-off note (at most 280 characters); the train stamps the outcome | session end, train stamps |
| `queue_health` | minute of the supervisor: builders busy, slots, lanes queued, train running | supervisor hook |
| `resources` | minute of the supervisor: commit charge, free RAM, free disk | supervisor hook (machine-headroom) |
| `disk_janitor` | janitor pass that removed something | janitor events |
| `gate_usage` | gate in a gate run: pass, block, skip or error, with ms and who ran it | gate runner hook |
| `human_actions` | person's train command (hold, release, automatic start on or off, cancel) | train events |
| `annotations` | note added with `stats note` | the `note` command |
| `rollups` | day or week and metric | ingest |

A figure nothing measures stays empty (NULL) and reads `MISSING TELEMETRY`; nothing is estimated. Kill-switch:
`"stats": false` in `studio/game.json` turns every hook, ingest and command into a no-op.

### The daemon's stats tick (`harness/stats/tick.mjs`)

Each supervisor pass drains a bounded slice of the event log and the spools, so the logbook fills while the studio
runs: at most `maxMs` (1500) of work and `maxRows` (4000) rows a tick; the rest waits for the next tick (the cursors
keep the place, so nothing is counted twice). It never runs while a land run holds `.studio/locks/land.lock`. Rollups
and pruning run when the backlog is drained, at most every `rollupMin` (10) minutes. A line that does not parse is
counted and said on stderr; a failed tick is said and tried again next tick. A tick that wrote rows says
`stats_tick_rows` (`rows` per table, `ms`, `backlogLines`, `backend`). Settings: `"statsTick": { "maxMs", "maxRows",
"rollupMin" }` in `studio/game.json`; `"statsTick": false` turns only the tick off (`npm run stats -- ingest` still
works); `"stats": false` turns everything off.

## Stage auto-tuning (`harness/stage-tuning.mjs`)

Once an hour the supervisor's housekeeping reads `train_stages`. When a stage's latest duration (the median of its
last 3 runs) is more than 30% above its 7-day median, one board task "Speed up stage <name>" is filed with the
figures and a `[tuning:<stage>]` marker in its title. At most one per stage per 7 days, and none while one for the
stage is open (`.studio/stage-tuning.json` keeps when each was filed). Fewer than 5 runs in the 7 days: no task.
`"stats": { "tuning": false }` in `studio/game.json` turns it off.

## Commands

All commands read the local logbook only (no model calls, no network). `brief`, `why` and `handoff-pack` ingest new events first. With `"stats": false` in `studio/game.json` each command prints one line saying the logbook is off and exits 0.

`brief` prints the studio's numbers for the last N days (default 7) in at most 3,000 characters; a figure with no rows reads `MISSING TELEMETRY`. `--json` prints one JSON object with `data` and `brief`. Example: `npm run stats -- brief --days 14`.

`why <id>` tells the story of a train, a task or an agent in time order, at most 60 lines. Example: `npm run stats -- why train-0142`.

`note` adds an append-only note. The tag is one of `external_infra`, `owner_override`, `root_cause`, `workaround`, `false_positive` (and `auto_bless`, which the visual step writes); the text is at most 300 characters (longer is refused) and token-looking strings are removed. Example: `npm run stats -- note --on train:train-0142 --tag root_cause --by overseer "disk full on the test host"`.

`handoff-pack` writes `brief.txt`, `rollups.json`, `meta.json`, `reds.json` and `annotations.json` (the newest 200 each for reds and notes) into a folder, with no raw session text. Example: `npm run stats -- handoff-pack --out out/stats-pack`.

`ingest` reads new events and spool lines into the logbook. Example: `npm run stats -- ingest`.
