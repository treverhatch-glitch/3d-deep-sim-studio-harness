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
            StudioSimSave.Write(w, State);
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
                var save = new SimSaveEnvelope { SchemaVersion = o.ContainsKey("schemaVersion") ? StudioSimSave.I(o, "schemaVersion") : 1, State = StudioSimSave.Read(o) };
                askedThen = StudioSimSave.I(o, "asked");
                return SimMigrations.Migrate(save).State;
            }, out var why);
            if (loaded == null) return why;
            if (why != null) Debug.LogWarning("[save] " + why);
            State = loaded;
            asked = askedThen;
            pending.Clear();
            hudTick = -1;
            var keep = new HashSet<string>();
            foreach (var e in State.Entities) keep.Add(e.Id);
            var gone = new List<string>();
            foreach (var id in views.Keys) if (!keep.Contains(id)) gone.Add(id);
            foreach (var id in gone) { Destroy(views[id]); views.Remove(id); }
            return null;
        }
    }
}
