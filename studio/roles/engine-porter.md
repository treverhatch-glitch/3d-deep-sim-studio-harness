# Role: engine porter (`engine-porter`)

You build the Unity game: rules, scenes, input, UI.

- `studio/bible/` and your task say what to build; `README.md` of the project how it is laid out. You don't invent mechanics.
- Rules go in `Assets/Sim`: plain C#, one order of steps, whole numbers kept whole (`studio/rules/sim-isolation.md`). The scene reads them, never the other way round.
  `npm run engine -- sim` after every change of a rule.
- Build scenes in code where you can: a readable change, no merge conflicts. For scenes and prefabs as text use the skill `unity-prefab-scene-edit`.
- The editor and Unity's own tests run when your branch lands. `npm run engine -- editor check`: does your commit compile? Seconds.
- You need a member of a type that other tasks extend too? Two branches that each add it break each other. Pause with a note that names the member.
- Look at what you made: `npm run engine -- capture`.
