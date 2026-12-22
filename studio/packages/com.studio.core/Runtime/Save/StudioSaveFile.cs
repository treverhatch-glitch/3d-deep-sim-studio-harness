// A save file that outlives a crash. Write puts the whole text into a new file and swaps it in, and the save it replaces
// stays beside it as <file>.bak. Read takes the save, or the backup when the save is cut off or damaged, and says so. No
// engine types and no rules of the game: the caller turns the text into its state.
using System;
using System.IO;

namespace Studio.Game
{
    public static class StudioSaveFile
    {
        public static string BackupOf(string file) => file + ".bak";

        public static void Write(string file, string text)
        {
            Directory.CreateDirectory(Path.GetDirectoryName(Path.GetFullPath(file)));
            var next = file + ".tmp";
            File.WriteAllText(next, text);
            if (File.Exists(file)) File.Replace(next, file, BackupOf(file));
            else File.Move(next, file);
        }

        /// <summary>
        /// The state of a save, or null when neither the file nor its backup can be read. why: null for a clean load, else
        /// what was wrong. A save that parse refuses with InvalidOperationException (it is of a later version of the game, or
        /// a migration is missing) is not damaged: an older backup never takes its place.
        /// </summary>
        public static T Read<T>(string file, Func<string, T> parse, out string why) where T : class
        {
            why = null;
            if (!File.Exists(file) && !File.Exists(BackupOf(file))) { why = $"no save file {file}"; return null; }
            foreach (var from in new[] { file, BackupOf(file) })
            {
                try
                {
                    var state = parse(File.ReadAllText(from));
                    if (state != null)
                    {
                        if (why != null) why = $"loaded the backup: {why}";
                        return state;
                    }
                    why = Join(why, $"{Path.GetFileName(from)} holds no state");
                }
                catch (InvalidOperationException e) { why = Join(why, e.Message); return null; }
                catch (Exception e) { why = Join(why, $"{Path.GetFileName(from)}: {e.GetType().Name}: {e.Message}"); }
            }
            return null;
        }

        static string Join(string a, string b) => a == null ? b : a + "; " + b;
    }
}
