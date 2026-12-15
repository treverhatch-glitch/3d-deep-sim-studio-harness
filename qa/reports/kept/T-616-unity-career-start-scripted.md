# T-616: Unity career start against the Phase 1 close criteria (from a scripted run)

**This report comes from a scripted run, not hands-on play.** The tester did not drive the build. Every verdict below
comes from the captures and logs the T-609 driver wrote in a Unity Play Mode run (Slice.unity). No new build was made.

- Captures: `.studio/builds/202611112205-unity/unity-run/` (`02`…`07*.png`, `steps.json`, `steps.log`, `handoffs.log`)
- Start: career lean field, seed 1. Rules hash `e0dc99444ec4`. Ticks 0 to 35 (Day 0, 08:00 to 19:44). Wall time 67.5 s.
- Run result: not failed. All 7 steps ran. Step 01 (New Game) was not reached because Unity has no title screen.
- Scope: one seed, one focus (Passenger), Day 0 only. The close criteria ask for 3 seeds per focus over days 1 to 10,
  so this run cannot close Phase 1. It is a first read.
- Note on the captures: two captures were taken later than their step says. `04` is logged at 12:40, but the HUD
  clock in the picture reads 13:04, the same as `05`. `06` is logged at 19:20, but its HUD reads 19:44, the same as `07`.
  This is a driver timing issue, not a game bug. Read each picture by the HUD clock in it.

## Verdict per area

| Area | Verdict | Why |
| --- | --- | --- |
| Career start / field | green | Lean field loads: 1 strip, 2 stands, 1 hall, $73,000 (`02`) |
| Letters and signing | amber | The letter appears, auto-pauses and signs, but it shows no terms (`03`) |
| Turnaround / hand-off picture | red | The rules ran only fuel. The picture shows idle vehicles and a magenta figure (`04`, `05`, `handoffs.log`) |
| Money / fee posting | red | Cash changes 3 times and no feed line ever says why (`03`, `04`, `06`/`07`) |
| Departure | red | The flight sat about 5 h after boarding, and no line gives the reason (`handoffs.log` 13:51 to 18:56) |
| Emergency | amber | The divert card shows its fee and the exact block, but the game did not auto-pause (`06`) |

## Bible Phase 1 features (storyboard 1.1 to 1.14)

| # | Feature | Status | Capture / evidence |
| --- | --- | --- | --- |
| 1.1 | Title: New Game, focus cards | missing (Unity) | `steps.log` 01: "Unity has no title screen or New Game menu" |
| 1.2 | Starter field (career lean) | working | `02-career-start.png`: strip, taxiway, 2 stands, hall, road |
| 1.3 | First letter | broken (no terms) | `03-first-letter.png`, `03b-sign.png` |
| 1.4 | First landing and turnaround | broken (picture does not match the rules) | `04-first-flight-on-stand.png`, `05-handoffs.png`, `handoffs.log` |
| 1.5 | Fee posts | broken (posts silently) | `04` ($73,596) and `06`/`07` ($76,027); the feed only shows the two signing lines |
| 1.6 | Spot fuel card | not reached | No phone card in any capture; fuel ran straight away (`handoffs.log` 12:40) |
| 1.7 | Fuel runs dry | not reached | — |
| 1.8 | First staff roles | not reached | No staff panel in the right dock (Letters/Offer/Fees/Loans/Land/Hall/Fleet/Goals/Research) |
| 1.9 | Grace week | missing on the HUD | `02`: the cash chip reads "$73,000" with no grace-week line (close criterion 2) |
| 1.10 | Standing and Happiness | not reached | No airline card was opened |
| 1.11 | Emergency | working, but no auto-pause | `06-flight-leaves.png`: "Emergency call (divert)", fee $6,679, "Missing: no free stand" |
| 1.12 | Field Level 2 | not reached | No Field Level or XP shown on the HUD in any capture |
| 1.13 | Feels small (stand-hour cap) | not reached | — |
| 1.14 | Bankruptcy, first touch | not reached | Cash never went near 0 |

## Close criteria (review 2026-11-04-04-04) on this run

1. No forced tutorial, and a first tier-0 carrier signs by day 2: no tutorial was seen, and a carrier signed at Day 0,
   08:15. **But** the feed says "Alpine Swift (T2) signed" (`03b`). The Bible says the career start is tier 0 only, and
   the storyboard (1.12) says T2 letters wait for Lv3. This needs a check (bug 4).
2. Cash never negative: holds for Day 0. Grace week on the cash chip: **not shown** (`02`).
3. to 6.: not reached in one Day-0 run.
5. Every block names its reason: **fails** for the 5-hour departure hold (no line). It **passes** for the divert
   ("Missing: no free stand").

## The four questions

