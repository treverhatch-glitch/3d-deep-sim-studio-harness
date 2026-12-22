#if UNITY_EDITOR
using System.Collections.Generic;
using UnityEditor;
using UnityEngine;
using UnityEngine.SceneManagement;

/// <summary>
/// Particle systems of the prefabs and open scenes under the ceilings of the game's quality preset. The text twin,
/// unity-lookdev.mjs, also estimates overdraw and holds the volume profiles to the locked looks, before an editor starts.
/// This one sees what text does not: values that come from a prefab variant or a nested prefab.
/// Components are found by type name: a project without the particle module has to compile too.
/// </summary>
public sealed class StudioLookDevValidator : IStudioValidator
{
    // The columns: particles of one emitter, emitters of a prefab or scene, particles of a prefab or scene. The same figures
    // as harness/config-schemas/quality.mjs PRESET_LOOK (qa/verify-v4-08-lookdev.mjs compares them).
    static readonly Dictionary<string, int[]> Ceilings = new Dictionary<string, int[]>
    {
        { "best-graphics", new[] { 5000, 40, 20000 } },
        { "high", new[] { 2500, 32, 10000 } },
        { "standard", new[] { 1000, 24, 5000 } },
        { "mobile-light", new[] { 200, 10, 800 } },
        { "pixel-crisp", new[] { 500, 20, 2500 } },
    };
    static readonly string[] Fields = { "maxParticles", "maxEmitters", "maxTotalParticles" };

    public string Id => "look-dev";

    public ValidatorResult Run(ValidatorContext ctx)
    {
        var problems = new List<string>();
        var game = StudioGameSettings.Text(ctx.ProjectPath);
        bool pixels = StudioGameSettings.Word(game, "dimension", "3d") == "2d" && StudioGameSettings.Word(game, "filter", "point") != "bilinear";
        var preset = StudioGameSettings.Word(game, "qualityPreset", pixels ? "pixel-crisp" : "standard");
        int[] row;
        if (!Ceilings.TryGetValue(preset, out row))
        {
            problems.Add("studio/game.json: assets.qualityPreset " + preset + " is not a preset");
            return ValidatorResult.Of(Id, problems);
        }
        var max = new int[row.Length];
        for (int i = 0; i < row.Length; i++) max[i] = Own(game, Fields[i], row[i]);
        foreach (var path in ctx.PrefabPaths)
        {
            var prefab = AssetDatabase.LoadAssetAtPath<GameObject>(path);
            if (prefab != null) Check(path, new[] { prefab }, max, preset, problems);
        }
        for (int i = 0; i < SceneManager.sceneCount; i++)
        {
            var scene = SceneManager.GetSceneAt(i);
            if (scene.isLoaded && !string.IsNullOrEmpty(scene.path)) Check(scene.path, scene.GetRootGameObjects(), max, preset, problems);
        }
        return ValidatorResult.Of(Id, problems);
    }

    // studio/game.json lookdev.vfx: the four names are used nowhere else in the file.
    static int Own(string game, string field, int otherwise)
    {
        var m = System.Text.RegularExpressions.Regex.Match(game, "\"" + field + "\"\\s*:\\s*(\\d+)");
        int v;
        return m.Success && int.TryParse(m.Groups[1].Value, out v) ? v : otherwise;
    }

    static void Check(string where, GameObject[] roots, int[] max, string preset, List<string> problems)
    {
        int emitters = 0;
        long total = 0;
        foreach (var root in roots)
            foreach (var c in root.GetComponentsInChildren<Component>(true))
            {
                if (c == null || c.GetType().Name != "ParticleSystem") continue;
                emitters++;
                var held = new SerializedObject(c).FindProperty("InitialModule.maxNumParticles");
                if (held == null) { problems.Add(where + ": the particle system " + c.name + " has no readable particle ceiling"); continue; }
                total += held.intValue;
                if (held.intValue > max[0])
                    problems.Add(where + ": the particle system " + c.name + " may hold " + held.intValue + " particles, over the " + max[0] + " of " + preset);
            }
        if (emitters > max[1]) problems.Add(where + ": " + emitters + " particle systems, over the " + max[1] + " of " + preset);
        if (total > max[2]) problems.Add(where + ": its particle systems may hold " + total + " particles, over the " + max[2] + " of " + preset);
    }
}
#endif
