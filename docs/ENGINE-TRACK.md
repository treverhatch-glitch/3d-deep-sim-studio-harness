# The engine track (`docs/ENGINE-TRACK.md`)

A port of a proven web game to Godot, Unity or Unreal, run as its own team beside the web game. The two
versions are linked only by a parity test.

## When

Only after Phase 1 is proven: the Phase 1 exit checklist is ticked and a person played a build and said
it's fun (or Phase 2 is already open). A port doubles the agents, and every open bug doubles with it.
Jed's run: keep it in web until playtests show it plays the way the dev imagined.

## How it starts

1. The Producer proposes it: `npm run engine -- propose godot --by <producer> --why "…"`. It refuses while
   Phase 1 isn't proven.
2. The game dev gets a "Needs you" question with the expected usage and the trade-offs, and answers yes in
   `npm run ask -- answer <id> yes --by <name>`.
3. A yes runs `npm run engine -- start godot`:
   - `engine/<game>/` is created (for Godot, from `engine/_godot/`, a worked port of the template game);
   - `engine/<game>/engine.json` records the engine, the gate, the parity and capture commands and the game's ID;
   - the Engine Bay department opens;
   - the first `engine-porter` tasks are queued, tagged `engine:<name>`, with `engine/<game>/` as their lane;
   - `studio/engine/PARITY.md` lists the mechanics and where each one is ported.

`npm run engine` shows the options and the track if there is one.

## The engines

| Engine | Usage (vs Godot) | Why | Watch |
| --- | --- | --- | --- |
| Unity (what this harness is built for) | about 1.5 to 2 times | C#, batch-mode tests; 2.46.0: the sim is a pure C# assembly tested and compared with the web game by .NET, no editor needed (docs/UNITY-TRACK.md). | YAML scenes with GUIDs agents break easily (the template builds its scene in code); the editor gate needs an install and a licence; licence terms. |
| Godot 4 (frozen) | the baseline | Text scenes and GDScript agents can read and diff; a free headless command line for tests, smoke runs and parity. SendIt went from nothing to a playable game in about 3 hours. | Fewer high-end effects than Unreal. |
| Unreal 5 (not supported) | about 3 to 5 times | The best visuals. | Binary Blueprints and assets agents can't read or diff, slow C++ builds, huge installs. SendIt's attempt was slow for about 7 hours. |

**Frozen** means that what works keeps working and gets no new features. **Not supported** means there is no template and no
check of it here. The numbers are estimates from one experiment, not measurements. Point the harness at the program with
`STUDIO_GODOT`, `STUDIO_UNITY` or `STUDIO_UNREAL` in `.env`; otherwise `godot`, `unity` or
`UnrealEditor-Cmd` must be on the PATH. `STUDIO_GODOT_PIN=fail` makes a Godot version that is not the pinned one a red
engine gate; `STUDIO_UNITY_PIN` (such as `6000.3`) does the same for a project whose own version file has left it.

## The three commands

- `npm run engine:gate`: the engine's own headless run (for Godot, `tools/gate.gd`: the tests in
  `tests/`, then a 300-frame smoke run of the main scene). It fails on a non-zero exit or any script
  error, and keeps the log in `qa/reports/engine_*.log`. With no track it passes with a note, unless
  `studio/game.json` says the game is an engine's: then it fails, because nothing would be checked.
- `npm run parity [-- --seeds 1,2,3,4,5]`: the web cartridge's start-to-win and the engine's parity
  command play the same seeds; the outcome and tick (and any other field in `engine.json`'s
  `parity.compare`, such as `resources.credits`) must agree. The engine prints one JSON line per seed.
- `npm run engine -- capture [--frames 120]`: frames of the real engine build in `engine/<game>/captures/`.
  Godot's movie writer needs a display; on a Linux server it runs under `xvfb-run`.

Both `engine` and `parity` are optional gates in `studio/gates.json`: they report, and a game with a
track can make them required.

A Unity port in its own repo can also land through its own landing script: the Unity gate
(`node harness/unity-gate.mjs`, run by `task done` for tasks on the Unity track) runs the command the studio
configured, under the `machine:heavy` lock, and reads its exit code. See docs/UNITY-TRACK.md, "Landing Unity work". Since 2.63.0 a Unity merge train lands several
queued Unity branches on one land run (`task done <ID> --train`, `npm run task -- train --unity`); see "The Unity
merge train" there.

## Work-copy engine caches

`studio/game.json` `worktreeCache` keeps engine import caches cheap across work copies (`harness/worktree-cache.mjs`). Off with
`"worktreeCache": false` or `"enabled": false`; the default lists are empty, so nothing happens until a studio fills them.

- `sharedPaths`: folders (relative to a work copy) linked from the main checkout into a new copy before a second pipelining copy
  is warmed, so it does not reimport. A directory junction on Windows, a symlink elsewhere; `{ "path": ..., "mode": "copy" }`
  copies instead. A non-empty folder already in the copy, a missing source or a path leaving the checkout is skipped, with a reason.
- `pruneGlobs`: cache folders inside a work copy that the janitor may remove under disk pressure (after failed builds, before
  stale lane copies). `activeLockFile`: a file inside the copy holding the owner's PID (plain number or `{ "pid": n }`); a
  copy with no such file or a dead PID is orphaned. A link to a shared cache is never removed.

