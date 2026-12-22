// What a made prefab is and where it came from. The refinery (Assets/Editor/Refinery) puts it on every prefab it builds, and
// the asset-stamps validator refuses a prefab whose source file is no longer the one it was built from.
using UnityEngine;

namespace Studio.Game
{
    [DisallowMultipleComponent]
    public sealed class StudioAssetStamp : MonoBehaviour
    {
        /// <summary>The id in the asset catalog (studio/asset-library.json).</summary>
        public string AssetId = "";
        /// <summary>mesh, sprite, sheet, texture, sound or music.</summary>
        public string Kind = "";
        /// <summary>The generated file this was built from, and the SHA-256 it had.</summary>
        public string Source = "";
        public string SourceSha256 = "";
        /// <summary>The licence of its row in the asset ledger, and that row's id.</summary>
        public string Licence = "";
        public string LedgerId = "";
        public string MadeBy = "";
    }
}
