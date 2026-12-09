// The playthrough bridge's screen commands. ui lists every active Selectable under a Canvas (UnityEngine.UI) with its
// place on the screen: x and y are each scaled from the canvas's pixel space to the screen on their own axis.
// press and click go through the EventSystem (a raycast at the point, then pointer down, up and click on what is
// hit), so the game's own handlers run and a covered button stays covered. key goes through the Input System's
// event queue. shot and burst capture the screen at the end of a frame (ScreenCapture); burst steps by sim ticks.
using System;
using System.Collections;
using System.Collections.Generic;
using System.IO;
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

        void Press(Dictionary<string, object> req, Reply r)
        {
            string name = Str(req, "name"), text = Str(req, "text");
            if (string.IsNullOrEmpty(name) && string.IsNullOrEmpty(text)) { r.Fail("press needs a name or a text"); return; }
            Selectable target = null;
            foreach (var s in Selectable.allSelectablesArray)
            {
                if (!Shown(s)) continue;
                if (!string.IsNullOrEmpty(name) ? s.gameObject.name == name : TextOf(s.gameObject) == text) { target = s; break; }
            }
            var what = !string.IsNullOrEmpty(name) ? name : $"\"{text}\"";
            if (target == null) { r.Fail($"no button {what} on the screen"); return; }
            if (!target.IsInteractable()) { r.Fail($"{what} is not enabled"); return; }
            if (!UiRect((RectTransform)target.transform, out var rect)) { r.Fail($"{what} has no place on the screen"); return; }
            ClickAt(rect.center, r, target.gameObject);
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
            var job = StartCapture(InBox(Str(req, "file") ?? $"shot-{Tick}.png"), Flag(req, "ui", true));
            for (int i = 0; i < MaxFramesForCapture && !job.Done; i++) yield return null;
            if (!job.Done) { job.Cancelled = true; job.Restore(); r.Fail("no frame end came to capture (a run with no graphics?)"); yield break; }
            if (job.Error != null) { r.Fail("the capture failed: " + job.Error); yield break; }
            r.W.Field("file", job.Target).Field("w", job.W).Field("h", job.H).Field("tick", job.Tick);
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