```json
"worktreeCache": { "sharedPaths": ["Library/ShaderCache"], "pruneGlobs": ["Library/Bee", "Library/Artifacts"], "activeLockFile": "Temp/UnityLockfile" }
```

## Light work copies

Since 3.7.0 an engine task's work copy (`.lanes/engine/<task>`, a worktree of the engine's own repo) is light by
default. It is made when a session starts on the task (or at `npm run task -- start` for a task started by hand),
never when the task is queued, and the janitor's automatic run removes it once the engine train has landed the task.
A copy with a commit that is not on the target, or with uncommitted work, is kept.

- **What is left out:** files over 256 KB that are not text (pictures, models, sound, video), read from the tree
  itself, and every Git LFS file. Code, scenes, prefabs, every `.meta` file and every small file stay, so the
  project's folders are whole. The folders the task's lane names on the board are there in full, heavy files too:
  an art task gets its art.
- **What a commit does:** git marks the left-out files as not checked out. `git status` shows nothing for them, and
  `git add -A` or `git commit -a` keeps them exactly as they are in the commit. `git add` of a left-out path is
  refused by git.
- **How to get a file:** `npm run engine -- lane <ID> --add <file or folder>` brings that file or folder in, and
  nothing else. `npm run engine -- lane <ID> --full` makes the copy full. The brief says what was left out and
  names the command.
- **The size:** each copy is measured once after it is made (from git's own record of the files) and stored.
  `npm run engine -- lanes` and `npm run lanes` show each copy as `light`, `full` or `sparse` with its size, and one
  total line. The `engine.lane` event carries `meta.mb` and `meta.light`.
- **Settings** (`studio/game.json`, `engines.<x>.sparse`, all optional): `light: false` gives full copies again;
  `heavyOverKb` (256) is the size limit; `keep: [globs]` are always in; `leaveOut: [globs]` are always out (a docs
  folder, for example). `sparse.paths` stay in. A role listed in `sparse.roles` keeps its include list as before.
- **Not changed:** the merge train, the land script's gate worktree and the rules checkout build from the full tree.
  The engine repo's shared git config is not touched: the patterns live in the copy's own git folder.

## What stays shared, and what doesn't

Shared: the Game Bible, the phase exits, the sim's numbers (`TUNING`), the game ID. Separate: the code,
the department and its agents, the gate, and the recordings (hashes differ by engine; parity compares
results, not hashes). A mechanic is proven in web first, then ported.

## Following how it is made

- `studio/engine/LOG.md`: every gate, parity and capture run (when, who, which commit, the result), and the track's start.
- Tasks, notes, events and builds carry the `engine:<name>` tag, so a run can be filtered to the port.
- `studio/engine/PARITY.md`: which mechanics are ported.

## Sizing the rules check to the machine

A rules check split into parts (`rules.focus.split`, `rules.shards`) runs several parts at once. With no
`rules.focus.splitMax` in `studio/game.json` (or `"auto"`), the number at once comes from the machine:
the smaller of (threads - 2) and (free RAM - the floor) / the RAM of one part, never under 1. A part's RAM
is its own measured peak (each rules run is sampled), else `rules.focus.splitGb`, else 4 GB. The floor
is `STUDIO_RAM_FLOOR_GB` (3 GB). Each start still waits while free RAM is short. A set number wins.
With `STUDIO_MACHINE_SCAN=off` the machine is not read, so the parts run one at a time.

Parts start longest first, by each part's usual time (the median of its recorded runs). A part with no
record starts first; ties go by name. The long parts start at time 0.

A part that holds the check up is named: over a third of the check's wall time, or over twice the median
part. The check's log line, one `engine.rules.long_pole` event, and `npm run engine -- rules --plan` say
which part, its time, and a proposed split into N parts of about equal cost. The split is built from the
per-class test times (`engines.<x>.rules.times`, the result file the test command writes, for example a
`.trx` from `dotnet test --logger trx`). Without them, the line says that per-class times are needed and
how to record them. The harness only proposes: `studio/game.json` is the owner's, and it is never
written.

## Cancelling a train when the process list fails

`npm run task -- train cancel --engine <x> --by <name>` does not depend on one way of listing processes.
Each step runs when the step before fails or leaves something, and each says its result in one line:

1. The process list and the train's process tree (two tries).
2. The harness's own pid records. These are the train's process, each command the train started (the
   wrapper and its shell, written to `.studio/train/<x>-pids-<train>.jsonl`), and the gate shells of its
   heavy slot. A pid is ended only when its start time, read now, matches the record, so a reused pid is
   never killed. If the management service fails, the start is read through `Get-Process`. On Windows
   this step runs `taskkill /T /F`.
3. On Windows, `Stop-Process -Force` on what is still running, then a plain terminate.
4. On Linux and macOS, the recorded process groups. On Windows Node cannot put a process in a job object
   of its own, so the pid records do this job.
5. Only when the train's own process was confirmed: the programs named in `engines.<x>.children` (Unity's
   default is `testhost`) that started after the train began. They are listed without the management
   service. The start-time limit always holds. On Windows a program whose parent is alive and is not the
   train's is left alone.

Afterwards, anything still running is listed by pid and name with the one command that stops it. The
cancel exits non-zero only when something is still running.
