# Regressions

Each real bug leaves a file here, `qa/regressions/<bug-id>.json`, that names the seeded test of the game that catches it:

```json
{
  "id": "BUG-0002",
  "kind": "test",
  "test": { "file": "game/<game>/src/fees.test.ts", "name": "landing fee rounds per seat" },
  "seed": 1337,
  "description": "what broke",
  "fixed": true
}
```

- The command is the studio's, never the regression file's: `"regressionTest"` in `studio/game.json`, else in the
  game's `studio.gates.json` (both protected, so only the owner changes it):
  `"regressionTest": { "command": "node node_modules/vitest/vitest.mjs run {file} -t {name} --reporter=junit --outputFile={junit}", "cwd": "game/<game>" }`.
  `{file}` (relative to `cwd`), `{name}`, `{seed}` and `{junit}` are filled in; the seed is also in `STUDIO_TEST_SEED`,
  which the test reads. Each word is passed as is, with no shell (on Windows a non-`node` command goes through one);
  start the command with `node` where you can.
- `{junit}` is required: the runner writes a JUnit XML result there (vitest `--reporter=junit --outputFile={junit}`,
  `node --test --test-reporter=junit --test-reporter-destination={junit}`, pytest `--junitxml={junit}`). That is how
  the harness tells "the test ran and failed" from "it never ran".
- `node harness/fails-before.mjs <file> <fix>^` proves it: the test must pass on the current checkout, and fail on the
  commit before the fix (today's test file, run against the old code, with this checkout's `node_modules`). No JUnit
  result, the named test missing from it (the file didn't load there: it imports something only the fix adds, a
  dependency is missing), a skipped test or a timeout is an error, never a pass.
- After that the test runs with the game's own tests, on every verify and every land.

A new file here needs no approval; editing or deleting one does (`studio/protected.json` `addOnly`).
