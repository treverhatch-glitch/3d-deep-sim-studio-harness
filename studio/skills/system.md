# Skill: system

**When.** A task titled `System: …`: build a whole game system (a tech tree, an economy, weather,
visitors), prove it, and hand it off.

**Steps.**
1. **Spec first.** Write `studio/bible/systems/<name>.md`: what it does for the player, its phase and
   layer (from the Bible), its rules, the numbers that go in TUNING, the invariants that must always
   hold, and what it must not do. Check `NOT-DOING.md`.
2. **Build it in the sim** with the builder loop: pure, seeded, values in `Tuning`, invariants in the sim's
   own `Invariants()`.
3. **Prove it.** Add tests that exercise it (`npm run engine:sim`), record the games again if the rules changed
   (`node harness/sim-gates.mjs golden engine/<game> --update`), and play the build.
4. **Hand it off.** End the spec with `## For the next agent`: where the code is, how to change a
   value safely, what to watch for, what's left.
5. **Verify**, commit with the task's tag, and ask for a review from a different model family
   (`node harness/task.mjs add "Review: System T-… <name>" --type review`).

**Done means.** A spec with a hand-off, tests that exercise it, recorded games that match, a green verify after the last change, and an approving review from another model family
(the review note carries `model-family:` and `implementer-family:` lines).

**Never.** Build a system the Bible crossed out (the game dev ruled it out). Ship it without an invariant (the
invariant is how a later change that breaks it gets caught). Review it yourself.
