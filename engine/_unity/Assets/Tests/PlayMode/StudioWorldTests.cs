// The world's bridge parts (docs/WORLD.md): the walk map writer on its own, the exporter on a NavMesh built at runtime
// from one box (NavMeshBuilder.BuildNavMeshData: no baked asset needed in batch mode), and the presets applied to
// RenderSettings, a directional light and the main camera.
using System.Collections;
using System.Collections.Generic;
using System.IO;
using NUnit.Framework;
using UnityEngine;
using UnityEngine.AI;
using UnityEngine.TestTools;

namespace Studio.Game.Tests
{
    public class StudioWorldTests
    {
        readonly List<GameObject> made = new List<GameObject>();
        NavMeshDataInstance navInstance;
        string file;

        [UnityTearDown]
        public IEnumerator Clean()
        {
            foreach (var g in made) if (g != null) Object.Destroy(g);
            made.Clear();
            if (navInstance.valid) navInstance.Remove();
            RenderSettings.fog = false;
            if (file != null && File.Exists(file)) File.Delete(file);
            yield return null;
        }

        static Dictionary<string, object> ParseObject(string text) => StudioJson.Parse(text) as Dictionary<string, object>;

        [Test]
        public void NavJsonWriterAlone()
        {
            var spawns = new List<StudioNavExport.Point> { new StudioNavExport.Point { Name = "gate", Pos = new Vector3(0.2f, 0f, 0.2f) } };
            var goals = new List<StudioNavExport.Point> { new StudioNavExport.Point { Name = "desk", Pos = new Vector3(0.8f, 0f, 0.2f), Must = false } };
            var json = StudioNavExport.ToJson("yard", 0.4f, 1.8f, new[] { Vector3.zero, Vector3.right, Vector3.forward }, new[] { 0, 1, 2 }, spawns, goals);
            var nav = ParseObject(json);
            Assert.AreEqual("yard", nav["level"]);
            Assert.AreEqual("m", nav["units"]);
            var agent = (Dictionary<string, object>)nav["agent"];
            Assert.AreEqual(0.4, (double)agent["radius"], 1e-6);
            var mesh = (Dictionary<string, object>)nav["mesh"];
            Assert.AreEqual(3, ((List<object>)mesh["vertices"]).Count);
            Assert.AreEqual(1, ((List<object>)mesh["triangles"]).Count);
            var points = (Dictionary<string, object>)nav["points"];
            var goal = (Dictionary<string, object>)((List<object>)points["goals"])[0];
            Assert.AreEqual("desk", goal["name"]);
            Assert.AreEqual(false, goal["must"]);
        }

        [UnityTest]
        public IEnumerator NavExportWritesARuntimeNavMesh()
        {
            var src = new NavMeshBuildSource { shape = NavMeshBuildSourceShape.Box, size = new Vector3(10f, 0.2f, 10f), transform = Matrix4x4.identity, area = 0 };
            var settings = NavMesh.GetSettingsByIndex(0);
            var data = UnityEngine.AI.NavMeshBuilder.BuildNavMeshData(settings, new List<NavMeshBuildSource> { src },
                new Bounds(Vector3.zero, new Vector3(20f, 10f, 20f)), Vector3.zero, Quaternion.identity);
            Assert.IsNotNull(data, "NavMeshBuilder.BuildNavMeshData built nothing from one box");
            navInstance = NavMesh.AddNavMeshData(data);
            yield return null;
            var spawn = new GameObject("gate"); spawn.AddComponent<StudioSpawn>(); spawn.transform.position = new Vector3(-3f, 0.1f, 0f); made.Add(spawn);
            var goal = new GameObject("desk"); goal.AddComponent<StudioGoal>(); goal.transform.position = new Vector3(3f, 0.1f, 0f); made.Add(goal);
            file = Path.Combine(Path.GetTempPath(), "studio-nav-" + System.Guid.NewGuid().ToString("N") + ".json");
            Assert.IsNull(StudioNavExport.Write(file, "box"));
            var nav = ParseObject(File.ReadAllText(file));
            var mesh = (Dictionary<string, object>)nav["mesh"];
            Assert.Greater(((List<object>)mesh["triangles"]).Count, 0);
            var points = (Dictionary<string, object>)nav["points"];
            Assert.AreEqual("gate", ((Dictionary<string, object>)((List<object>)points["spawns"])[0])["name"]);
            Assert.AreEqual(true, ((Dictionary<string, object>)((List<object>)points["goals"])[0])["must"]);
        }

        [UnityTest]
        public IEnumerator PresetsApplyLightFogAndCamera()
        {
            var sun = new GameObject("sun").AddComponent<Light>(); sun.type = LightType.Directional; made.Add(sun.gameObject);
            var cam = new GameObject("cam").AddComponent<Camera>(); cam.tag = "MainCamera"; made.Add(cam.gameObject);
            yield return null;
            var applied = new List<string>(); var skipped = new List<string>();
            var mood = ParseObject("{\"sun\":{\"color\":\"#ff8000\",\"intensity\":0.7,\"pitch\":10,\"yaw\":250},\"fog\":{\"color\":\"#808080\",\"density\":0.02},\"post\":{\"bloom\":1}}");
            StudioPresets.ApplyMood(mood, applied, skipped);
            var top = ParseObject("{\"kind\":\"top\",\"fov\":40,\"distance\":{\"min\":10,\"max\":100,\"start\":50},\"height\":60}");
            StudioPresets.ApplyCamera(top, applied, skipped);
            CollectionAssert.IsSubsetOf(new[] { "sun", "fog", "fov", "top" }, applied);
            Assert.IsTrue(skipped.Exists(s => s.StartsWith("post")), string.Join(",", skipped));
            Assert.AreEqual(0.7f, sun.intensity, 1e-4);
            Assert.IsTrue(RenderSettings.fog);
            Assert.AreEqual(0.02f, RenderSettings.fogDensity, 1e-4);
            Assert.AreEqual(40f, cam.fieldOfView, 1e-4);
            Assert.AreEqual(60f, cam.transform.position.y, 1e-4);
        }
    }
}
