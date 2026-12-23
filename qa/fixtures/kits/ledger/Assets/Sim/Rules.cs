// The rules of the self-tests' own game: money comes in, units cost some and earn more, energy runs out. Small enough to be broken
// on purpose in one line (qa/verify-land.mjs, qa/verify-replay.mjs), and its saves have three versions.
using System;
using System.Collections.Generic;

namespace Studio.Sim
{
    public sealed partial class Tuning
    {
        [Knob(0, 5000, 10)] public int SpawnCost = 400;
        [Knob(0, 20000, 50, AtStart = true)] public int StartCredits = 1500;
        [Knob(0, 5000, 10, AtStart = true)] public int StartEnergy = 600;
        [Knob(0, 20, 1)] public int EnergyPerTick = 1;
        [Knob(0, 500, 1)] public int BaseIncome = 20;
        [Knob(0, 200, 1)] public int UnitIncome = 12;
        [Knob(0, 200, 1)] public int UnitUpkeep = 4;
        [Knob(0, 1000, 5)] public int SpawnCostGrowth = 60;
        [Knob(0, 500, 1)] public int DriftRange = 40;
        [Knob(100, 200000, 100)] public int WinCredits = 25000;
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

    public sealed partial class SimState
    {
        public int Credits;
        public int Energy;
        public List<Entity> Entities = new List<Entity>();

        partial void CloneGame(SimState copy) => copy.Entities = Entities.ConvertAll(e => e.Clone());
    }

    public static partial class Sim
    {
        public const int TicksPerSecond = 20;
        public const int CurrentSchemaVersion = 3;
        public const int ScenarioTicks = 600;

        public static SimAction Sample => SimAction.Of("spawn", 0, 0, "vehicle");
        public static int Sampled(SimState s) => UnitCount(s) - 1;

        static void Begin(SimState s, string level)
        {
            s.Credits = s.Tuning.StartCredits;
            s.Energy = s.Tuning.StartEnergy;
            s.Entities.Add(new Entity { Id = "unit-1", Kind = "vehicle", Speed = 1 });
            s.Entities.Add(new Entity { Id = "prop-1", X = s.Seed % 31, Z = -2 });
        }

        public static int UnitCount(SimState s)
        {
            int n = 0;
            foreach (var e in s.Entities) if (e.Kind == "vehicle") n++;
            return n;
        }

        public static int NextUnitCost(SimState s) => s.Tuning.SpawnCost + s.Tuning.SpawnCostGrowth * (UnitCount(s) - 1);

        static bool Ask(SimState state, SimAction act)
        {
            if (act.Type != "spawn") return false;
            bool unit = act.Kind == "vehicle";
            int cost = unit ? NextUnitCost(state) : 0;
            if (state.Credits < cost) return false;
            state.Entities.Add(new Entity
            {
                Id = act.Id == "" ? $"entity-{state.Tick}-{state.Entities.Count}" : act.Id,
                Kind = unit ? act.Kind : "crate",
                X = act.X,
                Z = act.Z,
                Speed = unit ? 1 : 0,
            });
            state.Credits -= cost;
            return true;
        }

        static void Rules(SimState state)
        {
            var t = state.Tuning;
            var rng = NextMulberry32(state.RngState);
            state.RngState = rng.State;
            int drift = JsRound((rng.Value - 0.45) * t.DriftRange);
            state.Credits += t.BaseIncome + UnitCount(state) * (t.UnitIncome - t.UnitUpkeep) + drift;
            state.Energy = Math.Max(0, state.Energy - t.EnergyPerTick);
            foreach (var e in state.Entities) if (e.Speed > 0) e.X = Math.Round(e.X + e.Speed * 0.5, 3, MidpointRounding.AwayFromZero);
            if (state.Credits >= t.WinCredits) state.Won = true;
            else if (state.Credits < 0 || state.Energy <= 0) state.Lost = true;
        }

        public static List<string> Invariants(SimState s)
        {
            var found = new List<string>();
            if (s.Energy < 0 || s.Energy > s.Tuning.StartEnergy) found.Add($"ENERGY_RANGE: energy {s.Energy}");
            if (s.Won && s.Lost) found.Add("WON_AND_LOST");
            var ids = new HashSet<string>();
            foreach (var e in s.Entities) if (!ids.Add(e.Id)) found.Add($"DUPLICATE_ID: {e.Id}");
            return found;
        }

        /// <summary>The policy that plays from start to win.</summary>
        public static SimAction[] ExpandPolicy(SimState s, int tick)
        {
            int cost = NextUnitCost(s);
            int net = s.Tuning.UnitIncome - s.Tuning.UnitUpkeep;
            bool paysBack = net > 0 && (double)cost / net < s.Energy / 2.0;
            if (!paysBack || s.Credits < cost + 200) return Array.Empty<SimAction>();
            return new[] { new SimAction { Type = "spawn", Kind = "vehicle", Id = $"bought-{tick}", Z = tick % 7 } };
        }
    }
}
