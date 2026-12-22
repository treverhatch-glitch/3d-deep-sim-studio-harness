#if UNITY_EDITOR
using System.Collections.Generic;
using UnityEditor;
using UnityEngine;
using UnityEngine.SceneManagement;

/// <summary>No object in a prefab or an open scene has a component whose script is gone.</summary>
public sealed class MissingScriptsValidator : IStudioValidator
{
    public string Id => "missing-scripts";

    public ValidatorResult Run(ValidatorContext ctx)
    {
        var problems = new List<string>();
        foreach (var path in ctx.PrefabPaths)
        {
            var prefab = AssetDatabase.LoadAssetAtPath<GameObject>(path);
            if (prefab == null) problems.Add(path + ": the prefab does not load");
            else Check(path, prefab, problems);
        }
        for (int i = 0; i < SceneManager.sceneCount; i++)
        {
            var scene = SceneManager.GetSceneAt(i);
            if (!scene.isLoaded) continue;
            var where = string.IsNullOrEmpty(scene.path) ? "(unsaved scene)" : scene.path;
            foreach (var root in scene.GetRootGameObjects()) Check(where, root, problems);
        }
        return ValidatorResult.Of(Id, problems);
    }

    static void Check(string where, GameObject root, List<string> problems)
    {
        foreach (var t in root.GetComponentsInChildren<Transform>(true))
        {
            int missing = GameObjectUtility.GetMonoBehavioursWithMissingScriptCount(t.gameObject);
            if (missing > 0) problems.Add(where + ": " + t.name + " has " + missing + " missing script(s)");
        }
    }
}
#endif
