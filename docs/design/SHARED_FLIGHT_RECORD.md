# Shared Flight / Truck / Person record (Unity port design, T-1036)

Status: **proposal, waiting for the owner** (core sim rule change; no build task before the owner says yes).
Surveyed at unity/main `1deb8a54` (`Assets/Sim/Core/Sim/*.cs`) against web `game/hatchfield/src/game/types.ts`.

## Why

Every M/R unit ported its slice of `sim.ts` with its own sealed copy of `Flight`, `Truck` or `Person`, holding only the
fields its methods read. That kept the units apart on parallel branches, but nothing can now drive them together:

- **T-842 (S2 `tick`)** calls ~150 `Game` methods in one loop over `state.flights`, `this.trucks`, `this.people`. The
  ported callees take 5+ different flight classes (`StuckFlight`, `DayCloseCrashFlight`, `DayCloseMxFlight`,
  `ServicingFlight`, `SimFlight`, ...). Marked impossible 2026-11-22.
- **T-887 `beginServicing`, `beginBoarding`, `finishTruck`**: their callees are in C#, but each on a different flight
  class, so the caller can't hand one object to all of them. Marked impossible 2026-11-24.
- T-1035's list (`docs/design/SIM_TS_PORT_PLAN.md`) labels its "needs the shared record" methods with the same blocker.

## 1. What exists today

### The web records (the truth the C# must match)

| Web type | types.ts | Fields |
| --- | --- | --- |
| `Flight` | 558-689 | 60: id, lastServicedClock?, airline, flightNo, airframeId, airframeName, pax, cargo, craft, kind, phase, stand, x, y, z, heading, path, seg, t, holdAngle, posted{landing,bags,bagsLoad,fuel,catering,bagDrop,mx,deiced}, waitingOn{bags,bagsLoad,fuel,catering,mx,deice,paxOut,paxIn}, phaseTime, ledger[{label,amount}], crashRolls?{landing?,takeoff?}, goArounds?, scheduleId?, std?, boardingSlow?, bridgeShutAt?, parkLeaveRequestedAt?, parkLeaveBy?, ga?, parkFee?, parkStaySec?, destination?, fuelLevel?, caterLevel?, hangarBay?, mxEndsAt?, mxDuration?, mxPay?, mxPending?, groundTurn?, fuelHeld?, fuelHeldSince?, unflownRefunded?, emergencyHost?, hostKind?, bagUnits?, bagStage?, claimLane?, bagsDeposited?, bagsLoaded?, bagsOffloaded?, claimLeft?, inboundVisitId?, inboundReleaseAt?, turnGrade?, turnGradeNote? |
| `Truck` | 773-811 | 19: id, kind, flightId, x, y, path, seg, t, returning, dwell, preDwell, patrol, mission, home, cargoUnits?, carts?, runsLeft?, repeatRun?, serviceFor? |
| `Person` | 824-847 | 19: id, flightId, x, y, path, seg, t, color, job, itinerary, label, wantBag, wantFood, wantGift, stage, paidFood, paidGift, mxPay?, dutySec? |

