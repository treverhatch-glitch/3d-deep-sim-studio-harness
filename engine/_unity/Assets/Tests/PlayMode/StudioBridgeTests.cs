// The playthrough bridge (Assets/Game/StudioBridge.cs) driven the way the harness drives it: a request file written as
// .tmp and renamed into <box>/in, the answer read from <box>/out. The game is the template's real GameDriver and the
// input is the bridge's own EventSystem path; nothing here stands in for the game or the bridge. The save and load
// case reads the state digest (StudioBridge.StateJson) at exact ticks, after each fixed step.
using System;
using System.Collections;
using System.Collections.Generic;
using System.Globalization;
using System.IO;
using System.Text.RegularExpressions;
using NUnit.Framework;
using UnityEngine;
using UnityEngine.TestTools;
using UnityEngine.UI;

namespace Studio.Game.Tests
{
    // Under Studio.Game the bare name "Sim" is the namespace Studio.Sim, not the class in it: the alias makes it the class.
    using Sim = global::Studio.Sim.Sim;

    public class StudioBridgeTests
    {
        string box;
        GameDriver game;
        int asked;
        Dictionary<string, object> answer;

        float speedBefore = 1f;

        // These cases count exact ticks against requests answered a frame or more later: they run the clock at 1.
        IEnumerator Begin(string mode)
        {
            speedBefore = Time.timeScale;
            Time.timeScale = 1f;
            box = Path.Combine(Path.GetTempPath(), "studio-bridge-" + Guid.NewGuid().ToString("N"));
            if (GameDriver.Instance != null) UnityEngine.Object.Destroy(GameDriver.Instance.gameObject);
            yield return null;
            game = new GameObject("Game").AddComponent<GameDriver>();
            StudioBridge.StartBridge(box, mode, null);
            yield return null;
            yield return null; // a frame for the game's views and the HUD's layout
        }

        [UnityTearDown]
        public IEnumerator Stop()
        {
            if (StudioBridge.Current != null) UnityEngine.Object.Destroy(StudioBridge.Current.gameObject);
            if (game != null) UnityEngine.Object.Destroy(game.gameObject);
            Time.timeScale = speedBefore;
            yield return null;
            try { if (box != null) Directory.Delete(box, true); }
            catch (IOException) { /* a temp folder; the OS clears it */ }
        }

        /// <summary>Sends one request as the harness does and waits for its answer (in `answer`).</summary>
        IEnumerator Ask(string json)
        {
            asked += 1;
            var id = "req-" + asked;
            var tmp = Path.Combine(box, "in", id + ".tmp");
            File.WriteAllText(tmp, json);
            File.Move(tmp, Path.Combine(box, "in", id + ".json"));
            var outFile = Path.Combine(box, "out", id + ".json");
            float until = Time.realtimeSinceStartup + 20f;
            while (!File.Exists(outFile) && Time.realtimeSinceStartup < until) yield return null;
            Assert.IsTrue(File.Exists(outFile), $"no answer to {json} in 20 s");
            answer = StudioJson.Parse(File.ReadAllText(outFile)) as Dictionary<string, object>;
            Assert.IsNotNull(answer, $"the answer to {json} is not a JSON object");
            Assert.IsFalse(File.Exists(Path.Combine(box, "in", id + ".json")), "the request was not deleted");
        }

        static bool Ok(Dictionary<string, object> a) => a.TryGetValue("ok", out var v) && v is bool b && b;
        static string Error(Dictionary<string, object> a) => a.TryGetValue("error", out var v) ? v as string : null;
        static double Number(object v) => Convert.ToDouble(v);

        static List<string> Strings(object v)
        {
            var list = new List<string>();
            foreach (var x in (List<object>)v) list.Add((string)x);
            return list;
        }

        static IEnumerator ToTick(GameDriver g, long tick)
        {
            float until = Time.realtimeSinceStartup + 30f;
            while (g.State.Tick < tick && Time.realtimeSinceStartup < until) yield return new WaitForFixedUpdate();
        }

        [UnityTest]
        public IEnumerator PingListsItsCaps()
        {
            yield return Begin("blue");
            yield return Ask("{\"cmd\":\"ping\"}");
            Assert.IsTrue(Ok(answer), Error(answer));
            Assert.AreEqual(1.0, Number(answer["proto"]));
            Assert.AreEqual("blue", answer["mode"]);
            var caps = Strings(answer["caps"]);
            foreach (var c in new[] { "ping", "ui", "shot", "burst", "press", "click", "key", "wait", "dump", "save", "load", "speed", "quit" })
                Assert.Contains(c, caps, $"caps {string.Join(",", caps)}");
            Assert.IsFalse(caps.Contains("state") || caps.Contains("act") || caps.Contains("eval"), $"blue caps {string.Join(",", caps)}");
            double tick = Number(answer["tick"]);
            Assert.IsTrue(tick >= 0 && tick <= game.State.Tick, $"ping tick {tick}, the sim at {game.State.Tick}");
        }

