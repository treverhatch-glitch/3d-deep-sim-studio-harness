// The speed probe's side of the playthrough bridge (docs/PLAYTHROUGH.md "The speed probe"). `perf` { op: "start",
// windowSec } adds a sampler that reads every frame's Time.unscaledDeltaTime; { op: "read", since } answers the closed
// windows from index `since` and the run's total (percentiles worked out on read); { op: "stop", since } closes the part
// window, answers the same and ends the sampler. A number this build does not give (a profiler counter that a release
// player lacks, the process's CPU time on a platform without it) is null, never 0. rendered is false in a batch run with
// no display: no picture is drawn there, so its frame times say nothing about one and the harness does not judge them.
using System;
using System.Collections.Generic;
using Unity.Profiling;
using UnityEngine;
using UnityEngine.Profiling;
using UnityEngine.Rendering;

namespace Studio.Game
{
    public sealed partial class StudioBridge
    {
        StudioPerfSampler perfSampler;

        void Perf(Dictionary<string, object> req, Reply r)
        {
            var op = Str(req, "op") ?? "read";
            if (op == "start")
            {
                double sec = Num(req, "windowSec", 10);
                if (!(sec > 0 && sec <= 600)) { r.Fail("perf windowSec is a number of seconds over 0, at most 600"); return; }
                if (perfSampler != null) Destroy(perfSampler);
                perfSampler = gameObject.AddComponent<StudioPerfSampler>();
                perfSampler.Begin((float)sec);
                r.W.Field("windowSec", sec).Field("rendered", StudioPerfSampler.Rendered);
                return;
            }
            if (op != "read" && op != "stop") { r.Fail("perf op is start, read or stop"); return; }
            if (perfSampler == null) { r.Fail("perf is not started (op start first)"); return; }
            if (op == "stop") perfSampler.CloseWindow();
            perfSampler.Write(r.W, (int)Math.Max(0, Num(req, "since", 0)));
            if (op == "stop") { Destroy(perfSampler); perfSampler = null; }
        }
    }

    /// <summary>Frame times, hitches, memory and draw counts per window of a speed run. Added and removed by the bridge's perf command.</summary>
    public sealed class StudioPerfSampler : MonoBehaviour
    {
        const int MaxHitchesPerWindow = 50;
        const int MaxRunFrames = 1 << 20;
        const double Mb = 1024.0 * 1024.0;

        /// <summary>A picture is drawn: not a batch run, and a graphics device exists.</summary>
        public static bool Rendered => !Application.isBatchMode && SystemInfo.graphicsDeviceType != GraphicsDeviceType.Null;

        public float WindowSec { get; private set; } = 10f;

        sealed class Window
        {
            public int I, Frames, Over50, Over100;
            public double T, Sec, Mean, P50, P95, P99, Max, ManagedMb, TotalMb, GpuMb, TextureMb, GcKbPerFrame, CpuShare, Calls, SetPass, Batches, Triangles;
            public readonly List<double[]> Hitches = new List<double[]>();
        }

        readonly List<Window> windows = new List<Window>();
        readonly List<float> frame = new List<float>();
        readonly List<float> run = new List<float>();
        readonly List<double[]> hitches = new List<double[]>();
        int over50, over100, gcFrames;
        double gcBytes, maxCalls = -1, maxSetPass = -1, maxBatches = -1, maxTriangles = -1;
        float startedAt, windowAt;
        bool skipFirst = true;
        double cpuSecAt = double.NaN;
        float cpuWallAt;
        ProfilerRecorder gcAlloc, totalUsed, gfxUsed, textureUsed, drawCalls, setPasses, batches, triangles;

        public void Begin(float windowSec)
        {
            WindowSec = windowSec;
            startedAt = windowAt = Time.realtimeSinceStartup;
            skipFirst = true;
            cpuSecAt = CpuSeconds();
            cpuWallAt = startedAt;
        }

