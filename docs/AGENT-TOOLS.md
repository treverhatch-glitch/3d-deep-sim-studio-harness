# The coding tools agents run in

`STUDIO_AGENT_TOOL` names the tool of every session, `STUDIO_<ROLE>_TOOL` that of one role. The harness builds the command (`harness/tool-adapters.mjs`); this
is what it starts. These programs change often: try `<tool> --help` first when one refuses.

| Tool | Started as | Key |
| --- | --- | --- |
| `claude` | `claude -p`, the prompt on stdin, `--permission-mode acceptEdits` and a list of allowed commands | your Claude login, or `ANTHROPIC_API_KEY` |
| `codex` | `codex exec`, the prompt on stdin, `--sandbox workspace-write` | `codex login`, or `CODEX_API_KEY` |
| `cursor` | `agent -p --force` | `CURSOR_API_KEY` |
| `grok` | `grok -p --always-approve` | `grok login`, or `XAI_API_KEY` |
| `custom` | your own command line in `STUDIO_AGENT_CMD` or `STUDIO_<ROLE>_CMD` | whatever it needs, named in `STUDIO_AGENT_ENV_PASS` |

In your own command `{agent}`, `{task}`, `{role}`, `{model}`, `{kickoff}` (a file with the prompt), `{mainRoot}` and `{addDirs}` are filled in, quoted for the shell.
It runs in the agent's copy. Exit code 0 means the session ended well.

## Models

`STUDIO_AGENT_MODEL` or `STUDIO_<ROLE>_MODEL` names a model; without one, each role has its default (docs/MODELS.md). A task can ask for its own: `task add --model`.

## Keys

A session sees the system's basics, the studio's settings and the keys of its own tool. `STUDIO_AGENT_ENV_PASS=GH_TOKEN` lets every session see one more name,
`STUDIO_BUILDER_ENV=…` only builders. The owner's signing key, the webhook and the key for pictures from Google Cloud never reach a session.

## What an agent may run

`harness/allowlist.mjs` lists the commands a session runs without asking: the studio's own, git without push or force, node, npm, dotnet, Blender and a few
readers. `studio/allowlist.json` adds to it and is a protected file. Under Claude Code, hooks in `.claude/` also refuse edits of the harness, of files another
agent holds and of the studio's settings from a copy, refuse reading generated and very large files, shorten long output, and run quick checks before a session
stops.

Sessions load the project's settings only, not your own plugins and connectors: those would cost tokens in every session. `STUDIO_AGENT_CLEAN=off` brings them back.
