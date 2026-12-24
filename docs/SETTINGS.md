# Settings

Written by `node scripts/settings.mjs --write` from `scripts/settings.json`. Set a name in the studio's `.env`; `npm run settings` shows what is set. Settings of the game and its engine are in `studio/game.json` (docs/ENGINE.md), budgets in `studio/budget.json`.

## The studio

| Name | Default | What it does |
| --- | --- | --- |
| `STUDIO_PRODUCER_NAME` | Producer | the name the Producer signs with |
| `STUDIO_GAME` | studio/game.json | which game under game/ this process works on |
| `STUDIO_MAX_AGENTS` | by pace | how many agents may work at once, 1 to 12 |
| `STUDIO_WORKTREES` | on | off: agents share this folder instead of a copy each |
| `STUDIO_TRAIN_AUTO` | on | off: finished work waits until a person runs the merge train |
| `STUDIO_TRAIN_MAX` | by pace | how many finished tasks one train may take |
| `STUDIO_REPORT_WEBHOOK` | none | an address that gets the studio's alerts and daily report (Discord, Slack) |
| `STUDIO_REFERENCE_DIR` | references | where reference pictures are kept |
| `STUDIO_HOLDOUT_DIR` | beside the studio, <name>-holdout | where the owner's hidden tests are; no agent sees it |

## Money and machine

| Name | Default | What it does |
| --- | --- | --- |
| `STUDIO_DAILY_USD` | 25 | what a day's work may cost; new work stops there |
| `STUDIO_DAILY_TOKEN_CAP` | 50 million | how many tokens a day's work may use |
| `STUDIO_OVERSEER_WAIT_MIN` | 5 | minutes you have to answer before the overseer decides (off: everything waits for you) |
| `STUDIO_SESSION_MAX_MIN` | 180 | minutes one session may run |
| `STUDIO_SESSION_MAX_TURNS` | none | turns one session may take |
| `STUDIO_DISK_MIN_FREE_GB` | 10 | free disk under which nothing new starts |
| `STUDIO_RESERVE_RAM_GB` | by machine | memory kept free for you |

## Agents and models

| Name | Default | What it does |
| --- | --- | --- |
| `STUDIO_AGENT_TOOL` | claude | the coding tool that sessions run in: claude, codex, grok, cursor or custom |
| `STUDIO_AGENT_MODEL` | by role | the model of every session |
| `STUDIO_<ROLE>_TOOL` | STUDIO_AGENT_TOOL | the tool of one role |
| `STUDIO_<ROLE>_MODEL` | STUDIO_AGENT_MODEL | the model of one role |
| `STUDIO_<ROLE>_EFFORT` | by role | how hard the model of one role thinks |
| `STUDIO_<ROLE>_CMD` | none | your own command that starts a role; {agent} {task} {model} {prompt} are filled in |
| `STUDIO_AGENT_CMD` | none | the same for every role, with STUDIO_AGENT_TOOL=custom |
| `STUDIO_ASK_CMD` | none | your own command that answers one question (reviews, pictures) |
| `STUDIO_AGENT_CLEAN` | on | off: sessions also load your own plugins and connectors; strict: not even the project's |
| `STUDIO_AGENT_ENV` | clean | full: sessions get your whole environment, keys too |
| `STUDIO_AGENT_ENV_PASS` | none | more names every session may see, separated by commas |
| `STUDIO_<ROLE>_ENV` | none | more names one role may see |
| `STUDIO_<ROLE>_MCP_ALLOW` | none | tools of MCP servers one role may use without asking |
| `STUDIO_CLAUDE_BYPASS` | off | 1: Claude sessions skip permission prompts; only where the harness is frozen |
| `STUDIO_CODEX_BYPASS` | off | 1: the same for Codex |
| `STUDIO_VERTEX_BASE_URL` | Google's | another address for pictures made through Google Cloud |

## Who may decide

| Name | Default | What it does |
| --- | --- | --- |
| `STUDIO_OWNER_KEY` | ~/.studio-owner/owner-ed25519.pem | the path of the owner's private key on this machine |
| `STUDIO_OUTSIDE_SIGNERS` | none | names besides the owner whose signature counts |
| `STUDIO_PRODUCER_APPROVES` | off | protected: the Producer may also approve protected changes |
| `STUDIO_MAIN_CHECKOUT_ENFORCE` | off | on: an approval in the main checkout must be signed too |
| `STUDIO_KEY_BASE` | main | which commit's owner key counts: off or ancestor for a stricter one |
| `STUDIO_LOCK_STRICT` | off | 1: a commit needs your own claim on every file in it |
| `STUDIO_MAIN_COMMIT` | off | allow: a person commits game work straight in the main checkout |
| `STUDIO_HOOKS_CHECK` | where the hooks are on | on or off: every commit must show that the hooks ran |
| `STUDIO_WEAKENED_TESTS` | on | warn or off: what a change that weakens a test does |
| `STUDIO_HARNESS_REF` | its release | the harness version an upgrade or a check compares with |

