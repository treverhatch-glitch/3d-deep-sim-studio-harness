// PR-11 (NGS-6): Day-1 versioned save container wired directly to PR-09 (NGS-8) SimMigrations & state hashing.
using System;
using System.IO;
using Studio.Sim;
using UnityEngine;

namespace Studio.Game.Day1Plumbing
{
    using SimCore = global::Studio.Sim.Sim;

    [Serializable]
    public sealed class SaveSchemaEnvelope
    {
        public int schemaVersion = SimCore.CurrentSchemaVersion;
        public string rulesHash = "";
        public uint seed;
        public int day;
        public int tick;
        public string stateHash = "";
        public int credits;
        public int energy;
        public bool paused;
        public bool won;
        public bool lost;
        public uint rngState;
        public string savedAtUtc = "";
    }

    public static class SaveSchema
    {
        public static SaveSchemaEnvelope Pack(SimState state, int day = 0, string rulesHash = "")
        {
            if (state == null) throw new ArgumentNullException(nameof(state));
            return new SaveSchemaEnvelope
            {
                schemaVersion = SimCore.CurrentSchemaVersion,
                rulesHash = rulesHash ?? "",
                seed = state.Seed,
                day = day,
                tick = state.Tick,
                stateHash = SimCore.ComputeStateHash(state),
                credits = state.Credits,
                energy = state.Energy,
                paused = state.Paused,
                won = state.Won,
                lost = state.Lost,
                rngState = state.RngState,
                savedAtUtc = DateTime.UtcNow.ToString("O"),
            };
        }

        public static SimSaveEnvelope ToSimEnvelope(SaveSchemaEnvelope env)
        {
            if (env == null) throw new ArgumentNullException(nameof(env));
            var state = SimCore.CreateInitialState(env.seed);
            state.SchemaVersion = env.schemaVersion;
            state.RngState = env.rngState;
            state.Tick = env.tick;
            state.Paused = env.paused;
            state.Won = env.won;
            state.Lost = env.lost;
            state.Credits = env.credits;
            state.Energy = env.energy;
            return new SimSaveEnvelope
            {
                SchemaVersion = env.schemaVersion,
                RulesHash = env.rulesHash ?? "",
                Seed = env.seed,
                Day = env.day,
                Tick = env.tick,
                StateHash = env.stateHash ?? "",
                State = state,
            };
        }

        public static SaveSchemaEnvelope LoadAndMigrate(string json, int targetVersion = SimCore.CurrentSchemaVersion)
        {
            var raw = JsonUtility.FromJson<SaveSchemaEnvelope>(json);
            if (raw == null) throw new InvalidDataException("Save payload could not be parsed as SaveSchemaEnvelope");
            var simEnv = ToSimEnvelope(raw);
            var migrated = SimMigrations.Migrate(simEnv, targetVersion);
            raw.schemaVersion = migrated.SchemaVersion;
            raw.stateHash = migrated.StateHash;
            return raw;
        }

        public static string SaveToFile(string path, SimState state, int day = 0, string rulesHash = "")
        {
            var env = Pack(state, day, rulesHash);
            string json = JsonUtility.ToJson(env, true);
            string dir = Path.GetDirectoryName(path);
            if (!string.IsNullOrEmpty(dir)) Directory.CreateDirectory(dir);
            string tmp = path + ".tmp";
            File.WriteAllText(tmp, json);
            if (File.Exists(path)) File.Delete(path);
            File.Move(tmp, path);
            return env.stateHash;
        }
    }
}
