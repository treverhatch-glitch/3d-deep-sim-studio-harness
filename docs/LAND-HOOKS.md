# Studio commands after a landing (`engines.<x>.onLanded`)

A studio script can count or record every landing. Nothing is configured: nothing runs.

```json
"engines": { "unity": { "onLanded": [ { "name": "score", "run": "my-score {train} {tasks} {from} {to}", "timeoutMin": 2 } ] } }
```

- After every landing of that engine's train, each hook runs, one after another, in a detached process. The train does not wait for it.
- `{train}` is the train id. `{tasks}` is a file with one line per landed task: its id and title. `{from}` and `{to}` are the target's commits before and after.
- No build is needed and no path has to match (this is not `afterLand`).
- It runs as the supervisor's wake command does: no chat webhooks, no `STUDIO_ROLE`, no `STUDIO_TASK_PIN`.
- Each run is one event: `engine.onlanded.done` or `engine.onlanded.failed`. A hook that fails, cannot start or runs past `timeoutMin` (default 2) is ended and recorded. The landing is never changed.
- Output goes to `.studio/engine/<x>-on-landed/<train>/<name>.log`.
