// What a texture holds, read from its file name. The words of the name are judged, not a pattern at its end: packs write
// rock_normal_2k, T_Wall_Normal_01, WoodRoughness and brick-ao-4K. The last word that says something wins, so
// T_Metal_BaseColor is a colour picture of metal. No engine types: the .NET tests read it.
using System;
using System.Collections.Generic;

namespace Studio.Editor
{
    public enum TextureContent { Color, Normal, Data }

    public static class StudioTextureNames
    {
        static readonly HashSet<string> Normal = Set("normal normals normalmap nrm nor norm nml normalgl normaldx");
        static readonly HashSet<string> Data = Set("height heightmap disp displacement bump parallax mask maskmap masks rough roughness"
            + " metal metallic metalness metallicsmoothness smoothness gloss glossiness ao occlusion ambientocclusion orm arm rma mra"
            + " mrao opacity alpha data flow flowmap cavity curvature thickness");
        static readonly HashSet<string> Color = Set("albedo basecolor basecolour basemap base color colour diffuse diff col emissive"
            + " emission emit specular spec sprite icon");
        // Words that say nothing of the content: the tool's flavour, the size, a version, a copy.
        static readonly HashSet<string> Noise = Set("gl dx opengl directx map tex texture uncompressed raw linear srgb final copy new");

        static HashSet<string> Set(string words) => new HashSet<string>(words.Split(' '), StringComparer.Ordinal);

        /// <summary>The lower-case words of a file name: split at anything but letters and digits, and where aB or a1 meet.</summary>
        public static List<string> Words(string name)
        {
            var words = new List<string>();
            int start = 0;
            name ??= "";
            for (int i = 0; i <= name.Length; i++)
            {
                bool end = i == name.Length || !char.IsLetterOrDigit(name[i]);
                bool turn = !end && i > start && ((char.IsUpper(name[i]) && char.IsLower(name[i - 1]))
                    || (char.IsDigit(name[i]) && char.IsLetter(name[i - 1])));
                if (!end && !turn) continue;
                if (i > start) words.Add(name.Substring(start, i - start).ToLowerInvariant());
                start = end ? i + 1 : i;
            }
            return words;
        }

        public static TextureContent Read(string name)
        {
            var words = Words(name);
            for (int i = words.Count - 1; i >= 0; i--)
            {
                var w = words[i];
                if (char.IsDigit(w[0]) || Noise.Contains(w)) continue;
                if (w == "color" || w == "colour") return TextureContent.Color;
                if (Normal.Contains(w)) return TextureContent.Normal;
                if (Data.Contains(w)) return TextureContent.Data;
                if (Color.Contains(w)) return TextureContent.Color;
                // Unreal's one-letter ends, only behind its T_ prefix: T_Wall_N, T_Wall_R.
                if (w.Length == 1 && words.Count > 2 && words[0] == "t")
                    return w == "n" ? TextureContent.Normal : w == "r" || w == "m" || w == "h" ? TextureContent.Data : TextureContent.Color;
                return TextureContent.Color; // an unknown last word: a thing's name
            }
            return TextureContent.Color;
        }
    }
}
