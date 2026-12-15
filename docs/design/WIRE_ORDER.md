# Step 4 (wire) order for the ported rules systems

Director review T-684, 2026-11-12 (director-s358). The seam rules live in the Unity repo's
`docs/design/RULES_SEAM.md` (T-571, T-594). This page orders the next wiring and says what each one costs.
It changes nothing that runs.

**What I could read:** the web source at main 4cb92207 (`sim.ts` and each system's imports, which functions
draw dice), the board, and the port and step-4 hand-backs (T-594, T-603, T-610, T-624, T-626, T-627).
**What I couldn't:** the Unity repo (this session can't open it), so `RULES_SEAM.md`'s dice-line table and
each system's `vectors.json` were not read. Each task below starts by checking its rows there.

## What a step 4 is (from T-594 and T-603's four hand-backs)

- **Web half:** the seam goes in the system's `index.ts` and nowhere else (`stands/index.ts:50-99` is the
  model): a `*_TS` table, `native?.x ?? xTs` per export, the browser sets nothing. `sim.ts` imports that go
  straight to the system's files are pointed at `index.ts`: import lines only, no behaviour change. Without
  that redirect the seam is never called (T-603 lost four sessions to it). No golden moves.
- **Unity half:** re-pack, re-pin, NativeSeamTests and NativeSwitchTests, the 6 replays with `--native <sys>`,
  the state hash the same on and off, a save round trip across the switch, tick time on both fields. Engine
  track, `Assets/Rules/`, **one owner at a time**, because every pack moves the same pin.
- **Stays TypeScript on the first pass:** stateful classes (they wait for the core) and any function that
  mutates its arguments or takes shapes the host's NativeArgs readers can't carry yet (as `deliveryPath`
  and `writeHydrantPit` did for fuel). A function that draws dice switches only with its caller.

## Where each system stands

| System | Port on unity/main | What sim.ts calls (web, 4cb92207) | Dice | Ready for step 4? |
|---|---|---|---|---|
| path | T-571, switch ON (T-582) | n/a | none | wired |
| stands | T-594 web + T-606 Unity, switch OFF | through `stands/index.ts` | none | wired |
| fuel | T-567 | 27 pure fns, straight from 5 files (`sim.ts:905-917`) | none in the 27 | yes, as T-603 (queued, engine) |
| progression | T-552 | 3 files (`sim.ts:615-636`) | to check | yes, as T-604, after T-603 |
| **disruptions** | T-624 | `finiteAmount` (`sim.ts:12459`), `disruptionToAlert` and `disruptionLocus` (`:12342`); imported from `engine.ts`, `alertFeed.ts`, `locus.ts` (`:1, :302, :310`), not from `index.ts` | `DisruptionEngine` owns a seeded stream (`engine.ts:111-135`): stateful, waits for the core; the three called fns draw none | **yes**, web half now |
| **rival** | T-626 | `composeRivalWalkIn` (`sim.ts:17723`), plus `RivalAirport`, `PriceWar`, `RIVAL` from `rival/index.ts` (`:373, :391`) | `RivalAirport` and `PriceWar` own streams (`rival/rng.ts`, `createPriceWarRng`): stateful, wait for the core; `composeRivalWalkIn` is pure, no dice | **yes**, web half now; **no `sim.ts` edit** (it already imports from `index.ts`) |
| **career** | T-627 | `careerAllowsLetter` (`:17623`), `careerTier0Only` (`:17686`), `slotFliesAtNight` (`:18843, :18854`), `stampLeanKit` (`:6164`), `trimLeanHall` (`:6216`); imported from 3 files (`:171-174`); no `career/index.ts` yet | none in these (`tier0.ts`: "no RNG"); `fieldDressing` draws its own fixed seed but is render-only, not called by `sim.ts` | **yes for the 3 scalar fns**; `stampLeanKit` (mutates `tiles`) and `trimLeanHall` (takes a layout) stay TS. **After T-631**, which edits `career/tier0.ts` |
| paxnav | T-610 (slices 1-4; `planTransfer` waits for the core) | not from `sim.ts`: through `hallNav.ts`, `hallArrivals.ts`, `guestIdentity.ts` | `planTransfer` draws pax dice (`pickStops`); `PaxNav`/`CrewNav` are stateful | **not yet**: wire with the hall floor (hallNav, guests, terminal: T-591, T-593, T-602) as one decision |

