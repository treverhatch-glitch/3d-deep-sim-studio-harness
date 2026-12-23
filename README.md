# 3D Deep-Sim Studio Harness

A file-based workflow harness for building deep simulation games with any mix of AI agents and people. It is not a game
engine: you bring the game, and the harness keeps many agents from breaking it. The game's rules live in a pure sim
cartridge (no renderer, DOM, randomness or clock) that is replayed from a seed and checked against pinned SHA-256
hashes. Tasks, locks, gates and a merge train decide what lands; only the owner can change the checks that judge the work.

**Who it is for.** A game owner who runs a crew of AI agents (Claude, Codex, Cursor, Gemini, Grok, Aider) and wants the
crew's work checked, repeatable and safe to leave running. No game ships here except the example cartridge
`cartridges/example-sim`; each game lives in its own repo or private copy.

## Quick start

```bash
npm run setup                          # .env, git hooks, .studio/ state
npm run verify                         # the required gates (add -- --deep for the self-test and every feature suite)
npm run new-game my-game -- --engine unity     # a Unity 6 game with its rules in C#, its tests and its land script
npm run new-game my-game               # or a game in the browser, with real goldens, passing on day one
npm run console -- --by <your name>    # the Director Console: decisions, takes, sliders and cost on one page
npm run playtest -- --cartridge my-game
npm run studio:status                  # is the studio running, and what needs you
npm run page                           # the owner's page: what landed, what waits for you, what is wrong (60 lines)
npm run release                        # the one command before a merge
```

To bring a game that already exists under the studio: `npm run onboard -- --path ../my-game --name "My Game" --adopt`
(docs/ONBOARDING-A-GAME.md). `npm run help` lists the everyday commands; `npm run help -- --all` lists every one.

Keys go in `.env` only (gitignored). `node scripts/secret-scan.mjs` checks exactly what git would publish.

On Windows, PowerShell may refuse `npm run ...` ("running scripts is disabled on this system"; it blocks `npm.ps1`). Use
`npm.cmd run setup` (and `npm.cmd` for every other command), run `.\setup.cmd`, or use cmd.exe. Git Bash is not needed.

## The studio floor

| You want to | Use |
| --- | --- |
| decide what waits for you, and see the look and the cost | `npm run console` ([docs/CONSOLE.md](docs/CONSOLE.md)) |
| see one change made three ways and pick one | `npm run takes -- start "<the change>" --by <you>` ([docs/TAKES.md](docs/TAKES.md)) |
| move the running game's numbers and keep the good ones | `npm run tune` ([docs/TUNING.md](docs/TUNING.md)) |
| go from a sentence to a Unity prefab | `npm run asset -- generate` and `prefab` ([docs/REFINERY.md](docs/REFINERY.md)) |
| hold everything to one look | `studio/style-dna.json` ([docs/STYLE-DNA.md](docs/STYLE-DNA.md)) |

What of this ran in a real Unity editor, and what has only met a stand-in, is in [docs/PROVEN.md](docs/PROVEN.md).

## How a studio is laid out

| Path | What is in it |
| --- | --- |
| `studio/` | The queue, current task, roles, rules, gates list, decisions, memory, logs and notes |
| `harness/` | The tooling: tasks, locks, events, model router, merge train, supervisor |
| `qa/` | Playtest, goldens, regressions, soak, the self-test |
| `docs/` | Longer guides, one per area (the settings map is `docs/SETTINGS.md`) |
| `cartridges/` | Game sims and the contract they meet (`cartridges/README.md`) |
| `engine/` | The Unity starter project (Godot's is kept as it is, and gets no new work) |

Also: `scripts/` (gates, setup, release, hooks), `game/` or `web/` (an adopted game), `.studio/` (local state, not committed).

## What to read next

- `AGENTS.md` (or `AGENTS.lite.md` in a Lite studio): the rules every agent follows, and the read order.
- `docs/SECURITY.md`: what an agent may never do, and what stays the owner's.
- `docs/QUICKSTART-FOR-HUMANS.md` and `docs/GAME-PLANNING.md`: your first half hour, then how to plan a game.
- `docs/AGENT-TOOLS.md`: plugging in Claude Code, Codex, Cursor, Grok, Antigravity or Aider.
- `docs/RUN-UNATTENDED.md`: running the studio without watching it.
- `docs/RELEASE.md`: the release and upgrade steps. `studio/llms.txt` is the full command sheet.

## Upgrading

Read `docs/RELEASE.md`, then run `npm run upgrade -- --preflight --ref <ref>` (read-only), and take the new version with
`npm run upgrade -- --merge <ref> --by <person>`; `npm run upgrade -- --rollback` undoes it. What changed, release by
release, is in `CHANGELOG.md` (the newest four in full, older ones one line each; the rest is in git history:
`git log -p -- CHANGELOG.md`) and in the newest `docs/RELEASE-<version>.md` notes.

## Licence

Proprietary. Copyright (c) 2026 Trever Max Hatch, all rights reserved. See `LICENSE`.
