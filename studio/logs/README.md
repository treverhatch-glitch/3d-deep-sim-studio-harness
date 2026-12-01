# Studio logs

**2-minute read for the owner: the latest summary is first. Then open problems, then proposals waiting for you.**

## Latest summary — 2026-12-01 (3.2)
- **Done:** 3.1 is on main (29 November) and the studio on record ran it for a day: four engine trains, one landed. Three were lost to reds that were no lane's fault: a test red on the target, a test that only timed out, and a full rules re-run after a dropped lane.
- **In progress:** 3.2 on a branch (pull request 104), merged on the owner's yes when its online checks pass. The overseer's fifteen requests: the target is checked before lanes are blamed, a timeout-only red is retried, a quarantine list, shards that re-run only for what they read, a handover that never leaves zero supervisors, train hold, a stale-dependency alarm, staged outside work, heavy jobs that outlive their shell, a judge for the landing pictures. The code is condensed to one helper per job and three unused features are removed.
- **Untested:** nothing new has run on a real Unity or in a real session; the judge has only met a stand-in tool; the bench is a model.
- **Open problems:** P-415, P-370, P-373, P-005, P-009.
- **Waiting for your OK:** the merge of 3.2; `targetRed` stop or past for the studio; whether deleting data may ever be delegated; the Unity sign-in for the online Unity jobs.

## The files
| File | What | Format |
| --- | --- | --- |
| WORK-LOG.md | every task: what, how long, which tool or engine step, proof | one row per task, newest last |
| PROBLEMS.md | what happened, why, the workaround, harness fix candidate?, open or fixed | one block per problem |
| CREW-LOG.md | the Discord workflow: claims, owners, hand-offs, stalls, mistakes | one row per event, from the channel |
| PROPOSALS.md | repeated problems turned into harness upgrades, for Hatch to approve | one block per proposal |

Rules: no keys, tokens, passwords or licence files in any log. Link proof (a screenshot path, a recording, a
test result line); don't paste long output. The harness changes only when Hatch approves a proposal.
