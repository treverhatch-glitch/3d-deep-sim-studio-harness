// The bridge's perf command (Assets/Game/StudioBridge.Perf.cs) driven the way the harness drives it: start, some frames,
// read, stop. It passes in a batch run with no display: there rendered is false and the draw counts are null, and the
// frame and memory numbers are still there. It reads the numbers' shape and sanity, not their size (the machine decides that).
using System;
using System.Collections;
using System.Collections.Generic;
using System.IO;
using NUnit.Framework;
using UnityEngine;
using UnityEngine.TestTools;

namespace Studio.Game.Tests
{
    public class StudioBridgePerfTests
    {
        string box;
        int asked;
        Dictionary<string, object> answer;

        [UnityTearDown]
        public IEnumerator Stop()
        {
            if (StudioBridge.Current != null) UnityEngine.Object.Destroy(StudioBridge.Current.gameObject);
            yield return null;
            try { if (box != null) Directory.Delete(box, true); }
            catch (IOException) { /* a temp folder; the OS clears it */ }
        }

        IEnumerator Ask(string json)
        {
            asked += 1;
            var id = "perf-" + asked;
            var tmp = Path.Combine(box, "in", id + ".tmp");
            File.WriteAllText(tmp, json);
            File.Move(tmp, Path.Combine(box, "in", id + ".json"));
            var outFile = Path.Combine(box, "out", id + ".json");
            float until = Time.realtimeSinceStartup + 20f;
            while (!File.Exists(outFile) && Time.realtimeSinceStartup < until) yield return null;
            Assert.IsTrue(File.Exists(outFile), $"no answer to {json} in 20 s");
            answer = StudioJson.Parse(File.ReadAllText(outFile)) as Dictionary<string, object>;
            Assert.IsNotNull(answer, $"the answer to {json} is not a JSON object");
        }

        static bool Ok(Dictionary<string, object> a) => a.TryGetValue("ok", out var v) && v is bool b && b;
        static Dictionary<string, object> Obj(Dictionary<string, object> a, string k) => a.TryGetValue(k, out var v) ? v as Dictionary<string, object> : null;

        [UnityTest]
        public IEnumerator PerfStartsReadsSaneNumbersAndStops()
        {
            box = Path.Combine(Path.GetTempPath(), "studio-perf-" + Guid.NewGuid().ToString("N"));
            StudioBridge.StartBridge(box, "blue", null);
            yield return null;
            yield return Ask("{\"cmd\":\"ping\"}");
            Assert.IsTrue(((List<object>)answer["caps"]).Contains("perf"), "perf is in the caps");

            yield return Ask("{\"cmd\":\"perf\",\"op\":\"read\"}");
            Assert.IsFalse(Ok(answer), "a read before start is refused");

            yield return Ask("{\"cmd\":\"perf\",\"op\":\"start\",\"windowSec\":0.25}");
            Assert.IsTrue(Ok(answer), "perf start answers ok");
            Assert.IsTrue(answer["rendered"] is bool, "rendered is true or false");
            bool rendered = (bool)answer["rendered"];

            float until = Time.realtimeSinceStartup + 1.2f;
            while (Time.realtimeSinceStartup < until) yield return null;
            yield return Ask("{\"cmd\":\"perf\",\"op\":\"read\",\"since\":0}");
            Assert.IsTrue(Ok(answer), "perf read answers ok");
            var windows = (List<object>)answer["windows"];
            Assert.GreaterOrEqual(windows.Count, 2, "a window closes every 0.25 s");
            var w = (Dictionary<string, object>)windows[0];
            Assert.Greater(Convert.ToDouble(w["frames"]), 0, "the window counted frames");
            var ms = Obj(w, "frameMs");
            double p50 = Convert.ToDouble(ms["p50"]), p95 = Convert.ToDouble(ms["p95"]), max = Convert.ToDouble(ms["max"]);
            Assert.IsTrue(p50 > 0 && p50 <= p95 && p95 <= max, $"frame ms p50 {p50} <= p95 {p95} <= max {max}");
            Assert.Greater(Convert.ToDouble(Obj(w, "memory")["managedMb"]), 0, "managed memory is measured");
            Assert.IsNotNull(Obj(w, "hitches"), "hitches are counted");
            if (!rendered) Assert.IsNull(w["draw"], "no picture, no draw counts: null, never 0");

            yield return Ask("{\"cmd\":\"perf\",\"op\":\"stop\",\"since\":" + windows.Count + "}");
            Assert.IsTrue(Ok(answer), "perf stop answers ok");
            Assert.Greater(Convert.ToDouble(Obj(answer, "total")["frames"]), 0, "the total counts the run's frames");
            yield return null;
            yield return Ask("{\"cmd\":\"perf\",\"op\":\"read\"}");
            Assert.IsFalse(Ok(answer), "a read after stop is refused");
        }
    }
}
