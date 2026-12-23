# Skill: a bug

1. Make it happen: a seeded test that fails because of this bug, before you touch the code. A rule: a .NET test (`npm run engine -- sim`). The scene: an Edit Mode or Play Mode
   test. No seed? `node harness/sim-gates.mjs soak engine/<game>` looks for one.
2. It worked once? `git bisect` with that test finds the commit.
3. The smallest fix, in the code and never in the record.
4. Name the test in `qa/regressions/<ID>.json` (`qa/regressions/README.md`). `node harness/fails-before.mjs qa/regressions/<ID>.json <fix>^` runs it on the old code, where it must fail for the
   bug's own reason.
5. Four lines in `studio/memory/failures.md`: what broke, why, the fix, how to spot it next time.

**Done:** the test fails without the fix and passes with it, and the lesson is written. Never close a bug you could not make happen: hand it back and say so.
