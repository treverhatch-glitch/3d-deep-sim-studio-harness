// The sim, ported 1:1 from the web cartridge (this template ports cartridges/example-sim/index.mjs).
// Same seed and same actions give the same outcome on the same tick: `npm run parity` checks it.
//
// Rules for a port (the sim purity check enforces the first three):
//   - This assembly has no engine references (Sim.asmdef: noEngineReferences). No UnityEngine, no Time,
//     no UnityEngine.Random, no DateTime.Now, no unseeded System.Random: the only randomness is the
//     seeded Mulberry32 below, and the only clock is the tick.
//   - One Step per tick. Unity's FixedUpdate (Assets/Game/GameDriver.cs) calls it; the sim never asks
//     how much time passed.
//   - 32-bit maths stays 32-bit: uint arithmetic wraps exactly like JavaScript's Math.imul and >>> 0.
//   - JavaScript's Math.round(x) is Math.Floor(x + 0.5), not C#'s Math.Round (banker's rounding).
//   - State is plain data a test can compare: integers stay integers.
// C# 9 only (Unity 6's compiler): tools/SimTests builds this with LangVersion 9, so newer syntax fails there first.
using System;
using System.Collections.Generic;
using System.Globalization;
using System.Security.Cryptography;
using System.Text;

namespace Studio.Sim
{
    public sealed class Tuning
    {
        public int StartCredits = 1500;
        public int StartEnergy = 600;
        public int EnergyPerTick = 1;
        public int BaseIncome = 20;
        public int UnitIncome = 12;
        public int UnitUpkeep = 4;
        public int SpawnCost = 400;
        public int SpawnCostGrowth = 60;
        public int DriftRange = 40;
        public int WinCredits = 25000;

        public Tuning Clone() => (Tuning)MemberwiseClone();
    }

    public sealed class Entity
    {
        public string Id = "";
        public string Kind = "crate";
        public double X;
        public double Y;
        public double Z;
        public int Speed;

        public Entity Clone() => (Entity)MemberwiseClone();
    }

    public sealed class SimAction
    {
        public string Type = "";
        public string Kind = "";
        public string Id = "";
        public double X;
        public double Z;

        public static SimAction Spawn(string kind, string id = "", double x = 0, double z = 0) =>
            new SimAction { Type = "spawn", Kind = kind, Id = id, X = x, Z = z };
    }

    public sealed class LogEntry
    {
        public int Tick;
        public SimAction Action = new SimAction();
        public bool Ok;
    }

    public sealed class SimState
    {
        public int SchemaVersion = Sim.CurrentSchemaVersion;
        public uint Seed;
        public uint RngState;
        public int Tick;
        public bool Paused;
        public bool Won;
        public bool Lost;
        public Tuning Tuning = new Tuning();
        public int Credits;
        public int Energy;
        public int UnknownActionCount;
        public List<Entity> Entities = new List<Entity>();
        public List<LogEntry> ActionLog = new List<LogEntry>();

        public SimState Clone()
        {
            var s = (SimState)MemberwiseClone();
            s.Tuning = Tuning.Clone();
            s.Entities = new List<Entity>(Entities.Count);
            foreach (var e in Entities) s.Entities.Add(e.Clone());
            s.ActionLog = new List<LogEntry>(ActionLog);
            return s;
        }
    }

    public readonly struct RngStep
    {
        public readonly double Value;
        public readonly uint State;
        public RngStep(double value, uint state) { Value = value; State = state; }
    }

    public sealed class StepResult
    {
        public SimState State;
        public string StateHash = "";
    }

    public sealed class DualRunResult
    {
        public bool Ok;
        public int FirstDivergingTick = -1;
        public string HashA = "";
        public string HashB = "";
        public SimState StateA;
        public SimState StateB;
    }

    public sealed class UnknownActionException : InvalidOperationException
    {
        public string ActionType { get; }
        public int Tick { get; }

        public UnknownActionException(string actionType, int tick)
            : base($"Unknown sim action '{actionType}' at tick {tick} (zero silent fallbacks)")
        {
            ActionType = actionType ?? "";
            Tick = tick;
        }
    }

