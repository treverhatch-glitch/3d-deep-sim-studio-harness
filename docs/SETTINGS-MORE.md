# Settings you will rarely change

One line each. The panel is [SETTINGS.md](SETTINGS.md); every name with its files is [SETTINGS-ALL.md](SETTINGS-ALL.md).

| Setting | Default | What it does |
| --- | --- | --- |
| `STUDIO_BRIEF_CEILINGS` | on | Caps the text a role's brief always loads; `off` loads all of it. |
| `STUDIO_BUILDER_CMD` | unset | Your own command that starts a builder instead of the built-in program. |
| `STUDIO_BUILDER_MODEL` | unset | The model a builder runs. |
| `STUDIO_CHANGE_EVAL_DAYS` | 7 | Days after which a harness change is judged against the time before it. |
| `STUDIO_CHANGE_EVAL_TASKS` | 20 | The same, after this many finished tasks. |
| `STUDIO_CHANGE_MARGIN` | 0.1 | How much worse a counted error type must get to call a change regressed. |
| `STUDIO_CHANGE_MIN_SAMPLE` | 5 | An error type with fewer tasks than this is not judged. |
| `STUDIO_CI_NOTIFY_CMD` | unset | A command run when CI ends, with `CI_SHA` and `CI_STATE`. |
| `STUDIO_CLAIM_ACTIVE_MIN` | 30 | Minutes a claim counts as active after its holder was last heard from. |
| `STUDIO_CLAIM_LANE_MAX_H` | 24 | Hours a lane that is built but not landed keeps its claim. |
| `STUDIO_DEAD_CLAIM_MIN` | 30 | Minutes after which a silent session's claim is freed; `off` never. |
| `STUDIO_EVENT_REPEAT_MIN` | 60 | Minutes before the same event text is written again. |
| `STUDIO_FLOW_IDLE_MIN` | 10 | Minutes builders may idle with work ready before it is reported. |
| `STUDIO_GAME_GATE_RETRY` | off | `on` runs a failed game check once more before it counts. |
| `STUDIO_GUARD_PATHS` | on | `off` lets agents read generated folders (`node_modules`, `Library` and the like). |
| `STUDIO_HEARTBEAT_EVENT_MIN` | 10 | Minutes between the heartbeat events a running agent writes. |
| `STUDIO_LONG_CACHE` | on | `off` stops the Producer and Director asking for the 1-hour prompt cache. |
| `STUDIO_ON_BEHALF` | unset | Set by the train: events of its helpers are marked as its own. |
| `STUDIO_PREPARE_CHAIN` | local first | Which models write a prepared brief, in order. |
| `STUDIO_PRODUCER_NAME` | unset | The name the Producer's events carry. |
| `STUDIO_REPORT_FORMAT` | by host | The webhook's message shape: `discord`, `slack` or `json`. |
| `STUDIO_REPORT_HOUR` | unset | The local hour the daily digest is posted at; unset: never. |
| `STUDIO_REPORT_NEXT_MIN` | 120 | At most this often the "what's next" list is posted; `off`: never. |
| `STUDIO_REROUTE_MODELS` | unset | Models to try, in order, when one answered with reasoning only. |
| `STUDIO_RESULTS_DIR` | unset | A folder that health reports are copied to. |
| `STUDIO_SILENT_GREEN` | fail | What a check that ran no test counts as: `fail`, `warn` or `off`. |
| `STUDIO_STOP_GATE_MS` | 8000 | Milliseconds the checks at the end of an agent's turn may take (never more than 8000). |
| `STUDIO_TELEMETRY` | counted | `full` writes every repeated event instead of a count per hour. |
| `STUDIO_WATCHDOG_IDLE_HOURS` | 2 | Hours without work before the watchdog says so. |
| `STUDIO_WATCHDOG_QUIET_MIN` | 0 | Minutes before a repeated watchdog line is written again; 0 writes every one. |
| `STUDIO_AGENT_ENV` | filtered | `full` hands an agent session the whole environment; otherwise keys it has no use for are left out. |
| `STUDIO_AGENT_ENV_PASS` | none | Names of variables, comma-separated, that go to agent sessions as well. Vertex keys never do. |
| `STUDIO_REVIEWER_MODEL` | the tool's own | The model a review is made with, on the tool `STUDIO_REVIEWER_TOOL` names. |
| `STUDIO_VERTEX_BASE_URL` | Google's endpoint | Another address for Vertex calls: https, or http on this machine. |
| `STUDIO_VERTEX_MODEL` | google/gemini-3-flash-preview | The Vertex model for reviews and picture checks. |
| `STUDIO_VERTEX_MAX_PROMPT_TOKENS` | 150000 | Prompt tokens past which the Vertex proxy refuses a call; 0 is no limit. |
| `STUDIO_VERTEX_PROXY_PORT` | 8787 | The local port of the Vertex proxy. |
| `STUDIO_VISUAL_GATE` | by game | `off`: no task needs before and after pictures; `on`: render tasks need them even with no capture command. |