`Vec` is `{ c, r }` (C#: `Hatchfield.Sim.Vec`, `int c, r`, `Assets/Sim/Path/GridPath.cs`).

### The per-unit C# types (every one, with its fields)

Where the unit gets its rows: **state** = a list on `SimState`/`Sim`; **own list** = the unit keeps its own list on
`Sim`; **hook** = a `Func<...>` the caller fills; **arg** = passed into the ported method.

#### Flights (28)

| C# type | File | Source | Fields |
| --- | --- | --- | --- |
| `SimFlight` | Sim.Advice.cs | state `SimState.Flights` (12 files use the type) | FlightNo, Kind, Ledger:List<FlightLedgerLine>, UnflownRefunded:double?, Id, Stand:Vec?, X, Y, Z, Heading, AirframeId, PostedFuel:bool, Airline, Phase, ScheduleId, GroundTurn, PhaseTime, FuelHeld:bool?, WaitingOnFuel:bool?, FuelHeldSince:double?, Ga:bool?, Craft, HostKind |
| `StuckFlight` | Sim.CoreStuck.cs | own list `StuckFlights` (13 files) | Id, FlightNo, Phase, X, Y, Heading, Seg, T, Path:List<StuckCell>, Stand:StuckCell, Craft, FuelHeld:bool, PaxIn, PaxOut, PhaseTime, BridgeShutAt:double?, Airline, AirframeId, ScheduleId, GoArounds:double?, Z:double?, Ledger:List<double>, Cargo, WaitBags/WaitBagsLoad/WaitFuel/WaitCatering:bool?, PostedBags/PostedBagsLoad/PostedFuel/PostedCatering:bool?, Kind |
| `ServicingFlight` | Sim.Servicing.cs | arg | Id, FlightNo, Craft, Cargo, Stand:Vec?, PostedMx, PostedDeiced, WaitingOnMx, WaitingOnDeice, Pax, Airline, BoardingSlow, Kind, BagsDeposited:double?, BagUnits:double?, WaitingOnBags, WaitingOnBagsLoad, Ledger:List<FlightLedgerLine> |
| `EmergencyFlight` | Sim.Emergency.Spawn.cs | hook `InboundFieldFlights`; built at spawn | Id, Airline, FlightNo, AirframeId, AirframeName, Pax, Cargo, Craft, Kind, Phase, Stand:Vec, X, Y, Z, Heading, Path:List<Vec>, Seg, T, HoldAngle, Posted:EmergencyFlightPosted, WaitingOn:EmergencyFlightWaiting, PhaseTime, Ledger:List<FlightLedgerLine>, BagUnits?, BagsDeposited?, ClaimLane?, BagStage, InboundVisitId, InboundReleaseAt?, EmergencyHost:bool, HostKind |
| `ScheduleParkedFlight` | Sim.Schedule.Parking.cs | built at spawn | Id, Airline, FlightNo, AirframeId, AirframeName, Pax, Cargo, Craft, Kind, Phase, Stand:Vec, X, Y, Z, Heading, Path:List<Vec>, Seg, T, HoldAngle, Posted:EmergencyFlightPosted, WaitingOn:EmergencyFlightWaiting, PhaseTime, Ledger:List<FlightLedgerLine>, ScheduleId, Ga:bool, ParkFee, ParkStaySec, ParkLeaveRequestedAt?, ParkLeaveBy?, BagUnits:double |
| `HeloFlight` | Sim.Helo.cs | own list `HeloFlights` | Id, Airline, FlightNo, AirframeId, AirframeName, Pax, Cargo, Craft, Kind, Phase, Stand:Vec?, X, Y, Z, Heading, Path:List<Vec>, Seg, T, HoldAngle, PhaseTime, ScheduleId, FuelLevel?, PostedLanding:bool, PostedFuel:bool, FuelHeld:bool?, FuelHeldSince? |
| `DepartureBagFlight` | Sim.Departures.cs | hooks `DepartureFlights`, `ServeFlight` | Id, BagUnits?, BagsDeposited?, FlightNo, Cargo:bool?, Ga:bool?, Craft, ClaimLane?, BagStage, ScheduleId, Airline, Phase, Pax:double?, BagsLoaded?, BagsOffloaded?, Stand:Vec?, WaitingOnBagsLoad:bool?, PostedBagsLoad:bool?, Ledger:List<string> |
| `DayCloseCrashFlight` | Sim.DayClose.Crash.cs | arg | Craft, Phase, CrashRolls:OrderedMap<bool>, Id, Airline, FlightNo, Ledger:List<DayCloseLedgerLine>, PaxOut, PaxIn |
| `DayCloseMxFlight` | Sim.DayClose.Maintenance.cs | arg | Id, FlightNo, AirframeId, Phase, Stand:Vec?, PostedMx, WaitingOnMx, MxPending:bool, MxPay?, HangarBay:Vec?, Path:List<Vec>, Seg, T, PhaseTime |
| `DayCloseWaitFlight` | Sim.DayClose.Reading.cs | hook `DayCloseWaitFlights` | Phase, Fuel, Catering, Bags, BagsLoad (all = waitingOn.*) |
| `DepartureWaveFlight` | Sim.Departures.Wave.cs | arg | Id, Airline, Kind, Std?, Stand:Vec?, Intl:bool? (not a Flight field: derived), Pax, Cargo:bool? |
| `EmergencyFieldFlight` | Sim.Emergency.HostGap.cs | hook `EmergencyFieldFlights` | Craft, Stand:Vec?, Phase |
| `GroundTurnFlight` | Sim.CartsGroundTurns.cs | hook `GroundTurnFlightsOf` | Id, Phase, GroundTurn, Airline, ScheduleId, PostedFuel, PostedCatering, WaitingFuel, WaitingCatering, FuelLevel?, CaterLevel?, TurnGrade, TurnGradeNote |
| `GroundTurnFlightRef` | Sim.M07B.Ground.cs | arg | Id, Phase, GroundTurn, TurnGrade, TurnGradeNote |
| `CateringTurnFlight` | Sim.M08B.Catering.cs | hook `CateringTurnFlightsOf` | Id, Phase, AirframeId, GroundTurn, Stand:string (stand id, not a Vec), PostedFuel, PostedCatering, WaitingCatering, FuelHeldSince?, CaterLevel? |
| `CartFlight` | Sim.CartsTick.cs | hook `CartFlightsOf` | Id, Phase, Cargo, Stand:Vec?, GroundTurn, BagUnits?, BagsDeposited?, BagStage, PostedBagsLoad |
| `MroCandidateFlight` | Sim.CartsTier3.cs | hook `MroCandidateFlightsOf` | Id, AirframeId, Stand:Vec |
| `R5BFlight` | Sim.R5B.Trucks.cs | own list `R5BFlights` | Id, Stand:Vec?, Phase, WaitingOnBags, WaitingOnBagsLoad, WaitingOnFuel, PostedBags, PostedBagsLoad, PostedFuel |
| `ScheduleGaFlight` | Sim.Schedule.Ga.cs | hook `ScheduleFlightOf` | Id, FlightNo, Phase, Ga, Cargo, Path:List<StuckCell>, Seg, T, PhaseTime, ParkLeaveBy?, ParkLeaveRequestedAt? |
| `TickParkFlight` | Sim.Schedule.Ticks.cs | hook `TickParkFlights` | Id, FlightNo, Phase, Ga:bool?, PhaseTime, ParkStaySec?, ParkLeaveRequestedAt?, ParkLeaveBy? |
| `SupplyFlight` | Sim.Supply.cs | hook `SupplyFlights` | Id, FlightNo, Phase, PostedFuel |
| `CommercialBillFlight` | Sim.Ledger.Contract.cs | arg | Airline, Ga |
| `LedgerTurnFlight` | Sim.Ledger.Turn.cs | arg | Id, FlightNo, AirframeName, AirframeId, Kind, Craft, ScheduleId, Cargo, Pax |
| `Wave3TurnFlight` | Sim.M02B.Wave3Turn.cs | arg | Id, Airline, Kind, TurnGrade, Std? |
| `PremiumFeeFlight` | Sim.M12B.Premium.cs | hook `M12BLinkedFlight` | FlightNo, Ledger:List<PremiumFeeLine> |
| `EmergencyFlightPosted` | Sim.Emergency.Spawn.cs | part of EmergencyFlight | Landing, Bags, BagsLoad, Fuel, Catering, BagDrop, Mx, Deiced (= web `posted`) |
| `EmergencyFlightWaiting` | Sim.Emergency.Spawn.cs | part of EmergencyFlight | Bags, BagsLoad, Fuel, Catering, Mx, Deice, PaxOut, PaxIn (= web `waitingOn`) |
| `StuckCell` | Sim.CoreStuck.cs | part of StuckFlight | C, R as `double` (= web `Vec`) |

#### Trucks (4)

| C# type | File | Source | Fields |
| --- | --- | --- | --- |
| `SimTruck` | Sim.Servicing.cs | own list `Sim.Trucks` | Id, Kind, FlightId, X, Y, Path:List<Vec>, Seg, T, Returning, Dwell, PreDwell?, Patrol, Mission, Home:Vec?, CargoUnits?, Carts?, RunsLeft? (missing RepeatRun, ServiceFor) |
| `R5BTruck` | Sim.R5B.Trucks.cs | own list `R5BTrucks` | Id, Kind, FlightId, X, Y, Path:List<StuckCell>, Seg, T, Returning, Dwell, PreDwell?, Patrol, Mission, Home:Vec?, CargoUnits?, Carts?, RunsLeft?, RepeatRun? (missing ServiceFor) |
| `StuckTruck` | Sim.CoreStuck.Hold.cs | own list `StuckTrucks` | Id, FlightId, Kind, Mission, X, Y, Seg, T, Patrol, Dwell, PreDwell, Returning |
| `CartTruckRef` | Sim.Carts.cs | arg | FlightId, Kind, Mission, Returning |

#### People (2)

| C# type | File | Source | Fields |
| --- | --- | --- | --- |
| `SimPerson` | Sim.Servicing.cs | own list `Sim.People` | Id, FlightId, X, Y, Path:List<Vec>, Seg, T, Color, Job, Itinerary:List<object>, Label, WantBag, WantFood, WantGift, Stage, PaidFood, PaidGift, MxPay?, DutySec? (all 19) |
| `StuckPerson` | Sim.CoreStuck.Hold.cs | own list `StuckPeople` | FlightId, Job |

#### Out of scope: hall guests, not `Person`

`DepartureGuest` (Sim.Departures.cs, 31 fields), `HallSnackGuest` (Sim.HallGuests.cs), `PremiumLaneGuest`
(Sim.M12B.Premium.cs, 16 fields) and `HallGuestWalk` (Sim.M06B.Routes.cs) mirror the web hall guest, a different
record from `Person`. Same problem, separate record; a later design once the three here are in.

### Where they disagree (what the record has to settle)

1. **Path cell type.** `StuckCell {double C, R}` (StuckFlight, ScheduleGaFlight, R5BTruck) vs `Vec {int c, r}`
   (everyone else). Web values are always integers.
2. **posted / waitingOn.** Nested objects (EmergencyFlight, ScheduleParkedFlight) vs flat `PostedFuel`, `WaitingOnFuel`,
   `WaitFuel`, `WaitingFuel`, `Fuel` (four spellings of `waitingOn.fuel`).
3. **Ledger line.** `FlightLedgerLine` vs `List<double>` (StuckFlight), `List<string>` (DepartureBagFlight),
   `DayCloseLedgerLine`, `PremiumFeeLine`.
4. **Optional vs required.** The same field is `bool` in one unit and `bool?` in another (FuelHeld, Cargo, Ga, Z,
   PreDwell). Web: `?` fields can be missing, and several are `T | null` too (scheduleId, bridgeShutAt,
   parkLeave*, hangarBay, mxEndsAt, groundTurn, claimLane), so they have three states: missing, null, value.
5. **Stand.** `Vec?` everywhere except CateringTurnFlight (`string` stand id, derived by the caller).
6. **crashRolls.** `OrderedMap<bool>` (keeps the order the web wrote `landing`/`takeoff`).
7. **Derived values on views.** `DepartureWaveFlight.Intl`, `CateringTurnFlight.Stand` are not Flight fields; the
   caller computes them.

## 2. The one record

Grow the types that are already on the shared state instead of adding new names (they are in the most files, and the
names don't clash with the `Flight` namespace or `FlightLine`):

- **`SimFlight`** (stays in `SimState.Flights`) gets every web `Flight` field, in web order, with web names in
  PascalCase. Moves to its own file `Sim.Records.cs` (with the two below) so no unit owns it.
  - `Posted` : `FlightPosted` and `WaitingOn` : `FlightWaiting`: today's `EmergencyFlightPosted`/`EmergencyFlightWaiting`
    renamed and moved. The flat `PostedFuel`/`WaitingOnFuel` and the other spellings go away.
  - `Path : List<Vec>`, `Stand/HangarBay : Vec?`. `StuckCell` goes away (vectors decode `{c,r}` into `Vec` already).
  - `Ledger : List<FlightLedgerLine>` (`Label`, `Amount`). Units that keep amounts only read `.Amount`.
  - `CrashRolls : OrderedMap<bool>` (keeps key order for the byte-for-byte check).
  - Optional numbers/bools are `T?`; strings are `string` (null = missing).
  - **Three-state fields** (missing / null / value; list in point 4 above): one `HashSet<string> NullKeys` on the record
    (the keys the web holds as an explicit `null`). Persist writes `null` for a key in it, omits a key whose value is
    missing, else writes the value. Only those 8 fields use it. *Owner choice (a)*.
- **`SimTruck`** gets `RepeatRun : bool?` and `ServiceFor : double?` (then it is all 19 fields).
- **`SimPerson`** already has all 19; `Itinerary` becomes `List<string>` (web `PaxStop[]` is strings).
- **`SimState`** holds `Flights`, `Trucks`, `People` (the last two move from `Sim` to `SimState`, so persist/load and the
  loader floor see them; the floor rises, it never drops).

The per-unit types then go away, one unit at a time (section 3). A method that took `ServicingFlight f` takes
`SimFlight f`; a hook `Func<IList<X>>` becomes a read of `State.Flights` (filtered the way the web filters). Derived
values (`Intl`, a stand id) are computed by the method from the record, the way the web does.

**What does not change:** no rule, no number, no order of operations. Every unit's recorded vectors must still pass
byte for byte after its move; a vector that changes means the move was wrong. No web change, no golden change.

## 3. The order units move onto it

One branch per step; a step lands before the next starts, because every unit after it builds on the record (role
rule 7: shared state is declared once).

| Step | What | Size | Unblocks |
| --- | --- | --- | --- |
| 0 | **Record chore**: `Sim.Records.cs` with the full `SimFlight`, `FlightPosted`, `FlightWaiting`, `SimTruck`, `SimPerson`; `SimState.Trucks/People`; persist/load of the new fields, `NullKeys`. The old unit types stay. Test: a recorded web `state.flights/trucks/people` round-trips byte for byte. | 3 | all |
| 1 | **Hook views** (the type is a read-only subset fed by a hook): DayCloseWaitFlight, EmergencyFieldFlight, SupplyFlight, TickParkFlight, MroCandidateFlight, CartFlight, GroundTurnFlight, CateringTurnFlight, DepartureBagFlight, PremiumFeeFlight, ScheduleGaFlight. Three per task. | 4 tasks x 2 | S2 reads |
| 2 | **Arg views**: CommercialBillFlight, LedgerTurnFlight, Wave3TurnFlight, GroundTurnFlightRef, DepartureWaveFlight, DayCloseCrashFlight, DayCloseMxFlight, CartTruckRef. Three per task. | 3 tasks x 2 | day close in tick |
| 3 | **Spawned flights**: EmergencyFlight, ScheduleParkedFlight, HeloFlight (`HeloFlights` folds into `State.Flights`, `craft == "helo"`). | 3 | spawns in tick |
| 4 | **Own lists, flights**: StuckFlight (13 files, M16; path cells move to `Vec`), R5BFlight. | 3 + 2 | ATC/stuck in tick |
| 5 | **Trucks and people**: R5BTruck, StuckTruck, StuckPerson onto `SimState.Trucks/People`. | 2 | finishTruck |
| 6 | **Servicing**: ServicingFlight onto SimFlight; then T-887's beginServicing, beginBoarding, finishTruck (still need ArmGroundTurn, DeboardByStairs, BoardFromGate ported). | 2 + T-887 | T-887 |
| 7 | T-842 S2 `tick`, after its other ~44 unported callees (T-1035 list). | T-842 | cut-over |

Steps 1 and 2 can run in parallel with each other (disjoint files), not with step 0. Steps 3-5 touch `State.Flights`
writers, so one at a time. A unit branch still open on unity/t-* that holds one of these types gets the move after it
lands, not on top of it.

## 4. What the owner is asked

1. Yes / no to the record: grow `SimFlight`/`SimTruck`/`SimPerson` into the full web records on `SimState`, and move
   the units onto it in the order above.
2. Three-state fields: (a) `NullKeys` set on the record (proposed), or (b) a small `Opt<T>` wrapper per field
   (heavier, every reader changes).
3. Hall guests: leave for a later record (proposed), or fold into this one.

No build task is queued before the answer. After a yes, the Producer queues step 0 as a P0 chore and steps 1-2
`--after` it.