    public sealed class MissingMigrationException : InvalidOperationException
    {
        public int FromVersion { get; }
        public int ToVersion { get; }

        public MissingMigrationException(int fromVersion, int toVersion)
            : base($"Missing migration from schemaVersion {fromVersion} to {toVersion}")
        {
            FromVersion = fromVersion;
            ToVersion = toVersion;
        }
    }

    public sealed class SimSaveEnvelope
    {
        public int SchemaVersion = Sim.CurrentSchemaVersion;
        public string RulesHash = "";
        public uint Seed;
        public int Day;
        public int Tick;
        public string StateHash = "";
        public SimState State;
    }

    public sealed class SimMigrationStep
    {
        public readonly int FromVersion;
        public readonly int ToVersion;
        public readonly Action<SimSaveEnvelope> Migrate;

        public SimMigrationStep(int fromVersion, int toVersion, Action<SimSaveEnvelope> migrate)
        {
            FromVersion = fromVersion;
            ToVersion = toVersion;
            Migrate = migrate;
        }
    }

    public static class SimMigrations
    {
        static readonly List<SimMigrationStep> BuiltIn = new List<SimMigrationStep>
        {
            new SimMigrationStep(1, 2, env =>
            {
                if (env.State != null)
                {
                    env.State.SchemaVersion = 2;
                    if (env.State.UnknownActionCount < 0) env.State.UnknownActionCount = 0;
                    env.StateHash = Sim.ComputeStateHash(env.State);
                }
                env.SchemaVersion = 2;
            }),
        };

        public static SimSaveEnvelope Migrate(
            SimSaveEnvelope envelope,
            int targetVersion = Sim.CurrentSchemaVersion,
            IReadOnlyList<SimMigrationStep> steps = null)
        {
            if (envelope == null) throw new ArgumentNullException(nameof(envelope));
            if (envelope.SchemaVersion <= 0) throw new InvalidOperationException("Save envelope schemaVersion must be >= 1");
            if (envelope.SchemaVersion > targetVersion)
                throw new InvalidOperationException($"Save schemaVersion {envelope.SchemaVersion} is newer than target {targetVersion}");

            var registry = steps ?? BuiltIn;
            while (envelope.SchemaVersion < targetVersion)
            {
                int current = envelope.SchemaVersion;
                SimMigrationStep found = null;
                for (int i = 0; i < registry.Count; i++)
                {
                    if (registry[i].FromVersion == current && registry[i].ToVersion == current + 1)
                    {
                        found = registry[i];
                        break;
                    }
                }
                if (found == null) throw new MissingMigrationException(current, current + 1);
                found.Migrate(envelope);
                if (envelope.SchemaVersion != current + 1) envelope.SchemaVersion = current + 1;
            }
            if (envelope.State != null)
            {
                envelope.State.SchemaVersion = targetVersion;
                envelope.StateHash = Sim.ComputeStateHash(envelope.State);
            }
            return envelope;
        }
    }

    public static class Sim
    {
        public const int CurrentSchemaVersion = 2;
        public const int TicksPerDay = 10;

        /// <summary>When true (default for debug/test), unknown actions throw immediately after counting.</summary>
        public static bool ThrowOnUnknownAction = true;

        /// <summary>Total unknown actions observed across sim steps since last reset.</summary>
        public static int UnknownActionCount { get; private set; }

        public static void ResetTelemetry() => UnknownActionCount = 0;

        static readonly HashSet<string> UnitKinds = new HashSet<string> { "vehicle", "sensor" };

        /// <summary>Mulberry32, bit for bit the web cartridge's nextMulberry32.</summary>
        public static RngStep NextMulberry32(uint rngState)
        {
            uint next = unchecked(rngState + 0x6D2B79F5u);
            uint t = next;
            t = unchecked((t ^ (t >> 15)) * (t | 1u));
            t ^= unchecked(t + (t ^ (t >> 7)) * (t | 61u));
            return new RngStep((t ^ (t >> 14)) / 4294967296.0, next);
        }

        /// <summary>JavaScript's Math.round: floor(x + 0.5).</summary>
        public static int JsRound(double x) => (int)Math.Floor(x + 0.5);

