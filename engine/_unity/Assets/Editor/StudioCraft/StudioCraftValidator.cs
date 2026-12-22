// StudioCraftValidator.cs — Batchmode Unity 6 craft, lighting kit, PBR, texture, LOD, and placeholder validator (PR-08).
// Entry point: -batchmode -nographics -quit -executeMethod StudioCraftValidator.RunBatch [-studioPhase 2] [-studioCraftReport out.json]
using System;
using System.Collections.Generic;
using System.Globalization;
using System.IO;
using System.Text;
using UnityEditor;
using UnityEditor.SceneManagement;
using UnityEngine;
using UnityEngine.Rendering;

public static class StudioCraftValidator
{
    public sealed class Report
    {
        public string ColorSpace = "";
        public string ManifestPipeline = "none";
        public string AssignedPipeline = "none";
        public readonly List<string> Problems = new List<string>();
        public readonly List<string> Warnings = new List<string>();
        public readonly List<string> Notes = new List<string>();
    }

    public static Action<Report> PipelineInspector;
    public static Action<Report, string> ScenePipelineInspector;

    static readonly string[] DataMapTokens = { "_normal", "_nrm", "_mask", "_orm", "_roughness", "_metallic", "_ao" };
    static readonly string[] MirrorTokens = { "mirror", "chrome", "glass", "water" };
    static readonly string[] PlaceholderPrefixes = { "Placeholder", "Blockout", "Greybox" };

    /// <summary>studio/game.json "dimension": "2d", "2.5d" or "3d" (the default).</summary>
    public static string Dimension = "3d";
    public static bool Is2D => Dimension == "2d";

    public static void RunBatch()
    {
        int phase = IntArg("-studioPhase", ReadBiblePhase());
        string reportOut = Arg("-studioCraftReport", null);
        var rep = Validate(phase);
        if (!string.IsNullOrEmpty(reportOut)) WriteReportJson(reportOut, rep);
        string status = rep.Problems.Count == 0 ? "OK" : "FAIL";
        Debug.Log($"[StudioCraftValidator] {status} colorSpace={rep.ColorSpace} manifestPipeline={rep.ManifestPipeline} " +
                  $"pipeline={rep.AssignedPipeline} phase={phase} problems={rep.Problems.Count} warnings={rep.Warnings.Count} " +
                  $"notes={string.Join("; ", rep.Notes)}");
        foreach (var w in rep.Warnings) Debug.LogWarning("[StudioCraftValidator] WARN " + w);
        foreach (var p in rep.Problems) Debug.LogError("[StudioCraftValidator] FAIL " + p);
        EditorApplication.Exit(rep.Problems.Count == 0 ? 0 : 1);
    }

    public static Report Validate(int phaseOpen = 1)
    {
        var rep = new Report();
        Dimension = ReadGameDimension();
        rep.Notes.Add("dimension=" + Dimension);
        CheckColorSpaceAndManifest(rep);
        if (PipelineInspector != null) PipelineInspector(rep);
        else CheckDefaultPipelineFallback(rep);
        CheckScenes(rep, phaseOpen);
        CheckTextures(rep);
        CheckMaterials(rep);
        CheckPrefabs(rep, phaseOpen);
        return rep;
    }

