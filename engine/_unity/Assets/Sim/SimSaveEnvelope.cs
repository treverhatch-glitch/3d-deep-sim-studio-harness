// A saved game: the state with what a later version needs to load it. Beside the tick: Sim.Step never reads or writes it.
namespace Studio.Sim
{
    public sealed class SimSaveEnvelope
    {
        public int SchemaVersion = Sim.CurrentSchemaVersion;
        public string RulesHash = "";
        public uint Seed;
        public int Day;
        public int Tick;
        public string StateHash = "";
        public SimState State;
    }
}
