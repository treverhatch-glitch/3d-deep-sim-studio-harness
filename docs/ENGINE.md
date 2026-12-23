# The game in its engine

The harness ships one engine: Unity 6 (6000.3 or newer). A game is a Unity project in a repository of its own, `engine/<name>/`; `npm run new-game <name>`
makes one. `npm run engine -- link unity <folder>` connects a project you have already.

```
npm run engine -- sim        the rules, played by .NET: seconds, no editor
npm run engine -- editor check   does this branch compile? seconds, in an editor that stays open (--capture <scene>: and a picture)
npm run engine -- gate       the project's checks and every test, in the editor
npm run engine -- build      a Windows player (--target windows|linux|web)
npm run engine -- capture    pictures of the running game
```

## Rules and drawing are apart

`Assets/Sim` is plain C#: a state, a fixed tick, a seed, a table of tuning numbers. The editor, the player and .NET compile the same files, so a rule is tried in
seconds and a recorded game (`golden.json`) replays to the same hash everywhere. `Assets/Game` draws it.

## Landing

`harness/land.mjs` lands a task's branch, in a worktree it keeps warm. Every stage looks at the merged commit:

| Stage | What it checks |
| --- | --- |
| static | the project's text: packages, assembly rules, metas, scenes, C# syntax, that no judge was taken away |
| sim | the .NET tests, the recorded games, the play-to-win and long runs |
| holdout | the owner's hidden cases (docs/HOLDOUT.md) |
| validators | the scripts compile in the editor and the project's validators answer |
| edit, play | Unity's own tests |
| build | a player, when `engines.unity.landBuild` is `windows` or `web` |

The settings are in `studio/game.json`: `engines.unity.folder`, `engines.unity.target` (the branch), `engines.unity.land`, `engines.unity.landBuild`,
`engines.unity.timeoutMin`, `engines.unity.batchMax` (branches in one run), `engines.unity.ownerPaths` (files only the owner changes). `npm run preflight` names a setting nothing reads.

A test that fails now and then can be left out for at most 7 days: `npm run engine -- quarantine add --test <name> --why "…" --by <name>`. It comes back by itself.
Red with no fault in the work (no licence, a crashed editor) is told apart from red tests and never handed to an agent.

`editor check` has a checkout and an editor of its own; the first start imports the project, each check after that takes seconds. `npm run engine -- editor start
--instance land` keeps the land's folder open too, and the land's validators ask that editor. `STUDIO_UNITY` names the editor,
`STUDIO_UNITY_ACCELERATOR` an import cache for several computers. docs/UNITY.md has the details of the checks.

## Another engine

Four layers: Kernel, Engine, Work, Studio. A layer imports only what is under it, and `scripts/check-layers.mjs` fails the build otherwise. Nothing outside
`harness/engines/unity/` imports from inside it. The rest asks through four doors, whose parts `harness/engines/contract.mjs` lists:

- `project.mjs`: reads a project's files; starts nothing
- `editor.mjs`: tests, builds, checks, the open editor
- `player.mjs`: starts a built game, takes pictures
- `pipelines.mjs`: the engine's side of the project checks

To add one: a folder `harness/engines/<name>/` with these four files, a line for it in each door, a template project. `adapterProblems()` says what is missing.
