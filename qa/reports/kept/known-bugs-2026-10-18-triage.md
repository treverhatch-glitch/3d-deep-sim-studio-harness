# Hatchfield known bugs (playtest 2026-10-18): triage against current code

Task T-014. Source: `game/hatchfield/docs/playtest/PLAYTEST_2026-10-18.md` (104 bugs, written against upstream main a5df0c17). Checked on 2026-11-01 against lane `opus-1` at 6c3a5dd.

## How this was checked

- **What changed since the playtest.** Upstream (`studio-hatchfield-game`), a5df0c17..5ffd051a has one code commit, b11edc52 (photo skins, render only). The studio then adopted 5ffd051a and synced ff88183b and 4b78628f. Those syncs brought the seeded dice (`simRng.ts`, `Math.random` swapped for `simRandom` in sim/guests/pax), the replay tools and the `?noRender=1` test mode. Studio commits added bankruptcy (T-027/T-035/T-036: `game/bankruptcy*.ts`, `ui/RescueSheet.tsx`, `ui/bankruptcyUi.ts`) and split InteriorView (T-032, behaviour unchanged). Nothing else in `src/` changed. So any bug outside those areas is still there unless the code says otherwise. Every row below was checked at its cited cause in today's code. Line numbers are today's, not the playtest's.
- **Runtime probe.** A throwaway vitest file outside the repo (scratchpad, not committed) played R0 through the real `Game` API: Standard difficulty, seed 7, `buyLand('city')`, `buildStarterKit()`, the offer accepted every 30 sim-s, no auto fuel buys, 8 game days at 0.25 s ticks. It printed:
  - **Cash:** $73,000 after the plot, **$25,000 after the kit** (same as the playtest). Day 1 $42,836, then down every day to Day 8 $27,510.
  - **Daily charges:** before the plot, payroll $2,361 + levy $140. After the plot, $2,724/day. After the kit, **$5,527/day**. Both match the playtest exactly.
  - **Flights and timetable:** `flightsDone` = 1 on every day while schedule `done` rose 1→8. Day 8 had **23 scheduled**. `paxPerDay` was 0 on 7 of 8 days.
  - **Fuel:** tank 0 L from Day 1. 30 "no fuel" groundings/cancellations, 17 spot offers expired.
  - **Letters and emergencies:** 8× "Alpine Swift contract letter expired unread". 13 emergency misses ("Missed — no answer").
  - **Ops news:** 6 curfew holds, 33 apron-jam news lines (one says "~3438s"), 4 claim jams ("97 bag units … hall holds 88").
  - **Runway alert:** `runway-capacity` raised on Days 1–4.
  - **Save and load (Day 3):** guests 22→0, people 14→0, `incomeRate` 766→0.
  - **Guests:** 130 hall guests stalled ≥20 s on "On the way to the doors".
  - **Turnaround:** in 425 of 568 samples taken after deboard, `waitingOn.paxOut` was still > 0. In 27 of 35 samples at pushback/taxi_out, `bagsLoad` was still waiting.
  - **Commute:** "Access road", road reaches the edge, **22 % no-show**.
- Visual-only bugs are **VISUAL-UNITY** by owner decision (re-judged in Unity HDRP). P1-28 is tagged Functional in the doc, but all it changes is mesh scale, so it is marked VISUAL-UNITY too.

## Summary

| Priority | GONE | OPEN | COVERED | VISUAL-UNITY | UNSURE | Total |
| --- | ---: | ---: | ---: | ---: | ---: | ---: |
| P0 | 0 | 7 | 3 | 2 | 0 | 12 |
| P1 | 0 | 27 | 0 | 7 | 1 | 35 |
| P2 | 0 | 12 | 0 | 36 | 1 | 49 |
| P3 | 0 | 7 | 0 | 0 | 1 | 8 |
| **All** | **0** | **53** | **3** | **45** | **3** | **104** |

No bug is GONE: none of the code changed since the playtest touches a cited cause. The probe reproduced the playtest's long-run numbers almost exactly. COVERED = P0-05/P0-06/P0-07, by T-031 (auto-pause on contracts/emergencies) and T-038 (letter deadlines pause while unread). Each still leaves a small piece of work, listed in Batch 7. T-039 (stand-hours cap) and bankruptcy each cover part of P0-04 and P0-10, which stay OPEN because their main cause is elsewhere.

## Per-bug status

Size = suggested fix size today (S/M/L). Kind = functional (F) or visual (V), after triage.

