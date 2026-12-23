# Live tuning

Move a running game's numbers with sliders, and keep the ones that feel right as a branch to review. Camera, light,
movement and the rules' own numbers (prices, income, speeds) move while you look at the game. No agent and no tokens.

```
npm run tune -- open                              start the game (studio/playthrough.json says how)
npm run tune -- list                              its knobs, their values and ranges
npm run tune -- set camera.fov=42 light.kelvin=4800
npm run tune -- keep --by Hatch                   a branch tune/<time> with what changed, and its diff
npm run tune -- close
```

The Director Console (`npm run console`) shows the same knobs as sliders with a Keep button.

## What keep does

- It writes the changed values to `Assets/Game/Resources/StudioTuning.json`, sorted, one line each. A value that is back at
  its default leaves the file. It is one commit on a new branch of the game's repository, made in a worktree of its own: the
  checkout the editor has open is not touched.
- When a rule's number changed (`sim.*`), it plays the known games again with .NET and records their new ends in
  `golden.json` in the same commit. It also says when the start-to-win player can no longer win with the new numbers.
- The branch lands like any other: `node harness/land.mjs unity tune/<time>`, with every gate.

Playtesters cannot send `tune`: a playtest judges the game as it is.

## Adding a knob

A number of the rules: a field of `Tuning` in `Assets/Sim/Rules.cs` with `[Knob(min, max, step)]`, and `AtStart = true` when it
only counts in a new game. A test fails for a field with no knob. It is called `sim.<Field>`.

Anything else: add a line to `BuildKnobs()` in `Assets/Game/GameDriver.Tuning.cs` with a way to read it and to set it. A game
with a driver of its own implements `IStudioTunables` (`StudioKnob.cs`) and registers itself with the bridge.

A name in the file that no knob has is an error in the log, and for `sim.*` a failed gate: a renamed field does not silently
lose its value.
