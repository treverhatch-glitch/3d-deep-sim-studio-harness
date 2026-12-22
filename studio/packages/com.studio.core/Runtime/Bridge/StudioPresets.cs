// Mood and camera presets kept as data (docs/WORLD.md "Presets"), applied to the active scene: directional sun,
// sky/IBL-preserving ambient lighting (keeps Skybox/Trilight IBL instead of flattening ambient mode), fog,
// URP/HDRP global Volume profiles (exposure, ACES tonemapping, bloom, contrast, saturation, vignette), and camera
// placement for top, fixed, orbit, and follow rigs. Also seeds the 6 mandatory visual tour presets.
using System;
using System.Collections.Generic;
using System.Reflection;
using UnityEngine;
using UnityEngine.Rendering;

namespace Studio.Game
{
    public static class StudioPresets
    {
        public static readonly string[] MandatoryTourPresets = new[]
        {
            "hero-closeup-day",
            "hero-closeup-night",
            "vehicles-chars-grounding",
            "wide-overview-day",
            "wide-overview-night",
            "ui-hud-and-menus",
        };

        static Dictionary<string, object> Obj(Dictionary<string, object> d, string k) =>
            d != null && d.TryGetValue(k, out var v) ? v as Dictionary<string, object> : null;

        static bool Num(Dictionary<string, object> d, string k, out float v)
        {
            v = 0f;
            if (d == null || !d.TryGetValue(k, out var o)) return false;
            if (o is double x) { v = (float)x; return true; }
            if (o is float f) { v = f; return true; }
            if (o is int n) { v = n; return true; }
            if (o is long l) { v = l; return true; }
            return false;
        }

        static bool NumOrStart(Dictionary<string, object> d, string k, out float v)
        {
            if (Num(d, k, out v)) return true;
            return Num(Obj(d, k), "start", out v);
        }

        static bool Vec3(Dictionary<string, object> d, string k, out Vector3 v)
        {
            v = Vector3.zero;
            if (d == null || !d.TryGetValue(k, out var o)) return false;
            if (o is List<object> list && list.Count >= 3)
            {
                v = new Vector3(ToFloat(list[0]), ToFloat(list[1]), ToFloat(list[2]));
                return true;
            }
            if (o is Dictionary<string, object> m && Num(m, "x", out var x) && Num(m, "y", out var y) && Num(m, "z", out var z))
            {
                v = new Vector3(x, y, z);
                return true;
            }
            return false;
        }

        static float ToFloat(object o) => o is double d ? (float)d : o is float f ? f : o is int n ? n : o is long l ? l : 0f;

        static bool Colour(Dictionary<string, object> d, string k, out Color c)
        {
            c = Color.white;
            return d != null && d.TryGetValue(k, out var o) && o is string s && ColorUtility.TryParseHtmlString(s, out c);
        }

        /// <summary>The scene's main directional light, or null.</summary>
        public static Light MainLight()
        {
            if (RenderSettings.sun != null) return RenderSettings.sun;
            foreach (var l in UnityEngine.Object.FindObjectsByType<Light>(FindObjectsSortMode.None))
                if (l.type == LightType.Directional) return l;
            return null;
        }

        static UnityEngine.Object FindGlobalVolumeProfile()
        {
            var volType = Type.GetType("UnityEngine.Rendering.Volume, Unity.RenderPipelines.Core.Runtime");
            if (volType == null) return null;
            var all = UnityEngine.Object.FindObjectsByType(volType, FindObjectsSortMode.None);
            if (all == null) return null;
            var isGlobalProp = volType.GetProperty("isGlobal", BindingFlags.Public | BindingFlags.Instance);
            var profileProp = volType.GetProperty("profile", BindingFlags.Public | BindingFlags.Instance);
            var sharedProp = volType.GetProperty("sharedProfile", BindingFlags.Public | BindingFlags.Instance);
            foreach (var vol in all)
            {
                var bh = vol as Behaviour;
                if (bh == null || !bh.isActiveAndEnabled) continue;
                bool isGlobal = isGlobalProp == null || Equals(isGlobalProp.GetValue(vol, null), true);
                if (!isGlobal) continue;
                var profile = (sharedProp?.GetValue(vol, null) ?? profileProp?.GetValue(vol, null)) as UnityEngine.Object;
                if (profile != null) return profile;
            }
            return null;
        }

