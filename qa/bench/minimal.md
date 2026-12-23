# This game

- Rules: `engine/<game>/Assets/Sim` is plain C#: no UnityEngine, no clock, only the seeded random (`Roll`). What a player sees is `Assets/Game`.
- Try it: `dotnet test engine/<game>/tools/SimTests`. A number a person may tune is a field of `Tuning` with `[Knob]`.
- A new field of the state needs a step in `Assets/Sim/SaveSteps.cs`, so that old saves load.
- Never change a test or a check to make it pass.
