# Handoff: round 3.1, a lighter harness and a yardstick (`studio/notes/HANDOFF-3.1-2026-11-29.md`)

Written by the harness maintainer session (Fable 5.2) on 2026-11-29. Release notes: docs/RELEASE-3.1.0.md. Only the
two newest handoffs and release notes are kept; older ones are in git history.

## Where it stands

- 3.0.0 is on `main` (`19f1b74`, merged 28 November 21:10 UTC). The studio on record had not installed it yet when
  this round started; its overseer measures it for two days.
- 3.1 is on `claude/310`; the maintainer merges it on green online checks, with a merge commit. `backup/pre-3.1.0`.

## How the round was built

In two halves on one day. First the owner said: cut what is not used. Evidence first: the studio's event log (a
month, 117,851 events) gave the event types that fired; a script listed every module with its importers, tests,
commands, docs and events; five small read-only agents wrote one page each on about seventy of them; then one agent
per feature family removed it whole, with a rule to stop where something that stays depends on it (four stops out of
twelve were right). A design agent built the train bench and a second judged what it found.
Then the overseer sent thirteen requests from the first day of a long push, and the owner asked for all of them.
Ten parts, each with its own checkout and unit: the queue compile (`310h`, design), the Play Mode smoke (`310i`), the
disk (`310g`, `310j`), the hang watch (`310k`, design), lane checks (`310m`), landing results (`310n`), outside work
(`310p`, design), the heavy-job door (`310o`), land ahead (`310l`, design), the wake and hooks (`310q`). Parts that
touch the train put their logic in a new module and made one small call from `unity-train.mjs`; that kept ten
merges to four hand-resolved conflicts.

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

- Whether deleting data may ever be delegated.
- The Unity sign-in for the online Unity jobs.
- Whether a count ratchet may land with a fix task filed.
- Whether a quick compile's green may skip the train's own compile-first step (today it does not).

## Candidates for the next round

Read the studio's numbers on 3.1 first: trains, lanes per train, hand-ins refused by the queue compile, hangs ended,
copies removed, and whether anyone used outside work, lane checks, landing results or the job door. A feature of
this round that nobody uses in a month is a cut candidate by this round's own rule. Then: the wait for a lent shard
on the joined-command road; `PART_RECHECK_MIN` as a setting; land ahead on a real pair of editors; the hang watch for
the land run once quiet-on-purpose phases can be told apart; the owner page listing hangs.
