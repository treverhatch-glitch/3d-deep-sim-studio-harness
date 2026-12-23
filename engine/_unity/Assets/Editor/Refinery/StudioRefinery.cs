// The second half of prompt to prefab: a generated file that passed its gates becomes a prefab a level can use, with its
// collider, levels of detail, material and stamp. The harness (harness/engines/unity/prefab-refinery.mjs) puts one <id>.order.json for each in
// Library/StudioRefinery and reads <id>.report.json there. The orders are worked off by
//   -batchmode -executeMethod Studio.Editor.Refinery.StudioRefinery.RunBatch   (no -quit: it ends the editor itself)
// or, when a person has the project open, by the menu Studio > Build waiting prefabs.
// Building the same order twice gives the same prefab: it is saved over the old one, so scenes keep their references.
using System;
using System.Collections.Generic;
using System.IO;
using Studio.Game;
using UnityEditor;
using UnityEngine;

namespace Studio.Editor.Refinery
{
    public static class StudioRefinery
    {
        /// <summary>One prefab under construction.</summary>
        internal sealed class Job
        {
            public RefineOrder Order;
            public GameObject Root;
            public readonly List<string> Parts = new List<string>();
            public readonly List<string> Problems = new List<string>();
            public string Folder => Path.GetDirectoryName(Order.source).Replace('\\', '/');
            public string At(string ending) => $"{Folder}/{Order.id}{ending}";
        }

        static readonly Dictionary<string, Action<Job>> Builders = new Dictionary<string, Action<Job>>
        {
            { "mesh", MeshPrefab.Build }, { "sprite", SpritePrefab.Build }, { "sheet", SpritePrefab.BuildSheet },
            { "texture", SurfacePrefab.Build }, { "sound", SoundPrefab.Build }, { "music", SoundPrefab.Build },
        };

        const string Waiting = "Library/StudioRefinery";

        /// <summary>Ends the editor with 0 when every prefab was built, 1 when one was refused, 2 when the run itself failed.</summary>
        public static void RunBatch()
        {
            int code = 2;
            try { code = RunWaiting() == 0 ? 0 : 1; }
            catch (Exception e) { Debug.LogError("[refinery] " + e); }
            EditorApplication.Exit(code);
        }

        [MenuItem("Studio/Build waiting prefabs")]
        static void FromTheMenu()
        {
            int refused = RunWaiting();
            Debug.Log(refused == 0 ? "[refinery] every waiting prefab was built" : $"[refinery] {refused} refused: the console says why");
        }

        /// <summary>Works off every order there is; how many were refused.</summary>
        internal static int RunWaiting()
        {
            AssetDatabase.Refresh();
            int refused = 0;
            foreach (var file in Directory.Exists(Waiting) ? Directory.GetFiles(Waiting, "*.order.json") : new string[0])
            {
                RefineResult r;
                try { r = Refine(JsonUtility.FromJson<RefineOrder>(File.ReadAllText(file))); }
                catch (Exception e) { r = new RefineResult { problems = new[] { "the order cannot be read: " + e.Message } }; }
                if (!r.ok) { refused++; Debug.LogError($"[refinery] {r.id}: {string.Join("; ", r.problems)}"); }
                var report = file.Replace(".order.json", ".report.json");
                File.WriteAllText(report + ".tmp", JsonUtility.ToJson(r));
                if (File.Exists(report)) File.Delete(report);
                File.Move(report + ".tmp", report);
                File.Delete(file);
            }
            return refused;
        }

        /// <summary>Builds one prefab. A refused order leaves the old prefab as it was.</summary>
        public static RefineResult Refine(RefineOrder order)
        {
            var job = new Job { Order = order };
            string prefab = "";
            try
            {
                if (!Builders.TryGetValue(order.kind, out var build)) job.Problems.Add($"\"{order.kind}\" is not a kind of asset");
                else if (!order.source.StartsWith("Assets/", StringComparison.Ordinal) || !File.Exists(order.source))
                    job.Problems.Add($"there is no file {order.source}");
                else if (order.licence.Trim() == "") job.Problems.Add("its row in the asset ledger names no licence");
                else if (StampCheck.Sha256(order.source) != order.sha256) job.Problems.Add($"{order.source} is not the file that was approved");
                else
                {
                    job.Root = new GameObject(order.id);
                    build(job);
                    if (job.Problems.Count == 0) Stamp(job);
                    if (job.Problems.Count == 0) prefab = Save(job);
                }
            }
            catch (Exception e) { job.Problems.Add($"{e.GetType().Name}: {e.Message}"); }
            finally { if (job.Root != null) UnityEngine.Object.DestroyImmediate(job.Root); }
            return new RefineResult { id = order.id, order = order.order, ok = job.Problems.Count == 0, prefab = prefab, parts = job.Parts.ToArray(), problems = job.Problems.ToArray() };
        }

        static void Stamp(Job job)
        {
            var stamp = job.Root.AddComponent<StudioAssetStamp>();
            var o = job.Order;
            stamp.AssetId = o.id; stamp.Kind = o.kind; stamp.Source = o.source; stamp.SourceSha256 = o.sha256;
            stamp.Licence = o.licence; stamp.LedgerId = o.ledger; stamp.MadeBy = o.madeBy;
        }

        static string Save(Job job)
        {
            var at = job.At(".prefab");
            PrefabUtility.SaveAsPrefabAsset(job.Root, at, out bool saved);
            if (!saved) { job.Problems.Add($"Unity could not save {at}"); return ""; }
            AssetDatabase.SaveAssets();
            job.Problems.AddRange(StampCheck.ProblemsOf(at));
            return at;
        }

        /// <summary>Saves an asset at its place. One that is there keeps its identity and takes the new content.</summary>
        internal static T Keep<T>(Job job, T made, string ending) where T : UnityEngine.Object
        {
            var at = job.At(ending);
            job.Parts.Add(at);
            var old = AssetDatabase.LoadAssetAtPath<T>(at);
            if (old == null) { AssetDatabase.CreateAsset(made, at); return made; }
            made.name = old.name;
            EditorUtility.CopySerialized(made, old);
            EditorUtility.SetDirty(old);
            UnityEngine.Object.DestroyImmediate(made);
            return old;
        }

        /// <summary>A box round everything that is drawn.</summary>
        internal static void AddBox(GameObject root)
        {
            var renderers = root.GetComponentsInChildren<Renderer>();
            var box = root.AddComponent<BoxCollider>();
            if (renderers.Length == 0) return;
            var all = renderers[0].bounds;
            foreach (var r in renderers) all.Encapsulate(r.bounds);
            box.center = root.transform.InverseTransformPoint(all.center);
            box.size = Vector3.Max(all.size, Vector3.one * 0.01f); // a flat thing still has something to hit
        }
    }
}
