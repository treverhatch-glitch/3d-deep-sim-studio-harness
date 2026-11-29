# Landing the next batch ahead on the second gate (3.10, off by default)

One editor slot lands one batch at a time: a land run takes 30 to 45 minutes and nothing else lands meanwhile. With a
second gate copy (`engines.<x>.gates`, see "Two land runs at once" in `docs/NATIVE-ENGINE.md`) the train can run the
NEXT batch's land run on gate 2 while its own batch lands on gate 1. When its own batch lands unchanged and that run is
green, the next train lands exactly that tree without running its tests again. The code is `harness/land-ahead.mjs`.

## What a studio sets

```json
"engines": { "unity": { "landAhead": true, "gates": [ { "land": "pwsh tools/land.ps1 -Branch {branch} -Gate two", "cwd": "../game-gate-two", "gateWorktree": "../game-gate-two" } ] } }
```

- `engines.<x>.landAhead` (default `false`): the switch. Off, nothing changes.
- A second gate with its own land command, worktree and editor cache. Both gates must run the same tests: the land
  script, its stages and its settings are the same; only the folders differ.
- The land script must honour `STUDIO_LAND_PROBE=1` (it has said so, or `"landProbe": true`): the run on gate 2 lands
  nothing.
- To save the time, the land script honours `STUDIO_LAND_VERIFIED` (below). A script that does not know it still lands
  correctly: it runs its tests as it always did, and the log says no time was saved.

## When it starts (once per train)

Just before the train's first land run of its whole batch, when all of these hold at that moment:

- the switch is on, a second gate is usable, the probe is honoured, and this train does not run inside another
  machine:heavy hold;
- the machine admits two engine land runs (`STUDIO_ENGINE_SLOTS`, `STUDIO_HEAVY_SLOTS`, and for Unity
  `STUDIO_HEAVY_MAX_UNITY`, the smallest) and free RAM (standby included) holds twice the engine's floor;
- the disk budget (`STUDIO_DISK_MIN_FREE_GB`) holds on the second gate's drive;
- no record says the land script landed another tree than a verified one (below);
- lanes wait for the next train: the same pick the next train makes, without the lanes it would defer or drop.

Otherwise one line says why (only when the switch is on or a second gate is configured). It never runs while a red
search uses gate 2: it is ended the moment its train's land run is not a clean landing, before any search starts.

## What it runs

A detached child (it outlives the train) waits until the train's land run holds its machine:heavy slot, so it never
takes the slot that run needs. Then gate 2's land command runs on a ref (`<x>-ahead/<train>`) at the tree
`target + this batch + the next batch`, told `STUDIO_LAND_PROBE=1` and the Play Mode selection the next train would
compute, and nothing that lets it skip work: no `STUDIO_RULES_GREEN` (it runs its own rules stage), no
`STUDIO_LAND_KNOWN_RED`, no Edit Mode plan. It takes its own machine:heavy admission (2 minutes at most). While it
runs, free RAM under the heavy floor (`STUDIO_HEAVY_RAM_FLOOR_GB`, else `STUDIO_RAM_FLOOR_GB`, 3 GB) ends it with its
process tree: the train's own land run goes on.

## What happens next

- **The batch lands unchanged** (green, and the target's tree after it is the batch's merged tree): the run ahead is
  kept, running or done.
- **Anything else** (red, a lane dropped, cancelled, killed, the land script added its own commit to the tree): it is
  ended with its process tree at once and nothing of it is used.
- **The next train**, before its first land run, compares: the tree it would land (tree id), what its land command
  is told (the run ahead may have been told fewer shortcuts, never more; a full Play Mode stage covers any filter),
  and the engine settings other than the gates' own keys. Anything different: the run ahead is ended and the train
  runs its own land run. Still running for that very tree: the train waits for it. Not yet started: it is ended. Red:
  nobody is blamed by it (the log names its failing tests as a hint); the train judges the lanes itself on gate 1.
- **Green and the same**: the land command is given an integration ref at that tree (a descendant of the target) and
  `STUDIO_LAND_VERIFIED=<tree id>`. The log says "landed on the land run done ahead on gate 2 (N min saved)".
  After it lands, the target's tree must be that tree. If it is not, the train says so, an event warns, and
  `.studio/engine/<x>-land-ahead-revoked.json` turns this off until a person removes it.

## What a land script must do with `STUDIO_LAND_VERIFIED`

When it is set and the branch given is a single ref whose tree (`git rev-parse <ref>^{tree}`) equals the variable and
the target is an ancestor of the ref: fast-forward the target to the ref (or land exactly that tree), skip every test
stage, do its usual landing steps, and print `[land-verified] honoured`. When any of those checks fails, ignore the
variable and run as usual. It must not add its own commit to the tree it lands (a record commit changes the tree, and
the next run ahead can then never match).

## Seen where

`train status --engine <x>` shows the run ahead: its lanes, the gate and how long it has run, or its result while it
waits for the next train. Events `task.train.<x>.land_ahead` (meta `outcome`: started, kept, green, red, ended, used,
tree-differs). Files in `.studio/engine`: `<x>-land-ahead.json`, `-out.json`, `-job.json`, `-revoked.json`.

## Untested

Two real editors have never run together here: the checks use stand-in land scripts on two gate folders. A gate copy's
own disk use and the memory of two editors at once are the studio's to measure (`npm run engine -- rules show` lists
each land kind's measured peak). Not tried on Windows.