        [UnityTest]
        public IEnumerator BlueRefusesStateAndAct()
        {
            yield return Begin("blue");
            int before = Sim.Sampled(game.State);
            yield return Ask("{\"cmd\":\"state\"}");
            Assert.IsFalse(Ok(answer));
            Assert.AreEqual("blue mode", Error(answer));
            yield return Ask("{\"cmd\":\"act\",\"action\":\"" + Sim.Sample.Type + "\"}");
            Assert.AreEqual("blue mode", Error(answer));
            yield return ToTick(game, game.State.Tick + 3);
            Assert.AreEqual(before, Sim.Sampled(game.State), "a refused act was still done");
        }

        [UnityTest]
        public IEnumerator RedAnswersStateAndAct()
        {
            yield return Begin("red");
            yield return Ask("{\"cmd\":\"ping\"}");
            var caps = Strings(answer["caps"]);
            Assert.IsTrue(caps.Contains("state") && caps.Contains("act"), $"red caps {string.Join(",", caps)}");
            int before = Sim.Sampled(game.State);
            yield return Ask("{\"cmd\":\"act\",\"action\":\"" + Sim.Sample.Type + "\"}");
            Assert.IsTrue(Ok(answer), Error(answer));
            yield return ToTick(game, game.State.Tick + 3);
            yield return Ask("{\"cmd\":\"state\"}");
            Assert.IsTrue(Ok(answer), Error(answer));
            Assert.AreEqual(before + 1, Sim.Sampled(game.State), "red's act was done once");
            Assert.Greater(((List<object>)answer["entities"]).Count, 1, "state lists the hero and what is round it");
        }

        [UnityTest]
        public IEnumerator PressingAButtonChangesTheGame()
        {
            yield return Begin("blue");
            yield return Ask("{\"cmd\":\"press\",\"name\":\"Pause\"}");
            Assert.IsTrue(Ok(answer), Error(answer));
            for (int i = 0; i < 3; i++) yield return new WaitForFixedUpdate();
            Assert.IsTrue(game.State.Paused, "pressing Pause through the EventSystem paused the rules");
            yield return Ask("{\"cmd\":\"press\",\"name\":\"Go on\"}");
            Assert.IsTrue(Ok(answer), Error(answer));
            for (int i = 0; i < 3; i++) yield return new WaitForFixedUpdate();
            Assert.IsFalse(game.State.Paused, "Go on");
        }

        [UnityTest]
        public IEnumerator UiReportsTheButtonsOnScreen()
        {
            yield return Begin("blue");
            var bare = new GameObject("Bare", typeof(RectTransform), typeof(Image), typeof(Button));
            var pause = GameObject.Find("Pause");
            bare.transform.SetParent(pause.transform.parent, false);
            var brt = (RectTransform)bare.transform;
            brt.anchorMin = brt.anchorMax = brt.pivot = new Vector2(0, 1);
            brt.anchoredPosition = new Vector2(200, -56);
            brt.sizeDelta = new Vector2(80, 40);
            yield return null;
            yield return Ask("{\"cmd\":\"ui\"}");
            Assert.IsTrue(Ok(answer), Error(answer));
            var screen = (Dictionary<string, object>)answer["screen"];
            double w = Number(screen["w"]), h = Number(screen["h"]);
            Assert.AreEqual((double)Screen.width, w, 0.0);
            Assert.AreEqual((double)Screen.height, h, 0.0);
            Dictionary<string, object> corner = null, plain = null;
            foreach (Dictionary<string, object> b in (List<object>)answer["buttons"])
            {
                if ((string)b["name"] == "Pause") corner = b;
                if ((string)b["name"] == "Bare") plain = b;
            }
            Assert.IsNotNull(corner, "ui lists the Pause button");
            Assert.AreEqual("II", corner["text"]);
            Assert.AreEqual(true, corner["enabled"]);
            Assert.AreEqual("ok", corner["image"], "Pause is a plain block on purpose (StudioPlainImage)");
            var rect = (List<object>)corner["rect"];
            double x = Number(rect[0]), y = Number(rect[1]), rw = Number(rect[2]), rh = Number(rect[3]);
            Assert.IsTrue(x >= 0 && y >= 0 && rw > 0 && rh > 0 && x + rw <= w && y + rh <= h, $"rect {x},{y},{rw},{rh} on {w}x{h}");
            var corners = new Vector3[4];
            ((RectTransform)pause.transform).GetWorldCorners(corners); // overlay canvas: screen pixels, bottom-left origin
            Assert.AreEqual(corners[0].x, x, 1.0, "x from the left");
            Assert.AreEqual(h - corners[1].y, y, 1.0, "y from the top");
            var at = ((string)corner["at"]).Split(',');
            Assert.AreEqual(x + rw / 2, double.Parse(at[0], CultureInfo.InvariantCulture), 1.0, "at is the centre");
            Assert.AreEqual(y + rh / 2, double.Parse(at[1], CultureInfo.InvariantCulture), 1.0, "at is the centre");
            Assert.IsNotNull(plain, "ui lists a button made after the game started");
            Assert.AreEqual("missing", plain["image"], "an Image with no sprite and no plain mark is a missing picture");
            Assert.Contains("II", Strings(answer["labels"]));
            UnityEngine.Object.Destroy(bare);
        }

