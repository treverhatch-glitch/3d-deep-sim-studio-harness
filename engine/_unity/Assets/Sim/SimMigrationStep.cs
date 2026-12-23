using System;
using System.Collections.Generic;

namespace Studio.Sim
{
    /// <summary>
    /// One step of the save migration, from a schema version to the next one. It changes the save as plain JSON (objects are
    /// Dictionary&lt;string, object&gt;, lists List&lt;object&gt;, numbers double), because today's classes cannot hold an older save.
    /// </summary>
    public sealed class SimMigrationStep
    {
        public readonly int FromVersion;
        public readonly int ToVersion;
        public readonly Action<Dictionary<string, object>> Migrate;

        public SimMigrationStep(int fromVersion, int toVersion, Action<Dictionary<string, object>> migrate)
        {
            FromVersion = fromVersion;
            ToVersion = toVersion;
            Migrate = migrate;
        }
    }
}
