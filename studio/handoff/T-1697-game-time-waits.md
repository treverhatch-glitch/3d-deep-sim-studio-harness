# T-1697: game-time waits in the game's tests (migration contract)

Read-only `git grep` of unity/main 1c6e888c (read 2026-12-15; it was 6cc2c63e at Gate 0 on 12-13), test folders only (`Assets/Tests`, `Assets/**/Tests`), for the clocks that make a test wait
in real time: `realtimeSinceStartup`, `unscaledTime`/`unscaledDeltaTime`, `WaitForSeconds*`, `Stopwatch.StartNew`,
`DateTime.Now`. 559 lines in 126 files (550 deadline or stopwatch reads, 4 fixed sleeps, 5 wall-clock reads).
The brief's figure of 113 counted waits; this list is every line that reads a real clock, so one wait loop is several lines.

## The harness side (shipped in this branch)

- `harness/game-clock.mjs`: a fixed-tick, seeded clock with no real-time sleep (`createClock`, `waitGame`, `waitUntil`, `run`).
  Two runs with the same seed give the same tick trace (qa/selftest-c5-clock.mjs).
- A studio that sets `engines.<engine>.play.lockstep: { "tickHz": 60, "seed": 1 }` has its land command told the fixed
  tick, the seed and the stored dev speed as `run.lockstep` in the `STUDIO_ENGINE_TUNE` JSON (harness/land-contract.mjs
  lists it; the land script echoes it once it honours it). No new environment variable.

## The replacement patterns (game repository work)

| Today | Replace with |
| --- | --- |
| `yield return new WaitForSeconds(N)` / `WaitForSecondsRealtime(N)` | wait in game time: advance the simulation clock by N game seconds (N * tickHz fixed ticks) instead of sleeping N real seconds |
| `var deadline = Time.realtimeSinceStartup + N; while (!cond && Time.realtimeSinceStartup < deadline) yield return null;` | poll the condition once per fixed tick with a timeout in game seconds |
| `Stopwatch.StartNew()` used as a test timeout | the same: a timeout in game seconds on the simulation clock |
| a `yield return null` counted N times | step exactly N fixed ticks |
| a `Stopwatch` or `realtimeSinceStartup` that MEASURES performance (a budget in real ms) | leave it: a performance measure is real time by definition; tag the test so it is not run at dev speed |

