# Rules seams: web callers (web side)

The full seam doc (switch lists, packs, `OnByDefault`) is the Unity repo's `docs/design/RULES_SEAM.md`. This page
holds the web half: which game files read each system's seam, so a switch-on knows whether a C# version would be
used at all.

A Unity host runs the sim pack built from `game/hatchfield/tools/replay/host.ts`
(`tools/replay/vite.sim.config.ts`). A switched-on system only changes the game if a file in that pack calls its
rules through the seam module (the file that reads `globalThis.__hatchfieldNative.<system>`). Calls between a
system's own source files stay TypeScript.

Check it: `node game/hatchfield/tools/t962/audit.mjs` lists, per system, whether the seam is in the pack and every
file that still imports a seamed rule straight from its source file (`PACK` = in the sim pack, `view` = browser
only). `src/game/seamCallers.test.ts` fails when a `PACK` line comes back.

## Routed by T-962 (batch 2 and batch 8/9 systems still OFF)

| System | Seam module | Sim callers now reading it |
| --- | --- | --- |
| fids | `fids/seam.ts` (re-exported by `fids/index.ts`) | `ownairline/fairAccess.ts`, `ownairline/view.ts` (`cityFor`) |
| content | `content/index.ts` | `game/sim.ts` (`opsAlertText`) |
| maps | `maps/index.ts` | `game/systems/weather/temperature.ts`, `game/systems/weather/tick.ts` |
| reports | `reports/seam.ts` (re-exported by `reports/index.ts`) | `game/sim.ts` (`mergePlaytestAndTycoon`) |
| pax | `pax/index.ts` | `checkin/allocate.ts`, `game/hallArrivals.ts`, `game/passportGate.ts`, `game/securityRisk.ts` |
| core-ops-late | `game/coreOpsLate.ts` | `game/sim.ts` (late buildings, security risk save), `build/placementGhost.ts` |
| guests | `game/hallSeam/guests.ts` | `game/advisor.ts`, `game/shopVisit.ts`, `game/terminal.ts` |
| hallnav | `game/hallSeam/hallnav.ts` | `game/hallZoning.ts`, `game/passportGate.ts` (sim.ts already did) |
| terminal | `game/hallSeam/terminal.ts` | `game/advisor.ts`, `dining.ts`, `hallCapacity.ts`, `hallGut.ts`, `hallNav.ts`, `hallRules.ts`, `hallV2Place.ts`, `litter.ts`, `terminalKit.ts`, `playtest/airportView.ts`, `terminalbuild/fittings.ts`, `terminalbuild/migrate.ts`, `terminalplay/facilities.ts`, `terminalplay/place.ts` |

Already read through their seam before T-962 (no direct import left in the pack): ownairline, tycoon, corehall,
paxnav. paxnav's `terminalbuild/verticals.ts` is also terminalbuild's own source, so `terminalbuild/` calls it as
TypeScript through `terminalbuild/index.ts`.

fids and reports keep the seam out of `index.ts` because those index files also export React panels and three.js
stages, which the headless pack must not pull in. `tools/t859/seam.mjs` and `tools/t858/seam.mjs` write their
blocks to `seam.ts` now.

## View-only: no rule call in the sim pack

These systems' rules are called only by browser views (`render/`, `ui/`), which the Unity pack does not contain.
Switching them on changes nothing a Unity build runs; their Unity counterparts are presentation work.

| System | Its only callers |
| --- | --- |
| people | `render/crew/figures.ts`, `render/hallNavCrowd.ts`, `render/hallService.ts`, `render/people/roles.ts`, `render/turnaroundCrew.ts` |
| phone | `ui/Hud.tsx`, `ui/phone/Phone.tsx` |

Browser-only callers of the routed systems above (left as TypeScript, not in the pack): fids `render/world/render.ts`;
pax `paxnav/paxnav.ts` (view half), `ui/timetable/checkInGhost.ts`; core-ops-late `playtest/commands.ts`,
`ui/Hud.tsx`, `ui/nav/BuildTray.tsx`; guests `ui/TerminalView.tsx`; hallnav `render/interior/interiorDraw.ts`;
terminal `render/interior/*`, `ui/TerminalView.tsx`.
