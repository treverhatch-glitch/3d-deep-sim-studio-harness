// The game's data: the numbers of the rules, the level and the look, each a text of its own in Resources. A development build
// started with -studioData <folder> takes a file it finds there instead, so another level, look or feel is seen in seconds, with no build.
// Not in the store build.
using System;
using System.IO;
using UnityEngine;

namespace Studio.Game
{
    public static class StudioData
    {
#if !SHIP_BUILD
        static string folder;

        [RuntimeInitializeOnLoadMethod(RuntimeInitializeLoadType.SubsystemRegistration)]
        static void Forget() => folder = null;
#endif

        /// <summary>The folder of -studioData, or "". A test may set one.</summary>
        public static string Folder
        {
#if SHIP_BUILD
            get => "";
            set { }
#else
            get
            {
                if (folder != null) return folder;
                var args = Environment.GetCommandLineArgs();
                int i = Array.IndexOf(args, "-studioData");
                return folder = i >= 0 && i + 1 < args.Length ? args[i + 1] : "";
            }
            set => folder = value;
#endif
        }

        /// <summary>The text called name (StudioTuning, StudioLevel, StudioStyle), or `otherwise` when the game has none.</summary>
        public static string Text(string name, string otherwise)
        {
            if (Folder != "")
                foreach (var end in new[] { ".json", ".txt" })
                {
                    var file = Path.Combine(Folder, name + end);
                    if (File.Exists(file)) return File.ReadAllText(file);
                }
            var asset = Resources.Load<TextAsset>(name);
            return asset != null ? asset.text : otherwise;
        }
    }
}