    static void CheckColorSpaceAndManifest(Report rep)
    {
        rep.ColorSpace = PlayerSettings.colorSpace.ToString();
        if (PlayerSettings.colorSpace != ColorSpace.Linear)
            rep.Problems.Add($"color-space: expected Linear, got {PlayerSettings.colorSpace} (set m_ActiveColorSpace: 1)");

        string mfPath = Path.Combine(Directory.GetCurrentDirectory(), "Packages", "manifest.json");
        if (!File.Exists(mfPath))
        {
            rep.Problems.Add("manifest: Packages/manifest.json missing");
            return;
        }
        string mf = File.ReadAllText(mfPath);
        bool hasUrp = mf.Contains("\"com.unity.render-pipelines.universal\"");
        bool hasHdrp = mf.Contains("\"com.unity.render-pipelines.high-definition\"");
        if (hasUrp && hasHdrp)
        {
            rep.ManifestPipeline = "both";
            rep.Problems.Add("manifest: both URP and HDRP are installed (single-pipeline lock violated)");
        }
        else if (!hasUrp && !hasHdrp)
        {
            rep.ManifestPipeline = "none";
            rep.Problems.Add("manifest: neither URP nor HDRP is installed (single-pipeline lock violated)");
        }
        else
        {
            rep.ManifestPipeline = hasUrp ? "URP" : "HDRP";
        }
        string expected = ReadBiblePipeline();
        if (!string.IsNullOrEmpty(expected) && rep.ManifestPipeline != "none" && rep.ManifestPipeline != "both"
            && !string.Equals(expected, rep.ManifestPipeline, StringComparison.OrdinalIgnoreCase))
        {
            rep.Problems.Add($"manifest: pipeline {rep.ManifestPipeline} disagrees with bible.json#techProfile.renderPipeline ({expected})");
        }
    }

    static void CheckDefaultPipelineFallback(Report rep)
    {
        var rp = GraphicsSettings.defaultRenderPipeline;
        if (rp == null)
        {
            rep.AssignedPipeline = "none";
            rep.Problems.Add("pipeline: GraphicsSettings.defaultRenderPipeline is null");
            return;
        }
        rep.AssignedPipeline = rp.GetType().Name;
        rep.Notes.Add("pipeline=" + rep.AssignedPipeline);
    }

    static void CheckScenes(Report rep, int phaseOpen)
    {
        var paths = new List<string>();
        foreach (var s in EditorBuildSettings.scenes)
            if (s.enabled && !string.IsNullOrEmpty(s.path) && File.Exists(s.path) && !paths.Contains(s.path))
                paths.Add(s.path);
        const string lookDev = "Assets/Scenes/GoldenLookDev.unity";
        if (!Is2D && File.Exists(lookDev) && !paths.Contains(lookDev)) paths.Add(lookDev);

        foreach (var scenePath in paths)
        {
            bool isTestWorld = scenePath.EndsWith("StudioTestWorld.unity", StringComparison.OrdinalIgnoreCase);
            var scene = EditorSceneManager.OpenScene(scenePath, OpenSceneMode.Single);
            if (!scene.IsValid()) { rep.Problems.Add($"scene: could not open {scenePath}"); continue; }

            // A scene with no objects is built in code when the game boots (Main.unity): there is no kit to check in it.
            if (scene.rootCount == 0) { rep.Notes.Add($"{scenePath}: empty, built in code"); continue; }

            if (!isTestWorld)
            {
                if (!Is2D) CheckSceneLightingAndCamera(rep, scenePath);
                if (ScenePipelineInspector != null) ScenePipelineInspector(rep, scenePath);
            }
            if (phaseOpen >= 2 && !isTestWorld)
            {
                foreach (var root in scene.GetRootGameObjects())
                    CheckPlaceholdersRecursive(root, scenePath, rep);
            }
        }
    }

    static void CheckSceneLightingAndCamera(Report rep, string scenePath)
    {
        bool hasKeyLight = false;
        foreach (var l in StudioCraftFind.All<Light>())
        {
            if (l.type != LightType.Directional) continue;
            hasKeyLight = true;
            var unit = l.lightUnit; // Unity 6 core Light.lightUnit
            rep.Notes.Add($"{Path.GetFileName(scenePath)}:lightUnit={unit}");
            if (l.shadows != LightShadows.Soft)
                rep.Problems.Add($"{scenePath}: directional light '{l.name}' must use Soft shadows");
            if (l.shadowStrength < 0.7f)
                rep.Warnings.Add($"{scenePath}: directional light '{l.name}' shadowStrength {l.shadowStrength:0.00} < 0.70");
            if (!l.useColorTemperature)
                rep.Problems.Add($"{scenePath}: directional light '{l.name}' must enable useColorTemperature");
            if (l.intensity <= 0f)
                rep.Problems.Add($"{scenePath}: directional light '{l.name}' intensity must be > 0");
        }
        if (!hasKeyLight) rep.Problems.Add($"{scenePath}: missing key Directional Light");

        var probes = StudioCraftFind.All<ReflectionProbe>();
        bool hasGoodProbe = false;
        foreach (var p in probes)
            if (p.hdr && p.resolution >= 256) hasGoodProbe = true;
        if (!hasGoodProbe)
            rep.Problems.Add($"{scenePath}: requires >= 1 ReflectionProbe with hdr=true and resolution>=256");
    }

