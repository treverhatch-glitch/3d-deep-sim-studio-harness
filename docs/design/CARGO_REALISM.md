# Cargo realism study (T-865)

**Question.** How is air cargo really handled, and what must Hatchfield change so a cargo turn looks and plays
differently from a passenger turn?

**Method note.** WebSearch/WebFetch were refused in this launched session, so nothing below was read live this
session. The procedures are standard public industry knowledge; the links are the public references to check
each claim against (marked *verify*). Numbers are typical ranges, not quotes. Original designs only: no real
airline, aircraft brand or livery is used. Hatchfield's own names (e.g. `b752f`) are the game's data.

## 1. Real procedures

### 1.1 Belly vs freighter
- **Belly cargo** rides in the lower deck of passenger aircraft. It is a by-product: the turn is set by the
  passenger timeline (deplane, clean, cater, board). Lower-deck holds take small containers (LD3 / "AKE") and
  half-width pallets; narrowbodies are usually bulk-loaded loose by belt loader.
- **Freighters** are cargo-only. Two decks: **main deck** (large pallets "PMC/PAG" and large containers, loaded
  through a side cargo door or nose door) and **lower deck** (small containers, bulk). No passengers, no jet
  bridge, no bus, no cabin cleaning or catering. Crew is 2-4 people, boarding by crew door/stairs.
- Sources: IATA Airport Handling Manual (AHM), ULD Regulations (iata.org/en/programs/cargo/unit-load-devices/);
  Wikipedia "Unit load device", "Cargo aircraft" (*verify*).

### 1.2 Unit load devices (ULDs)
- Cargo is built up into ULDs: **pallets** (nets over a stack) and **containers** (AKE/LD3 lower deck; larger
  main-deck containers). Built up in the cargo terminal, not at the aircraft. Lower-deck units are contoured
  to the fuselage; main-deck units are boxy.
- Each ULD has a tare weight, a max gross weight and a position on the load plan.

### 1.3 Equipment on the ramp
- **Main-deck loader (high loader, "K-loader" is a common name for the platform type)**: a scissor/platform
  truck that lifts a pallet to the main-deck sill (about 3-5 m) and rolls it in. Needs a clear front-side
  of the door.
- **Lower-deck container loader** (scissor, ~2-3 m): lifts containers to the belly sill; a second one is often
  used for aft hold.
- **Transporters / dollies**: flat trailers with roller beds, pulled in **trains of 3-6** by a baggage tug
  between cargo terminal and aircraft. Pallet dollies differ from container dollies.
- **Tugs / tractors** for dolly trains; **pushback tractor** (towbar/towbarless) at departure; **GPU**, **air
  start**, **fuel bowser or hydrant dispenser**; **de-icing** when needed.
- **Belt loader** only for loose/bulk lower-deck freight (narrowbody belly, mail bags).
- Source: IATA AHM sections on ground support equipment (*verify*); manufacturer airport-handling documents
  (the public "Airport Planning" / "Aircraft Characteristics for Airport Planning" PDFs of airframers) (*verify*).

### 1.4 Landside: trucks and the cargo terminal
- Freight reaches an airport by **road feeder service**: semi tractor-trailers (and vans) dock at the
  **cargo terminal's landside dock doors**, where freight is accepted, weighed, documented (airway bill),
  **screened** (X-ray, explosive-trace, or a known-consignor regime), stored in warehouse or **cold room**,
  and built up into ULDs.
- Trucks **do not normally drive to the aircraft**. Exceptions: **truck-to-aircraft direct** for oversized or
  urgent loads, and airside "ramp trucks" that carry ULD trains over the apron under escort with an airside
  driving permit. Import is the reverse: ULD train to terminal airside, **break-down**, customs, then to
  landside docks for pickup.
- Sources: TSA/EU air cargo screening regulations (tsa.gov "Air Cargo"; EU Reg. 2015/1998) (*verify*); IATA
  Cargo Handling Manual (*verify*).

### 1.5 Remote cargo stands
- Freighters usually park at **remote cargo stands/aprons** near the cargo terminal. **No jet bridge, no
  pax stairs, no buses.** Crew use a crew door or a small staircase. Ramp is lit, fenced, often needs
  **security-controlled** access and may be far from the passenger terminal.
- **Implication for the game:** a cargo stand needs a link to the **cargo terminal** (taxi road for ULD trains)
  but **not** to the passenger terminal.

### 1.6 Turnaround times (typical, game-tuned)
| Aircraft class | Real freighter turn | Real pax turn (similar size) |
|---|---|---|
| Regional/feeder turboprop freighter | 30-45 min | 20-30 min |
| Narrowbody freighter (the 757-class game type `b752f`) | 60-90 min | 35-50 min |
| Widebody freighter | 2-3 h | 60-120 min |
| Jumbo / outsize | 3-5 h | n/a |

