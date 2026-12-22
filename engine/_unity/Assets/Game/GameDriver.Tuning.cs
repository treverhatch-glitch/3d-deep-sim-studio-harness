// The template game's knobs (docs/TUNING.md): every number of Tuning that has a [Knob], and the view's camera, light and
// movement. The values somebody kept are in Resources/StudioTuning.json; a knob of the rules changes the running game's own
// Tuning, so what is seen at the slider is what the sim will do with the kept number.
using System;
using System.Collections.Generic;
using Studio.Sim;
using UnityEngine;

namespace Studio.Game
{
    public sealed partial class GameDriver : IStudioTunables
    {
        const string TuningResource = "StudioTuning";

        Light sun;
        Camera view;
        float cameraHeight = 12f, cameraDistance = 16f, lightPitch = 50f, moveSmoothing;
        List<StudioKnob> knobs;

        static string TuningText()
        {
            var asset = Resources.Load<TextAsset>(TuningResource);
            return asset != null ? asset.text : "{}";
        }

        /// <summary>The rules' numbers for a new game. A file that cannot be read is said, and the defaults hold.</summary>
        static Tuning ChosenTuning()
        {
            try { return SimTuning.Read(TuningText()); }
            catch (FormatException e) { Debug.LogError("[tuning] " + e.Message); return new Tuning(); }
        }

        IEnumerable<StudioKnob> IStudioTunables.Knobs() => knobs ??= BuildKnobs();

        List<StudioKnob> BuildKnobs()
        {
            var list = new List<StudioKnob>();
            var defaults = new Tuning();
            foreach (var k in SimTuning.Knobs())
            {
                var field = k.Key;
                list.Add(new StudioKnob
                {
                    Id = SimTuning.Prefix + field.Name, Label = Words(field.Name), Min = k.Value.Min, Max = k.Value.Max, Step = k.Value.Step,
                    Default = SimTuning.Get(defaults, field), AtStart = k.Value.AtStart,
                    Get = () => SimTuning.Get(State.Tuning, field), Set = v => SimTuning.Set(State.Tuning, field.Name, v),
                });
            }
            list.Add(View("camera.fov", "Camera angle", 10, 100, 1, 60, () => view != null ? view.fieldOfView : 60f, v => { if (view != null) view.fieldOfView = v; }));
            list.Add(View("camera.height", "Camera height", 2, 60, 0.5, 12, () => cameraHeight, v => { cameraHeight = v; PlaceCamera(); }));
            list.Add(View("camera.distance", "Camera distance", 4, 80, 0.5, 16, () => cameraDistance, v => { cameraDistance = v; PlaceCamera(); }));
            list.Add(View("light.intensity", "Sun strength", 0, 4, 0.05, 1, () => sun != null ? sun.intensity : 1f, v => { if (sun != null) sun.intensity = v; }));
            list.Add(View("light.pitch", "Sun height", 5, 90, 1, 50, () => lightPitch, v => { lightPitch = v; PlaceSun(); }));
            list.Add(View("light.kelvin", "Sun warmth", 1500, 12000, 100, 6500, () => sun != null ? sun.colorTemperature : 6500f, v =>
            {
                if (sun == null) return;
                sun.useColorTemperature = true;
                sun.colorTemperature = v;
            }));
            list.Add(View("move.smoothing", "Movement smoothing", 0, 30, 1, 0, () => moveSmoothing, v => moveSmoothing = v));
            return list;
        }

        static StudioKnob View(string id, string label, double min, double max, double step, double start, Func<float> get, Action<float> set) =>
            new StudioKnob { Id = id, Label = label, Min = min, Max = max, Step = step, Default = start, Get = () => Math.Round(get(), 3), Set = v => set((float)v) };

        /// <summary>The view's kept values, once the scene is there. The rules' own went into the new game's Tuning.</summary>
        void ApplyViewTuning()
        {
            Dictionary<string, double> kept;
            try { kept = SimTuning.Numbers(TuningText()); } catch (FormatException) { return; } // ChosenTuning said it
            foreach (var pair in kept)
            {
                if (pair.Key.StartsWith(SimTuning.Prefix, StringComparison.Ordinal)) continue;
                var knob = (knobs ??= BuildKnobs()).Find(k => k.Id == pair.Key);
                var why = knob == null ? $"no knob {pair.Key}" : knob.Move(pair.Value);
                if (why != "") Debug.LogError("[tuning] StudioTuning.json: " + why);
            }
        }

        void PlaceCamera()
        {
            if (view == null || !owned.Contains(view.gameObject)) return; // a scene with a camera of its own keeps it where it is
            view.transform.position = new Vector3(10, cameraHeight, -cameraDistance);
            view.transform.LookAt(new Vector3(10, 0, 0));
        }

        void PlaceSun()
        {
            if (sun != null) sun.transform.rotation = Quaternion.Euler(lightPitch, -30, 0);
        }

        /// <summary>Where a view goes this frame: at the sim's place, or on its way there when movement is smoothed.</summary>
        Vector3 Eased(Vector3 from, Vector3 to) =>
            moveSmoothing <= 0f ? to : Vector3.Lerp(from, to, 1f - Mathf.Exp(-moveSmoothing * Time.deltaTime));

        static string Words(string name)
        {
            var sb = new System.Text.StringBuilder();
            foreach (var c in name) sb.Append(sb.Length > 0 && char.IsUpper(c) ? " " + char.ToLowerInvariant(c) : c.ToString());
            return sb.ToString();
        }
    }
}