    static void CheckTextures(Report rep)
    {
        foreach (var guid in AssetDatabase.FindAssets("t:Texture2D", new[] { "Assets" }))
        {
            string p = AssetDatabase.GUIDToAssetPath(guid);
            if (!(AssetImporter.GetAtPath(p) is TextureImporter ti)) continue;
            ti.GetSourceTextureWidthAndHeight(out int w, out int h);
            int maxDim = Mathf.Max(w, h);
            bool isUi = ti.textureType == TextureImporterType.Sprite || ti.textureType == TextureImporterType.GUI
                || p.IndexOf("/UI/", StringComparison.OrdinalIgnoreCase) >= 0;

            if (ti.textureType == TextureImporterType.Default && !isUi)
            {
                if (w > 0 && h > 0 && (!Mathf.IsPowerOfTwo(w) || !Mathf.IsPowerOfTwo(h)))
                    rep.Problems.Add($"texture: {p} is non-POT ({w}x{h})");
                if (!ti.mipmapEnabled)
                    rep.Problems.Add($"texture: {p} must have mipmaps enabled for 3D world use");
                if (ti.textureCompression == TextureImporterCompression.Uncompressed && maxDim > 256)
                    rep.Problems.Add($"texture: {p} ({w}x{h}) is Uncompressed (>256px banned)");
                var stand = ti.GetPlatformTextureSettings("Standalone");
                if (stand.overridden && stand.format == TextureImporterFormat.RGBA32 && maxDim > 256)
                    rep.Problems.Add($"texture: {p} ({w}x{h}) uses uncompressed RGBA32 on Standalone (>256px banned)");
                int cap = p.IndexOf("/Hero", StringComparison.OrdinalIgnoreCase) >= 0 ? 2048 : 1024;
                if (ti.maxTextureSize > 2048 || (cap == 1024 && p.IndexOf("/Prop", StringComparison.OrdinalIgnoreCase) >= 0 && ti.maxTextureSize > 1024))
                    rep.Problems.Add($"texture: {p} maxTextureSize {ti.maxTextureSize} exceeds cap {cap}");
            }

            string lower = Path.GetFileNameWithoutExtension(p).ToLowerInvariant();
            bool isData = ti.textureType == TextureImporterType.NormalMap;
            foreach (var tok in DataMapTokens) if (lower.Contains(tok)) isData = true;
            if (isData && ti.sRGBTexture)
                rep.Problems.Add($"texture: data/normal map {p} must have sRGBTexture=false");
        }
    }

    static void CheckMaterials(Report rep)
    {
        foreach (var guid in AssetDatabase.FindAssets("t:Material", new[] { "Assets" }))
        {
            string p = AssetDatabase.GUIDToAssetPath(guid);
            var mat = AssetDatabase.LoadAssetAtPath<Material>(p);
            if (mat == null) continue;
            if (mat.shader == null || mat.shader.name == "Hidden/InternalErrorShader" || !mat.shader.isSupported)
            {
                rep.Problems.Add($"material: {p} has missing or unsupported shader ({(mat.shader != null ? mat.shader.name : "null")})");
                continue;
            }
            if (mat.shader.name.StartsWith("Skybox/", StringComparison.OrdinalIgnoreCase)) continue;

            float metallic = mat.HasProperty("_Metallic") ? mat.GetFloat("_Metallic") : 0f;
            if (metallic < 0.5f && (mat.HasProperty("_BaseColor") || mat.HasProperty("_Color")))
            {
                Color c = mat.HasProperty("_BaseColor") ? mat.GetColor("_BaseColor") : mat.GetColor("_Color");
                Color lin = c.linear;
                float lum = 0.2126f * lin.r + 0.7152f * lin.g + 0.0722f * lin.b;
                if (lum < 0.02f || lum > 0.85f)
                    rep.Problems.Add($"material: {p} dielectric linear albedo luminance {lum:0.000} outside [0.02, 0.85]");
            }
            if (mat.HasProperty("_Smoothness") && mat.GetFloat("_Smoothness") > 0.98f && !IsMirrorWhitelisted(p))
                rep.Warnings.Add($"material: {p} has uniform _Smoothness={mat.GetFloat("_Smoothness"):0.00} > 0.98 on non-mirror asset");
        }
    }