        static object FindVolumeComponent(UnityEngine.Object profile, params string[] typeNames)
        {
            var compsField = profile.GetType().GetField("components", BindingFlags.Public | BindingFlags.Instance);
            var list = compsField?.GetValue(profile) as System.Collections.IList;
            if (list == null) return null;
            foreach (var c in list)
            {
                if (c == null) continue;
                var name = c.GetType().Name;
                foreach (var want in typeNames)
                    if (string.Equals(name, want, StringComparison.Ordinal)) return c;
            }
            return null;
        }

        static bool SetVolumeParam(object comp, string fieldName, object val)
        {
            if (comp == null) return false;
            var f = comp.GetType().GetField(fieldName, BindingFlags.Public | BindingFlags.Instance);
            var param = f?.GetValue(comp);
            if (param == null) return false;
            var ov = param.GetType().GetProperty("overrideState", BindingFlags.Public | BindingFlags.Instance);
            var vp = param.GetType().GetProperty("value", BindingFlags.Public | BindingFlags.Instance);
            if (ov == null || vp == null) return false;
            ov.SetValue(param, true, null);
            if (vp.PropertyType.IsEnum && val is string enumName)
            {
                var parsed = Enum.Parse(vp.PropertyType, enumName, true);
                vp.SetValue(param, parsed, null);
            }
            else
            {
                vp.SetValue(param, Convert.ChangeType(val, vp.PropertyType), null);
            }
            return true;
        }

        static bool ApplyExposureToVolume(UnityEngine.Object profile, float exp)
        {
            var ca = FindVolumeComponent(profile, "ColorAdjustments");
            if (SetVolumeParam(ca, "postExposure", exp)) return true;
            var hdrpExp = FindVolumeComponent(profile, "Exposure");
            return SetVolumeParam(hdrpExp, "fixedExposure", exp);
        }

        static bool ApplyPostToVolume(UnityEngine.Object profile, Dictionary<string, object> post)
        {
            bool any = false;
            if (Num(post, "bloom", out var bloom))
                any |= SetVolumeParam(FindVolumeComponent(profile, "Bloom"), "intensity", bloom);
            var ca = FindVolumeComponent(profile, "ColorAdjustments");
            if (Num(post, "contrast", out var contrast)) any |= SetVolumeParam(ca, "contrast", contrast);
            if (Num(post, "saturation", out var sat)) any |= SetVolumeParam(ca, "saturation", sat);
            if (Num(post, "vignette", out var vig))
                any |= SetVolumeParam(FindVolumeComponent(profile, "Vignette"), "intensity", vig);
            if (post.TryGetValue("tonemapping", out var tm) && tm is string tmName)
                any |= SetVolumeParam(FindVolumeComponent(profile, "Tonemapping"), "mode", tmName);
            return any;
        }

