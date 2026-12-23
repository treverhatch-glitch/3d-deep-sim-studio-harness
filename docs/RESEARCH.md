# What research says, and what this harness does with it

Papers read for the rework of December 2026. The figures are the papers' own, on their tasks and models; none was measured on this harness.

| Finding | Here |
| --- | --- |
| HarnessTax (arXiv 2612.05657): in the harnesses it compares, sub-agents made a task cost about three times as much with no gain in solved tasks | One session, one task, no sub-agents. `AGENTS.md` says so. Pace starts at one builder |
| Where the Tokens Go (2612.11850): a stable beginning of the prompt saves about 21% of the cost, short digests of test output about 19%, fewer tool calls 8 to 18%, together about half | The launch prompt starts with the text that is the same for every session of a role (`promptParts`), and a check fails when always-loaded text grows. A gate's failure is cut to 8,000 characters, with the whole output in a file. `map -- find` answers in one call |
| Termination Lag (2611.14960): agents go on after they are finished or can no longer finish | Limits for silence, time, turns, sessions, tokens and dollars. `task done` ends the work, `impossible` is an accepted answer, and a task that keeps failing waits longer each time |
| Reward hacking spreads between agents (2610.12822): agents that see a check bypassed bypass checks themselves | The judge comes from the main branch, never from the branch it judges. Weakened tests, skipped hooks and moved recordings are looked for. Hidden cases are kept outside every copy. A pitfall is read by others only after somebody accepted it |

| Evaluating AGENTS.md: files of instructions did not make agents solve more in general, and cost over 20% more | The lite rules are the start. Whether even they pay for themselves is what the benchmark asks |
| UnityBench-Mini3D: cost varied about 60 times between models and the score at most 3 times; setting up scenes was the weakest skill | Kits come with their scene built in code; the benchmark counts what an accepted task cost |

## The benchmark

`node scripts/bench.mjs` measures this harness on itself: twenty Unity tasks on the three kits (bugs, rules, saves, levels, numbers, a colour), each with
hidden milestones that no session is shown. A task is accepted when every one is met: its hidden tests, the tests that were there, pure
rules, no test that asks less than before, and a game still won on eight seeds. No model judges.

```
node scripts/bench.mjs check                                             every task: untouched not accepted, solved accepted
node scripts/bench.mjs run --arms lite,full,minimal,none --max-usd 40 --by <you>
node scripts/bench.mjs report
```

An arm (`qa/bench/arms.json`) changes one thing: the instructions (AGENTS.md, lite, four lines, none), every tool or few, short answers, few turns; or name
another model with `--model`. Every arm does the same task before the next one starts. The report gives the cost of an accepted task, the
cheapest arm for easy, middle and hard ones, and calls a difference one only when chance does not explain it (a sign test over the
pairs): below six tasks that differ it never does.

**No model has run it yet.** It spends money, so a person starts it and names the most it may cost. Until then nothing here is measured, and the
questions stay open: whether the instructions, the error memory and a second reviewer pay for themselves.
