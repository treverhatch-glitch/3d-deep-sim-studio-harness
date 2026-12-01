# Measuring the crew (`npm run metrics`)

2.54.0. One row per task attempt, so time per task, tokens, retries and failures can be compared run to run
(planned update PU-02, with PU-03's failure labels). A script reading `.studio/events.jsonl`: no tokens, no model.

```bash
npm run metrics                                   # writes .studio/metrics/attempts.jsonl and attempts.csv
npm run metrics -- --since 2026-10-31T10:00:00Z   # only attempts started after this
npm run metrics -- --json                         # rows and summary as JSON
```

It reads the last 200,000 events, going on into the rolled log files when the current one is short (see
`docs/TELEMETRY.md`). Since 2.58.0 the log is sorted once and each attempt's events are found by binary search
on time (it used to rescan the whole log per attempt: 40,000 events took 53 s, now under a second; 200,000 take
a few seconds). The rows are the same as before.

## A row

| Field | Meaning |
| --- | --- |
| `task`, `attempt`, `retries` | the task, which claim of it this is, and how many claims came before |
| `agent`, `model`, `family` | who held it (the model from its session record) |
| `outcome` | done, handed-back, forced, dropped, shelved, session-ended, reclaimed, or open |
| `minutes` | wall time from the claim to the end |
| `agentMin` | working: the rest after the three below |
| `checksMin` | its own `npm run verify` runs |
| `personMin` | its questions to the game dev until answered, plus time the studio was stopped |
| `stalledMin` | heartbeat gaps over 5 min (launched agents only) and stalls the watchdog ended |
| `tokensIn`, `tokensOut`, `cacheRead`, `costUsdReported` | from the session that held it, shared by time between that session's attempts. The cost is the CLI's own estimate, not a bill: a subscription login isn't charged per session |
| `sessions`, `heartbeats` | sessions counted; whether the agent sent heartbeats (a chat bot claiming tasks itself doesn't) |
| `handBacks`, `notDone`, `rescues`, `reopened` | hand-backs, done-check refusals, rescues, and reopened after done |
| `failure` | a label for every attempt that didn't end done (below) |

## Failure labels (PU-03)

Assigned by fixed rules, in this order. The first six come from the MAST taxonomy of multi-agent failures
([arXiv 2503.13657](https://arxiv.org/abs/2503.13657)); the last four are ours.

| Label | When |
| --- | --- |
| `quota` | a usage or rate limit, or a budget stop on the tool |
| `repetition` | a burn/loop stall, or parked after repeated hand-backs |
| `lane-conflict` | lost the task lock or its lane to another agent |
| `verify-missing` | forced done, or "not done" for a missing verify |
| `no-stop` | over its task budget, or a refresh check left unanswered |
| `spec-ignored` | refused for scope, or a review said it missed the task |
| `env-harness` | the harness or the machine: a stopped studio, a flaky check, a merge refused, a stale session record |
| `premature-stop` | its session ended without a done or a hand-back |
| `verify-wrong` | done, then reopened |
| `unknown` | none matched. Aim to keep this under 15% |

## What was red at claim (PU-06)

`task start` writes `.studio/baseline/<task>.json`: the required checks that were red in the last full run, with
their failing test names. The done-check then fails a task only on checks that were green at claim or on new failing
tests. A check that was red with no test names to compare is excused with a note, so prefer checks that print them.

`npm run task -- trunk red --by <name> --why "<why>"` marks the game's trunk red (for example its GitHub CI).
While it's red only fix tasks start: a title starting Fix/Bug/Hotfix/Repair/Revert, or a `[fix]` or `[bug]` tag. `npm run task -- trunk green
--by <name>` ends it; `npm run task -- trunk` shows the state.

## Gate stats (2.79)

`npm run gates -- stats [--days 7] [--json]` counts, from the `gates.run` events of the last N days (full verifies only),
per gate in `studio/gates.json`: runs (the verifies it was in scope for: a lite studio counts the `lite` gates), times red
(`meta.failed`), the last red date, its average time (`meta.gateMs`, recorded since 2.79) and "never red in N days".
`harness-health --morning` prints the same table. It measures only; it switches nothing off.

## Telemetry (2.79)

Diagnostics nobody reads one event at a time are counted, not logged one by one: `gate.timeout_scaled`, `machine.sample`
and `prompt.prefix.volatile` keep a counter in `.studio/telemetry/<type>.json` and write one `<type>.summary` event per
hour (`STUDIO_TELEMETRY_HOUR_MIN`, 60) with the count, the top keys and the last one's facts. `STUDIO_TELEMETRY=full`
writes every occurrence again, for debugging.

2.79.1 trims more (the crew's 2.79.0 run: `agent.heartbeat` was 26% of 3,349 events in 7.75 h), switching each reader first:

| Type | Now | Reader |
|---|---|---|
| `futility.shadow` | hourly `futility.shadow.summary`; every one stays in `.studio/futility-log.jsonl` | the auto mode reads that file |
| `skill.follow` | per-model counter `.studio/skill-follow.json` + hourly `skill.follow.summary` | the scorecard sums the counter (and older per-session events) |
| `lock.kept`, `director.flow` "kept ..." | written on change (`.studio/emit-seen.json`; lock.kept again after 6 h; no 30-minute repeat) | busy.mjs reads `lock.kept` to carry a claim's owner |
| `task.overlap` | once per task and set of overlaps | next-board, plan-waves |
| `agent.agy_continue` | counted in the session end (`meta.followUps`, `nudges`) | none |
| `agent.heartbeat` | one event per session every `STUDIO_HEARTBEAT_EVENT_MIN` (10) minutes; the launcher still renews the claim and writes `lastBeat` every beat | metrics' stall gap follows `meta.everyMin` (a stall is a gap over 2.5 beats) |

`STUDIO_TELEMETRY=full` writes all of these per event again. Types still real events: `hotspot.overlap` (plan-waves; 2.80: one per file and set of lanes), `watch.report` (retro; 2.80: when
the words change, and at most hourly; 2.85: kept per report text, so two findings taking turns are not each "new" every pass;
`STUDIO_EVENT_REPEAT_MIN`, default 60, is how long a text already written is not written again). `hotspot.overlap` and `task.overlap`
are written once per file and set of lanes, and once per task and set of overlaps (state in `.studio/emit-seen.json`).

## The autonomy scorecard (2.64.0)

`npm run autonomy` rolls these attempts and the rest of the log up into how much the studio needs a person: hours
of supervisor running between unplanned person interventions, the hands-free land rate, forced and reopen rates,
hand-backs by the labels above, halt wait, gate catches, the owner's verdicts and tokens per landed task, with an
L2/L3 badge. See `docs/AUTONOMY.md`.

## Fields the frozen baseline reads (3.3)

`scripts/baseline.py` is the studio's frozen measuring script (`npm run baseline -- <folder with the .studio files>`; Python 3; never edited, its SHA-256 is checked by the self-test). `node scripts/check-event-names.mjs` fails when an event type it reads is no longer emitted in `harness/`. Events carry what it needs:
- `engine.land` has `meta.train` (null outside a train), `meta.round`, `meta.mode` (`batch`, `by-name`, `target`, `full`) and `meta.tests` (`all` or `skipped:<stage,...>`).
- `task.train.dropped` and `task.train.<engine>.dropped` have `meta.cause` (`land-red`, `rules`, `compile`, `conflict`, `empty`, `own-tests`, `precheck`, `target`, `infra`, `other`; the queue compile keeps `queue-compile`) and `meta.head`, the lane's head.
- When one actor acts for another (`decision`, `task.train.*.cancelled`, `task.train.hold`, `beta.use`, `delegation.used`, `approval.*`; also the web train's `cancelled` and `cancel_ended`, the owner's proxy shell) the event has `meta.actor` and `meta.onBehalfOf` (the owner's name, or null); the top-level `agent` is unchanged. A `beta.use` or `delegation.used` event and the `decision` of the same act share `meta.act`.
- `upgrade.merged` has `meta.duringTrain` (`why`, `trains`) when `--during-train --why "..."` took the update under a running train.