        public static void ApplyMood(Dictionary<string, object> mood, List<string> applied, List<string> skipped)
        {
            if (mood == null) return;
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
            var sky = Obj(mood, "sky");
            if (sky != null)
            {
                if (Colour(sky, "background", out var bg) && Camera.main != null)
                {
                    Camera.main.clearFlags = CameraClearFlags.SolidColor;
                    Camera.main.backgroundColor = bg;
                    applied.Add("sky");
                }
                else if (Colour(sky, "tint", out var tint) && RenderSettings.skybox != null && RenderSettings.skybox.HasProperty("_SkyTint"))
                {
                    RenderSettings.skybox.SetColor("_SkyTint", tint);
                    applied.Add("sky");
                }
            }
            var amb = Obj(mood, "ambient");
            if (amb != null)
            {
                // Preserve IBL (Skybox / Trilight); only switch mode when mood explicitly asks for skybox or trilight.
                var reqMode = amb.TryGetValue("mode", out var mo) ? (mo as string)?.ToLowerInvariant() : null;
                if (reqMode == "skybox") RenderSettings.ambientMode = AmbientMode.Skybox;
                else if (reqMode == "trilight") RenderSettings.ambientMode = AmbientMode.Trilight;
                if (Colour(amb, "color", out var c))
                {
                    RenderSettings.ambientSkyColor = c;
                    if (RenderSettings.ambientMode == AmbientMode.Trilight)
                    {
                        RenderSettings.ambientEquatorColor = Color.Lerp(c, Color.gray, 0.35f);
                        RenderSettings.ambientGroundColor = c * 0.45f;
                    }
                }
                if (Colour(amb, "equator", out var eq)) RenderSettings.ambientEquatorColor = eq;
                if (Colour(amb, "ground", out var gr)) RenderSettings.ambientGroundColor = gr;
                if (Num(amb, "intensity", out var i)) RenderSettings.ambientIntensity = i;
                applied.Add("ambient");
            }
            var fog = Obj(mood, "fog");
            if (fog != null)
            {
                bool fogOn = !fog.TryGetValue("enabled", out var fe) || !(fe is bool fb) || fb;
                RenderSettings.fog = fogOn;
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
            var profile = (mood.ContainsKey("exposure") || mood.ContainsKey("post")) ? FindGlobalVolumeProfile() : null;
            if (mood.ContainsKey("exposure"))
            {
                if (profile != null && Num(mood, "exposure", out var exp) && ApplyExposureToVolume(profile, exp))
                    applied.Add("exposure");
                else
                    skipped.Add("exposure (no global Volume)");
            }
            if (mood.ContainsKey("post"))
            {
                var post = Obj(mood, "post");
                if (profile != null && post != null && ApplyPostToVolume(profile, post))
                    applied.Add("post");
                else
                    skipped.Add("post (no global Volume)");
            }
        }

        public static void ApplyCamera(Dictionary<string, object> cam, List<string> applied, List<string> skipped)
        {
            if (cam == null) return;
            var camera = Camera.main;
            if (camera == null) { skipped.Add("camera (no main camera)"); return; }
            if (Num(cam, "fov", out var fov)) { camera.fieldOfView = fov; applied.Add("fov"); }
            if (Vec3(cam, "position", out var pos))
            {
                camera.transform.position = pos;
                if (Vec3(cam, "lookAt", out var look)) camera.transform.LookAt(look);
                applied.Add("pose");
                return;
            }
            var kind = cam.TryGetValue("kind", out var k) ? k as string : null;
            NumOrStart(cam, "distance", out var dist);
            NumOrStart(cam, "pitch", out var pitch);
            NumOrStart(cam, "yaw", out var yaw);
            bool hasHeight = Num(cam, "height", out var height);
            Vec3(cam, "target", out var target);
            if (kind == "top")
            {
                var p = Vec3(cam, "target", out var tp) ? tp : camera.transform.position;
                camera.transform.SetPositionAndRotation(new Vector3(p.x, hasHeight ? height : dist, p.z), Quaternion.Euler(90f, 0f, 0f));
                applied.Add("top");
            }
            else if (kind == "fixed")
            {
                var rot = Quaternion.Euler(pitch, yaw, 0f);
                var pivot = new Vector3(target.x, hasHeight ? height : target.y, target.z);
                camera.transform.SetPositionAndRotation(pivot - rot * Vector3.forward * dist, rot);
                applied.Add("fixed");
            }
            else if (kind == "orbit")
            {
                float d = dist > 0.01f ? dist : 12f;
                var pivot = new Vector3(target.x, target.y + (hasHeight ? height : 0f), target.z);
                var rot = Quaternion.Euler(pitch, yaw, 0f);
                camera.transform.position = pivot - rot * Vector3.forward * d;
                camera.transform.LookAt(pivot);
                applied.Add("orbit");
            }
            else if (kind == "follow")
            {
                float d = dist > 0.01f ? dist : 6f;
                var pivot = new Vector3(target.x, target.y + (hasHeight ? height : 1.5f), target.z);
                var rot = Quaternion.Euler(pitch, yaw, 0f);
                camera.transform.position = pivot - rot * Vector3.forward * d;
                camera.transform.LookAt(new Vector3(target.x, target.y + (hasHeight ? height * 0.5f : 0.8f), target.z));
                applied.Add("follow");
            }
            else skipped.Add($"{kind ?? "kind"} (the game's camera rig moves the camera)");
            if (cam.ContainsKey("damping") || cam.ContainsKey("bounds")) skipped.Add("damping and bounds (the game's camera rig)");
        }

        /// <summary>Built-in definitions for the 6 mandatory visual tour presets (used when no shot-list JSON is supplied).</summary>
        public static List<Dictionary<string, object>> BuiltInTourPresets()
        {
            const string json = "["
                + "{\"preset\":\"hero-closeup-day\",\"timeOfDay\":\"day\",\"weather\":\"clear\",\"ui\":false,"
                + "\"mood\":{\"sun\":{\"color\":\"#fff4dc\",\"intensity\":1.35,\"pitch\":42,\"yaw\":32},\"sky\":{\"background\":\"#6ea4d8\"},\"ambient\":{\"color\":\"#c8d8e8\",\"intensity\":1.0},\"fog\":{\"color\":\"#cfdbe6\",\"start\":80,\"end\":400},\"exposure\":0,\"post\":{\"bloom\":0.2,\"tonemapping\":\"ACES\"}},"
                + "\"camera\":{\"kind\":\"orbit\",\"fov\":45,\"target\":[2,0.7,0],\"distance\":5.5,\"pitch\":18,\"yaw\":-25}},"
                + "{\"preset\":\"hero-closeup-night\",\"timeOfDay\":\"night\",\"weather\":\"clear\",\"ui\":false,"
                + "\"mood\":{\"sun\":{\"color\":\"#7aa4e8\",\"intensity\":0.45,\"pitch\":28,\"yaw\":215},\"sky\":{\"background\":\"#0d1830\"},\"ambient\":{\"color\":\"#263450\",\"intensity\":0.55},\"fog\":{\"color\":\"#141e33\",\"density\":0.014},\"exposure\":-0.5,\"post\":{\"bloom\":0.45,\"tonemapping\":\"ACES\"}},"
                + "\"camera\":{\"kind\":\"orbit\",\"fov\":45,\"target\":[2,0.7,0],\"distance\":5.5,\"pitch\":18,\"yaw\":-25}},"
                + "{\"preset\":\"vehicles-chars-grounding\",\"timeOfDay\":\"day\",\"weather\":\"clear\",\"ui\":false,"
                + "\"mood\":{\"sun\":{\"color\":\"#fff2d6\",\"intensity\":1.3,\"pitch\":32,\"yaw\":55},\"sky\":{\"background\":\"#7cb0df\"},\"ambient\":{\"color\":\"#cad6e2\",\"intensity\":0.95},\"fog\":{\"color\":\"#d4e0ea\",\"start\":90,\"end\":450},\"exposure\":0,\"post\":{\"bloom\":0.15,\"tonemapping\":\"ACES\"}},"
                + "\"camera\":{\"kind\":\"follow\",\"fov\":50,\"target\":[3,0.4,1],\"distance\":7.0,\"pitch\":12,\"yaw\":20,\"height\":1.2}},"
                + "{\"preset\":\"wide-overview-day\",\"timeOfDay\":\"day\",\"weather\":\"clear\",\"ui\":false,"
                + "\"mood\":{\"sun\":{\"color\":\"#fff6e8\",\"intensity\":1.3,\"pitch\":62,\"yaw\":30},\"sky\":{\"background\":\"#78b2e6\"},\"ambient\":{\"color\":\"#c8d4e0\",\"intensity\":1.0},\"fog\":{\"color\":\"#cfdbe6\",\"start\":120,\"end\":600},\"exposure\":0,\"post\":{\"bloom\":0.2,\"tonemapping\":\"ACES\"}},"
                + "\"camera\":{\"kind\":\"orbit\",\"fov\":55,\"target\":[6,0.5,1],\"distance\":22.0,\"pitch\":38,\"yaw\":-30}},"
                + "{\"preset\":\"wide-overview-night\",\"timeOfDay\":\"night\",\"weather\":\"clear\",\"ui\":false,"
                + "\"mood\":{\"sun\":{\"color\":\"#6e98dc\",\"intensity\":0.4,\"pitch\":24,\"yaw\":230},\"sky\":{\"background\":\"#0b1428\"},\"ambient\":{\"color\":\"#24304c\",\"intensity\":0.5},\"fog\":{\"color\":\"#121a2e\",\"density\":0.012},\"exposure\":-0.6,\"post\":{\"bloom\":0.5,\"tonemapping\":\"ACES\"}},"
                + "\"camera\":{\"kind\":\"orbit\",\"fov\":55,\"target\":[6,0.5,1],\"distance\":22.0,\"pitch\":38,\"yaw\":-30}},"
                + "{\"preset\":\"ui-hud-and-menus\",\"timeOfDay\":\"day\",\"weather\":\"clear\",\"ui\":true,"
                + "\"mood\":{\"sun\":{\"color\":\"#fff5e4\",\"intensity\":1.25,\"pitch\":48,\"yaw\":35},\"sky\":{\"background\":\"#6da2d4\"},\"ambient\":{\"color\":\"#c8d4e0\",\"intensity\":1.0},\"fog\":{\"color\":\"#cfdbe6\",\"start\":100,\"end\":500},\"exposure\":0,\"post\":{\"bloom\":0.2,\"tonemapping\":\"ACES\"}},"
                + "\"camera\":{\"kind\":\"orbit\",\"fov\":55,\"target\":[6,0.8,0],\"distance\":16.0,\"pitch\":26,\"yaw\":-18}}"
                + "]";
            var parsed = StudioJson.Parse(json) as List<object>;
            var list = new List<Dictionary<string, object>>();
            if (parsed != null)
                foreach (var item in parsed)
                    if (item is Dictionary<string, object> d) list.Add(d);
            return list;
        }
    }
}
