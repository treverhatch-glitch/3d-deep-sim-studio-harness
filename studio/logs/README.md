# Studio logs

**2-minute read for the owner: the latest summary is first. Then open problems, then proposals waiting for you.**

## Latest summary — 2026-11-29 (3.1)
- **Done:** 3.0 is on main (28 November). The studio on record was still on 2.99 on 29 November, in a long push: one train ran over 12 hours on combined-compile reds and its drive filled with 5 GB work copies.
- **In progress:** 3.1 on a branch, merged when its online checks pass. Removed: what a month of the studio's event log shows was never used (13 modules). Added, from the overseer's thirteen requests: a lane compiled with the queue before it boards; the Play Mode smoke for view-only work; measured work copies and the removal of idle ones with the branch kept; a hang watch and `kill-hung`; lane checks by path; a landing's scores, asserts and metrics with history and alerts; outside work queued, checked and plugged in; one door for heavy jobs; land ahead on the second gate (off); a wake for the overseer. Also `npm run bench:train`, and online checks cut by recorded time. Notes: docs/RELEASE-3.1.0.md, studio/notes/HANDOFF-3.1-2026-11-29.md.
- **Untested:** nothing new has run on a real Unity or in a real session; the hang watch and land ahead have never met real editors; the bench is a model.
- **Open problems:** P-415, P-370, P-373, P-005, P-009.
- **Waiting for your OK:** whether deleting data may ever be delegated; whether a count ratchet may land with a fix task filed; the Unity sign-in for the online Unity jobs.

## The files
| File | What | Format |
| --- | --- | --- |
| WORK-LOG.md | every task: what, how long, which tool or engine step, proof | one row per task, newest last |
| PROBLEMS.md | what happened, why, the workaround, harness fix candidate?, open or fixed | one block per problem |
| CREW-LOG.md | the Discord workflow: claims, owners, hand-offs, stalls, mistakes | one row per event, from the channel |
| PROPOSALS.md | repeated problems turned into harness upgrades, for Hatch to approve | one block per proposal |

Rules: no keys, tokens, passwords or licence files in any log. Link proof (a screenshot path, a recording, a
test result line); don't paste long output. The harness changes only when Hatch approves a proposal.
