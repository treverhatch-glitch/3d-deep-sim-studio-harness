# Handoff: round 3.2, reds that are no lane's fault and one helper per job (`studio/notes/HANDOFF-3.2-2026-12-01.md`)

Written by the harness maintainer session (Fable 5.2) on 2026-12-01. Release notes: docs/RELEASE-3.2.0.md. Only the
two newest handoffs and release notes are kept; older ones are in git history.

## Where it stands

- 3.1.0 is on `main` (`322cee5`, merged 29 November 11:10 UTC). The studio on record installed it that night and
  ran it for a day: four engine trains, one landed.
- 3.2 is on `claude/320` (pull request 104, a draft until the online checks are green). It is merged on the owner's
  yes, with a merge commit. `backup/pre-3.2.0` is main before it.

## How the round was built

The owner asked for three things at once: condense overlapping code, the overseer's fifteen requests, and whatever
the maintainer saw fit. One base commit added the canonical helpers; then about fifteen agents, each with its own
checkout and brief, five or six at a time on a two-core machine:

- **Condensing** went by file range (a to g, h to q, r to t, u to z with scripts), with the files the feature agents
  were changing kept out until the features were merged, then a pass over those and a last pass for twins whose
  users sat in someone else's range. A small script (same body in several files; same name, different bodies) gave
  each agent its list and its before and after.
- **The requests** were grouped by the code they touch: one design agent for the four that change blame (target
  check, timeout retry, quarantine, the check ahead), and one agent each for the shard key, the supervisor, hang per
  shard, train hold, the task faults, outside work with heavy jobs, the judge, and the bench.
- **Three unused features** were removed by a design agent, one commit each.

## What the next session should know

1. **Ask the studio's disk before believing a cause.** The overseer wrote that a settings edit reset every shard. The
   first agent proved a setting cannot move the key; the second guess (lane copies) did not reproduce either; one
   read-only look at the studio showed a save file under `rules.inputs` with a modified time inside a land run.
2. **A new step in the train changes every count.** The target check adds one by-name run; six older checks counted
   runs or rounds. Five only needed the count; the sixth had caught a real fault (a target that moves during the
   check must stop the train). Read each red before touching its number.
3. **Helper condensing saves a line per copy.** Some 190 files moved to shared helpers for a few hundred lines. The
   lines are in features (three removed: 567) and in the two trains, which share a shape and little code. Merging
   them is the next real shortening and wants a round of its own, with the bench as its yardstick.
4. **Keep-both conflict resolution breaks registration blocks.** Two units registered at the same place share their
   closing lines; a resolver that keeps both sides must add the two closing lines back. `node --check
   qa/selftest.mjs` after every merge.
5. **The usage limit can stop every agent at once.** Their work is kept; a message to each resumes it. Ask agents to
   commit per step so a stop costs little.
6. **`check-names` is the net under mechanical edits.** A dropped import in a 3,000-line file is a ReferenceError
   that waits for a rare branch; run it after every merge.
7. **A module that runs as a standalone copy cannot import helpers** (`upgrade-guard`, the three load-alone files):
   a unit proves it; leave their local copies.

## Open, in order of weight

- Nothing in 3.2 has run on a real Unity project or in a real session. The studio's first day decides the next round.
- The land script of the studio on record must read `STUDIO_QUARANTINE` before `targetRed: "past"` or a quarantined
  test in the land run can work; the rules check needs `rules.quarantineFilter`.
- The built-in judge has only met a stand-in tool.
- P-415 (a Windows shard that hung once) is still open.
- The bench's busy day has not been re-run since its stand-ins learned by-name runs: old busy-day numbers do not
  compare with new ones.