| ID | Title | Pri | Status | Evidence / location (today) | Size | Kind |
| --- | --- | --- | --- | --- | --- | --- |
| P0-01 | Hall items charged and "placed" but never appear | P0 | OPEN | `game/sim.ts:15913-15999` commitHallItem still pushes to legacy `fit.items`, charges at :15949, and adds a v2 fitting only if `takeFittingSocket` finds a socket (:15966-15988) | L | F |
| P0-02 | Hall fills after ~35 items ("Cell is full") | P0 | OPEN | `game/terminal.ts:50-53` GRID_C=8/GRID_R=5/HALL_W=48/HALL_D=32, used by `hallPlacement` → `placementCheck` (`sim.ts:15890-15900`) | L | F |
| P0-03 | Starter kit runs the fuel farm dry | P0 | OPEN | Probe: tank 0 L from Day 1, 30 no-fuel cancels. No auto refill: `sim.ts:16896-16922` spot offer just expires; the low-fuel advice at :15143 says "a tanker rolls", but nothing does | M | F |
| P0-04 | Timetable backlog, ~1 flight/day | P0 | PARTLY FIXED (T-067, 1c27c7e): backlog fixed. The opening bank counted only slots inside the opening and booked 20+ slots days ahead; now open slots stay 4-7 (was 28, 4,780 s ahead). Throughput is 4.29 movements/day on seed 7 (was 4.00), not 15: one strip starts at most 12 a day, the curfew keeps arrivals to daylight, and the kit stands hold an aircraft 65-100 s (P1-04 timing, Hatch). Test failed before: `src/game/timetableSoak.test.ts` › turns the starter bank every day without a growing backlog; `src/game/timetableAlerts.test.ts` › keeps the opening bank to its cap | Probe: done 1/day, 23 scheduled on Day 8. T-039 (booking cap) covers only the backlog growth. Throughput depends on P0-03, P1-02, P1-04 and P1-19 | M | F |
| P0-05 | Contract letters hidden in the closed Phone, expire unread | P0 | COVERED | T-038 (deadline pauses while unread) + T-031 (auto-pause). Still left after them: copy "open it on the left" `sim.ts:17674`; desktop stack keeps only crash/fuel-out/fire `phone/logic.ts:89-102`, `ui/Hud.tsx:835-838` | S | F |
| P0-06 | Offers expire in <30 sim-s at 3x/5x | P0 | COVERED | T-031 (auto-pause on new contract) + T-038 (no expiry while unread). Probe still shows 8× expired unread today | S | F |
| P0-07 | Emergency asks fail and fine with no visible card | P0 | COVERED | T-031 (auto-pause on emergencies). Still left: emergency is not a screen interrupt (`phone/logic.ts:89`). Some misses come from "fuel farm empty"/"no free stand", which is P0-03 | S | F |
| P0-08 | Runway red ghost with no reason, then "Need a clear plot" | P0 | OPEN | `sim.ts:23886-23893` placementGhostReason only calls placementBlockReason. The bounds/grass/cellsBlocked check lives only in `ghostReady` (:23929-23933) and `placeRunway` (:22570-22583) | S | F |
| P0-09 | No way to extend or upgrade a runway | P0 | FIXED (T-056, 89f3c72): runway card Extend +2 / Upgrade; Extend stops at its class (tunable). Test failed before: `src/build/runwayWorks.test.ts` › P0-09 extend a runway / upgrade a runway; `runwayQueue.test.ts` › P0-09 runway card opens from the map | No extend/upgrade path anywhere (`rg extendRunway\|upgradeRunway` = 0). Runways only come from `prefabRunway` stamps (`sim.ts:22531`) | M | F |
| P0-10 | Starter economy broke by Day 3 | P0 | OPEN | Probe (Standard): $25k after the kit, charges $5,527/day, cash falls every day (Day 1 $42.8k → Day 8 $27.5k), with ~1 flight/day. Bankruptcy (T-027) adds warning, grace and rescues but no starter retune and no cash-runway days before critical | M | F |
| P0-11 | Passengers walk in place | P0 | VISUAL-UNITY | Animation state from thought text (`render/world/guestActors.ts`). Visual only | S | V |
| P0-12 | Security lanes overlap and spill into toilets | P0 | VISUAL-UNITY | Prop size vs footprint (`render/terminalProps/props.ts` securityLane). Visual only | M | V |
| P1-01 | Card shows Deboard and Board "11 still moving" together | P1 | FIXED (T-057, 30bee78). Test failed before: `src/ui/inspector/flightCardPhase.test.ts` › P1-01 cases | `ui/inspector/flightCard.ts:78-87` countProgress ignores phase. Probe: paxOut > 0 in 425 of 568 samples after deboard | S | F |
| P1-02 | Pushback with outbound bags not loaded | P1 | FIXED (T-057, 30bee78): bag flags settle after pushback; no timing change. Test failed before: `tests/sim/turnaroundBatch6.test.ts` › P1-02 + P1-17 (seeded sim); `flightCardPhase.test.ts` › P1-02 | Probe: bagsLoad still waiting in 27 of 35 samples at pushback/taxi_out. `sim.ts:9279-9317` settleOutboundBags, :26903 re-arms waitingOn.bagsLoad on a load mission. An offload news line exists ("left 36 bags behind") but the flags stay set | S | F |
| P1-03 | Old rotation's walkers decrement the new rotation's counters | P1 | FIXED (T-057, 30bee78): walkers carry a rotation tag. Test failed before: `tests/sim/turnaroundBatch6.test.ts` › P1-03 cases (seeded sim) | `sim.ts:28972` walker → flight by `flightId` only. Decrement at :28987 has no rotation/scheduleId check | S | F |
| P1-04 | Apron walkers too slow; deboard always times out | P1 | OPEN | Deboard ends on timeout `sim.ts:28330-28336` (16×pace for walk). Probe paxOut-frozen numbers confirm. Changes timing, so it needs Trever's sign-off | M | F |
| P1-05 | Below 20 fps game time slows (5x is not 5x) | P1 | OPEN | `App.tsx:377` and `ui/Field.tsx:142` still clamp `dt = Math.min(0.05, …)`. No accumulator. Changes timing, so it needs Trever's sign-off | M | F |
| P1-06 | Security/kit items jump to the next free socket | P1 | OPEN | `sim.ts:15926-15948` uses `takeFittingSocket` and ignores the click (c, r) | M | F |
| P1-07 | Hall hover/pick uses legacy 48×32 m bounds | P1 | OPEN | Moved by T-032 to `render/interior/buildHover.ts:33` (`onHall` vs HALL_W/HALL_D) and :87; also `InteriorView.ts:605-609` | S | F |
| P1-08 | Loading a save empties hall and apron of people | P1 | OPEN | Probe: guests 22→0, people 14→0, incomeRate 766→0. `persist()` at `sim.ts:7694` has no hallGuests/people/econHist | M | F |
| P1-09 | Clearance shoulder leaves narrow bands for a 2nd runway | P1 | OPEN | Unchanged clearance rule `game/worldRules.ts:302`. No clearance overlay | S | F |
| P1-10 | Locked tools show a clean ghost | P1 | OPEN | `sim.ts:23916` "Geometry only — cash and unlocks do not tint the ghost". The lock is checked only on click (`placeRunway` :22533-22546 etc.) | S | F |
| P1-11 | Belt tool silently does nothing | P1 | OPEN | Tool `belt` is still in the Tool union (`game/types.ts:133`) with no handler in `clickTile`. It is not in BUILD_MENUS (`ui/nav/taxonomy.test.ts:90`), so only `__hatch` can reach it. Fix: drop the tool or return a reason | S | F |
| P1-12 | Kit tower can be bulldozed, never rebuilt | P1 | OPEN | `clearTile` (`sim.ts:22434`) has no tower guard. Tower is gated on research `airfield-5` (`research/links.ts:13`) | S | F |
| P1-13 | Bulldozing one runway tile leaves a working broken strip | P1 | FIXED (T-056, 89f3c72): whole-strip bulldoze, two-click confirm (8 s window, tunable), 40% refund. Test failed before: `src/build/runwayBulldoze.test.ts` › P1-13 bulldozing a runway takes the whole strip, with a confirm | `sim.ts:22476-22480` per-tile clear with a per-tile runway refund (`refundFor` :22089-22096) | S | F |
| P1-14 | Bulldoze has no confirm and no news | P1 | OPEN | `sim.ts:22434-22500` clearTile credits a refund and emits, with no news and no confirm | S | F |
| P1-15 | Guests stall at claim/exit | P1 | OPEN | Probe: 130 guests frozen ≥20 s on "On the way to the doors". `game/guests.ts` hall nav has no stuck watchdog | M | F |
| P1-16 | Hall goes empty while a flight deboards | P1 | OPEN | Probe: hall empty in 4 of 255 deboard samples (milder than the playtest). Hall seeding still not tied to walkers reaching the door | M | F |
| P1-17 | flightsDone = 1 while 6 done; paxPerDay = 0 | P1 | FIXED (T-057, 30bee78): fuel-cancelled slots no longer count as done. flightsDone still counts medevac departures (design call for Hatch). Test failed before: `tests/sim/turnaroundBatch6.test.ts` › P1-17 a flight cancelled for fuel while inbound leaves its slot cancelled | Probe: flightsDone 1 vs schedule done 8, paxPerDay 0 on 7 of 8 days. Increments only at takeoff→gone (`sim.ts:25180`, :28634); day close at :8640 | S | F |
| P1-18 | Apron jam alert spams with ≤2 aircraft | P1 | FIXED (T-067, 1c27c7e): jam news and HUD line read aircraft held on the taxiway (ground control), whole seconds, 120 s cool-down; walker crawl no longer counts. Test failed before: `src/game/timetableAlerts.test.ts` › posts no jam news from walker crawl seconds; `timetableSoak.test.ts` › raises no false runway, jam or claim alarms | Probe: 33 lines, one "~3438s". `sim.ts:28108-28118` uses congWasteAcc (walk/taxi crawl) with a 40 s cool-down | S | F |
| P1-19 | Flights booked into curfew, then held | P1 | FIXED (T-067, 1c27c7e): passenger arrivals booked out of the curfew band until Night bank (`BOOK_INTO_CURFEW`, Hatch to confirm); the hold skips arrivals that land after dawn. A slot delayed into the dark can still be held (5 in the 8-day soak). Test failed before: `src/game/timetableAlerts.test.ts` › books no passenger arrival into the night curfew / does not hold a dawn arrival for the curfew | Probe: 6 holds. Hold at `sim.ts:18734`. Booking does not filter curfew | S | F |
| P1-20 | Claim jams on the kit hall | P1 | FIXED (T-067, 1c27c7e): a prefab claim runs two belt rounds (`PREFAB_CLAIM_ROUNDS`, Hatch to confirm), so the 88-unit kit belt presents a full A321 (165). Test failed before: `src/game/timetableAlerts.test.ts` › presents a full A321 load on the starter claim | Probe: 4× "claim jammed … 97–114 units, hall holds 88" | S | F |
| P1-21 | "Runway overbooked" on Day 2 with one airline | P1 | FIXED (T-067, 1c27c7e): overbooked only when the day's requested turns exceed the strip's movements. Test failed before: `src/game/timetableAlerts.test.ts` › stays quiet while one airline asks for what the strip can fly | Probe: alert on Days 1–4. `sim.ts:7314-7325` warns on any seeder `deferred > 0` | S | F |
| P1-22 | Daily net swings wildly | P1 | OPEN | `sim.ts:8678-8685` incomeRate = mean of the last 6 hours with income > 0 (bonuses included). Probe swings 48→909/hr. Used by `ui/Hud.tsx:189` | S | F |
| P1-23 | Upkeep starts on Day 1 before anything is built | P1 | OPEN | Probe: payroll $2,361 before the plot; $2,724/day right after the plot (payroll 2,361 + upkeep 165 + holding 198) | S | F |
| P1-24 | A third of crew no-show on Day 1 | P1 | OPEN | Probe: road now reaches the edge, but "Access road" reliability 78 % → **22 % no-show** (was 32 %). `staffhousing/commute.ts:60`, link profile | S | F |
| P1-25 | Airlines → Letters shows the tier list | P1 | FIXED, part (T-058, 9922946): Letters tab shows the inbox; a past-letters list is skipped (no letter history exists). Test failed before: `src/ui/batch12Panels.test.tsx` › T-058 letters inbox | `ui/Hud.tsx:1673` letters → `AirlinesDesk` (tier roster, `ui/AirlinesDesk.tsx:58-61`) | S | F |
| P1-26 | People tabs all show "Staff housing"; no hire screen | P1 | FIXED (T-058, 9922946): Staff roster with hire buttons; Commute and Morale have their own headers. Test failed before: `src/ui/batch12Panels.test.tsx` › T-058 people panels | `ui/Hud.tsx:1984-1986` same `StaffHousingPanel` for staff/commute/morale; shared `<h3>` at `ui/StaffHousingPanel.tsx:26` | S | F |
| P1-27 | Info views show a legend but no map tint | P1 | UNSURE | Tints exist (`info/model.ts:163-379` → `render/infoTint.ts`, `render/world.ts:2200`), but most views tint only a few cells (one for fuel; Traffic uses the landside layer). No frame-airport camera move. To settle: open each view on a real GPU on the kit field | M | F |
| P1-28 | fitScale() exists but nothing calls it | P1 | VISUAL-UNITY | Still dead: only the definition at `render/terminalProps/index.ts:115`. The effect is prop scale only, so it goes with P0-12 / P1-32–34 | S | V |
| P1-29 | Manage panels are tiny right-edge cards | P1 | OPEN | Panel CSS unchanged since the playtest (only `rescueSheet.css` added) | S | F |
| P1-30 | Hall fittings never cast or receive shadows | P1 | VISUAL-UNITY | `render/interior/fittings.ts:108` shadows:false | S | V |
| P1-31 | Upper-floor fittings never drawn | P1 | VISUAL-UNITY | `render/interior/fittings.ts:95` skips floor ≠ 0 | M | V |
| P1-32 | Check-in row prop oversize | P1 | VISUAL-UNITY | props.ts checkin_row | S | V |
| P1-33 | Seat row / bench props too long | P1 | VISUAL-UNITY | props.ts seat_row | S | V |
| P1-34 | FIDS board prop oversize | P1 | VISUAL-UNITY | props.ts departures_board | S | V |
| P1-35 | Planes land on the side of the runway | P1 | VISUAL-UNITY | `game/path.ts` runwayCenterline tie-break; doc says flight path only, no timing change | S | V |
| P2-01 | Fee lines show raw floats without $ | P2 | FIXED (T-058, 9922946): phone fee lines use money(). No regression test (one-line format change) | `phone/readGame.ts:312` `ask ${row.ask.toFixed(2)} · theirs …` (OfferPanel itself uses money()) | S | F |
| P2-02 | "Opened at 64%" but theirs = ask | P2 | FIXED (T-058, 9922946): the ask opens at the posted fee. Gameplay change, flagged for Hatch to confirm (easy revert in `negotiation/engine.ts`). Test failed before: `src/ui/batch12Panels.test.tsx` › T-058 negotiation opening | `negotiation/engine.ts:201-210` sets `ask: cloneTerms(theirs)` at opening | S | F |
| P2-03 | Phone panel small and opens mid-scroll | P2 | FIXED (T-058, 9922946): phone opens at the top and larger. CSS only, no unit test | Phone CSS/scroll unchanged | S | F |
| P2-04 | AT-802F labelled "air ambulance" | P2 | FIXED (T-058, 9922946): AT-802F/CL-415 news says firefighter. No regression test (one-line copy change) | `sim.ts:26486` hard-coded "air ambulance" | S | F |
| P2-05 | Kit hall has no claim room | P2 | OPEN | `terminalbuild/starter/split1f.ts:81-94` rooms list has no claim room (zone paint only at :68); carousel at (2,12) :136 | S | F |
| P2-06 | Freehand leaves the starter-kit button and coach | P2 | UNSURE | `ui/Hud.tsx:536-550` still shows the kit step after freehand. But `chooseFreehand` (`sim.ts:2939-2947`) says on purpose that "the kit still stamps an empty field". To settle: owner decides whether the kit should stay offered after freehand | S | F |
| P2-07 | 2nd runway can't be queued while one builds | P2 | FIXED (T-056, 89f3c72). Test failed before: `src/build/runwayQueue.test.ts` › P2-07 a second runway queues while one builds | `sim.ts:22597-22600` | S | F |
| P2-08 | Belt bulldoze refunds $0 | P2 | OPEN | Kit stamps belt tiles (`game/starterLayout.ts:166-169`). `refundFor` falls through to BUILDINGS, which has no `belt` tile → 0 (`sim.ts:22132-22133`) | S | F |
| P2-09 | Traffic "Pressure 200%" with queue 0 | P2 | FIXED (T-058, 9922946): pressure capped at 100% with the reason. Test failed before: `src/ui/batch12Panels.test.tsx` › T-058 traffic pressure | `info/model.ts:67-78` unclamped `pressure*100`. A "why" line exists, but the value is still unexplained in the legend | S | F |
| P2-10 | First-landing goal pays for GA/emergency landings | P2 | FIXED (T-057, 30bee78). Test failed before: `src/game/firstLandingAirline.test.ts` › first-landing goal (P2-10) | `feedback/read.ts:102` flightsLanded = `flightsDone` (any departure, and undercounted, see P1-17) | S | F |
| P2-11 | floor/wall/wood.png requested every load, 404 | P2 | FIXED (T-058, 9922946): the missing floor/wall/wood PNG probe is dropped. No regression test (render-only) | `render/materials/paint.ts:11-13`. No such files under `public/` | S | F |
| P2-12 | Hall kit cards enabled when unaffordable | P2 | OPEN | `ui/TerminalView.tsx:114-121` (and :445-452) disable only on lock, never on cash | S | F |
| P2-13 | Rival header says "DAY 0" on Day 1 | P2 | FIXED (T-058, 9922946). Test failed before: `src/ui/batch12Panels.test.tsx` › T-058 rival header | `rival/engine.ts:63` day starts at 0; `rival/RivalPanel.tsx:24` prints it raw | S | F |
| P2-14 | Field Lv badge text overflows | P2 | VISUAL-UNITY | HUD CSS | S | V |
| P2-15 | Two sets of speed controls | P2 | VISUAL-UNITY | HUD layout | S | V |
| P2-16 | Bottom build dock truncated at 1280×720 | P2 | VISUAL-UNITY | HUD layout | S | V |
| P2-17 | FIRST HOUR coach clips its checklist | P2 | VISUAL-UNITY | HUD layout | S | V |
| P2-18 | Opening camera on blank grass | P2 | VISUAL-UNITY | Camera framing | S | V |
| P2-19 | Kit stamp leaves the camera on the runway end | P2 | VISUAL-UNITY | Camera framing | S | V |
| P2-20 | Tan dirt square on open grass | P2 | VISUAL-UNITY | Ground decal | S | V |
| P2-21 | Kit buildings alone on grass across the road | P2 | VISUAL-UNITY | Kit layout look | S | V |
| P2-22 | Red hatched rectangles over the apron | P2 | VISUAL-UNITY | Stand overlay | S | V |
| P2-23 | Stands read as two sets | P2 | VISUAL-UNITY | Decals | S | V |
| P2-24 | Terminal > Halls cards overlap | P2 | VISUAL-UNITY | Tray CSS | S | V |
| P2-25 | Locked Heavy runway card prints its name 3× | P2 | VISUAL-UNITY | Tray card | S | V |
| P2-26 | Hall floats in a grey void | P2 | VISUAL-UNITY | Interior scene | M | V |
| P2-27 | Stray sprite in the void | P2 | VISUAL-UNITY | Interior scene | S | V |
| P2-28 | Walls block the interior; no cut-away | P2 | VISUAL-UNITY | Interior walls | M | V |
| P2-29 | Floor shows giant triangle pattern | P2 | VISUAL-UNITY | Floor UV | S | V |
| P2-30 | Passengers interpenetrate; officers overlap | P2 | VISUAL-UNITY | Crowd separation look | M | V |
| P2-31 | Toast and hall build bar cover the hall | P2 | VISUAL-UNITY | Overlay layout | S | V |
| P2-32 | Phone stays open across Airport→Terminal | P2 | VISUAL-UNITY | Phone state on view switch (doc tags it visual) | S | V |
| P2-33 | Hall washes out at full zoom-out | P2 | VISUAL-UNITY | Fog | S | V |
| P2-34 | "Out of cash" tooltip covers the top bar | P2 | VISUAL-UNITY | Tooltip position | S | V |
| P2-35 | Runway ghost runs off-screen | P2 | VISUAL-UNITY | Camera | S | V |
| P2-36 | Confetti hangs at low fps | P2 | VISUAL-UNITY | `feedback/confetti.ts` clamped dt (same root as P1-05) | S | V |
| P2-37 | White speckles on grass at night | P2 | VISUAL-UNITY | Grass material | S | V |
| P2-38 | "First landing" toast covers the Traffic legend | P2 | VISUAL-UNITY | Toast position | S | V |
| P2-39 | Build tray stays open under views/panels | P2 | VISUAL-UNITY | Overlay stacking | S | V |
| P2-40 | A321 nose over the stand edge; red line | P2 | VISUAL-UNITY | Park point / stray line | S | V |
| P2-41 | Rain renders as static pins | P2 | VISUAL-UNITY | Rain uses clamped dt (same root as P1-05) | S | V |
| P2-42 | Roof shows floating room icons | P2 | VISUAL-UNITY | Icon layer | S | V |
| P2-43 | Tower reads as a hollow cylinder | P2 | VISUAL-UNITY | Tower mesh | S | V |
| P2-44 | GL_INVALID_VALUE texSubImage2D warnings | P2 | VISUAL-UNITY | Render texture update | S | V |
| P2-45 | 16384×280 texture resized | P2 | VISUAL-UNITY | Label atlas | S | V |
| P2-46 | Decor cards share one glyph | P2 | VISUAL-UNITY | kitGlyph | S | V |
| P2-47 | "Start with hints off" row clipped | P2 | VISUAL-UNITY | Title CSS | S | V |
| P2-48 | Stray red rectangle on title flyover | P2 | VISUAL-UNITY | Flyover scene | S | V |
| P2-49 | Taxiway markings bleed into stands | P2 | VISUAL-UNITY | Ground layer order | S | V |
| P3-01 | Signing posts two lines; double space in bonus | P3 | FIXED (T-058, 9922946): one signing line, single space. Test failed before: `src/ui/batch12Panels.test.tsx` › T-058 signing news | `sim.ts:~8709` `${label}  +$…` (two spaces), paid from `feedback/live.ts:30` as a second line after the "signed" line | S | F |
| P3-02 | "1 more movements"; "10 paxPrefab I" | P3 | FIXED (T-067, 1c27c7e): "1 more movement" (alert and info view); "pax · Prefab I" separator. Test failed before: `src/game/timetableAlerts.test.ts` › warns, in plural-correct copy (the TerminalView separator has no regression test: canvas view, no render test) | No plural: `sim.ts:7323`, `info/model.ts:276`. Missing separator near `ui/TerminalView.tsx:353` | S | F |
| P3-03 | Site news uses lowercase label | P3 | FIXED (T-056, 89f3c72). Test failed before: `src/build/runwayQueue.test.ts` › P3-03 site news starts with a capital | `sim.ts:22184-22186` `${full.name} is a construction site`; callers pass lowercase labels (e.g. `placeRunway` :22595-22596) | S | F |
| P3-04 | Lock copy mixes "Field level" and "Field Level" | P3 | OPEN | `tier3plus/tick.ts:24` "unlocks at Field Level" vs `sim.ts:3925/15465/15692/21645` "needs Field level"; `sim.ts:5806` "Needs Field Level" | S | F |
| P3-05 | Status line raw float "Apron jam ×44.995…" | P3 | FIXED (T-067, 1c27c7e): the jam line is "Apron jam — N aircraft held on the taxiway, longest Ns", rounded. Test failed before: `src/game/timetableAlerts.test.ts` › shows no jam line for a crowd of walkers with no aircraft held | `sim.ts:18555` `×${this.congPeak}` unrounded | S | F |
| P3-06 | Spliced lowercase fuel news | P3 | OPEN | Probe: "the next departure stays grounded … The Kiln Regional offer expired." `sim.ts:16902` + default name at :16915 | S | F |
| P3-07 | Starter-kit choice below the fold | P3 | FIXED (T-058, 9922946): new-game screen in two columns, kit choice above the fold. CSS only, no unit test | New-game layout unchanged | S | F |
| P3-08 | Single Q press did not rotate | P3 | UNSURE | Q is a hold action (`input/actions.ts:34`, `hold: true`); at 0.6 fps a tap may move almost nothing. To settle: one tap on real hardware at full fps | S | F |

