---
scope: ["engine/**/Assets/Sim/**"]
enforcedBy: harness/engines/unity/unity.mjs purity
---

# Rule: the game's rules stand alone (`studio/rules/sim-isolation.md`)

`Assets/Sim` is an assembly with `noEngineReferences`. The editor, .NET and the build run that one copy, so a check in .NET says what the
game does. The purity check and the stop hook read every changed file.

- **Nothing of Unity**: no `UnityEngine`, no scene, no `MonoBehaviour`. The scene reads the state and sends actions back.
- **Whole ticks only**: advance by one tick at a time, never by `Time.deltaTime`. The scene blends between two ticks.
- **Seeded dice in the state**: no `UnityEngine.Random`, `System.Random` or `Guid.NewGuid()`, no `DateTime.Now`. The same seed and
  actions give the same SHA-256 of the state on every machine.
- **Plain state**: numbers, strings, lists and small classes that save and load without loss. Refer to things by id.
- **Exact maths**: `Math.Sin`, `Pow`, `Log` and the like differ between runtimes. Keep them out of the rules or go through the game's own
  table; `Sqrt`, `Floor`, `Abs`, `Min`, `Max` and plain arithmetic are exact.