(Heavily depends on load size: unloading 12-15 pallets main deck and reloading is the core cost.) Night ops
dominate express networks: banks of arrivals and departures around the same window (sort) (*verify* with carrier
ops pages and AHM).

### 1.7 Weight and balance, load control
- A **load plan** assigns each ULD to a position. The **loadmaster / load controller** computes weight and
  **centre of gravity** (CG) before departure and issues a **load sheet**. Heavy units go over the wing/near
  CG; limits per position and per running-load (floor loading, "running load" kg/m).
- If CG is out of limits: re-plan, offload a unit, or fuel tinkering. A mis-plan is a **delay**.
- The load plan is closed **at the cut-off** (a cargo cut-off ~60-120 min before departure for most
  freight): late freight misses the flight.
- Sources: IATA AHM load control; ICAO Annex 6 mass and balance (*verify*).

### 1.8 Special cargo
- **Dangerous goods (DG)**: IATA DGR classes (lithium batteries, flammable, etc.), special packaging,
  **NOTOC** (notification to captain), segregation, certain locations only on a freighter (cargo-aircraft-only
  labels), orange/red cargo tags. Extra acceptance checks, slower, can be **refused**.
  Source: IATA Dangerous Goods Regulations (iata.org/dgr) (*verify*).
- **Live animals (AVI)**: ventilated, temperature-controlled, last-in-first-out, minimal wait, **animal
  welfare** rules; priority handling and often a separate holding area.
- **Perishables (PER) / pharma**: **cold chain** with reefer rooms (+2/+8 C, -20 C, frozen), temperature
  loggers, active/passive containers; time out of the cold chain is tightly tracked.
- **Mail**: sorted by postal authority into bags/containers (bag ULDs), screened, mostly night bank, handled
  to contract cut-off times.
- **Outsize/heavy**: loaded with special **lift equipment** (crane, nose door), custom ground handling.

### 1.9 Nose-loading outsize freighter (late-game top tier)
- Real nose-loading freighters have a **hinged nose (and cockpit) that swings up** (or a front ramp on some
  designs) so very long items go straight in on the main deck (aircraft parts, turbines, wind-turbine
  blades, rocket/spacecraft stages). The nose must be un-docked, the **front landing gear "kneels"**, and
  **no passenger pass door or belly**.
- Handling needs: **a purpose-built stand with a ground-level loading area**, **ground-power and
  hydraulic** for the nose, a **lift/transfer platform** for oversized items, **special handling
  crew** (loadmaster, rigger), **long-slot booking** (2-6 h), and **permit/route** planning if trucks bring
  it over roads.
- Sources: Wikipedia "Cargo aircraft"/"Large cargo aircraft" for the class (*verify*); airframer "Airport
  Planning" documents.
- **Game design (original):** call it the "Atlas Prow" (working name, no real brand): an outsize freighter
  whose nose swings up; unlocked at the end of the cargo tech tree.

## 2. What Hatchfield does today (gap list)
Based on a read of `src/cargo`, `src/logistics`, `src/ramp` (types and loader selection) and the audio/camera
bindings. Not a full read of the Unity choreography: the Unity side needs a check by the engine team.

| Area | Today | Gap |
|---|---|---|
| Cargo terminal pipeline | `cargo/types.ts` has export stages (truck_dock, customs, screening, warehouse, cold_storage, build_up, ready) and import stages, handling units (loose/ake/pmc/oversize_piece), kinds (general/express/perishable/oversize/mail), belly vs freighter modes | Good model. No **dangerous goods** or **live animal** kinds, no cut-off, no **load plan / CG**. |
| Loaders | `logistics/types.ts`: `belt_loader`, `uld_loader`, `main_deck_loader`; cargo engine picks `main_deck_loader` or falls back to `uld_loader` | Selection is rules-only. The **ramp spot geometry** (`ramp/serviceSpots.ts`) is built around `belt_loader` at `plane_cargo_door_fwd`: there is **no main-deck loader spot** and no side-door socket. |
| Cargo vehicles | `cargoCapacityKg` on tugs; baggage train | No **dolly train** of ULD dollies with a different look, no **transporter**, no **reefer truck**, no **semi tractor-trailer** at the dock (LandsideTruck is a data row). |
| Pax vs cargo turn | `logistics/turnaround` shares the service list; audio binds `cargo_unload/cargo_load` to the ULD loader | A freighter turn still uses pax-style steps (gpu, fuel, door close, pushback). **No distinct choreography**: no pallet roll-in, no load-plan close. |
| Stands | A cargo kit stamps a Large stand | No **remote cargo stand** type that needs only a link to the cargo terminal. |
| Starter | `air_cargo_1` uses `b752f` (T-346 fix) | Top tier (`an124`-class) exists in data; **nose-loading handling is absent**. |

