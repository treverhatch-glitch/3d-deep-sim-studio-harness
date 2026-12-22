// A model with meshes <id>_LOD0, <id>_LOD1 ... and a hull UCX_<id>, as the normaliser leaves it, to a prefab: a LODGroup over
// the levels, the hull as a convex collider, and materials of its own that a person can edit.
using System;
using System.Collections.Generic;
using System.Linq;
using System.Text.RegularExpressions;
using UnityEditor;
using UnityEngine;

namespace Studio.Editor.Refinery
{
    static class MeshPrefab
    {
        static readonly Regex LodName = new Regex(@"_LOD(\d)$", RegexOptions.IgnoreCase);
        static readonly float[] Heights = { 0.5f, 0.2f, 0.05f, 0.02f };

        internal static void Build(StudioRefinery.Job job)
        {
            var model = AssetDatabase.LoadAssetAtPath<GameObject>(job.Order.source);
            if (model == null) { job.Problems.Add($"Unity did not import {job.Order.source} as a model (is com.unity.cloud.gltfast in the project?)"); return; }
            // It stays an instance of the model: a new version of the file shows in the prefab.
            var body = (GameObject)PrefabUtility.InstantiatePrefab(model, job.Root.transform);
            body.name = "Model";
            var hulls = body.GetComponentsInChildren<MeshFilter>(true).Where(IsHull).ToList();
            var drawn = body.GetComponentsInChildren<Renderer>(true).Where(r => !hulls.Any(h => h.gameObject == r.gameObject)).ToList();
            if (drawn.Count == 0) { job.Problems.Add("the model has nothing to draw"); return; }
            foreach (var h in hulls) if (h.TryGetComponent<Renderer>(out var r)) r.enabled = false;
            Colliders(job, hulls);
            Levels(job, drawn);
            Materials(job, drawn);
        }

        static bool IsHull(MeshFilter m) =>
            m.name.StartsWith("UCX_", StringComparison.OrdinalIgnoreCase)
            || (m.sharedMesh != null && m.sharedMesh.name.StartsWith("UCX_", StringComparison.OrdinalIgnoreCase));

        static void Colliders(StudioRefinery.Job job, List<MeshFilter> hulls)
        {
            if (job.Order.collider == "none") return;
            if (job.Order.collider == "hull" && hulls.Count == 0)
            {
                job.Problems.Add($"the order asks for its hull and the model has no mesh called UCX_{job.Order.id}");
                return;
            }
            if (job.Order.collider == "hull")
                foreach (var h in hulls)
                {
                    var c = h.gameObject.AddComponent<MeshCollider>();
                    c.sharedMesh = h.sharedMesh;
                    c.convex = true;
                }
            else StudioRefinery.AddBox(job.Root);
        }

        static void Levels(StudioRefinery.Job job, List<Renderer> drawn)
        {
            var levels = drawn.GroupBy(LevelOf).OrderBy(g => g.Key).ToList();
            if (levels.Count < 2) return;
            if (levels.Where((g, i) => g.Key != i).Any()) { job.Problems.Add("its levels of detail do not run 0, 1, 2 without a gap"); return; }
            var asked = job.Order.lodHeights.Length >= levels.Count ? job.Order.lodHeights : Heights;
            if (levels.Count > asked.Length) { job.Problems.Add($"it has {levels.Count} levels of detail and heights for {asked.Length}"); return; }
            var group = job.Root.AddComponent<LODGroup>();
            group.SetLODs(levels.Select((g, i) => new LOD(asked[i], g.ToArray())).ToArray());
            group.RecalculateBounds();
        }

        static int LevelOf(Renderer r)
        {
            for (var t = r.transform; t != null; t = t.parent)
            {
                var m = LodName.Match(t.name);
                if (m.Success) return m.Groups[1].Value[0] - '0';
            }
            return 0;
        }

        static void Materials(StudioRefinery.Job job, List<Renderer> drawn)
        {
            var made = new Dictionary<Material, Material>();
            Material plain = null;
            foreach (var r in drawn)
            {
                var own = r.sharedMaterials;
                if (own.Length == 0) own = new Material[1];
                for (int i = 0; i < own.Length; i++)
                {
                    if (own[i] == null || own[i].shader == null || own[i].shader.name == "Hidden/InternalErrorShader")
                    {
                        if (plain == null) plain = SurfacePrefab.Lit(job, "_plain.mat", null);
                        own[i] = plain;
                    }
                    else if (made.TryGetValue(own[i], out var known)) own[i] = known;
                    else
                    {
                        var copy = StudioRefinery.Keep(job, new Material(own[i]), made.Count == 0 ? ".mat" : $"_{made.Count + 1}.mat");
                        made.Add(own[i], copy);
                        own[i] = copy;
                    }
                }
                r.sharedMaterials = own;
            }
        }
    }
}
