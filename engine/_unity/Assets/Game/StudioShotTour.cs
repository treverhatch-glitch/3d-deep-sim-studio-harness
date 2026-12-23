// Standalone visual shot-list tour runner (PR-10). Triggered by CLI flags on the built player:
//   <Game.exe> -sliceShotTour <outDir> [-studioShotList <shots.json>] [-sliceShotWeather <clear|overcast|rain>]
//              [-sliceShotNight] [-studioTourWidth <W>] [-studioTourHeight <H>] -logFile <run.log>
// Runs at 1x speed (Time.timeScale == 1.0f), advances real rendered frames per preset, applies mood/camera/UI state
// via StudioPresets, writes full-res PNGs + shots.json metadata, and exits cleanly.
// Real captures MUST run without -nographics (Null graphics device fails closed).
using System;
using System.Collections;
using System.Collections.Generic;
using System.IO;
using Unity.Profiling;
using UnityEngine;
using UnityEngine.Rendering;
using UnityEngine.SceneManagement;
using UnityEngine.UI;

namespace Studio.Game
{
    public sealed class StudioShotTour : MonoBehaviour
    {
        const int DefaultWidth = 1280;
        const int DefaultHeight = 720;
        const int DefaultSettleFrames = 4;

        string outDir;
        string shotListPath;
        string weather = "clear";
        bool nightFlag;
        int captureWidth = DefaultWidth;
        int captureHeight = DefaultHeight;
        readonly List<GameObject> helperObjects = new List<GameObject>();

        [RuntimeInitializeOnLoadMethod(RuntimeInitializeLoadType.AfterSceneLoad)]
        static void AutoBoot()
        {
#if !SHIP_BUILD // no flag starts the tour in the store build
            string dir = Arg("-sliceShotTour", null);
            if (string.IsNullOrEmpty(dir)) return;
            var go = new GameObject("StudioShotTour");
            DontDestroyOnLoad(go);
            var runner = go.AddComponent<StudioShotTour>();
            runner.outDir = dir;
            runner.shotListPath = Arg("-studioShotList", null);
            runner.weather = Arg("-sliceShotWeather", "clear");
            runner.nightFlag = HasFlag("-sliceShotNight");
            if (int.TryParse(Arg("-studioTourWidth", ""), out var w) && w >= 64) runner.captureWidth = w;
            if (int.TryParse(Arg("-studioTourHeight", ""), out var h) && h >= 64) runner.captureHeight = h;
#endif
        }

        static bool HasFlag(string name)
        {
            var args = Environment.GetCommandLineArgs();
            for (int i = 0; i < args.Length; i++)
                if (string.Equals(args[i], name, StringComparison.OrdinalIgnoreCase)) return true;
            return false;
        }

        static string Arg(string name, string fallback)
        {
            var args = Environment.GetCommandLineArgs();
            for (int i = 0; i < args.Length - 1; i++)
                if (string.Equals(args[i], name, StringComparison.OrdinalIgnoreCase)) return args[i + 1];
            return fallback;
        }

        void Start() => StartCoroutine(RunTour());

        void OnDestroy()
        {
            foreach (var g in helperObjects) if (g != null) Destroy(g);
            helperObjects.Clear();
        }

        List<Dictionary<string, object>> LoadShots()
        {
            if (!string.IsNullOrEmpty(shotListPath) && File.Exists(shotListPath))
            {
                var parsed = StudioJson.Parse(File.ReadAllText(shotListPath));
                List<object> raw = null;
                if (parsed is List<object> arr) raw = arr;
                else if (parsed is Dictionary<string, object> obj)
                {
                    if (obj.TryGetValue("shots", out var s) && s is List<object> sl) raw = sl;
                    else if (obj.TryGetValue("presets", out var p) && p is List<object> pl) raw = pl;
                }
                if (raw != null && raw.Count > 0)
                {
                    var outList = new List<Dictionary<string, object>>();
                    foreach (var item in raw)
                        if (item is Dictionary<string, object> d) outList.Add(d);
                    if (outList.Count > 0) return outList;
                }
            }
            return StudioPresets.BuiltInTourPresets();
        }

