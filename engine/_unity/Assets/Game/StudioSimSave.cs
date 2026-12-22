// The whole sim state as JSON and back: what a save file holds. No engine types, so the .NET tests read it too:
// SaveRoundTripTests fills every field of the state and fails when one does not come back.
using System.Collections.Generic;
using Studio.Sim;

namespace Studio.Game
{
    public static class StudioSimSave
    {
        public static void Write(StudioJsonWriter w, SimState s)
        {
            w.Field("seed", s.Seed).Field("rngState", s.RngState).Field("tick", s.Tick).Field("paused", s.Paused);
            w.Field("won", s.Won).Field("lost", s.Lost).Field("credits", s.Credits).Field("energy", s.Energy);
            var t = s.Tuning;
            w.Name("tuning").BeginObject().Field("startCredits", t.StartCredits).Field("startEnergy", t.StartEnergy)
                .Field("energyPerTick", t.EnergyPerTick).Field("baseIncome", t.BaseIncome).Field("unitIncome", t.UnitIncome)
                .Field("unitUpkeep", t.UnitUpkeep).Field("spawnCost", t.SpawnCost).Field("spawnCostGrowth", t.SpawnCostGrowth)
                .Field("driftRange", t.DriftRange).Field("winCredits", t.WinCredits).EndObject();
            w.Name("entities").BeginArray();
            foreach (var e in s.Entities)
                w.BeginObject().Field("id", e.Id).Field("kind", e.Kind).Field("x", e.X).Field("y", e.Y).Field("z", e.Z).Field("speed", e.Speed).EndObject();
            w.EndArray().Name("log").BeginArray();
            foreach (var l in s.ActionLog)
            {
                var a = l.Action ?? new SimAction();
                w.BeginObject().Field("tick", l.Tick).Field("ok", l.Ok).Field("type", a.Type).Field("kind", a.Kind).Field("id", a.Id)
                    .Field("x", a.X).Field("z", a.Z).EndObject();
            }
            w.EndArray();
        }

        public static int I(Dictionary<string, object> o, string k) => (int)(double)o[k];
        static double D(Dictionary<string, object> o, string k) => (double)o[k];
        static bool B(Dictionary<string, object> o, string k) => (bool)o[k];
        static string S(Dictionary<string, object> o, string k) => (string)o[k] ?? "";

        public static SimState Read(Dictionary<string, object> o)
        {
            var t = (Dictionary<string, object>)o["tuning"];
            var s = new SimState
            {
                Seed = (uint)D(o, "seed"), RngState = (uint)D(o, "rngState"), Tick = I(o, "tick"), Paused = B(o, "paused"),
                Won = B(o, "won"), Lost = B(o, "lost"), Credits = I(o, "credits"), Energy = I(o, "energy"),
                Tuning = new Tuning
                {
                    StartCredits = I(t, "startCredits"), StartEnergy = I(t, "startEnergy"), EnergyPerTick = I(t, "energyPerTick"),
                    BaseIncome = I(t, "baseIncome"), UnitIncome = I(t, "unitIncome"), UnitUpkeep = I(t, "unitUpkeep"),
                    SpawnCost = I(t, "spawnCost"), SpawnCostGrowth = I(t, "spawnCostGrowth"), DriftRange = I(t, "driftRange"),
                    WinCredits = I(t, "winCredits"),
                },
            };
            foreach (Dictionary<string, object> e in (List<object>)o["entities"])
                s.Entities.Add(new Entity { Id = S(e, "id"), Kind = S(e, "kind"), X = D(e, "x"), Y = D(e, "y"), Z = D(e, "z"), Speed = I(e, "speed") });
            foreach (Dictionary<string, object> l in (List<object>)o["log"])
            {
                var a = new SimAction { Type = S(l, "type"), Kind = S(l, "kind"), Id = S(l, "id"), X = D(l, "x"), Z = D(l, "z") };
                s.ActionLog.Add(new LogEntry { Tick = I(l, "tick"), Ok = B(l, "ok"), Action = a });
            }
            return s;
        }
    }
}
