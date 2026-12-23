// What the harness asks of the refinery and what it answers (harness/engines/unity/prefab-refinery.mjs writes and reads both as JSON).
using System;

namespace Studio.Editor.Refinery
{
    [Serializable]
    public sealed class RefineOrder
    {
        public string id = "";
        /// <summary>The harness's name for this very order; the answer carries it back.</summary>
        public string order = "";
        /// <summary>mesh, sprite, sheet, texture, sound or music.</summary>
        public string kind = "";
        /// <summary>The generated file, in the project: Assets/Art/Props/crate/crate.glb. The prefab goes beside it.</summary>
        public string source = "";
        public string sha256 = "";
        public string licence = "";
        public string ledger = "";
        public string madeBy = "";
        /// <summary>mesh: hull, box or none. Anything else gets a box.</summary>
        public string collider = "hull";
        /// <summary>mesh: the share of the screen's height under which each LOD gives way to the next.</summary>
        public float[] lodHeights = new float[0];
        /// <summary>The colour of a mesh that came with no material, and of nothing else: #rrggbb.</summary>
        public string colour = "";
        public float metallic;
        public float smoothness = 0.4f;
        /// <summary>sprite and sheet.</summary>
        public float pixelsPerUnit = 100f;
        /// <summary>sheet: frames per second. Where the frames are is in the sheet's own .sprites.json.</summary>
        public float fps = 12f;
        /// <summary>texture: the metres one tile covers.</summary>
        public float tileMetres = 1f;
        /// <summary>sound and music.</summary>
        public float volume = 1f;
        public bool loop;
    }

    [Serializable]
    public sealed class RefineResult
    {
        public string id = "";
        public string order = "";
        public bool ok;
        public string prefab = "";
        /// <summary>The other files it wrote, such as materials and animation clips.</summary>
        public string[] parts = new string[0];
        public string[] problems = new string[0];
    }
}