        void EnsureBackdropAndLighting()
        {
            // Give an unlit template scene a neutral lit ground reference so grounding and shadows are visible.
            if (GameObject.Find("StudioTourGround") == null)
            {
                var ground = GameObject.CreatePrimitive(PrimitiveType.Plane);
                ground.name = "StudioTourGround";
                ground.transform.position = new Vector3(4f, 0f, 0f);
                ground.transform.localScale = new Vector3(6f, 1f, 6f);
                var r = ground.GetComponent<Renderer>();
                if (r != null)
                {
                    if (r.sharedMaterial == null || r.sharedMaterial.shader == null || r.sharedMaterial.shader.name == "Hidden/InternalErrorShader")
                    {
                        var sh = Shader.Find("Universal Render Pipeline/Lit") ?? Shader.Find("HDRP/Lit") ?? Shader.Find("Standard") ?? Shader.Find("Sprites/Default") ?? Shader.Find("UI/Default");
                        if (sh != null) r.sharedMaterial = new Material(sh);
                    }
                    if (r.material != null) r.material.color = new Color(0.36f, 0.44f, 0.34f, 1f);
                }
                helperObjects.Add(ground);
            }
            if (Camera.main == null)
            {
                var cam = new GameObject("StudioTourCamera").AddComponent<Camera>();
                cam.tag = "MainCamera";
                cam.transform.position = new Vector3(10f, 12f, -16f);
                cam.transform.LookAt(new Vector3(4f, 0.5f, 0f));
                helperObjects.Add(cam.gameObject);
            }
            if (StudioPresets.MainLight() == null)
            {
                var sun = new GameObject("StudioTourSun").AddComponent<Light>();
                sun.type = LightType.Directional;
                sun.transform.rotation = Quaternion.Euler(48f, 32f, 0f);
                helperObjects.Add(sun.gameObject);
            }
        }

        static List<Canvas> SetUiVisible(bool visible)
        {
            var changed = new List<Canvas>();
            foreach (var c in StudioFind.All<Canvas>())
            {
                if (!c.isRootCanvas) continue;
                if (c.enabled != visible) { c.enabled = visible; changed.Add(c); }
            }
            return changed;
        }

        static void RestoreUi(List<Canvas> changed)
        {
            foreach (var c in changed) if (c != null) c.enabled = !c.enabled;
        }

        static void ApplyWeather(string w)
        {
            if (string.Equals(w, "overcast", StringComparison.OrdinalIgnoreCase))
            {
                RenderSettings.fog = true;
                RenderSettings.fogDensity = Mathf.Max(RenderSettings.fogDensity, 0.015f);
            }
            else if (string.Equals(w, "rain", StringComparison.OrdinalIgnoreCase))
            {
                RenderSettings.fog = true;
                RenderSettings.fogDensity = Mathf.Max(RenderSettings.fogDensity, 0.025f);
            }
        }

        static double NearestRankP95(List<double> ms)
        {
            if (ms.Count == 0) return 16.67;
            var sorted = new List<double>(ms);
            sorted.Sort();
            int idx = Math.Min(sorted.Count - 1, Math.Max(0, (int)Math.Ceiling(0.95 * sorted.Count) - 1));
            return Math.Round(sorted[idx], 3);
        }

        static bool HasNonBlackPixels(Texture2D tex)
        {
            if (tex == null || tex.width <= 0 || tex.height <= 0) return false;
            var px = tex.GetPixels32();
            int step = Math.Max(1, px.Length / 2048);
            int lit = 0, total = 0;
            for (int i = 0; i < px.Length; i += step)
            {
                var c = px[i];
                if (c.r > 8 || c.g > 8 || c.b > 8) lit++;
                total++;
            }
            return total > 0 && (lit * 100 >= total);
        }

