// What a steady frame of the game costs, against perf.budgets.<quality preset> of studio/game.json (the defaults below are
// those of harness/config-schemas/perf.mjs). The editor's own twin of the perf stage, which measures the built player.
// The managed allocation is judged in every run. Draw calls, set-pass calls, texture memory and the frame time are judged
// only where a picture is drawn: a batch run with no display has none, and says so.
using System;
using System.Collections;
using System.Collections.Generic;
using System.IO;
using NUnit.Framework;
using Unity.Profiling;
using UnityEngine;
using UnityEngine.TestTools;

namespace Studio.Game.Tests
{
    public class StudioPerfBudgetTests
    {
        const int WarmUpFrames = 60;
        const int Frames = 180;
        static readonly string[] Metrics = { "p95FrameMs", "drawCalls", "setPassCalls", "textureMb", "gcKbPerFrame" };

        static Dictionary<string, double[]> Defaults() => new Dictionary<string, double[]>
        {
            { "best-graphics", new[] { 16.7, 3000, 400, 4096, 16 } },
            { "high", new[] { 16.7, 2000, 300, 3072, 16 } },
            { "standard", new[] { 16.7, 1500, 200, 2048, 16 } },
            { "mobile-light", new[] { 33.4, 300, 80, 512, 8 } },
            { "pixel-crisp", new[] { 16.7, 200, 60, 512, 8 } },
        };

        GameObject made;

        [UnityTearDown]
        public IEnumerator Stop()
        {
            if (made != null) UnityEngine.Object.Destroy(made);
            yield return null;
        }

        static Dictionary<string, object> Obj(Dictionary<string, object> o, string key) =>
            o != null && o.TryGetValue(key, out var v) ? v as Dictionary<string, object> : null;

        /// <summary>studio/game.json, in the project or up to two folders above it. Null when there is none.</summary>
        static Dictionary<string, object> GameJson()
        {
            var project = Path.GetDirectoryName(Application.dataPath);
            foreach (var up in new[] { "", "..", "../.." })
            {
                var file = Path.GetFullPath(Path.Combine(project, up, "studio", "game.json"));
                if (File.Exists(file)) return StudioJson.Parse(File.ReadAllText(file)) as Dictionary<string, object>;
            }
            return null;
        }

        static string Preset(Dictionary<string, object> game)
        {
            var assets = Obj(game, "assets");
            if (assets != null && assets.TryGetValue("qualityPreset", out var p) && p is string own) return own;
            bool flat = game != null && game.TryGetValue("dimension", out var d) && (d as string) == "2d";
            return flat ? "pixel-crisp" : "standard";
        }

        static double At(List<double> values, double share)
        {
            values.Sort();
            return values[Math.Max(0, (int)Math.Ceiling(share * values.Count) - 1)];
        }

        static double Worst(List<double> values) => At(values, 1);

        [UnityTest]
        public IEnumerator SteadyFramesStayWithinTheBudgets()
        {
            var game = GameJson();
            var preset = Preset(game);
            Assert.IsTrue(Defaults().TryGetValue(preset, out var budget), $"{preset} is not a quality preset");
            var own = Obj(Obj(Obj(game, "perf"), "budgets"), preset);
            for (int i = 0; i < Metrics.Length; i++)
                if (own != null && own.TryGetValue(Metrics[i], out var v) && v is double d) budget[i] = d;

            if (GameDriver.Instance == null) made = new GameObject("Game", typeof(GameDriver));
            for (int i = 0; i < WarmUpFrames; i++) yield return null;

            var samples = new List<double>[Metrics.Length];
            for (int i = 0; i < samples.Length; i++) samples[i] = new List<double>(Frames);
            using (var draws = ProfilerRecorder.StartNew(ProfilerCategory.Render, "Draw Calls Count"))
            using (var passes = ProfilerRecorder.StartNew(ProfilerCategory.Render, "SetPass Calls Count"))
            using (var textures = ProfilerRecorder.StartNew(ProfilerCategory.Memory, "Texture Memory"))
            using (var gc = ProfilerRecorder.StartNew(ProfilerCategory.Memory, "GC Allocated In Frame"))
            {
                yield return null;
                int tick = GameDriver.Instance.State.Tick;
                for (int i = 0; i < Frames; i++)
                {
                    yield return null;
                    bool ticked = GameDriver.Instance.State.Tick != tick;
                    tick = GameDriver.Instance.State.Tick;
                    samples[0].Add(Time.unscaledDeltaTime * 1000.0);
                    if (draws.Valid) samples[1].Add(draws.LastValue);
                    if (passes.Valid) samples[2].Add(passes.LastValue);
                    if (textures.Valid) samples[3].Add(textures.LastValue / (1024.0 * 1024.0));
                    if (gc.Valid && ticked) samples[4].Add(gc.LastValue / 1024.0);
                }
            }

            var found = new List<string>();
            int first = StudioPerfSampler.Rendered ? 0 : Metrics.Length - 1;
            for (int i = first; i < Metrics.Length; i++)
            {
                if (samples[i].Count == 0) { found.Add($"{Metrics[i]} could not be measured (budget {budget[i]})"); continue; }
                // The allocation is judged on the frames the sim ticked in: the sim runs 20 times a second, so most frames have
                // no tick and their median says nothing of it. 95%: the editor itself adds a spike now and then. The sim's own
                // worst tick is held to zero in SimAllocationTests.
                double value = i == 0 || i == 4 ? At(samples[i], 0.95) : Worst(samples[i]);
                Debug.Log($"[perf-budget] {preset} {Metrics[i]} {value:0.##} of {budget[i]}");
                if (value > budget[i]) found.Add($"{Metrics[i]} {value:0.##} is over the {budget[i]} of {preset}");
            }
            if (first > 0) Debug.Log("[perf-budget] no picture is drawn here: only the managed allocation is judged");
            CollectionAssert.IsEmpty(found, string.Join("; ", found));
        }
    }
}
