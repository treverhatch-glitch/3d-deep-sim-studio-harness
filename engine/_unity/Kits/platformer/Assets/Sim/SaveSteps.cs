// The steps that bring an older save of this game to today's (SimMigrations.cs), one for each version. They are in a file of their own:
// the harness reads here which fields a step names.
using System.Collections.Generic;

namespace Studio.Sim
{
    public static partial class Sim
    {
        // Version 1 is the first: no step yet. The next: new SimMigrationStep(1, 2, save => SimMigrations.State(save)["Morale"] = 50d).
        public static readonly IReadOnlyList<SimMigrationStep> SaveSteps = new SimMigrationStep[0];
    }
}