    static bool IsMirrorWhitelisted(string path)
    {
        string low = path.ToLowerInvariant();
        foreach (var tok in MirrorTokens) if (low.Contains(tok)) return true;
        return false;
    }

    static void CheckPrefabs(Report rep, int phaseOpen)
    {
        foreach (var guid in AssetDatabase.FindAssets("t:Prefab", new[] { "Assets" }))
        {
            string p = AssetDatabase.GUIDToAssetPath(guid);
            var go = AssetDatabase.LoadAssetAtPath<GameObject>(p);
            if (go == null) continue;
            uint totalTris = CountMeshTriangles(go);
            if (totalTris > 5000)
            {
                var lod = go.GetComponentInChildren<LODGroup>(true);
                if (lod == null)
                {
                    rep.Problems.Add($"lod: {p} has {totalTris} tris (>5000) and no LODGroup");
                }
                else
                {
                    var lods = lod.GetLODs();
                    bool ok = lods.Length >= 2;
                    for (int i = 0; i < lods.Length && ok; i++)
                    {
                        if (lods[i].renderers == null || lods[i].renderers.Length == 0) ok = false;
                        if (i > 0 && lods[i].screenRelativeTransitionHeight >= lods[i - 1].screenRelativeTransitionHeight) ok = false;
                    }
                    if (!ok) rep.Problems.Add($"lod: {p} LODGroup requires >=2 strictly descending non-empty LODs");
                }
            }
            if (phaseOpen >= 2) CheckPlaceholdersRecursive(go, p, rep);
        }
    }

    static uint CountMeshTriangles(GameObject go)
    {
        uint tris = 0;
        foreach (var mf in go.GetComponentsInChildren<MeshFilter>(true))
            tris += TrianglesOf(mf.sharedMesh);
        foreach (var smr in go.GetComponentsInChildren<SkinnedMeshRenderer>(true))
            tris += TrianglesOf(smr.sharedMesh);
        return tris;
    }

    static uint TrianglesOf(Mesh m)
    {
        if (m == null) return 0;
        uint t = 0;
        for (int s = 0; s < m.subMeshCount; s++) t += m.GetIndexCount(s) / 3;
        return t;
    }

    static void CheckPlaceholdersRecursive(GameObject go, string assetPath, Report rep)
    {
        // Safe tag check: never invoke CompareTag for an optional tag (throws UnityException when undefined).
        string currentTag = go.tag;
        if (string.Equals(currentTag, "Placeholder", StringComparison.OrdinalIgnoreCase))
            rep.Problems.Add($"placeholder: {assetPath} -> '{go.name}' has Placeholder tag (banned at phase>=2)");
        foreach (var prefix in PlaceholderPrefixes)
            if (go.name.StartsWith(prefix, StringComparison.OrdinalIgnoreCase))
                rep.Problems.Add($"placeholder: {assetPath} -> '{go.name}' uses placeholder prefix '{prefix}' (banned at phase>=2)");
        var mf = go.GetComponent<MeshFilter>();
        if (mf != null && mf.sharedMesh != null && AssetDatabase.GetAssetPath(mf.sharedMesh) == "Library/unity default resources")
            rep.Problems.Add($"placeholder: {assetPath} -> '{go.name}' uses built-in Unity primitive mesh '{mf.sharedMesh.name}'");
        foreach (Transform child in go.transform)
            CheckPlaceholdersRecursive(child.gameObject, assetPath, rep);
    }

