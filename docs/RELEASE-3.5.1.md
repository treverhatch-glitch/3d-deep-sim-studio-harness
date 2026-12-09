# Release 3.5.1: sessions, models, the board, trains and the machine

A patch on 3.5.0. Part one is about sessions, models and the board. Part two is about trains and the machine. It has run
on the harness's own tests; the real runs are listed in docs/REAL-RUNS.md.

## Before you upgrade

1. Local edits to harness files that this release now covers must be dropped before the upgrade, or they will clash. It
   covers: the 1M window, capped sessions, effort and model per task, the RAM reserve by stage, kept shard greens, the red
   ranker, the merge step's message, the stop race.
2. An engine-track task with no lane is now held for builders until it has one. Give queued ones a lane
   (`npm run task -- lane <ID> <folder>`), or expect one ask to the Producer for each.
3. Engine porters now refresh at the builders' point. The hand-off point of a 1M model is 300,000 tokens;
   `studio/model-limits.json` can change it.
4. With no effort on a task, no effort flag is passed (the model's own default). It is no longer derived from the review
   mode.
5. The red ranker only logs unless `engines.<x>.redRank` is `on`.
6. `studio/mcp-roles.json` is optional. Without it every project server loads.

## Sessions, models and the board

- Current Claude models have a 1M window. A `studio/model-limits.json` entry fills in over the built-in row.
- A session at its turn ceiling ends with status `warn` and `meta.capped`. It is still a refresh.
- `task add --effort low|medium|high --model <id>` keeps both on the task; `task set <ID>` changes them.
- `studio/mcp-roles.json` gives a session only the servers its role needs.
- `task add` with no `--track` takes the track from the files it names.
- An agent's question to the Producer with no answer after 30 minutes is posted once to the Studio Status.

## Trains and the machine

- A train holds its land's RAM only while it runs an editor.
- Shard greens keyed by what they read survive a dropped check ahead.
- The red ranker (`shadow` by default) ranks lanes when the rules tie none to a red. On, a clear pick is tried first.
- The merge step runs once more and says what happened. A train that cannot form its batch keeps its queue and alerts.
- A failed test the output names is a red. A run record's pid counts only with its recorded start.
- A detached train can be watched in one log. Two messages (the copies of a pass, heavy stop) say more.

## Faults fixed (P-489 to P-492)

The 12-hour merge stall with a misleading message; a failing test read as a build fault; a reused pid counted as a live
run; the stop race.

## Limits, said plainly

- The ranker has run on a fake route answer, not yet on a real model.
- The 1M window and the hand-off point are from the model table, not measured on a real long session.
