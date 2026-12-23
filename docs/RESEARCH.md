# What research says, and what this harness does with it

Papers read for the rework of December 2026. The figures are the papers' own, on their tasks and models; none was measured on this harness.

| Finding | Here |
| --- | --- |
| HarnessTax (arXiv 2612.05657): in the harnesses it compares, sub-agents made a task cost about three times as much with no gain in solved tasks | One session, one task, no sub-agents. `AGENTS.md` says so. Pace starts at one builder |
| Where the Tokens Go (2612.11850): a stable beginning of the prompt saves about 21% of the cost, short digests of test output about 19%, fewer tool calls 8 to 18%, together about half | The launch prompt starts with the text that is the same for every session of a role (`promptParts`), and a check fails when always-loaded text grows. A gate's failure is cut to 8,000 characters, with the whole output in a file. `map -- find` answers in one call |
| Termination Lag (2611.14960): agents go on after they are finished or can no longer finish | Limits for silence, time, turns, sessions, tokens and dollars. `task done` ends the work, `impossible` is an accepted answer, and a task that keeps failing waits longer each time |
| Reward hacking spreads between agents (2610.12822): agents that see a check bypassed bypass checks themselves | The judge comes from the main branch, never from the branch it judges. Weakened tests, skipped hooks and moved recordings are looked for. Hidden cases are kept outside every copy. A pitfall is read by others only after somebody accepted it |

What these papers don't settle, and the benchmark of wave 3 has to: whether the error memory helps, whether a second reviewer finds enough to pay for itself,
and what the takes of `npm run takes` add.