        [UnityTest]
        public IEnumerator DumpWritesTheTick()
        {
            yield return Begin("blue");
            yield return ToTick(game, game.State.Tick + 2);
            yield return Ask("{\"cmd\":\"dump\",\"file\":\"dumps/d1.json\"}");
            Assert.IsTrue(Ok(answer), Error(answer));
            var file = (string)answer["file"];
            Assert.AreEqual(Path.GetFullPath(Path.Combine(box, "dumps", "d1.json")), Path.GetFullPath(file));
            var dump = (Dictionary<string, object>)StudioJson.Parse(File.ReadAllText(file));
            Assert.Greater(Number(dump["tick"]), 0.0);
            Assert.AreEqual((double)game.Seed, Number(dump["seed"]));
            Assert.IsTrue(dump.ContainsKey("clock") && dump.ContainsKey("fps"), "clock and fps");
            Assert.Greater(((List<object>)dump["entities"]).Count, 1);
            var counters = (Dictionary<string, object>)dump["counters"];
            Assert.Greater(counters.Count, 0, "the kit counts something");
        }

        [UnityTest]
        public IEnumerator EntityWithNoRendererDumpsANullScreenRect()
        {
            yield return Begin("blue");
            string other = null;
            yield return Ask("{\"cmd\":\"dump\",\"file\":\"d0.json\"}");
            foreach (var kv in ScreenRects((string)answer["file"])) if (kv.Key != "hero") other = kv.Key;
            Assert.IsNotNull(other, "something besides the hero");
            foreach (var r in GameObject.Find(other).GetComponentsInChildren<Renderer>(true)) UnityEngine.Object.Destroy(r);
            yield return null;
            yield return Ask("{\"cmd\":\"dump\",\"file\":\"d.json\"}");
            Assert.IsTrue(Ok(answer), Error(answer));
            var rects = ScreenRects((string)answer["file"]);
            Assert.IsTrue(rects.ContainsKey(other) && rects[other] == null, other + " has no renderer: screenRect null");
            Assert.IsTrue(rects["hero"] is List<object> rect && rect.Count == 4, "the hero has a renderer: [x, y, w, h]");
            var tagged = new List<Camera>();
            foreach (var cam in Camera.allCameras) if (cam.CompareTag("MainCamera")) { cam.tag = "Untagged"; tagged.Add(cam); }
            yield return Ask("{\"cmd\":\"dump\",\"file\":\"d2.json\"}");
            foreach (var cam in tagged) cam.tag = "MainCamera";
            Assert.IsTrue(Ok(answer), Error(answer));
            foreach (var kv in ScreenRects((string)answer["file"])) Assert.IsNull(kv.Value, $"{kv.Key} with no camera");
        }

        static Dictionary<string, object> ScreenRects(string file)
        {
            var dump = (Dictionary<string, object>)StudioJson.Parse(File.ReadAllText(file));
            var rects = new Dictionary<string, object>();
            foreach (Dictionary<string, object> e in (List<object>)dump["entities"]) rects[(string)e["id"]] = e["screenRect"];
            return rects;
        }

        [UnityTest]
        public IEnumerator MalformedRequestGetsOkFalse()
        {
            yield return Begin("blue");
            foreach (var bad in new[] { "{not json", "[1,2]", "{\"cmd\":\"nope\"}", "{}", "{\"cmd\":\"press\"}", "{\"cmd\":\"wait\"}" })
            {
                yield return Ask(bad);
                Assert.IsFalse(Ok(answer), $"{bad} answered ok");
                Assert.IsFalse(string.IsNullOrEmpty(Error(answer)), $"{bad} has no error");
            }
            yield return Ask("{\"cmd\":\"ping\"}");
            Assert.IsTrue(Ok(answer), "the bridge still answers after bad requests");
        }

