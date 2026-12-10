// Mood and camera presets kept as data (docs/WORLD.md "Presets"), applied to what the scene has: the main directional
// light (RenderSettings.sun, else the first directional light), RenderSettings ambient and fog, and the main camera's
// field of view, plus its transform for the "top" and "fixed" kinds. What it cannot apply (exposure and post need the
// game's post-processing; orbit and follow are the game's camera rig) is named in `skipped`. It reads the JSON the
// harness sends (studio/world/moods/<name>.json, studio/world/cameras/<name>.json), already parsed by StudioJson.
using System.Collections.Generic;
using UnityEngine;
using UnityEngine.Rendering;

namespace Studio.Game
{
    public static class StudioPresets
    {
        static Dictionary<string, object> Obj(Dictionary<string, object> d, string k) =>
            d != null && d.TryGetValue(k, out var v) ? v as Dictionary<string, object> : null;

        static bool Num(Dictionary<string, object> d, string k, out float v)
        {
            v = 0f;
            if (d == null || !d.TryGetValue(k, out var o) || !(o is double x)) return false;
            v = (float)x;
            return true;
        }

        static bool Colour(Dictionary<string, object> d, string k, out Color c)
        {
            c = Color.white;
            return d != null && d.TryGetValue(k, out var o) && o is string s && ColorUtility.TryParseHtmlString(s, out c);
        }

        /// <summary>The scene's main directional light, or null.</summary>
        public static Light MainLight()
        {
            if (RenderSettings.sun != null) return RenderSettings.sun;
            foreach (var l in Object.FindObjectsByType<Light>(FindObjectsSortMode.None)) if (l.type == LightType.Directional) return l;
            return null;
        }

        public static void ApplyMood(Dictionary<string, object> mood, List<string> applied, List<string> skipped)
        {
            var sun = Obj(mood, "sun");
            if (sun != null)
            {
                var light = MainLight();
                if (light == null) skipped.Add("sun (no directional light)");
                else
                {
                    if (Colour(sun, "color", out var c)) light.color = c;
                    if (Num(sun, "intensity", out var i)) light.intensity = i;
                    Num(sun, "pitch", out var pitch);
                    Num(sun, "yaw", out var yaw);
                    light.transform.rotation = Quaternion.Euler(pitch, yaw, 0f);
                    applied.Add("sun");
                }
            }
            var amb = Obj(mood, "ambient");
            if (amb != null)
            {
                RenderSettings.ambientMode = AmbientMode.Flat;
                if (Colour(amb, "color", out var c)) RenderSettings.ambientLight = c;
                if (Num(amb, "intensity", out var i)) RenderSettings.ambientIntensity = i;
                applied.Add("ambient");
            }
            var fog = Obj(mood, "fog");
            if (fog != null)
            {
                RenderSettings.fog = true;
                if (Colour(fog, "color", out var c)) RenderSettings.fogColor = c;
                if (Num(fog, "density", out var d)) { RenderSettings.fogMode = FogMode.Exponential; RenderSettings.fogDensity = d; }
                else if (Num(fog, "start", out var s) && Num(fog, "end", out var e))
                {
                    RenderSettings.fogMode = FogMode.Linear;
                    RenderSettings.fogStartDistance = s;
                    RenderSettings.fogEndDistance = e;
                }
                applied.Add("fog");
            }
            if (mood.ContainsKey("exposure")) skipped.Add("exposure (the game's post-processing)");
            if (mood.ContainsKey("post")) skipped.Add("post (the game's post-processing)");
        }

        public static void ApplyCamera(Dictionary<string, object> cam, List<string> applied, List<string> skipped)
        {
            var camera = Camera.main;
            if (camera == null) { skipped.Add("camera (no main camera)"); return; }
            if (Num(cam, "fov", out var fov)) { camera.fieldOfView = fov; applied.Add("fov"); }
            var kind = cam.TryGetValue("kind", out var k) ? k as string : null;
            Num(Obj(cam, "distance"), "start", out var dist);
            Num(Obj(cam, "pitch"), "start", out var pitch);
            bool hasHeight = Num(cam, "height", out var height);
            if (kind == "top")
            {
                var p = camera.transform.position;
                camera.transform.SetPositionAndRotation(new Vector3(p.x, hasHeight ? height : dist, p.z), Quaternion.Euler(90f, 0f, 0f));
                applied.Add("top");
            }
            else if (kind == "fixed")
            {
                var rot = Quaternion.Euler(pitch, 0f, 0f);
                camera.transform.SetPositionAndRotation(new Vector3(0f, hasHeight ? height : 0f, 0f) - rot * Vector3.forward * dist, rot);
                applied.Add("fixed");
            }
            else skipped.Add($"{kind ?? "kind"} (the game's camera rig moves the camera)");
            if (cam.ContainsKey("damping") || cam.ContainsKey("bounds")) skipped.Add("damping and bounds (the game's camera rig)");
        }
    }
}
