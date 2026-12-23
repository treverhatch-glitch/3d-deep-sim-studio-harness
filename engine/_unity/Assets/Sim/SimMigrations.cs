using System;
using System.Collections.Generic;

namespace Studio.Sim
{
    /// <summary>Brings an older save to the current schema, one version at a time, as plain JSON. A gap throws.</summary>
    public static class SimMigrations
    {
        // To change what a save holds: raise CurrentSchemaVersion in Rules.cs, add the step to SaveSteps.cs, and record the golden
        // save of the new version (tools/SimCli save). A new field: save => State(save)["Morale"] = 50d. A gone one: State(save).Remove("Morale").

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
            var registry = steps ?? Sim.SaveSteps;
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
    }
}
