using System;

namespace Studio.Sim
{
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
}
