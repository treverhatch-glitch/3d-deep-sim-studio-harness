# Starting a new game (and running several at once)

One studio is one game. A second game gets its own studio, a sibling folder made by one command:

```bash
npm run new-studio -- --name "Tin Moon"                       # a fresh studio next to this one
npm run new-studio -- --name "Tin Moon" --setup this          # ...with this studio's roles, departments, budget and pace
npm run new-studio -- --name "Tin Moon" --setup ../my-setup   # ...with a setup you or your agent made
npm run new-studio -- --save-setup ../my-setup                # save this studio's setup to reuse later
```

What the command does:
1. Clones the harness into `../tin-moon`, or the folder you give with `--dir`.
2. Copies this studio's `.env`, so the keys stay on this machine.
3. Picks the first `npm run play` port no sibling studio uses (4611, 4612, …).
4. Installs, starts a fresh board with the name, and freezes the harness.
5. Writes `START-HERE.md`.

The new studio's first commit holds a new game's goldens, so it needs a reason (the hooks refuse it without one):
`npm run new-game <name>`, then `git add -A` and `git commit -m "<message>" -m "Golden-Reason: the first goldens of a new game"`.
`npm run check:fresh-studio` runs this whole path (new studio, setup, new game, one task, one landing) as a check.

Several studios run at once, each with its own agents and supervisor.
`npm run studio:start -- --install` registers each folder separately.

## Setups

A setup is a folder with the reusable parts of a studio, laid out like the studio:

| In the setup | What it gives the new game |
| --- | --- |
| `studio/roles/`, `studio/skills/`, `studio/presets/`, `studio/rules/` | your own roles, skills, presets and rules |
| `studio/divisions.json`, `studio/budget.json`, `studio/mode.json` | which departments are open, plan limits (`producerMayHireUpTo`), the pace |
| `cartridges/<id>/`, `web/<id>/` | a game template to start from |
| `intake-answers.json` | fills the intake (shape: `npm run intake -- --questions`); a person still reads and signs the Bible |
| `settings.env` | `STUDIO_*`, `HUB_*`, `AGENT_*` and `PLAYTEST_*` settings, such as which tool and model agents use |

What a setup never carries:
- **Keys, tokens or passwords.** Lines that look like one are dropped and named.
- **Ports.** Each studio picks its own.
- **Harness code.** Anything under harness/, qa/ or scripts/ is skipped.
- **A game's progress.** The board, events and the Bible stay with their game.

Applying a setup to a studio that already exists: `node scripts/studio-setup.mjs apply <folder>`.

## Throw it all away and restart

When a game isn't working out, Ops has **Throw it all away and restart**. It asks twice, and only the
second confirmation does anything:

1. The whole working tree, committed or not, is saved as a git tag `archive/<game>-<time>`.
2. The game's code (cartridges/, game/ and web/ folders), recorded runs, assets, board, Bible and
   saved builds are removed. The harness, your roles, skills, departments, budget and pace stay.
3. The studio starts again at the intake: `npm run intake`.

On the command line: `npm run studio:restart` shows what would go; `npm run studio:restart -- --by <name> --yes --yes` does it.
Undo: `git checkout <tag> -- .` (the tag name is in the event log and the command's output).
