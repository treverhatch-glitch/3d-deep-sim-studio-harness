# 3D Deep-Sim Studio Harness

A file-based workflow harness for building Unity games with any mix of AI agents and people. It is not a game engine: you
bring the game, and the harness keeps many agents from breaking it. The game's rules are plain C# (no `UnityEngine`, no
clock, seeded dice) that .NET replays from a seed in seconds and checks against recorded SHA-256 hashes. Tasks, locks, gates and a merge train decide what lands; only the owner can change the checks that judge the work.

**Who it is for.** A game owner who runs a crew of AI agents (Claude, Codex, Cursor, Grok) and wants the
crew's work checked, repeatable and safe to leave running. No game ships here, only the starter
project `engine/_unity`; each game is a repository of its own.

## Quick start

```bash
npm run setup                  # packages, git hooks, .env
npm run console                # New: one sentence and a few chips become a playable game; no other command needed
npm run preflight -- --fix     # is everything ready
npm run studio -- start        # agents work, their work is checked and lands (docs/RUNNING.md)
```

By hand: `npm run new-game my-game -- --kit platformer` (or `arena`, `collector`). `npm run help` lists all 24 commands. A project you have already: `npm run engine -- link unity ../my-game`.

Keys go in `.env` only (gitignored). `node scripts/secret-scan.mjs` checks exactly what git would publish.

On Windows, PowerShell may refuse `npm run ...` ("running scripts is disabled on this system"; it blocks `npm.ps1`). Use
`npm.cmd run setup` (and `npm.cmd` for every other command), run `.\setup.cmd`, or use cmd.exe. Git Bash is not needed.

## The studio floor

| You want to | Use |
| --- | --- |
| start a game from a sentence, and say yes stage by stage | `npm run console`, New ([docs/CONSOLE.md](docs/CONSOLE.md)) |
| decide what waits for you, and see the look and the cost | `npm run console` ([docs/CONSOLE.md](docs/CONSOLE.md)) |
| see one change made three ways and pick one | `npm run takes -- start "<the change>" --by <you>` ([docs/TAKES.md](docs/TAKES.md)) |
| move the running game's numbers and keep the good ones | `npm run tune` ([docs/TUNING.md](docs/TUNING.md)) |
| go from a sentence to a Unity prefab | `npm run asset -- generate` and `prefab` ([docs/REFINERY.md](docs/REFINERY.md)) |
| hold everything to one look | `studio/style-dna.json` ([docs/STYLE-DNA.md](docs/STYLE-DNA.md)) |

What of this ran in a real Unity editor, and what has only met a stand-in, is in [docs/PROVEN.md](docs/PROVEN.md).

## How a studio is laid out

| Path | What is in it |
| --- | --- |
| `studio/` | The board, the Game Bible, roles, skills, decisions, budgets, the list of gates |
| `harness/` | The programs, in four layers: kernel, engine (Unity behind a small contract), work, studio |
| `engine/` | The Unity template and its three genre kits ([engine/_unity/README.md](engine/_unity/README.md)); your game beside it, a repository of its own |
| `qa/` | The harness's own tests, the regressions of your game, the benchmark's tasks |
| `scripts/` | Gates, setup, releases, hooks |
| `docs/` | One page an area |

## What to read next

- `AGENTS.md` (or `AGENTS.lite.md`): the rules every agent follows.
- [docs/WORK.md](docs/WORK.md): tasks, copies, the merge train. [docs/RUNNING.md](docs/RUNNING.md): leaving it alone, money, limits.
- [docs/ENGINE.md](docs/ENGINE.md): the game in Unity, how it lands, how another engine would be added.
- [docs/SECURITY.md](docs/SECURITY.md): what an agent may never do. [docs/AGENT-TOOLS.md](docs/AGENT-TOOLS.md): Claude Code, Codex, Cursor, Grok or your own.
- [docs/RESEARCH.md](docs/RESEARCH.md): the papers behind the design. [docs/RELEASE.md](docs/RELEASE.md): upgrades and releases.

## Licence

Proprietary. Copyright (c) 2026 Trever Max Hatch, all rights reserved. See `LICENSE`.
