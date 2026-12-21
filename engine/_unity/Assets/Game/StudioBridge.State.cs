// The playthrough bridge's state: the dump file and red's state answer (the wire's state dump), from the game's
// IStudioStateSource. The bridge adds what it measures itself: each entity's screenRect (null with no renderer or no
// camera, never an exception), moved (the distance over the last MovedTicks ticks) and bounds.finite.
// State answers leave out the view fields (screenRect, moved, clock, fps), so the same sim gives the same text.
using System;
using System.Collections.Generic;
using UnityEngine;

namespace Studio.Game
{
    public sealed partial class StudioBridge
    {
        readonly List<KeyValuePair<long, Dictionary<string, double[]>>> samples = new List<KeyValuePair<long, Dictionary<string, double[]>>>();
        readonly List<double> frameMsSamples = new List<double>();
        static int exceptionCount;
        static bool exceptionHooked;

        [RuntimeInitializeOnLoadMethod(RuntimeInitializeLoadType.SubsystemRegistration)]
        static void ResetPlaytestMetricsStatics()
        {
            exceptionCount = 0;
            if (exceptionHooked)
            {
                Application.logMessageReceived -= OnPlaytestLogMessage;
                exceptionHooked = false;
            }
        }

        static void EnsureExceptionHook()
        {
            if (exceptionHooked) return;
            exceptionHooked = true;
            Application.logMessageReceived += OnPlaytestLogMessage;
        }

        static void OnPlaytestLogMessage(string condition, string stackTrace, LogType type)
        {
            if (type == LogType.Exception || type == LogType.Assert) exceptionCount += 1;
        }

        /// <summary>Record one frame's unscaled delta in milliseconds for frame-time p95 telemetry.</summary>
        public void RecordFrameTimeMs(double ms)
        {
            if (ms <= 0 || double.IsNaN(ms) || double.IsInfinity(ms)) return;
            frameMsSamples.Add(ms);
            if (frameMsSamples.Count > 256) frameMsSamples.RemoveAt(0);
        }

        double ComputeFrameTimeP95Ms()
        {
            if (frameMsSamples.Count == 0) return Fps > 0 ? Math.Round(1000.0 / Fps, 2) : 0;
            var copy = new List<double>(frameMsSamples);
            copy.Sort();
            int idx = Math.Min(copy.Count - 1, Math.Max(0, (int)Math.Ceiling(copy.Count * 0.95) - 1));
            return Math.Round(copy[idx], 2);
        }

        /// <summary>Structured gameplay metrics JSON for NGS-12 daily AI playtest reports.</summary>
        public string PlaytestMetricsJson()
        {
            EnsureExceptionHook();
            var f = Collect();
            int holdsOrStalls = 0;
            int throughput = 0;
            if (f != null)
            {
                throughput = f.Entities.Count;
                foreach (var e in f.Entities)
                    if (e.StuckFor.HasValue && e.StuckFor.Value > 0) holdsOrStalls += 1;
            }
            if (pauser != null && !string.IsNullOrEmpty(pauser.PausedBy)) holdsOrStalls += 1;
            var w = new StudioJsonWriter().BeginObject();
            w.Field("tick", Tick);
            if (clock != null) w.Field("seed", clock.Seed);
            w.Field("timeScale", Time.timeScale);
            w.Field("captureSource", CaptureSourceInEngine);
            w.Field("throughput", throughput);
            w.Field("holdsOrStalls", holdsOrStalls);
            w.Field("frameTimeP95Ms", ComputeFrameTimeP95Ms());
            w.Field("exceptionCount", exceptionCount);
            if (f != null && f.Money.HasValue) w.Field("money", f.Money.Value);
            if (f != null && f.Counters.Count > 0)
            {
                w.Name("resources").BeginObject();
                foreach (var kv in f.Counters) w.Field(kv.Key, kv.Value);
                w.EndObject();
            }
            return w.EndObject().ToString();
        }

        /// <summary>The state dump: tick, clock, seed, fps, pausedBy and the game's frame with screenRect and moved.</summary>
        public string DumpJson()
        {
            EnsureExceptionHook();
            if (Time.unscaledDeltaTime > 0f) RecordFrameTimeMs(Time.unscaledDeltaTime * 1000.0);
            var w = new StudioJsonWriter().BeginObject();
            w.Field("tick", Tick).Field("clock", Time.time);
            if (clock != null) w.Field("seed", clock.Seed);
            w.Field("fps", Fps);
            w.Field("timeScale", Time.timeScale);
            WriteFrame(w, true);
            w.Name("playtestMetrics").BeginObject()
                .Field("captureSource", CaptureSourceInEngine)
                .Field("frameTimeP95Ms", ComputeFrameTimeP95Ms())
                .Field("exceptionCount", exceptionCount)
                .EndObject();
            return w.EndObject().ToString();
        }

        /// <summary>Red's state, and the digest a save and load parity compares: tick, seed and the frame without view fields.</summary>
        public static string StateJson()
        {
            var w = new StudioJsonWriter().BeginObject();
            WriteState(w, false);
            return w.EndObject().ToString();
        }

        static void WriteState(StudioJsonWriter w, bool view)
        {
            w.Field("tick", Tick);
            if (clock != null) w.Field("seed", clock.Seed);
            if (Current != null) Current.WriteFrame(w, view);
            else WriteFrameOf(w, Collect(), view, null);
        }