        [UnityTest]
        public IEnumerator BurstTakesFramesAtTickSteps()
        {
            yield return Begin("blue");
            long before = game.State.Tick;
            float asked0 = Time.realtimeSinceStartup;
            yield return Ask("{\"cmd\":\"burst\",\"dir\":\"b\",\"frames\":3,\"everyTicks\":5,\"ui\":true}");
            if (Application.isBatchMode)
            {
                // A batch-mode editor never fires WaitForEndOfFrame: the bridge answers ok:false after its frame budget instead of hanging.
                Assert.IsFalse(Ok(answer), "burst with no frame end answers ok:false");
                StringAssert.Contains("no frame end", Error(answer));
                Assert.IsTrue(Time.realtimeSinceStartup - asked0 < 20f, "burst answered within the budget, it did not hang");
                Assert.IsTrue(game.State.Tick >= before, "the sim's tick never went back");
                yield break;
            }
            Assert.IsTrue(Ok(answer), Error(answer));
            var files = Strings(answer["files"]);
            var ticks = (List<object>)answer["ticks"];
            Assert.AreEqual(3, files.Count);
            Assert.AreEqual(3, ticks.Count);
            foreach (var f in files)
            {
                var bytes = File.ReadAllBytes(f);
                Assert.IsTrue(bytes.Length > 8 && bytes[0] == 0x89 && bytes[1] == (byte)'P' && bytes[2] == (byte)'N' && bytes[3] == (byte)'G', $"{f} is a PNG");
            }
            double t0 = Number(ticks[0]);
            for (int k = 1; k < ticks.Count; k++)
            {
                double late = Number(ticks[k]) - (t0 + 5 * k);
                Assert.IsTrue(late >= 0 && late < 5, $"frame {k} at tick {ticks[k]}, asked for {t0 + 5 * k}");
            }
        }

        [UnityTest]
        public IEnumerator StartsFromASaveFile()
        {
            yield return Begin("blue");
            game.Ask(Sim.Sample);
            yield return ToTick(game, game.State.Tick + 5);
            Assert.IsNull(((IStudioSaveHooks)game).Save("kept", out var file));
            int kept = Sim.Sampled(game.State);
            yield return ToTick(game, game.State.Tick + 100); // until it can be done again
            game.Ask(Sim.Sample);
            yield return ToTick(game, game.State.Tick + 5);
            Assert.AreEqual(kept + 1, Sim.Sampled(game.State), "the game moved on after the save");
            StudioBridge.StartBridge(box, "blue", null, file);
            yield return Ask("{\"cmd\":\"ping\"}");
            Assert.IsTrue(Ok(answer), Error(answer));
            Assert.AreEqual(true, answer["saveLoaded"], "ping reports the save loaded");
            Assert.AreEqual(file, answer["save"]);
            Assert.AreEqual(kept, Sim.Sampled(game.State), "the game is back at the kept save before the first answer");
            var missing = Path.Combine(box, "no-such-save.json");
            LogAssert.Expect(LogType.Error, new Regex(@"\[studio-bridge\] the save did not load: no save file .*no-such-save\.json"));
            StudioBridge.StartBridge(box, "blue", null, missing);
            yield return Ask("{\"cmd\":\"ping\"}");
            Assert.IsTrue(Ok(answer), Error(answer));
            Assert.AreEqual(false, answer["saveLoaded"]);
            StringAssert.Contains("no save file", (string)answer["saveError"]);
        }

        [UnityTest]
        public IEnumerator SaveLoadMatchesTheUnbrokenRun()
        {
            yield return Begin("blue");
            game.Ask(Sim.Sample);
            yield return ToTick(game, game.State.Tick + 5);
            yield return Ask("{\"cmd\":\"save\",\"slot\":\"parity\"}");
            Assert.IsTrue(Ok(answer), Error(answer));
            Assert.IsTrue(File.Exists((string)answer["file"]), "save answers its file");
            long saved = (long)Number(answer["tick"]);
            yield return ToTick(game, saved + 100);
            Assert.AreEqual(saved + 100, (long)game.State.Tick, "the unbroken run reached its tick exactly");
            var unbroken = StudioBridge.StateJson();
            yield return Ask("{\"cmd\":\"load\",\"slot\":\"parity\"}");
            Assert.IsTrue(Ok(answer), Error(answer));
            Assert.AreEqual((double)saved, Number(answer["tick"]), 0.0, "load answers the saved tick");
            yield return ToTick(game, saved + 100);
            Assert.AreEqual(saved + 100, (long)game.State.Tick, "the loaded run reached its tick exactly");
            Assert.AreEqual(unbroken, StudioBridge.StateJson(), "save, 100 ticks, load, 100 ticks: the same state as without the load");
        }
    }
}
