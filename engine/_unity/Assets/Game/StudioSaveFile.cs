// A save file that outlives a crash, a full disk and an older build. The text goes into a file of its own, is forced to the disk,
// and is swapped in; the save it replaces stays beside it as <file>.bak. The last line of a file is its seal: the version of the
// game that wrote it and a checksum. A damaged save never becomes the backup, and a build never writes over a save of a later
// one. A file without a seal is from before there was one, and is read as it is. No engine types and no rules of the game.
using System;
using System.Globalization;
using System.IO;
using System.Security.Cryptography;
using System.Text;

namespace Studio.Game
{
    public static class StudioSaveFile
    {
        const string Seal = "\n#studio-save ";
        static readonly object gate = new object();

        public static string BackupOf(string file) => file + ".bak";

        /// <summary>null when the save is on the disk, else why it was not written: what was there before is untouched.</summary>
        public static string Write(string file, string text, int version)
        {
            // One write at a time in this process. Another process has a next file of its own, and the swap is one step for both.
            lock (gate)
            {
                var next = $"{file}.{Guid.NewGuid():N}.tmp";
                try
                {
                    int there = Math.Max(VersionIn(file), VersionIn(BackupOf(file)));
                    if (there > version) return $"{Path.GetFileName(file)} is of a later version of the game ({there}, this is {version}): it is kept";
                    Directory.CreateDirectory(Path.GetDirectoryName(Path.GetFullPath(file)));
                    var bytes = new UTF8Encoding(false).GetBytes(text + Seal + version.ToString(CultureInfo.InvariantCulture) + " " + Sum(text) + "\n");
                    using (var f = new FileStream(next, FileMode.CreateNew, FileAccess.Write, FileShare.None))
                    {
                        f.Write(bytes, 0, bytes.Length);
                        f.Flush(true);
                    }
                    if (!File.Exists(file)) File.Move(next, file);
                    else File.Replace(next, file, Whole(file) ? BackupOf(file) : null);
                    return null;
                }
                catch (Exception e) when (e is IOException || e is UnauthorizedAccessException) { return $"{Path.GetFileName(file)} could not be written: {e.Message}"; }
                finally { try { File.Delete(next); } catch (Exception e) when (e is IOException || e is UnauthorizedAccessException) { } }
            }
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
                    var state = parse(Opened(File.ReadAllText(from), out _));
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

        /// <summary>The text inside the seal. FormatException when the checksum is another's. version: 0 without a seal.</summary>
        static string Opened(string all, out int version)
        {
            version = 0;
            int at = all.LastIndexOf(Seal, StringComparison.Ordinal);
            if (at < 0) return all;
            var parts = all.Substring(at + Seal.Length).Trim().Split(' ');
            var text = all.Substring(0, at);
            if (parts.Length != 2 || !int.TryParse(parts[0], NumberStyles.None, CultureInfo.InvariantCulture, out version) || parts[1] != Sum(text))
                throw new FormatException("the checksum does not fit: the save was cut off or changed");
            return text;
        }

        /// <summary>Is the file worth keeping as the backup? With a seal the checksum says so; without one it must be whole JSON.</summary>
        static bool Whole(string file)
        {
            try
            {
                var text = Opened(File.ReadAllText(file), out int version);
                return version > 0 || Ends(text);
            }
            catch (Exception e) when (e is FormatException || e is IOException) { return false; }
        }

        /// <summary>Does JSON with no seal (of an older game) close everything it opens? One that a crash cut off does not.</summary>
        static bool Ends(string json)
        {
            int open = 0;
            bool quoted = false;
            for (int i = 0; i < json.Length; i++)
            {
                char c = json[i];
                if (quoted) { if (c == '\\') i++; else quoted = c != '"'; }
                else if (c == '"') quoted = true;
                else if (c == '{' || c == '[') open++;
                else if (c == '}' || c == ']') { if (--open == 0) return json.Substring(i + 1).Trim() == ""; }
            }
            return false;
        }

        /// <summary>The version of the game that wrote the file; 0 when it has no seal, is damaged or is not there.</summary>
        public static int VersionIn(string file)
        {
            if (!File.Exists(file)) return 0;
            try { Opened(File.ReadAllText(file), out int version); return version; }
            catch (Exception e) when (e is FormatException || e is IOException) { return 0; }
        }

        static string Sum(string text)
        {
            using (var sha = SHA256.Create())
            {
                var hex = new StringBuilder(64);
                foreach (var b in sha.ComputeHash(Encoding.UTF8.GetBytes(text))) hex.Append(b.ToString("x2", CultureInfo.InvariantCulture));
                return hex.ToString();
            }
        }

        static string Join(string a, string b) => a == null ? b : a + "; " + b;
    }
}