## Fix queue

OPEN functional bugs only, in recommended order. Each batch stays in one system so one agent can do it in one lane. **sim.ts** marks batches that must edit `src/game/sim.ts` (strict no-growth rule): put new logic in a sibling module and keep sim.ts at or below its current line count.

1. **Batch 1: Fuel resupply (P0-03, P3-06).** Auto spot refill when the farm drops below 25 % (charged at spot), plus a pinned "Sign fuel term" card that does not expire. Split the spliced expiry news. Add a test: 8-day R0 run has 0 fuel cancels.
   - Files: `src/fuel/offerData.ts`, new `src/fuel/autoRefill.ts`, `src/game/sim.ts` (maybeRefreshSpot/expiry ~16896-16922), `tests/sim/`.
   - **Touches sim.ts.**
2. **Batch 2: Runway ghost reasons (P0-08, P1-10, P1-09, P3-04).** Bounds/grass/blocked reason and lock/research reason in `placementGhostReason`; clearance overlay; one lock wording.
   - Files: `src/game/sim.ts` (23886-23934), `src/game/worldRules.ts`, `src/ui/Field.tsx`, `src/ui/nav/BuildTray.tsx`, `src/tier3plus/tick.ts`.
   - **Touches sim.ts.**
3. **Batch 3: Hall placement on layout v2 (P0-01, P0-02, P1-06, P1-07, P2-12, P2-05).** Place a Fitting at the clicked tile, refuse before charging, retire the 8×5 grid for v2 halls, use layout bounds for pick, disable unaffordable cards, add a claim room.
   - Files: `src/game/sim.ts` (15880-16000), `src/game/terminal.ts`, `src/terminalbuild/fittings.ts`, `src/terminalbuild/starter/split1f.ts`, `src/render/interior/buildHover.ts`, `src/render/interior/InteriorView.ts`, `src/ui/TerminalView.tsx`.
   - **Touches sim.ts** (move commitHallItem into a terminal module). Size L.