        /// <summary>JavaScript's Number(x.toFixed(3)) for the small positive positions the sim makes.</summary>
        public static double Fixed3(double x) => Math.Round(x, 3, MidpointRounding.AwayFromZero);

        public static SimState CreateInitialState(uint seed, Tuning tuning = null)
        {
            var t = tuning?.Clone() ?? new Tuning();
            var s = new SimState
            {
                SchemaVersion = CurrentSchemaVersion,
                Seed = seed,
                RngState = seed,
                Tuning = t,
                Credits = t.StartCredits,
                Energy = t.StartEnergy,
            };
            s.Entities.Add(new Entity { Id = "unit-1", Kind = "vehicle", X = 0, Y = 0, Z = 0, Speed = 1 });
            s.Entities.Add(new Entity { Id = "prop-1", Kind = "crate", X = 4, Y = 0, Z = -2, Speed = 0 });
            return s;
        }

        public static int UnitCount(SimState s)
        {
            int n = 0;
            foreach (var e in s.Entities) if (UnitKinds.Contains(e.Kind)) n++;
            return n;
        }

        public static int NextUnitCost(SimState s) => s.Tuning.SpawnCost + s.Tuning.SpawnCostGrowth * (UnitCount(s) - 1);

        /// <summary>Deterministic SHA-256 hash of state, identical across CoreCLR and Mono.</summary>
        public static string ComputeStateHash(SimState s)
        {
            if (s == null) return "";
            var ci = CultureInfo.InvariantCulture;
            var sb = new StringBuilder(256);
            sb.Append("v=").Append(s.SchemaVersion.ToString(ci))
              .Append("|seed=").Append(s.Seed.ToString(ci))
              .Append("|rng=").Append(s.RngState.ToString(ci))
              .Append("|tick=").Append(s.Tick.ToString(ci))
              .Append("|p=").Append(s.Paused ? '1' : '0')
              .Append("|w=").Append(s.Won ? '1' : '0')
              .Append("|l=").Append(s.Lost ? '1' : '0')
              .Append("|c=").Append(s.Credits.ToString(ci))
              .Append("|e=").Append(s.Energy.ToString(ci))
              .Append("|u=").Append(s.UnknownActionCount.ToString(ci));
            for (int i = 0; i < s.Entities.Count; i++)
            {
                var e = s.Entities[i];
                sb.Append("|ent:").Append(e.Id).Append(',').Append(e.Kind).Append(',')
                  .Append(e.X.ToString("R", ci)).Append(',')
                  .Append(e.Y.ToString("R", ci)).Append(',')
                  .Append(e.Z.ToString("R", ci)).Append(',')
                  .Append(e.Speed.ToString(ci));
            }
            var bytes = Encoding.UTF8.GetBytes(sb.ToString());
            using (var sha = SHA256.Create())
            {
                var hash = sha.ComputeHash(bytes);
                var hex = new StringBuilder(hash.Length * 2);
                for (int i = 0; i < hash.Length; i++) hex.Append(hash[i].ToString("x2", ci));
                return hex.ToString();
            }
        }

