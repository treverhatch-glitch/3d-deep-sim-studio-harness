// The clock every game shares: the seed, the tick, the pause, the log of what was asked, and the calls into the rules of this game
// (Rules.cs, from the genre kit it was made with). Same seed and same actions give the same outcome on the same tick; the recorded
// games (golden.json) check it.
//
// What keeps it so (the sim purity check enforces the first two):
//   - This assembly has no engine references (Sim.asmdef: noEngineReferences). No UnityEngine, no Time, no DateTime.Now, no unseeded
//     System.Random: the only chance is the seeded Mulberry32 below, and the only clock is the tick.
//   - One Advance per tick. Unity's FixedUpdate (Assets/Game/GameDriver.cs) calls it; the sim never asks how much time passed.
//   - Places and speeds are whole numbers, 256 to a metre (Grid.One): the same on every machine and in every build.
//   - State is plain data a test can compare: fields of lists, arrays, numbers and texts (SimText).
// C# 9 only (Unity 6's compiler): tools/SimTests builds this with LangVersion 9, so newer syntax fails there first.
//
// What a kit's Rules.cs gives, on this same partial class:
//   const int TicksPerSecond, CurrentSchemaVersion, ScenarioTicks
//   Begin(state, level)      the state of a new game; level is a level's text, or "" for one made from the seed
//   Ask(state, action)       what a player asked for: true when the rules took it
//   Rules(state)             one tick. A tick in which nobody asks for anything allocates nothing
//   Invariants(state)        what must never be true, in words
//   ExpandPolicy(state, t)   the player that wins: it stands for a person in every check of the rules
using System;
using System.Collections.Generic;

namespace Studio.Sim
{
    public sealed class SimAction
    {
        public string Type = "";
        public string Kind = "";
        public string Id = "";
        public int X;
        public int Y;
        public int Z;

        public static SimAction Of(string type, int x = 0, int z = 0, string kind = "") => new SimAction { Type = type, X = x, Z = z, Kind = kind };
    }

    public sealed class LogEntry
    {
        public int Tick;
        public SimAction Action = new SimAction();
        public bool Ok;
    }

    /// <summary>What every game has; the kit's Rules.cs adds its own fields, and copies its own lists in CloneGame.</summary>
    public sealed partial class SimState
    {
        public uint Seed;
        public uint RngState;
        public int Tick;
        public bool Paused;
        public bool Won;
        public bool Lost;
        public Tuning Tuning = new Tuning();
        public List<LogEntry> ActionLog = new List<LogEntry>();

        public SimState Clone()
        {
            var s = (SimState)MemberwiseClone();
            s.Tuning = Tuning.Clone();
            s.ActionLog = new List<LogEntry>(ActionLog);
            CloneGame(s);
            return s;
        }

        partial void CloneGame(SimState copy);
    }

    public sealed partial class Tuning
    {
        public Tuning Clone() => (Tuning)MemberwiseClone();
    }

    public readonly struct RngStep
    {
        public readonly double Value;
        public readonly uint State;
        public RngStep(double value, uint state) { Value = value; State = state; }
    }

    public static partial class Sim
    {
        /// <summary>Mulberry32: 32 bits of state, the same numbers on every machine.</summary>
        public static RngStep NextMulberry32(uint rngState)
        {
            uint next = unchecked(rngState + 0x6D2B79F5u);
            uint t = next;
            t = unchecked((t ^ (t >> 15)) * (t | 1u));
            t ^= unchecked(t + (t ^ (t >> 7)) * (t | 61u));
            return new RngStep((t ^ (t >> 14)) / 4294967296.0, next);
        }

        /// <summary>A whole number from lo to hi, both included, from the state's own chance.</summary>
        public static int Roll(SimState s, int lo, int hi)
        {
            var r = NextMulberry32(s.RngState);
            s.RngState = r.State;
            return lo + (int)(r.Value * (hi - lo + 1));
        }

        /// <summary>Round half up, as people do; C#'s Math.Round rounds 2.5 to 2.</summary>
        public static int JsRound(double x) => (int)Math.Floor(x + 0.5);

        public static SimState CreateInitialState(uint seed, Tuning tuning = null, string level = "")
        {
            // The class's own tables are made now, not in the middle of a tick that may make no garbage.
            System.Runtime.CompilerServices.RuntimeHelpers.RunClassConstructor(typeof(Sim).TypeHandle);
            var s = new SimState { Seed = seed, RngState = seed, Tuning = tuning?.Clone() ?? new Tuning() };
            Begin(s, level ?? "");
            return s;
        }

        /// <summary>One tick on a copy: the state given is never changed. For tests, replays and saves; a running game calls Advance.</summary>
        public static SimState Step(SimState prev, IReadOnlyList<SimAction> actions = null)
        {
            var state = prev.Clone();
            return Advance(state, actions) ? state : prev;
        }

        /// <summary>One tick, in place. False when the game is paused and nothing resumes it: the state is then unchanged.</summary>
        public static bool Advance(SimState state, IReadOnlyList<SimAction> actions = null)
        {
            int count = actions?.Count ?? 0;
            bool resume = false;
            for (int i = 0; i < count; i++) if (actions[i] != null && actions[i].Type == "RESUME") resume = true;
            if (state.Paused && !resume) return false;
            state.Tick += 1;
            for (int i = 0; i < count; i++)
            {
                var act = actions[i];
                if (act == null || string.IsNullOrEmpty(act.Type)) continue;
                bool ok = true;
                if (act.Type == "PAUSE") state.Paused = true;
                else if (act.Type == "RESUME") state.Paused = false;
                else ok = Outcome(state) == "" && Ask(state, act);
                state.ActionLog.Add(new LogEntry { Tick = state.Tick, Action = act, Ok = ok });
            }
            if (Outcome(state) == "") Rules(state);
            return true;
        }

        public static string Outcome(SimState s) => s.Won ? "won" : s.Lost ? "lost" : "";

        public sealed class ScenarioResult
        {
            public string Outcome = "";
            public int Tick;
            public List<string> Findings = new List<string>();
            public SimState State;
        }

        /// <summary>The start-to-win game, played by the policy.</summary>
        public static ScenarioResult RunScenario(uint seed, int maxTicks = ScenarioTicks, Tuning tuning = null, string level = "")
        {
            var state = CreateInitialState(seed, tuning, level);
            for (int t = 1; t <= maxTicks && Outcome(state) == ""; t++)
            {
                Advance(state, ExpandPolicy(state, t));
                var bad = Invariants(state);
                if (bad.Count > 0) return new ScenarioResult { Tick = t, Findings = bad, State = state };
            }
            return new ScenarioResult { Outcome = Outcome(state), Tick = state.Tick, State = state };
        }
    }
}
