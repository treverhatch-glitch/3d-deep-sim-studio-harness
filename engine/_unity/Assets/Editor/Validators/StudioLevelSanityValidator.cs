#if UNITY_EDITOR
using System.Collections.Generic;
using System.Linq;
using UnityEditor;
using UnityEditor.SceneManagement;
using UnityEngine;
using UnityEngine.AI;
using UnityEngine.SceneManagement;

/// <summary>
/// Every enabled scene of the build, opened beside what is open and closed again: no missing script, no renderer without a
/// material or with the error shader, and from every StudioSpawn a way on the scene's NavMesh to every must StudioGoal, with
/// room and ground at the spawn. The text twin, unity-level.mjs, runs before an editor starts and walks 2D tilemaps.
/// The markers are found by type name, since this assembly does not reference the game's.
/// </summary>
public sealed class StudioLevelSanityValidator : IStudioValidator
{
    const float Radius = 0.3f;
    const float Lift = 0.1f;
    const float Fall = 100f;

    public string Id => "level-sanity";

    public ValidatorResult Run(ValidatorContext ctx)
    {
        var problems = new List<string>();
        foreach (var entry in EditorBuildSettings.scenes)
        {
            if (!entry.enabled || AssetDatabase.LoadAssetAtPath<SceneAsset>(entry.path) == null) continue;
            var scene = SceneManager.GetSceneByPath(entry.path);
            bool mine = !scene.isLoaded;
            if (mine) scene = EditorSceneManager.OpenScene(entry.path, OpenSceneMode.Additive);
            try { Check(entry.path, scene, problems); }
            finally { if (mine) EditorSceneManager.CloseScene(scene, true); }
        }
        return ValidatorResult.Of(Id, problems);
    }

    static void Check(string path, Scene scene, List<string> problems)
    {
        var all = scene.GetRootGameObjects().SelectMany(r => r.GetComponentsInChildren<Transform>(true)).ToArray();
        foreach (var t in all)
        {
            if (GameObjectUtility.GetMonoBehavioursWithMissingScriptCount(t.gameObject) > 0)
                problems.Add(path + ": " + PathOf(t) + " has a missing script");
            var renderer = t.GetComponent<Renderer>();
            if (renderer == null || !renderer.enabled) continue;
            var material = renderer.sharedMaterial;
            if (material == null) problems.Add(path + ": " + PathOf(t) + " is drawn with no material");
            else if (material.shader == null || material.shader.name == "Hidden/InternalErrorShader" || !material.shader.isSupported)
                problems.Add(path + ": " + PathOf(t) + " is drawn with " + material.name + ", whose shader does not work");
        }
        var spawns = Marked(all, "Studio.Game.StudioSpawn").Select(c => c.transform).ToArray();
        var goals = Marked(all, "Studio.Game.StudioGoal").Where(Must).Select(c => c.transform).ToArray();
        Physics.SyncTransforms();
        foreach (var spawn in spawns) CheckSpawn(path, scene, spawn, goals, problems);
    }

    static IEnumerable<Component> Marked(Transform[] all, string type)
    {
        return all.SelectMany(t => t.GetComponents<MonoBehaviour>()).Where(c => c != null && c.isActiveAndEnabled && c.GetType().FullName == type);
    }

    static bool Must(Component goal)
    {
        var must = new SerializedObject(goal).FindProperty("must");
        return must == null || must.boolValue;
    }

    static void CheckSpawn(string path, Scene scene, Transform spawn, Transform[] goals, List<string> problems)
    {
        var at = path + ": spawn " + PathOf(spawn);
        // Other scenes may be open: only this one's colliders count, and never the spawn's own.
        System.Func<Collider, bool> counts = c => c.gameObject.scene == scene && !c.transform.IsChildOf(spawn);
        var hit = Physics.OverlapSphere(spawn.position + Vector3.up * (Radius + Lift), Radius, ~0, QueryTriggerInteraction.Ignore).FirstOrDefault(counts);
        if (hit != null) problems.Add(at + " starts inside the collider of " + PathOf(hit.transform));
        bool solid = scene.GetRootGameObjects().Any(r => r.GetComponentInChildren<Collider>() != null);
        if (solid && !Physics.RaycastAll(spawn.position + Vector3.up * Lift, Vector3.down, Fall, ~0, QueryTriggerInteraction.Ignore).Any(h => counts(h.collider)))
            problems.Add(at + " has no ground under it");
        if (goals.Length == 0 || NavMesh.CalculateTriangulation().indices.Length == 0) return;
        NavMeshHit from;
        if (!NavMesh.SamplePosition(spawn.position, out from, 1f, NavMesh.AllAreas))
        {
            problems.Add(at + " is not on the NavMesh");
            return;
        }
        foreach (var goal in goals)
        {
            NavMeshHit to;
            var way = new NavMeshPath();
            bool open = NavMesh.SamplePosition(goal.position, out to, 1f, NavMesh.AllAreas)
                && NavMesh.CalculatePath(from.position, to.position, NavMesh.AllAreas, way) && way.status == NavMeshPathStatus.PathComplete;
            if (!open) problems.Add(at + " has no way to the goal " + PathOf(goal));
        }
    }

    static string PathOf(Transform t)
    {
        return t.parent == null ? t.name : PathOf(t.parent) + "/" + t.name;
    }
}
#endif
