#if UNITY_EDITOR
using System.Collections.Generic;
using UnityEditor;
using UnityEditor.SceneManagement;
using UnityEngine;
using UnityEngine.SceneManagement;

/// <summary>
/// No object in a prefab or in any scene under Assets has a component whose script is gone. A scene that is not open is looked at
/// as a preview scene: what is open in the editor stays as it is.
/// </summary>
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
        foreach (var guid in AssetDatabase.FindAssets("t:Scene", new[] { "Assets" })) CheckClosed(AssetDatabase.GUIDToAssetPath(guid), problems);
        return ValidatorResult.Of(Id, problems);
    }

    static void CheckClosed(string path, List<string> problems)
    {
        if (SceneManager.GetSceneByPath(path).isLoaded) return;
        var scene = EditorSceneManager.OpenPreviewScene(path);
        try
        {
            if (!scene.IsValid()) { problems.Add(path + ": the scene does not open"); return; }
            foreach (var root in scene.GetRootGameObjects()) Check(path, root, problems);
        }
        finally { if (scene.IsValid()) EditorSceneManager.ClosePreviewScene(scene); }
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
