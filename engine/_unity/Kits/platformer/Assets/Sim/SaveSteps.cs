// The steps that bring an older save of this game to today's (SimMigrations.cs), one for each version. They are in a file of their own:
// the harness reads here which fields a step names.
using System.Collections.Generic;

namespace Studio.Sim
{
    public static partial class Sim
    {
        // Version 2: springs.
        public static readonly IReadOnlyList<SimMigrationStep> SaveSteps = new[]
        {
            new SimMigrationStep(1, 2, save =>
            {
                SimMigrations.State(save)["Springs"] = 0d;
                SimMigrations.State(save)["Sprung"] = false;
            }),
        };
    }
}
