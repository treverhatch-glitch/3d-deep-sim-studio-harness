# Skill: playtest (and fun check)

**When.** Running the game to find out what happens: the rules on fixed seeds, the build as a player, or a fun pass.

**Steps.**
1. The rules: `node harness/sim-gates.mjs playtest engine/<game>` (then `soak`). A failure names its seed and tick.
2. The build: skill `playthrough` (`npm run playthrough`). A finding is a bug for someone else
   (`node harness/task.mjs add "<what broke>" --type bug`).
3. For a fun pass, write what you saw in `studio/fun/latest.md`: for each problem, which persona in `studio/personas/` it hurts.

**Done means.** A playthrough of the current build since the task started. For a fun task: a fun report newer than the last game change.

**Never.** Fix code during a playtest (the build you report on must be the build you played). Report a failure
without its seed and tick (nobody can replay it).

**Keeping a report.** `qa/reports/` isn't committed. To keep a report or screenshot in git (a bug's
evidence, a sign-off), copy it to `qa/reports/kept/` and commit it with the task.