        void WriteFrame(StudioJsonWriter w, bool view) => WriteFrameOf(w, Collect(), view, view ? this : null);

        static StudioStateFrame Collect()
        {
            if (source == null) return null;
            var f = new StudioStateFrame();
            source.Fill(f);
            return f;
        }

        static void WriteFrameOf(StudioJsonWriter w, StudioStateFrame f, bool view, StudioBridge measure)
        {
            if (pauser != null) w.Field("pausedBy", pauser.PausedBy);
            if (f == null) return;
            var cam = view ? Camera.main : null;
            w.Name("entities").BeginArray();
            foreach (var e in f.Entities) WriteEntity(w, e, view, cam, measure);
            w.EndArray();
            if (f.Overlaps.Count > 0)
            {
                w.Name("overlaps").BeginArray();
                foreach (var pair in f.Overlaps) w.BeginArray().Value(pair[0]).Value(pair[1]).EndArray();
                w.EndArray();
            }
            if (f.Money.HasValue) w.Field("money", f.Money.Value);
            if (f.Milestones.Count > 0)
            {
                w.Name("milestones").BeginObject();
                foreach (var kv in f.Milestones) w.Field(kv.Key, kv.Value);
                w.EndObject();
            }
            if (f.Counters.Count > 0)
            {
                w.Name("counters").BeginObject();
                foreach (var kv in f.Counters) w.Field(kv.Key, kv.Value);
                w.EndObject();
            }
        }

        static void WriteEntity(StudioJsonWriter w, StudioEntity e, bool view, Camera cam, StudioBridge measure)
        {
            w.BeginObject().Field("id", e.Id).Field("kind", e.Kind).Field("state", e.State).Field("pos", e.Pos);
            if (e.Vel != null) w.Field("vel", e.Vel);
            if (e.Min != null && e.Max != null)
            {
                w.Name("bounds").BeginObject().Field("min", e.Min).Field("max", e.Max);
                w.Field("finite", Finite(e.Min) && Finite(e.Max)).EndObject();
            }
            if (e.StuckFor.HasValue) w.Field("stuckFor", (long)e.StuckFor.Value);
            if (view)
            {
                w.Field("screenRect", ScreenRectOf(e.View, cam));
                var moved = measure != null ? measure.Moved(e) : null;
                if (moved.HasValue) w.Field("moved", moved.Value);
            }
            w.EndObject();
        }

        static bool Finite(double[] v)
        {
            if (v == null) return false;
            foreach (var x in v) if (double.IsNaN(x) || double.IsInfinity(x)) return false;
            return true;
        }

        /// <summary>[x, y, w, h] in screen pixels from the top-left, from the view's renderer bounds; null when it cannot be had.</summary>
        public static double[] ScreenRectOf(GameObject go, Camera cam)
        {
            try
            {
                if (go == null || cam == null) return null;
                var rend = go.GetComponentInChildren<Renderer>();
                if (rend == null) return null;
                var b = rend.bounds;
                float minX = float.MaxValue, minY = float.MaxValue, maxX = float.MinValue, maxY = float.MinValue;
                for (int i = 0; i < 8; i++)
                {
                    var corner = b.center + Vector3.Scale(b.extents, new Vector3((i & 1) == 0 ? -1 : 1, (i & 2) == 0 ? -1 : 1, (i & 4) == 0 ? -1 : 1));
                    var p = cam.WorldToScreenPoint(corner);
                    if (p.z <= 0f) return null; // behind the camera: no rect
                    minX = Mathf.Min(minX, p.x); maxX = Mathf.Max(maxX, p.x);
                    minY = Mathf.Min(minY, p.y); maxY = Mathf.Max(maxY, p.y);
                }
                return new double[] { minX, Screen.height - maxY, maxX - minX, maxY - minY };
            }
            catch (Exception) { return null; }
        }

        /// <summary>Every MovedEvery ticks, the entities' positions, kept for MovedTicks ticks and a little more.</summary>
        void SampleMoves()
        {
            if (source == null) return;
            long tick = Tick;
            if (samples.Count > 0 && tick - samples[samples.Count - 1].Key < MovedEvery && tick >= samples[samples.Count - 1].Key) return;
            if (samples.Count > 0 && tick < samples[samples.Count - 1].Key) samples.Clear(); // the clock went back (a load)
            var f = Collect();
            var at = new Dictionary<string, double[]>();
            foreach (var e in f.Entities) if (e.Pos != null) at[e.Id] = (double[])e.Pos.Clone();
            samples.Add(new KeyValuePair<long, Dictionary<string, double[]>>(tick, at));
            while (samples.Count > 2 && tick - samples[1].Key >= MovedTicks) samples.RemoveAt(0);
        }

        /// <summary>The distance from where the entity was MovedTicks ago (or more); null when there is no such sample.</summary>
        double? Moved(StudioEntity e)
        {
            long tick = Tick;
            double[] then = null;
            foreach (var s in samples)
            {
                if (tick - s.Key < MovedTicks) break;
                if (s.Value.TryGetValue(e.Id, out var p)) then = p; else then = null;
            }
            if (then == null || e.Pos == null) return null;
            double sum = 0;
            for (int i = 0; i < Math.Min(then.Length, e.Pos.Length); i++) sum += (e.Pos[i] - then[i]) * (e.Pos[i] - then[i]);
            return Math.Sqrt(sum);
        }
    }
}