        void OnEnable()
        {
            gcAlloc = ProfilerRecorder.StartNew(ProfilerCategory.Memory, "GC Allocated In Frame");
            totalUsed = ProfilerRecorder.StartNew(ProfilerCategory.Memory, "Total Used Memory");
            gfxUsed = ProfilerRecorder.StartNew(ProfilerCategory.Memory, "Gfx Used Memory");
            textureUsed = ProfilerRecorder.StartNew(ProfilerCategory.Memory, "Texture Memory");
            drawCalls = ProfilerRecorder.StartNew(ProfilerCategory.Render, "Draw Calls Count");
            setPasses = ProfilerRecorder.StartNew(ProfilerCategory.Render, "SetPass Calls Count");
            batches = ProfilerRecorder.StartNew(ProfilerCategory.Render, "Batches Count");
            triangles = ProfilerRecorder.StartNew(ProfilerCategory.Render, "Triangles Count");
        }

        void OnDisable()
        {
            gcAlloc.Dispose(); totalUsed.Dispose(); gfxUsed.Dispose();
            textureUsed.Dispose(); drawCalls.Dispose(); setPasses.Dispose(); batches.Dispose(); triangles.Dispose();
        }

        void Update()
        {
            if (skipFirst) { skipFirst = false; return; } // its delta holds the time before the start
            float ms = Time.unscaledDeltaTime * 1000f;
            frame.Add(ms);
            if (run.Count < MaxRunFrames) run.Add(ms);
            if (ms > 50f)
            {
                over50 += 1;
                if (ms > 100f) over100 += 1;
                if (hitches.Count < MaxHitchesPerWindow) hitches.Add(new double[] { Time.realtimeSinceStartup - startedAt, ms });
            }
            if (gcAlloc.Valid) { gcBytes += gcAlloc.LastValue; gcFrames += 1; }
            if (drawCalls.Valid) maxCalls = Math.Max(maxCalls, drawCalls.LastValue);
            if (setPasses.Valid) maxSetPass = Math.Max(maxSetPass, setPasses.LastValue);
            if (batches.Valid) maxBatches = Math.Max(maxBatches, batches.LastValue);
            if (triangles.Valid) maxTriangles = Math.Max(maxTriangles, triangles.LastValue);
            if (Time.realtimeSinceStartup - windowAt >= WindowSec) CloseWindow();
        }

        /// <summary>Closes the window under way (nothing when it has no frame yet).</summary>
        public void CloseWindow()
        {
            if (frame.Count == 0) return;
            float now = Time.realtimeSinceStartup;
            var sorted = new List<float>(frame);
            sorted.Sort();
            var w = new Window { I = windows.Count, Frames = frame.Count, T = now - startedAt, Sec = now - windowAt, Over50 = over50, Over100 = over100 };
            w.Mean = Mean(frame); w.P50 = Rank(sorted, 0.5); w.P95 = Rank(sorted, 0.95); w.P99 = Rank(sorted, 0.99); w.Max = sorted[sorted.Count - 1];
            w.Hitches.AddRange(hitches);
            w.ManagedMb = GC.GetTotalMemory(false) / Mb;
            long total = totalUsed.Valid && totalUsed.LastValue > 0 ? totalUsed.LastValue : Profiler.GetTotalAllocatedMemoryLong();
            w.TotalMb = total > 0 ? total / Mb : double.NaN;
            w.GpuMb = gfxUsed.Valid && gfxUsed.LastValue > 0 ? gfxUsed.LastValue / Mb : double.NaN;
            w.TextureMb = textureUsed.Valid && textureUsed.LastValue > 0 ? textureUsed.LastValue / Mb : double.NaN;
            w.GcKbPerFrame = gcFrames > 0 ? gcBytes / 1024.0 / gcFrames : double.NaN;
            bool draws = Rendered;
            w.Calls = draws && maxCalls >= 0 ? maxCalls : double.NaN;
            w.SetPass = draws && maxSetPass >= 0 ? maxSetPass : double.NaN;
            w.Batches = draws && maxBatches >= 0 ? maxBatches : double.NaN;
            w.Triangles = draws && maxTriangles >= 0 ? maxTriangles : double.NaN;
            double cpu = CpuSeconds();
            w.CpuShare = double.IsNaN(cpu) || double.IsNaN(cpuSecAt) || now <= cpuWallAt ? double.NaN
                : (cpu - cpuSecAt) / ((now - cpuWallAt) * Math.Max(1, SystemInfo.processorCount));
            cpuSecAt = cpu; cpuWallAt = now;
            windows.Add(w);
            frame.Clear(); hitches.Clear();
            over50 = over100 = gcFrames = 0;
            gcBytes = 0; maxCalls = maxSetPass = maxBatches = maxTriangles = -1;
            windowAt = now;
        }

