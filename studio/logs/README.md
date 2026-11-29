# Studio logs

**2-minute read for the owner: the latest summary is first. Then open problems, then proposals waiting for you.**

## Latest summary — 2026-11-29 (3.1)
- **Done:** 3.0 is on main (28 November). The studio on record measures it for two days.
- **In progress:** 3.1 on a branch, merged when its online checks pass: what a month of the studio's event log shows was never used is removed (the asset-finding pipeline, task contracts, phone alerts, the results-folder report, four small commands, four doc pages, 18 command aliases: 13 modules, about 3% of the code); `npm run bench:train` measures the train as a whole and compares two releases; one fix the bench found (a focus rules check now reuses shard greens); the online checks' shards are cut by recorded time. Notes: docs/RELEASE-3.1.0.md, studio/notes/HANDOFF-3.1-2026-11-29.md.
- **Untested:** the bench is a model (stand-in tests, scaled time); the focus-check fix has run on no real engine; the removals rest on one studio's month.
- **Open problems:** P-415, P-370, P-373, P-005, P-009.
- **Waiting for your OK:** what an overseer the harness itself starts may sign; whether deleting data may ever be delegated; whether a count ratchet may land with a fix task filed; the Unity sign-in for the online Unity jobs.

## The files
| File | What | Format |
| --- | --- | --- |
| WORK-LOG.md | every task: what, how long, which tool or engine step, proof | one row per task, newest last |
| PROBLEMS.md | what happened, why, the workaround, harness fix candidate?, open or fixed | one block per problem |
| CREW-LOG.md | the Discord workflow: claims, owners, hand-offs, stalls, mistakes | one row per event, from the channel |
| PROPOSALS.md | repeated problems turned into harness upgrades, for Hatch to approve | one block per proposal |

Rules: no keys, tokens, passwords or licence files in any log. Link proof (a screenshot path, a recording, a
test result line); don't paste long output. The harness changes only when Hatch approves a proposal.
