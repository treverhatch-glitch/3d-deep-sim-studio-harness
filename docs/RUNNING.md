# Running the studio by itself

```
npm run preflight -- --fix            is everything ready; mends what it can
npm run studio -- start --hours 8     or --until 07:00
npm run status                        what goes on, what needs you, what today cost
npm run studio -- pause --by <name>   stops every agent now; their work is kept. resume starts again
```

One loop runs the studio (`harness/loop.mjs`). It is a plain program: it uses no model and no tokens. Once a minute it ends sessions that died, starts a
merge train if work is queued, and gives the most urgent ready task to a new session. With no task left it wakes the Producer, at most every half hour and
only after something changed. `npm run studio -- install` starts the loop at login.

## Sessions

A session is one agent, one role, one task. `harness/session.mjs` starts it, watches it and ends it:

- it ends after 20 minutes without output (30 for planners) or 180 minutes in all;
- a task gets at most 6 sessions, 20 million tokens and $15 (`studio/budget.json` `"task"`), then it waits for a person;
- a task whose session ended without closing it waits longer each time, and other tasks go first;
- three sessions in a row that end at once stop the loop: something is broken, and more sessions would only cost money.

`npm run agent -- start builder --task T-12` starts one by hand, `npm run agent -- logs <name>` shows it, `npm run agent -- stop <name>` ends it.

## How much at once

| Pace | Builders at once | Agents at most |
| --- | --- | --- |
| careful | 1 | 2 |
| steady | 2 | 4 |
| fast | 5 | 7 |

`npm run settings -- pace steady --by <name>`. Start with careful: more agents cost more and do not make a small game better (docs/RESEARCH.md).
`npm run settings -- scope lite|full --by <name>` chooses the gates and rules of a small or a large game.

## Money

A day's work may cost $25 and 50 million tokens (`STUDIO_DAILY_USD`, `STUDIO_DAILY_TOKEN_CAP`, or `dayUsd` and `dayTokens` in `studio/budget.json`). At the
limit nothing new starts. Costs are what the tools reported; for a tool that reports none, the price list in `studio/prices.json` is used. Paid pictures,
sounds and models from generators are written down in `.studio/paid.jsonl` and count too.

## The computer

A Unity editor, a full verify, a 3D tool and a measured play session each fill a computer. They go through one door (`harness/heavy.mjs`) that lets one of a
kind in when there is memory for it. `npm run studio -- heavy list` shows who is in. `studio/game.json` `"heavy"` changes the limits. Nothing new starts under
10 GB of free disk. `npm run studio -- clean --apply` removes what ended work left behind; it never touches a copy with work in it.

## Being told

Set `STUDIO_REPORT_WEBHOOK` in `.env` to a Discord or Slack address. It gets an alert when something waits for you and one report a day.
