// What the importer does with a model, decided without an engine type so that plain .NET can test it (tools/EditorTests).
// StudioAssetPostprocessor.cs carries it out.
using System;
using System.Collections.Generic;

namespace Studio.Editor
{
    public static class StudioModelImport
    {
        /// <summary>
        /// The first import of the studio's art gets the presets. Every later one keeps what the .meta says: a person who chose
        /// Humanoid, or a readable mesh for a NavMesh or a mesh collider, chose it for a reason. A bought pack is never touched.
        /// </summary>
        public static bool TakesPresets(bool studioArt, bool firstImport) => studioArt && firstImport;

        /// <summary>
        /// The same choices for a .glb, by the names glTFast's importer keeps them under: mipmaps on (its own default is off, and a
        /// far wall then flickers), no second copy in memory, and Mecanim clips in a folder for rigged models, no clips elsewhere.
        /// </summary>
        public static List<KeyValuePair<string, int>> GltfPresets(bool rigged) => new List<KeyValuePair<string, int>>
        {
            new KeyValuePair<string, int>("importSettings.generateMipMaps", 1),
            new KeyValuePair<string, int>("importSettings.texturesReadable", 0),
            new KeyValuePair<string, int>("importSettings.anisotropicFilterLevel", 4),
            new KeyValuePair<string, int>("importSettings.animationMethod", rigged ? 2 : 0), // AnimationMethod: None, Legacy, Mecanim
        };

        /// <summary>What a kept setting is warned about: (rule, what), the rule being what a waiver names.</summary>
        public static List<KeyValuePair<string, string>> Kept(bool studioArt, float scale, bool readable, bool hasRig, bool inRiggedFolder)
        {
            var said = new List<KeyValuePair<string, string>>();
            if (!studioArt) return said;
            if (Math.Abs(scale - 1.0f) > 0.0001f) said.Add(new KeyValuePair<string, string>("model-scale", $"its scale is {scale}, not 1"));
            if (readable) said.Add(new KeyValuePair<string, string>("readable-mesh", "the mesh is readable, so it is in memory twice"));
            if (!hasRig && inRiggedFolder) said.Add(new KeyValuePair<string, string>("rig-type", "it is in a folder for rigged models and has no rig"));
            return said;
        }
    }
}
