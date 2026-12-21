// The playthrough bridge's screen commands. ui lists every active Selectable under a Canvas (UnityEngine.UI) with its
// place on the screen: x and y are each scaled from the canvas's pixel space to the screen on their own axis.
// press and click go through the EventSystem (a raycast at the point, then pointer down, up and click on what is
// hit), so the game's own handlers run and a covered button stays covered. key goes through the Input System's
// event queue. shot and burst capture the screen at the end of a frame (ScreenCapture); burst steps by sim ticks.
using System;
using System.Collections;
using System.Collections.Generic;
using System.IO;
using System.Reflection;
using UnityEngine;
using UnityEngine.EventSystems;
using UnityEngine.InputSystem;
using UnityEngine.InputSystem.LowLevel;
using UnityEngine.UI;

namespace Studio.Game
{
    public sealed partial class StudioBridge
    {
        const int MaxFramesForCapture = 60;
        const int DefaultPressRetryFrames = 15;
        const int MaxPressRetryFrames = 180;
        public const string CaptureSourceInEngine = "in-engine-render-texture";

        /// <summary>True only when Time.timeScale is locked at 1.0 (INV-12.1).</summary>
        public static bool IsTimeScaleLocked1x() => Mathf.Abs(Time.timeScale - 1.0f) <= 0.001f;

        /// <summary>In-engine camera/render-texture keyframe capture enforcing 1x speed (never OS desktop capture).</summary>
        public static string CaptureInEngineKeyframe(string targetPath, int w = 1280, int h = 720)
        {
            if (!IsTimeScaleLocked1x())
                return $"timeScale must be 1.0 for in-engine playtest capture (was {Time.timeScale:F3})";
            return CaptureCameraToPng(Camera.main, w, h, targetPath);
        }

        static bool Shown(Component c)
        {
            if (c == null || !c.gameObject.activeInHierarchy) return false;
            var canvas = c.GetComponentInParent<Canvas>();
            return canvas != null && canvas.isActiveAndEnabled;
        }

        /// <summary>The element's rect on the screen, top-left origin. False when it has no place on a screen.</summary>
        public static bool UiRect(RectTransform rt, out Rect rect)
        {
            rect = default;
            var canvas = rt.GetComponentInParent<Canvas>();
            if (canvas == null) return false;
            var root = canvas.rootCanvas;
            Camera cam = null;
            if (root.renderMode != RenderMode.ScreenSpaceOverlay) cam = root.worldCamera != null ? root.worldCamera : Camera.main;
            if (root.renderMode != RenderMode.ScreenSpaceOverlay && cam == null) return false;
            float sx = 1f, sy = 1f;
            var px = root.pixelRect;
            if (cam == null && px.width > 0f && px.height > 0f) { sx = Screen.width / px.width; sy = Screen.height / px.height; }
            var corners = new Vector3[4];
            rt.GetWorldCorners(corners);
            float minX = float.MaxValue, minY = float.MaxValue, maxX = float.MinValue, maxY = float.MinValue;
            foreach (var c in corners)
            {
                Vector2 p = cam == null ? new Vector2(c.x, c.y) : RectTransformUtility.WorldToScreenPoint(cam, c);
                p = new Vector2(p.x * sx, p.y * sy); // each axis on its own: a canvas need not keep the screen's shape
                minX = Mathf.Min(minX, p.x); maxX = Mathf.Max(maxX, p.x);
                minY = Mathf.Min(minY, p.y); maxY = Mathf.Max(maxY, p.y);
            }
            rect = Rect.MinMaxRect(minX, Screen.height - maxY, maxX, Screen.height - minY);
            return true;
        }

        static string GraphicText(Graphic g)
        {
            if (g is Text t) return t.text;
            var p = g.GetType().GetProperty("text", typeof(string)); // TextMeshPro and other text graphics, with no reference
            return p != null ? p.GetValue(g, null) as string : null;
        }

        static string TextOf(GameObject go)
        {
            foreach (var g in go.GetComponentsInChildren<Graphic>())
            {
                var t = GraphicText(g);
                if (!string.IsNullOrEmpty(t)) return t;
            }
            return "";
        }

