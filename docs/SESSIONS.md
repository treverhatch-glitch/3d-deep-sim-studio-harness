# Sessions, budget and models (2.29.2)

What 2.29.2 changes for agents the launcher starts (`npm run agent`, `npm run studio:start`, the War
Room's Start agent). Measured on a 10-hour, 104-session overnight test run on one top-tier model
(Claude Opus 5.5 on every role): 261.6M cache reads, 7.9M fresh input, 1.5M output; 16 sessions
finished nothing; sessions grew from about 37k to 100k–315k tokens of context, up to 126 turns. Every
safeguard below is cheap and doesn't slow a build: caps hand off instead of stopping, checks are cards.

## Refresh context by default

The studio's files are the memory, not the chat.

- A launched session does one task. The refresh point (**40 turns or 120k tokens of context**, whichever comes
  first) is the launcher's and the watcher's measure, not a budget the agent is told to keep (2.81: the prompt no
  longer carries the numbers; in the crew's week 4% of sessions passed the point). The prompt says how to hand a
  long task on: commit, `node harness/task.mjs pause <ID> --note "Done: … | Failed/tried: … | Next step: … | Standing rules: … | Files: …"`,
  and stop; a fresh session continues the same task from that note.
- Claude Code sessions get `--max-turns 80` (the ceiling). A session that reaches it is a refresh, not
  a failure: the launcher saves the work, hands the task back with a note and starts a fresh session on
  it at once (up to `STUDIO_REFRESH_RELAUNCH`, default 5, in a row). No failover, no cooldown, and it
  doesn't count toward parking a looping task.
- The brief shows the newest 3k characters of a task's notes (`studio/handoffs/<ID>.md` keeps them all).
- **Seen before (2.72.0).** A verify on a claimed task keeps a failing gate's signature: the gate (or the game
  check's sub-id) and its first FAIL line, normalised. When a later verify on that task passes the gate, it records
  the fix in `.studio/error-memory.jsonl`: the commit, its subject, and the files changed since the red. A later red
  with the same signature, on any task, shows `- Seen before: fixed in <commit> by changing <files> (<summary>)` in
  the hand-back facts and a line in the kickoff (`harness/error-memory.mjs`). The memory keeps the newest
  `STUDIO_ERROR_MEMORY_MAX` (500) signatures. `STUDIO_ERROR_MEMORY=off` turns it off. No model is called.
- **Hand-back facts (2.66.0).** Every hand-back (`task pause`, the merge train's drop, the watcher, a session that
  ended holding its task) starts with a block the harness writes, not the agent (harness/handback-facts.mjs): the
  files changed since the task's start commit (`git diff --name-only`, untracked files too, at most 12 named plus a
  count), the newest gate run since the task started with PASS/FAIL per gate, the failure signature (the first
  failing gate and its first failing test line, normalised, with a short `sig` hash), the failing seed when the log
  names one, and the last verify log's path. The gate evidence is, newest first: the log the note names (the train's
  `Full log:`), a refused `task done` (`.studio/handback-facts/<ID>.json`), the holder's own verify record. The
  note's 20-line cap applies to the prose only; events and the breaker read the prose. 2.78.1: the whole entry (its
  heading, the facts and the prose) stays under 3k characters (`HANDBACK_ENTRY_MAX` in harness/task.mjs, 2900): the
  block is kept to 1600 characters (fewer files and commits listed, at most 5 commits plus "and N more", then shorter
  lines) and the prose is cut to the room left. The next agent's brief
  (`.studio/briefs/<ID>.md`) shows the newest block first, inside the marked block (file names and log lines come
  from the work), and leaves older blocks out of the notes.
- **Mid-debug exception.** With a live repro, an agent may keep going to the ceiling:
  `npm run session -- exception "<repro: seed, tick, command>"`. That flags it. The Director or Producer
  gets a "Check <agent>" card at every 20 turns / 40k tokens past the refresh point and answers with
  `npm run session -- check <agent> continue|handoff --by <name>` (or Continue / Hand off in the War
  Room). An agent past the point without the exception gets the same check one step later.