        /// <summary>The perf answer: rendered, windowSec, the windows from index since, and the run's total.</summary>
        public void Write(StudioJsonWriter w, int since)
        {
            w.Field("rendered", Rendered).Field("windowSec", WindowSec);
            w.Name("windows").BeginArray();
            for (int i = Math.Min(since, windows.Count); i < windows.Count; i++) WriteWindow(w, windows[i]);
            w.EndArray();
            var sorted = new List<float>(run);
            sorted.Sort();
            w.Name("total").BeginObject().Field("frames", run.Count).Field("sec", Time.realtimeSinceStartup - startedAt);
            w.Name("frameMs").BeginObject().Field("mean", run.Count > 0 ? Mean(run) : double.NaN).Field("p50", Rank(sorted, 0.5))
                .Field("p95", Rank(sorted, 0.95)).Field("p99", Rank(sorted, 0.99)).Field("max", sorted.Count > 0 ? sorted[sorted.Count - 1] : double.NaN);
            w.EndObject().EndObject();
        }

        static void WriteWindow(StudioJsonWriter w, Window x)
        {
            w.BeginObject().Field("i", x.I).Field("t", x.T).Field("sec", x.Sec).Field("frames", x.Frames).Field("fps", x.Sec > 0 ? x.Frames / x.Sec : double.NaN);
            w.Name("frameMs").BeginObject().Field("mean", x.Mean).Field("p50", x.P50).Field("p95", x.P95).Field("p99", x.P99).Field("max", x.Max).EndObject();
            w.Name("hitches").BeginObject().Field("over50", x.Over50).Field("over100", x.Over100).Name("list").BeginArray();
            foreach (var h in x.Hitches) w.BeginObject().Field("s", h[0]).Field("ms", h[1]).EndObject();
            w.EndArray().EndObject();
            w.Name("memory").BeginObject().Field("managedMb", x.ManagedMb).Field("totalMb", x.TotalMb).Field("gpuMb", x.GpuMb).Field("textureMb", x.TextureMb).EndObject();
            w.Field("gcAllocKbPerFrame", x.GcKbPerFrame).Field("cpuShare", x.CpuShare);
            w.Name("draw");
            if (double.IsNaN(x.Calls) && double.IsNaN(x.Batches) && double.IsNaN(x.Triangles)) w.Null();
            else w.BeginObject().Field("calls", x.Calls).Field("setPass", x.SetPass).Field("batches", x.Batches).Field("triangles", x.Triangles).EndObject();
            w.EndObject();
        }

        static double Mean(List<float> list)
        {
            double sum = 0;
            foreach (var v in list) sum += v;
            return sum / list.Count;
        }

        /// <summary>The nearest-rank percentile of a sorted list; NaN (written as null) when it is empty.</summary>
        static double Rank(List<float> sorted, double p) =>
            sorted.Count == 0 ? double.NaN : sorted[Math.Min(sorted.Count - 1, Math.Max(0, (int)Math.Ceiling(p * sorted.Count) - 1))];

        /// <summary>This process's CPU time in seconds, or NaN where the platform does not give it.</summary>
        static double CpuSeconds()
        {
            try { return System.Diagnostics.Process.GetCurrentProcess().TotalProcessorTime.TotalSeconds; }
            catch (Exception) { return double.NaN; }
        }
    }
}
