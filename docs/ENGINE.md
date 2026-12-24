# The game in its engine

The harness makes games in two engines: Unity 6 (6000.3 or newer) and Three.js ([THREEJS.md](THREEJS.md)). A game is a project in a repository of its own,
`engine/<name>/`; `npm run new-game <name> -- --kit <kit>` makes one, and its kit names the engine. `npm run engine -- link <engine> <folder>` connects a project
you have already. The engine is chosen when a game starts. This page describes Unity where it does not say otherwise.

```
npm run engine -- sim        the rules, without an editor or a browser: seconds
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

## What each engine has

| | Unity | Three.js |
| --- | --- | --- |
| kits to start from | arena, collector, platformer | blank, neighbourhood |
| rules apart, recorded games, hidden seeds, weakened tests held | yes | yes |
| tests of the running game at every land | in the editor (needs a licence) | in a browser |
| a whole land, small game | 5 to 15 minutes | 1 to 3 minutes |
| ready-made modules to turn off | no | yes |
| pictures of the running game | yes | yes |
| a direction (`npm run console`, New) | numbers, colours, camera, title | numbers, title |
| takes side by side, live tuning, the asset refinery, packing for a shop | yes | not yet: the commands say so |

## Another engine

Four layers: Kernel, Engine, Work, Studio. A layer imports only what is under it, and `scripts/check-layers.mjs` fails the build otherwise. Nothing outside
`harness/engines/<name>/` imports from inside it. The rest asks through four doors, whose parts `harness/engines/contract.mjs` lists. Asked with no name, a door
gives the engine of the studio's own game.

- `project.mjs`: reads a project's files; which of them judge the game, and how its tests are read; starts nothing
- `editor.mjs`: plays the rules, tests, builds, checks
- `player.mjs`: starts a built game, takes pictures
- `pipelines.mjs`: the engine's side of the project checks

To add one, in this order (Three.js took about 1,900 lines, of which the checks are most):

1. `harness/engines/<name>/` with these four files, and a line for it in each door. `adapterProblems()` says what is missing.
2. A row in `harness/engine-table.mjs` and its name in `harness/engine-tracks.mjs` and `harness/game-config-check.mjs`.
3. A template with a kit in `engine/_<name>/`, and its recipe `scripts/new-<name>-game.mjs`, named in `scripts/make-game.mjs`.
4. A suite like `qa/verify-threejs.mjs` that plants every fault a lane could bring. An engine is not in before its judges are as strict as the others'.

A finished game does not switch engines by a setting. Its rules can move: write them again in the other language and play the recorded games against them.
The view is made new.
