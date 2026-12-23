# Shared Improving Studio Memory (`studio/memory/`)

Inspired by the **Hermes Agent (Nous Research)** self-improving skill & memory architecture:
- **Raw append-only logs** stay in `.studio/events.jsonl` and `qa/reports/`; search them for the lines you need (they are too long to be useful read whole).
- **Distilled lessons** live in [`studio/memory/failures.md`](failures.md).
- Whenever a bug is fixed and verified, the agent appends a short 4-bullet entry (`What broke`, `Root cause`, `The fix that worked`, `How to avoid it next time`) to `failures.md`.
- Before starting a new task or running `node harness/prepare-brief.mjs`, agents read `studio/memory/failures.md` (and `studio/CURRENT_TASK.md`): the lessons are there in a few lines each; the logs behind a lesson are there when you need the detail.