The other proven systems (cargo, economy, landside, terminalbuild, pax, scale, hub, research, atc, and the
rest) are not ordered here; a later review takes them after these land.

## The order

Value is "the player sees it soon"; cost is files touched and how much stays TypeScript.

1. **Disruptions, web half.** Cheap (one `index.ts`, three import lines in `sim.ts`), seen at every
   disruption card and feed line. Starts now. **T-685.**
2. **Rival, web half.** Cheapest: one function, `rival/index.ts` only, no `sim.ts` edit. Seen later in the
   career (walk-in loss under a price war). Starts now, beside #1 (no shared file). **T-686.**
3. **Career, web half.** The most visible (the Day 0 letter gate and the night rule), but `career/tier0.ts`
   is in T-631 now and the `sim.ts` import lines must not race #1. After T-631 and #1. **T-688.**
4. **Fuel, then progression, Unity halves** (T-603, T-604, as queued). They also carry their own web half.
5. **Unity halves for #1 to #3**, one at a time in `Assets/Rules/`, after T-604, each `--after` the one
   before. Not filed yet: a later review files them once the web halves land.
6. **Paxnav with the hall floor:** its own review when the hall ports are all on unity/main.

## Risks

- **`sim.ts` is the studio's hotspot.** Each web half touches import lines only; #1 and #3 are chained so
  they never edit `sim.ts` at the same time. A builder who needs any other `sim.ts` line hands back.
- **The pin.** Every Unity half moves it. No Unity half while ports recorded at the current pin are still
  in work (T-625, T-628, T-636 to T-653). Web halves don't move the pin.
- **T-603 can't start as filed:** it waits for T-605, which is on neither board (line producer, 18:23).
  Drop that wait; the 12:05 ruling (redirect `sim.ts:906-917` to `fuel/index.ts`) stands.
- **The web freeze** allows these web halves only because nothing changes: no golden update, no rule, no
  money. A golden hash that moves means the redirect changed behaviour: stop and hand back.
- **Dice-line rows.** Each task checks that `RULES_SEAM.md` lists its functions as "draws dice: no" and the
  stateful classes as "waits for the core". A row missing is added by the Unity half, not guessed here.
- **No switch turns on** in any of these. The 07:24 rule stands: no second switch on before the Unity
  playtest has run with path on.

---

# Tonight's queue: translation and switch-on (T-695, 2026-11-12, director-s361)

Hatch, 20:26 ICT: "next is more translation and turning code on". Read at main c0241c81 and the board.
**Not read:** the Unity repo, `RULES_SEAM.md`, the train's queue file; no test run.

## Since T-684

| System | Web half | Unity half | Switch |
|---|---|---|---|
| path | n/a | T-571 | **ON** (T-582) |
| stands | T-594, on main | T-606, on unity/main | OFF → **T-700** |
| fuel | T-603's lane commit 6c8c82c0, **not on main** | T-603, 5 uncommitted files in `.lanes/engine/T-603` | OFF → T-701 |
| progression | **T-696** (new) | T-604 (after T-603) | OFF |
| disruptions | T-685, on main; its `DISRUPTIONS_TS` holds native-or-TS and it has no seam test: **T-705** fixes (review `studio/reviews/2026-11-12-T-695.md`) | **T-697** (new, after T-604 and T-705) | OFF |
| rival | T-686, on main | **T-698** (new, after T-697 and T-694) | OFF |
| career | T-691, on main (T-688 was never needed) | **T-699** (new, after T-697 and T-631) | OFF |

**T-603 is not a fresh task.** builder-s1008 had the web half committed, the seam tests green (12/12, a
deliberate break caught) and was running NativeSwitchTests when the watchdog refreshed it; the flow pass then
handed it back at 13:16 as "claim ran out". One session finishes it: commit the 5 files in the T-603
worktree, finish the replays, `task done --train`. Don't start it over.

## Unity halves: one owner in `Assets/Rules/`