4. **Batch 4: Runway extend, upgrade and bulldoze (P0-09, P1-13, P2-07, P3-03).** Extend/Upgrade card actions, whole-strip bulldoze with confirm, queued runway sites, capitalised site labels.
   - Files: `src/game/sim.ts` (placeRunway 22531, clearTile 22434, enqueueBuild ~22185), `src/game/path.ts`, runway card UI under `src/ui/`.
   - **Touches sim.ts.** Size M.
5. **Batch 5: Starter economy (P0-10, P1-23, P1-22, P1-24).** Retune empty-plot payroll/holding and kit upkeep, cash-runway days in the HUD, 24 h rolling income without bonuses, commute reliability for the kit road.
   - Files: `src/game/sim.ts` (dailyOperatingCharges, incomeRate 8678), `src/game/financeBreakdown.ts`, `src/ui/Hud.tsx` (projectCash 189), `src/staffhousing/commute.ts`/data. Coordinate with `src/game/bankruptcy*.ts` thresholds.
   - **Touches sim.ts.** Needs Trever's sign-off.
6. **Batch 6: Turnaround correctness (P1-01, P1-02, P1-03, P1-17, P2-10, then P1-04).** Phase-aware countProgress, clear bag flags at pushback, rotation-tagged walkers, count flights/pax on the completion path, landing goal from airline arrivals. P1-04 (walk speed / deboard window) changes timing, so it waits for sign-off.
   - Files: `src/ui/inspector/flightCard.ts`, `src/game/sim.ts` (9279-9317, 25180, 26903, 28330-28336, 28972-28987, 8640), `src/feedback/read.ts`.
   - **Touches sim.ts.**