## Unity and tools

| Name | Default | What it does |
| --- | --- | --- |
| `STUDIO_UNITY` | found by itself | the full path of the Unity editor |
| `STUDIO_BROWSER` | found by itself | the full path of Chrome, Edge or Chromium for Three.js games |
| `STUDIO_UNITY_PIN` | the project's | the only Unity version that may run, or its beginning |
| `STUDIO_DOTNET` | dotnet | the full path of the .NET SDK's program |
| `STUDIO_UNITY_MIN_FREE_GB` | by kind | memory an editor start needs free |
| `STUDIO_UNITY_GATE_TIMEOUT_MIN` | 120 | minutes one land may take |
| `STUDIO_UNITY_LIBRARY_CACHE` | on | off, or a folder: imported assets are kept there and shared |
| `STUDIO_UNITY_ACCELERATOR` | none | host:port of a Unity Accelerator |
| `STUDIO_EDITOR_SERVICE` | on | off: no editor is kept open between runs |
| `STUDIO_BLENDER_THREADS` | a third of the cores | threads one Blender job may use |

## Claude Code hooks

| Name | Default | What it does |
| --- | --- | --- |
| `STUDIO_TRIM` | 120 | how many lines of long command output are kept; off: all of them |
| `STUDIO_GUARD_PATHS` | on | off: reading generated and huge files is not refused |
| `STUDIO_STOP_GATE` | on | off: a session may stop with quick checks failing |

## Not settings

The harness sets these for the processes it starts. Setting one by hand breaks what it protects.

| Name | What it tells |
| --- | --- |
| `STUDIO_HEAVY_WAIT_MIN` | minutes a big job (an editor, a build) waits for the machine (60) |
| `STUDIO_LOCK_OWNER` | the name of the agent; everyone who works by hand sets it for their own shell |
| `STUDIO_ROLE` | the role a launched session has |
| `STUDIO_AGENT` | an older name of STUDIO_LOCK_OWNER |
| `STUDIO_TASK_PIN` | the one task a launched session may finish |
| `STUDIO_MAIN_ROOT` | where the main checkout is, for work in a copy |
| `STUDIO_STATE_DIR` | where .studio is |
| `STUDIO_ENV_FROM_FILE` | which values came from .env |
| `STUDIO_PROTECT_ROOT` | the tree whose protected files are judged |
| `STUDIO_PROTECT_BASE` | the commit they are compared with |
| `STUDIO_TASK_BASE` | the commit a task started from |
| `STUDIO_ENGINE_LANE_DIR` | the engine project a check looks at |
| `STUDIO_GATE_CHANGED` | the files a check looks at |
| `STUDIO_CONTROLS_OUT` | where the controls test writes |
| `STUDIO_GATE_PRIORITY` | a landing goes before other big jobs |
| `STUDIO_HEAVY_HELD` | the caller has the machine already |
| `STUDIO_LAND_PROBE` | 1: test the target, land nothing |
| `STUDIO_LAND_RELEASED` | 1: the owner released every lane of this land; the train sets it |
| `STUDIO_LAND_RESULT` | where the land writes its result |
| `STUDIO_UNITY_QUARANTINE_FILTER` | the tests left out for a while |
| `STUDIO_UPGRADE` | the one harness version an upgrade merges past the freeze |
| `STUDIO_VERIFY_RUN` | the verify run this process belongs to |
| `STUDIO_VERIFY_DETACH` | off: verify runs in this process |
| `STUDIO_TRAIN_DETACH` | off: the train runs in this process |
| `STUDIO_TEST_SEED` | the seed a regression runs with |
| `STUDIO_TEST_NAME` | the regression test to run |
| `STUDIO_TEST_FILE` | its file |
| `STUDIO_HEAVY_POLL_MS` | how often a waiting job looks again (tests) |
| `STUDIO_TEST_LIVE_MEM` | a made-up amount of memory (tests) |
| `STUDIO_PROC_LIST_STUB` | a made-up process list (tests) |
| `STUDIO_PROC_IDENTITY_STUB` | a made-up process start time (tests) |
