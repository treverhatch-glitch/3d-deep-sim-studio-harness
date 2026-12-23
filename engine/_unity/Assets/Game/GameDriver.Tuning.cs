// The template game's knobs (docs/TUNING.md): every number of Tuning that has a [Knob], and the view's camera, light, feel and
// volume. The values somebody kept are in Resources/StudioTuning.json; a knob of the rules changes the running game's own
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
        float cameraHeight = 12f, cameraDistance = 16f, lightPitch = 50f; // the kit says where its camera starts (KitSetup)
        List<StudioKnob> knobs;

        static string TuningText() => StudioData.Text(TuningResource, "{}");

        /// <summary>The level somebody wrote, or "" for one the rules make from the seed.</summary>
        static string ChosenLevel() => StudioData.Text("StudioLevel", "");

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
            list.Add(View("camera.fov", "Camera angle", 10, 100, 1, () => view != null ? view.fieldOfView : 60f, v => { if (view != null) view.fieldOfView = v; }));
            list.Add(View("camera.height", "Camera height", 0, 60, 0.5, () => cameraHeight, v => cameraHeight = v));
            list.Add(View("camera.distance", "Camera distance", 2, 80, 0.5, () => cameraDistance, v => cameraDistance = v));
            list.Add(View("light.intensity", "Sun strength", 0, 4, 0.05, () => sun != null ? sun.intensity : 1f, v => { if (sun != null) sun.intensity = v; }));
            list.Add(View("light.pitch", "Sun height", 5, 90, 1, () => lightPitch, v => { lightPitch = v; PlaceSun(); }));
            list.Add(View("light.kelvin", "Sun warmth", 1500, 12000, 10, () => sun != null ? sun.colorTemperature : 6570f, v =>
            {
                if (sun == null) return;
                sun.useColorTemperature = true;
                sun.colorTemperature = v;
            }));
            list.Add(View("juice.shake", "Camera shake", 0, 3, 0.1, () => juice.ShakeStrength, v => juice.ShakeStrength = v));
            list.Add(View("juice.bits", "Flying bits", 0, 3, 0.1, () => juice.BitsStrength, v => juice.BitsStrength = v));
            list.Add(View("sound.volume", "Volume", 0, 1, 0.05, () => Sound.Volume, v => Sound.Volume = v));
            return list;
        }

        /// <summary>A number of the view. Its default is what the kit set it to: the knobs are listed before a kept value moves one.</summary>
        static StudioKnob View(string id, string label, double min, double max, double step, Func<float> get, Action<float> set) =>
            new StudioKnob { Id = id, Label = label, Min = min, Max = max, Step = step, Default = Math.Round(get(), 3), Get = () => Math.Round(get(), 3), Set = v => set((float)v) };

        /// <summary>The view's kept values, once the scene is there. The rules' own went into the new game's Tuning.</summary>
        void ApplyViewTuning()
        {
            knobs = BuildKnobs();
            Dictionary<string, double> kept;
            try { kept = SimTuning.Numbers(TuningText()); } catch (FormatException) { return; } // ChosenTuning said it
            foreach (var pair in kept)
            {
                if (pair.Key.StartsWith(SimTuning.Prefix, StringComparison.Ordinal)) continue;
                var knob = knobs.Find(k => k.Id == pair.Key);
                var why = knob == null ? $"no knob {pair.Key}" : knob.Move(pair.Value);
                if (why != "") Debug.LogError("[tuning] StudioTuning.json: " + why);
            }
        }

        void PlaceSun()
        {
            if (sun != null) sun.transform.rotation = Quaternion.Euler(lightPitch, -30, 0);
        }

        static string Words(string name)
        {
            var sb = new System.Text.StringBuilder();
            foreach (var c in name) sb.Append(sb.Length > 0 && char.IsUpper(c) ? " " + char.ToLowerInvariant(c) : c.ToString());
            return sb.ToString();
        }
    }
}
