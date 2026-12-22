// The template game's side of the playthrough bridge (StudioBridge.cs): its clock, its state for the dump, a save file
// per slot and red's one action. A game made from the template keeps this shape: Fill() lists its entities and HUD
// figures, Save() and Load() call its real save system and answer the save file's path.
// Saves go to <persistentDataPath>/studio-saves/<slot>.json and hold the whole SimState, so a load is exact.
using System.Collections.Generic;
using System.IO;
using Studio.Sim;
using UnityEngine;

namespace Studio.Game
{
    // Under Studio.Game the bare name "Sim" is the namespace Studio.Sim, not the class in it: the alias makes it the class.
    using Sim = global::Studio.Sim.Sim;

    public sealed partial class GameDriver : IStudioClock, IStudioStateSource, IStudioSaveHooks, IStudioActions
    {
        long IStudioClock.Tick => State.Tick;
        long IStudioClock.Seed => State.Seed;
        bool IStudioClock.Paused => State.Paused;

        void IStudioStateSource.Fill(StudioStateFrame frame)
        {
            foreach (var e in State.Entities)
            {
                views.TryGetValue(e.Id, out var view);
                frame.Entities.Add(new StudioEntity
                {
                    Id = e.Id,
                    Kind = e.Kind,
                    State = e.Speed > 0 ? "moving" : "idle",
                    Pos = new[] { e.X, e.Y, e.Z },
                    Vel = new[] { e.Speed * 0.5 / TickSeconds, 0.0, 0.0 }, // metres a second: Sim.Step moves Speed x 0.5 a tick
                    Min = new[] { e.X - 0.5, e.Y, e.Z - 0.5 },
                    Max = new[] { e.X + 0.5, e.Y + 1.0, e.Z + 0.5 },
                    View = view,
                });
            }
            int units = Sim.UnitCount(State);
            frame.Money = State.Credits;
            frame.Counters["money"] = State.Credits;
            frame.Counters["energy"] = State.Energy;
            frame.Counters["units"] = units;
            frame.Milestones["first-purchase"] = units > 1;
            frame.Milestones["won"] = State.Won;
        }

        string IStudioActions.Act(string action)
        {
            if (action != "buy") return $"the template has one action, buy (not {action})";
            Buy();
            return null;
        }

        static string SavePath(string slot) => Path.Combine(Application.persistentDataPath, "studio-saves", slot + ".json");

        string IStudioSaveHooks.Save(string slot, out string file)
        {
            file = SavePath(slot);
            var w = new StudioJsonWriter().BeginObject().Field("schemaVersion", Sim.CurrentSchemaVersion).Field("asked", asked);
            WriteSim(w, State);
            StudioSaveFile.Write(file, w.EndObject().ToString());
            return null;
        }

        string IStudioSaveHooks.Load(string slot)
        {
            var file = SavePath(slot);
            return File.Exists(file) ? ((IStudioSaveHooks)this).LoadFile(file) : $"no save in slot {slot}";
        }

        string IStudioSaveHooks.LoadFile(string file)
        {
            int askedThen = 0;
            var loaded = StudioSaveFile.Read(file, text =>
            {
                var o = (Dictionary<string, object>)StudioJson.Parse(text);
                var save = new SimSaveEnvelope { SchemaVersion = o.ContainsKey("schemaVersion") ? I(o, "schemaVersion") : 1, State = ReadSim(o) };
                askedThen = I(o, "asked");
                return SimMigrations.Migrate(save).State;
            }, out var why);
            if (loaded == null) return why;
            if (why != null) Debug.LogWarning("[save] " + why);
            State = loaded;
            asked = askedThen;
            pending.Clear();
            var keep = new HashSet<string>();
            foreach (var e in State.Entities) keep.Add(e.Id);
            var gone = new List<string>();
            foreach (var id in views.Keys) if (!keep.Contains(id)) gone.Add(id);
            foreach (var id in gone) { Destroy(views[id]); views.Remove(id); }
            return null;
        }

        static void WriteSim(StudioJsonWriter w, SimState s)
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

        static int I(Dictionary<string, object> o, string k) => (int)(double)o[k];
        static double D(Dictionary<string, object> o, string k) => (double)o[k];
        static bool B(Dictionary<string, object> o, string k) => (bool)o[k];
        static string S(Dictionary<string, object> o, string k) => (string)o[k] ?? "";

        static SimState ReadSim(Dictionary<string, object> o)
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