T-603 fuel → T-604 progression → T-697 disruptions → T-699 career and T-698 rival (each holds the
`Assets/Rules` lane alone; the claim serializes the last two). Each re-packs, re-pins, runs NativeSeam and
NativeSwitch tests, the 6 replays with `--native <sys>`, a save round trip across the switch and tick time.
T-698 also waits on **T-694** (39 vector tests, Rival among them, fail in the editor but pass in dotnet):
a state hash compared "on and off" means nothing until the editor's C# is bit-identical.

## Step 5: what turns on first

1. **Stands, T-700.** The only system with both halves on unity/main today. No dice, no state of its own,
   seen on every turn (which stand the flight takes). Waits on **T-633** (the standing rule: no second
   switch before the hand-off finding P-44 is answered) and **T-694** (bit-identical C# in the editor).
2. **Fuel, T-701.** After T-603 lands and T-700 has run once ON through the T-609 driver. Fuel is the one
   hand-off `handoffs.log` records today, so its line is a direct check.
3. Then progression, disruptions, career, rival, in the order their Unity halves land; a later review
   files each, one at a time, never two in one train.

**Proof list for every switch-on** (in T-700 and T-701):
1. the full EditMode run green in the editor, not only dotnet;
2. the system's NativeSeamTests and NativeSwitchTests green;
3. the 6 replays with `--native <sys>` give TypeScript's state hash;
4. a save made OFF loads ON and one made ON loads OFF, same hash;
5. tick time on both fields, ON within the `RULES_SEAM.md` budget;
6. the T-609 driver, career lean seed 1: `steps.log` and `handoffs.log` match the last OFF run;
7. the commit is the one switch line; it lands alone in its own Unity train. A differing hash: switch
   OFF, hand back with the first differing tick.

## sim.ts core: the first three carve-outs

`sim.ts` is 29,041 lines, 1,313 methods on one class and 13 top-level functions; only 6 methods (112
lines) never touch `this`. So "pure enough" here means **reads state, writes none, draws no dice**: the
read models. Each is ported as functions over a read-only state view and recorded by calling the Sim
methods during the replays from `tools/rules-port`, so **no carve-out edits `sim.ts`**. The methods that
write state stay TypeScript and wait for the core.

| # | Task | Lines | What it is | Why first |
|---|---|---|---|---|
| 1 | **T-702** | 3111-3477 | check-in desks, allocation, capacity, hall tier lines | read-only, no dice, one memo; the desk lease actions after it write state and stay out |
| 2 | **T-703** | 21593-21841 | the click inspector for a flight, curb, hangar | no writes, no dice; UI v3's inspector needs it |
| 3 | **T-704** | 2466-2586, 2694-2794 | the first-hour coach and the field ask | no writes, no dice; Fast first hour |

One carve-out at a time (T-702 → T-703 → T-704), all after T-694, and each enters the Unity train only
when the queue is at three or fewer (10:27 Stop list). Not chosen: the inspector `readingAt` block
(21081-21442) calls 30 helpers, several of which write (`setHydrantPit`, `stampHydrantPit`); a later review
takes it after T-703 shows which helpers are read-only.

## Risks and stops

- **The Unity train is the bottleneck** (16 branches at 10:27). Nothing here jumps T-633, T-634, T-635.
- **T-694 gates everything that compares hashes in the editor.** If it can't make the editor
  bit-identical, no switch turns on; the Unity halves can still land OFF.
- **`sim.ts` hotspot:** T-696 edits import lines 614-635 only, after T-631; it touches none of the lines
  T-603 (906-917) or T-631 (171-174, 18049) change.

Verdict: on course. The queue now runs translation and switch-on in one line, gated by T-633 and T-694.

---

# sim.ts core: carve-outs 4 to 9, three porters at once (T-729, 2026-11-13, director-s370)

Read at main 119c28ad: `sim.ts` (29,044 lines; the class is 1246-29026, 1,313 methods) and the board.
**Not read:** the Unity repo, so `tools/rules-port/core-checkin` (T-702's recorder, the model for these) is
known from T-702's hand-back only. No test run.

## How the six were picked

A script walked every method of the class and marked it dirty if it assigns to `this.…`, calls a mutating
method on state (`push`, `set`, `sort`, `delete`…), draws dice, or calls a dirty method. 633 of 1,313 came
out clean; the six below are the longest runs of clean methods side by side, then read by eye. The script
misses a write made through a free function or through a local (`f.x = …`); the eye pass found two, both
named below, and each task tells the porter to list any other it finds and leave it TypeScript.

| # | Task | Lines (119c28ad) | Methods | What it is | Left out, stays TypeScript |
|---|---|---|---|---|---|
| 4 | **T-730** | 3625-3795 | 12 | airline roster, desk lease points, field level, spec points | `writeDeskLeases` before, `chooseSpec` after |
| 5 | **T-733** | 17367-17582 | 14 | what an airline needs before it signs: readiness, `reqReport`, `letterVerdict` | `buyLoads`, `signCater` before; `carrierBlockLine` after (sorts the schedule) |
| 6 | **T-731** | 23229-23419 | 20 | stand fittings: bridges and doors, cable, lights, `fittingAsk`, upkeep | `buyFitting`, `removeFitting` after |
| 7 | **T-734** | 23478-23825 | 25 | stand card rows, stand claim and airframe fit, the build ghost and why it is refused | **`grantLegacyPits` (23552), inside the range, writes `standPits`** |
| 8 | **T-732** | 12942-13160 | 12 | turnaround and boarding clocks, pax door and gate | **`bridgeClear` (12932) writes `f.bridgeShutAt`**; `groundSnapshot` after |
| 9 | **T-735** | 24059-24177, 24218-24366 | 15 | which stand a flight takes, which exit it lands by | `pickBalancedRunway`, `scheduleForRunway`, `setPlannerRwFilter` between the two ranges |

No two ranges overlap, and none overlaps T-702 (3114-3480 today), T-703 (21596-21847) or T-704
(2466-2794). Lines drift: each task names its methods, and the names decide.

## Three at once

- **No carve-out edits `sim.ts`** (the recorder calls the Sim methods during the 6 replays), and each has
  its own two folders: `Assets/Sim/Core/<Name>` and `tools/rules-port/core-<name>`. So no file is shared.
- **First three: T-730, T-731, T-732.** None needs another carve-out.
- **Second three: T-733 after T-730** (reuses `airline`, `rosterAirport`, `contractFleet`), **T-734 after
  T-731** (reuses `shownFittingIds`, `fittingAsk`), **T-735 after T-732** (that wait only holds it to three
  at once; it needs nothing from T-732).
- **A call into another carve-out is a view field**, filled by the recorder, unless that port is already on
  unity/main. No carve-out waits for another beyond the three waits above.
- T-734 is the one size 3 (348 lines, reads the UI fields `tool` and `hover`): it may land the stand card
  and claim rules first and hand back the ghost half.
- Each still enters the Unity train only when its queue is at three or fewer; the train is the bottleneck
  (5 branches waiting at 03:10 UTC, T-703 running).

## Step 4 Unity halves: already filed, nothing new

T-697 (disruptions) and T-698 (rival) were filed by T-695, both in `Assets/Rules`, chained: T-603 fuel
(in the Unity train queue) → T-604 progression → T-697 → T-698 and T-699 (career). T-697's other gate,
**T-705, is done and reviewed** (`studio/reviews/2026-11-13-T-729.md`: approve), and T-694 is done, so
T-697 waits on T-604 alone. Filing a second pair would put two owners in `Assets/Rules`.

## Found on the way

- **T-704 names a writer.** `holdLetters` (2697) sets `heldLetters`: it stays TypeScript; `letterHeld` is
  the read. `fieldAskFeasible` calls `cellForStamp` (2862), which sets `tool` and `hover` and puts them
  back: port it with the tool as an argument, or leave both TypeScript. T-704 hasn't started.
- **T-704 no longer needs to wait for T-703** (other folders, no `sim.ts` edit); the wait was the old
  one-at-a-time rule.
- **Not chosen, for the next review:** runway and fleet fit (16644-16761 with 7340-7448, 227 lines),
  landside upkeep and capacity (6825-6949), hub connectivity (13372-13508), hub and diplomacy views
  (4234-4369). `showUpFactsFor..planFlightGone` (10153-10302) looks read-only by name but writes through
  locals 15 times: not a read model.

Verdict: on course. Six more read models are queued, three at a time, none touching `sim.ts`.
