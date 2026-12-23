// The live sliders (docs/TUNING.md) from end to end: the bridge's tune command moves the running game's own numbers, holds a
// value to its range, and what the file keeps is what a new game starts with.
using System.Collections;
using System.Collections.Generic;
using System.Globalization;
using System.IO;
using System.Linq;
using NUnit.Framework;
using UnityEngine;
using UnityEngine.TestTools;

namespace Studio.Game.Tests
{
    public class TuningTests
    {
        string box;
        GameDriver game;

        [UnitySetUp]
        public IEnumerator Begin()
        {
            box = Path.Combine(Path.GetTempPath(), "studio-tune-" + System.Guid.NewGuid().ToString("N"));
            if (GameDriver.Instance != null) Object.Destroy(GameDriver.Instance.gameObject);
            yield return null;
            game = new GameObject("Game").AddComponent<GameDriver>();
            StudioBridge.StartBridge(box, "blue", null);
            yield return null;
        }

        [UnityTearDown]
        public IEnumerator End()
        {
            if (StudioBridge.Current != null) Object.Destroy(StudioBridge.Current.gameObject);
            if (game != null) Object.Destroy(game.gameObject);
            yield return null;
            try { Directory.Delete(box, true); } catch (IOException) { /* a temp folder; the OS clears it */ }
        }

        IEnumerator Ask(string json, List<object> knobs, List<object> refused)
        {
            var id = System.Guid.NewGuid().ToString("N");
            var request = Path.Combine(box, "in", id);
            File.WriteAllText(request + ".tmp", json);
            File.Move(request + ".tmp", request + ".json");
            var answer = Path.Combine(box, "out", id + ".json");
            float until = Time.realtimeSinceStartup + 20f;
            while (!File.Exists(answer) && Time.realtimeSinceStartup < until) yield return null;
            var o = (Dictionary<string, object>)StudioJson.Parse(File.ReadAllText(answer));
            Assert.AreEqual(true, o["ok"], File.ReadAllText(answer));
            knobs.AddRange((List<object>)o["knobs"]);
            refused.AddRange((List<object>)o["refused"]);
        }

        static Dictionary<string, object> Knob(List<object> knobs, string id) =>
            (Dictionary<string, object>)knobs.Find(k => (string)((Dictionary<string, object>)k)["id"] == id);

        [UnityTest]
        public IEnumerator TheSlidersMoveTheRunningGame()
        {
            var knobs = new List<object>();
            var refused = new List<object>();
            // The first number of this game's rules, a little off its step.
            var first = ((IStudioTunables)game).Knobs().First(k => k.Id.StartsWith("sim."));
            double asked = first.Min + first.Step, usual = first.Default;
            yield return Ask("{\"cmd\":\"tune\",\"set\":{\"" + first.Id + "\":" + (asked + first.Step * 0.3).ToString(CultureInfo.InvariantCulture) + ",\"camera.fov\":35,\"light.intensity\":1.5,\"camera.height\":999,\"no.such\":1}}", knobs, refused);
            Assert.AreEqual(asked, first.Get(), "the running game's own number, on its step");
            Assert.AreEqual(35f, Camera.main.fieldOfView, 1e-3f);
            Assert.AreEqual(asked, (double)Knob(knobs, first.Id)["value"], 1e-6);
            Assert.AreEqual(usual, (double)Knob(knobs, first.Id)["default"], 1e-6);
            Assert.AreEqual(2, refused.Count, string.Join("; ", refused));
            StringAssert.Contains("camera.height goes from 0 to 60", string.Join("; ", refused));
        }

        [Test]
        public void EveryKnobStartsWhereItsDefaultSays()
        {
            foreach (var k in ((IStudioTunables)game).Knobs())
            {
                Assert.AreEqual(k.Default, k.Get(), 0.01, k.Id);
                Assert.IsTrue(k.Min <= k.Default && k.Default <= k.Max, k.Id);
            }
        }
    }
}