        /// <summary>One tick. Returns a new state; the previous one is never changed.</summary>
        public static SimState Step(SimState prev, IReadOnlyList<SimAction> actions = null)
        {
            actions ??= Array.Empty<SimAction>();
            bool resume = false;
            foreach (var a in actions) if (a != null && a.Type == "RESUME") resume = true;
            if (prev.Paused && !resume) return prev;
            var state = prev.Clone();
            var t = state.Tuning;
            state.Tick += 1;

            foreach (var act in actions)
            {
                if (act == null || string.IsNullOrEmpty(act.Type)) continue;
                if (act.Type == "PAUSE")
                {
                    state.Paused = true;
                    state.ActionLog.Add(new LogEntry { Tick = state.Tick, Action = act, Ok = true });
                    continue;
                }
                if (act.Type == "RESUME")
                {
                    state.Paused = false;
                    state.ActionLog.Add(new LogEntry { Tick = state.Tick, Action = act, Ok = true });
                    continue;
                }
                if (act.Type == "SPAWN_ENTITY" || act.Type == "spawn")
                {
                    var kind = string.IsNullOrEmpty(act.Kind) ? "crate" : act.Kind;
                    int cost = UnitKinds.Contains(kind) ? NextUnitCost(state) : 0;
                    bool ok = state.Credits >= cost;
                    state.ActionLog.Add(new LogEntry { Tick = state.Tick, Action = act, Ok = ok });
                    if (!ok) continue;
                    state.Entities.Add(new Entity
                    {
                        Id = string.IsNullOrEmpty(act.Id) ? $"entity-{state.Tick}-{state.Entities.Count}" : act.Id,
                        Kind = kind,
                        X = act.X,
                        Y = 0,
                        Z = act.Z,
                        Speed = UnitKinds.Contains(kind) ? 1 : 0,
                    });
                    state.Credits -= cost;
                    continue;
                }
                // Zero silent fallbacks guard (T-1997): count and throw on unknown actions.
                state.UnknownActionCount += 1;
                UnknownActionCount += 1;
                state.ActionLog.Add(new LogEntry { Tick = state.Tick, Action = act, Ok = false });
                if (ThrowOnUnknownAction) throw new UnknownActionException(act.Type, state.Tick);
            }

            var rng = NextMulberry32(state.RngState);
            state.RngState = rng.State;
            int drift = JsRound((rng.Value - 0.45) * t.DriftRange);
            int units = UnitCount(state);
            state.Credits += t.BaseIncome + units * (t.UnitIncome - t.UnitUpkeep) + drift;
            state.Energy = Math.Max(0, state.Energy - t.EnergyPerTick);

            foreach (var e in state.Entities) if (e.Speed > 0) e.X = Fixed3(e.X + e.Speed * 0.5);

            if (!state.Won && !state.Lost)
            {
                if (state.Credits >= t.WinCredits) state.Won = true;
                else if (state.Credits < 0 || state.Energy <= 0) state.Lost = true;
            }
            return state;
        }

        /// <summary>NGS-8a fixed-tick core: Step(seed, startState, ticks) -> (state, stateHash).</summary>
        public static StepResult Step(
            uint seed,
            SimState startState,
            int ticks,
            Func<SimState, int, IReadOnlyList<SimAction>> policy = null)
        {
            if (ticks < 0) throw new ArgumentOutOfRangeException(nameof(ticks));
            var state = startState != null ? startState.Clone() : CreateInitialState(seed);
            for (int i = 0; i < ticks; i++)
            {
                int nextTick = state.Tick + 1;
                var acts = policy != null ? policy(state, nextTick) : null;
                state = Step(state, acts);
            }
            return new StepResult { State = state, StateHash = ComputeStateHash(state) };
        }

        /// <summary>Runs the same seed twice and reports the exact first diverging tick on mismatch.</summary>
        public static DualRunResult RunDualDeterminismCheck(
            uint seed,
            int ticks,
            Func<SimState, int, IReadOnlyList<SimAction>> policy = null,
            int injectDriftAtTick = -1)
        {
            var a = CreateInitialState(seed);
            var b = CreateInitialState(seed);
            string hashA = ComputeStateHash(a);
            string hashB = ComputeStateHash(b);
            for (int t = 1; t <= ticks; t++)
            {
                var actsA = policy != null ? policy(a, t) : null;
                var actsB = policy != null ? policy(b, t) : null;
                a = Step(a, actsA);
                b = Step(b, actsB);
                if (injectDriftAtTick == t) b.Credits += 1;
                hashA = ComputeStateHash(a);
                hashB = ComputeStateHash(b);
                if (hashA != hashB)
                {
                    return new DualRunResult
                    {
                        Ok = false,
                        FirstDivergingTick = t,
                        HashA = hashA,
                        HashB = hashB,
                        StateA = a,
                        StateB = b,
                    };
                }
            }
            return new DualRunResult { Ok = true, FirstDivergingTick = -1, HashA = hashA, HashB = hashB, StateA = a, StateB = b };
        }

        /// <summary>Cold start from tick 0 (nightly guard against early-game rot).</summary>
        public static StepResult RunTick0ColdStart(uint seed, int ticks) =>
            Step(seed, null, ticks, ExpandPolicy);

