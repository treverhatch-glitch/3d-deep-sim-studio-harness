// The walk map for the harness's walkable gate (docs/WORLD.md "The nav file"): the baked NavMesh as triangles
// (NavMesh.CalculateTriangulation), the first agent type's radius and height, and the spawns and goals the level marks
// with StudioSpawn and StudioGoal. Written as JSON (.tmp, then renamed). ToJson needs no scene, so a test can run it alone.
using System;
using System.Collections.Generic;
using System.IO;
using UnityEngine;
using UnityEngine.AI;

namespace Studio.Game
{
    public static class StudioNavExport
    {
        public struct Point
        {
            public string Name;
            public Vector3 Pos;
            public bool Must;
        }

        /// <summary>The first agent type's radius and height (0.5 and 2 when the project has none).</summary>
        public static void AgentSize(out float radius, out float height)
        {
            radius = 0.5f;
            height = 2f;
            if (NavMesh.GetSettingsCount() == 0) return;
            var s = NavMesh.GetSettingsByIndex(0);
            radius = s.agentRadius;
            height = s.agentHeight;
        }

        /// <summary>The scene's spawns and goals, by their game objects' names.</summary>
        public static void Markers(List<Point> spawns, List<Point> goals)
        {
            foreach (var s in UnityEngine.Object.FindObjectsByType<StudioSpawn>(FindObjectsSortMode.None))
                spawns.Add(new Point { Name = s.gameObject.name, Pos = s.transform.position, Must = true });
            foreach (var g in UnityEngine.Object.FindObjectsByType<StudioGoal>(FindObjectsSortMode.None))
                goals.Add(new Point { Name = g.gameObject.name, Pos = g.transform.position, Must = g.must });
            spawns.Sort((a, b) => string.CompareOrdinal(a.Name, b.Name));
            goals.Sort((a, b) => string.CompareOrdinal(a.Name, b.Name));
        }

        /// <summary>Writes the scene's walk map to file. Null when written, else why not.</summary>
        public static string Write(string file, string level)
        {
            var t = NavMesh.CalculateTriangulation();
            if (t.indices == null || t.indices.Length < 3) return "this scene has no NavMesh (bake one, or build one at runtime)";
            AgentSize(out var radius, out var height);
            var spawns = new List<Point>();
            var goals = new List<Point>();
            Markers(spawns, goals);
            if (spawns.Count == 0) return "this scene has no StudioSpawn marker";
            var dir = Path.GetDirectoryName(file);
            if (!string.IsNullOrEmpty(dir)) Directory.CreateDirectory(dir);
            File.WriteAllText(file + ".tmp", ToJson(level, radius, height, t.vertices, t.indices, spawns, goals));
            if (File.Exists(file)) File.Delete(file);
            File.Move(file + ".tmp", file);
            return null;
        }

        /// <summary>The nav file's JSON: { level, agent, units, mesh: { vertices, triangles }, points: { spawns, goals } }.</summary>
        public static string ToJson(string level, float radius, float height, Vector3[] vertices, int[] indices, List<Point> spawns, List<Point> goals)
        {
            if (indices.Length % 3 != 0) throw new ArgumentException("indices come in threes");
            var w = new StudioJsonWriter().BeginObject();
            if (level != null) w.Field("level", level);
            w.Name("agent").BeginObject().Field("radius", (double)radius).Field("height", (double)height).EndObject();
            w.Field("units", "m");
            w.Name("mesh").BeginObject().Name("vertices").BeginArray();
            foreach (var v in vertices) w.BeginArray().Value((double)v.x).Value((double)v.y).Value((double)v.z).EndArray();
            w.EndArray().Name("triangles").BeginArray();
            for (int i = 0; i < indices.Length; i += 3) w.BeginArray().Value((long)indices[i]).Value((long)indices[i + 1]).Value((long)indices[i + 2]).EndArray();
            w.EndArray().EndObject();
            w.Name("points").BeginObject();
            WritePoints(w, "spawns", spawns, false);
            WritePoints(w, "goals", goals, true);
            w.EndObject();
            return w.EndObject().ToString();
        }

        static void WritePoints(StudioJsonWriter w, string name, List<Point> list, bool withMust)
        {
            w.Name(name).BeginArray();
            foreach (var p in list)
            {
                w.BeginObject().Field("name", p.Name).Field("pos", new double[] { p.Pos.x, p.Pos.y, p.Pos.z });
                if (withMust) w.Field("must", p.Must);
                w.EndObject();
            }
            w.EndArray();
        }
    }
}
