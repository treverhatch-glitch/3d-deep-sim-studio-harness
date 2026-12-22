using System;
using System.Collections.Generic;

namespace Studio.Sim
{
    /// <summary>Brings an older save envelope to the current schema, one version at a time. A gap throws.</summary>
    public static class SimMigrations
    {
        static readonly IReadOnlyList<SimMigrationStep> BuiltIn = new[]
        {
            // Version 2 holds the same state as version 1; Migrate below writes the hash again.
            new SimMigrationStep(1, 2, env => { }),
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
                for (int i = 0; i < registry.Count && found == null; i++)
                    if (registry[i].FromVersion == current && registry[i].ToVersion == current + 1) found = registry[i];
                if (found == null) throw new MissingMigrationException(current, current + 1);
                found.Migrate(envelope);
                envelope.SchemaVersion = current + 1;
            }
            if (envelope.State != null) envelope.StateHash = Sim.ComputeStateHash(envelope.State);
            return envelope;
        }
    }
}
