# Heavy jobs: one door

Every heavy job (a 3D tool, a long render, a bake, a test shard) goes through one door:

```
npm run heavy -- run --kind <kind> [--label "<text>"] [--wait-min N] -- <command>
```

The door waits until the job fits, then runs the command. It is the same admission the harness's own jobs use
(`harness/heavy.mjs`, `harness/heavy-budget.mjs`): a slot, memory, GPU memory and CPU. Nothing else is a second scheduler.
Use it instead of a "free RAM at least N GB" loop in each agent.

## A job that outlives the shell that started it

An agent application may end its background shells when the machine is low on memory, and a job run from such a shell
dies with it. Start a long job detached instead:

```
npm run heavy -- start --kind <kind> --label "<text>" [--wait-min N] -- <command>
```

It goes through the same door and waits as `run`, but in a process of its own (on Linux and macOS its own session, on
Windows no console tie), and the command returns at once with an id (`hj-…`; `--json` prints `{ id, pid, log }`). The
job's output goes to `.studio/heavy/logs/<id>.log`; its record (kind, label, command, pid, exit code) is
`.studio/heavy/jobs/<id>.json` (the detached `run` finds it through `STUDIO_HEAVY_JOB`, set by `start`, never by hand).
A job still waiting at the door when its starter ended gets its turn all the same.

- `npm run heavy -- wait <id> [--timeout-min N]` blocks until the job ends and exits with its exit code. After
  `--timeout-min` it exits 124 and the job goes on. A job ended from outside, with no exit code written, exits 1.
- `npm run heavy -- stop <id> --by <name>` ends the job's whole tree, running or still waiting (same rule as `stop`:
  not a worker session).
- `npm run heavy -- jobs` lists started jobs with their id and log path: running, waiting (and for what), starting,
  ended (with the exit code, for a day) or lost (its process gone without an exit code).

Records and logs of jobs that ended more than 7 days ago are removed when the next job starts. Event: `heavy.started`.

3.30: `--name <name>` makes a job unique, for outside agents (a detached command-line model session) that must not run
twice: a second `start` with the name of a live job exits 1 and names the running one (id, pid, since). Live means the
pid with its start identity, never the log's text. `jobs` and `npm run studio:status` show each running named job (name,
kind, minutes). An ended job whose log is stream-json shows the last `"total_cost_usd"` in its last 64 KB.

When memory holds the builders under 2 for over 30 minutes with tasks waiting, `studio:status` says which holder has it
(a named job, the land run, the rules parts, the engine train's reserve), how many GB, and when it should end if the
budget knows the kind's usual length. One `supervisor.builders_held` event per episode.

## Say what a kind needs

In `studio/game.json`, under `machine`:

```json
{ "machine": { "kinds": {
  "tool3d":  { "ramGb": 6, "gpuGb": 2, "cpuThreads": 4, "max": 2, "diskGb": 5, "whileLand": "wait" },
  "render":  { "max": 1, "diskGb": 20 }
} } }
```

Every key is optional. `max` is how many jobs of that kind run at once. `whileLand` is below. `diskGb` is free disk the job needs on top of the
disk floor (`STUDIO_DISK_MIN_FREE_GB`). The job also waits while memory is under its need or under the floor.

Examples:

```
npm run heavy -- run --kind tool3d --label "export hero model" -- <your export command> hero
npm run heavy -- run --kind render --label "night render" --wait-min 120 -- <your render command> scene-3
```

A kind that is not a harness kind and not in `machine.kinds` still runs, as a plain heavy job, and is told the list of
kinds: add it to `machine.kinds` to give it a need, or pass `--ram-gb <N>` for one run.

## What a waiting job says

Once a minute at most it prints one line: what is short (memory, GPU, disk, the `max` of its kind) and who holds it.
After `--wait-min` minutes (default 60, or `STUDIO_HEAVY_WAIT_MIN`) it gives up with exit code 3 and the reason, and the
command is not started. Your script can then do other work and ask again later.

## The engine's train goes first

While an engine's train runs, or lanes wait for it, a studio job that would leave less free memory than that engine's
land run needs waits ("the unity train goes first"). The need is the land run's recorded one (`engines.<x>`, see
`docs/ENGINE-TRACKS.md`). A land run that is already running has its memory, so it does not hold the job back.

## A land run going on counts what it still grows by

A land run that is running (its samples, `.studio/engine/<x>-samples/`, Play Mode included) holds only part of its
memory at first. For a kind with `whileLand: "wait"`, the door counts what the run may still take, its measured peak
(the kind's sampled runs, else the engine's floor) less what it holds now, against free RAM. A job that would leave less
than the heavy floor (`STUDIO_HEAVY_RAM_FLOOR_GB`, else `STUDIO_RAM_FLOOR_GB`) waits and is not started and starved;
`heavy jobs` says what for: "the unity land run, about 20 min" (the minutes from that run kind's recorded length).
`whileLand: "run"` starts it beside the run on the usual checks. Unset: `wait` when the kind's `ramGb` is over a quarter
of the machine's memory, else `run`. A waiting job holds back later waiters as any waiter does (first come, first served).

## How a need is measured

Each run through the door is sampled (every `machine.sampleSec`, default 10 s; `machine.sample: false` turns it off).
Its peak memory, with its whole process tree, is kept per kind in `.studio/heavy-peaks.json` (the last 10 runs).

- A kind with no `ramGb`, or whose highest recorded peak is above `ramGb`, uses the peak. Status lines say "measured".
- A kind with neither runs its first time alone of its kind, and is measured.
- On Windows a run whose door process is ended from outside records no peak (a signal ends it at once there); a run
  that ends by itself, or on Linux and macOS a run ended by a signal, does.

## What runs and what waits

```
npm run heavy -- jobs [--json]
```

Lists every job at the door: kind, label, pid, since, its need (set or measured), its memory now, and for a waiting job
what it waits for. `npm run heavy` (status) adds one line with the counts.

## The harness's own kinds

`verify`, `unity`, `browser-playtest`, `gpu-playtest`, `blender-preview`, `asset-roundtrip`, `heavy`, `unity-bake`,
`unity-visual`, `build-clip`, `art-bake`. Their claims are in `studio/machine-budget.json` ("jobs"). A `machine.kinds`
entry with one of these names is ignored: they work as before.

## What it does not do

- It does not start or stop tools by itself; it runs the command you give it, and `npm run heavy -- stop` ends one.
- It does not limit the CPU of a running job; `cpuThreads` only decides when a job may start.
- GPU memory is read only where the machine scan can read it (`npm run machine`). With no GPU in the scan, `gpuGb` is ignored.
- Without a machine scan the memory check uses the free memory the system reports; the budget areas need a scan.