- **The check decides by rule (2.85).** With `STUDIO_REFRESH_DECIDE=rule` (the default) an agent past the point without
  the exception gets no card: at each check point the harness hands it off when its context is at or over
  `STUDIO_REFRESH_HANDOFF_PCT` (60) percent of its model's context window (the window `harness/model-limits.mjs` knows;
  unknown: twice the refresh point), or when it has made no commit and no verify for `STUDIO_REFRESH_IDLE_TURNS` (40)
  turns (counted from its first commit or file edit; a session still reading is not idle), and otherwise lets it continue. The decision is recorded as a check by `rule` and logged as
  `agent.refresh.decided` (decision, why, turns, tokens, percent). A flagged mid-debug session still gets the card, and
  the Director or Producer can still run `session -- check` by hand at any time. `STUDIO_REFRESH_DECIDE=ask` sends every
  check as a card, as before 2.85.
- **The percentage is of the room the session started with (2.86).** A porter's brief and first reads filled 65 to 70 %
  of a 200k window, so "60 % of the window" handed it off at once, three times in eight minutes, with no work done.
  Now the session's start is the context its first commit or file edit was made with (its brief and first reads done),
  and the threshold is start + `STUDIO_REFRESH_HANDOFF_PCT` percent of (window - start): a session that starts its work
  at 136k of 200k hands off at 176k by default. Before any work (no commit, no file edit) the context never hands a
  session off, unless it is within `STUDIO_REFRESH_SAFETY_PCT` (5) percent of the window itself (190k of 200k). The
  idle-turns rule is unchanged. `agent.refresh.decided` carries the start, the threshold, the reading, whether it has
  worked and its first reading. A studio's own `STUDIO_REFRESH_HANDOFF_PCT` keeps working with the new meaning: 85 is
  now 85 % of the room left after the start (a start of 140k of 200k hands off at 191k), not 85 % of the window.
- **Effort and model belong to the task (3.51).** `npm run task -- add "…" --effort low|medium|high --model <id>`
  keeps them on the task; `npm run task -- set <ID> --effort … --model … --by <name>` changes them later (`none` clears
  one; whoever may set a lane may set these). A claude launch passes the task's effort, and no `--effort` flag at all
  when the task has none (the model's own default; before 3.51 the review mode set one level for every role). The
  task's model is used only when it fits the tool the session runs on (a Claude model on claude, a Gemini model on
  agy or vertex, and so on). One `agent.task_tune` event says what was used (`harness/task-tune.mjs`).
- **A capped session says so (3.51).** A session that ends at the turn ceiling (its stream says `error_max_turns`, or
  its turns reached `STUDIO_SESSION_CEILING_TURNS`) ends with status `warn` and `meta.capped: true` on
  `agent.session.end`; it is still a refresh, not a failure (`harness/session-cap.mjs` `sessionCapped`).
- **A fixed hand-off point on a big window (3.51).** The current Claude models (Opus and Sonnet 5 and 4.6 to 4.8,
  Fable 5, Mythos 5) have a 1,000,000-token window, where the percent rule would land near 620k and every turn there
  re-reads the whole context. Each model row in `harness/model-limits.mjs` may carry a `handoff` figure (300,000 for
  the 1M models); a session hands off at the lower of its percent rule and that figure. A studio moves it per model in
  `studio/model-limits.json` (`{ "models": { "claude-opus-5-5": { "handoff": 200000 } } }`; the entry's fields go over
  the built-in row, so the window stays). Older models keep 200k and no fixed point.
- **Sessions that end for the harness's reasons don't cost the task (2.86).** `harness/handback-kind.mjs`
  (`sessionEndKind`, `handBackKind`) is the one reading. A refresh hand-off (`refresh`, or `refresh-no-work` with no
  commit, no saved work and no file edit), a launch failure (`launch`: the session died before its first turn, on a
  permission prompt, or never started; its hand-back says "it never got going (launch failure: …)"), a `task done`
  refused by the hooks check only for commits that are not the task's own (`foreign-refusal`: the task.not_done event
  lists them) and a start refused because no lane copy could be made (`no-lane-copy`) never count toward the
  watchdog's park, the same-refusal hold, the no-work park, the crew breaker or the task's session and minute budget
  (`harness/task-budget.mjs`; a refresh that did work still counts its minutes, not a session). Each stays visible: its
  events, and the scorecard's "attempts ended for a harness reason, by kind".
