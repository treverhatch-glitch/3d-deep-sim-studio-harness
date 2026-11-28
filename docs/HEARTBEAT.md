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