        /// <summary>"missing" when an Image has no sprite (a RawImage no texture) and is not marked plain, "ok", or null.</summary>
        static string ImageState(Selectable s)
        {
            bool any = false, missing = false;
            foreach (var g in s.GetComponentsInChildren<Graphic>())
            {
                if (!g.enabled) continue;
                bool plain = g.GetComponent<StudioPlainImage>() != null;
                if (g is Image img) { any = true; missing |= img.sprite == null && !plain; }
                else if (g is RawImage raw) { any = true; missing |= raw.texture == null && !plain; }
            }
            return !any ? null : missing ? "missing" : "ok";
        }

        static void WriteRect(StudioJsonWriter w, Rect r) =>
            w.Name("rect").BeginArray().Value(Math.Round(r.x)).Value(Math.Round(r.y)).Value(Math.Round(r.width)).Value(Math.Round(r.height)).EndArray();

        static string At(Rect r) => $"{Math.Round(r.center.x)},{Math.Round(r.center.y)}";

        void WriteUi(StudioJsonWriter w)
        {
            w.Name("screen").BeginObject().Field("w", Screen.width).Field("h", Screen.height).EndObject();
            w.Name("buttons").BeginArray();
            foreach (var s in Selectable.allSelectablesArray)
            {
                if (!Shown(s) || !UiRect((RectTransform)s.transform, out var r)) continue;
                w.BeginObject().Field("name", s.gameObject.name).Field("text", TextOf(s.gameObject)).Field("at", At(r));
                WriteRect(w, r);
                w.Field("enabled", s.IsInteractable()).Name("image");
                var image = ImageState(s);
                if (image == null) w.Null(); else w.Value(image);
                w.EndObject();
            }
            w.EndArray();
            w.Name("labels").BeginArray();
            foreach (var g in FindObjectsByType<Graphic>(FindObjectsSortMode.None))
            {
                if (!g.isActiveAndEnabled || g.color.a <= 0f || !Shown(g)) continue;
                var t = GraphicText(g);
                if (!string.IsNullOrEmpty(t)) w.Value(t);
            }
            w.EndArray();
            w.Name("panels").BeginArray(); // nested canvases and canvas groups: the usual shapes of a panel in uGUI
            foreach (var c in FindObjectsByType<Canvas>(FindObjectsSortMode.None)) if (!c.isRootCanvas && Shown(c)) WritePanel(w, c.gameObject);
            foreach (var g in FindObjectsByType<CanvasGroup>(FindObjectsSortMode.None)) if (g.alpha > 0f && Shown(g)) WritePanel(w, g.gameObject);
            w.EndArray();
        }

        static void WritePanel(StudioJsonWriter w, GameObject go)
        {
            if (!(go.transform is RectTransform rt) || !UiRect(rt, out var r)) return;
            w.BeginObject().Field("name", go.name);
            WriteRect(w, r);
            w.EndObject();
        }

        /// <summary>
        /// Bounded-retry button press: searches active uGUI Selectables first, then falls back to UI Toolkit
        /// UIDocument elements (by element name or text) via reflection so no extra asmdef reference is needed.
        /// Retries across frames up to waitFrames (default 15) so async UI loads/fades do not race the click.
        /// </summary>
        IEnumerator Press(Dictionary<string, object> req, Reply r)
        {
            string name = Str(req, "name"), text = Str(req, "text");
            if (string.IsNullOrEmpty(name) && string.IsNullOrEmpty(text))
            {
                r.Fail("press needs a name or a text");
                yield break;
            }
            int waitFrames = Math.Max(0, Math.Min(MaxPressRetryFrames, (int)Math.Round(Num(req, "waitFrames", DefaultPressRetryFrames))));
            var what = !string.IsNullOrEmpty(name) ? name : $"\"{text}\"";
            string lastErr = $"no button {what} on the screen";

            for (int attempt = 0; attempt <= waitFrames; attempt++)
            {
                if (TryPressUGui(name, text, what, r, out lastErr)) yield break;
                if (TryPressUiToolkit(name, text, r, out var tkErr)) yield break;
                if (!string.IsNullOrEmpty(tkErr)) lastErr = tkErr;
                if (attempt < waitFrames) yield return null;
            }
            r.Fail(lastErr);
        }

