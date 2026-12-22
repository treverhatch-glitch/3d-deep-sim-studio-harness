// Helpers beside the tick: a state hash, a run of many ticks, the same seed run twice, and a save to start from. They
// call Sim.Step (Sim.cs) and read its state; Step, SimState and ParityLine use nothing in this file.
using System;
using System.Collections.Generic;
using System.Globalization;
using System.Security.Cryptography;
using System.Text;

namespace Studio.Sim
{
    public static partial class Sim
    {
        /// <summary>The save envelope's version (SimSaveEnvelope). It is not part of SimState or of its hash.</summary>
        public const int CurrentSchemaVersion = 2;
        public const int TicksPerDay = 10;

        /// <summary>SHA-256 of the state as invariant text, the same on CoreCLR and Mono.</summary>
        public static string ComputeStateHash(SimState s)
        {
            if (s == null) return "";
            var ci = CultureInfo.InvariantCulture;
            var sb = new StringBuilder(256);
            sb.Append("seed=").Append(s.Seed.ToString(ci))
              .Append("|rng=").Append(s.RngState.ToString(ci))
              .Append("|tick=").Append(s.Tick.ToString(ci))
              .Append("|p=").Append(s.Paused ? '1' : '0')
              .Append("|w=").Append(s.Won ? '1' : '0')
              .Append("|l=").Append(s.Lost ? '1' : '0')
              .Append("|c=").Append(s.Credits.ToString(ci))
              .Append("|e=").Append(s.Energy.ToString(ci));
            for (int i = 0; i < s.Entities.Count; i++)
            {
                var e = s.Entities[i];
                sb.Append("|ent:").Append(e.Id).Append(',').Append(e.Kind).Append(',')
                  .Append(e.X.ToString("R", ci)).Append(',')
                  .Append(e.Y.ToString("R", ci)).Append(',')
                  .Append(e.Z.ToString("R", ci)).Append(',')
                  .Append(e.Speed.ToString(ci));
            }
            using (var sha = SHA256.Create())
            {
                var hash = sha.ComputeHash(Encoding.UTF8.GetBytes(sb.ToString()));
                var hex = new StringBuilder(hash.Length * 2);
                for (int i = 0; i < hash.Length; i++) hex.Append(hash[i].ToString("x2", ci));
                return hex.ToString();
            }
        }

        /// <summary>Many ticks from a state (or a new one from the seed), with the hash of the last state.</summary>
        public static StepResult Step(
            uint seed,
            SimState startState,
            int ticks,
            Func<SimState, int, IReadOnlyList<SimAction>> policy = null)
        {
            if (ticks < 0) throw new ArgumentOutOfRangeException(nameof(ticks));
            var state = startState != null ? startState.Clone() : CreateInitialState(seed);
            for (int i = 0; i < ticks; i++) state = Step(state, policy?.Invoke(state, state.Tick + 1));
            return new StepResult { State = state, StateHash = ComputeStateHash(state) };
        }

        /// <summary>Runs the same seed twice and names the first tick whose hashes differ.</summary>
        public static DualRunResult RunDualDeterminismCheck(
            uint seed,
            int ticks,
            Func<SimState, int, IReadOnlyList<SimAction>> policy = null,
            int injectDriftAtTick = -1)
        {
            var a = CreateInitialState(seed);
            var b = CreateInitialState(seed);
            var r = new DualRunResult { Ok = true, HashA = ComputeStateHash(a), HashB = ComputeStateHash(b), StateA = a, StateB = b };
            for (int t = 1; t <= ticks && r.Ok; t++)
            {
                a = Step(a, policy?.Invoke(a, t));
                b = Step(b, policy?.Invoke(b, t));
                if (injectDriftAtTick == t) b.Credits += 1;
                r.HashA = ComputeStateHash(a);
                r.HashB = ComputeStateHash(b);
                r.StateA = a;
                r.StateB = b;
                if (r.HashA == r.HashB) continue;
                r.Ok = false;
                r.FirstDivergingTick = t;
            }
            return r;
        }

        /// <summary>A run from tick 0.</summary>
        public static StepResult RunTick0ColdStart(uint seed, int ticks) => Step(seed, null, ticks, ExpandPolicy);

        /// <summary>A run that starts from a saved envelope.</summary>
        public static StepResult StartMidgame(SimSaveEnvelope checkpoint, int ticks)
        {
            if (checkpoint == null || checkpoint.State == null) throw new ArgumentNullException(nameof(checkpoint));
            var migrated = SimMigrations.Migrate(checkpoint, CurrentSchemaVersion);
            return Step(migrated.Seed, migrated.State, ticks, ExpandPolicy);
        }

        public static SimSaveEnvelope CreateCheckpoint(uint seed, int day, string rulesHash, int ticksPerDay = TicksPerDay)
        {
            var res = Step(seed, null, Math.Max(0, day) * Math.Max(1, ticksPerDay), ExpandPolicy);
            return new SimSaveEnvelope
            {
                RulesHash = rulesHash ?? "",
                Seed = seed,
                Day = day,
                Tick = res.State.Tick,
                StateHash = res.StateHash,
                State = res.State,
            };
        }
    }
}
