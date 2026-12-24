// The steps that bring an older save of this game to today's (SimMigrations.cs), one for each version. They are in a file of their own:
// the harness reads here which fields a step names.
using System.Collections.Generic;

namespace Studio.Sim
{
    public static partial class Sim
    {
        // 2: wardens hear (Tuning.Hearing). An older game had deaf ones.
        public static readonly IReadOnlyList<SimMigrationStep> SaveSteps = new[]
        {
            new SimMigrationStep(1, 2, save => ((Dictionary<string, object>)SimMigrations.State(save)["Tuning"])["Hearing"] = 0d),
        };
    }
}