## 3. What Hatchfield should show

### 3.1 Distinct freighter turn choreography
Cargo turn steps (replaces the pax boarding block):
1. Chocks, GPU, crew door stair for crew.
2. Side/nose door opens; **main-deck loader docks** at the door sill.
3. **Unload**: pallets roll out on the loader onto **dollies**; a **tug** takes a **train of 3-5 dollies**
   to the cargo terminal airside dock.
4. **Lower-deck unload** with a lower-deck container loader (concurrent with main deck).
5. **Fuel** (hydrant or bowser) in parallel (rules already have fuel).
6. **Load**: ULD train comes back; loader raises, pallets roll in; **loadmaster closes the load plan**.
7. **Weight and balance check** (a visible clipboard / tablet beat, small time).
8. Door close, tug, pushback.
No jet bridge, no buses, no boarding, no cabin clean, no catering. **Time shape differs**: long linear
unload/load phases, fewer parallel services.

### 3.2 Vehicles (original art)
- Main-deck loader (platform with scissor lift), lower-deck container loader, transporter dolly (roller
  bed), pallet dolly, ULD dolly train + tug, reefer truck (cold chain), semi tractor-trailer at the cargo
  terminal dock, DG-marked truck, live-animal van.

### 3.3 Stand types
- **Remote cargo stand**: no terminal link needed; **requires** a link to a cargo terminal (taxi/ULD road).
- **Cargo terminal stand** (apron adjacent to terminal airside): the shortest dolly path = shorter turn.
- **Outsize stand**: for the nose-loading freighter; needs the open ground in front.

### 3.4 Turnaround times in game (per size)
Use the table in section 1.6. Freighter turns should be **~1.5-2x a pax turn** of the same size; shorter
on a cargo-terminal stand, longer if the dolly path is far (this makes layout matter, which matches the
"bottlenecks come from player choices" rule).

### 3.5 Special cargo as play
- DG: extra screening step and a sometimes-refused load; fine if a DG-trained staff count is short.
- Live animals: tight window; if late, penalty.
- Perishables: **reefer** room capacity; time out of the cold chain is a failure cause.
- Mail/express: night-bank bonus for hitting a cut-off.
- All uses existing "bottlenecks from player choices".

### 3.6 Late-game top tier: the outsize nose-loading freighter
- Unlock: end of cargo tech tree + a heavy stand + a long runway.
- Choreography: nose up (animated hinge), nose-front **loader platform** and **lift/transfer** for the
  oversize piece, **special crew** (loadmaster, riggers), **permit** step if a road convoy brings the piece.
- Contracts: oversize (aircraft parts, turbine, spacecraft stage) with high pay and long slots (3-5 h).
- Failure mode: missing outsize stand or lift = contract failed.

## 4. Numbered task list (after the C# translation and switch-ON)
Rules (web `src`, then Unity port):
1. **Cargo kinds** `dangerous` and `live` in `cargo/types.ts`: handling rules, acceptance step, refusal.
2. **Cut-off rule**: export cut-off before departure; late freight misses the flight.
3. **Load plan and CG**: simple position/CG check at load close; failure = a delay.
4. **Freighter turnaround profile** in `logistics`: no boarding/cleaning/catering; cargo steps from 3.1;
   **turn time per size** in config.
5. **Remote cargo stand** type that needs only a cargo-terminal link (placement rule).
6. **Dolly train** rules: train length, tug capacity, path length effect on turn time.
7. **Outsize freighter** tier, outsize stand and lift; contract kind `oversize` hooks.
8. **Night bank** bonus for mail/express.

Unity choreography:
9. **Main-deck loader spot** and side-door socket in the ramp spot audit.
10. **Dolly train and loader choreography** (roll-in/roll-out), crew door stair, no-boarding turn.
11. **Nose-up animation** and outsize loading sequence.
12. **Semi truck at the dock**, reefer truck, DG/live-animal visuals.

Art:
13. Vehicle set from 3.2 (original, no brand marks).
14. Remote cargo stand ground paint, outsize stand, nose-loading freighter model with nose hinge.
15. Cargo terminal dock doors and cold room interiors.

## 5. Sources (to verify; WebSearch was refused this session)
- IATA Airport Handling Manual (AHM), Cargo Handling Manual, ULD Regulations: iata.org/en/programs/cargo/
- IATA Dangerous Goods Regulations: iata.org/en/publications/dgr/
- TSA air cargo screening: tsa.gov/for-industry/air-cargo
- EU Implementing Reg. 2015/1998 (aviation security, cargo): eur-lex.europa.eu
- ICAO Annex 6 and Doc 9284 (dangerous goods): icao.int
- Airframer "Airport Planning" publications (public PDFs) for door sill heights and loaders.
- Wikipedia: "Unit load device", "Cargo aircraft", "Aviation ground handling".