        static bool TryPressUGui(string name, string text, string what, Reply r, out string err)
        {
            err = $"no button {what} on the screen";
            Selectable target = null;
            foreach (var s in Selectable.allSelectablesArray)
            {
                if (!Shown(s)) continue;
                if (!string.IsNullOrEmpty(name) ? s.gameObject.name == name : TextOf(s.gameObject) == text) { target = s; break; }
            }
            if (target == null) return false;
            if (!target.IsInteractable()) { err = $"{what} is not enabled"; return false; }
            if (!UiRect((RectTransform)target.transform, out var rect)) { err = $"{what} has no place on the screen"; return false; }
            ClickAt(rect.center, r, target.gameObject);
            return true;
        }

        static bool TryPressUiToolkit(string name, string text, Reply r, out string err)
        {
            err = null;
            var docType = Type.GetType("UnityEngine.UIElements.UIDocument, UnityEngine.UIElementsModule");
            if (docType == null) return false;
            var docs = FindObjectsByType(docType, FindObjectsSortMode.None);
            if (docs == null || docs.Length == 0) return false;
            var rootProp = docType.GetProperty("rootVisualElement", BindingFlags.Public | BindingFlags.Instance);
            foreach (var doc in docs)
            {
                var bh = doc as Behaviour;
                if (bh == null || !bh.isActiveAndEnabled) continue;
                var root = rootProp?.GetValue(doc, null);
                if (root == null) continue;
                var hit = FindVisualElement(root, name, text);
                if (hit == null) continue;
                var enabledProp = hit.GetType().GetProperty("enabledInHierarchy", BindingFlags.Public | BindingFlags.Instance);
                if (enabledProp != null && Equals(enabledProp.GetValue(hit, null), false))
                {
                    err = $"{(!string.IsNullOrEmpty(name) ? name : $"\"{text}\"")} is not enabled";
                    return false;
                }
                if (InvokeVisualElementClick(hit))
                {
                    var hitName = hit.GetType().GetProperty("name", BindingFlags.Public | BindingFlags.Instance)?.GetValue(hit, null) as string;
                    r.W.Field("hit", string.IsNullOrEmpty(hitName) ? (name ?? text) : hitName).Field("uiToolkit", true);
                    return true;
                }
            }
            return false;
        }

        static object FindVisualElement(object el, string name, string text)
        {
            if (el == null) return null;
            var t = el.GetType();
            var visibleProp = t.GetProperty("visible", BindingFlags.Public | BindingFlags.Instance);
            if (visibleProp != null && Equals(visibleProp.GetValue(el, null), false)) return null;
            if (!string.IsNullOrEmpty(name))
            {
                var n = t.GetProperty("name", BindingFlags.Public | BindingFlags.Instance)?.GetValue(el, null) as string;
                if (string.Equals(n, name, StringComparison.Ordinal)) return el;
            }
            else if (!string.IsNullOrEmpty(text))
            {
                var txt = t.GetProperty("text", BindingFlags.Public | BindingFlags.Instance)?.GetValue(el, null) as string;
                if (string.Equals(txt, text, StringComparison.Ordinal)) return el;
            }
            var childrenMethod = t.GetMethod("Children", BindingFlags.Public | BindingFlags.Instance, null, Type.EmptyTypes, null);
            var children = childrenMethod?.Invoke(el, null) as IEnumerable;
            if (children != null)
            {
                foreach (var child in children)
                {
                    var found = FindVisualElement(child, name, text);
                    if (found != null) return found;
                }
            }
            return null;
        }

        static bool InvokeVisualElementClick(object el)
        {
            var t = el.GetType();
            // Button.clickable holds a Clickable manipulator with a clicked event; also dispatch ClickEvent.GetPooled().
            var clickEvtType = Type.GetType("UnityEngine.UIElements.ClickEvent, UnityEngine.UIElementsModule");
            var sendMethod = t.GetMethod("SendEvent", BindingFlags.Public | BindingFlags.Instance);
            if (clickEvtType != null && sendMethod != null)
            {
                var getPooled = clickEvtType.GetMethod("GetPooled", BindingFlags.Public | BindingFlags.Static, null, Type.EmptyTypes, null);
                var evt = getPooled?.Invoke(null, null);
                if (evt != null)
                {
                    var targetProp = evt.GetType().GetProperty("target", BindingFlags.Public | BindingFlags.Instance);
                    targetProp?.SetValue(evt, el, null);
                    sendMethod.Invoke(el, new[] { evt });
                    return true;
                }
            }
            var clickable = t.GetProperty("clickable", BindingFlags.Public | BindingFlags.Instance)?.GetValue(el, null);
            var simulate = clickable?.GetType().GetMethod("SimulateSingleClick", BindingFlags.NonPublic | BindingFlags.Public | BindingFlags.Instance);
            if (simulate != null)
            {
                var parms = simulate.GetParameters();
                simulate.Invoke(clickable, new object[parms.Length]);
                return true;
            }
            return false;
        }

        void Click(Dictionary<string, object> req, Reply r)
        {
            double x = Num(req, "x", double.NaN), y = Num(req, "y", double.NaN);
            if (double.IsNaN(x) || double.IsNaN(y)) { r.Fail("click needs x and y"); return; }
            if (x < 0 || y < 0 || x >= Screen.width || y >= Screen.height) { r.Fail($"{x},{y} is off the {Screen.width}x{Screen.height} screen"); return; }
            ClickAt(new Vector2((float)x, (float)y), r, null);
        }

        /// <summary>A left click at a wire point (top-left origin) through the EventSystem; expect is the element meant.</summary>
        static void ClickAt(Vector2 wire, Reply r, GameObject expect)
        {
            var es = EventSystem.current;
            if (es == null) { r.Fail("there is no EventSystem"); return; }
            var ped = new PointerEventData(es) { position = new Vector2(wire.x, Screen.height - wire.y), button = PointerEventData.InputButton.Left };
            var hits = new List<RaycastResult>();
            es.RaycastAll(ped, hits);
            r.W.Field("at", $"{Math.Round(wire.x)},{Math.Round(wire.y)}");
            if (hits.Count == 0)
            {
                r.W.Name("hit").Null();
                if (expect != null) r.Fail($"nothing takes a click at {Math.Round(wire.x)},{Math.Round(wire.y)}");
                return;
            }
            var hit = hits[0].gameObject;
            var handler = ExecuteEvents.GetEventHandler<IPointerClickHandler>(hit);
            r.W.Field("hit", hit.name);
            if (expect != null && (handler == null || !handler.transform.IsChildOf(expect.transform)) && !hit.transform.IsChildOf(expect.transform))
            {
                r.Fail($"{expect.name} is covered by {hit.name}");
                return;
            }
            ped.pointerCurrentRaycast = hits[0];
            ped.pointerPressRaycast = hits[0];
            ped.pressPosition = ped.position;
            ped.eligibleForClick = true;
            ped.clickCount = 1;
            ped.clickTime = Time.unscaledTime;
            var down = ExecuteEvents.ExecuteHierarchy(hit, ped, ExecuteEvents.pointerDownHandler);
            ped.pointerPress = down != null ? down : handler;
            ped.rawPointerPress = hit;
            if (ped.pointerPress != null) ExecuteEvents.Execute(ped.pointerPress, ped, ExecuteEvents.pointerUpHandler);
            if (handler != null) ExecuteEvents.Execute(handler, ped, ExecuteEvents.pointerClickHandler);
        }

        IEnumerator KeyPress(Dictionary<string, object> req, Reply r)
        {
            var name = Str(req, "key") ?? "";
            if (name.Length == 1 && char.IsDigit(name[0])) name = "Digit" + name;
            bool named = name.Length > 1 || (name.Length == 1 && char.IsLetter(name[0]));
            if (!named || name.IndexOf(',') >= 0 || char.IsDigit(name[0]) || !Enum.TryParse(name, true, out Key key) || key == Key.None)
            {
                r.Fail($"no key named {Str(req, "key")}");
                yield break;
            }
            var keyboard = Keyboard.current;
            if (keyboard == null) keyboard = InputSystem.AddDevice<Keyboard>("StudioBridgeKeyboard");
            InputSystem.QueueStateEvent(keyboard, new KeyboardState(key));
            yield return null;
            yield return null;
            InputSystem.QueueStateEvent(keyboard, new KeyboardState());
            yield return null;
            r.W.Field("key", key.ToString()).Field("tick", Tick);
        }

        sealed class FrameJob
        {
            public string Target;
            public List<Canvas> Hidden = new List<Canvas>();
            public bool Done, Cancelled;
            public string Error;
            public int W, H;
            public long Tick;

            public void Restore()
            {
                foreach (var c in Hidden) if (c != null) c.enabled = true;
                Hidden.Clear();
            }
        }

        /// <summary>Starts a capture at the end of this frame. Without the UI, the root canvases are off for that one frame.</summary>
        FrameJob StartCapture(string file, bool ui)
        {
            var job = new FrameJob { Target = file };
            if (!ui) foreach (var c in FindObjectsByType<Canvas>(FindObjectsSortMode.None)) if (c.isRootCanvas && c.enabled) { c.enabled = false; job.Hidden.Add(c); }
            StartCoroutine(CaptureAtEndOfFrame(job));
            return job;
        }

        /// <summary>
        /// Renders a camera directly into a RenderTexture and writes a PNG. Useful as a headless/batchmode fallback when
        /// a graphics device is present; real visual captures should still run rendered (never -nographics).
        /// Returns null on success, or an error string.
        /// </summary>
        public static string CaptureCameraToPng(Camera cam, int w, int h, string targetPath)
        {
            if (cam == null) return "no camera";
            if (SystemInfo.graphicsDeviceType == UnityEngine.Rendering.GraphicsDeviceType.Null)
                return "Null graphics device (-nographics); cannot render frames";
            RenderTexture rt = null;
            Texture2D tex = null;
            var prevTarget = cam.targetTexture;
            var prevActive = RenderTexture.active;
            try
            {
                rt = new RenderTexture(w, h, 24, RenderTextureFormat.ARGB32);
                rt.Create();
                cam.targetTexture = rt;
                cam.Render();
                RenderTexture.active = rt;
                tex = new Texture2D(w, h, TextureFormat.RGBA32, false);
                tex.ReadPixels(new Rect(0, 0, w, h), 0, 0);
                tex.Apply(false, false);
                var dir = Path.GetDirectoryName(targetPath);
                if (!string.IsNullOrEmpty(dir)) Directory.CreateDirectory(dir);
                File.WriteAllBytes(targetPath, ImageConversion.EncodeToPNG(tex));
                return null;
            }
            catch (Exception e) { return e.Message; }
            finally
            {
                cam.targetTexture = prevTarget;
                RenderTexture.active = prevActive;
                if (tex != null) Destroy(tex);
                if (rt != null) { rt.Release(); Destroy(rt); }
            }
        }

        static IEnumerator CaptureAtEndOfFrame(FrameJob job)
        {
            yield return new WaitForEndOfFrame();
            if (job.Cancelled) yield break;
            Texture2D tex = null;
            try
            {
                tex = ScreenCapture.CaptureScreenshotAsTexture();
                job.W = tex.width; job.H = tex.height; job.Tick = Tick;
                var dir = Path.GetDirectoryName(job.Target);
                if (!string.IsNullOrEmpty(dir)) Directory.CreateDirectory(dir);
                File.WriteAllBytes(job.Target, ImageConversion.EncodeToPNG(tex));
            }
            catch (Exception e) { job.Error = e.Message; }
            finally
            {
                if (tex != null) Destroy(tex);
                job.Restore();
                job.Done = true;
            }
        }

        IEnumerator Shot(Dictionary<string, object> req, Reply r)
        {
            string target = InBox(Str(req, "file") ?? $"shot-{Tick}.png");
            if (Flag(req, "inEngineOnly", false))
            {
                int w = Math.Max(64, (int)Num(req, "w", Math.Max(1280, Screen.width)));
                int h = Math.Max(64, (int)Num(req, "h", Math.Max(720, Screen.height)));
                string err = CaptureInEngineKeyframe(target, w, h);
                if (err != null) { r.Fail("in-engine capture failed: " + err); yield break; }
                r.W.Field("file", target).Field("w", w).Field("h", h).Field("tick", Tick)
                    .Field("captureSource", CaptureSourceInEngine).Field("timeScale", Time.timeScale);
                yield break;
            }
            var job = StartCapture(target, Flag(req, "ui", true));
            for (int i = 0; i < MaxFramesForCapture && !job.Done; i++) yield return null;
            if (!job.Done) { job.Cancelled = true; job.Restore(); r.Fail("no frame end came to capture (a run with no graphics?)"); yield break; }
            if (job.Error != null) { r.Fail("the capture failed: " + job.Error); yield break; }
            r.W.Field("file", job.Target).Field("w", job.W).Field("h", job.H).Field("tick", job.Tick)
                .Field("captureSource", CaptureSourceInEngine).Field("timeScale", Time.timeScale);
        }

        /// <summary>frames shots, everyTicks sim ticks apart (never wall-clock time); each frame is the first at or after its tick.</summary>
        IEnumerator Burst(Dictionary<string, object> req, Reply r)
        {
            var dir = InBox(Str(req, "dir") ?? $"burst-{Tick}");
            int frames = (int)Num(req, "frames", 4);
            long every = (long)Num(req, "everyTicks", 10);
            float stall = (float)Num(req, "stallSeconds", 5);
            bool ui = Flag(req, "ui", true);
            if (frames < 1 || frames > 120 || every < 1) { r.Fail("burst takes 1 to 120 frames, everyTicks 1 or more"); yield break; }
            var files = new List<string>();
            var ticks = new List<long>();
            long start = Tick;
            for (int k = 0; k < frames && r.Error == null; k++)
            {
                long target = start + k * every, seen = Tick;
                float movedAt = Time.realtimeSinceStartup;
                while (Tick < target && r.Error == null)
                {
                    yield return null;
                    if (Tick != seen) { seen = Tick; movedAt = Time.realtimeSinceStartup; }
                    else if (Time.realtimeSinceStartup - movedAt > stall) r.Fail($"the clock did not move for {stall} s");
                }
                if (r.Error != null) break;
                var job = StartCapture(Path.Combine(dir, $"frame-{k:D3}.png"), ui);
                for (int i = 0; i < MaxFramesForCapture && !job.Done; i++) yield return null;
                if (!job.Done) { job.Cancelled = true; job.Restore(); r.Fail("no frame end came to capture (a run with no graphics?)"); break; }
                if (job.Error != null) { r.Fail("the capture failed: " + job.Error); break; }
                files.Add(job.Target);
                ticks.Add(job.Tick);
            }
            r.W.Field("dir", dir).Field("everyTicks", every).Name("files").BeginArray();
            foreach (var f in files) r.W.Value(f);
            r.W.EndArray().Name("ticks").BeginArray();
            foreach (var t in ticks) r.W.Value(t);
            r.W.EndArray();
        }

        IEnumerator Resize(Dictionary<string, object> req, Reply r)
        {
            int w = (int)Num(req, "w", 0), h = (int)Num(req, "h", 0);
            if (w < 64 || h < 64 || w > 8192 || h > 8192) { r.Fail("resize takes w and h from 64 to 8192"); yield break; }
            Screen.SetResolution(w, h, Screen.fullScreenMode);
            for (int i = 0; i < 30 && (Screen.width != w || Screen.height != h); i++) yield return null;
            r.W.Name("screen").BeginObject().Field("w", Screen.width).Field("h", Screen.height).EndObject();
            if (Screen.width != w || Screen.height != h) r.Fail($"the screen is {Screen.width}x{Screen.height}, not {w}x{h}");
        }
    }
}
