# Heartbeat: when the overseer goes dark

A long-lived overseer session can end without telling anyone. The studio can watch named agents and say so.

Set it in `studio/game.json`. Nothing set: nothing is watched.

```json
"watch": { "heartbeats": [ { "name": "overseer", "staleMin": 20, "say": "Open a new overseer session and run: npm run heartbeat -- catch-up --as overseer" } ] }
```

- A beat is the newest event in the event log whose `agent` or `meta.by` is that name, or `npm run heartbeat -- beat --as <name> [--note "..."]`. The later one counts.
- The supervisor's watch pass checks every name. Silent for more than `staleMin` minutes: one notice, "<name> has been silent since HH:MM (N min). <say>", and an event `studio.heartbeat.stale`. A beat again: one notice, "<name> is back after N min", and `studio.heartbeat.back`. One notice per outage. A name never seen raises nothing.
- Notices go out with the Communicator. With no webhook set, you still get the events.
- `npm run heartbeat -- catch-up --as <name> [--since <ISO>]` prints one screen (at most 40 lines): tasks landed, hand-backs, reds, trains that ended, what is queued, asks and alerts, tasks parked by the breaker. `beat` prints it by itself when the last beat was older than `staleMin`.
- `npm run heartbeat -- status` shows each watched name, its last beat and its age.

State is in `.studio/heartbeat/` (`<name>.json` for explicit beats, `state.json` for open outages).

## Wake: the studio starts the dispatcher when something happens

A timer inside a session dies with the session. Give a watched name a `wake` and the supervisor starts a command for you.

```json
"watch": { "heartbeats": [ { "name": "overseer", "wake": { "run": "my-dispatch --state {state} --why {reason}", "on": ["landed", "red", "alert", "ask", "stale", "message"], "everyMin": 20, "minGapMin": 5 } } ] }
```

- The watch pass starts `run` (detached) when an event of a kind in `on` happened since the last wake, or when `everyMin` minutes passed with nothing. The defaults are the values above. Kinds: `landed` (a train landed), `red` (a train ran red or a lane was handed back), `alert`, `ask` (one opened), `stale` (the name went silent), `message` (an inbound message).
- Never more often than `minGapMin`. Never while the last wake command still runs. A wake needs a first look, so the first one comes after the first pass.
- `{state}` is a file with the catch-up text since the last wake (the same screen `catch-up` prints). `{reason}` is one word such as `landed+red` or `timer`.
- Events: `studio.heartbeat.wake` (reason, pid) and `studio.heartbeat.wake_failed` (the command could not start; one event, the pass goes on). `npm run heartbeat -- status` shows the last wake and why.
- The command is yours: the harness starts it and does not know what it launches. It runs with the supervisor's environment without the chat webhooks, and without `STUDIO_ROLE` and `STUDIO_TASK_PIN`. A session started this way is bound by exactly what the rules already give its name, and it signs nothing the owner has not granted to that name.
- No `wake`: nothing changes.

## Dispatcher watchdog: quiet between runs is not offline

A dispatcher is a watched name that runs on a schedule: one with a `wake` (its period is `wake.everyMin`), or the one
named in `studio/game.json` `"dispatcher": { "name": "<name>", "cronPeriodMin": 30 }` (its own schedule is outside the
studio; `cronPeriodMin` defaults to 30).

- Up to one period since its last beat it is quiet (ok while its run is alive); up to two periods it is late (no alert);
  past two periods it is offline: one `studio.heartbeat.stale` notice, as above. `staleMin` does not apply to it.
- A wake run that started after the last beat, had `minGapMin` (5) minutes to beat, and whose process is gone is
  offline at once.
- `"dispatcher": { "watchdog": false }`: every watched name uses the `staleMin` rule again.