One helper in the test assembly (a `GameWait` with `Seconds(n)`, `Until(cond, timeoutGameSeconds)`, `Ticks(n)` reading
the tick rate of `run.lockstep`) replaces every loop below; a file is done when it no longer reads a real clock outside a performance measure.
Expected saving (the brief's estimate, not measured here): 6 to 10 minutes of the Play stage at dev speed.

## Every line, by file


### Assets/Tests/EditMode/NativeSwitchTests.cs (2)

- 57: `var clock = Stopwatch.StartNew();` -> until
- 117: `var clock = Stopwatch.StartNew();` -> until

### Assets/Tests/EditMode/RulesPackTests.cs (1)

- 106: `File.SetLastWriteTimeUtc(pack, DateTime.UtcNow.AddMinutes(1));` -> other

### Assets/Tests/EditMode/RulesReplayTests.cs (1)

- 34: `var clock = Stopwatch.StartNew();` -> until

### Assets/Tests/EditMode/Sim/CSharpLivePathTests.cs (1)

- 111: `var sw = System.Diagnostics.Stopwatch.StartNew();` -> until

### Assets/Tests/EditMode/Sim/CrowdTests.cs (1)

- 299: `var sw = Stopwatch.StartNew();` -> until

### Assets/Tests/EditMode/Sim/FlowTests.cs (1)

- 414: `var sw = Stopwatch.StartNew();` -> until

### Assets/Tests/PlayMode/Crowd/CrowdPerfPlayModeTests.cs (2)

- 279: `float dt = Mathf.Clamp(Time.unscaledDeltaTime, 1f / 240f, 0.1f);` -> until
- 371: `st.Frame.Add(Time.unscaledDeltaTime * 1000f);` -> until

### Assets/Tests/PlayMode/EmergencyDrillPlayModeTests.cs (3)

- 38: `float deadline = Time.realtimeSinceStartup + 120;` -> until
- 39: `while (!drill.AllArrived && Time.realtimeSinceStartup < deadline) yield return null;` -> until
- 44: `while (drill.Runs.Any(r => r.Working < work) && Time.realtimeSinceStartup < deadline + 30) yield return null;` -> until

### Assets/Tests/PlayMode/FireStationBaysPlayModeTests.cs (6)

- 89: `float deadline = Time.realtimeSinceStartup + 90;` -> until
- 91: `while (!drill.AllArrived && Time.realtimeSinceStartup < deadline)` -> until
- 134: `float deadline = Time.realtimeSinceStartup + 60;` -> until
- 135: `while (driver.Layout == null && Time.realtimeSinceStartup < deadline) yield return null;` -> until
- 141: `deadline = Time.realtimeSinceStartup + 30;` -> until
- 142: `while (Time.realtimeSinceStartup < deadline)` -> until

### Assets/Tests/PlayMode/Proofs/Group1/SystemProofsGroup1.cs (4)

- 82: `float deadline = Time.realtimeSinceStartup + 50;` -> until
- 83: `while (driver.Latest == null && Time.realtimeSinceStartup < deadline) yield return null;` -> until
- 93: `float deadline = Time.realtimeSinceStartup + EffectSeconds;` -> until
- 95: `while (!ok && Time.realtimeSinceStartup < deadline)` -> until

### Assets/Tests/PlayMode/Proofs/Group2/SystemProofsGroup2Live.cs (6)

- 75: `float start = Time.realtimeSinceStartup;` -> until
- 86: `while (driver.Latest == null && Time.realtimeSinceStartup < deadline) yield return null;` -> until
- 94: `while (Time.realtimeSinceStartup < deadline)` -> until
- 109: `Debug.Log($"[proof-g2] tick {ticks} day {last.Day}, {Time.realtimeSinceStartup - start:F1} s; cash {cash0:F0} -> {last.Cash:F0}, flights {last.Flights` -> until
- 125: `float modeDeadline = Time.realtimeSinceStartup + 10;` -> until
- 126: `while (mode == null && Time.realtimeSinceStartup < modeDeadline) yield return null;` -> until

### Assets/Tests/PlayMode/Proofs/Group4/SystemProofsGroup4.cs (4)

- 84: `float deadline = Time.realtimeSinceStartup + 50;` -> until
- 85: `while (driver.Latest == null && Time.realtimeSinceStartup < deadline) yield return null;` -> until
- 96: `float deadline = Time.realtimeSinceStartup + EffectSeconds;` -> until
- 98: `while (!ok && Time.realtimeSinceStartup < deadline)` -> until

### Assets/Tests/PlayMode/SliceAircraftClearancePlayModeTests.cs (4)

- 40: `float deadline = Time.realtimeSinceStartup + 60;` -> until
- 41: `while (driver.Layout == null && Time.realtimeSinceStartup < deadline) yield return null;` -> until
- 54: `float until = Time.realtimeSinceStartup + 150;   // ~150 s real at 5x: a city-start turnaround from block-in to push` -> until
- 55: `while (Time.realtimeSinceStartup < until)` -> until

### Assets/Tests/PlayMode/SliceAircraftFlaresLive.cs (4)

- 43: `float deadline = Time.realtimeSinceStartup + 120;` -> until
- 44: `while ((driver.Latest == null || driver.Layout == null) && Time.realtimeSinceStartup < deadline) yield return null;` -> until
- 67: `deadline = Time.realtimeSinceStartup + 8 * 60;` -> until
- 68: `while (Time.realtimeSinceStartup < deadline)` -> until

### Assets/Tests/PlayMode/SliceAircraftLightsLive.cs (4)

- 47: `float deadline = Time.realtimeSinceStartup + 120;` -> until
- 48: `while ((driver.Latest == null || driver.Layout == null) && Time.realtimeSinceStartup < deadline) yield return null;` -> until
- 72: `deadline = Time.realtimeSinceStartup + 8 * 60;` -> until
- 73: `while (Time.realtimeSinceStartup < deadline)` -> until

### Assets/Tests/PlayMode/SliceAircraftSocketsLive.cs (4)

- 164: `float deadline = Time.realtimeSinceStartup + 120;` -> until
- 165: `while ((driver.Latest == null || driver.Layout == null) && Time.realtimeSinceStartup < deadline) yield return null;` -> until
- 185: `deadline = Time.realtimeSinceStartup + 6 * 60;` -> until
- 186: `while (Time.realtimeSinceStartup < deadline)` -> until

### Assets/Tests/PlayMode/SliceAirfieldKitTests.cs (2)

- 40: `float deadline = Time.realtimeSinceStartup + 120;` -> until
- 42: `while ((driver.Layout == null || (kit = GameObject.Find(AirfieldKit.RootName)) == null) && Time.realtimeSinceStartup < deadline) yield return null;` -> until

### Assets/Tests/PlayMode/SliceAirfieldLightsNightShots.cs (2)

- 58: `float deadline = Time.realtimeSinceStartup + 120;` -> until
- 59: `while ((driver.Layout == null || (lights = GameObject.Find("Airfield lights")) == null) && Time.realtimeSinceStartup < deadline) yield return null;` -> until

### Assets/Tests/PlayMode/SliceAirlineBoardPlayModeTests.cs (2)

- 38: `float deadline = Time.realtimeSinceStartup + seconds;` -> until
- 39: `while (!done() && Time.realtimeSinceStartup < deadline) yield return null;` -> until

### Assets/Tests/PlayMode/SliceAirlinesDealsPlayModeTests.cs (6)

- 48: `float deadline = Time.realtimeSinceStartup + 90;` -> until
- 49: `while ((driver.Latest == null || ui.Root == null || ui.Root.panel == null || driver.Menu == null) && Time.realtimeSinceStartup < deadline) yield retur` -> until
- 71: `float deadline = Time.realtimeSinceStartup + seconds;` -> until
- 72: `while (!done() && Time.realtimeSinceStartup < deadline) yield return null;` -> until
- 90: `float deadline = Time.realtimeSinceStartup + 240;` -> until
- 91: `while (driver.Menu.Offer == null && Time.realtimeSinceStartup < deadline)` -> until

### Assets/Tests/PlayMode/SliceAirportDockShots.cs (4)

- 54: `float deadline = Time.realtimeSinceStartup + 90;` -> until
- 55: `while ((driver.Latest == null || driver.Menu == null || ui.Root == null || ui.Root.panel == null) && Time.realtimeSinceStartup < deadline) yield retur` -> until
- 154: `float wait = Time.realtimeSinceStartup + 5;` -> until
- 155: `while (results == before && Time.realtimeSinceStartup < wait) yield return null;` -> until

### Assets/Tests/PlayMode/SliceAirsideShots.cs (12)

- 55: `float deadline = Time.realtimeSinceStartup + 90;` -> until
- 56: `while ((driver.Latest == null || driver.Menu == null || !ui.AirsideInstalled) && Time.realtimeSinceStartup < deadline) yield return null;` -> until
- 76: `float refreshed = Time.realtimeSinceStartup + 0.6f;   // the hook's refresh (0.25 s, real time) has drawn the latest menu` -> until
- 77: `while (Time.realtimeSinceStartup < refreshed) yield return null;` -> until
- 90: `float by = Time.realtimeSinceStartup + 30;` -> until
- 91: `while (driver.Menu.BuyVehicles.First(v => v.Kind == kind).Owned <= ownedBefore && Time.realtimeSinceStartup < by) yield return null;` -> until
- 96: `float drawnBy = Time.realtimeSinceStartup + 5;` -> until
- 97: `while (!Texts(ui.AirsideBody(AirsidePanel.FleetTab)).Any(t => t.Contains(want)) && Time.realtimeSinceStartup < drawnBy) yield return null;` -> until
- 131: `float warmBy = Time.realtimeSinceStartup + 240;` -> until
- 132: `while (driver.Latest.Tick == 0 && Time.realtimeSinceStartup < warmBy) yield return null;` -> until
- 135: `float runBy = Time.realtimeSinceStartup + 20;` -> until
- 136: `while (driver.Latest.Tick <= tickBefore && Time.realtimeSinceStartup < runBy) yield return null;` -> until

### Assets/Tests/PlayMode/SliceApronCrewPlayModeTests.cs (2)

- 45: `float deadline = Time.realtimeSinceStartup + 9 * 60;` -> until
- 46: `while (Time.realtimeSinceStartup < deadline)` -> until

### Assets/Tests/PlayMode/SliceAtmosphereFollowsSunLive.cs (2)

- 57: `float deadline = Time.realtimeSinceStartup + 120;` -> until
- 58: `while ((driver.Layout == null || driver.Latest == null) && Time.realtimeSinceStartup < deadline) yield return null;` -> until

### Assets/Tests/PlayMode/SliceAtmosphereTests.cs (2)

- 46: `float deadline = Time.realtimeSinceStartup + 120;` -> until
- 47: `while ((driver.Layout == null || driver.Latest == null) && Time.realtimeSinceStartup < deadline) yield return null;` -> until

### Assets/Tests/PlayMode/SliceBuildFlowTests.cs (2)

- 34: `float deadline = Time.realtimeSinceStartup + seconds;` -> until
- 35: `while (!ok() && Time.realtimeSinceStartup < deadline) yield return null;` -> until

### Assets/Tests/PlayMode/SliceBuildingMaterialsPlayModeTests.cs (2)

- 46: `float deadline = Time.realtimeSinceStartup + 120;` -> until
- 47: `while (Time.realtimeSinceStartup < deadline)` -> until

### Assets/Tests/PlayMode/SliceBusyApronLive.cs (6)

- 46: `float deadline = Time.realtimeSinceStartup + 120;` -> until
- 47: `while ((driver.Latest == null || driver.Layout == null) && Time.realtimeSinceStartup < deadline) yield return null;` -> until
- 65: `deadline = Time.realtimeSinceStartup + StudioDevSpeed.Seconds(8 * 60);` -> until
- 66: `while (Time.realtimeSinceStartup < deadline)` -> until
- 70: `if (Time.realtimeSinceStartup < nextCheck) continue;` -> until
- 71: `nextCheck = Time.realtimeSinceStartup + checkEvery;` -> until

### Assets/Tests/PlayMode/SliceCapacityBarsShots.cs (2)

- 52: `float deadline = Time.realtimeSinceStartup + 90;` -> until
- 53: `while ((driver.Latest == null || driver.Menu == null || ui.Root == null || ui.Root.panel == null) && Time.realtimeSinceStartup < deadline) yield retur` -> until

### Assets/Tests/PlayMode/SliceCarShots.cs (2)

- 63: `float deadline = Time.realtimeSinceStartup + 90;` -> until
- 64: `while ((driver.Latest == null || driver.Layout == null) && Time.realtimeSinceStartup < deadline) yield return null;` -> until

### Assets/Tests/PlayMode/SliceCentreCardShots.cs (2)

- 38: `float deadline = Time.realtimeSinceStartup + seconds;` -> until
- 39: `while (!ok() && Time.realtimeSinceStartup < deadline) yield return null;` -> until

### Assets/Tests/PlayMode/SliceCheckInStaffShots.cs (5)

- 53: `float deadline = Time.realtimeSinceStartup + 120;` -> until
- 54: `while (hall.Layout == null && Time.realtimeSinceStartup < deadline) yield return null;` -> until
- 66: `deadline = Time.realtimeSinceStartup + 150;` -> until
- 67: `while (Time.realtimeSinceStartup < deadline)` -> until
- 71: `bool late = Time.realtimeSinceStartup > deadline - 60;` -> until

### Assets/Tests/PlayMode/SliceChoreographyPlayModeTests.cs (9)

- 49: `float testStart = Time.realtimeSinceStartup;` -> until
- 65: `float deadline = Time.realtimeSinceStartup + 90;` -> until
- 66: `while ((driver.Latest == null || driver.Layout == null) && Time.realtimeSinceStartup < deadline) yield return null;` -> until
- 70: `deadline = Time.realtimeSinceStartup + 300;` -> until
- 71: `while (id == null && Time.realtimeSinceStartup < deadline)` -> until
- 97: `while (gse.GameTime - followFrom < FollowGameSeconds && Time.realtimeSinceStartup < deadline)` -> until
- 194: `Debug.Log($"[slice-choreo] followed {gse.GameTime - followFrom:F1} game s (cap {FollowGameSeconds:F0}) in {Time.realtimeSinceStartup - testStart:F0} s` -> until
- 253: `float t0 = Time.realtimeSinceStartup;` -> until
- 256: `float ms = (Time.realtimeSinceStartup - t0) * 1000f / N;` -> until

### Assets/Tests/PlayMode/SliceCivCarTests.cs (3)

- 54: `float deadline = Time.realtimeSinceStartup + 240;` -> until
- 55: `while ((driver.Latest == null || driver.Layout == null || builder.BuiltLayout == null) && Time.realtimeSinceStartup < deadline) yield return null;` -> until
- 106: `for (int i = 0; i < 40; i++) { yield return null; into.Add(Time.unscaledDeltaTime * 1000f); }` -> until

### Assets/Tests/PlayMode/SliceCloseShotsTests.cs (2)

- 39: `float deadline = Time.realtimeSinceStartup + 120;` -> until
- 40: `while ((driver.Latest == null || driver.Layout == null) && Time.realtimeSinceStartup < deadline) yield return null;` -> until

### Assets/Tests/PlayMode/SliceCommandBarLive.cs (9)

- 54: `float deadline = Time.realtimeSinceStartup + 90;` -> until
- 55: `while ((driver.Latest == null || ui.Root == null || ui.Root.panel == null) && Time.realtimeSinceStartup < deadline) yield return null;` -> until
- 70: `float flightBy = Time.realtimeSinceStartup + 180;` -> until
- 72: `while (Time.realtimeSinceStartup < flightBy)` -> until
- 93: `float settleBy = Time.realtimeSinceStartup + 20;` -> until
- 96: `float tickAt = Time.realtimeSinceStartup;` -> until
- 98: `while (Time.realtimeSinceStartup < settleBy)` -> until
- 102: `if (driver.Latest.Tick != lastTick) { lastTick = driver.Latest.Tick; tickAt = Time.realtimeSinceStartup; }` -> until
- 106: `if (still >= 10 && Time.realtimeSinceStartup - tickAt >= 3) break;` -> until

### Assets/Tests/PlayMode/SliceControlStyleShots.cs (4)

- 34: `float deadline = Time.realtimeSinceStartup + seconds;` -> until
- 35: `while (!ok() && Time.realtimeSinceStartup < deadline) yield return null;` -> until
- 41: `float until = Time.realtimeSinceStartup + seconds;` -> until
- 42: `while (Time.realtimeSinceStartup < until) yield return null;` -> until

### Assets/Tests/PlayMode/SliceCouncilPlayModeTests.cs (2)

- 36: `float deadline = Time.realtimeSinceStartup + seconds;` -> until
- 37: `while (!done() && Time.realtimeSinceStartup < deadline) yield return null;` -> until

### Assets/Tests/PlayMode/SliceCrewSeatPlayModeTests.cs (2)

- 263: `float deadline = Time.realtimeSinceStartup + 8 * 60;` -> until
- 266: `while (Time.realtimeSinceStartup < deadline && misplaced == null && overlap == null)` -> until

### Assets/Tests/PlayMode/SliceDaytimeLookTests.cs (2)

- 52: `float deadline = Time.realtimeSinceStartup + 120;` -> until
- 53: `while ((driver.Layout == null || driver.Latest == null) && Time.realtimeSinceStartup < deadline) yield return null;` -> until

### Assets/Tests/PlayMode/SliceDecalBleedShots.cs (4)

- 107: `float deadline = Time.realtimeSinceStartup + 120;` -> until
- 109: `while ((driver.Layout == null || (airport = builder.transform.Find("Airport (from rules)")) == null) && Time.realtimeSinceStartup < deadline)` -> until
- 117: `float settle = Time.realtimeSinceStartup + 3f;` -> until
- 118: `while (Time.realtimeSinceStartup < settle) yield return null;` -> until

### Assets/Tests/PlayMode/SliceEnvironmentShots.cs (7)

- 82: `float deadline = Time.realtimeSinceStartup + 90;` -> until
- 83: `while ((driver.Latest == null || driver.Layout == null) && Time.realtimeSinceStartup < deadline) yield return null;` -> until
- 87: `deadline = Time.realtimeSinceStartup + 300;` -> until
- 88: `while (id == null && Time.realtimeSinceStartup < deadline)` -> until
- 99: `deadline = Time.realtimeSinceStartup + 240;` -> until
- 100: `while (Time.realtimeSinceStartup < deadline)` -> until
- 107: `bool kitOut = g.Kit == null || g.Kit.ChocksOn && g.Kit.ConesPlaced > 0 || Time.realtimeSinceStartup > deadline - 60;` -> until

### Assets/Tests/PlayMode/SliceFinancesChartsPlayModeTests.cs (6)

- 48: `float deadline = Time.realtimeSinceStartup + 90;` -> until
- 49: `while ((driver.Latest == null || driver.Menu == null || ui.Root == null || ui.Root.panel == null) && Time.realtimeSinceStartup < deadline) yield retur` -> until
- 60: `deadline = Time.realtimeSinceStartup + 15 * 60;` -> until
- 61: `while ((driver.Latest.Day <= day0 || driver.Latest.LedgerToday == null || driver.Latest.LedgerToday.Day <= day0) && Time.realtimeSinceStartup < deadli` -> until
- 72: `float more = Time.realtimeSinceStartup + 20;` -> until
- 73: `while (Time.realtimeSinceStartup < more) { if (driver.RulesPaused || driver.Clock.Paused) driver.PressClock("speed.5"); yield return null; }` -> until

### Assets/Tests/PlayMode/SliceFinancesShots.cs (4)

- 56: `float deadline = Time.realtimeSinceStartup + 90;` -> until
- 57: `while ((driver.Latest == null || driver.Menu == null || ui.Root == null || ui.Root.panel == null || ui.HubSheet == null) && Time.realtimeSinceStartup ` -> until
- 62: `float runUntil = Time.realtimeSinceStartup + 20;` -> until
- 63: `while (Time.realtimeSinceStartup < runUntil) { if (driver.RulesPaused || driver.Clock.Paused) driver.PressClock("speed.1"); yield return null; }` -> until

### Assets/Tests/PlayMode/SliceFirstStepsLayerPlayModeTests.cs (4)

- 45: `float t0 = Time.realtimeSinceStartup;` -> until
- 46: `while (!(driver.Latest != null && driver.Menu != null && ui.Root != null && ui.Root.panel != null) && Time.realtimeSinceStartup - t0 < 90) yield retur` -> until
- 54: `float cardWait = Time.realtimeSinceStartup + 30;` -> until
- 55: `while (!steps.Visible && Time.realtimeSinceStartup < cardWait) yield return null;` -> until

### Assets/Tests/PlayMode/SliceFirstStepsPlayModeTests.cs (12)

- 92: `float t0 = Time.realtimeSinceStartup;` -> until
- 93: `while (!(driver.Latest != null && driver.Menu != null && ui.Root != null && ui.Root.panel != null) && Time.realtimeSinceStartup - t0 < 90) yield retur` -> until
- 105: `float letterWait = Time.realtimeSinceStartup + 6 * 60;` -> until
- 106: `while (driver.Menu?.Offer == null && Time.realtimeSinceStartup < letterWait)` -> until
- 121: `float cardWait = Time.realtimeSinceStartup + 5;` -> until
- 122: `while (steps.Shown?.Stage != FirstSteps.Stage.SignLetter && Time.realtimeSinceStartup < cardWait) yield return null;` -> until
- 138: `float signWait = Time.realtimeSinceStartup + 30;` -> until
- 139: `while (!acts.Exists(x => x.a.Type == "signOffer") && Time.realtimeSinceStartup < signWait) yield return null;` -> until
- 143: `float rosterWait = Time.realtimeSinceStartup + 10;` -> until
- 144: `while (FirstSteps.Signed(driver.Latest) == 0 && Time.realtimeSinceStartup < rosterWait) yield return null;` -> until
- 153: `float flightWait = Time.realtimeSinceStartup + 6 * 60;` -> until
- 154: `while (!FirstSteps.AnyLanded(driver.Latest) && Time.realtimeSinceStartup < flightWait)` -> until

### Assets/Tests/PlayMode/SliceFlightStripsLive.cs (8)

- 52: `float deadline = Time.realtimeSinceStartup + 90;` -> until
- 53: `while ((driver.Latest == null || ui.Root == null || ui.Root.panel == null) && Time.realtimeSinceStartup < deadline) yield return null;` -> until
- 63: `float flightBy = Time.realtimeSinceStartup + 180;` -> until
- 64: `while (ActiveCount(driver.Latest) == 0 && Time.realtimeSinceStartup < flightBy) yield return null;` -> until
- 186: `float deadline = Time.realtimeSinceStartup + 90;` -> until
- 187: `while ((driver.Latest == null || ui.Root == null || ui.Root.panel == null) && Time.realtimeSinceStartup < deadline) yield return null;` -> until
- 195: `float runBy = Time.realtimeSinceStartup + 8 * 60;` -> until
- 196: `while (ActiveCount(driver.Latest) < 6 && Time.realtimeSinceStartup < runBy)` -> until

### Assets/Tests/PlayMode/SliceFreehandCallGapPlayModeTests.cs (6)

- 46: `float t0 = Time.realtimeSinceStartup;` -> until
- 47: `while (!(driver.Latest != null && driver.Menu != null && ui.Root != null && ui.Root.panel != null) && Time.realtimeSinceStartup - t0 < 90) yield retur` -> until
- 56: `float buyWait = Time.realtimeSinceStartup + 30;` -> until
- 57: `while (bought == null && Time.realtimeSinceStartup < buyWait) yield return null;` -> until
- 63: `float cardWait = Time.realtimeSinceStartup + 20;` -> until
- 64: `while (!(steps.Shown?.Hint ?? "").StartsWith("No airline can write yet") && Time.realtimeSinceStartup < cardWait) yield return null;` -> until

### Assets/Tests/PlayMode/SliceGameOverPlayModeTests.cs (2)

- 44: `float t0 = Time.realtimeSinceStartup;` -> until
- 45: `while (driver.Latest == null && !(driver.Note ?? "").StartsWith("No rules file") && Time.realtimeSinceStartup - t0 < 120) yield return null;` -> until

### Assets/Tests/PlayMode/SliceGroundGrassColourTests.cs (4)

- 50: `float deadline = Time.realtimeSinceStartup + 120;` -> until
- 51: `while ((driver.Layout == null || driver.Latest == null || GameObject.Find(AirportRootName) == null) && Time.realtimeSinceStartup < deadline) yield ret` -> until
- 55: `deadline = Time.realtimeSinceStartup + 60;` -> until
- 56: `while (GameObject.Find(Pass2RootName) == null && Time.realtimeSinceStartup < deadline) yield return null;` -> until

### Assets/Tests/PlayMode/SliceGroundMarkingsTests.cs (2)

- 43: `float deadline = Time.realtimeSinceStartup + 120;` -> until
- 44: `while ((driver.Layout == null || builder.GroundMarkingsView == null) && Time.realtimeSinceStartup < deadline)` -> until

### Assets/Tests/PlayMode/SliceGseLightsLive.cs (4)

- 40: `float testStart = Time.realtimeSinceStartup;` -> until
- 51: `float deadline = Time.realtimeSinceStartup + 300;` -> until
- 52: `while ((driver.Latest == null || driver.Layout == null) && Time.realtimeSinceStartup < deadline) yield return null;` -> until
- 77: `while (ok.Count < KindsWanted && Time.realtimeSinceStartup < deadline)` -> until

### Assets/Tests/PlayMode/SliceHallCameraBoundsTests.cs (2)

- 44: `float deadline = Time.realtimeSinceStartup + 120;` -> until
- 45: `while (hall.Layout == null && Time.realtimeSinceStartup < deadline) yield return null;` -> until

### Assets/Tests/PlayMode/SliceHallGhostPlayModeTests.cs (2)

- 42: `float deadline = Time.realtimeSinceStartup + seconds;` -> until
- 43: `while (!ok() && Time.realtimeSinceStartup < deadline) yield return null;` -> until

### Assets/Tests/PlayMode/SliceHeroAircraftPlayModeTests.cs (4)

- 96: `float until = Time.realtimeSinceStartup + 0.3f;` -> until
- 98: `while (Time.realtimeSinceStartup < until || frames < 5) { frames++; yield return null; Sample(); }` -> until
- 113: `until = Time.realtimeSinceStartup + 0.5f;` -> until
- 115: `while (Time.realtimeSinceStartup < until || frames < 10) { frames++; yield return null; Sample(); }` -> until

### Assets/Tests/PlayMode/SliceHeroGse2PlayModeTests.cs (2)

- 126: `float deadline = Time.realtimeSinceStartup + 12 * 60;` -> until
- 127: `while (!plugged && Time.realtimeSinceStartup < deadline)` -> until

### Assets/Tests/PlayMode/SliceHeroGseLatePlayModeTests.cs (2)

- 69: `float deadline = Time.realtimeSinceStartup + 12 * 60;` -> until
- 70: `while (!(stairsDocked && towed) && Time.realtimeSinceStartup < deadline)` -> until

### Assets/Tests/PlayMode/SliceHeroGsePlayModeTests.cs (2)

- 46: `float deadline = Time.realtimeSinceStartup + 12 * 60;` -> until
- 47: `while (!(tugEngaged && beltUp && scrolled) && Time.realtimeSinceStartup < deadline)` -> until

### Assets/Tests/PlayMode/SliceHotkeyShots.cs (2)

- 50: `float deadline = Time.realtimeSinceStartup + 90;` -> until
- 51: `while ((driver.Latest == null || driver.Menu == null || ui.Root == null || ui.Root.panel == null || ui.Groups.Count == 0) && Time.realtimeSinceStartup` -> until

### Assets/Tests/PlayMode/SliceHubProgressPlayModeTests.cs (4)

- 44: `float deadline = Time.realtimeSinceStartup + 90;` -> until
- 45: `while ((driver.Latest == null || ui.Root == null || ui.Root.panel == null) && Time.realtimeSinceStartup < deadline) yield return null;` -> until
- 62: `float deadline = Time.realtimeSinceStartup + seconds;` -> until
- 63: `while (!done() && Time.realtimeSinceStartup < deadline) yield return null;` -> until

### Assets/Tests/PlayMode/SliceHubRestyleShots.cs (4)

- 37: `float deadline = Time.realtimeSinceStartup + seconds;` -> until
- 38: `while (!ok() && Time.realtimeSinceStartup < deadline) yield return null;` -> until
- 44: `float until = Time.realtimeSinceStartup + seconds;` -> until
- 45: `while (Time.realtimeSinceStartup < until) yield return null;` -> until

### Assets/Tests/PlayMode/SliceHubShots.cs (4)

- 56: `float deadline = Time.realtimeSinceStartup + 90;` -> until
- 57: `while ((driver.Latest == null || ui.Root == null || ui.Root.panel == null || ui.HubSheet == null) && Time.realtimeSinceStartup < deadline) yield retur` -> until
- 73: `float runBy = Time.realtimeSinceStartup + 20;` -> until
- 74: `while (driver.Latest.Tick <= tickBefore && Time.realtimeSinceStartup < runBy) yield return null;` -> until

### Assets/Tests/PlayMode/SliceHubsPlayModeTests.cs (2)

- 36: `float deadline = Time.realtimeSinceStartup + seconds;` -> until
- 37: `while (!done() && Time.realtimeSinceStartup < deadline) yield return null;` -> until

### Assets/Tests/PlayMode/SliceHudArtefactsTests.cs (2)

- 35: `float deadline = Time.realtimeSinceStartup + seconds;` -> until
- 36: `while (!ok() && Time.realtimeSinceStartup < deadline) yield return null;` -> until

### Assets/Tests/PlayMode/SliceHudDockShots.cs (4)

- 53: `float deadline = Time.realtimeSinceStartup + 90;` -> until
- 54: `while ((driver.Latest == null || driver.Menu == null || ui.Root == null || ui.Root.panel == null) && Time.realtimeSinceStartup < deadline) yield retur` -> until
- 57: `deadline = Time.realtimeSinceStartup + 30;` -> until
- 58: `while (ui.TitleShown && Time.realtimeSinceStartup < deadline) yield return null;` -> until

### Assets/Tests/PlayMode/SliceHudPc2Shots.cs (6)

- 57: `float deadline = Time.realtimeSinceStartup + 90;` -> until
- 58: `while ((driver.Latest == null || ui.Root == null || ui.Root.panel == null) && Time.realtimeSinceStartup < deadline) yield return null;` -> until
- 61: `deadline = Time.realtimeSinceStartup + 30;` -> until
- 62: `while (ui.TitleShown && Time.realtimeSinceStartup < deadline) yield return null;` -> until
- 64: `deadline = Time.realtimeSinceStartup + 30;` -> until
- 65: `while ((driver.Layout == null || driver.Layout.StandPads.Count == 0) && Time.realtimeSinceStartup < deadline) yield return null;` -> until

### Assets/Tests/PlayMode/SliceIcaoLightsTests.cs (2)

- 47: `float deadline = Time.realtimeSinceStartup + 120;` -> until
- 48: `while ((driver.Layout == null || driver.Latest == null || GameObject.Find("Airfield lights") == null) && Time.realtimeSinceStartup < deadline) yield r` -> until

### Assets/Tests/PlayMode/SliceIcaoMarkingsTests.cs (2)

- 56: `float deadline = Time.realtimeSinceStartup + 120;` -> until
- 57: `while ((driver.Layout == null || builder.IcaoMarkingsView == null) && Time.realtimeSinceStartup < deadline)` -> until

### Assets/Tests/PlayMode/SliceInboxShots.cs (8)

- 58: `float deadline = Time.realtimeSinceStartup + 90;` -> until
- 59: `while ((driver.Latest == null || driver.Menu == null || ui.Root == null || ui.Root.panel == null || ui.Bell == null) && Time.realtimeSinceStartup < de` -> until
- 72: `float runBy = Time.realtimeSinceStartup + 12 * 60;` -> until
- 73: `while (driver.Menu.Emergency == null && Time.realtimeSinceStartup < runBy)` -> until
- 124: `float actBy = Time.realtimeSinceStartup + 30;` -> until
- 125: `while (!(acts.Count > before && acts.FindIndex(before, x => x.a.Type == "refuseEmergency") >= 0) && Time.realtimeSinceStartup < actBy) yield return nu` -> until
- 127: `float goneBy = Time.realtimeSinceStartup + 30;` -> until
- 128: `while (driver.Menu.Emergency != null && Time.realtimeSinceStartup < goneBy) yield return null;` -> until

### Assets/Tests/PlayMode/SliceInspectorShots.cs (4)

- 49: `float deadline = Time.realtimeSinceStartup + 90;` -> until
- 50: `while ((driver.Latest == null || ui.Root == null || ui.Root.panel == null || driver.Latest.Stands.Count == 0) && Time.realtimeSinceStartup < deadline)` -> until
- 60: `float turnBy = Time.realtimeSinceStartup + 120;` -> until
- 62: `while (stand == null && Time.realtimeSinceStartup < turnBy)` -> until

### Assets/Tests/PlayMode/SliceKerbLifeLive.cs (7)

- 40: `float deadline = Time.realtimeSinceStartup + 240;` -> until
- 41: `while ((driver.Latest == null || driver.Layout == null || builder.BuiltLayout == null) && Time.realtimeSinceStartup < deadline) yield return null;` -> until
- 47: `float planDeadline = Time.realtimeSinceStartup + 10;` -> until
- 48: `while ((view.Plan == null || view.Kerb == null) && Time.realtimeSinceStartup < planDeadline) yield return null;` -> until
- 64: `float start = Time.realtimeSinceStartup;` -> until
- 65: `yield return new WaitForSecondsRealtime(30);` -> seconds
- 66: `Debug.Log($"[slice-kerb-life] after {Time.realtimeSinceStartup - start:F0} s (view clock {view.Clock:F0} s), demo {demo.Count} tile(s): {view.Status}"` -> until

### Assets/Tests/PlayMode/SliceLandscapeShots.cs (3)

- 61: `float deadline = Time.realtimeSinceStartup + 120;` -> until
- 62: `while ((driver.Layout == null || builder.LandscapeView == null) && Time.realtimeSinceStartup < deadline)` -> until
- 106: `for (int i = 0; i < 120; i++) { yield return null; sum += Time.unscaledDeltaTime; }` -> until

### Assets/Tests/PlayMode/SliceLandsideAmbientLive.cs (4)

- 43: `float deadline = Time.realtimeSinceStartup + 240;` -> until
- 44: `while ((driver.Latest == null || driver.Layout == null || builder.BuiltLayout == null) && Time.realtimeSinceStartup < deadline) yield return null;` -> until
- 65: `yield return new WaitForSeconds(5);` -> seconds
- 72: `yield return new WaitForSeconds(1);` -> seconds

### Assets/Tests/PlayMode/SliceLandsideLive.cs (3)

- 40: `float deadline = Time.realtimeSinceStartup + 240;` -> until
- 41: `while ((driver.Latest == null || driver.Latest.Tick < 1) && Time.realtimeSinceStartup < deadline) yield return null;` -> until
- 46: `while (driver.Latest.LandsideVehicles.Count == 0 && driver.Latest.Tick < 40 && Time.realtimeSinceStartup < deadline) yield return null;` -> until

### Assets/Tests/PlayMode/SliceLiveryLive.cs (3)

- 43: `float deadline = Time.realtimeSinceStartup + 480;` -> until
- 44: `while ((driver.Latest == null || driver.Latest.Tick < 1) && Time.realtimeSinceStartup < deadline) yield return null;` -> until
- 47: `while (Jets(fleet).Count == 0 && Time.realtimeSinceStartup < deadline) yield return null;` -> until

### Assets/Tests/PlayMode/SliceMorningPathRun.cs (50)

- 148: `return Path.Combine(studioDir, "builds", DateTime.Now.ToString("yyyyMMddHHmm", CultureInfo.InvariantCulture) + "-unity", "unity-run");` -> other
- 155: `float deadline = Time.realtimeSinceStartup + seconds;` -> until
- 156: `while (!done() && Time.realtimeSinceStartup < deadline)` -> until
- 258: `while (Time.realtimeSinceStartup < deadline)` -> until
- 262: `if (purchasePass && buyStage < 2 && Time.realtimeSinceStartup >= nextBuyTry) yield return Purchase();` -> until
- 263: `else if (lowCashPass && Time.realtimeSinceStartup >= nextSpendTry) yield return SpendStep();` -> until
- 277: `else if (stuckSince < 0) stuckSince = Time.realtimeSinceStartup;` -> until
- 278: `else if (Time.realtimeSinceStartup - stuckSince > GameWait(60)) { stop = $"the rules held the clock at 0 for {Real(GameWait(60))} of real time ({drive` -> until
- 291: `float drawWait = Time.realtimeSinceStartup + 3;` -> until
- 292: `do yield return null; while (ui?.Root?.Q<Label>("world-levels-head") == null && Time.realtimeSinceStartup < drawWait);` -> until
- 508: `nextSpendTry = Time.realtimeSinceStartup + GameWait(10);` -> until
- 526: `float shown = Time.realtimeSinceStartup + 5;` -> until
- 527: `while (!ui.HasButton(button, out _) && Time.realtimeSinceStartup < shown) { KeepPlaying(); yield return null; }` -> until
- 532: `float wait = Time.realtimeSinceStartup + 30;` -> until
- 533: `while (!acts.Skip(actsBefore).Any(x => x.a.Type == "buyVehicle") && Time.realtimeSinceStartup < wait) { KeepPlaying(); yield return null; }` -> until
- 581: `wall0 = Time.realtimeSinceStartup;` -> until
- 582: `wallStart = DateTime.Now;` -> other
- 599: `float tt = Time.realtimeSinceStartup;` -> until
- 600: `while (!(ui != null && ui.TitleShown && ui.HasButton(TitleGate.NewGameButton, out bool ng) && ng) && Time.realtimeSinceStartup - tt < 30) yield return` -> until
- 609: `float t0 = Time.realtimeSinceStartup;` -> until
- 610: `while (!(driver.Latest != null && driver.Menu != null && ui != null && ui.Root != null && ui.Root.panel != null) && Time.realtimeSinceStartup - t0 < 9` -> until
- 647: `float letterWait = Time.realtimeSinceStartup + GameWait(8 * 60);` -> until
- 648: `while (!(driver.Menu != null && driver.Menu.Offer != null) && Time.realtimeSinceStartup < letterWait)` -> until
- 674: `float signWait = Time.realtimeSinceStartup + 30;` -> until
- 675: `while (clicked && !acts.Exists(x => x.a.Type == "signOffer") && Time.realtimeSinceStartup < signWait) yield return null;` -> until
- 683: `float tierWait = Time.realtimeSinceStartup + 10;` -> until
- 685: `while (!days.Signings.Any(Mine) && Time.realtimeSinceStartup < tierWait) yield return null;` -> until
- 719: `float flightWait = Time.realtimeSinceStartup + GameWait(14 * 60);` -> until
- 720: `while (!leftStand && Time.realtimeSinceStartup < flightWait)` -> until
- 831: `float offStart = Time.realtimeSinceStartup, offWait = offStart + GameWait(40);` -> until
- 833: `while (Time.realtimeSinceStartup < offWait)` -> until
- 844: `offWhy = $"drawn aircraft {(standPad != null ? "outside the stand box" : $"{OffStandMeters:F0} m from where it stood at 04")} after {Time.realtimeSinc` -> until
- 874: `float paidWait = Time.realtimeSinceStartup + GameWait(120);` -> until
- 875: `while (driver.Latest.HasPaidTurns && driver.Latest.PaidTurnOf(flightId) == null && Time.realtimeSinceStartup < paidWait)` -> until
- 900: `float layoutWait = Time.realtimeSinceStartup + 5;` -> until
- 902: `while (Time.realtimeSinceStartup < layoutWait)` -> until
- 1000: `nextBuyTry = Time.realtimeSinceStartup + GameWait(20);` -> until
- 1020: `float wait = Time.realtimeSinceStartup + 15;` -> until
- 1021: `while (ok == null && Time.realtimeSinceStartup < wait) { KeepPlaying(); yield return null; }` -> until
- 1089: `float w = Time.realtimeSinceStartup + 5;` -> until
- 1090: `while (got == null && Time.realtimeSinceStartup < w) { KeepPlaying(); yield return null; }` -> until
- 1099: `float placeWait = Time.realtimeSinceStartup + 30;` -> until
- 1100: `while (!acts.Skip(actsBefore).Any(x => x.a.Type == "place") && Time.realtimeSinceStartup < placeWait) { KeepPlaying(); yield return null; }` -> until
- 1106: `float siteWait = Time.realtimeSinceStartup + GameWait(120);` -> until
- 1107: `while (!(driver.Latest.Depots != null && driver.Latest.Depots.Cells.Count > 0) && Time.realtimeSinceStartup < siteWait) { KeepPlaying(); yield return ` -> until
- 1127: `float shown = Time.realtimeSinceStartup + 5;` -> until
- 1128: `while (!ui.HasButton(button, out _) && Time.realtimeSinceStartup < shown) { KeepPlaying(); yield return null; }` -> until
- 1144: `float wait = Time.realtimeSinceStartup + 30;` -> until
- 1145: `while (!acts.Skip(actsBefore).Any(x => x.a.Type == "buyVehicle") && Time.realtimeSinceStartup < wait) { KeepPlaying(); yield return null; }` -> until
- 1221: `WallSec = Time.realtimeSinceStartup - wall0, WallAt = DateTime.Now.ToString("yyyy-MM-ddTHH:mm:ss", CultureInfo.InvariantCulture),` -> until

### Assets/Tests/PlayMode/SliceMotionLightsT1541Tests.cs (4)

- 112: `float deadline = Time.realtimeSinceStartup + 120;` -> until
- 113: `while ((driver.Latest == null || driver.Layout == null) && Time.realtimeSinceStartup < deadline) yield return null;` -> until
- 124: `deadline = Time.realtimeSinceStartup + 9 * 60;` -> until
- 125: `while (Time.realtimeSinceStartup < deadline)` -> until

### Assets/Tests/PlayMode/SliceNegotiationShots.cs (6)

- 57: `float deadline = Time.realtimeSinceStartup + 90;` -> until
- 58: `while ((driver.Latest == null || driver.Menu == null || ui.Root == null || ui.Root.panel == null || ui.Bell == null) && Time.realtimeSinceStartup < de` -> until
- 69: `float runBy = Time.realtimeSinceStartup + 240;` -> until
- 70: `while (driver.Menu.Offer == null && Time.realtimeSinceStartup < runBy)` -> until
- 145: `float deadline = Time.realtimeSinceStartup + seconds;` -> until
- 146: `while (!done() && Time.realtimeSinceStartup < deadline) yield return null;` -> until

### Assets/Tests/PlayMode/SliceNewGameCareerPlayModeTests.cs (6)

- 46: `float t0 = Time.realtimeSinceStartup;` -> until
- 47: `while (!(ui.Root != null && ui.Root.panel != null && ui.TitleShown) && Time.realtimeSinceStartup - t0 < 20) yield return null;` -> until
- 54: `float t0 = Time.realtimeSinceStartup;` -> until
- 55: `while (driver.Latest == null && string.IsNullOrEmpty(driver.Note) && Time.realtimeSinceStartup - t0 < 90) yield return null;` -> until
- 71: `float hide = Time.realtimeSinceStartup + 5;` -> until
- 72: `while (ui.TitleShown && Time.realtimeSinceStartup < hide) yield return null;` -> until

### Assets/Tests/PlayMode/SliceNightLifeTests.cs (2)

- 45: `float deadline = Time.realtimeSinceStartup + 120;` -> until
- 46: `while ((driver.Layout == null || driver.Latest == null || GameObject.Find("Airfield lights") == null) && Time.realtimeSinceStartup < deadline) yield r` -> until

### Assets/Tests/PlayMode/SliceNightLookTests.cs (4)

- 45: `float deadline = Time.realtimeSinceStartup + 120;` -> until
- 46: `while ((driver.Layout == null || driver.Latest == null || (lights = GameObject.Find("Airfield lights")) == null) && Time.realtimeSinceStartup < deadli` -> until
- 127: `float deadline = Time.realtimeSinceStartup + 120;` -> until
- 128: `while ((driver.Layout == null || driver.Latest == null || GameObject.Find("Airfield lights") == null) && Time.realtimeSinceStartup < deadline) yield r` -> until

### Assets/Tests/PlayMode/SliceOwnAirlinePlayModeTests.cs (2)

- 44: `float deadline = Time.realtimeSinceStartup + 90;` -> until
- 45: `while ((driver.Latest == null || ui.Root == null || ui.Root.panel == null) && Time.realtimeSinceStartup < deadline) yield return null;` -> until

### Assets/Tests/PlayMode/SlicePanelsPlayModeTests.cs (6)

- 59: `float deadline = Time.realtimeSinceStartup + 90;` -> until
- 60: `while ((driver.Latest == null || ui.Root == null || ui.Root.panel == null || driver.Menu == null) && Time.realtimeSinceStartup < deadline) yield retur` -> until
- 87: `float deadline = Time.realtimeSinceStartup + seconds;` -> until
- 88: `while (!done() && Time.realtimeSinceStartup < deadline) yield return null;` -> until
- 326: `float deadline = Time.realtimeSinceStartup + 240;` -> until
- 327: `while (driver.Menu.Offer == null && Time.realtimeSinceStartup < deadline)` -> until

### Assets/Tests/PlayMode/SlicePaxStreamPlayModeTests.cs (6)

- 30: `float testStart = Time.realtimeSinceStartup;` -> until
- 44: `float deadline = Time.realtimeSinceStartup + 90;` -> until
- 45: `while ((driver.Latest == null || driver.Layout == null) && Time.realtimeSinceStartup < deadline) yield return null;` -> until
- 52: `while (Time.realtimeSinceStartup < deadline)` -> until
- 76: `if (best >= 5 && maxLandside > 0 && Time.realtimeSinceStartup - testStart > 60) break;` -> until
- 81: `$"at most {maxBuses} apron bus(es) at remote stands; {Time.realtimeSinceStartup - testStart:F0} s");` -> until

### Assets/Tests/PlayMode/SlicePeopleShots.cs (4)

- 51: `float deadline = Time.realtimeSinceStartup + 90;` -> until
- 52: `while ((driver.Latest == null || ui.Root == null || ui.Root.panel == null || ui.HubSheet == null) && Time.realtimeSinceStartup < deadline) yield retur` -> until
- 60: `float runBy = Time.realtimeSinceStartup + 8;` -> until
- 61: `while (Time.realtimeSinceStartup < runBy) yield return null;` -> until

### Assets/Tests/PlayMode/SlicePlayModeTests.cs (10)

- 89: `float until = Time.realtimeSinceStartup + seconds;` -> until
- 90: `while (Time.realtimeSinceStartup < until) { Keys(keys); yield return null; }` -> until
- 195: `float deadline = Time.realtimeSinceStartup + 60;` -> until
- 196: `while (driver.Layout == null && Time.realtimeSinceStartup < deadline) yield return null;` -> until
- 219: `deadline = Time.realtimeSinceStartup + 90;` -> until
- 220: `while (fleet.Focus == null && Time.realtimeSinceStartup < deadline) yield return null;` -> until
- 225: `deadline = Time.realtimeSinceStartup + 6;` -> until
- 226: `while (Time.realtimeSinceStartup < deadline) yield return null;` -> until
- 290: `float until = Time.realtimeSinceStartup + 20;` -> until
- 291: `while (Time.realtimeSinceStartup < until) yield return null;` -> until

### Assets/Tests/PlayMode/SlicePlayerPlayModeTests.cs (8)

- 54: `float deadline = Time.realtimeSinceStartup + 90;` -> until
- 55: `while ((driver.Latest == null || ui.Root == null || ui.Root.panel == null) && Time.realtimeSinceStartup < deadline) yield return null;` -> until
- 60: `while (driver.Menu == null && Time.realtimeSinceStartup < deadline) yield return null;` -> until
- 85: `float start = Time.realtimeSinceStartup;` -> until
- 89: `while (!done() && Time.realtimeSinceStartup < deadline)` -> until
- 94: `if (tick != lastTick) { lastTick = tick; deadline = Math.Min(cap, Math.Max(deadline, Time.realtimeSinceStartup + seconds)); }` -> until
- 250: `float loadAt = Time.realtimeSinceStartup;` -> until
- 252: `Debug.Log($"[slice-player] act load came back after {Time.realtimeSinceStartup - loadAt:F1} s");` -> until

### Assets/Tests/PlayMode/SlicePremiumPlayModeTests.cs (2)

- 36: `float deadline = Time.realtimeSinceStartup + seconds;` -> until
- 37: `while (!done() && Time.realtimeSinceStartup < deadline) yield return null;` -> until

### Assets/Tests/PlayMode/SliceRampAudioLive.cs (5)

- 34: `float testStart = Time.realtimeSinceStartup;` -> until
- 51: `float deadline = Time.realtimeSinceStartup + 480;` -> until
- 52: `while ((driver.Latest == null || driver.Layout == null) && Time.realtimeSinceStartup < deadline) yield return null;` -> until
- 64: `while (!turnDone && Time.realtimeSinceStartup < deadline)` -> until
- 69: `if (target != null && Time.realtimeSinceStartup >= nextFrame) { rig.FrameFlight(target); nextFrame = Time.realtimeSinceStartup + 0.5f; }` -> until

### Assets/Tests/PlayMode/SliceRampCrewPlayModeTests.cs (2)

- 49: `float deadline = Time.realtimeSinceStartup + 9 * 60;` -> until
- 52: `while (Time.realtimeSinceStartup < deadline)` -> until

### Assets/Tests/PlayMode/SliceScheduleBoardShots.cs (2)

- 41: `float deadline = Time.realtimeSinceStartup + seconds;` -> until
- 42: `while (!ok() && Time.realtimeSinceStartup < deadline) yield return null;` -> until

### Assets/Tests/PlayMode/SliceScheduleReassignShots.cs (2)

- 44: `float deadline = Time.realtimeSinceStartup + seconds;` -> until
- 45: `while (!ok() && Time.realtimeSinceStartup < deadline) yield return null;` -> until

### Assets/Tests/PlayMode/SliceScheduleShots.cs (2)

- 40: `float deadline = Time.realtimeSinceStartup + seconds;` -> until
- 41: `while (!ok() && Time.realtimeSinceStartup < deadline) yield return null;` -> until

### Assets/Tests/PlayMode/SliceScheduleWeekShots.cs (2)

- 47: `float deadline = Time.realtimeSinceStartup + seconds;` -> until
- 48: `while (!ok() && Time.realtimeSinceStartup < deadline) yield return null;` -> until

### Assets/Tests/PlayMode/SliceSecurityGateLive.cs (4)

- 43: `float deadline = Time.realtimeSinceStartup + 240;` -> until
- 44: `while ((driver.Latest == null || builder.BuiltLayout == null || builder.SecurityGateView == null) && Time.realtimeSinceStartup < deadline) yield retur` -> until
- 59: `float end = Time.realtimeSinceStartup + 90;` -> until
- 61: `while (Time.realtimeSinceStartup < end && !passed)` -> until

### Assets/Tests/PlayMode/SliceStandFloodlightsLive.cs (4)

- 41: `float deadline = Time.realtimeSinceStartup + 120;` -> until
- 42: `while ((driver.Latest == null || driver.Layout == null) && Time.realtimeSinceStartup < deadline) yield return null;` -> until
- 49: `deadline = Time.realtimeSinceStartup + 45;` -> until
- 50: `while (Time.realtimeSinceStartup < deadline)` -> until

### Assets/Tests/PlayMode/SliceStandLiveryLive.cs (4)

- 48: `float deadline = Time.realtimeSinceStartup + 480;` -> until
- 49: `while ((driver.Latest == null || driver.Latest.Tick < 1) && Time.realtimeSinceStartup < deadline) yield return null;` -> until
- 56: `float standDeadline = Time.realtimeSinceStartup + 300;` -> until
- 59: `while (Time.realtimeSinceStartup < standDeadline)` -> until

### Assets/Tests/PlayMode/SliceTerminalDockShots.cs (4)

- 54: `float deadline = Time.realtimeSinceStartup + 90;` -> until
- 55: `while ((driver.Latest == null || driver.Menu == null || ui.Root == null || ui.Root.panel == null) && Time.realtimeSinceStartup < deadline) yield retur` -> until
- 130: `float wait = Time.realtimeSinceStartup + 30;` -> until
- 131: `while (answer == null && Time.realtimeSinceStartup < wait) yield return null;` -> until

### Assets/Tests/PlayMode/SliceTerminalEntryTests.cs (6)

- 46: `float deadline = Time.realtimeSinceStartup + 120;` -> until
- 47: `while (hall.Layout == null && Time.realtimeSinceStartup < deadline) yield return null;` -> until
- 50: `deadline = Time.realtimeSinceStartup + 10;` -> until
- 51: `while (hall.Building == null && Time.realtimeSinceStartup < deadline) yield return null;` -> until
- 65: `deadline = Time.realtimeSinceStartup + 20;` -> until
- 67: `while ((rig.TerminalMove < 1 || frames < 5) && Time.realtimeSinceStartup < deadline)` -> until

### Assets/Tests/PlayMode/SliceTerminalPanelShots.cs (4)

- 52: `float deadline = Time.realtimeSinceStartup + 90;` -> until
- 53: `while ((driver.Latest == null || ui.Root == null || ui.Root.panel == null || ui.HubSheet == null) && Time.realtimeSinceStartup < deadline) yield retur` -> until
- 60: `float runBy = Time.realtimeSinceStartup + 8;` -> until
- 61: `while (Time.realtimeSinceStartup < runBy) yield return null;` -> until

### Assets/Tests/PlayMode/SliceTerminalPlayModeTests.cs (16)

- 49: `float deadline = Time.realtimeSinceStartup + 120;` -> until
- 50: `while (hall.Layout == null && Time.realtimeSinceStartup < deadline) yield return null;` -> until
- 68: `float until = Time.realtimeSinceStartup + 100;` -> until
- 69: `while (Time.realtimeSinceStartup < until)` -> until
- 86: `if (outDir != null && shots < 3 && hall.Bodies.Count > 0 && Time.realtimeSinceStartup > until - 80 + shots * 25)` -> until
- 161: `float cutBy = Time.realtimeSinceStartup + 10;` -> until
- 162: `while (!hall.InteriorDrawn && Time.realtimeSinceStartup < cutBy) yield return null;` -> until
- 170: `float until = Time.realtimeSinceStartup + 45;` -> until
- 171: `while (Time.realtimeSinceStartup < until)` -> until
- 218: `float warmUntil = Time.realtimeSinceStartup + 20;` -> until
- 219: `while (Time.realtimeSinceStartup < warmUntil || hall.Bodies.Count == 0 && Time.realtimeSinceStartup < warmUntil + 60)` -> until
- 227: `if (File.Exists(outFile)) File.Move(outFile, outFile + $".old-{DateTime.Now:HHmmss}");` -> other
- 229: `float t0 = Time.realtimeSinceStartup;` -> until
- 232: `while (Time.realtimeSinceStartup - t0 < seconds)` -> until
- 235: `float u = (Time.realtimeSinceStartup - t0) / seconds;` -> until
- 248: `int due = Mathf.FloorToInt((Time.realtimeSinceStartup - t0) * Fps) + 1;` -> until

### Assets/Tests/PlayMode/SliceTerminalShots.cs (2)

- 72: `float deadline = Time.realtimeSinceStartup + 90;` -> until
- 73: `while ((driver.Latest == null || driver.Layout == null) && Time.realtimeSinceStartup < deadline) yield return null;` -> until

### Assets/Tests/PlayMode/SliceTerminalSilhouettePlayModeTests.cs (2)

- 42: `float deadline = Time.realtimeSinceStartup + 120;` -> until
- 43: `while (silhouette == null && Time.realtimeSinceStartup < deadline)` -> until

### Assets/Tests/PlayMode/SliceTerminalViewTests.cs (6)

- 53: `float deadline = Time.realtimeSinceStartup + 120;` -> until
- 54: `while (hall.Layout == null && Time.realtimeSinceStartup < deadline) yield return null;` -> until
- 58: `deadline = Time.realtimeSinceStartup + 120;` -> until
- 59: `while (hall.Bodies.Count < MinWalkers && Time.realtimeSinceStartup < deadline)` -> until
- 66: `deadline = Time.realtimeSinceStartup + 20;` -> until
- 67: `while ((rig.TerminalMove < 1 || hall.CutProgress < 1) && Time.realtimeSinceStartup < deadline) yield return null;` -> until

### Assets/Tests/PlayMode/SliceTestEnv.cs (3)

- 25: `float t0 = Time.realtimeSinceStartup;` -> until
- 26: `while (SliceSimDriver.LiveWorkers > keep && Time.realtimeSinceStartup - t0 < seconds) yield return null;` -> until
- 27: `float waited = Time.realtimeSinceStartup - t0;` -> until

### Assets/Tests/PlayMode/SliceTopBarShots.cs (2)

- 32: `float deadline = Time.realtimeSinceStartup + seconds;` -> until
- 33: `while (!ok() && Time.realtimeSinceStartup < deadline) yield return null;` -> until

### Assets/Tests/PlayMode/SliceTourLifeLive.cs (11)

- 53: `float deadline = Time.realtimeSinceStartup + 240;` -> until
- 54: `while ((driver.Latest == null || driver.Layout == null || builder.BuiltLayout == null) && Time.realtimeSinceStartup < deadline) yield return null;` -> until
- 60: `float planDeadline = Time.realtimeSinceStartup + 10;` -> until
- 61: `while ((view.Plan == null || view.Kerb == null) && Time.realtimeSinceStartup < planDeadline) yield return null;` -> until
- 78: `yield return new WaitForSecondsRealtime(15);` -> seconds
- 81: `float until = Time.realtimeSinceStartup + 30;` -> until
- 82: `while (Time.realtimeSinceStartup < until && (bestCars < StreetCars || bestPeople < StreetPeople))` -> until
- 103: `float hallDeadline = Time.realtimeSinceStartup + 120;` -> until
- 104: `while (hall.Layout == null && Time.realtimeSinceStartup < hallDeadline) yield return null;` -> until
- 111: `until = Time.realtimeSinceStartup + 240;` -> until
- 112: `while (Time.realtimeSinceStartup < until && bestPax < HallPax)` -> until

### Assets/Tests/PlayMode/SliceTowerCameraPlayModeTests.cs (12)

- 46: `float deadline = Time.realtimeSinceStartup + 120;` -> until
- 47: `while (Time.realtimeSinceStartup < deadline && (driver.Layout == null || driver.Layout.StandPads.Count == 0)) yield return null;` -> until
- 50: `float settle = Time.realtimeSinceStartup + 1f;` -> until
- 51: `while (Time.realtimeSinceStartup < settle) yield return null;` -> until
- 72: `deadline = Time.realtimeSinceStartup + 10;` -> until
- 73: `while (Time.realtimeSinceStartup < deadline && rig.Model.ZoomGoal != null) yield return null;` -> until
- 83: `deadline = Time.realtimeSinceStartup + 10;` -> until
- 84: `while (Time.realtimeSinceStartup < deadline && rig.Model.ZoomGoal != null) yield return null;` -> until
- 93: `deadline = Time.realtimeSinceStartup + 4 * 60;` -> until
- 94: `while (Time.realtimeSinceStartup < deadline && !fleet.Views.Values.Any(v => v != null))` -> until
- 105: `settle = Time.realtimeSinceStartup + 3f;` -> until
- 106: `while (Time.realtimeSinceStartup < settle) yield return null;` -> until

### Assets/Tests/PlayMode/SliceTurnaroundCardShots.cs (6)

- 68: `float deadline = Time.realtimeSinceStartup + 90;` -> until
- 69: `while ((driver.Latest == null || ui.Root == null || ui.Root.panel == null || driver.Latest.Stands.Count == 0) && Time.realtimeSinceStartup < deadline)` -> until
- 80: `float turnBy = Time.realtimeSinceStartup + 120;` -> until
- 83: `while (stand == null && Time.realtimeSinceStartup < turnBy)` -> until
- 139: `float by = Time.realtimeSinceStartup + 30;` -> until
- 140: `while ((driver.Menu?.BuyVehicles.FirstOrDefault(v => v.Kind == held.Fix.Kind)?.Owned ?? ownedBefore) <= ownedBefore && Time.realtimeSinceStartup < by)` -> until

### Assets/Tests/PlayMode/SliceTurnaroundCloseUpLive.cs (4)

- 31: `float testStart = Time.realtimeSinceStartup;` -> until
- 47: `float deadline = Time.realtimeSinceStartup + 480;` -> until
- 48: `while ((driver.Latest == null || driver.Layout == null) && Time.realtimeSinceStartup < deadline) yield return null;` -> until
- 58: `while ((bagFrames < BagFramesWanted || goodLoad == 0) && Time.realtimeSinceStartup < deadline)` -> until

### Assets/Tests/PlayMode/SliceTurnaroundHookupsLive.cs (4)

- 41: `float testStart = Time.realtimeSinceStartup;` -> until
- 57: `float deadline = Time.realtimeSinceStartup + 480;` -> until
- 58: `while ((driver.Latest == null || driver.Layout == null) && Time.realtimeSinceStartup < deadline) yield return null;` -> until
- 66: `while (Time.realtimeSinceStartup < deadline)` -> until

### Assets/Tests/PlayMode/SliceTurnaroundPlayModeTests.cs (8)

- 59: `float deadline = Time.realtimeSinceStartup + 60;` -> until
- 60: `while (driver.Layout == null && Time.realtimeSinceStartup < deadline) yield return null;` -> until
- 81: `float until = Time.realtimeSinceStartup + 150;   // ~150 s real at 5x: two or more city-start turnarounds` -> until
- 82: `while (Time.realtimeSinceStartup < until)` -> until
- 123: `if (outDir != null && shots < 5 && serving >= 3 && Time.realtimeSinceStartup - lastShot > 6)` -> until
- 128: `lastShot = Time.realtimeSinceStartup;` -> until
- 146: `float until = Time.realtimeSinceStartup + 150;` -> until
- 147: `while (Time.realtimeSinceStartup < until)` -> until

### Assets/Tests/PlayMode/SliceTurnaroundVideo.cs (13)

- 75: `float deadline = Time.realtimeSinceStartup + 90;` -> until
- 76: `while ((driver.Latest == null || driver.Layout == null) && Time.realtimeSinceStartup < deadline) yield return null;` -> until
- 87: `deadline = Time.realtimeSinceStartup + 300;` -> until
- 88: `while (id == null && Time.realtimeSinceStartup < deadline)` -> until
- 104: `if (File.Exists(outFile)) File.Move(outFile, outFile + $".old-{DateTime.Now:HHmmss}");` -> other
- 109: `float t0 = Time.realtimeSinceStartup, lastSecond = -1, endAt = float.MaxValue;` -> until
- 115: `while (Time.realtimeSinceStartup - t0 < MaxSeconds && Time.realtimeSinceStartup < endAt)` -> until
- 121: `if (phase != lastPhase) { Debug.Log($"[slice-video] {Time.realtimeSinceStartup - t0:F1} s: {flightNo} {phase} (day {s.Day}, clock {HudClock.Format(s.C` -> until
- 122: `if ((phase == "taxi_out" || phase == "takeoff" || phase == "gone" || phase == "departed") && endAt == float.MaxValue && written > 0) endAt = Time.real` -> until
- 132: `Debug.Log($"[slice-video] {Time.realtimeSinceStartup - t0:F1} s: at stand {g.Last.StandC},{g.Last.StandR}; camera holds there; clock to {turnPace} for` -> until
- 152: `float sec = Mathf.Floor(Time.realtimeSinceStartup - t0);` -> until
- 177: `int due = Mathf.FloorToInt((Time.realtimeSinceStartup - t0) * Fps) + 1;` -> until
- 187: `Debug.Log($"[slice-video] DONE {outFile}: {written} frames ({written / (float)Fps:F1} s at {Fps} fps), {W}x{H}; steps seen [{string.Join(", ", stepsSe` -> until

### Assets/Tests/PlayMode/SliceUiShellShots.cs (4)

- 62: `float deadline = Time.realtimeSinceStartup + 90;` -> until
- 63: `while ((driver.Latest == null || ui.Root == null || ui.Root.panel == null) && Time.realtimeSinceStartup < deadline) yield return null;` -> until
- 71: `float paidBy = Time.realtimeSinceStartup + 120;` -> until
- 72: `while ((driver.Latest == null || driver.Latest.PaidTurns.Count == 0) && Time.realtimeSinceStartup < paidBy) yield return null;` -> until

### Assets/Tests/PlayMode/SliceVehicleLightsDriveLive.cs (2)

- 137: `float until = Time.realtimeSinceStartup + 3f;` -> until
- 138: `while (Time.realtimeSinceStartup < until && !(seen.Count == 4 && seen.Values.All(c => c.lit > 0 && c.dark > 0)))` -> until

### Assets/Tests/PlayMode/SliceVehicleLightsNightShots.cs (4)

- 68: `float deadline = Time.realtimeSinceStartup + 120;` -> until
- 69: `while ((driver.Latest == null || driver.Layout == null) && Time.realtimeSinceStartup < deadline) yield return null;` -> until
- 75: `deadline = Time.realtimeSinceStartup + 60;` -> until
- 76: `while (Time.realtimeSinceStartup < deadline)` -> until

### Assets/Tests/PlayMode/SliceVehicleLightsSockets.cs (2)

- 139: `float until = Time.realtimeSinceStartup + 2f;` -> until
- 140: `while (!seenOn && Time.realtimeSinceStartup < until) { yield return null; seenOn = ind.Level > 0; }` -> until

### Assets/Tests/PlayMode/SliceVisualShots.cs (7)

- 75: `float deadline = Time.realtimeSinceStartup + 90;` -> until
- 76: `while ((driver.Latest == null || driver.Layout == null) && Time.realtimeSinceStartup < deadline) yield return null;` -> until
- 80: `deadline = Time.realtimeSinceStartup + 300;` -> until
- 81: `while (id == null && Time.realtimeSinceStartup < deadline)` -> until
- 92: `deadline = Time.realtimeSinceStartup + 240;` -> until
- 93: `while (Time.realtimeSinceStartup < deadline)` -> until
- 101: `bool kitOut = g.Kit == null || g.Kit.ChocksOn && g.Kit.ConesPlaced > 0 || Time.realtimeSinceStartup > deadline - 60;` -> until

### Assets/Tests/PlayMode/SliceWeatherShots.cs (2)

- 31: `float deadline = Time.realtimeSinceStartup + seconds;` -> until
- 32: `while (!ok() && Time.realtimeSinceStartup < deadline) yield return null;` -> until

### Assets/Tests/PlayMode/SliceWeatherSkyTests.cs (2)

- 43: `float deadline = Time.realtimeSinceStartup + 120;` -> until
- 44: `while ((driver.Layout == null || driver.Latest == null) && Time.realtimeSinceStartup < deadline) yield return null;` -> until

### Assets/Tests/PlayMode/SliceWetWeatherTests.cs (2)

- 42: `float deadline = Time.realtimeSinceStartup + 120;` -> until
- 43: `while ((driver.Layout == null || driver.Latest == null) && Time.realtimeSinceStartup < deadline) yield return null;` -> until

### Assets/Tests/PlayMode/SliceWorldFresh.cs (3)

- 94: `var clock = Stopwatch.StartNew();` -> until
- 109: `float deadline = Time.realtimeSinceStartup + timeoutSeconds;` -> until
- 111: `&& Time.realtimeSinceStartup < deadline)` -> until

### Assets/Tests/PlayMode/SliceWorldGrowthShots.cs (2)

- 55: `float deadline = Time.realtimeSinceStartup + 90;` -> until
- 56: `while ((driver.Latest == null || driver.Menu == null || ui.Root == null || ui.Root.panel == null || ui.HubSheet == null) && Time.realtimeSinceStartup ` -> until

### Assets/Tests/PlayMode/SliceZonePaintPlayModeTests.cs (2)

- 34: `float deadline = Time.realtimeSinceStartup + seconds;` -> until
- 35: `while (!ok() && Time.realtimeSinceStartup < deadline) yield return null;` -> until

### Assets/Tests/PlayMode/StudioTestFootprint.cs (3)

- 187: `float now = Time.realtimeSinceStartup;` -> until
- 202: `if (waiting && Time.realtimeSinceStartup - waitingSince < AnswerTimeoutSec) return;` -> until
- 212: `waitingSince = Time.realtimeSinceStartup;` -> until

### Assets/Tests/PlayMode/Terminal/SliceTerminalFlowPlayModeTests.cs (7)

- 52: `float deadline = Time.realtimeSinceStartup + 120;` -> until
- 53: `while (hall.Layout == null && Time.realtimeSinceStartup < deadline) yield return null;` -> until
- 75: `float start = Time.realtimeSinceStartup, until = start + 240;` -> until
- 76: `while (Time.realtimeSinceStartup < until)` -> until
- 80: `frameMs.Add(Time.unscaledDeltaTime * 1000.0);` -> until
- 99: `if (outDir != null && shots < 2 && overlayShown && h.Walkers.Count > 0 && Time.realtimeSinceStartup > start + 40 + shots * 30)` -> until
- 117: `Debug.Log($"[slice-flow] {Time.realtimeSinceStartup - start:F0} s: stages seen [{string.Join(", ", seen.OrderBy(s => s))}], " +` -> until
