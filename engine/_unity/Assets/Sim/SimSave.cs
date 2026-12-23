// A saved game as text and back: the envelope (SimSaveEnvelope) with every field of the state. The game, the .NET tests and the
// golden saves of older versions all go through here. An old save is brought up to date as plain JSON, before any class of
// today reads it: a field it never had is there by the time SimState asks for it.
using System;
using System.Collections.Generic;

namespace Studio.Sim
{
    public static class SimSave
    {
        public static string Text(SimState state, int asked = 0, string rulesHash = "") => SimText.Write(new SimSaveEnvelope
        {
            RulesHash = rulesHash ?? "",
            Seed = state.Seed,
            Day = state.Tick / Sim.TicksPerDay,
            Tick = state.Tick,
            Asked = asked,
            StateHash = Sim.ComputeStateHash(state),
            State = state,
        });

        /// <summary>
        /// The save in this text, in today's version. FormatException: the text is damaged. InvalidOperationException: it is whole
        /// and this game cannot read it (a later version, or a migration step that is missing or gives too little).
        /// </summary>
        public static SimSaveEnvelope Load(string text)
        {
            if (!(SimText.Parse(text) is Dictionary<string, object> save)) throw new FormatException("the save is not an object");
            bool today = SimMigrations.VersionOf(save) == Sim.CurrentSchemaVersion;
            var env = SimText.Read<SimSaveEnvelope>(SimMigrations.Migrate(save));
            if (env.State == null) throw new FormatException("the save holds no state");
            var hash = Sim.ComputeStateHash(env.State);
            if (today && env.StateHash != hash) throw new FormatException("the state is not the one that was saved");
            env.StateHash = hash;
            return env;
        }
    }
}
