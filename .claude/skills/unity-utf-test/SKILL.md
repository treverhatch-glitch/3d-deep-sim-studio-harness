---
name: unity-utf-test
description: Use to write, run or fix Unity Test Framework (NUnit) tests in Edit Mode or Play Mode.
---
### When
- You change sim or gameplay C#, or a Unity test is red.

### Steps
1. Rule tests go in `Assets/Tests/EditMode/` (pure sim, seeded RNG, fixed ticks); tests that need frames or input go
   in `Assets/Tests/PlayMode/`. Each folder keeps its test `.asmdef`.
2. Sim tests run without an editor: `npm run engine:sim -- engine/<game>`.
3. In the editor: `node harness/engines/unity/unity.mjs gate engine/<game> --platform EditMode` (or `PlayMode`).
4. Shared rules must still match the web game: `npm run parity`.
5. Read the failing test's name and message, fix the code, run again. A fixed bug gets a test.

### Done means
- The run counts at least one test and none fails. Exit 3 ("NOT RUN", "BUSY") is not a pass.

### Never
- `[Ignore]` a test, remove an assert, raise a tolerance or timeout, or wait a fixed time where a condition exists.
