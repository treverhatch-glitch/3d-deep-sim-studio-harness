# Changelog (`CHANGELOG.md`)

All notable upgrades to the **3D Deep Simulation & AI Game Studio Harness** are documented in this file.

---

## [5.3.0] — 2026-12-25
"A second engine." Games in Three.js, judged as strictly as the ones in Unity. Unity stays as it was. [docs/THREEJS.md](docs/THREEJS.md).
- **`npm run new-game my-game -- --kit blank`** (or `neighbourhood`, from the studio's own The Blue Building) makes a Three.js game: rules in plain TypeScript,
  the picture apart from them, recorded games, tests, a land that opens the built game in a real browser and plays it to the end.
- **The cartridge** has what most games need, ready and tested: saves that survive damage, settings, picture levels, languages, touch, gamepad, sound,
  Rapier, Recast, three-mesh-bvh, a world that loads in chunks. `npm run engine -- modules physics off --why "…" --by producer` leaves one out, of the build too.
- **The programs that judge a Three.js game are the harness's**, so no branch can change them; rules run in a process that can read nothing but themselves.
- **One AI chat with this repository can use all of it** without a crew: "One chat, one game" in docs/THREEJS.md, and the skill `threejs-game`.
- **No hidden Unity**: a door asked with no engine gives the one of the studio's game; the land, the judges, the rules gates and new games ask the engine.
  docs/ENGINE.md says what each engine has, what Three.js does not have yet, and how to add a third.
- `STUDIO_TRIM` is one setting now (a number of lines, or off); `STUDIO_TRIM_LINES` is gone. `STUDIO_BROWSER` is new and found by itself.
- **To do after an upgrade**: nothing for a Unity game. For Three.js: Node 22.18 or newer, and Chrome, Edge or Chromium.

## [5.2.0] — 2026-12-24
"Nobody answers." The overseer that 5.0 took out is back, small, and starts no session while nothing is stuck. [docs/RUNNING.md](docs/RUNNING.md).
- **After 5 minutes without an answer an overseer decides** (`STUDIO_OVERSEER_WAIT_MIN`): questions, parked tasks, agents' ideas, held branches, a branch that is
  red by itself, a loop that halted. You are told at once what waits and until when; `npm run studio -- mine <ID> --by <name>` keeps one for you.
- **What it may not decide is refused by the commands**: money, keys, publishing, deleting, signatures, the files that judge the work, tests that ask for less.
- `npm run task -- answer <ID> "…" --by <name>` closes a question, and the brief of what waited for it shows the answer.
- **"Waits for the owner" is meant now**: before this a Producer session could release a lane held for a weakened test.
- `npm run status` also shows open questions, a halted loop, a red branch and held game lanes. A mend handed in after a branch went red starts its train at once.
- **To do after an upgrade**: nothing. To keep every decision to yourself: `STUDIO_OVERSEER_WAIT_MIN=off` in `.env`. `STUDIO_HEAVY_WAIT_MIN` still works and is no longer listed.

## [5.1.1] — 2026-12-24
"What a real session found." A benchmark, one real task from the board to the landing, and five reviewers. [docs/RESEARCH.md](docs/RESEARCH.md).
- **The checks play the agent's own copy.** `npm run engine -- sim` tested the main checkout for an agent whose work was in another folder: a false green.
  It now takes the folder it is typed in, the folder it is given, or the agent's own task, and names it.
- **A task started by hand** gets its folder and branch and can be finished. `task done` first runs the rules tests, the recorded games and the `.meta`
  check, seconds here for what cost a whole train before; a red shows what was expected and what came.
- **Judges cannot be hollowed out.** A lane that changed the program that plays the games, left a test out of its project, took `[Test]` off or returned early
  landed. Each now waits for the owner, who can release it.
- **A train that stopped between landing and saying so** no longer blocks the game's track.
- **The sentence step says what it could not use**, and when the kind of game is a guess.
- Two tasks cannot wait for each other; a task keeps its edit limits however long it waits.
- **The rules for agents agree now** on recorded games: a meant change is recorded again and needs no signature. That was the cause of every miss in the benchmark.
- **To do after an upgrade**: nothing. A lane that changes `tools/Sim*` needs `npm run task -- train release <ID> --by <name>`.

## [5.1.0] — 2026-12-24
"From a sentence to a game." Row 1 to 5 of the plan's third wave. [docs/CONSOLE.md](docs/CONSOLE.md), [engine/_unity/README.md](engine/_unity/README.md),
[docs/TAKES.md](docs/TAKES.md).
- **Three genre kits**: a side-scrolling platformer, a top-down arena and a third-person collector, each a whole small game with its own rules, levels,
  look, sound, menus and a policy that wins it. `npm run new-game <name> -- --kit <id>`. The old economy demo is only a test's game now.
- **New, in the console**: one sentence and a few chips become `studio/direction.json`, and that a playable game. Four stages (Concept, Look, Sound,
  Playable) wait for your yes, and paid work waits for its stage. Long work is a job with progress and Stop.
- **Seconds, not minutes**: a changed rule, number or level is a new ten-second clip without the editor. Takes play side by side in step, beside
  the game as it is today.
- **The land can keep its editor open** (`"landWarm": true` under the engine in `studio/game.json`, off by default): a green from the open editor
  counts, a red is judged by a cold one, a cold land comes at least once a day, and when the two disagree every land is cold for a day.
- **What it costs, before you press**: the concept picture and every set of takes, with a limit, and what a kept take has cost.
- **A benchmark**: twenty Unity tasks with hidden milestones, and arms that change one part of the harness (`node scripts/bench.mjs`,
  [docs/RESEARCH.md](docs/RESEARCH.md)).
- **Found on the way**: key presses never reached a built player whose window had no focus, and the old check counted clicks only; a land
  crashed on Windows when a folder had a short name; the 2D scene for pictures had a light that pointed at nothing; "Keep" held the console while it worked.
- **To do after an upgrade**: a game made before 5.1 keeps its rules and view. `studio/bible/controls.json` starts empty and is filled by `new-game`.

## [5.0.0] — 2026-12-23
"The diet." One engine with a door for the next one, one loop, one train, and a third of the code. It drops features: read "Gone" before
you upgrade a studio that uses them. [docs/ENGINE.md](docs/ENGINE.md), [docs/WORK.md](docs/WORK.md), [docs/RUNNING.md](docs/RUNNING.md).
- **Unity is the only engine**, behind a contract of four small parts (`harness/engines/contract.mjs`). A made-up second engine proves the
  door is real, and CI refuses an import that goes around it (`node scripts/check-layers.mjs`: kernel, engine, work, studio). Rules are C#.
- **One loop** (`npm run studio -- start`) tidies, lands, starts and plans: no tokens of its own. Three sessions in a row that die at once
  stop it; a task that six sessions or its budget could not close is parked for the Producer; the day's dollars stop everything.
- **One train** for the studio's files and one for the game, the same code. It lands what passes alone when a batch is red, keeps a red
  that is the target's own from being blamed on a task, and judges a branch with the base's copy of the checks.
- **24 commands and 55 settings** (from 154 and 682). The old command names work for this release and say the new one.
  Every setting is in one file, `scripts/settings.json`; one that is read and not listed fails the `docs` gate.
- **Fewer tokens a session.** The rules, the role card and the brief are a third as long; the part of a prompt that never changes comes
  first, so it is read from the model's cache; a failed check shows its failing lines and says where the rest is. [docs/RESEARCH.md](docs/RESEARCH.md)
  has the papers behind this.
- **Tests.** The old self-test (434 files, 87,000 lines) tested the parts that are gone, and is gone with them. `qa/` holds a suite for each
  part that stays, a planted fault for every gate, a studio made from nothing that works by itself until its games are landed, and ten
  recorded tasks that behave as they did in 4.1.
- **Found on the way:** the local train judged a branch with the branch's own checks; a playtest's control run waited for the
  playtest it belonged to; a task over its budget was refused without telling anybody; an asset task's hand-off to the engine was never filed.
- **Gone:** Godot, Unreal, the browser game and its port, Python; Agy, Aider, NIM and the API pools and router; sessions through Vertex; the
  overseer, delegation and autonomy levels; two-phase landing and the batch planner; task tags, checklists and splits; the ask queue;
  the daily AI playtest; version pins of tools; performance budgets in the config; the bench; key maps; the vault pages.

## [4.1.0] — 2026-12-23
"Hardened." The rest of the 23 December audit: what could lose a player's game, a studio's money or a check's meaning.
- **A built player is played in CI.** On every pull request that touches the template: a new game is made, built for Linux and played for
  a minute with real clicks and keys. A blank, pink or frozen picture, a dead button, a lost save or an exception is red.
- **Saves.** A built game saves by itself (every minute, on pause, on quit) and goes on where it was. A save is sealed with a checksum,
  written through to the disk, and an older one is brought up to date from its raw text before today's classes read it. The state hash
  covers every field of the state; recorded games were made again, with the same endings.
- **Checks nobody can study for.** A new game gets six seeds of its own outside every checkout, and the land plays them
  ([docs/HOLDOUT.md](docs/HOLDOUT.md)). The recorded games and the tests the target has are read-only to a builder.
- **Judged by the base.** `task done`, the merge train and the land run the protected-files check from the base branch's copy: a lane that
  edits the check is not judged by its edit. What judges a land, and `.claude/`, are protected files now.
- **Takes** keep every choice until the winner has landed, end the paid sessions a killed runner left, and stop at `--max-usd`.
- **One lock that two cannot hold** for the lands and the trains; "the rules are green" counts for one tree only.
- **Meshy and ElevenLabs** on models that are not about to retire; a bought mesh that was cut off is fetched, not bought again.
- **Textures and models**: names decide by whole words, `.glb` files get import presets, missing scripts in scenes are found.
- **Said out loud**: a command started through a linked folder runs (it did nothing and exited 0), a typo under `engines.unity.rules` is
  an error, a rules gate with no game to judge says NOT RUN, and a Unity job without its licence is red on this repository.

## [4.0.0] — 2026-12-23
"Unity first, and a floor to stand on." [docs/PROVEN.md](docs/PROVEN.md)
says what ran in a real editor.
- **Unity is the first engine.** `npm run new-game <name> -- --engine unity` makes a game with its rules in plain C#, its tests, its
  recorded games and a land script that proves the merged commit before it moves the branch. The template opens in three Unity
  versions in CI, with no compile warning. Godot keeps working and gets no new work; Unreal can no longer be started.
- **The Director Console.** `npm run console`: what waits for you with Approve, Request change and Reject, takes side by side, before
  and after pictures, sliders, sessions at work, and cost by model and task. This machine only, and never an agent's session.
- **Takes.** `npm run takes`: one wish, two to five sessions with different directions, the same seed and shots, one pick.
- **Live tuning.** `npm run tune`: the running game's rules, camera, light and movement as sliders. Keep makes a branch with a short
  diff and the recorded games made again.
- **From a sentence to a prefab.** `npm run asset -- generate | prefab`: free block-outs, or Meshy, ElevenLabs and Vertex when you set
  them up; a person approves; Unity builds the prefab with collider, levels of detail, material and a stamp of its source and licence.
- **Style DNA, Steam preflight, AI disclosure.** One file for the look, given to every generator and checked; the store package comes
  with a checklist and the text for the content survey.
- **Seven pipelines** take the place of separate gates, and every stage has a planted fault that proves it can refuse
  ([docs/PIPELINES.md](docs/PIPELINES.md)).
- **Fewer tokens.** A crew session loads only its role's tools: the fixed part of each request is about half as long.
- **A land cannot be emptied.** Deleting `golden.json`, ignoring tests, a missing `.meta`, an unwinnable seed, a cut-off results file,
  a config nobody can read and a land that moved nothing are all refused now, and a weakened test holds its lane by default.
  `task done --no-reuse` runs every check again.
- **21 settings retired**, none added. 18 files are gone, old release notes and the audio shim among them.

Older releases: `git log -- CHANGELOG.md`.
