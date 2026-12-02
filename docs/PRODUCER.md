# Producer Checklist

- Assign non-overlapping file sets when multiple agents are active.
- Use the cheap-model prepare step for long histories or messy context.
- Go straight to a strong model for short, already-clear tasks.
- After 3 failed fix attempts on the same bug, escalate to a stronger model or a human.
- Enforce the concurrent work rule: only one agent edits a given file at a time.

## Starting a session

`npm run handoff` prints the briefing and saves it to `.studio/briefs/producer.md`: the plan, the
last log entries, decisions, what needs you first (forced checks, escalations, red gates), the
queue with who holds each task, claims, gate and playtest results, the last failing seed, open
bugs, sign-offs waiting on a person, lessons, meetings, and who did what in the last 24 hours.
It reads files only, so it costs no tokens and works the same for any model.

## Switching Producers

The role can move between models and tools (Grok, Claude, Hermes, Cursor, a person). The new
Producer gets no chat history, so everything it needs must already be in files:

| What a new Producer needs | Where it lives |
| --- | --- |
| The goal, current phase and milestones | `studio/PLAN.md` |
| Why things were decided | `studio/producer/LOG.md`, `studio/decisions/`, `studio/meetings/` |
| What to read and in what order | `studio/MASTER.md` |
| The current state | `npm run handoff` |

Outgoing Producer: `node harness/handoff.mjs note "Handing over: …"` with what you were in the
middle of. Incoming Producer: run the handoff, read the plan and the newest log entries, clear
"Needs you first", then write your first note.

## Lessons that shape the plan (2.61)

`npm run handoff` opens with "Constraints from past failures": the top lessons, repeated failures, accepted causes and
accepted retro suggestions, each with its source id. Cut the next tasks around them (a check task first for a repeated
one; keep a lane that would trip one apart). Agents' pitfalls wait for you under "Needs you first":
`npm run pitfall -- proposed`, then `npm run pitfall -- accept PP-3 --by <you> --scope builder` or `reject`. Details:
[MEMORY.md](MEMORY.md) section 4.

## What reaches you, and what doesn't

The Producer is the most expensive seat, so only decisions should reach it:

| Who handles it | What |
| --- | --- |
| The router (automatic) | A provider or key runs out mid-call: fails over to the next one |
| The watcher (`npm run watch`, a script) | Claims that expired: work goes back to the queue with a note. Silent agents, unclaimed handed-back work and provider outages: one `Watch:` task for you |
| The agent itself | Handing a task back with `task pause --note` when it runs out or is swapped |
| You, the Producer | `Watch:` and `Check forced done` tasks, the plan, who does what next |
| The person | Design, balance, releases, anything that can't be undone |

## No wake for what you cannot clear (3.40)

The "nothing can start" wake is skipped when every open builder task is parked, held (by the owner, a time block or a cooldown), queued
for or riding a train, or waiting only for such a task: nothing a planning session can change. The watchdog records one
`line.producer_wake_skipped` event per hour with the counts per state. One task you could unblock (a brief missing, a task to split, a
dependency that is itself startable) and the wake goes out as before.

## Decisions that need several roles

Ask each role (`node harness/event.mjs --type agent.ask --agent <you> --to <role> --msg "…"`) and record what was
decided and why with `node harness/handoff.mjs note "what, why, next"`. (2.80: meetings went with the War Room.)