- **A lane session and the main checkout (2.86).** A Claude Code session in a lane copy gets `--add-dir` for the main
  checkout's `studio/` and `.studio/` only, as before. `STUDIO_LANE_ADD_MAIN_DIR=on` is the studio's choice to also give
  it `--add-dir <main checkout>` (off by default: lane isolation is a design rule). What `on` opens: Claude Code's own
  file tools read AND edit files anywhere under the main checkout, other agents' lane copies included, without a
  prompt (lane sessions run with `--permission-mode acceptEdits`). What still applies: the Bash command list is
  unchanged, a commit in the main checkout goes through its pre-commit guard, the hook that refuses studio config edits
  still refuses them, and protected files still need the owner's approval at `task done`. The CLI's help shows no
  read-only form of `--add-dir`, so there is no read-only value. A custom command's `{addDirs}` is unchanged. Without
  it, a session that stops on "requested permissions to read from <folder>" is a launch failure (not the task's
  hand-back); its `agent.session.end` names the folder (`meta.launchFailure.folder`), so a brief that points outside
  the lane can be fixed.
- **One task's bad starts don't stop the studio (2.86).** A refresh hand-off is never a bad end for the supervisor's
  halt. Two sessions of the same task ending with the same exit code in a row hold that task (the start back-off,
  doubling from 4 min, one `supervisor.backoff` page); the supervisor halts only when two different tasks' sessions end
  the same way in a row with no work, or the tool is missing.
- `npm run session` lists every launched session's turns and context, with the model named.
- Limits: `STUDIO_SESSION_TURNS` (40), `STUDIO_SESSION_CONTEXT` (120000), `STUDIO_SESSION_CEILING_TURNS`
  (80), `STUDIO_CHECK_TURNS` (20), `STUDIO_CHECK_TOKENS` (40000); 0 turns one off.
- **Refresh points per role (2.78.1).** Reviewers re-read big diffs and drift, so they refresh earlier:
  `STUDIO_SESSION_CONTEXT_EARLY` (70000) for the roles in `STUDIO_SESSION_EARLY_ROLES` (`reviewer`; engine-porters
  left in 3.51: they average 35 turns and do the hardest work). `STUDIO_SESSION_CONTEXT_<ROLE>` sets one role's point (`STUDIO_SESSION_CONTEXT_REVIEWER=60000`).
  A model factor scales it: the first `STUDIO_SESSION_CONTEXT_FACTOR_<WORD>` whose word is in the model's name
  (`STUDIO_SESSION_CONTEXT_FACTOR_SONNET=0.8` puts a Sonnet builder at 96k). The kickoff's refresh rule, the heartbeat's
  "passed the refresh point" and `npm run session` use the role's point (harness/session-cap.mjs `contextPoint`).
- **A red on a different cause (2.78.1).** When a builder's verify goes red on another cause (failing gate and first
  failing line) than its previous red in the same session, and its context is past `STUDIO_REFRESH_NEW_RED_SHARE`
  (0.5) of its refresh point, the launcher ends the session as a refresh (`agent.refresh.new_red`). The fresh session
  starts from the hand-back, whose facts carry the failure, not from a context full of the first red.
  `STUDIO_REFRESH_ON_NEW_RED=off` turns it off; `STUDIO_REFRESH_NEW_RED_ROLES` (`builder`) names the roles. A session
  flagged mid-debug (`npm run session -- exception`) keeps going, so a long investigation still waits for its commit.
  Reviewers are always fresh sessions: no launch resumes one (no `--resume`/`--continue`), and agy's stream mode stays
  one turn for them.
- **Hand-off facts carry the next step (2.78.1).** The facts block also names the task's lane (and its copy's
  branch), the commits it made since its start (sha and subject; in the shared checkout only those naming the task),
  the last verify (green, red with the failing gates, or not run) and the exact next command, all from harness state.
  A refresh relaunch's prompt quotes the newest block, so the fresh session starts from it. The merge train's drop
  note keeps the shorter block: its reason already names the next step (make a clean lane, fix the red).