**(1) Which hand-offs the rules ran, and which the picture showed.**
The rules ran one service: fuel. `handoffs.log`: `[Day 0, 12:40 tick 16] fuel: - -> active (trk-2cscg1)` and
`[Day 0, 14:16 tick 20] fuel: active -> done`. `steps.log` 05: "services active: fuel; so far: fuel active". No bags,
catering, cleaning, water or pushback service has a line. The phases ran deboard (12:40), servicing (13:04), board (13:51).
At 13:04 the picture (`04`, `05`) shows a yellow fuel tanker behind the wing, a belt loader at the forward hold with a
**magenta** crew figure on it, a catering or service truck at the right, a tug or loader at the nose, a ground power
cart and a bus on the far apron. So the picture shows about five service vehicles at the aircraft, but the rules logged
only fuel. Either the other vehicles are parked set dressing doing no job, or their jobs run with no log line. Both
break the *Hand-off picture* pillar ("silent job completion"). Note: the log may record only the driver's tracked
service list. Pax deboard and board show as phases, and no walker or bus trip can be checked from the captures.

**(2) Whether the fee is shown to the player when it posts.**
No. Cash moves three times and the feed never says why:
- $73,000 to $72,652 (−$348) between `02` (08:00) and `03` (08:15), before anything was signed;
- $72,652 to $73,596 (+$944) between `03b` (08:15) and `04` (13:04), across the landing;
- $73,596 to $76,027 (+$2,431) between `05` (13:04) and `06`/`07` (19:44), across the turn (`steps.log` 07).
In every capture from `03b` to `07`, the feed panel at the bottom shows only "Alpine Swift (T2) signed. Flights hit the
timetable." and "Alpine Swift signed." The Fees tab (`07`) lists rates (Landing $8.0/t, Passenger $12.0/pax, parking,
fuel markup…) but no posted amounts. `steps.log` 07 says "new feed: Weather divert", but that line is not in the
feed panel in `06`/`07` either. It shows only as the phone card.

**(3) What the first letter tells the player before signing.**
Only this (`03-first-letter.png`): "Contract offer: Alpine Swift" / "Alpine Swift wants to fly here." and the buttons
Sign / Decline / Later / Negotiate. It shows no tier, aircraft type, flights per day or week, fees or revenue, term,
deadline, or stand-hour capacity line. The storyboard (1.3) wants a deadline, and 1.13 says "the letter shows a
capacity line". The player only learns the tier (T2) after signing, from the feed (`03b`). The top bar does explain
the auto-pause: "The rules paused the clock (a new letter or an emergency ask). Space, 1, 2 or 3 resumes."

**(4) Why the flight sat five hours after boarding.**
The captures do not say. That silence is itself the bug. `handoffs.log`: `phase board` at 13:51 (tick 19), fuel
`active -> done` at 14:16 (tick 20), then nothing until `phase pushback` at 18:56 (tick 33): 5 h 05 m in board.
Fuel was done 4 h 40 m before the push, so fuel is ruled out. No feed line, HUD chip or card names a hold (`06`/`07`
feed holds only the signing lines). In the web rules (`game/hatchfield/src/game/sim.ts:28338-28392`), a boarding flight
pushes only when all of these are true: `waitingOn.paxIn <= 0`; bags loaded (`posted.bagsLoad`); `outboundCartClear`;
`rampCall` not 'hold'; de-ice ok; the strip free (`departureMayEnterStrip`); and `bridgeClear`. Only fuel ran as a
service. So the likeliest holds are outbound bags (no bags hand-off was logged) or pax still coming from the hall.
The flight may then have been pushed by a timeout (`rampCall` is forced after `boardLimit + 80`). This is a reading
of the code, **not proven by the captures**. The next run's driver should log `waitingOn` and the `rampCall` result
for each board tick.

## Bugs

| # | Step | Track | Bug | Capture |
| --- | --- | --- | --- | --- |
| 1 | 04, 05 | engine:unity | Magenta (missing material) crew figure on the belt loader at stand 11,8 | `04` bottom-left, `05` centre-bottom |
| 2 | 04 to 07 | engine:unity | Fees post with no feed line: −$348 before signing, +$944 on landing, +$2,431 on the turn | `03`, `04`, `07`, `steps.log` 07 |
| 3 | 03 | engine:unity | First letter shows no terms (tier, aircraft, flights, fees, deadline, capacity line) | `03-first-letter.png` |
| 4 | 03b | (rules) | Career lean start signs "Alpine Swift (T2)" on Day 0; Bible says tier 0 only at career start, T2 waits for Lv3 | `03b-sign.png` |
| 5 | 05 to 06 | engine:unity | ALS101 sat 5 h 05 m in board (13:51 to 18:56) with fuel done at 14:16, and no reason shown | `handoffs.log`, `06` |
| 6 | 05 | engine:unity | Rules logged only fuel, but the picture shows belt loader, service truck, tug and bus at the stand: hand-off picture and rules disagree | `05`, `handoffs.log` |
| 7 | 06 | engine:unity | Divert card at 19:44 did not auto-pause the game (5x lit, no pause banner), and "Weather divert" never reached the feed | `06` vs `03` |

Filed as proposals for the Producer: bug 1 P-40, bug 2 P-46, bug 3 P-41, bug 4 P-42 (the harness defaulted it to
engine:unity; it may belong to the web rules), bug 5 P-43, bug 6 P-44, bug 7 P-45.

Not filed (driver, not game): captures `04` and `06` were taken about 24 game-minutes after their logged step.
