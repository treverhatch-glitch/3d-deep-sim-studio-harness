#if UNITY_EDITOR
using System.Collections.Generic;
using System.IO;
using System.Text.RegularExpressions;
using UnityEditor;
using UnityEngine;
using UnityEngine.Rendering;

/// <summary>
/// A 2d or 2.5d project as the editor loaded it: the renderer of its dimension, sprites sorted by Y, the sorting layers,
/// and in 2d no sprite with mipmaps or lossy compression. The text twin is unity-2d.mjs, which runs before an editor starts.
/// </summary>
public sealed class Studio2DProjectValidator : IStudioValidator
{
    static readonly string[] Layers = { "Background", "Terrain", "Props", "Entities", "VFX", "UI" };

    public string Id => "dimension-project";

    public ValidatorResult Run(ValidatorContext ctx)
    {
        var problems = new List<string>();
        var game = StudioGameSettings.Text(ctx.ProjectPath);
        var dimension = StudioGameSettings.Word(game, "dimension", "3d");
        if (dimension == "3d") return ValidatorResult.Of(Id, problems);
        bool flat = dimension == "2d";
        CheckRenderer(dimension, flat, problems);
        foreach (var layer in Layers)
            if (!System.Array.Exists(SortingLayer.layers, l => l.name == layer))
                problems.Add("ProjectSettings/TagManager.asset: no sorting layer " + layer);
        if (flat) CheckFlat(problems);
        return ValidatorResult.Of(Id, problems);
    }

    static void CheckRenderer(string dimension, bool flat, List<string> problems)
    {
        var pipeline = GraphicsSettings.defaultRenderPipeline;
        var list = pipeline != null ? new SerializedObject(pipeline).FindProperty("m_RendererDataList") : null;
        var first = list != null && list.arraySize > 0 ? list.GetArrayElementAtIndex(0).objectReferenceValue : null;
        var type = first != null ? first.GetType().Name : "none";
        var want = flat ? "Renderer2DData" : "UniversalRendererData";
        if (type != want) problems.Add("the first renderer of the pipeline asset is " + type + ", and a " + dimension + " game needs " + want);
        if (!flat || type != want) return;
        var so = new SerializedObject(first);
        var mode = so.FindProperty("m_TransparencySortMode");
        var axis = so.FindProperty("m_TransparencySortAxis");
        if (mode == null || axis == null || mode.intValue != (int)TransparencySortMode.CustomAxis || axis.vector3Value != Vector3.up)
            problems.Add(AssetDatabase.GetAssetPath(first) + ": sprites are not sorted by Y (custom axis 0, 1, 0)");
    }

    static void CheckFlat(List<string> problems)
    {
        if (GraphicsSettings.transparencySortMode != TransparencySortMode.CustomAxis || GraphicsSettings.transparencySortAxis != Vector3.up)
            problems.Add("ProjectSettings/GraphicsSettings.asset: sprites are not sorted by Y (custom axis 0, 1, 0)");
        if ((int)EditorSettings.spritePackerMode < (int)SpritePackerMode.BuildTimeOnlyAtlas)
            problems.Add("ProjectSettings/EditorSettings.asset: sprite atlases are off");
        foreach (var guid in AssetDatabase.FindAssets("t:Texture2D", new[] { "Assets" }))
        {
            var path = AssetDatabase.GUIDToAssetPath(guid);
            var t = AssetImporter.GetAtPath(path) as TextureImporter;
            if (t == null || t.textureType != TextureImporterType.Sprite) continue;
            if (t.mipmapEnabled) problems.Add(path + ": a sprite with mipmaps");
            if (t.filterMode == FilterMode.Point && t.textureCompression != TextureImporterCompression.Uncompressed)
                problems.Add(path + ": a pixel sprite with lossy compression");
        }
    }
}

/// <summary>What the validators read of studio/game.json, which sits in the project or up to two folders above it.</summary>
static class StudioGameSettings
{
    public static string Text(string projectPath)
    {
        foreach (var up in new[] { "", "..", "../.." })
        {
            var file = Path.GetFullPath(Path.Combine(projectPath, up, "studio", "game.json"));
            if (File.Exists(file)) return File.ReadAllText(file);
        }
        return "";
    }

    public static string Word(string json, string key, string otherwise)
    {
        var m = Regex.Match(json, "\"" + key + "\"\\s*:\\s*\"([^\"]+)\"");
        return m.Success ? m.Groups[1].Value : otherwise;
    }
}
#endif
