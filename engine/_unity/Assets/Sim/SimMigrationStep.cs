using System;

namespace Studio.Sim
{
    /// <summary>One step of the save migration: from a schema version to the next one.</summary>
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
}