- **The prompt cache (2.78.1).** The launch prompt above the stable marker is the same bytes for every session of a
  role (harness/agent.mjs `sessionPromptParts`); the leak warning (`prompt.prefix.volatile`) no longer counts text in a
  marked block (a pitfall line an agent wrote with a clock time is the file's, the same for every session) and names
  the line a leak is on. Claude Code reads CLAUDE.md ahead of the prompt, and it imports `studio/CURRENT_TASK.md`:
  a launched session no longer rewrites that file at task start, done or pause (it carried the time and the task, so
  every session's context differed before the prompt). `STUDIO_CURRENT_TASK_FILE`: `auto` (hand-run sessions only, the
  default), `on` (every session, as before), `off`.

Turns and context come from Claude Code's stream-json log, read at each heartbeat. Other tools don't
report per-turn usage, so for them only the kickoff rule and the task boundary apply.

## The budget meter counts cache reads

Cache reads were 97% of the tokens in that run, and the meter ignored them: it saw 4.66M against
100M+, so `--budget 95%` could never trip. Now `npm run budget`, the supervisor's `--budget`, the
daily cap and `npm run budget` count input (with cache writes) + output + cache reads at
a weight: `STUDIO_CACHE_READ_WEIGHT` or `cacheReadWeight` in `studio/budget.json`, default 0.1. Each
tool's line names the models behind its counts: tokenizers differ by model family (roughly 10–30%), so
compare tokens within a model.

2.65.2: a session end also records its cache writes split by TTL (`meta.cacheWrite5m` / `cacheWrite1h`, when
Claude's result usage gives `cache_creation`) and the TTL the launcher asked for (`meta.cacheTtl`: 1h for the
Director and Producer, else 5m). A plain usage report from another tool counts cached tokens once: in the OpenAI
shapes (`prompt_tokens_details.cached_tokens`, `input_tokens_details.cached_tokens`, `cached_input_tokens`) they come
off the input and count as cache reads.

`studio:start --budget 50%` warns at start when no tool has a `--weekly` figure to pace against.

## The daily token cap has a default

`STUDIO_DAILY_TOKEN_CAP` defaulted to 0, no cap. Now empty means 50,000,000 counted tokens a day
(about 1.4x that whole overnight run, counted this way); set a number, or `off`. Past it no new agent
starts and router calls are refused; running sessions finish.

## Per-role models: a strong suggestion

Nothing is enforced. The suggestion (`.env.example`, `npm run models:check`):

| Role | Tier |
|---|---|
| builders, Producer | mid (e.g. claude-sonnet-*) |
| Director, planner, hard engine ports | top (e.g. claude-opus-*) |
| check-ins, summaries, QA play | cheap (e.g. claude-haiku-*, *-flash, glm-*) |
| reviewer | another model family |

When every role is set to the top tier (or, with nothing set, every session in the last day ran on
it), `npm run models:check` shows a warning: "Overpowered models on every task may not be efficient
and can weaken cross-family checks." The game dev clicks **I accept** (or runs
`npm run models:check -- --accept-top-tier <name>`); it stays hidden until the models change.

## The cheat sheet check (pre-approved tricks)

`studio/CHEATSHEET.md` lists tricks and tools, one line each: `- C-NN [tags] trick → link (licence)`.
Before a task is handed out, whoever assigns it runs `npm run cheatsheet -- attach <ID> --by <name>`:
up to 3 lines whose tags match the task's title (or `--tags`) are attached to its brief as
**pre-approved**. The agent may use them for that task without asking; the approval is recorded as a
`cheatsheet.preapproved` event (task, trick ids, approved_by). Anything not attached still follows the
normal approval rules (AGENTS.md section 5). `npm run cheatsheet -- match "<title>"` previews.

The sheet has a **director section** for planning, splitting, assigning and check-ins
(dependency-aware handout, size-3 split, one owner per lane, routing by tier). The Director and
Producer consult it when planning or queueing: `npm run cheatsheet -- match "<plan>" --for director`.
Those lines are never attached to a builder's task. The Director refreshes the sheet weekly from the
scout and keeps it under 150 lines.

## Since 2.29.2

The opt-in overnight watchdog shipped in 2.30a. 2.30d adds the rest: a failed hand-back starts the next
session one model tier up (`STUDIO_TIER_<TIER>_MODEL`, else suggested), builder tasks are size 3 at most
(`--size 4|5` queues a linked planner split first), and `task add` attaches up to 3 matching tricks as
pre-approved (logged; `STUDIO_AUTO_TRICKS=0` turns it off). See docs/AWAY-AND-ALERTS.md and the CHANGELOG.
