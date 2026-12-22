// The lighting presets (Day, Night, Interior, Stylized) of Resources/StudioLookDev: Presets.json holds the lights, the
// volume profile of the same name holds the post-processing. A 2d game gets a global Light2D instead of a sun.
using System;
using UnityEngine;
using UnityEngine.Rendering;
using UnityEngine.Rendering.Universal;

namespace Studio.Game.LookDev
{
    public static class StudioLookDev
    {
        const string Folder = "StudioLookDev/";

        [Serializable]
        sealed class Preset
        {
            public string name = "";
            public float[] keyColour = { 1, 1, 1 };
            public float keyIntensity = 1;
            public float keyPitch = 50;
            public float keyYaw = -30;
            public float[] ambientSky = { 0, 0, 0 };
            public float[] ambientEquator = { 0, 0, 0 };
            public float[] ambientGround = { 0, 0, 0 };
            public bool fog;
            public float[] fogColour = { 0, 0, 0 };
            public float fogDensity;
            public float[] flatColour = { 1, 1, 1 };
            public float flatIntensity = 1;
        }

        [Serializable]
        sealed class PresetFile { public Preset[] presets = new Preset[0]; }

        static Color Rgb(float[] c) => new Color(c[0], c[1], c[2]);

        /// <summary>Lights the open scene with a preset. False, with an error in the log, when there is no such preset.</summary>
        public static bool Apply(string name)
        {
            var text = Resources.Load<TextAsset>(Folder + "Presets");
            var file = text != null ? JsonUtility.FromJson<PresetFile>(text.text) : new PresetFile();
            var preset = Array.Find(file.presets, p => string.Equals(p.name, name, StringComparison.OrdinalIgnoreCase));
            var profile = preset != null ? Resources.Load<VolumeProfile>(Folder + preset.name) : null;
            if (profile == null)
            {
                Debug.LogError("[look-dev] there is no lighting preset " + name);
                return false;
            }
            if (StudioDimension.Value == "2d") LightFlat(preset); else LightSolid(preset);
            GlobalVolume().sharedProfile = profile;
            return true;
        }

        static void LightSolid(Preset p)
        {
            var sun = RenderSettings.sun;
            if (sun == null)
                foreach (var l in UnityEngine.Object.FindObjectsByType<Light>(FindObjectsSortMode.None))
                    if (l.type == LightType.Directional) { sun = l; break; }
            if (sun == null)
            {
                sun = new GameObject("Key Light").AddComponent<Light>();
                sun.type = LightType.Directional;
                sun.shadows = LightShadows.Soft;
            }
            RenderSettings.sun = sun;
            sun.color = Rgb(p.keyColour);
            sun.intensity = p.keyIntensity;
            sun.transform.rotation = Quaternion.Euler(p.keyPitch, p.keyYaw, 0f);
            RenderSettings.ambientMode = AmbientMode.Trilight;
            RenderSettings.ambientSkyColor = Rgb(p.ambientSky);
            RenderSettings.ambientEquatorColor = Rgb(p.ambientEquator);
            RenderSettings.ambientGroundColor = Rgb(p.ambientGround);
            RenderSettings.fog = p.fog;
            RenderSettings.fogMode = FogMode.ExponentialSquared;
            RenderSettings.fogColor = Rgb(p.fogColour);
            RenderSettings.fogDensity = p.fogDensity;
        }

        static void LightFlat(Preset p)
        {
            Light2D global = null;
            foreach (var l in UnityEngine.Object.FindObjectsByType<Light2D>(FindObjectsSortMode.None))
                if (l.lightType == Light2D.LightType.Global) { global = l; break; }
            if (global == null)
            {
                global = new GameObject("Global Light 2D").AddComponent<Light2D>();
                global.lightType = Light2D.LightType.Global;
            }
            global.color = Rgb(p.flatColour);
            global.intensity = p.flatIntensity;
        }

        static Volume GlobalVolume()
        {
            foreach (var v in UnityEngine.Object.FindObjectsByType<Volume>(FindObjectsSortMode.None))
                if (v.isGlobal && v.isActiveAndEnabled) return v;
            var made = new GameObject("Global Volume").AddComponent<Volume>();
            made.isGlobal = true;
            return made;
        }
    }
}