7. **Batch 7: Letter and emergency leftovers after T-031/T-038 land (P0-05, P0-07 remainders).** Fix "open it on the left" copy; keep emergency letters on the desktop stack as a screen interrupt.
   - Files: `src/game/sim.ts:17674` (copy only, no growth), `src/phone/logic.ts:89`, `src/ui/Hud.tsx:835`.
   - **Touches sim.ts** (one line). Rebase on T-031/T-038 first.
8. **Batch 8: Timetable and alerts (P0-04 soak test, P1-19, P1-21, P1-18, P1-20, P3-05, P3-02).** Curfew-aware booking, overbooked only for feasible requests, jam from aircraft taxi wait plus rounding and plurals, kit claim capacity. Then add the 8-day soak (≥15 movements/day, no growing backlog).
   - Files: `src/game/sim.ts` (7280-7330, 18555, 18734, 28108-28118), `src/atc/capacity.ts`, `src/info/model.ts`, `tests/sim/`.
   - **Touches sim.ts.** Start after Batches 1 and 6 and after T-039 (booking cap) merges.
9. **Batch 9: Passengers and save (P1-08, P1-15, P1-16).** Serialize or re-seed hall guests and people and keep econHist on load; stuck watchdog for hall guests; spawn hall guests as walkers reach the door.
   - Files: `src/game/sim.ts` (persist 7694 / load ~7938), `src/game/guests.ts`, `src/game/hallNav*.ts`, `src/game/saveRoundtrip.test.ts`.
   - **Touches sim.ts.**
