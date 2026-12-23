// The game's colours and what wears them. Resources/StudioStyle.json names every colour once ("hero", "ground", "danger"); the
// harness writes it from the approved look (Style DNA), so a new look is a new file and no code. A material is a copy of one that ships
// with the game: a shape with a primitive's own material is pink in a built player.
using System;
using System.Collections.Generic;
using UnityEngine;
using UnityEngine.Rendering;

namespace Studio.Game
{
    public static class StudioLook
    {
        static readonly Dictionary<string, Color> Colours = new Dictionary<string, Color>();
        static readonly Dictionary<string, Material> Made = new Dictionary<string, Material>();
        static Dictionary<string, object> style;

        [RuntimeInitializeOnLoadMethod(RuntimeInitializeLoadType.SubsystemRegistration)]
        public static void Forget()
        {
            Colours.Clear();
            Made.Clear();
            style = null;
        }

        static Dictionary<string, object> Style
        {
            get
            {
                if (style != null) return style;
                try { style = StudioJson.Parse(StudioData.Text("StudioStyle", "{}")) as Dictionary<string, object>; }
                catch (FormatException e) { Debug.LogError("[look] StudioStyle.json: " + e.Message); }
                return style ??= new Dictionary<string, object>();
            }
        }

        /// <summary>A number of the style, by its name.</summary>
        public static float Number(string name, float otherwise) => Style.TryGetValue(name, out var v) && v is double d ? (float)d : otherwise;

        /// <summary>A colour by its name. One the file has not is grey, and said once.</summary>
        public static Color Of(string name)
        {
            if (Colours.TryGetValue(name, out var c)) return c;
            c = Color.grey;
            var all = Style.TryGetValue("colours", out var o) ? o as Dictionary<string, object> : null;
            if (all == null || !all.TryGetValue(name, out var hex) || !ColorUtility.TryParseHtmlString(hex as string, out c))
            {
                c = Color.grey;
                Debug.LogWarning("[look] StudioStyle.json has no colour called " + name);
            }
            return Colours[name] = c;
        }

        public static Color Between(string a, string b, float t) => Color.Lerp(Of(a), Of(b), t);

        /// <summary>A plain surface in a colour of the style; shade moves it towards black (below 1) or white (above).</summary>
        public static Material Surface(string name, float shade = 1f, float smooth = 0.15f)
        {
            var key = $"{name}/{shade:0.00}/{smooth:0.00}";
            if (Made.TryGetValue(key, out var m) && m != null) return m;
            var c = Of(name);
            c = shade <= 1f ? Color.Lerp(Color.black, c, shade) : Color.Lerp(c, Color.white, shade - 1f);
            m = Copy("StudioLookDev/EntitySurface", key);
            if (m == null) return null;
            m.SetColor("_BaseColor", c);
            m.SetFloat("_Smoothness", smooth);
            return Made[key] = m;
        }

        /// <summary>A surface that gives light of its own.</summary>
        public static Material Glow(string name, float strength = 2f)
        {
            var key = $"{name}/glow/{strength:0.00}";
            if (Made.TryGetValue(key, out var m) && m != null) return m;
            m = Copy("StudioLookDev/EntityGlow", key);
            if (m == null) return null;
            // Past 1.6 every colour turns white. The 2D renderer draws the base colour alone.
            m.SetColor("_BaseColor", StudioDimension.Value == "2d" ? Of(name) : Color.black);
            m.SetColor("_EmissionColor", Of(name).linear * Mathf.Min(strength, 1.6f));
            return Made[key] = m;
        }

        /// <summary>A surface that runs from one colour at the bottom to another at the top: skies and far hills.</summary>
        public static Material Fade(string bottom, string top)
        {
            var key = $"{bottom}>{top}";
            if (Made.TryGetValue(key, out var m) && m != null) return m;
            m = Copy("StudioLookDev/EntityGlow", key);
            if (m == null) return null;
            var ramp = new Texture2D(1, 64, TextureFormat.RGBA32, false) { name = key, wrapMode = TextureWrapMode.Clamp };
            for (int y = 0; y < 64; y++) ramp.SetPixel(0, y, Between(bottom, top, y / 63f));
            ramp.Apply();
            m.SetColor("_BaseColor", Color.black);
            m.SetTexture("_EmissionMap", ramp);
            m.SetColor("_EmissionColor", Color.white);
            // The 2D renderer draws the base colour alone.
            m.SetTexture("_BaseMap", ramp);
            if (StudioDimension.Value == "2d") m.SetColor("_BaseColor", Color.white);
            return Made[key] = m;
        }

        static Material Copy(string resource, string name)
        {
            var ships = Resources.Load<Material>(resource);
            if (ships == null) { Debug.LogError("[look] there is no material " + resource); return null; }
            return new Material(ships) { name = name };
        }

        /// <summary>Sun, sky light and mist, as the style says.</summary>
        public static void Light(Light sun)
        {
            sun.color = Of("sun");
            sun.intensity = Number("sunStrength", 1.3f);
            sun.shadows = LightShadows.Soft;
            sun.shadowStrength = Number("shadow", 0.75f);
            RenderSettings.sun = sun;
            RenderSettings.ambientMode = AmbientMode.Trilight;
            RenderSettings.ambientSkyColor = Of("skyLight");
            RenderSettings.ambientEquatorColor = Of("sideLight");
            RenderSettings.ambientGroundColor = Of("groundLight");
            RenderSettings.fog = Number("mist", 0f) > 0f;
            RenderSettings.fogMode = FogMode.ExponentialSquared;
            RenderSettings.fogColor = Of("mist");
            RenderSettings.fogDensity = Number("mist", 0f);
        }
    }
}