        IEnumerator CapturePng(string pngPath, bool includeUi, Action<bool, int, int, string> done)
        {
            if (!Application.isBatchMode)
            {
                yield return new WaitForEndOfFrame();
                Texture2D tex = null;
                try
                {
                    tex = ScreenCapture.CaptureScreenshotAsTexture();
                    if (HasNonBlackPixels(tex))
                    {
                        File.WriteAllBytes(pngPath, ImageConversion.EncodeToPNG(tex));
                        done(true, tex.width, tex.height, null);
                        yield break;
                    }
                    Debug.LogWarning("[shot-tour] ScreenCapture returned empty backbuffer (hidden window); falling back to Camera.Render().");
                }
                catch (Exception e)
                {
                    Debug.LogWarning($"[shot-tour] ScreenCapture fallback to RenderTexture: {e.Message}");
                }
                finally
                {
                    if (tex != null) Destroy(tex);
                }
            }
            // Rendered batchmode fallback (no -nographics): render main camera into full-res RenderTexture.
            var cam = Camera.main;
            if (cam == null) { done(false, 0, 0, "no MainCamera"); yield break; }
            var uiSwitched = new List<(Canvas c, RenderMode mode, Camera cam, float dist)>();
            if (includeUi)
            {
                foreach (var c in StudioFind.All<Canvas>())
                {
                    if (c.isRootCanvas && c.enabled && c.renderMode == RenderMode.ScreenSpaceOverlay)
                    {
                        uiSwitched.Add((c, c.renderMode, c.worldCamera, c.planeDistance));
                        c.renderMode = RenderMode.ScreenSpaceCamera;
                        c.worldCamera = cam;
                        c.planeDistance = Mathf.Max(cam.nearClipPlane + 0.5f, 1.0f);
                    }
                }
            }
            try
            {
                var err = StudioBridge.CaptureCameraToPng(cam, captureWidth, captureHeight, pngPath);
                if (err != null) done(false, 0, 0, err);
                else done(true, captureWidth, captureHeight, null);
            }
            finally
            {
                foreach (var s in uiSwitched)
                {
                    if (s.c == null) continue;
                    s.c.renderMode = s.mode;
                    s.c.worldCamera = s.cam;
                    s.c.planeDistance = s.dist;
                }
            }
        }

