# Bug & Seed-Replay Report Template (`studio/templates/bug.md`)

> Filled when a rules check (`node harness/sim-gates.mjs`) or a playthrough fails.

```markdown
### [P0|P1|P2] <BUG-ID> — <One-line failure summary>
- **Where**: rules (`playtest`, `soak`, `golden`) | built player (playthrough id)
- **Deterministic Replay Payload**:
  ```json
  {
    "seed": 42069,
    "tick": 120,
    "description": "<exact condition or action sequence that triggered the failure>",
    "actions": []
  }
  ```
- **Repeat it**: `dotnet run --project engine/<game>/tools/SimCli -- play --seeds 42069`
- **State Hash**: `<SHA-256 of the state>`
- **Expected**: `<expected invariant, state property, or layout behavior>`
- **Actual**: `<actual state value, NaN drift, or what is on screen>`
- **Evidence**: the check's own lines, or `.studio/playthroughs/<id>/`
- **Assigned Role**: `builder` | `designer-calibrator`
- **Post-Fix Memory Requirement**: Once fixed and verified, append a 4-point note (`What broke`, `Root cause`, `The fix that worked`, `How to avoid it next time`) to `studio/memory/failures.md`.
```
