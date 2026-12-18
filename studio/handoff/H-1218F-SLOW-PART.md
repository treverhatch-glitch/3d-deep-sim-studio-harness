# H-1218f: one slow part no longer turns a train into 2.5 hours

For Patch and Hatch. Written 18 Dec 2026 from Patch's report of 13:10 ICT and the PC's own logs (read-only copies of
`.studio/train/runs/20261218-011822-14540.out.log`, `20261218-051937-32372.out.log`,
`.studio/engine/unity-rules.json` and `.studio/engine-ram.json`). Nothing was written to the PC's `.studio/`.

## What the logs say (measured)

| Fact | Train 011822 | Train 051937 |
|---|---|---|
| Parts of the rules check | 82, up to 24 at once | 82, up to 24 at once |
| Parts green | 81 | 81 |
| The part cut off | `Career & !CareerPlaythrough` after 1797 s | the same part after 1873 s |
| The limit | 30.38 min = 1.5 x the longest full pass (20.25) | 31.65 min = 1.5 x 21.1 |
| Verdict | none: "judges no lane" | none |
| Land run told the rules are green | no | no |

The part's five recorded runs before this are 561, 641, 848, 1105 and 831 s: a median of 831 s (13.9 min). The check's
longest part by its usual time is another one (the `Slice|E|F|G` shard, median 1241 s, 20.7 min). The six full passes
on record took 17.8 to 21.1 min. Patch's reading is right: the limit was a setting, and the 2 hours were the program's
reaction to it.

## What changed in the program

| Item | Before | Now | Off switch |
|---|---|---|---|
| **A** one part times out | the whole check ends "timed out, judges no lane" | the green parts are kept; the unfinished part runs once more alone, with its own limit; the check gives its verdict | `rules.limits.finish: false` |
| **B** the land run after it | runs every rules test itself, one group after another | gets the ordinary rules green (`STUDIO_RULES_GREEN=1`) because the check now has a verdict, so it skips its own rules stage as on any green train | the same |
| **C** a timeout with no verdict | one log line | an alert: signal `rules_timeout`, posted at once by the Communicator, tagged for the orchestrator, with the land run's extra minutes from this studio's own land runs | none |
| **D** the automatic limit | 1.5 x the longest full pass, blind to load | the larger of that and 3 x the usual time of the longest part, times the machine's load factor now (1 to 3), at most 120 min | `rules.limits.load: false`, `poleTimes: 0` |

All of it lives in two new files, `harness/rules-limits.mjs` and `harness/rules-finish.mjs`; `harness/engine-rules.mjs`
calls them. `engines.<x>.rules.limits: false` turns everything here off. `docs/ENGINE-TRACKS.md` has the section "A
rules check that runs out of time".

**Why B needs no change in the game's land script.** The report proposed handing the script a list of green parts. The
harness can do the same work itself and sooner: it already has the checkout, the 81 results and the runner, so it
finishes the one open part and the script hears what it already understands. `tools/land/land-unity.ps1` is untouched.
A partial-green hint for the script is only worth adding for the case where the second run times out too; that case is
now an alert, and it is on the list below.

## The numbers for this studio (modelled from the record, not measured live)

- **The limit.** With no `timeoutMin` set, the 18 Dec record gives 3 x 20.7 = 62 min on a quiet machine, and up to 120
  min when the load factor is 2 or more. Patch's `timeoutMin: 55` is close to what the program now picks by itself.
- **The second run.** For the part that was cut off: 2 x 13.9 = 27.7 min, alone. Its usual 14 min alone suggests it
  ends well inside that, but nobody has run it alone under a 4-builder load yet.
- **The alert's extra minutes.** From the land runs on record (whole runs that ended by themselves): 126.9 min with
  the script's own rules tests against a median of 31.9 min without, so the alert would have said "about +95 min".
- **A new game.** With nothing on record the limit stays the default 30 min and nothing is scaled until a part has a
  usual time or the machine is busy. The same code gives a 3-minute suite and a 20-minute suite different limits.

## Signals

| Signal | When | Facts |
|---|---|---|
| `rules_limit` | the run's limit was raised over the suite's own | `engine`, `train`, `baseMin`, `min`, `load`, `pole`, `why` |
| `rules_finish_run` | unfinished parts ran once more | `parts`, `firstSeconds`, `usual`, `limitMin`, `wholeMin`, `result` (`pass`, `red`, `timeout`), `seconds`, `kept` |
| `rules_timeout` | a check ended without a verdict | `train`, `parts`, `timeoutMin`, `extraMin`, `kept`, `total`, `notRun`, `again` |

## Checks (red before, green now)

`qa/selftest-qw-slow-part.mjs` (18 checks) and `qa/selftest-qw-slow-wired.mjs` (6 checks). The replay
(`studio/handoff/replay/slow-part-1218.json`) feeds both real checks of 18 Dec through the new code with a stand-in for
the second run; two checks run the real parts runner on stand-in programs; six run the real rules gate in a stand-in
engine repo, one of them through the Communicator's alert list.

## "Done when", item by item

| Patch's line | State |
|---|---|
| A train in which one part times out still gives a verdict after a single-part retry; the land skips dotnet | Done in the program and proved on stand-ins and the replay. Not yet seen on a live train. |
| A timeout posts an alert | Done; needs the Communicator's webhook, as every alert does. |
| Under a 4-builder load a 12-lane train finishes in 60 to 75 min, measured on this rig | **Not measured.** Only the rig can say. The signals above are what to read after the next busy train. |
| Patch can remove the local `timeoutMin: 55` | After one busy train shows `rules_limit` picking 55 or more by itself, or a `rules_finish_run` with `result: pass`. Until then leave it: a set number stands and costs nothing. |

## Not done, and why

- **Pausing builders' own test runs during the train's check** (the second half of D). Builders start `dotnet test`
  themselves; the harness does not launch or see those runs, so it cannot hold them. It reads their effect instead (a
  busy CPU raises the limit, and a part they slow down is finished alone).
- **E, splitting the long part by fixture class.** The mechanism exists (`engines.unity.rules.times`, then
  `npm run engine -- rules --plan` proposes the split). It needs the test command to write a per-test result file and
  the key to name it; both are the game's settings in `studio/game.json`, which is Patch's and the owner's to change.
  The train's own log line of 18 Dec already asks for it.
- **A partial-green hint for the land script**, for a check whose second run times out too. It needs a new contract
  line and a change in `tools/land/land-unity.ps1` (the game's repository). Worth doing only if `rules_timeout` with
  `again: true` shows up in practice.
- **Other fixed limits.** The compile check's limit (`compileTimeoutMin`, 10 by default) and the land run's
  (`timeoutMin`) are still plain numbers a studio sets. They were not part of this report and are unchanged.

## Found on the way

- The Quick Wins signal `stale_lane_rebased` carried the lane's age in hours (`ageH`). An age moves with the clock, so
  two runs of the same batch wrote different facts, and an older check that compares two runs (`3.40 (s3, s4)`)
  failed once on Windows when they fell either side of a tenth of an hour. The signal now carries `since` (when the
  lane was queued) and no age. The check in `qw-shaping` that pinned `ageH` pins `since` instead.

