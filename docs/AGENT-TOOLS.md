# Agent tools: how to plug each one in

How the harness starts each agent tool, and how an owner adds a tool, a key, a budget or a provider. Checked October 2026
against each tool's own docs; CLIs change fast, run `<tool> --help` before a big run. `npm run kickoff -- --role <role> --agent
<name> --model <model> --tool <tool>` prints the prompt and the launch line for that tool. Older wording is in git history
(`git log -p -- docs/AGENT-TOOLS.md`); a tag such as (2.78.1) says which release added a feature.

## Launch lines

Every line is run from the repo root and sets `STUDIO_LOCK_OWNER` and `STUDIO_AGENT_MODEL`, so the agent's task, lock and event
commands, and its commits, carry its name and model.

| Tool | Headless run | Writes files when | Key | Notes |
| --- | --- | --- | --- | --- |
| Claude Code | `claude -p "<prompt>"` | `--permission-mode acceptEdits` plus `--allowedTools "Bash(npm run *),…"` | Claude login or `ANTHROPIC_API_KEY` | `--output-format json` returns `total_cost_usd`; `--max-budget-usd` caps one run. Don't use `--bare`: it skips CLAUDE.md, so the agent never sees AGENTS.md. Since v2.1.302 `-p` starts in Manual mode, so set a mode |
| Codex CLI | `codex exec - < prompt.md` | `--sandbox workspace-write` (read-only by default) | `CODEX_API_KEY`, for that one command | `--json` gives JSON Lines. Must run inside a git repo. `--full-auto` is gone |
| Cursor CLI | `agent -p "<prompt>"` | `--force` (or `--yolo`) | `CURSOR_API_KEY` | `--output-format text\|json\|stream-json` |
| Grok Build CLI | `grok -p "<prompt>"` | `--always-approve` | `XAI_API_KEY` or `grok login` | Early beta. `-m` picks the model; `--output-format plain\|json\|streaming-json` |

Free tiers change often and sources disagree: check your own account's quota page rather than trusting a number in a doc.

## How agents are launched on Windows

The launcher (`npm run agent -- start`, hires, the supervisor, the reviewer and quota checks; `harness/launch.mjs`) starts every tool
without a shell, on every OS, so each argument reaches the tool as built. The agent's log (`npm run agent -- logs <agent>`) starts
with a `[launcher]` line when a Windows tool was started as an npm shim or through cmd.exe, or wasn't found on PATH.

- **Finding the tool (Windows)**: the agent's PATH, each PATHEXT extension in turn, never the current folder. An `.exe` starts
  directly; an npm shim (`claude.cmd`) is read for its `.js` file and node starts that: no cmd.exe; any other `.cmd` or
  `.bat` runs through `cmd.exe /d /s /c` with every argument quoted by one function.
- **The prompt**: Claude Code gets it on stdin and each `--allowedTools` pattern as its own argument; Codex reads stdin; Cursor
  and Grok take one argument. When it can't travel (over Windows' 32,767-character command line, a line break through cmd.exe, or over
  120 KB on macOS and Linux) the tool gets one line telling it to read `.studio/kickoff/<agent>.md`.
- **Names**: `agent stop` then `agent start` with the same name can collide with the stopped session's lane copy (2.78.1): the start is
  refused with a fresh name (`builder-agyf9` -> `builder-agyf10`); `--auto-name` (or `STUDIO_AUTO_NAME=on`) starts under it.
- **Lane copies**: in `.lanes/<agent>`, `studio/` and `.studio/` are links to the main checkout, so only the board commands write in
  `studio/` and the `lane-studio-guard` hook refuses Edit/Write of studio config there (`docs/WORK-ORGANIZATION.md`). Claude Code
  refuses a link's target as "outside the allowed working directories", so the launcher adds `--add-dir <main>/studio --add-dir
  <main>/.studio` for Claude and Codex (an older Codex refuses the flag: update it)
  (below); Cursor and Grok get nothing extra. A code lane
  gets a copy, and so does a code-writing role (anyone but the Producer, Director and planner) on a task with no lane or no task; a
  session that still claims from the main checkout gets its copy at `task start` (`harness/lane-at-claim.mjs`). If no copy can be made
  the claim is handed back: a builder never works in the main checkout. Don't use a tool's own worktree mode (`claude -w`).
  `STUDIO_LANELESS=shared` keeps such sessions in the main checkout; `STUDIO_WORKTREES=off` turns copies off.
- **Custom command** (`STUDIO_<ROLE>_CMD`, `STUDIO_AGENT_CMD`, `STUDIO_TOOL_<TOOL>_CMD`): your own command line, run in the shell
  (cmd.exe on Windows) in the lane copy, with `STUDIO_MAIN_ROOT` set to the main checkout. Placeholders `{kickoff}`, `{agent}`,
  `{model}`, `{role}`, `{task}` are quoted for that shell (write them bare or inside your own quotes; on Windows a value with a double
  quote or line break is refused), plus `{mainRoot}` and `{addDirs}` (`--add-dir <main>/studio --add-dir <main>/.studio`, empty outside
  a copy, write it outside quotes), e.g. `node /tools/my-wrapper.mjs {kickoff} {model} {addDirs}`. A bare relative path to a file that is
  in the main checkout but not in the copy runs from the main checkout; otherwise use `{mainRoot}/tools/x.mjs`.

## Adding to the command list (2.83)

The built-in list is `ALLOWED` in `harness/allowlist.mjs`. A studio adds its own in `studio/allowlist.json`, an array of `[label,
pattern]` string pairs, e.g. `[["tool", "C:/Tools/bin/tool.exe *"]]`: at most 50 entries, each pattern at most 300 characters on one
line, and it must name its command (fewer than 3 characters before the first `*` is skipped). Entries are appended to the list for
Claude agents' `--allowedTools`, the kickoff's list and the denial report (`allowed(root, role)`). Invalid JSON, a non-array or a bad
entry is ignored. The file is protected
(`studio/protected.json`): it changes only with the owner's signed approval.

2.99: an optional third element limits an entry to some roles: `["tool", "C:/Tools/bin/tool.exe *", { "roles": ["builder"] }]`.
Without it, every launched role gets the entry.

**A program path with a space.** Claude Code matches a rule against the command text as typed (quotes included), and a path with a
space only runs quoted. So the harness turns an entry whose program path has a space (written quoted, or ending in `.exe`, `.cmd`,
`.bat` or `.com`) into the spellings that run: `Bash("…" args)` and `Bash('…' args)`, and for the PowerShell tool
`PowerShell(& "…" args)` and `PowerShell(& '…' args)`, each with `/` and `\` in the path. The arguments stay exactly as written, so
`tool.exe -b --python tools/build/*` allows only that and not `tool.exe *`. The unquoted rule is no longer made (it never matched a
command that runs). A program path with `*`, `?`, `$` or a backtick is skipped. Every other entry gives one Bash rule, as before.
The kickoff tells a session the spelling, one line per entry: "Allowed tool commands (type them exactly like this …)".
Each call is still one command: a chain (`;`, `&&`, `|`) needs every part on the list, and the kickoff asks for one command per call.

Examples (neutral names):

```json
[
  ["some tool (scripts)", "C:/Program Files/Some Tool/tool.exe -b --python tools/build/*", { "roles": ["builder", "engine-porter"] }],
  ["python tools", "python -E -P tools/build/*"]
]
```

A denial of a quoted program is now keyed by the whole program (`Bash("C:/Program Files/Some Tool/tool.exe" *)`), not by the
word before its first space.

## One key per agent or role (`STUDIO_KEYMAP_…`, 2.59.0)

The owner can give one launched agent (or every agent of a role) a key under another name, in `.env` or the supervisor's shell:

```bash
STUDIO_KEYMAP_BUILDER=ANTHROPIC_API_KEY:ANTHROPIC_API_KEY_LANE          # every builder: ANTHROPIC_API_KEY := $ANTHROPIC_API_KEY_LANE
STUDIO_KEYMAP_AGENT_BUILDER_S3=ANTHROPIC_API_KEY:ANTHROPIC_API_KEY_S3   # builder-s3 only (beats the role's for that name)
```

- Format `TARGET:SOURCE[,TARGET:SOURCE]`; the agent's name in capitals with `-` as `_`. Only that child's environment changes.
- Both names must be key names: capitals ending in `_API_KEY` or `_TOKEN` with an optional suffix (`_LANE`, `_2`); never `STUDIO_…`,
  `HUB_…` or the owner key. Anything else is refused and the launch goes on without that entry.
- A SOURCE that isn't set leaves TARGET unset for that session (no quiet fallback to the shared key). Values are never printed or recorded (`[launcher] key map …`, `agent.keymap`).
  In a launched session a mapping counts only as written in the studio's `.env`.

### An API-key builder pool (`STUDIO_API_POOL`, 2.79)

`STUDIO_API_POOL=builder-api2,builder-api3` names builders that bill an API key, each mapped with
`STUDIO_KEYMAP_AGENT_BUILDER_API2=ANTHROPIC_API_KEY:ANTHROPIC_API_KEY_LANE`, `STUDIO_KEYMAP_AGENT_BUILDER_API3=…` and so on (a name with no mapping would bill the plan, so
it is ignored). When the plan's budget is high (every tool with a known weekly budget over its target, `npm run budget`, or the usage
wind-down is on, `STUDIO_USAGE_WINDDOWN_PCT`, which also counts a tool out of quota) the supervisor starts builders under these names,
up to the pool's size and the pace, RAM and Line Producer caps; with headroom the pool stays idle. During a wind-down only the pool
starts builders. The spend guard and the daily token cap apply. `npm run agent -- start --pool api [--role R] [--task T-12]` starts one by
hand (2.93): any role a plain start takes, recorded as that role, with the lanes that role gets (an engine pass gets its engine
worktree). With no `--role` (2.98) the role is the task's: an engine task (an `engine-porter` task on the board, or one with an
engine track) starts an engine porter, else a builder; the start line says which and why. `--role` always wins. It starts under the first pool name with no live session; all
names busy is refused in one line. A tool out of quota through a provider limit (a 429 mark) still holds every session on that tool.

`npm run agent -- smoke [--role R] [--pool api] [--tool T] [--engine x] [--minutes 10] [--dry-run]` (2.96) proves one start path for real, and
SPENDS REAL TOKENS (it says so in its first line). It adds a throwaway task (one line in `docs/smoke/<agent>.md`, committed in the session's own
lane), starts the session through the normal start, waits up to `--minutes`, and says: lane made (where), first tool call allowed (the commit is
on the lane's branch), how the session ended (with its refusal or reason when it died). Then the task is dropped (never queued for a train, never
landed) and the lane removed. Exit 0 only when the commit exists. With no `--pool` or `--tool` it runs one smoke per path the role has, in the
owner's order (`STUDIO_BUILDER_ORDER`, else the API pool then the role's tool, then the tools in `npm run budget -- order`), one line each: run it
after an upgrade. `--dry-run` starts nothing. An engine-porter smoke from the pool starts with no `--role` (2.98), so it proves the
pool takes the role from the engine task.

`STUDIO_BUILDER_ORDER` (unset: the choice above) is the owner's order for filling a builder slot, e.g. `api,plan`: `api` (a free pool
name) and `plan` (the plan's tool, not while the plan's budget is high). The first kind that can start now is taken; a kind left out is
never used.

Engine porters (2.96) take the same order once the owner adds them: `STUDIO_BUILDER_ORDER_ROLES=builder,engine-porter` (unset: builders
only, as before, so an upgrade never moves porters onto API credit by itself). For the owner's order, API credit first, then the
plan: `STUDIO_API_POOL=<names>` with their key mappings, `STUDIO_BUILDER_ORDER=api,plan`, `STUDIO_BUILDER_ORDER_ROLES=builder,engine-porter`. A free pool name starts first, then the plan.
`npm run agent -- smoke --role engine-porter` proves each step.

`STUDIO_SHARED_PROFILES` (a comma-separated list) names the profiles that several sessions share: a Producer, Director or
planner never starts on one of them (`harness/profile-guard.mjs`).

## Spend budgets per tool or key (2.79.1)

Spend is always measured and reported; a budget is a setting on an API key or a tool, monitored and cut before it over-charges, set on
the owner's orders. There is none by default.

```bash
npm run budget                                                        # spend per tool and key, every budget
npm run budget -- set vertex 200 --by opus-1 --why "Hatch: cap our Vertex spend at $200"   [--since all|now|<ISO>]
npm run budget -- set ANTHROPIC_API_KEY_LANE 50 --by opus-1 --why "Hatch: $50 a week on the lane key"
npm run budget -- resume vertex --by opus-1 --why "Hatch: carry on today"
npm run budget -- clear vertex --by opus-1 --why "Hatch: measure only"
```

- A name is a tool (`vertex`, `claude`, a tool in `studio/tools.json`) or a key name. A tool's spend is its sessions' dollars; a key's
  is the dollars of every session that billed it (names recorded after `STUDIO_KEYMAP_…`); Vertex's comes live from the proxy's log. A
  new budget counts from when it is set (`--since all` counts everything).
- At 75%: one page to the orchestrator (`budget.warn`) and one Studio Status line. At 100%: new sessions on that tool or key are refused
  with one line naming how to raise or resume it (`budget.cut`); the supervisor passes over a cut tool to the next. Running sessions
  finish. A cut holds until someone allowed raises (`set`) or resumes it.
- Kept in `.studio/spend-budgets.json` with its history (who, when, old -> new, why).
- Who: the owner, and the orchestrator, the owner's proxy or an outside signer acting on the owner's order (`--why` records it); a
  Producer or Director session only with `STUDIO_PRODUCER_APPROVES=protected`; never a worker or a lane copy. Setting a budget is not
  an owner-only act.

### The spend breaker: rolling caps for unattended runs (`harness/spend-breaker.mjs`)

A budget above is a total a person sets and lifts; the breaker is a rolling cap that needs nobody. Set it in `studio/game.json`:

```json
"budget": { "hourlyUsdCap": 5, "dailyUsdCap": 60, "hourlyTokenCap": 0, "dailyTokenCap": 0, "softCapRatio": 0.8, "criticalRoles": [] }
```

- Before every session start the start gate (`harness/start-gate.mjs`) asks it. It sums the last hour's and the last 24 hours' spend
  from the session ends and Vertex's live log; a session that reports no cost still counts for the token caps. A cap of 0 or none leaves that window uncapped.
- Under `softCapRatio` (0.8): normal. From there to 99%: a routine start moves to the policy's cheapest tier; a critical
  start keeps its route.
- At 100%: new non-critical starts are refused with the reason; running sessions finish. One `budget.breaker` event with
  `meta.alert: "budget_breaker"` (and one Studio Status line) per breach, kept in `.studio/spend-breaker.json`; repeated checks send
  nothing more. When the window falls back under the cap starts resume by themselves (a `budget.breaker` event says so).
- Critical: a P0 task, a fix the train filed, or a role listed in `criticalRoles`. A start by hand is never refused by the breaker;
  its gate result carries the breaker's state.
- Caps set but no session in reach has a cost: the breaker stays normal with `MISSING TELEMETRY` and warns once a day. Missing cost
  is never read as $0.
- `"budget": { "breaker": false }` turns it off.

## How an owner adds a provider: DeepSeek, OpenRouter… (`studio/tools.json`, 2.79.1)

Any provider with a coding agent the owner trusts becomes a harness tool by an entry in `studio/tools.json`. A registered tool is
launched like the built-in ones (`npm run agent -- start --tool <name>`; the supervisor and Line Producer through `STUDIO_<ROLE>_TOOL`,
the budget order in `studio/budget.json`, quota marks and takeovers), with the same lane copy, checks and train, an environment with
only its own key names, and spend through the budget code (`npm run budget -- set <name> <usd> …`).

```json
{ "tools": [ {
  "name": "deepseek",
  "command": "\"{mainRoot}/.studio/aider-venv/Scripts/aider.exe\" --model deepseek/{model} --message-file {kickoff} --yes-always --no-auto-commits --no-pretty --no-fancy-input --no-gitignore",
  "provider": "DeepSeek", "keyEnv": ["DEEPSEEK_API_KEY"], "models": ["deepseek-chat"],
  "prices": { "deepseek-chat": { "in": 0.27, "out": 1.1 } }, "roles": ["builder"]
} ] }
```

- Fields: `name` (lower case, not a built-in's), `command` (placeholders of `STUDIO_TOOL_<NAME>_CMD`: `{kickoff}`, `{agent}`, `{model}`,
  `{role}`, `{task}`, `{mainRoot}`, `{addDirs}`; with `"proxy": "vertex"` also `{proxyBase}` and `{sessionKey}`), `provider` (a label),
  `keyEnv` (the only key names its sessions see; put the provider's key in `.env` under that name: aider reads `DEEPSEEK_API_KEY` for
  `deepseek/` models, `OPENROUTER_API_KEY` for `openrouter/`, `OPENAI_API_KEY` for an `openai/` model on any OpenAI-compatible
  `--openai-api-base`; if `OPENAI_API_KEY` holds another provider's key, map it for these agents only:
  `STUDIO_KEYMAP_AGENT_<NAME>=OPENAI_API_KEY:MYPROVIDER_API_KEY`), `models` (the first is the default), `prices` (USD per 1M tokens, or
  `"studio/prices.json"`), `roles` (default `builder`), `proxy` (optional `"vertex"`: traffic goes through the studio's Vertex proxy,
  which holds the key; `keyEnv` is then `[]`).
- Defining or changing a tool is the owner's own act, like keys (`harness/owner-acts.mjs`): the file is protected
  (`studio/protected.json`) and an approval of it made in beta mode, by the owner proxy or by an outside signer is refused. What counts
  is the file as committed on the main checkout: with an owner key, only an approval signed with that key (`npm run approve --
  protected`, on the owner's own device) that records exactly its contents; with no owner key yet, only a commit that is a person's (no
  `Studio-Agent` trailer). The orchestrator may launch registered tools and set budgets, not define tools; a worker does neither. `npm
  run tools` lists what counts and why not.
- `STUDIO_TOOL_<NAME>_CMD` in `.env` wins over an entry of the same name (its session is a `custom` one, with `STUDIO_<ROLE>_ENV` for its
  keys). The built-in `vertex` takes no `STUDIO_TOOL_VERTEX_CMD` (ignored, the log says so).

## Scoped agents (`.claude/agents/`)

Claude Code reads three agent definitions from `.claude/agents/`, so a session can hand work to the cheapest model that fits:
**scout** (Haiku, read-only: Read, Grep, Glob, Bash; finds code and answers with `path:line` references, never edits), **fixer**
(Sonnet: a change someone already designed, with its tests and their PASS/FAIL lines) and **architect** (Opus: new subsystems,
cross-cutting changes, permission rules and other work that needs judgement; hands mechanical follow-ups to the fixer).

## What a crew session loads (`harness/session-tools.mjs`)

Every tool, skill and server that loads is sent again with each step of a session. A crew session of the `claude` program
starts with the tools its role uses: files, search and the shell for everybody, the web for the roles that look things up,
no planner, no helpers of its own. The program's bundled skills are off; the project's stay on. Measured on Claude Code
2.1.354, the fixed part of a request falls from about 50,000 characters to 24,000 (`qa/verify-session-tools.mjs` measures it
again with the program that is installed, against a local stand-in for the model service).

`studio/mcp-roles.json` gives a role more: `{ "builder": { "tools": ["Agent"], "skills": ["code-review"], "mcp": ["docs"] } }`,
`"*"` for every role. A program too old to know `--tools` is started as before. `STUDIO_AGENT_CLEAN=off` loads everything.

## Best practices for a run

- **Let the launcher make the copies** (see "Lane copies" above).
- **Name every agent.** One `--agent` per running agent, never shared: the scorecard, locks and HUD go by that name.
- **Cap spend in two places.** The tool's own cap (`--max-budget-usd` for Claude Code) and `STUDIO_DAILY_TOKEN_CAP` for anything that
  goes through the studio router.
- **Check models before you start.** `npm run models:check` asks each provider you have a key for which models it serves (free) and
  names any configured model that is gone. Set the matching `*_MODEL` in `.env`.
- **Dry run for free.** Run one builder on Aider + Ollama through a few small tasks before turning on paid keys; it proves the loop
  (start, brief, claim, done-check, hand back) without spending anything.
- **Let the harness see the tool's limits.** When a tool runs out of usage or is stopped, the agent should hand back (`task.mjs pause …
  --note`). If it can't, the watcher requeues the task once its claim expires and tells the Producer about agents silent for 30 minutes.

## Sources

Each tool's headless docs: code.claude.com/docs/en/headless, learn.chatgpt.com/docs/non-interactive-mode, cursor.com/docs/cli/headless,
docs.x.ai/build/cli/headless-scripting. Antigravity: antigravity.google/docs/permissions?tab=cli (`regex:` on Windows),
antigravity.google/docs/cli/headless, antigravity.google/docs/settings?app=cli. Aider: aider.chat/docs/llms/ollama.html,
aider.chat/docs/scripting.html, aider.chat/docs/config/options.html. `--add-dir`: `claude --help`, developers.openai.com/codex/cli/reference.
