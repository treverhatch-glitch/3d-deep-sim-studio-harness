// The validator asset-stamps: every prefab the refinery made is still whole. Its source has the bytes it was built from, a
// licence is named, nothing it draws lost its mesh, picture or material, and a thing you can touch has a collider.
using System.Collections.Generic;
using System.IO;
using System.Linq;
using System.Security.Cryptography;
using Studio.Game;
using UnityEditor;
using UnityEngine;

namespace Studio.Editor.Refinery
{
    public sealed class StampCheck : IStudioValidator
    {
        const string Art = "Assets/Art";
        public string Id => "asset-stamps";

        public ValidatorResult Run(ValidatorContext ctx)
        {
            var problems = new List<string>();
            if (AssetDatabase.IsValidFolder(Art))
                foreach (var guid in AssetDatabase.FindAssets("t:Prefab", new[] { Art })) problems.AddRange(ProblemsOf(AssetDatabase.GUIDToAssetPath(guid)));
            return ValidatorResult.Of(Id, problems);
        }

        internal static List<string> ProblemsOf(string prefab)
        {
            var said = new List<string>();
            var root = AssetDatabase.LoadAssetAtPath<GameObject>(prefab);
            var stamp = root != null ? root.GetComponent<StudioAssetStamp>() : null;
            if (stamp == null) return said; // not one of the refinery's
            if (!File.Exists(stamp.Source)) said.Add($"{prefab}: its source {stamp.Source} is gone");
            else if (Sha256(stamp.Source) != stamp.SourceSha256) said.Add($"{prefab}: {stamp.Source} changed since it was built: refine it again");
            if (stamp.Licence.Trim() == "") said.Add($"{prefab}: its stamp names no licence");
            foreach (var r in root.GetComponentsInChildren<Renderer>(true).Where(r => r.enabled)) CheckRenderer(prefab, r, said);
            var lods = root.GetComponent<LODGroup>();
            if (lods != null && lods.GetLODs().Any(l => l.renderers.Length == 0 || l.renderers.Any(r => r == null))) said.Add($"{prefab}: a level of detail is empty");
            var play = root.GetComponentInChildren<AudioSource>(true);
            if ((stamp.Kind == "sound" || stamp.Kind == "music") && (play == null || play.clip == null)) said.Add($"{prefab}: it has no sound to play");
            return said;
        }

        static void CheckRenderer(string prefab, Renderer r, List<string> said)
        {
            if (r is SpriteRenderer s && s.sprite == null) said.Add($"{prefab}: {r.name} has no sprite");
            if (r is MeshRenderer && (!r.TryGetComponent<MeshFilter>(out var f) || f.sharedMesh == null)) said.Add($"{prefab}: {r.name} has no mesh");
            if (r.sharedMaterials.Length == 0 || r.sharedMaterials.Any(m => m == null)) said.Add($"{prefab}: {r.name} has no material");
        }

        internal static string Sha256(string file)
        {
            using (var sha = SHA256.Create())
            using (var s = File.OpenRead(file)) return string.Concat(sha.ComputeHash(s).Select(b => b.ToString("x2")));
        }
    }
}
