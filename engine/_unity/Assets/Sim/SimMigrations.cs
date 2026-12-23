using System;
using System.Collections.Generic;

namespace Studio.Sim
{
    /// <summary>Brings an older save to the current schema, one version at a time, as plain JSON. A gap throws.</summary>
    public static class SimMigrations
    {
        // To change what a save holds: raise Sim.CurrentSchemaVersion, add the step here, and record the golden save of the new
        // version (tools/SimCli save). A new field: save => State(save)["Morale"] = 50d. A gone one: State(save).Remove("Morale").
        static readonly IReadOnlyList<SimMigrationStep> BuiltIn = new[]
        {
            new SimMigrationStep(1, 2, save => { }), // version 2 holds the same state as version 1
            new SimMigrationStep(2, 3, OneShape),
        };

        /// <summary>The state of a save, for a step to change.</summary>
        public static Dictionary<string, object> State(Dictionary<string, object> save) => (Dictionary<string, object>)save["State"];

        /// <summary>The version a save says it is of; 1 for the saves from before there was a number.</summary>
        public static int VersionOf(Dictionary<string, object> save)
        {
            if (!save.TryGetValue("SchemaVersion", out var v) && !save.TryGetValue("schemaVersion", out v)) return 1;
            if (!(v is double n) || Math.Floor(n) != n || n < 1 || n > 1e6) throw new FormatException("the save's schema version is not a whole number of 1 or more");
            return (int)n;
        }

        public static Dictionary<string, object> Migrate(
            Dictionary<string, object> save,
            int targetVersion = Sim.CurrentSchemaVersion,
            IReadOnlyList<SimMigrationStep> steps = null)
        {
            if (save == null) throw new ArgumentNullException(nameof(save));
            int version = VersionOf(save);
            if (version > targetVersion) throw new InvalidOperationException($"the save is of version {version}, and this game reads up to {targetVersion}: it needs the newer game");
            var registry = steps ?? BuiltIn;
            for (; version < targetVersion; version++)
            {
                SimMigrationStep found = null;
                for (int i = 0; i < registry.Count && found == null; i++)
                    if (registry[i].FromVersion == version && registry[i].ToVersion == version + 1) found = registry[i];
                if (found == null) throw new MissingMigrationException(version, version + 1);
                found.Migrate(save);
                save["SchemaVersion"] = (double)(version + 1);
            }
            return save;
        }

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
                entry["Action"] = Renamed((Dictionary<string, object>)l, "type", "kind", "id", "x", "z");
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