        IEnumerator RunTour()
        {
            Application.runInBackground = true;
            Time.timeScale = 1.0f;
            bool rendered = SystemInfo.graphicsDeviceType != GraphicsDeviceType.Null;
            if (!rendered)
            {
                Debug.LogError("[shot-tour] FAIL: graphicsDeviceType is Null (-nographics). Real visual captures must run without -nographics.");
                Application.Quit(1);
                yield break;
            }
            Directory.CreateDirectory(outDir);
            EnsureBackdropAndLighting();
            // Let GameDriver and scene objects initialize for two rendered frames at 1x speed.
            yield return null;
            yield return null;

            var shots = LoadShots();
            var drawRec = ProfilerRecorder.StartNew(ProfilerCategory.Render, "Draw Calls Count");
            var gfxRec = ProfilerRecorder.StartNew(ProfilerCategory.Memory, "Gfx Used Memory");
            var writer = new StudioJsonWriter();
            bool allOk = true;
            try
            {
                writer.BeginObject()
                    .Field("schemaVersion", 1)
                    .Field("rendered", rendered)
                    .Field("graphicsDevice", SystemInfo.graphicsDeviceType.ToString())
                    .Field("batchMode", Application.isBatchMode)
                    .Field("unityVersion", Application.unityVersion)
                    .Field("timeScale", (double)Time.timeScale)
                    .Field("weather", weather)
                    .Field("nightIncluded", nightFlag)
                    .Field("scene", SceneManager.GetActiveScene().name)
                    .Name("shots").BeginArray();

                for (int i = 0; i < shots.Count; i++)
                {
                    var shot = shots[i];
                    string preset = shot.TryGetValue("preset", out var pn) && pn is string ps && !string.IsNullOrEmpty(ps) ? ps : $"shot-{i:D2}";
                    bool ui = shot.TryGetValue("ui", out var uo) && uo is bool ub && ub;
                    string tod = shot.TryGetValue("timeOfDay", out var to) && to is string ts ? ts : "day";
                    string shotWeather = shot.TryGetValue("weather", out var wo) && wo is string ws ? ws : weather;
                    int settle = DefaultSettleFrames;
                    if (shot.TryGetValue("settleFrames", out var sf) && sf is double sd && sd >= 1) settle = (int)Math.Min(60, Math.Round(sd));

                    Time.timeScale = 1.0f;
                    var applied = new List<string>();
                    var skipped = new List<string>();
                    if (shot.TryGetValue("mood", out var mo) && mo is Dictionary<string, object> mood)
                        StudioPresets.ApplyMood(mood, applied, skipped);
                    if (shot.TryGetValue("camera", out var co) && co is Dictionary<string, object> camCfg)
                        StudioPresets.ApplyCamera(camCfg, applied, skipped);
                    ApplyWeather(shotWeather);
                    var uiChanged = SetUiVisible(ui);

                    int frameStart = Time.frameCount;
                    var frameMs = new List<double>();
                    long maxDraws = -1;
                    long maxGfxBytes = -1;
                    for (int f = 0; f < settle; f++)
                    {
                        yield return null;
                        frameMs.Add(Math.Round(Time.unscaledDeltaTime * 1000.0, 3));
                        if (drawRec.Valid && drawRec.LastValue > maxDraws) maxDraws = drawRec.LastValue;
                        if (gfxRec.Valid && gfxRec.LastValue > maxGfxBytes) maxGfxBytes = gfxRec.LastValue;
                    }
                    int framesAdvanced = Time.frameCount - frameStart;
                    string fileName = $"{preset}.png";
                    string pngPath = Path.Combine(outDir, fileName);
                    bool capOk = false;
                    int capW = 0, capH = 0;
                    string capErr = null;
                    yield return StartCoroutine(CapturePng(pngPath, ui, (ok, w, h, err) => { capOk = ok; capW = w; capH = h; capErr = err; }));
                    if (drawRec.Valid && drawRec.LastValue > maxDraws) maxDraws = drawRec.LastValue;
                    if (gfxRec.Valid && gfxRec.LastValue > maxGfxBytes) maxGfxBytes = gfxRec.LastValue;
                    RestoreUi(uiChanged);

                    if (!capOk || framesAdvanced <= 0 || !Mathf.Approximately(Time.timeScale, 1.0f))
                    {
                        allOk = false;
                        Debug.LogError($"[shot-tour] FAIL preset={preset} ok={capOk} framesAdvanced={framesAdvanced} timeScale={Time.timeScale} err={capErr}");
                    }
                    var camPos = Camera.main != null ? Camera.main.transform.position : Vector3.zero;
                    var camRot = Camera.main != null ? Camera.main.transform.eulerAngles : Vector3.zero;
                    writer.BeginObject()
                        .Field("preset", preset)
                        .Field("file", fileName)
                        .Field("ok", capOk)
                        .Field("w", capW)
                        .Field("h", capH)
                        .Field("timeScale", (double)Time.timeScale)
                        .Field("framesAdvanced", framesAdvanced)
                        .Field("p95FrameMs", NearestRankP95(frameMs))
                        .Field("drawCalls", maxDraws >= 0 ? (double)maxDraws : double.NaN)
                        .Field("textureVramMB", maxGfxBytes >= 0 ? Math.Round(maxGfxBytes / (1024.0 * 1024.0), 2) : double.NaN)
                        .Field("ui", ui)
                        .Field("timeOfDay", tod)
                        .Field("weather", shotWeather)
                        .Field("cameraPose", new double[] { Math.Round(camPos.x, 3), Math.Round(camPos.y, 3), Math.Round(camPos.z, 3), Math.Round(camRot.x, 2), Math.Round(camRot.y, 2), Math.Round(camRot.z, 2) });
                    writer.Name("frameMs").BeginArray();
                    foreach (var ms in frameMs) writer.Value(ms);
                    writer.EndArray().EndObject();
                    Debug.Log($"[shot-tour] captured {preset} -> {fileName} ({capW}x{capH}, frames={framesAdvanced}, timeScale={Time.timeScale:0.##}, p95={NearestRankP95(frameMs):0.##}ms)");
                }
                writer.EndArray().EndObject();
                File.WriteAllText(Path.Combine(outDir, "shots.json"), writer.ToString() + "\n");
                Debug.Log($"[shot-tour] {(allOk ? "PASS" : "FAIL")} {shots.Count} preset(s) -> {outDir}");
            }
            finally
            {
                drawRec.Dispose();
                gfxRec.Dispose();
            }
            Application.Quit(allOk ? 0 : 1);
        }
    }
}
