# Skill: bug

**When.** A task titled `Bug…` or `Fix…`, including `Fix BUG-…` tasks.
2.65.0: if your fix turns out to change only tests, docs or config (a flaky test, a timeout setting), done-check judges
the task a "change" from its diff and asks no regression (`type: change (evidence: …)`); any game-logic file keeps it.

**Steps.**
1. **Triage.** Read the report and say how bad it is: P0 (crash, lost save, broken determinism),
   P1 (a rule broken, a phase blocked), P2 (wrong but playable). Which phase and persona does it hurt?
2. **Reproduce.** Write a seeded test of the game that fails for this bug before you touch the code (`Assets/Sim` rules: a .NET test,
   `npm run engine:sim`; the scene: an Edit Mode or Play Mode test). No seed: find one first with
   `node harness/sim-gates.mjs soak engine/<game>`, or hand it back.
3. **Find where it started** when it used to work: `git bisect` with that test. The first bad commit's `Studio-Task` trailer names
   the task that caused it; file that as `--caused-by`.
4. **Smallest fix.** Use the builder loop (`builder.md`): edit, narrow check, stop after 3 tries. Fix the code, never the record.
5. **Pin it.** Name the test in `qa/regressions/<bug-id>.json` (format in `qa/regressions/README.md`). The command that runs it is the
   studio's own (`"regressionTest"` in `studio/game.json`; ask the owner to add it if it's missing).
6. **Commit the fix** with `STUDIO_LOCK_OWNER` set, so the hook tags it with this task. The done-check runs the test on the commit
   before the fix, where it must fail, and now, where it must pass (`node qa/fails-before.mjs qa/regressions/<bug-id>.json <fix>^` to
   see it yourself). A test that can't load on the old code, or times out, proves nothing and is an error.
7. **Lesson.** Four bullets in `studio/memory/failures.md` (what broke, why, the fix, how to spot it
   next time), plus `- **Role**: <role>` if one role should learn it. `node scripts/distill-bug.mjs`
   starts it.
8. **Verify and hand off.** Run the full `npm run verify`. In the done note, say what the next agent
   should watch for.

**Bugs of the picture** (the rules are right, the screen is wrong) also need before and after pictures: `npm run visual`.

**Done means.** A seeded test that fails on the code before the fix and passes with it, the fix committed with the task's tag, a lesson
whose heading names the task or bug, and a full verify after your last change.

**Not really a bug?** The title decides the type ("Fix: …" is a bug). Don't retitle a task to get past the check:
hand it back and ask the owner. Only the owner reclassifies it, in their own terminal:
`npm run task -- type <ID> change --by <owner> --why "<reason>"` (refused for agents and in agent sessions). It is
recorded in `studio/task-types.json` and committed, or signed once the studio has an owner key; the done and verify
output show it.

**Never.** Close a bug with no seed that reproduces it: without one nobody can tell it is
fixed. Retitle a task, or run `task type`, to change its type yourself (the type decides which checks apply; the
Producer or the owner sets it). Delete or re-pin a regression to make the gate pass (the regression is the proof the
bug stays fixed). Commit the fix with `--no-verify` (it loses the tag the check needs).
