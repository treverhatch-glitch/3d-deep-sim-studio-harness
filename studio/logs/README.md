# Studio logs

**2-minute read for the owner: the latest summary is first. Then open problems, then proposals waiting for you.**

## Latest summary — 2026-11-29 (3.0)
- **Done:** 2.99 is on main and ran two days in the one studio on record. It did not make the train faster: landed tasks per day went from 51 to 37 and 24, a green train from 67 to 74 minutes with 2.5 lanes, a train with a red lane from 124 to 206 minutes. The causes were read from the train log: two large shards re-run on every train, batches of one class fixed at the start, and 2.99's own check ahead waited for and then not used.
- **In progress:** 3.0 on a branch, merged when its online checks pass: a shard runs again only when a file it reads changed; one train carries everything queued and boards late; a queued lane frees its folders and new work stacks on it; the RAM floor read at every attempt; engine tasks get engine folders; the janitor knows landed engine work; records expire; a never-starting task is tried on another tool; a heartbeat for the overseer; pictures after a landing; the first train after an upgrade as a trial; one page for the owner; the engine train on a real Godot and a studio from nothing in the online checks. Notes: docs/RELEASE-3.0.0.md, studio/notes/HANDOFF-3.0-2026-11-29.md.
- **Untested:** nothing of 3.0 has run on Windows, a real Unity or a real session before the online checks; the largest saving needs the studio to set `rules.shards.ignore`; late boarding and stacked lanes have never met a real queue.
- **Open problems:** P-370, P-373, P-005, P-009.
- **Waiting for your OK:** whether deleting data may ever be delegated (it is the owner's alone today); whether a count ratchet may land with a fix task filed; the Unity sign-in secrets for the online Unity jobs.

## The files
| File | What | Format |
| --- | --- | --- |
| WORK-LOG.md | every task: what, how long, which tool or engine step, proof | one row per task, newest last |
| PROBLEMS.md | what happened, why, the workaround, harness fix candidate?, open or fixed | one block per problem |
| CREW-LOG.md | the Discord workflow: claims, owners, hand-offs, stalls, mistakes | one row per event, from the channel |
| PROPOSALS.md | repeated problems turned into harness upgrades, for Hatch to approve | one block per proposal |

Rules: no keys, tokens, passwords or licence files in any log. Link proof (a screenshot path, a recording, a
test result line); don't paste long output. The harness changes only when Hatch approves a proposal.