        /// <summary>Dedicated start-midgame entry point from a validated checkpoint envelope.</summary>
        public static StepResult StartMidgame(SimSaveEnvelope checkpoint, int ticks)
        {
            if (checkpoint == null || checkpoint.State == null)
                throw new ArgumentNullException(nameof(checkpoint));
            var migrated = SimMigrations.Migrate(checkpoint, CurrentSchemaVersion);
            return Step(migrated.Seed, migrated.State, ticks, ExpandPolicy);
        }

        public static SimSaveEnvelope CreateCheckpoint(uint seed, int day, string rulesHash, int ticksPerDay = TicksPerDay)
        {
            int targetTicks = Math.Max(0, day) * Math.Max(1, ticksPerDay);
            var res = Step(seed, null, targetTicks, ExpandPolicy);
            return new SimSaveEnvelope
            {
                SchemaVersion = CurrentSchemaVersion,
                RulesHash = rulesHash ?? "",
                Seed = seed,
                Day = day,
                Tick = res.State.Tick,
                StateHash = res.StateHash,
                State = res.State,
            };
        }

        public static List<string> Invariants(SimState s)
        {
            var found = new List<string>();
            if (s.Energy < 0 || s.Energy > s.Tuning.StartEnergy) found.Add($"ENERGY_RANGE: energy {s.Energy}");
            if (s.Won && s.Lost) found.Add("WON_AND_LOST");
            if (s.UnknownActionCount > 0) found.Add($"UNKNOWN_ACTIONS: {s.UnknownActionCount}");
            var ids = new HashSet<string>();
            foreach (var e in s.Entities) if (!ids.Add(e.Id)) found.Add($"DUPLICATE_ID: {e.Id}");
            return found;
        }

        public static string Outcome(SimState s) => s.Won ? "won" : s.Lost ? "lost" : "";

        /// <summary>The web cartridge's start-to-win policy (cartridges/example-sim/qa.mjs expandPolicy).</summary>
        public static SimAction[] ExpandPolicy(SimState s, int tick)
        {
            int cost = NextUnitCost(s);
            int net = s.Tuning.UnitIncome - s.Tuning.UnitUpkeep;
            bool paysBack = net > 0 && (double)cost / net < s.Energy / 2.0;
            if (paysBack && s.Credits >= cost + 200) return new[] { SimAction.Spawn("vehicle", $"bought-{tick}", 0, tick % 7) };
            return Array.Empty<SimAction>();
        }

        public sealed class ScenarioResult
        {
            public string Outcome = "";
            public int Tick;
            public List<string> Findings = new List<string>();
            public SimState State;
        }

        /// <summary>The start-to-win scenario, as harness/cartridge.mjs runScenario plays it.</summary>
        public static ScenarioResult RunScenario(uint seed, int maxTicks = 600)
        {
            var state = CreateInitialState(seed);
            int ticks = 0;
            for (int t = 1; t <= maxTicks; t++)
            {
                state = Step(state, ExpandPolicy(state, t));
                ticks = t;
                var bad = Invariants(state);
                if (bad.Count > 0) return new ScenarioResult { Tick = t, Findings = bad, State = state };
                if (Outcome(state) != "") break;
            }
            return new ScenarioResult { Outcome = Outcome(state), Tick = ticks, State = state };
        }

        /// <summary>One parity line, the format qa/parity.mjs reads: {"seed":1,"outcome":"won","tick":300,"resources.credits":25013}.</summary>
        public static string ParityLine(uint seed)
        {
            var r = RunScenario(seed);
            var sb = new StringBuilder();
            sb.Append("{\"seed\":").Append(seed.ToString(CultureInfo.InvariantCulture))
              .Append(",\"outcome\":\"").Append(r.Outcome).Append('"')
              .Append(",\"tick\":").Append(r.Tick.ToString(CultureInfo.InvariantCulture))
              .Append(",\"resources.credits\":").Append(r.State.Credits.ToString(CultureInfo.InvariantCulture))
              .Append('}');
            return sb.ToString();
        }
    }
}
