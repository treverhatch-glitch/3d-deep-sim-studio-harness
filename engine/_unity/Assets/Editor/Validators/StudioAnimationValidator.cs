#if UNITY_EDITOR
using System.Collections.Generic;
using UnityEditor;
using UnityEngine;

/// <summary>
/// Animator controllers and rigs as the editor imported them: no state or blend tree without a clip, no transition on a
/// parameter that is not there, no sprite clip whose frames have different pivots, and every human model's avatar valid.
/// The text twin, unity-anim.mjs, runs before an editor starts and also finds states nothing can reach. This one sees what
/// text does not: clips and avatars inside model files, and prefab variants.
/// Animation types are found by name: a project without the animation module has to compile too.
/// </summary>
public sealed class StudioAnimationValidator : IStudioValidator
{
    public string Id => "animation";

    public ValidatorResult Run(ValidatorContext ctx)
    {
        var problems = new List<string>();
        foreach (var path in Paths("t:AnimatorController")) CheckController(path, problems);
        foreach (var path in Paths("t:AnimationClip"))
            if (path.EndsWith(".anim")) CheckSprites(path, problems);
        foreach (var path in Paths("t:Model")) CheckModel(path, problems);
        foreach (var path in ctx.PrefabPaths)
        {
            var prefab = AssetDatabase.LoadAssetAtPath<GameObject>(path);
            if (prefab != null) CheckAnimators(path, prefab, problems);
        }
        return ValidatorResult.Of(Id, problems);
    }

    static string[] Paths(string filter)
    {
        var found = new SortedSet<string>(System.StringComparer.Ordinal);
        foreach (var guid in AssetDatabase.FindAssets(filter, new[] { "Assets" })) found.Add(AssetDatabase.GUIDToAssetPath(guid));
        var paths = new string[found.Count];
        found.CopyTo(paths);
        return paths;
    }

    static void CheckController(string path, List<string> problems)
    {
        var parts = AssetDatabase.LoadAllAssetsAtPath(path);
        var parameters = new HashSet<string>();
        var controller = AssetDatabase.LoadMainAssetAtPath(path);
        var list = controller != null ? new SerializedObject(controller).FindProperty("m_AnimatorParameters") : null;
        for (int i = 0; list != null && i < list.arraySize; i++)
            parameters.Add(list.GetArrayElementAtIndex(i).FindPropertyRelative("m_Name").stringValue);
        foreach (var part in parts)
        {
            if (part == null) { problems.Add(path + ": a part of it does not load"); continue; }
            var so = new SerializedObject(part);
            var type = part.GetType().Name;
            if (type == "AnimatorState") CheckState(path, part.name, so, problems);
            if (type == "BlendTree")
            {
                var children = so.FindProperty("m_Childs");
                for (int i = 0; children != null && i < children.arraySize; i++)
                    if (children.GetArrayElementAtIndex(i).FindPropertyRelative("m_Motion").objectReferenceValue == null)
                        problems.Add(path + ": blend tree " + part.name + " has no clip in place " + i);
            }
            var conditions = so.FindProperty("m_Conditions");
            for (int i = 0; conditions != null && i < conditions.arraySize; i++)
            {
                var name = conditions.GetArrayElementAtIndex(i).FindPropertyRelative("m_ConditionEvent").stringValue;
                if (!parameters.Contains(name))
                    problems.Add(path + ": a transition waits for the parameter \"" + name + "\", which the controller does not have");
            }
        }
    }

    // The text twin says which layer a state is on. Here an empty one is let through by the same names.
    static void CheckState(string path, string name, SerializedObject state, List<string> problems)
    {
        var motion = state.FindProperty("m_Motion");
        if (motion == null || motion.objectReferenceValue != null) return;
        var scripts = state.FindProperty("m_StateMachineBehaviours");
        bool lost = PointsSomewhere(motion);
        bool idle = name == "Empty" || name == "None" || (scripts != null && scripts.arraySize > 0);
        if (lost || !idle) problems.Add(path + ": state " + name + (lost ? " has a clip that is gone" : " has no clip"));
    }

    static void CheckSprites(string path, List<string> problems)
    {
        var clip = AssetDatabase.LoadMainAssetAtPath(path);
        var curves = clip != null ? new SerializedObject(clip).FindProperty("m_PPtrCurves") : null;
        for (int i = 0; curves != null && i < curves.arraySize; i++)
        {
            var one = curves.GetArrayElementAtIndex(i);
            if (one.FindPropertyRelative("attribute").stringValue != "m_Sprite") continue;
            var frames = one.FindPropertyRelative("curve");
            Sprite first = null;
            for (int k = 0; k < frames.arraySize; k++)
            {
                var sprite = frames.GetArrayElementAtIndex(k).FindPropertyRelative("value").objectReferenceValue as Sprite;
                if (sprite == null) { problems.Add(path + ": no sprite at frame " + k); continue; }
                if (first == null) first = sprite;
                if (Vector2.Distance(Share(first), Share(sprite)) > 0.001f)
                    problems.Add(path + ": the pivot of frame " + k + " (" + sprite.name + ") is not that of " + first.name);
            }
        }
    }

    static Vector2 Share(Sprite s) { return new Vector2(s.pivot.x / s.rect.width, s.pivot.y / s.rect.height); }

    static void CheckModel(string path, List<string> problems)
    {
        var importer = AssetImporter.GetAtPath(path) as ModelImporter;
        if (importer == null || importer.animationType != ModelImporterAnimationType.Human) return;
        foreach (var part in AssetDatabase.LoadAllAssetsAtPath(path))
            if (part != null && part.GetType().Name == "Avatar" && Says(part, "isValid") && Says(part, "isHuman")) return;
        // A model with the avatar of another has none of its own.
        if (importer.sourceAvatar == null) problems.Add(path + ": it is a human model and its avatar does not map every bone");
    }

    static bool Says(Object avatar, string property)
    {
        var p = avatar.GetType().GetProperty(property);
        return p != null && (bool)p.GetValue(avatar, null);
    }

    /// <summary>The field names an object, found or not. Unity 6.4 replaced the instance id with an entity id; 6.6 refuses the old name.</summary>
    static bool PointsSomewhere(SerializedProperty p)
    {
#if UNITY_6000_4_OR_NEWER
        return p.objectReferenceEntityIdValue != EntityId.None;
#else
        return p.objectReferenceInstanceIDValue != 0;
#endif
    }

    static void CheckAnimators(string path, GameObject prefab, List<string> problems)
    {
        foreach (var part in prefab.GetComponentsInChildren<Component>(true))
        {
            if (part == null || part.GetType().Name != "Animator") continue;
            var so = new SerializedObject(part);
            foreach (var field in new[] { "m_Avatar", "m_Controller" })
            {
                var p = so.FindProperty(field);
                if (p != null && p.objectReferenceValue == null && PointsSomewhere(p))
                    problems.Add(path + ": " + part.name + " has an Animator whose " + field + " is gone");
            }
        }
    }
}
#endif