10. **Batch 10: Bulldoze and tower (P1-14, P1-12, P2-08, P1-11).** Confirm above $5k and a refund news line; protect or unlock the kit tower; belt refund basis; drop the dead `belt` tool or give it a reason.
    - Files: `src/game/sim.ts` (clearTile 22434, refundFor 22087), `src/research/links.ts`, `src/game/types.ts`, confirm UI in `src/ui/`.
    - **Touches sim.ts.**
11. **Batch 11: Frame clock (P1-05).** Fixed-tick accumulator in the frame loop. This also fixes the clamped-dt look of P2-36/P2-41 for free.
    - Files: `src/App.tsx:377`, `src/ui/Field.tsx:142`.
    - Does not touch sim.ts. Needs Trever's sign-off on timing.
12. **Batch 12: UI panels and copy (P1-25, P1-26, P1-29, P2-01, P2-02, P2-03, P2-04, P2-09, P2-11, P2-13, P3-01, P3-07).** Letters tab → inbox, separate staff/commute/morale tabs with hire, panel sizing, money format, negotiation opening, airframe mission label, pressure clamp, drop the texture probe, rival day +1, one signing line, new-game layout.
    - Files: `src/ui/Hud.tsx`, `src/ui/AirlinesDesk.tsx`, `src/ui/StaffHousingPanel.tsx`, `src/phone/readGame.ts`, `src/negotiation/engine.ts`, `src/info/model.ts`, `src/render/materials/paint.ts`, `src/rival/engine.ts`, `src/feedback/live.ts`, new-game screen.
    - **Touches sim.ts** for P2-04 (:26486) and P3-01 (:~8709), copy-only, no growth.

Not queued: P1-27, P2-06 and P3-08 (UNSURE, see rows), the 45 VISUAL-UNITY rows, and P0-05/P0-06/P0-07 (COVERED, apart from Batch 7).
