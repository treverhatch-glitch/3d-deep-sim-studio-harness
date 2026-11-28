# Handoff: round 3.0, trains that leave full (`studio/notes/HANDOFF-3.0-2026-11-29.md`)

Written by the harness maintainer session (Fable 5.2) on 2026-11-29. Release notes: docs/RELEASE-3.0.0.md. Only the
two newest handoffs and release notes are kept; older ones are in git history.

## Where it stands

- 2.99 is on `main` (`14d0d51`) and ran in the studio on record from 26 to 28 November.
- 3.0 is on `claude/300`; the maintainer merges it on green online checks, with a merge commit. `backup/pre-3.0.0`.

## The lesson of 2.99, before anything else

2.99 passed every check and made the studio slower (51 landed tasks a day to 37, then 24). Its checks proved each
part did what its brief said; nothing proved the train as a whole got faster, and one part (the check ahead that
"lends") waited an hour for a result it could not use, four times of four. Two rules came out of it:
1. **Read the studio's numbers two days after a release before planning the next one**: trains, lanes per train,
   minutes green and red, from `.studio/events*.jsonl` (`task.train.<x>.start` and `.done`), and the train log's
   "batch N of M queued" and "rules check: ... (N shard(s), K kept) (1 run(s), S s)" lines.
2. **A part that makes a train wait must prove the wait pays** in its own check: what is waited for, and that it is used.

## How the round was built

The overseer's ten requests came with the owner's "3.0 as planned". Five small agents read the code and the studio's
records first; the plan was written from what they found, not from the brief. That changed the picture: the largest
cost (two shards on every train) was not in the brief as a cause, one request's cause was wrong (a lane under
`studio/`), one request already existed (the owner's proxy grant; deletes stay the owner's), and two of the
maintainer's own 3.0 points already existed (rollback, a trial mode) or were not what they seemed (the two trains share
one function name: no consolidation).
Thirteen parts in two waves, each in its own checkout with its own unit: shard keys and the check ahead (`300a`,
design); engine task lanes and splits (`300b`, design); the janitor (`300c`); expiring records (`300d`); the heartbeat
(`300f`); pictures after a landing (`300g`); checks that depend on machine speed, and the import check (`300h`);
the real-engine and fresh-studio scripts; one batch and late boarding (`300j`, design); stacked lanes (`300k`,
design); the upgrade trial and the owner page (`300m`); the RAM floor and train status (`300n`); never-starting
sessions (`300p`). Then a pass over the merged code.

## What the next session should know

1. **The fresh-studio check earns its place.** On its first run it found a train that had died in every studio
   without a supervisor since 2.79. Run `npm run check:fresh-studio` after any change to how a train starts.
2. **A new default is read as three studios would meet it:** no engine; an engine and no train; the studio on record.
   This round's defaults that change behaviour without a setting are listed at the end of the release notes.
3. **`rules.shards.ignore` is off by default on purpose.** It is the largest saving and the one way this release could
   hand a studio a green it should not have. `rules show` tells a studio with `focus.ignore` what to add.
4. **Late boarding and stacked lanes are new machinery in the train's start.** Their checks use stand-in land scripts.
   The first week's train log is the test: look for "boarded", "did not board", "built on", and for any lane that was
   handed back by a boarding round (it must never be).
5. **The maintainer's machine is small.** Under 20 GB of free disk some units failed on the harness's own disk floor
   until they were given their own; stale `harness-selftest-*` folders in the temp folder had filled the disk. Clear
   them before a round.
6. **Merging parts:** after every merge run `git grep -nE "^(<<<<<<< |>>>>>>> )"` before committing; a part that
   another part's code depends on merges the release branch into its own branch first (the late-boarding part did).
7. **Before a push:** units `235` and `2731c` with the static checks; `unused-exports` prints `DEAD 0`; the new units
   together; then the older units that name a changed module, in batches of six.

## Open decisions for the owner

- Whether deleting data may ever be delegated. Today only the owner deletes, even with a proxy grant and in beta
  mode. Routine clean-up no longer needs it (landed engine lanes and small saved leftovers go by the existing roads).
- The Unity sign-in for the online Unity jobs (`UNITY_LICENSE`, `UNITY_EMAIL`, `UNITY_PASSWORD`): they fail at login
  on every run, so no online check starts a real Unity editor.
- Whether a count ratchet may land with a fix task filed (today: handed back).
