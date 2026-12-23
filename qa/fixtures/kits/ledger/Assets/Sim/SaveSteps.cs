// The steps that bring an older save of this game to today's (SimMigrations.cs), one for each version. They are in a file of their own:
// the harness reads here which fields a step names.
using System;
using System.Collections.Generic;

namespace Studio.Sim
{
    public static partial class Sim
    {
        public static readonly IReadOnlyList<SimMigrationStep> SaveSteps = new[]
        {
            new SimMigrationStep(1, 2, save => { }), // version 2 holds the same state as version 1
            new SimMigrationStep(2, 3, OneShape),
        };

        /// <summary>
        /// Up to version 2 the game wrote its own names (rngState, log) with the state beside the version, and the checkpoints of
        /// the tests wrote the envelope. From version 3 there is the envelope alone, and it counts what the player asked for.
        /// </summary>
        static void OneShape(Dictionary<string, object> save)
        {
            if (!save.ContainsKey("rngState"))
            {
                save["Asked"] = 0d;
                return;
            }
            var state = Renamed(save, "seed", "rngState", "tick", "paused", "won", "lost", "credits", "energy");
            state["Tuning"] = Renamed((Dictionary<string, object>)save["tuning"], "startCredits", "startEnergy", "energyPerTick", "baseIncome",
                "unitIncome", "unitUpkeep", "spawnCost", "spawnCostGrowth", "driftRange", "winCredits");
            var entities = new List<object>();
            foreach (var e in (List<object>)save["entities"]) entities.Add(Renamed((Dictionary<string, object>)e, "id", "kind", "x", "y", "z", "speed"));
            state["Entities"] = entities;
            var log = new List<object>();
            foreach (var l in (List<object>)save["log"])
            {
                var entry = Renamed((Dictionary<string, object>)l, "tick", "ok");
                var action = Renamed((Dictionary<string, object>)l, "type", "kind", "id", "x", "z");
                action["Y"] = 0d;
                entry["Action"] = action;
                log.Add(entry);
            }
            state["ActionLog"] = log;
            var asked = save["asked"];
            save.Clear();
            save["RulesHash"] = "";
            save["Seed"] = state["Seed"];
            save["Day"] = Math.Floor((double)state["Tick"] / Sim.TicksPerDay);
            save["Tick"] = state["Tick"];
            save["Asked"] = asked;
            save["StateHash"] = "";
            save["State"] = state;
        }

        static Dictionary<string, object> Renamed(Dictionary<string, object> from, params string[] names)
        {
            var to = new Dictionary<string, object>();
            foreach (var n in names) to[char.ToUpperInvariant(n[0]) + n.Substring(1)] = from[n];
            return to;
        }
    }
}
