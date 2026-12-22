#if UNITY_EDITOR
using System.Collections.Generic;
using UnityEditor;

/// <summary>The build has a first scene and it exists: scene 0 is what a build opens.</summary>
public sealed class BuildSceneValidator : IStudioValidator
{
    public string Id => "build-scene-zero";

    public ValidatorResult Run(ValidatorContext ctx)
    {
        var problems = new List<string>();
        // Scenes that are switched off get no build index, so the first enabled one is scene 0.
        var first = System.Array.Find(EditorBuildSettings.scenes, s => s.enabled);
        if (first == null) problems.Add("ProjectSettings/EditorBuildSettings.asset: no enabled scene, so a build has nothing to open");
        else if (AssetDatabase.LoadAssetAtPath<SceneAsset>(first.path) == null)
            problems.Add("ProjectSettings/EditorBuildSettings.asset: scene 0 (" + first.path + ") does not exist");
        return ValidatorResult.Of(Id, problems);
    }
}
#endif
