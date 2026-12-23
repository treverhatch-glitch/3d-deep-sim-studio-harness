// The game's own saving, in every build: the player's slots, a save every minute and whenever the game may be about to end
// (it is paused, loses the focus or quits), and the last game picked up at the next start. The playthrough bridge calls the
// same methods; it is not in the store build, so nothing here may need it.
using System.Collections.Generic;
using System.IO;
using Studio.Sim;
using UnityEngine;

namespace Studio.Game
{
    using Sim = global::Studio.Sim.Sim;

    public sealed partial class GameDriver
    {
        const float AutosaveSeconds = 60f;

        public static StudioSaveSlots Saves => new StudioSaveSlots(Path.Combine(Application.persistentDataPath, "studio-saves"));

        /// <summary>On for a game the player started. A test, a playthrough or a picture tour starts with a new game and leaves none.</summary>
        bool autosave;
        float nextAutosave;

        /// <summary>null when saved, else why not. The game goes on either way.</summary>
        public string SaveTo(string slot, out string file)
        {
            var why = Saves.Save(slot, State, asked, out file);
            if (why != null) Debug.LogWarning("[save] " + why);
            return why;
        }

        /// <summary>null when the slot was loaded, else why not: the game that runs is then unchanged.</summary>
        public string LoadFrom(string slot) => Take(Saves.Load(slot, out var why), why);

        public string LoadFromFile(string file) => Take(StudioSaveSlots.LoadFile(file, out var why), why);

        /// <summary>A new game; the autosave is the new game's from now on.</summary>
        public void NewGame(uint seed)
        {
            Seed = seed;
            Show(Sim.CreateInitialState(seed, ChosenTuning()), 0);
            if (autosave) Autosave();
        }

        string Take(SimSaveEnvelope save, string why)
        {
            if (save == null) return why;
            if (why != null) Debug.LogWarning("[save] " + why);
            Seed = save.Seed;
            Show(save.State, save.Asked);
            return null;
        }

        /// <summary>Another state in place of the one that runs: what belonged to the old one goes.</summary>
        void Show(SimState state, int askedThen)
        {
            State = state;
            asked = askedThen;
            pending.Clear();
            hudTick = -1;
            var keep = new HashSet<string>();
            foreach (var e in State.Entities) keep.Add(e.Id);
            var gone = new List<string>();
            foreach (var id in views.Keys) if (!keep.Contains(id)) gone.Add(id);
            foreach (var id in gone) { Destroy(views[id]); views.Remove(id); }
        }

        /// <summary>Called once by the game that starts itself: the last game goes on, unless it was over.</summary>
        void ContinueLastGame()
        {
            autosave = true;
            nextAutosave = Time.unscaledTime + AutosaveSeconds;
            var last = Saves.Load(StudioSaveSlots.Auto, out var why);
            if (last != null)
            {
                if (Sim.Outcome(last.State) == "") Take(last, why);
                return;
            }
            var kept = Saves.SetAside(StudioSaveSlots.Auto);
            if (kept != "") Debug.LogWarning($"[save] the last game could not be loaded and is kept as {kept}: {why}");
        }

        void Autosave()
        {
            nextAutosave = Time.unscaledTime + AutosaveSeconds;
            SaveTo(StudioSaveSlots.Auto, out _);
        }

        void AutosaveWhenDue() { if (autosave && Time.unscaledTime >= nextAutosave) Autosave(); }

        void OnApplicationPause(bool paused) { if (autosave && paused) Autosave(); }
        void OnApplicationFocus(bool focused) { if (autosave && !focused) Autosave(); }
        void OnApplicationQuit() { if (autosave) Autosave(); }
    }
}
