// A tiling texture to a lit material, and a prefab of one square metre-true tile that wears it.
using UnityEditor;
using UnityEngine;

namespace Studio.Editor.Refinery
{
    static class SurfacePrefab
    {
        const string LitShader = "Universal Render Pipeline/Lit";

        internal static void Build(StudioRefinery.Job job)
        {
            var importer = AssetImporter.GetAtPath(job.Order.source) as TextureImporter;
            if (importer == null) { job.Problems.Add($"Unity did not import {job.Order.source} as a texture"); return; }
            if (importer.wrapMode != TextureWrapMode.Repeat || importer.textureType != TextureImporterType.Default)
            {
                importer.textureType = TextureImporterType.Default;
                importer.wrapMode = TextureWrapMode.Repeat;
                importer.SaveAndReimport();
            }
            if (job.Order.tileMetres <= 0f) { job.Problems.Add($"a tile of {job.Order.tileMetres} m is no size"); return; }
            var material = Lit(job, ".mat", AssetDatabase.LoadAssetAtPath<Texture2D>(job.Order.source));
            if (material == null) return;
            var tile = new GameObject("Tile", typeof(MeshFilter), typeof(MeshRenderer));
            tile.transform.SetParent(job.Root.transform, false);
            tile.transform.localRotation = Quaternion.Euler(90f, 0f, 0f); // the quad faces up
            tile.transform.localScale = new Vector3(job.Order.tileMetres, job.Order.tileMetres, 1f);
            tile.GetComponent<MeshFilter>().sharedMesh = Resources.GetBuiltinResource<Mesh>("Quad.fbx");
            tile.GetComponent<MeshRenderer>().sharedMaterial = material;
            StudioRefinery.AddBox(job.Root);
        }

        /// <summary>A lit material in the order's colour, metal and smoothness, with the texture when there is one.</summary>
        internal static Material Lit(StudioRefinery.Job job, string ending, Texture2D texture)
        {
            var shader = Shader.Find(LitShader);
            if (shader == null) { job.Problems.Add($"the project has no shader {LitShader}"); return null; }
            var m = new Material(shader);
            if (texture != null) m.SetTexture("_BaseMap", texture);
            else if (ColorUtility.TryParseHtmlString(job.Order.colour, out var c)) m.SetColor("_BaseColor", c);
            m.SetFloat("_Metallic", Mathf.Clamp01(job.Order.metallic));
            m.SetFloat("_Smoothness", Mathf.Clamp01(job.Order.smoothness));
            return StudioRefinery.Keep(job, m, ending);
        }
    }
}
