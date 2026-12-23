# Changing the harness

1. A change makes something simpler, safer or cheaper to run, and says which. Counts that only go down: lines (`docs/harness-size-baseline.json`), settings
   (`scripts/settings.json`), always-loaded text (`studio/brief-ceilings.json`), imports that go up a layer (`harness/layers.json`).
2. An import goes down: Kernel, Engine, Work, Studio (`node scripts/check-layers.mjs`). Only `harness/engines/unity/` knows Unity. A game's own logic stays in the game's repository.
3. A new check is shown to fail: `qa/verify-*.mjs` plants the fault it is for. A test with a stand-in says so in its first lines, and docs/PROVEN.md says what has met the real thing.
4. `npm run verify -- --deep` runs everything. Files in `studio/protected.json` change in a commit of their own whose subject starts with `PROTECTED:`.
5. No keys, no names of people or places of your computer, no text copied from elsewhere.