    static string Arg(string flag, string fallback)
    {
        var args = Environment.GetCommandLineArgs();
        for (int i = 0; i < args.Length - 1; i++) if (args[i] == flag) return args[i + 1];
        return fallback;
    }

    static int IntArg(string flag, int fallback) => int.TryParse(Arg(flag, ""), NumberStyles.Integer, CultureInfo.InvariantCulture, out int v) ? v : fallback;

    static int ReadBiblePhase()
    {
        string text = ReadBibleText();
        if (string.IsNullOrEmpty(text)) return 1;
        var m = System.Text.RegularExpressions.Regex.Match(text, "\"open\"\\s*:\\s*(\\d+)");
        return m.Success && int.TryParse(m.Groups[1].Value, out int v) ? v : 1;
    }

    static string ReadBiblePipeline()
    {
        string text = ReadBibleText();
        if (string.IsNullOrEmpty(text)) return null;
        var m = System.Text.RegularExpressions.Regex.Match(text, "\"renderPipeline\"\\s*:\\s*\"([^\"]+)\"");
        return m.Success ? m.Groups[1].Value : null;
    }

    static string ReadGameDimension()
    {
        string text = ReadStudioText("studio/game.json");
        if (string.IsNullOrEmpty(text)) return "3d";
        var m = System.Text.RegularExpressions.Regex.Match(text, "\"dimension\"\\s*:\\s*\"(2d|2\\.5d|3d)\"");
        return m.Success ? m.Groups[1].Value : "3d";
    }

    static string ReadBibleText() => ReadStudioText("studio/bible/bible.json");

    static string ReadStudioText(string file)
    {
        foreach (var up in new[] { "", "../", "../../" })
        {
            string p = Path.GetFullPath(Path.Combine(Directory.GetCurrentDirectory(), up + file));
            if (File.Exists(p)) return File.ReadAllText(p);
        }
        return null;
    }

    static void WriteReportJson(string outPath, Report rep)
    {
        Directory.CreateDirectory(Path.GetDirectoryName(Path.GetFullPath(outPath)));
        var sb = new StringBuilder();
        sb.Append("{\"ok\":").Append(rep.Problems.Count == 0 ? "true" : "false")
          .Append(",\"colorSpace\":").Append(Esc(rep.ColorSpace))
          .Append(",\"manifestPipeline\":").Append(Esc(rep.ManifestPipeline))
          .Append(",\"assignedPipeline\":").Append(Esc(rep.AssignedPipeline))
          .Append(",\"problems\":").Append(JsonArr(rep.Problems))
          .Append(",\"warnings\":").Append(JsonArr(rep.Warnings))
          .Append(",\"notes\":").Append(JsonArr(rep.Notes))
          .Append("}\n");
        File.WriteAllText(outPath, sb.ToString());
    }

    static string Esc(string s) => "\"" + (s ?? "").Replace("\\", "\\\\").Replace("\"", "\\\"").Replace("\n", "\\n") + "\"";
    static string JsonArr(List<string> xs)
    {
        var sb = new StringBuilder("[");
        for (int i = 0; i < xs.Count; i++) { if (i > 0) sb.Append(','); sb.Append(Esc(xs[i])); }
        return sb.Append(']').ToString();
    }
}

/// <summary>Every loaded object of a type. Unity 6000.6 replaced the call that 6000.3 has.</summary>
public static class StudioCraftFind
{
#if UNITY_6000_6_OR_NEWER
    public static T[] All<T>() where T : UnityEngine.Object => UnityEngine.Object.FindObjectsByType<T>();
#else
    public static T[] All<T>() where T : UnityEngine.Object => UnityEngine.Object.FindObjectsByType<T>(FindObjectsSortMode.None);
#endif
}
