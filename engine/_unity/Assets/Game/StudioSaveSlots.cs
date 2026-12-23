// The player's saves, by slot: <folder>/<slot>.json. The game, the autosave and the playthrough bridge all save and load through
// here, in the store build too. No engine types: .NET runs its tests. A slot this build must not write over (it is of a later
// version of the game) is left alone, and the save goes to <slot>-v<version>, so neither game is lost.
using System;
using System.Collections.Generic;
using System.IO;
using Studio.Sim;

namespace Studio.Game
{
    using Sim = global::Studio.Sim.Sim;

    public sealed class StudioSaveSlots
    {
        public const string Auto = "auto";
        readonly string folder;

        public StudioSaveSlots(string folder) { this.folder = folder; }

        public string FileOf(string slot)
        {
            if (string.IsNullOrEmpty(slot) || slot.IndexOfAny(Path.GetInvalidFileNameChars()) >= 0 || slot.Contains("..") || slot.Contains("/") || slot.Contains("\\"))
                throw new ArgumentException($"\"{slot}\" is not a slot's name");
            return Path.Combine(folder, slot + ".json");
        }

        static string Own(string slot) => $"{slot}-v{Sim.CurrentSchemaVersion}";

        /// <summary>Saves; null, or why not. file: where the save is.</summary>
        public string Save(string slot, SimState state, int asked, out string file)
        {
            file = FileOf(slot);
            var text = SimSave.Text(state, asked);
            var why = StudioSaveFile.Write(file, text, Sim.CurrentSchemaVersion);
            if (why == null || !why.Contains("later version")) return why;
            file = FileOf(Own(slot));
            return StudioSaveFile.Write(file, text, Sim.CurrentSchemaVersion);
        }

        /// <summary>The save of a slot, or null. why: what was wrong; not null too when the backup was loaded.</summary>
        public SimSaveEnvelope Load(string slot, out string why)
        {
            var own = FileOf(Own(slot));
            return LoadFile(File.Exists(own) ? own : FileOf(slot), out why);
        }

        public static SimSaveEnvelope LoadFile(string file, out string why) => StudioSaveFile.Read(file, SimSave.Load, out why);

        /// <summary>The slots that hold something, the newest first.</summary>
        public List<string> Slots()
        {
            var found = new List<FileInfo>();
            if (Directory.Exists(folder)) found.AddRange(new DirectoryInfo(folder).GetFiles("*.json"));
            found.Sort((a, b) => b.LastWriteTimeUtc.CompareTo(a.LastWriteTimeUtc));
            return found.ConvertAll(f => Path.GetFileNameWithoutExtension(f.Name));
        }

        /// <summary>
        /// A save this game could not read is moved to a name of its own, so that the saves to come do not wear it away. Not one of
        /// a later version: that one stays where the later game looks for it. "" or the new name.
        /// </summary>
        public string SetAside(string slot)
        {
            var file = FileOf(slot);
            if (!File.Exists(file) || StudioSaveFile.VersionIn(file) > Sim.CurrentSchemaVersion) return "";
            var kept = $"{slot}-kept-{File.GetLastWriteTimeUtc(file):yyyyMMddHHmmss}";
            if (File.Exists(FileOf(kept))) kept += "-" + Guid.NewGuid().ToString("N").Substring(0, 8);
            File.Move(file, FileOf(kept));
            return kept;
        }

        public void Delete(string slot)
        {
            foreach (var file in new[] { FileOf(slot), FileOf(Own(slot)) })
                foreach (var f in new[] { file, StudioSaveFile.BackupOf(file) }) if (File.Exists(f)) File.Delete(f);
        }
    }
}
