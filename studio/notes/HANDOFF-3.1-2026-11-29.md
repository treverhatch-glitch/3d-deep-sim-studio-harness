# Handoff: round 3.1, a lighter harness and a yardstick (`studio/notes/HANDOFF-3.1-2026-11-29.md`)

Written by the harness maintainer session (Fable 5.2) on 2026-11-29. Release notes: docs/RELEASE-3.1.0.md. Only the
two newest handoffs and release notes are kept; older ones are in git history.

## Where it stands

- 3.0.0 is on `main` (`19f1b74`, merged 28 November 21:10 UTC). The studio on record had not installed it yet when
  this round started; its overseer measures it for two days.
- 3.1 is on `claude/310`; the maintainer merges it on green online checks, with a merge commit. `backup/pre-3.1.0`.

## How the round was built

The owner said: cut what is not used, and spend the spare capacity on what the harness needs. Evidence first: the
studio's event log (a month, 117,851 events) gave the event types that fired; a script listed every module with its
importers, tests, commands, docs and events (128 modules had no fired event and at most two importers); five small
read-only agents wrote one page each on about seventy of them. Then one agent per feature family removed it whole,
with a rule to stop where something that stays depends on it. Four stops out of twelve features were right.
In parallel a design agent built the train bench, and a second one judged what the bench found.

## What the next session should know

1. **Zero events does not mean unused.** Most modules with no fired event are gates that only speak on failure,
   helpers, or commands that emit nothing. Ask how a feature is started and what a studio's own files point at
   (`studio/gates.json` is copied into every studio: a script it names cannot be removed).
2. **A survey by a small model is a list of leads, not facts.** Two of five surveys could not be written to a file,
   and each cut agent re-checked every lead in the code; that is where the four stops came from.
3. **Run the bench before believing a train change.** `npm run bench:train -- --against <older checkout>`; the
   default profile takes about 75 real minutes per checkout (below 2800 ms per simulated minute a fixed 3-minute
   limit in the train bends land parts). `--help` prints usage; an unknown option is refused.
4. **Make the bench's profile match the studio you care about.** Its first findings were real for a default studio
   and artefacts for the studio on record, because one setting (`focus.fullEveryHours`) differed.
5. **The online checks:** shards are cut by `qa/selftest-timing-*.json`. 54 units are keyed by their line in
   `qa/selftest.mjs`; after a round that moves lines, refresh the files from a run's artifacts
   (`scripts/merge-selftest-timing.mjs`, `docs/RELEASE.md`). The account runs 20 jobs at once: more shards than that
   wait for a runner.
6. **Before a push:** the static checks, `unused-exports` prints `DEAD 0`, units `235` and `2731c`, the units naming
   each changed module in batches of six, `npm run check:fresh-studio`, `node scripts/check-engine-train.mjs --stand-in`.

## Open decisions for the owner

- An overseer the harness starts and restarts: what may such a session sign? (Today a launched session never signs
  as the owner.)
- Whether deleting data may ever be delegated.
- The Unity sign-in for the online Unity jobs.
- Whether a count ratchet may land with a fix task filed.

## Candidates for the next round

Read the studio's two-day numbers on 3.0 first. Then: the wait for a lent shard on the joined-command road; the
60 to 70 minute shard for lanes that touch rules code; a second land run if memory allows; `PART_RECHECK_MIN` as a
setting; the four features left in this round, if their owners (the release step, the tester, the gate file, the
Bible) are changed first.
